import { AssetMultiSelectManager } from '#lib/managers/asset-multi-select-manager.svelte.ts';
import { TimelineManager } from '#lib/managers/timeline-manager/timeline-manager.svelte.ts';
import { selectAllAssets } from '#lib/utils/asset-utils.ts';
import { toTimelineAsset } from '#lib/utils/timeline-util.ts';
import { factory } from '#test/unit/factories.ts';
import { test } from '#test/unit/fixtures.ts';
import type { Mock } from '#test/unit/mocks/mock.ts';
import type { AssetResponseDto, TimeBucketAssetResponseDto } from '@immich/sdk';
import { describe, expect } from 'vitest';

type SelectAll = typeof selectAllAssets;

const RUNS = 40;
const MONTHS = Array.from({ length: 10 }, (_, index) => `2024-${String(10 - index).padStart(2, '0')}`);

const selectOneByOne: SelectAll = async (timelineManager, assetInteraction) => {
  assetInteraction.selectAll = true;
  for (const month of timelineManager.months) {
    if (!month.isLoaded) {
      await timelineManager.loadTimelineMonth(month.yearMonth);
    }
    if (!assetInteraction.selectAll) {
      assetInteraction.clear();
      return;
    }
    assetInteraction.selectAssets([...month.assetsIterator()]);
  }
};

const createRandom = (seed: number) => () => {
  seed = (seed * 48_271) % 2_147_483_647;
  return seed / 2_147_483_647;
};

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const toBucket = (assets: AssetResponseDto[]) =>
  ({
    ...Object.fromEntries(
      (
        ['id', 'ownerId', 'createdAt', 'fileCreatedAt', 'isFavorite', 'isTrashed', 'visibility', 'thumbhash'] as const
      ).map((key) => [key, assets.map((asset) => asset[key])]),
    ),
    ...Object.fromEntries(
      ['duration', 'projectionType', 'livePhotoVideoId', 'city', 'country', 'stack'].map((key) => [
        key,
        assets.map(() => null),
      ]),
    ),
    localOffsetHours: assets.map(() => 0),
    ratio: assets.map(() => 1),
    isImage: assets.map(() => true),
  }) as unknown as TimeBucketAssetResponseDto;

const run = async (api: Mock['api'], selectAll: SelectAll, seed: number) => {
  const random = createRandom(seed);
  const pick = <T>(items: T[]) => items[Math.floor(random() * items.length)];
  const createAsset = () =>
    factory.asset({
      fileCreatedAt: `${pick(MONTHS)}-${String(1 + Math.floor(random() * 27)).padStart(2, '0')}T12:00:00.000Z`,
    });
  const sorted = (assets: Iterable<AssetResponseDto>) =>
    [...assets].toSorted((a, b) => b.fileCreatedAt.localeCompare(a.fileCreatedAt));

  const server = new Map(Array.from({ length: 60 }, createAsset).map((asset) => [asset.id, asset]));
  const initial = sorted(server.values()).map(({ id }) => id);
  const listed = new Set(initial);
  const touched = new Set<string>();
  const latency = Array.from({ length: 200 }, () => random() * 6);
  let requests = 0;
  api.on({
    getTimeBuckets: () => ({
      json: MONTHS.map((month) => ({
        timeBucket: `${month}-01`,
        count: [...server.values()].filter(({ fileCreatedAt }) => fileCreatedAt.startsWith(month)).length,
      })),
    }),
    getTimeBucket: async ({ params }) => {
      const delay = latency[requests++ % latency.length];
      await wait(delay / 2);
      const json = toBucket(
        sorted(server.values()).filter(({ fileCreatedAt }) => fileCreatedAt.startsWith(params.timeBucket.slice(0, 7))),
      );
      await wait(delay / 2);
      return { json };
    },
  });

  const timelineManager = new TimelineManager();
  const assetInteraction = new AssetMultiSelectManager();
  await timelineManager.updateViewport({ width: 1588, height: 0 });

  const changes = [
    () => {
      const { id } = pick([...server.values()]);
      touched.add(id);
      server.delete(id);
      timelineManager.removeAssets([id]);
    },
    () => {
      const asset = createAsset();
      touched.add(asset.id);
      listed.add(asset.id);
      server.set(asset.id, asset);
      timelineManager.upsertAssetsFromLiveEvent([toTimelineAsset(asset)]);
    },
    () => {
      const asset = { ...pick([...server.values()]), fileCreatedAt: createAsset().fileCreatedAt };
      touched.add(asset.id);
      server.set(asset.id, asset);
      timelineManager.upsertAssetsFromLiveEvent([toTimelineAsset(asset)]);
    },
  ];
  let stop: string | undefined = pick([undefined, undefined, 'clear', 'toggle', 'leave']);

  let isRunning = true;
  const selection = selectAll(timelineManager, assetInteraction).finally(() => (isRunning = false));
  for (let index = 0; index < 6; index++) {
    await wait(random() * 5);
    if (!isRunning) {
      stop = index > 3 ? stop : undefined;
      break;
    }
    pick(changes)();
    if (index === 3 && stop) {
      if (stop === 'clear') {
        assetInteraction.clear();
      } else if (stop === 'toggle') {
        assetInteraction.selectAll = false;
      } else {
        timelineManager.destroy();
        assetInteraction.clear();
      }
    }
  }
  await selection;
  await wait(10);
  const shown = timelineManager.months.flatMap((month) => month.getAssets()).map(({ id }) => id);
  timelineManager.destroy();

  const selected = assetInteraction.assets.map(({ id }) => id);
  return { stop, selected, shown, listed, touched, initial, server };
};

describe('selectAllAssets with changes in random order', () => {
  test('selects what loading one month at a time selects', async ({ api }) => {
    for (let seed = 1; seed <= RUNS; seed++) {
      for (const selectAll of [selectOneByOne, selectAllAssets]) {
        const { stop, selected, shown, listed, touched } = await run(api, selectAll, seed * 7919);
        const context = `seed ${seed} ${selectAll.name} ${stop}`;

        if (stop) {
          expect(selected, context).toEqual([]);
          continue;
        }
        expect(new Set(selected).size, context).toBe(selected.length);
        expect(
          selected.filter((id) => !listed.has(id)),
          context,
        ).toEqual([]);
        expect(selected.filter((id) => !touched.has(id)).toSorted(), context).toEqual(
          shown.filter((id) => !touched.has(id)).toSorted(),
        );
      }
    }
  });
});
