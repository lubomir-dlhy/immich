import 'dart:io';

import 'package:drift/drift.dart' hide isNull;
import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:immich_mobile/data/db/main/database.dart';
import 'package:immich_mobile/data/db/main/table/app/store.drift.dart';
import 'package:immich_mobile/data/db/main/table/local/album.drift.dart';
import 'package:immich_mobile/data/db/main/table/local/album_asset.drift.dart';
import 'package:immich_mobile/data/db/main/table/local/asset.drift.dart';
import 'package:immich_mobile/data/db/main/table/remote/asset.drift.dart';
import 'package:immich_mobile/data/db/main/table/user/auth_user.drift.dart';
import 'package:immich_mobile/data/db/main/table/user/user.drift.dart';
import 'package:immich_mobile/domain/models/asset/base_asset.model.dart';
import 'package:immich_mobile/domain/models/timeline.model.dart';
import 'package:immich_mobile/domain/services/timeline.service.dart';
import 'package:immich_mobile/infrastructure/repositories/local_asset.repository.dart';
import 'package:immich_mobile/infrastructure/repositories/timeline.repository.dart';
import 'package:intl/date_symbol_data_local.dart';
import 'package:sqlite3_connection_pool/sqlite3_connection_pool.dart';
import 'package:sqlite_async/sqlite_async.dart';

const _userId = 'me';
final _date = DateTime.utc(2026, 1, 1, 12);

typedef _Db = ({Drift drift, SqliteConnection connection});

Future<_Db> _open(String path) async {
  TestWidgetsFlutterBinding.ensureInitialized();
  TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger.setMockMethodCallHandler(
    const MethodChannel('plugins.flutter.io/path_provider'),
    (_) async => path,
  );
  final (connection, updatePool) = await openSqliteConnectionWithUpdatePool(name: 'immich');
  return (drift: Drift.sqlite(connection, updatePool), connection: connection);
}

// The path_provider mock needs the root isolate, so background isolates open the same file by its path
Future<_Db> _openInIsolate(String path) async {
  final file = '$path/immich.sqlite';
  final connection = SqliteDatabase.withFactory(ImmichSqliteOpenFactory(path: file));
  await connection.initialize();
  final updatePool = SqliteConnectionPool.open(
    name: file,
    openConnections: () => throw StateError('pool should already be open'),
  );
  return (drift: Drift.sqlite(connection, updatePool), connection: connection);
}

Future<void> _close(_Db db) async {
  await db.drift.close();
  await db.connection.close();
}

Future<void> _saveInIsolate((String, String, String) args) async {
  final (path, id, checksum) = args;
  final db = await _openInIsolate(path);
  await LocalAssetRepository(db.drift).updatePreviousChecksum(id, checksum);
  await _close(db);
}

Future<void> _receiveServerCopyInIsolate((String, String) args) async {
  final (path, checksum) = args;
  final db = await _openInIsolate(path);
  await db.drift.batch((batch) => batch.insert(db.drift.remoteAssetEntity, _remote('remote-$checksum', checksum)));
  await _close(db);
}

RemoteAssetEntityCompanion _remote(String id, String checksum) => RemoteAssetEntityCompanion.insert(
  id: id,
  name: '$id.jpg',
  type: AssetType.image,
  checksum: checksum,
  ownerId: _userId,
  visibility: AssetVisibility.timeline,
  createdAt: Value(_date),
  groupDate: const Value('2026-01-01'),
);

