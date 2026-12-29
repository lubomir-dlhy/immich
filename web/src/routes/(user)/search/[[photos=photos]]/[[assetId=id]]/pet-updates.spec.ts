import { assetMultiSelectManager } from '#lib/managers/asset-multi-select-manager.svelte.ts';
import { eventManager } from '#lib/managers/event-manager.svelte.ts';
import { searchManager } from '#lib/managers/search-manager.svelte.ts';
import { Route } from '#lib/route.ts';
import { factory } from '#test/unit/factories.ts';
import { test } from '#test/unit/fixtures.ts';
import type { AssetResponseDto, PetResponseDto } from '@immich/sdk';
import { expect } from 'vitest';
import Page from './+page.svelte';
import { load } from './+page.ts';

const pet = {
  id: 'c0a80101-0000-4000-8000-000000000001',
  name: 'Rex',
  species: 'dog',
  assetCount: 3,
} as PetResponseDto;
const unrelatedId = 'c0a80101-0000-4000-8000-000000000002';
let matches: AssetResponseDto[];

test.beforeEach(({ api }) => {
  matches = [3, 2, 1].map((day) => factory.asset({ fileCreatedAt: `2024-01-0${day}T00:00:00.000Z` }));
  api.on({
    getPet: () => ({ json: { ...pet, assetCount: matches.length } }),
    searchAssets: () => ({
      json: { assets: { count: matches.length, items: matches, nextPage: null, nextCursor: null } },
    }),
    searchAssetStatistics: () => ({ json: { total: matches.length } }),
  });
});

test.afterEach(() => {
  searchManager.reset();
  assetMultiSelectManager.clear();
});

const countRequest = { body: { withExif: true, visibility: 'timeline', petIds: [pet.id] } };
const emit = (assetId: string) => eventManager.emit('PetAssignmentsUpdate', { assetIds: [assetId] });

test('keeps the results when another photo was processed', async ({ router, render, settle, api, app }) => {
  await router.goto(Route.search({ petIds: [pet.id] }));
  await render(Page, load);
  await settle();
  const tile = app.gallery.thumbnail(matches[0]).element();

  emit(unrelatedId);
  await settle();

  expect(api.searchAssets.calls).toHaveLength(1);
  expect(api.searchAssetStatistics).toHaveBeenCalledWith(countRequest);
  expect(app.gallery.thumbnail(matches[0]).element()).toBe(tile);
});

test('adds a photo that now matches', async ({ router, render, settle, api, app }) => {
  await router.goto(Route.search({ petIds: [pet.id] }));
  await render(Page, load);
  await settle();
  const added = factory.asset({ fileCreatedAt: '2024-01-02T12:00:00.000Z' });
  matches = [matches[0], added, ...matches.slice(1)];

  emit(added.id);
  await settle();

  await expect.poll(() => app.gallery.thumbnails.all()).toHaveLength(4);
  await expect.element(app.gallery.thumbnail(added)).toBeVisible();
  expect(api.searchAssetStatistics).toHaveBeenCalledWith(countRequest);
  expect(api.searchAssets.calls).toHaveLength(2);
});

test('replaces a shown photo even when the number of matches stays the same', async ({
  router,
  render,
  settle,
  app,
}) => {
  await router.goto(Route.search({ petIds: [pet.id] }));
  await render(Page, load);
  await settle();
  const [removed] = matches;
  const added = factory.asset({ fileCreatedAt: '2024-01-04T00:00:00.000Z' });
  matches = [added, ...matches.slice(1)];

  emit(removed.id);
  await settle();

  await expect.element(app.gallery.thumbnail(added)).toBeVisible();
  await expect.element(app.gallery.thumbnail(removed)).not.toBeInTheDocument();
});

test('ignores pet events in a search without a pet', async ({ router, render, settle, api }) => {
  await router.goto(Route.search({ isFavorite: true }));
  await render(Page, load);
  await settle();

  emit(matches[0].id);
  await settle();

  expect(api.searchAssets.calls).toHaveLength(1);
  expect(api.searchAssetStatistics).not.toHaveBeenCalled();
});
