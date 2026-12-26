import { assetMultiSelectManager } from '#lib/managers/asset-multi-select-manager.svelte.ts';
import { eventManager } from '#lib/managers/event-manager.svelte.ts';
import { TimelineManager } from '#lib/managers/timeline-manager/timeline-manager.svelte.ts';
import { Route } from '#lib/route.ts';
import type { MockData } from '#test/common/data.ts';
import type { Handlers } from '#test/common/types.ts';
import { factory } from '#test/unit/factories.ts';
import { test } from '#test/unit/fixtures.ts';
import type { AssetResponseDto } from '@immich/sdk';
import { tick } from 'svelte';
import { afterEach, beforeEach, describe, expect, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import Page from './+page.svelte';
import { load } from './+page.ts';

const addMonths = (data: MockData, months: number) => {
  const assets: AssetResponseDto[] = [];
  for (let month = months; month >= 1; month--) {
    for (let day = 16; day >= 1; day--) {
      const fileCreatedAt = `2024-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}T12:00:00.000Z`;
      assets.push(factory.asset({ fileCreatedAt, width: 4000, height: 4000 }));
    }
  }
  data.addAssets(assets);
  return assets;
};

const ids = (assets: { id: string }[]) => assets.map(({ id }) => id);
const candidateIds = () => ids(assetMultiSelectManager.candidates);
const monthOf = (asset: AssetResponseDto) => `${asset.fileCreatedAt.slice(0, 7)}-01T00:00:00.000Z`;

const thumbnail = (asset: AssetResponseDto) => document.querySelector(`[data-asset="${CSS.escape(asset.id)}"]`);

const show = async (asset: AssetResponseDto, assets: AssetResponseDto[]) => {
  const grid = document.querySelector('#asset-grid')!;
  if (!thumbnail(asset)) {
    grid.scrollTop = (assets.indexOf(asset) / assets.length) * grid.scrollHeight;
  }
  await vi.waitFor(
    () => {
      if (!thumbnail(asset)) {
        const first = document.querySelector<HTMLElement>('[data-asset]')?.dataset.asset;
        grid.scrollTop += assets.findIndex(({ id }) => id === first) > assets.indexOf(asset) ? -200 : 200;
      }
      expect(thumbnail(asset)).not.toBeNull();
    },
    { timeout: 5000 },
  );
  return thumbnail(asset)!;
};

const hover = async (asset: AssetResponseDto, assets: AssetResponseDto[]) => {
  const element = await show(asset, assets);
  element.dispatchEvent(new MouseEvent('mouseenter'));
};

const select = async (asset: AssetResponseDto, assets: AssetResponseDto[]) => {
  const element = await show(asset, assets);
  element.dispatchEvent(new KeyboardEvent('keydown', { key: 'x', bubbles: true }));
};

const holdShift = () => userEvent.keyboard('{Shift>}');
const releaseShift = () => userEvent.keyboard('{/Shift}');

describe('shift range selection', () => {
  beforeEach(async () => {
    await page.viewport(1000, 600);
    const style = document.createElement('style');
    style.textContent = '#asset-grid { height: 600px; width: 1000px; overflow-y: auto; }';
    document.head.append(style);
    return () => style.remove();
  });

  afterEach(async () => {
    await releaseShift();
    assetMultiSelectManager.clear();
    vi.restoreAllMocks();
  });

  for (const direction of ['down', 'up'] as const) {
    test(`previews and selects months that were not loaded, going ${direction}`, async ({
      data,
      router,
      render,
      settle,
      api,
    }) => {
      const assets = addMonths(data, 8);
      const [start, end] = direction === 'down' ? [assets[2], assets[100]] : [assets[100], assets[2]];
      const range = ids(assets.slice(2, 101));
      await router.goto(Route.photos());
      await render(Page, load);
      await settle();
      await select(start, assets);
      await settle();
      await settle();
      expect(api.getTimeBucket.calls.length).toBeLessThan(8);

      await holdShift();
      await hover(end, assets);
      await vi.waitFor(() => expect(candidateIds()).toEqual(range));

      await select(end, assets);
      await settle();
      expect(candidateIds()).toEqual([]);
      expect(ids(assetMultiSelectManager.assets)).toEqual(
        direction === 'down' ? range : [start.id, ...range.slice(0, -1)],
      );
    });
  }

  test('walks the range once per hover and does not copy it', async ({ data, router, render, settle }) => {
    const assets = addMonths(data, 1);
    await router.goto(Route.photos());
    await render(Page, load);
    await settle();
    await select(assets[0], assets);
    await holdShift();
    await hover(assets[3], assets);
    await settle();
    const retrieveRange = vi.spyOn(TimelineManager.prototype, 'retrieveRange');
    const [first] = assetMultiSelectManager.candidates;

    await hover(assets[5], assets);
    await settle();

    expect(candidateIds()).toEqual(ids(assets.slice(0, 6)));
    expect(retrieveRange).toHaveBeenCalledTimes(1);
    expect(assetMultiSelectManager.candidates[0]).toBe(first);
  });

  const blockMonth = (data: MockData, blocked: string) => {
    let release = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    const getTimeBucket: Handlers['getTimeBucket'] = async ({ params }) => {
      if (params.timeBucket === blocked) {
        await gate;
      }
      return { json: data.timeBucket(params.timeBucket, params) };
    };
    return { release: () => release(), getTimeBucket };
  };

  test('a slow earlier hover does not replace the current range', async ({ data, router, render, settle, api }) => {
    const assets = addMonths(data, 8);
    const { release, getTimeBucket } = blockMonth(data, monthOf(assets[64]));
    api.on({ getTimeBucket });
    await router.goto(Route.photos());
    await render(Page, load);
    await settle();
    await select(assets[0], assets);

    await holdShift();
    await hover(assets[120], assets);
    await tick();
    await hover(assets[3], assets);
    await vi.waitFor(() => expect(candidateIds()).toEqual(ids(assets.slice(0, 4))));

    release();
    await settle();
    expect(candidateIds()).toEqual(ids(assets.slice(0, 4)));
  });

  test('releasing shift drops a range that is still loading', async ({ data, router, render, settle, api }) => {
    const assets = addMonths(data, 8);
    const { release, getTimeBucket } = blockMonth(data, monthOf(assets[64]));
    api.on({ getTimeBucket });
    await router.goto(Route.photos());
    await render(Page, load);
    await settle();
    await select(assets[0], assets);

    await holdShift();
    await hover(assets[120], assets);
    await tick();
    await releaseShift();
    release();
    await settle();

    expect(candidateIds()).toEqual([]);
  });

  test('a photo deleted during the preview leaves the range', async ({ data, router, render, settle }) => {
    const assets = addMonths(data, 1);
    await router.goto(Route.photos());
    await render(Page, load);
    await settle();
    await select(assets[0], assets);
    await holdShift();
    await hover(assets[4], assets);
    await settle();

    eventManager.emit('AssetsDelete', [assets[2].id]);

    await vi.waitFor(() => expect(candidateIds()).toEqual(ids([assets[0], assets[1], assets[3], assets[4]])));
  });

  test('selected photos keep the state they had when selected', async ({ data, router, render, settle }) => {
    const assets = addMonths(data, 1);
    await router.goto(Route.photos());
    await render(Page, load);
    await settle();
    await select(assets[0], assets);
    await holdShift();
    await hover(assets[4], assets);
    await settle();
    await select(assets[4], assets);
    await settle();

    eventManager.emit('AssetsUpdate', { ids: [assets[2].id], isFavorite: true });

    expect(assetMultiSelectManager.assets.find(({ id }) => id === assets[2].id)?.isFavorite).toBe(false);
  });
});