void main() {
  setUpAll(initializeDateFormatting);

  late Directory dir;
  late _Db db;
  late TimelineService timeline;
  late int bucketQueries;
  late int assetQueries;
  late List<String> announced;

  Future<void> until(bool Function() condition) async {
    final watch = Stopwatch()..start();
    while (!condition()) {
      expect(watch.elapsed, lessThan(const Duration(seconds: 10)), reason: 'timed out');
      await Future<void>.delayed(const Duration(milliseconds: 5));
    }
  }

  // Announcements arrive in order, so once this one is in, all earlier ones are too
  Future<void> settle() async {
    announced.remove('store_entity');
    await db.drift
        .into(db.drift.storeEntity)
        .insertOnConflictUpdate(const StoreEntityCompanion(id: Value(1), intValue: Value(1)));
    await until(() => announced.contains('store_entity'));
    await Future<void>.delayed(const Duration(milliseconds: 100));
  }

  setUp(() async {
    dir = await Directory.systemTemp.createTemp('backup_timeline_reload');
    db = await _open(dir.path);
    final drift = db.drift;

    await drift
        .into(drift.userEntity)
        .insert(UserEntityCompanion.insert(id: _userId, name: 'Me', email: 'me@example.test'));
    await drift
        .into(drift.authUserEntity)
        .insert(
          AuthUserEntityCompanion.insert(id: _userId, name: 'Me', email: 'me@example.test', avatarColor: .primary),
        );
    await drift
        .into(drift.localAlbumEntity)
        .insert(LocalAlbumEntityCompanion.insert(id: 'album', name: 'Camera', backupSelection: .selected));
    for (final id in ['a', 'b', 'c']) {
      await drift
          .into(drift.localAssetEntity)
          .insert(
            LocalAssetEntityCompanion.insert(
              id: id,
              name: '$id.jpg',
              type: AssetType.image,
              checksum: Value('sum-$id'),
              createdAt: Value(_date),
              groupDate: const Value('2026-01-01'),
            ),
          );
      await drift
          .into(drift.localAlbumAssetEntity)
          .insert(LocalAlbumAssetEntityCompanion.insert(assetId: id, albumId: 'album'));
    }

    announced = [];
    bucketQueries = 0;
    assetQueries = 0;
    drift.tableUpdates().listen((updates) => announced.addAll(updates.map((update) => update.table)));
    final main = TimelineRepository(drift).main([_userId], GroupAssetsBy.day);
    timeline = TimelineService((
      bucketSource: () => main.bucketSource().map((buckets) {
        bucketQueries++;
        return buckets;
      }),
      assetSource: (offset, count) {
        assetQueries++;
        return main.assetSource(offset, count);
      },
      origin: main.origin,
    ));
    await until(() => timeline.totalAssets == 3);
    await settle();
    announced.clear();
    bucketQueries = 0;
    assetQueries = 0;
  });

  tearDown(() async {
    await timeline.dispose();
    await _close(db);
    await dir.delete(recursive: true);
  });

  Future<String?> previousChecksum(String id) async {
    final row = await (db.drift.localAssetEntity.select()..where((row) => row.id.equals(id))).getSingle();
    return row.previousChecksum;
  }

  test('saving the checksum of an uploaded photo does not reload the timeline', () async {
    for (final id in ['a', 'b', 'c']) {
      await LocalAssetRepository(db.drift).updatePreviousChecksum(id, 'sum-$id');
      await settle();
    }

    expect((bucketQueries, assetQueries), (0, 0));
    expect(announced, isNot(contains('local_asset_entity')));
    expect(await previousChecksum('a'), 'sum-a');
  });

  test('saving the checksum from another isolate does not reload the timeline', () async {
    await compute(_saveInIsolate, (dir.path, 'a', 'sum-a'));
    await settle();

    expect((bucketQueries, assetQueries), (0, 0));
    expect(announced, isNot(contains('local_asset_entity')));
    expect(await previousChecksum('a'), 'sum-a');
  });

  test('the photo turns into a backed up one when the server copy arrives from another isolate', () async {
    await LocalAssetRepository(db.drift).updatePreviousChecksum('a', 'sum-a');
    await settle();
    expect(timeline.getAssets(0, 3).where((asset) => asset.hasRemote), isEmpty);

    await compute(_receiveServerCopyInIsolate, (dir.path, 'sum-a'));
    await until(() => timeline.getAssets(0, 3).any((asset) => asset.hasRemote));

    final backedUp = timeline.getAssets(0, 3).singleWhere((asset) => asset.hasRemote);
    expect((backedUp.localId, backedUp.remoteId), ('a', 'remote-sum-a'));
  });

  test('an edited photo still finds its previous version after a restart', () async {
    await db.drift.into(db.drift.remoteAssetEntity).insert(_remote('original', 'sum-a'));
    await LocalAssetRepository(db.drift).updatePreviousChecksum('a', 'sum-a');
    await timeline.dispose();
    await _close(db);

    db = await _open(dir.path);
    final sut = LocalAssetRepository(db.drift);
    await sut.updateHashes({'a': 'sum-edited'});

    expect(await sut.getPreviousRemoteId('a'), 'original');
    expect(await sut.getPreviousRemoteId('b'), isNull);
  });
}
