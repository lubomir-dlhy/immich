import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hooks_riverpod/hooks_riverpod.dart';
import 'package:immich_mobile/domain/models/asset/base_asset.model.dart';
import 'package:immich_mobile/domain/models/timeline.model.dart';
import 'package:immich_mobile/domain/services/timeline.service.dart';
import 'package:immich_mobile/presentation/widgets/timeline/timeline_drag_region.dart';
import 'package:immich_mobile/presentation/widgets/timeline/timeline_drag_selection.dart';
import 'package:immich_mobile/providers/infrastructure/readonly_mode.provider.dart';
import 'package:immich_mobile/providers/infrastructure/timeline.provider.dart';
import 'package:immich_mobile/providers/timeline/multiselect.provider.dart';

import '../../../unit/factories/remote_asset_factory.dart';

class _EditableNotifier extends ReadOnlyModeNotifier {
  @override
  bool build() => false;
}

void main() {
  testWidgets('dragging selects from the anchor and updates the selection once per tile', (tester) async {
    final assets = List<BaseAsset>.generate(50, (_) => RemoteAssetFactory.create());
    final service = TimelineService((
      assetSource: (_, _) async => assets,
      bucketSource: () => Stream.value([Bucket(assetCount: assets.length)]),
      origin: TimelineOrigin.main,
    ));
    addTearDown(service.dispose);
    final container = ProviderContainer(
      overrides: [
        timelineServiceProvider.overrideWithValue(service),
        readonlyModeProvider.overrideWith(_EditableNotifier.new),
      ],
    );
    addTearDown(container.dispose);
    container.read(multiSelectProvider.notifier).selectAsset(assets[40]);

    await tester.pumpWidget(
      UncontrolledProviderScope(
        container: container,
        child: TimelineDragSelection(builder: (_) => const SizedBox.shrink()),
      ),
    );

    var updates = 0;
    container.listen(multiSelectProvider, (_, _) => updates++);
    final region = tester.widget<TimelineDragRegion>(find.byType(TimelineDragRegion));
    TimelineAssetIndex tile(int index) => TimelineAssetIndex(assetIndex: index, segmentIndex: 0);

    void expectDragged(int index, int start, int end) {
      updates = 0;
      region.onAssetEnter!(tile(index));
      expect(container.read(multiSelectProvider).selectedAssets, [assets[40], ...assets.sublist(start, end + 1)]);
      expect(updates, 1);
    }

    region.onStart!(tile(10));
    await tester.pump();
    expectDragged(11, 10, 11);
    expectDragged(30, 10, 30);
    expectDragged(12, 10, 12);
    expectDragged(4, 4, 10);

    region.onEnd!();
    await tester.pump(const Duration(milliseconds: 300));
  });
}
