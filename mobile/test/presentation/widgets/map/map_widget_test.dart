import 'dart:async';

import 'package:auto_route/auto_route.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/gestures.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hooks_riverpod/hooks_riverpod.dart';
import 'package:immich_mobile/domain/models/map.model.dart';
import 'package:immich_mobile/domain/models/time_range.model.dart';
import 'package:immich_mobile/domain/services/timeline.service.dart';
import 'package:immich_mobile/infrastructure/repositories/map.repository.dart';
import 'package:immich_mobile/presentation/widgets/map/map.state.dart';
import 'package:immich_mobile/presentation/widgets/map/map.widget.dart';
import 'package:immich_mobile/presentation/widgets/map/map_utils.dart';
import 'package:immich_mobile/providers/infrastructure/db.provider.dart';
import 'package:immich_mobile/providers/infrastructure/map.provider.dart';
import 'package:immich_mobile/providers/infrastructure/timeline.provider.dart';
import 'package:immich_mobile/providers/locale_provider.dart';
import 'package:immich_mobile/providers/routes.provider.dart';
import 'package:immich_mobile/providers/server_info.provider.dart';
import 'package:maplibre_gl/maplibre_gl.dart';
import 'package:mocktail/mocktail.dart';

import '../../../infrastructure/repository.mock.dart';
import '../../../unit/presentation/presentation_context.dart';

class _MockMapRepository extends Mock implements MapRepository {}

class _MockTimelineFactory extends Mock implements TimelineFactory {}

class _FakeMap extends MapLibrePlatform {
  LatLngBounds region = _bounds(1);
  final shown = <List<String>>[];

  void moveTo(LatLngBounds bounds) {
    region = bounds;
    onCameraMoveStartedPlatform(null);
    onCameraIdlePlatform(null);
  }

  @override
  Widget buildView(
    Map<String, dynamic> creationParams,
    OnPlatformViewCreatedCallback onPlatformViewCreated,
    Set<Factory<OneSequenceGestureRecognizer>>? gestureRecognizers,
  ) => _FakeMapView(onCreated: () => onPlatformViewCreated(0));

  @override
  Future<void> initPlatform(int id) async {}

  @override
  Future<LatLngBounds> getVisibleRegion() async => region;

  @override
  Future<List> getSourceIds() async => [];

  @override
  Future<void> setGeoJsonSource(String sourceId, Map<String, dynamic> geojson) async {
    if (sourceId == MapUtils.defaultSourceId) {
      shown.add([for (final feature in geojson['features'] as List) feature['id'] as String]);
    }
  }

  @override
  dynamic noSuchMethod(Invocation invocation) => Future<void>.value();
}

class _FakeMapView extends StatefulWidget {
  final VoidCallback onCreated;

  const _FakeMapView({required this.onCreated});

  @override
  State<_FakeMapView> createState() => _FakeMapViewState();
}

class _FakeMapViewState extends State<_FakeMapView> {
  @override
  void initState() {
    super.initState();
    widget.onCreated();
  }

  @override
  Widget build(BuildContext context) => const SizedBox.expand();
}

typedef _Query = ({List<String> owners, TimelineMapOptions options, LatLngBounds? bounds});

LatLngBounds _bounds(double position) =>
    LatLngBounds(southwest: LatLng(position, position), northeast: LatLng(position + 1, position + 1));

