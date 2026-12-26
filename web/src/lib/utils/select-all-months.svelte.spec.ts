import { AssetMultiSelectManager } from '#lib/managers/asset-multi-select-manager.svelte.ts';
import { TimelineManager } from '#lib/managers/timeline-manager/timeline-manager.svelte.ts';
import { selectAllAssets } from '#lib/utils/asset-utils.ts';
import { toTimelineAsset } from '#lib/utils/timeline-util.ts';
import { factory } from '#test/unit/factories.ts';
import { test } from '#test/unit/fixtures.ts';
import type { Mock } from '#test/unit/mocks/mock.ts';
import type { AssetResponseDto } from '@immich/sdk';
import { toastManager } from '@immich/ui';
import { flushSync } from 'svelte';
import { afterEach, beforeEach, describe, expect, vi } from 'vitest';

const MONTH_COUNT = 12;

describe('selectAllAssets', () => {
  let timelineManager: TimelineManager;
  let assetInteraction: AssetMultiSelectManager;
  let assets: AssetResponseDto[];
  let requested: string[];
  let failing: Set<string>;
  let held: Map<string, () => void>;
  let holdRequests: boolean;

  const selectedIds = () => assetInteraction.assets.map(({ id }) => id);
  const allIds = () => assets.map(({ id }) => id);
  const monthIds = (month: number) =>
    assets.filter(({ fileCreatedAt }) => new Date(fileCreatedAt).getUTCMonth() + 1 === month).map(({ id }) => id);
  const loadingMonths = () => timelineManager.months.filter((month) => month.loader?.loading);
  const release = async (month: number) => {
    await vi.waitFor(() => expect([...held.keys()]).toContain(bucket(month)));
    held.get(bucket(month))!();
    held.delete(bucket(month));
  };
  const releaseAll = () => {
    holdRequests = false;
    for (const respond of held.values()) {
      respond();
    }
    held.clear();
  };
  const bucket = (month: number) => `2024-${String(month).padStart(2, '0')}-01`;

  beforeEach<Pick<Mock, 'api' | 'data'>>(async ({ api, data }) => {
    requested = [];
    failing = new Set();
    held = new Map();
    holdRequests = false;
    assets = Array.from({ length: MONTH_COUNT }, (_, index) => MONTH_COUNT - index).flatMap((month) =>
      [20, 10].flatMap((day) =>
        factory.many(2, () =>
          factory.asset({ fileCreatedAt: `2024-${String(month).padStart(2, '0')}-${day}T12:00:00.000Z` }),
        ),
      ),
    );
    data.addAssets(assets);
    api.on({
      getTimeBucket: async ({ params }) => {
        const timeBucket = params.timeBucket.slice(0, 10);
        requested.push(timeBucket);
        if (holdRequests) {
          await new Promise<void>((resolve) => held.set(timeBucket, resolve));
        }
        if (failing.has(timeBucket)) {
          return { status: 500, json: { message: 'broken month' } };
        }
        return { json: data.timeBucket(params.timeBucket, params) };
      },
    });
    timelineManager = new TimelineManager();
    assetInteraction = new AssetMultiSelectManager();
    await timelineManager.updateViewport({ width: 1588, height: 0 });
  });

  afterEach(() => {
    releaseAll();
    timelineManager.destroy();
    vi.restoreAllMocks();
  });

  test('selects every asset in timeline order', async () => {
    await selectAllAssets(timelineManager, assetInteraction);

    expect(selectedIds()).toEqual(allIds());
    expect(assetInteraction.selectAll).toBe(true);
    expect(assetInteraction.selectedGroup.size).toBe(MONTH_COUNT * 2);
    expect(requested).toHaveLength(MONTH_COUNT);
  });

  test('keeps timeline order when months arrive out of order', async () => {
    holdRequests = true;
    const selection = selectAllAssets(timelineManager, assetInteraction);
    await release(12);
    await release(9);
    await release(10);
    await release(8);
    expect(selectedIds()).toEqual(monthIds(12));
    releaseAll();
    await selection;

    expect(selectedIds()).toEqual(allIds());
  });

  test('loads at most three months at once', async () => {
    holdRequests = true;
    const selection = selectAllAssets(timelineManager, assetInteraction);
    await vi.waitFor(() => expect(held.size).toBe(3));

    for (let month = MONTH_COUNT; month > 0; month--) {
      await release(month);
      await vi.waitFor(() => expect(loadingMonths()).toHaveLength(Math.min(3, month - 1)));
      expect(held.size).toBeLessThanOrEqual(3);
    }
    await selection;

    expect(selectedIds()).toEqual(allIds());
  });

  test('does not recompute the selection for every month', async () => {
    let updates = 0;
    const cleanup = $effect.root(() => {
      $effect(() => {
        void assetInteraction.assets;
        updates++;
      });
    });
    flushSync();
    updates = 0;

    await selectAllAssets(timelineManager, assetInteraction);
    flushSync();
    cleanup();

    expect(selectedIds()).toEqual(allIds());
    expect(updates).toBeLessThan(MONTH_COUNT / 2);
  });

  test('shows waiting months while a later one is still loading', async () => {
    holdRequests = true;
    const selection = selectAllAssets(timelineManager, assetInteraction);
    await release(12);
    await release(11);
    await vi.waitFor(() => expect(selectedIds()).toEqual([...monthIds(12), ...monthIds(11)]));
    releaseAll();
    await selection;
  });

  test('stops and cancels its requests when the selection is cleared', async () => {
    holdRequests = true;
    const selection = selectAllAssets(timelineManager, assetInteraction);
    await release(12);
    await release(11);
    await vi.waitFor(() => expect(held.size).toBe(3));

    assetInteraction.clear();
    expect(loadingMonths()).toHaveLength(0);
    releaseAll();
    await selection;

    expect(selectedIds()).toEqual([]);
    expect(assetInteraction.selectedGroup.size).toBe(0);
    expect(assetInteraction.selectAll).toBe(false);
    expect(requested).toHaveLength(5);
  });

  test('does not touch what is selected after a cancel', async () => {
    holdRequests = true;
    const selection = selectAllAssets(timelineManager, assetInteraction);
    await release(12);
    await vi.waitFor(() => expect(held.size).toBe(3));

    assetInteraction.clear();
    const picked = timelineManager.months[0].getFirstAsset();
    assetInteraction.selectAsset(picked);
    releaseAll();
    await selection;

    expect(selectedIds()).toEqual([picked.id]);
  });

  test('can start again right after a cancel', async () => {
    holdRequests = true;
    const cancelled = selectAllAssets(timelineManager, assetInteraction);
    await release(12);
    await vi.waitFor(() => expect(held.size).toBe(3));

    assetInteraction.clear();
    const selection = selectAllAssets(timelineManager, assetInteraction);
    releaseAll();
    await Promise.all([cancelled, selection]);

    expect(selectedIds()).toEqual(allIds());
    expect(assetInteraction.selectAll).toBe(true);
  });

  test('ignores a second start while it is running', async () => {
    await Promise.all([
      selectAllAssets(timelineManager, assetInteraction),
      selectAllAssets(timelineManager, assetInteraction),
    ]);

    expect(selectedIds()).toEqual(allIds());
    expect(requested).toHaveLength(MONTH_COUNT);
  });

  test('clears the selection when a single asset is toggled while it is running', async () => {
    holdRequests = true;
    const selection = selectAllAssets(timelineManager, assetInteraction);
    await release(12);
    await vi.waitFor(() => expect(held.size).toBe(3));

    assetInteraction.removeAssetFromMultiselectGroup(monthIds(12)[0]);
    assetInteraction.selectAll = false;
    releaseAll();
    await selection;

    expect(selectedIds()).toEqual([]);
  });

  test('stops when the timeline is destroyed', async () => {
    holdRequests = true;
    const selection = selectAllAssets(timelineManager, assetInteraction);
    await release(12);
    await vi.waitFor(() => expect(held.size).toBe(3));

    timelineManager.destroy();
    releaseAll();
    await selection;

    expect(selectedIds()).toEqual([]);
    expect(requested).toHaveLength(4);
  });

  test('clears the selection when the timeline is reloaded with other options', async () => {
    holdRequests = true;
    const selection = selectAllAssets(timelineManager, assetInteraction);
    await release(12);
    await vi.waitFor(() => expect(held.size).toBe(3));

    await timelineManager.updateOptions({ isFavorite: false });
    releaseAll();
    await selection;

    expect(selectedIds()).toEqual([]);
    expect(assetInteraction.selectAll).toBe(false);
  });

  test('reports a month that fails to load once and recovers on the next try', async ({ logger }) => {
    const toast = vi.spyOn(toastManager, 'danger');
    failing.add(bucket(7));
    await selectAllAssets(timelineManager, assetInteraction);

    expect(toast).toHaveBeenCalledOnce();
    expect(logger.error).toHaveBeenCalledWith(/handleError/);
    expect(selectedIds()).toEqual(allIds().filter((id) => !monthIds(7).includes(id)));

    failing.clear();
    assetInteraction.clear();
    await selectAllAssets(timelineManager, assetInteraction);

    expect(selectedIds()).toEqual(allIds());
  });

  test('loads a month again when scrolling cancels it', async ({ logger }) => {
    holdRequests = true;
    const selection = selectAllAssets(timelineManager, assetInteraction);
    await release(12);
    await vi.waitFor(() => expect(held.size).toBe(3));

    timelineManager.months[1].cancel();
    releaseAll();
    await selection;

    expect(selectedIds()).toEqual(allIds());
    expect(logger.error.calls).toHaveLength(0);
  });

  test('follows assets that arrive and disappear while it is running', async () => {
    holdRequests = true;
    const selection = selectAllAssets(timelineManager, assetInteraction);
    await release(12);
    await release(11);
    await vi.waitFor(() => expect(timelineManager.months[1].isLoaded).toBe(true));

    const [removed] = monthIds(11);
    const added = factory.asset({ fileCreatedAt: '2023-05-10T12:00:00.000Z' });
    timelineManager.removeAssets([removed]);
    timelineManager.upsertAssets([toTimelineAsset(added)]);
    releaseAll();
    await selection;

    expect(selectedIds()).toEqual([...allIds().filter((id) => id !== removed), added.id]);
  });
});
