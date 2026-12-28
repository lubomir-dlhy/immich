import 'dart:async';

import 'package:flutter_test/flutter_test.dart';
import 'package:immich_mobile/utils/isolate_worker.dart';
import 'package:immich_mobile/wm_executor.dart';

GentleExecution<int> _returns(int value) =>
    (_) => value;

void main() {
  tearDown(workerManagerPatch.dispose);

  test('more jobs than workers finish without spinning while the workers start', () async {
    const limit = 10000;
    var microtasks = 0;
    // Dropping a microtask ends an endless chain, so a regression fails here instead of hanging the suite.
    final spec = ZoneSpecification(
      scheduleMicrotask: (self, parent, zone, callback) {
        if (++microtasks % limit != 0) {
          parent.scheduleMicrotask(zone, callback);
        }
      },
    );
    await workerManagerPatch.init(isolatesCount: 2, dynamicSpawning: true);

    final results = await runZoned(
      () => Future.wait([for (var i = 0; i < 3; i++) workerManagerPatch.executeGentle(_returns(i))]),
      zoneSpecification: spec,
    ).timeout(const Duration(seconds: 5));

    expect(results, [0, 1, 2]);
    expect(microtasks, lessThan(limit));
  });
}
