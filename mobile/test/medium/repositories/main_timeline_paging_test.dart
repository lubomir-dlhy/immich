import 'dart:async';
import 'dart:math';

import 'package:drift/drift.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:immich_mobile/data/db/main/table/local/album_asset.drift.dart';
import 'package:immich_mobile/data/db/main/table/local/asset.drift.dart';
import 'package:immich_mobile/data/db/main/table/remote/asset.drift.dart';
import 'package:immich_mobile/data/db/main/table/remote/stack.drift.dart';
import 'package:immich_mobile/domain/models/album/local_album.model.dart';
import 'package:immich_mobile/domain/models/asset/base_asset.model.dart';
import 'package:immich_mobile/domain/models/timeline.model.dart';
import 'package:immich_mobile/domain/services/timeline.service.dart';
import 'package:immich_mobile/infrastructure/repositories/timeline.repository.dart';
import 'package:immich_mobile/utils/datetime_helpers.dart';
import 'package:intl/date_symbol_data_local.dart';

import '../repository_context.dart';

class _QueryLog extends QueryInterceptor {
  final List<(String, List<Object?>)> selects = [];
  Completer<void>? holdDayList;

  @override
  Future<List<Map<String, Object?>>> runSelect(QueryExecutor executor, String statement, List<Object?> args) async {
    if (statement.contains('GROUP BY bucket_date')) {
      await holdDayList?.future;
    } else {
      selects.add((statement, args));
    }
    return executor.runSelect(statement, args);
  }
}

