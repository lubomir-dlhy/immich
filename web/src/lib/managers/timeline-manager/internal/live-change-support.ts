import type { TimeBucketAssetResponseDto } from '@immich/sdk';
import type { TimelineMonth } from '../timeline-month.svelte';
import type { TimelineAsset } from '../types';

export type LiveChange = { ids: string[]; apply: (ids: Set<string>, isReplay: boolean) => unknown };

export function recordLiveChange(months: TimelineMonth[], change: LiveChange) {
  for (const month of months) {
    if (month.isLoading) {
      month.changesWhileLoading.push(change);
    }
  }
}

export function addLoadedAssets(
  month: TimelineMonth,
  response: TimeBucketAssetResponseDto,
  removeAssets: (ids: Set<string>) => void,
) {
  const changes = month.changesWhileLoading;
  month.changesWhileLoading = [];

  const changedIds = new Set([...month.getAssets().map(({ id }) => id), ...changes.flatMap(({ ids }) => ids)]);
  const outdatedIds = new Set(response.id.filter((id) => changedIds.has(id)));
  removeAssets(outdatedIds);
  const unprocessedAssets = month.addAssets(response, !month.getFirstAsset());

  for (const { ids, apply } of changes) {
    const idsToApply = new Set(ids.filter((id) => outdatedIds.has(id)));
    if (idsToApply.size > 0) {
      apply(idsToApply, true);
    }
  }

  return unprocessedAssets;
}

export function replaceAsset(target: TimelineAsset, source: TimelineAsset) {
  Object.assign(target, source, { stack: source.stack ?? target.stack });
}
