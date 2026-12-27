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
  const pending: TimelineMonth[] = [];
  let isComplete = true;

  const isCancelled = () =>
    signal.aborted ||
    !assetInteraction.selectAll ||
    !timelineManager.isInitialized ||
    timelineManager.months !== months;

  const loadMonth = (month: TimelineMonth) => {
    const load = loads.get(month) ?? timelineManager.loadTimelineMonth(month.yearMonth, { cancelable: false });
    loads.set(month, load);
    return load;
  };

  const updateSelection = throttle(() => {
    if (isCancelled()) {
      return;
    }
    for (const month of pending.splice(0)) {
      assetInteraction.selectAssets([...month.assetsIterator()]);
      for (const day of month.timelineDays) {
        assetInteraction.addGroupToMultiselectGroup(day.groupTitle);
      }
    }
  }, SELECTION_UPDATE_INTERVAL);

  for (const [index, month] of months.entries()) {
    if (!month.isLoaded) {
      for (const upcoming of months.slice(index, index + MAX_CONCURRENT_LOADS)) {
        void loadMonth(upcoming);
      }
      await loadMonth(month);
    }

    if (isCancelled()) {
      if (!signal.aborted) {
        assetInteraction.clear();
      }
      return;
    }

    isComplete &&= month.isLoaded;
    pending.push(month);
    updateSelection();
  }

  updateSelection.flush();
  assetInteraction.selectAll = isComplete;
};