void main() {
  late PresentationContext context;
  late ProviderContainer container;
  late _FakeMap map;
  late StreamController<List<String>> timelineUsers;
  late List<_Query> queries;
  late Future<List<String>> Function(_Query query) answer;

  final viewerOpen = StateProvider<bool>((_) => false);

  setUpAll(() {
    registerFallbackValue(TimelineMapOptions(bounds: _bounds(0)));
    registerFallbackValue(const Stream<TimelineMapOptions>.empty());
  });

  setUp(() async {
    context = await PresentationContext.create();
    addTearDown(context.dispose);

    map = _FakeMap();
    final createInstance = MapLibrePlatform.createInstance;
    MapLibrePlatform.createInstance = () => map;
    addTearDown(() => MapLibrePlatform.createInstance = createInstance);

    queries = [];
    answer = (query) async => ['asset-${query.bounds!.southwest.latitude.toInt()}'];
    final mapRepository = _MockMapRepository();
    when(() => mapRepository.remote(any(), any())).thenAnswer((invocation) {
      final owners = invocation.positionalArguments[0] as List<String>;
      final options = invocation.positionalArguments[1] as TimelineMapOptions;
      return (
        markerSource: (bounds) async {
          final query = (owners: owners, options: options, bounds: bounds);
          queries.add(query);
          final ids = await answer(query);
          return [for (final id in ids) Marker(assetId: id, location: const LatLng(1, 2))];
        },
      );
    });
    final drift = MockDrift();
    when(() => drift.mapRepository).thenReturn(mapRepository);

    final timelineFactory = _MockTimelineFactory();
    when(() => timelineFactory.geographicMap(any(), any(), any())).thenAnswer(
      (_) => TimelineService((
        assetSource: (_, _) async => [],
        bucketSource: () => const Stream.empty(),
        origin: TimelineOrigin.map,
      )),
    );

    timelineUsers = StreamController<List<String>>();
    addTearDown(() => unawaited(timelineUsers.close()));
    container = ProviderContainer(
      overrides: [
        ...context.overrides,
        driftProvider.overrideWithValue(drift),
        localeProvider.overrideWithValue(const Locale('en')),
        serverInfoProvider.overrideWith((_) => ServerInfoNotifier(context.service.serverInfo)),
        timelineFactoryProvider.overrideWithValue(timelineFactory),
        timelineUsersProvider.overrideWith((_) => timelineUsers.stream),
        isAssetViewerOpenProvider.overrideWith((ref) => ref.watch(viewerOpen)),
      ],
    );
    addTearDown(container.dispose);
  });

  Future<void> settle(WidgetTester tester) async {
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 600));
    await tester.pump();
  }

  Future<void> pumpMap(WidgetTester tester) async {
    final router = RootStackRouter.build(
      routes: [AutoRoute(initial: true, page: PageInfo('Map', builder: (_) => const MapView()))],
    );
    await tester.pumpTestWidget(
      context,
      UncontrolledProviderScope(
        container: container,
        child: Router.withConfig(config: router.config()),
      ),
      expectSettle: false,
    );
    await tester.pumpUntilFound(find.byType(_FakeMapView));
    await tester.pump();
    map.onMapStyleLoadedPlatform(null);
    await settle(tester);
  }

  Future<void> moveTo(WidgetTester tester, double position) async {
    map.moveTo(_bounds(position));
    await settle(tester);
  }

  testWidgets('queries each position once and keeps nothing of the positions left', (tester) async {
    await pumpMap(tester);
    await moveTo(tester, 2);
    final kept = container.getAllProviderElements().length;

    for (final position in [3.0, 4.0, 5.0, 2.0]) {
      await moveTo(tester, position);
    }

    expect(queries.map((query) => query.bounds), [1.0, 2.0, 3.0, 4.0, 5.0, 2.0].map(_bounds));
    expect(map.shown, [
      for (final position in [1, 2, 3, 4, 5, 2]) ['asset-$position'],
    ]);
    expect(container.getAllProviderElements(), hasLength(kept));
  });

  testWidgets('loads the markers again after the asset viewer closes', (tester) async {
    await pumpMap(tester);
    answer = (_) async => ['asset-new'];

    container.read(viewerOpen.notifier).state = true;
    await settle(tester);
    container.read(viewerOpen.notifier).state = false;
    await settle(tester);

    expect(map.shown, [
      ['asset-1'],
      ['asset-new'],
    ]);
  });

  testWidgets('shows the latest filter when it changes while markers are loading', (tester) async {
    await pumpMap(tester);
    final slow = Completer<List<String>>();
    answer = (query) => query.options.includeArchived ? Future.value(['both-filters']) : slow.future;

    container.read(mapStateProvider.notifier).switchFavoriteOnly(true);
    await settle(tester);
    container.read(mapStateProvider.notifier).switchIncludeArchived(true);
    await settle(tester);
    slow.complete(['favorites-only']);
    await settle(tester);

    expect(map.shown.last, ['both-filters']);
  });

  testWidgets('queries the same position again for every filter', (tester) async {
    await pumpMap(tester);
    final notifier = container.read(mapStateProvider.notifier);
    final range = TimeRange(from: DateTime.utc(2024), to: DateTime.utc(2025));

    Future<_Query> queryAfter(void Function() change) async {
      final before = queries.length;
      change();
      await settle(tester);
      expect(queries, hasLength(before + 1));
      expect(queries.last.bounds, _bounds(1));
      return queries.last;
    }

    expect((await queryAfter(() => notifier.switchFavoriteOnly(true))).options.onlyFavorites, isTrue);
    expect((await queryAfter(() => notifier.switchIncludeArchived(true))).options.includeArchived, isTrue);
    expect((await queryAfter(() => notifier.setRelativeTime(30))).options.relativeDays, 30);
    expect((await queryAfter(() => notifier.setCustomTimeRange(range))).options.timeRange, range);
    expect(
      (await queryAfter(() => notifier.setCustomTimeRange(const TimeRange()))).options.timeRange,
      const TimeRange(),
    );
  });

  test('queries the photos of the partners only while they are included', () async {
    container.listen(timelineUsersProvider, (_, _) {});
    timelineUsers.add(['partner', context.currentUser.id]);
    await container.read(timelineUsersProvider.future);
    final notifier = container.read(mapStateProvider.notifier);

    for (final withPartners in [false, true, false]) {
      notifier.switchWithPartners(withPartners);
      await loadMapMarkers(container.read(mapServiceProvider), _bounds(1));
    }

    expect(queries.map((query) => query.owners), [
      [context.currentUser.id],
      ['partner', context.currentUser.id],
      [context.currentUser.id],
    ]);
  });

  testWidgets('uses the changed partner list for the next position', (tester) async {
    container.listen(timelineUsersProvider, (_, _) {});
    timelineUsers.add(['partner', context.currentUser.id]);
    container.read(mapStateProvider.notifier).switchWithPartners(true);
    await pumpMap(tester);
    expect(queries.last.owners, ['partner', context.currentUser.id]);

    timelineUsers.add([context.currentUser.id]);
    await tester.pump();
    await moveTo(tester, 2);

    expect(queries.last.owners, [context.currentUser.id]);
  });
}
