import type { AssetMultiSelectManager } from '#lib/managers/asset-multi-select-manager.svelte.ts';
import type { TimelineManager } from '#lib/managers/timeline-manager/timeline-manager.svelte.ts';
import type { TimelineMonth } from '#lib/managers/timeline-manager/timeline-month.svelte.ts';
import { throttle } from 'lodash-es';

const MAX_CONCURRENT_LOADS = 3;
const SELECTION_UPDATE_INTERVAL = 250;

export const selectAllMonths = async (timelineManager: TimelineManager, assetInteraction: AssetMultiSelectManager) => {
  const signal = assetInteraction.startSelectAll();
  const { months } = timelineManager;
  const loads = new Map<TimelineMonth, Promise<void>>();
  const ownLoads = new Set<TimelineMonth>();
  const loadedMonths: TimelineMonth[] = [];
  let nextIndex = 0;
  let activeLoads = 0;

  const isCancelled = () =>
    signal.aborted ||
    !assetInteraction.selectAll ||
    !timelineManager.isInitialized ||
    timelineManager.months !== months;

  const loadMonth = async (month: TimelineMonth) => {
    let status;
    do {
      if (!month.loader?.loading) {
        ownLoads.add(month);
      }
      status = await timelineManager.loadTimelineMonth(month.yearMonth);
    } while (status === 'CANCELED' && !isCancelled());
    ownLoads.delete(month);
  };

  const startLoads = () => {
    while (activeLoads < MAX_CONCURRENT_LOADS && nextIndex < months.length && !isCancelled()) {
      const month = months[nextIndex++];
      if (month.isLoaded) {
        continue;
      }
      activeLoads++;
      loads.set(
        month,
        loadMonth(month).finally(() => {
          activeLoads--;
          startLoads();
        }),
      );
    }
  };

  const updateSelection = throttle(() => {
    if (isCancelled()) {
      return;
    }
    for (const month of loadedMonths.splice(0)) {
      assetInteraction.selectAssets([...month.assetsIterator()]);
      for (const day of month.timelineDays) {
        assetInteraction.addGroupToMultiselectGroup(day.groupTitle);
      }
    }
  }, SELECTION_UPDATE_INTERVAL);

  signal.addEventListener('abort', () => {
    updateSelection.cancel();
    for (const month of ownLoads) {
      if (!month.isInOrNearViewport) {
        month.cancel();
      }
    }
  });

  startLoads();
  for (const month of months) {
    if (!month.isLoaded) {
      await (loads.get(month) ?? loadMonth(month));
    }
    if (isCancelled()) {
      if (!signal.aborted) {
        assetInteraction.clear();
      }
      return;
    }
    loadedMonths.push(month);
    updateSelection();
  }
  updateSelection.flush();
};