void main() {
  late MediumRepositoryContext ctx;
  late TimelineRepository sut;
  late String me;
  late String partner;
  late int nextId;

  setUpAll(() async {
    await initializeDateFormatting();
  });

  setUp(() async {
    ctx = MediumRepositoryContext();
    sut = TimelineRepository(ctx.db);
    me = (await ctx.newUser()).id;
    partner = (await ctx.newUser()).id;
    nextId = 0;
  });

  tearDown(() async {
    await ctx.dispose();
  });

  RemoteAssetEntityCompanion remote(
    DateTime createdAt, {
    String? ownerId,
    String? checksum,
    String? stackId,
    String? id,
    Value<String?>? groupDate,
    AssetVisibility visibility = .timeline,
    DateTime? deletedAt,
  }) {
    id ??= 'r${nextId++}';
    return RemoteAssetEntityCompanion.insert(
      id: id,
      name: '$id.jpg',
      type: AssetType.image,
      checksum: checksum ?? 'sum-$id',
      ownerId: ownerId ?? me,
      visibility: visibility,
      createdAt: Value(createdAt),
      updatedAt: Value(createdAt),
      deletedAt: Value(deletedAt),
      stackId: Value(stackId),
      groupDate: groupDate ?? Value(timelineGroupDate(createdAt)),
    );
  }

  LocalAssetEntityCompanion local(DateTime createdAt, {String? checksum, Value<String?>? groupDate}) {
    final id = 'l${nextId++}';
    return LocalAssetEntityCompanion.insert(
      id: id,
      name: '$id.jpg',
      type: AssetType.image,
      checksum: Value(checksum),
      createdAt: Value(createdAt),
      updatedAt: Value(createdAt),
      groupDate: groupDate ?? Value(timelineGroupDate(createdAt)),
    );
  }

  Future<void> addRemotes(Iterable<RemoteAssetEntityCompanion> rows) =>
      ctx.db.batch((batch) => batch.insertAll(ctx.db.remoteAssetEntity, rows));

  Future<void> seedMixedLibrary(Random random) async {
    final stranger = (await ctx.newUser()).id;
    await ctx.newLocalAlbum(id: 'camera', backupSelection: BackupSelection.selected);
    await ctx.newLocalAlbum(id: 'ignored', backupSelection: BackupSelection.none);
    await ctx.newLocalAlbum(id: 'excluded', backupSelection: BackupSelection.excluded);

    final remotes = <RemoteAssetEntityCompanion>[];
    final locals = <LocalAssetEntityCompanion>[];
    final links = <LocalAlbumAssetEntityCompanion>[];
    final stacks = <StackEntityCompanion>[];

    void device(LocalAssetEntityCompanion asset, List<String> albums) {
      locals.add(asset);
      links.addAll(albums.map((id) => LocalAlbumAssetEntityCompanion.insert(assetId: asset.id.value, albumId: id)));
    }

    final days = [for (var i = 0; i < 160; i++) DateTime.utc(2024, 3, 2).subtract(Duration(days: i * i ~/ 40))];
    for (final (index, day) in days.indexed) {
      final size = index == 70 ? 900 : random.nextInt(9);
      for (var i = 0; i < size; i++) {
        final time = day.add(Duration(hours: random.nextInt(3), minutes: random.nextInt(2)));
        final owner = random.nextInt(4) == 0 ? partner : me;
        switch (random.nextInt(12)) {
          case 0:
            device(local(time), ['camera']);
          case 1:
            device(local(time, checksum: 'only-local-$nextId'), ['camera', if (random.nextBool()) 'ignored']);
          case 2:
            device(local(time), [
              if (random.nextBool()) 'ignored' else ...['camera', 'excluded'],
            ]);
          case 3:
            final asset = remote(time, ownerId: owner);
            remotes.add(asset);
            device(local(time, checksum: asset.checksum.value), ['camera']);
            device(local(time.add(const Duration(days: 40)), checksum: asset.checksum.value), ['camera']);
          case 4:
            final asset = remote(time);
            remotes.addAll([asset, remote(time, ownerId: partner, checksum: asset.checksum.value)]);
          case 5:
            final stackId = 'stack-$nextId';
            final primary = remote(time, ownerId: owner, stackId: stackId);
            remotes.addAll([primary, remote(time, ownerId: owner, stackId: stackId)]);
            stacks.add(StackEntityCompanion.insert(id: stackId, ownerId: owner, primaryAssetId: primary.id.value));
          case 6:
            remotes.add(
              remote(
                time,
                ownerId: owner,
                visibility: AssetVisibility.values[1 + random.nextInt(AssetVisibility.values.length - 1)],
              ),
            );
          case 7:
            remotes.add(remote(time, ownerId: owner, deletedAt: time));
          case 8:
            remotes.add(remote(time, ownerId: owner, groupDate: const Value(null)));
            device(local(time, groupDate: const Value(null)), ['camera']);
          case 9:
            remotes.add(remote(time, ownerId: stranger));
          case 10:
            final shifted = time.add(Duration(hours: random.nextBool() ? 14 : -12));
            remotes.add(remote(time, ownerId: owner, groupDate: Value(timelineGroupDate(shifted))));
          default:
            remotes.add(remote(time, ownerId: owner));
        }
      }
    }

    await addRemotes(remotes);
    await ctx.db.batch((batch) {
      batch.insertAll(ctx.db.localAssetEntity, locals);
      batch.insertAll(ctx.db.localAlbumAssetEntity, links);
      batch.insertAll(ctx.db.stackEntity, stacks);
    });
  }

  Future<List<BaseAsset>> unpaged(List<String> users, [int offset = 0, int count = 1 << 30]) =>
      sut.main(users, .day).assetSource(offset, count);

  Future<int> load(TimelineQuery query) async =>
      (await query.bucketSource().first).fold<int>(0, (sum, bucket) => sum + bucket.assetCount);

  for (final groupBy in [GroupAssetsBy.day, GroupAssetsBy.month]) {
    for (final withPartner in [false, true]) {
      test('pages by ${groupBy.name} match the unpaged timeline, partner: $withPartner', () async {
        final random = Random(7);
        await seedMixedLibrary(random);
        final users = withPartner ? [partner, me] : [me];
        final all = await unpaged(users);
        final query = sut.main(users, groupBy);
        final total = await load(query);
        expect(total, all.length);
        expect(total, greaterThan(800));

        final requests = [
          for (final count in [1, 60, 400, 1024])
            for (final offset in [0, 1, total ~/ 2, total - count, total - 1, total, total + 5])
              (max(0, offset), count),
          for (var i = 0; i < 80; i++) (random.nextInt(total), 1 + random.nextInt(300)),
        ];
        for (final (offset, count) in requests) {
          expect(
            await query.assetSource(offset, count),
            all.skip(offset).take(count).toList(),
            reason: 'offset $offset, count $count',
          );
        }
      });
    }
  }

  test('an empty library returns no assets', () async {
    final query = sut.main([me], .day);
    expect(await load(query), 0);
    expect(await query.assetSource(0, 1024), isEmpty);
  });

  test('ungrouped requests still return the page without a day list', () async {
    await addRemotes([for (var i = 0; i < 20; i++) remote(DateTime.utc(2024, 6, 1).subtract(Duration(days: i)))]);
    final query = sut.main([me], .none);

    expect(query.bucketSource, throwsUnsupportedError);
    expect(await query.assetSource(5, 10), await unpaged([me], 5, 10));
  });

  test('a page deep in the library only skips assets of its own day', () async {
    await addRemotes([
      for (var day = 0; day < 100; day++)
        for (var i = 0; i < 20; i++) remote(DateTime.utc(2024, 6, 1, 12, i).subtract(Duration(days: day))),
    ]);
    final query = sut.main([me], .day);
    await load(query);

    final log = _QueryLog();
    await ctx.db.runWithInterceptor(() => query.assetSource(1507, 50), interceptor: log);

    final (statement, args) = log.selects.single;
    expect(statement, contains('LIMIT 50 OFFSET 7'));
    expect(args, containsAll(['2024-03-16', '2024-03-19']));
  });

  group('when a write was not noticed yet', () {
    late TimelineQuery query;

    setUp(() async {
      await addRemotes([
        for (var day = 0; day < 30; day++)
          for (var i = 0; i < 10; i++)
            remote(DateTime.utc(2024, 6, 30, 12, i).subtract(Duration(days: day)), id: 'day$day-$i'),
      ]);
      query = sut.main([me], .day);
      expect(await load(query), 300);
    });

    test('falls back to a full page when assets of the page were removed', () async {
      await ctx.db.remoteAssetEntity.deleteWhere((row) => row.id.like('day11-%') | row.id.like('day12-%'));

      final page = await query.assetSource(105, 50);

      expect(page, hasLength(50));
      expect(page, await unpaged([me], 105, 50));
    });

    test('shows new assets at both ends', () async {
      await addRemotes([
        remote(DateTime.utc(2024, 7, 5), id: 'newest'),
        remote(DateTime.utc(2020, 1, 1), id: 'oldest'),
      ]);

      expect((await query.assetSource(0, 20)).first.remoteId, 'newest');
      expect((await query.assetSource(250, 100)).last.remoteId, 'oldest');
    });

    test('returns nothing when everything was removed', () async {
      await ctx.db.remoteAssetEntity.deleteAll();

      expect(await query.assetSource(100, 50), isEmpty);
    });
  });

  test('blocks loaded between a write and the new day list ignore the old day list', () async {
    await addRemotes([
      for (var day = 0; day < 30; day++)
        for (var i = 0; i < 10; i++)
          remote(DateTime.utc(2024, 6, 30, 12, i).subtract(Duration(days: day)), id: 'day$day-$i'),
    ]);
    final log = _QueryLog();
    await ctx.db.runWithInterceptor(interceptor: log, () async {
      final query = sut.main([me], .day);
      final emissions = StreamIterator(query.bucketSource());
      addTearDown(emissions.cancel);
      expect(await emissions.moveNext(), isTrue);

      final newDayList = log.holdDayList = Completer();
      await ctx.db.remoteAssetEntity.deleteWhere((row) => row.id.like('day3-%'));
      await addRemotes([for (var i = 0; i < 4; i++) remote(DateTime.utc(2024, 6, 25, 15, i))]);
      final all = await unpaged([me]);
      for (final offset in [0, 25, 55, 105, 240]) {
        log.selects.clear();
        expect(await query.assetSource(offset, 50), all.skip(offset).take(50).toList());
        expect(log.selects.single.$1, contains('LIMIT 50 OFFSET $offset'));
      }

      newDayList.complete();
      expect(await emissions.moveNext(), isTrue);
      log.selects.clear();
      expect(await query.assetSource(105, 50), all.skip(105).take(50).toList());
      expect(log.selects.single.$1, isNot(contains('OFFSET 105')));
    });
  });

  test('pages follow the day list as it changes, without extra bucket queries', () async {
    await addRemotes([
      for (var day = 0; day < 30; day++)
        for (var i = 0; i < 10; i++) remote(DateTime.utc(2024, 6, 30, 12, i).subtract(Duration(days: day))),
    ]);
    final query = sut.main([me], .day);
    final emissions = StreamIterator(query.bucketSource());
    addTearDown(emissions.cancel);
    expect(await emissions.moveNext(), isTrue);

    await addRemotes([for (var i = 0; i < 25; i++) remote(DateTime.utc(2024, 6, 28, 15, i))]);
    expect(await emissions.moveNext(), isTrue);
    final all = await unpaged([me]);
    for (final offset in [0, 15, 40, 100, 320]) {
      expect(await query.assetSource(offset, 50), all.skip(offset).take(50).toList());
    }
    await expectLater(emissions.moveNext().timeout(const Duration(milliseconds: 50)), throwsA(isA<TimeoutException>()));
  });
}
