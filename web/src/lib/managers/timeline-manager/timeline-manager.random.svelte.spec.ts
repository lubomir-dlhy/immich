import { eventManager } from '#lib/managers/event-manager.svelte.ts';
import { updateGeometry } from '#lib/managers/timeline-manager/internal/layout-support.svelte.ts';
import { toTimelineAsset } from '#lib/utils/timeline-util.ts';
import { factory } from '#test/unit/factories.ts';
import { test } from '#test/unit/fixtures.ts';
import type { Mock } from '#test/unit/mocks/mock.ts';
import {
  AssetOrder,
  AssetVisibility,
  type AssetResponseDto,
  type StackResponseDto,
  type TimeBucketAssetResponseDto,
} from '@immich/sdk';
import { isEqual } from 'lodash-es';
import { describe, expect } from 'vitest';
import { TimelineManager } from './timeline-manager.svelte';
import type { TimelineManagerOptions } from './types';

const SEEDS = 8;
const STEPS = 45;
const ME = 'me';
const PARTNER = 'partner';

type Row = AssetResponseDto & { inScope: boolean };

const views: Record<string, TimelineManagerOptions> = {
  timeline: { visibility: AssetVisibility.Timeline, withStacked: true, withPartners: true },
  album: { albumId: 'album' },
  albumOldestFirst: { albumId: 'album', order: AssetOrder.Asc },
  person: { personId: 'person', visibility: AssetVisibility.Timeline },
  favorites: { isFavorite: true, withStacked: true },
  archive: { visibility: AssetVisibility.Archive },
  trash: { isTrashed: true },
  partner: { userId: PARTNER, visibility: AssetVisibility.Timeline, withStacked: true },
};

const randomFrom = (seed: number) => () => {
  seed = (seed * 48_271) % 2_147_483_647;
  return seed / 2_147_483_647;
};

const nextTask = () => new Promise((resolve) => setTimeout(resolve, 0));
const monthOf = (date: string) => `${date.slice(0, 7)}-01`;

class World {
  readonly rows = new Map<string, Row>();
  readonly responses: ((isFailed?: boolean) => void)[] = [];
  readonly events: (() => void)[] = [];
  readonly dateChanges = new Set<() => void>();
  readonly managers: TimelineManager[] = [];
  readonly random: () => number;
  batch: { add: AssetResponseDto[]; update: AssetResponseDto[]; remove: string[] } = {
    add: [],
    update: [],
    remove: [],
  };
  holdResponses = false;
  requests: string[] = [];
  #sequence = 0;

  constructor(
    seed: number,
    readonly options: TimelineManagerOptions,
  ) {
    this.random = randomFrom(seed);
  }

  int(max: number) {
    return Math.floor(this.random() * max);
  }

  pick<T>(items: T[]) {
    return items[this.int(items.length)];
  }

  date() {
    this.#sequence++;
    const day = 1 + this.int(4) * 7;
    const time = new Date(Date.UTC(2024, this.int(12), day, this.int(24), this.int(60), 0, this.#sequence));
    return time.toISOString();
  }

  create() {
    const { options } = this;
    const date = this.date();
    const row = {
      ...factory.asset({
        fileCreatedAt: date,
        localDateTime: date,
        ownerId: options.userId ?? ME,
        isFavorite: !!options.isFavorite && this.random() < 0.8,
        isTrashed: !!options.isTrashed && this.random() < 0.8,
        visibility:
          options.visibility === AssetVisibility.Archive && this.random() < 0.8
            ? AssetVisibility.Archive
            : AssetVisibility.Timeline,
      }),
      stack: null,
      inScope: this.random() < 0.8,
    };
    this.rows.set(row.id, row);
    return row;
  }

  visible() {
    const { options } = this;
    const scoped = !!options.albumId || !!options.personId;
    const isAsc = options.order === AssetOrder.Asc;
    return [...this.rows.values()]
      .filter(
        (row) =>
          (!scoped || row.inScope) &&
          row.isTrashed === !!options.isTrashed &&
          (options.isFavorite === undefined || row.isFavorite === options.isFavorite) &&
          (options.visibility === undefined
            ? row.visibility !== AssetVisibility.Locked
            : row.visibility === options.visibility) &&
          (!options.withStacked || !row.stack || row.stack.primaryAssetId === row.id),
      )
      .sort((a, b) => (isAsc ? 1 : -1) * a.fileCreatedAt.localeCompare(b.fileCreatedAt));
  }

  buckets() {
    const counts = new Map<string, number>();
    for (const { fileCreatedAt } of this.visible()) {
      counts.set(monthOf(fileCreatedAt), (counts.get(monthOf(fileCreatedAt)) ?? 0) + 1);
    }
    return [...counts].map(([timeBucket, count]) => ({ timeBucket, count }));
  }

  bucket(timeBucket: string): TimeBucketAssetResponseDto {
    const rows = this.visible().filter(({ fileCreatedAt }) => monthOf(fileCreatedAt) === timeBucket.slice(0, 10));
    const empty = rows.map(() => null);
    return {
      id: rows.map(({ id }) => id),
      ownerId: rows.map(({ ownerId }) => ownerId),
      ratio: rows.map((row) => toTimelineAsset(row).ratio),
      thumbhash: rows.map(({ thumbhash }) => thumbhash),
      createdAt: rows.map(({ createdAt }) => createdAt),
      fileCreatedAt: rows.map(({ fileCreatedAt }) => fileCreatedAt),
      localOffsetHours: rows.map(() => 0),
      isFavorite: rows.map(({ isFavorite }) => isFavorite),
      isTrashed: rows.map(({ isTrashed }) => isTrashed),
      isImage: rows.map(() => true),
      duration: empty,
      projectionType: empty,
      livePhotoVideoId: empty,
      city: empty,
      country: empty,
      visibility: rows.map(({ visibility }) => visibility),
      stack: rows.map(({ stack }) => (this.options.withStacked && stack ? [stack.id, String(stack.assetCount)] : null)),
    };
  }

  serve(api: Mock['api']) {
    api.on({
      getTimeBuckets: () => ({ json: this.buckets() }),
      getTimeBucket: ({ params }) => {
        const json = this.bucket(params.timeBucket);
        this.requests.push(params.timeBucket);
        if (!this.holdResponses) {
          return { json };
        }
        return new Promise((resolve) => {
          this.responses.push((isFailed) => {
            while (this.events.some((event) => this.dateChanges.has(event))) {
              this.deliver();
            }
            resolve(isFailed ? { status: 500 } : { json });
          });
        });
      },
    });
  }

  emit(event: () => void) {
    this.events.push(event);
  }

  deliver() {
    this.events.shift()?.();
  }

  flushBatch() {
    const { add, update, remove } = this.batch;
    this.batch = { add: [], update: [], remove: [] };
    if (this.options.albumId || this.options.personId) {
      return;
    }
    for (const manager of this.managers) {
      manager.upsertAssetsFromLiveEvent(add.map((asset) => toTimelineAsset(asset)));
      manager.upsertAssetsFromLiveEvent(update.map((asset) => toTimelineAsset(asset)));
      manager.removeAssets(remove);
    }
  }

  updated(row: Row, localEvent?: () => void) {
    const { inScope: _, ...asset } = row;
    const snapshot = { ...asset, stack: undefined };
    this.emit(() => {
      localEvent?.();
      this.batch.update.push(snapshot);
      eventManager.emit('AssetUpdate', snapshot);
    });
  }

  timelineMonthOf(date: string) {
    const [year, month] = date.split('-').map(Number);
    return this.managers[0].months.find(({ yearMonth }) => yearMonth.year === year && yearMonth.month === month);
  }

  canChangeDate(row: Row, date: string) {
    const current = this.timelineMonthOf(row.fileCreatedAt);
    if (this.options.albumId || this.options.personId) {
      const target = this.timelineMonthOf(date);
      return !!current?.isLoading && !!target && !target.isLoaded && !target.isLoading;
    }
    return !current?.isLoaded;
  }

  change() {
    const visible = this.visible();
    const row =
      visible.length > 0 && this.random() < 0.85
        ? this.pick(visible)
        : this.pick([...this.rows.values()].filter((row) => !row.stack));
    if (!row || row.visibility === AssetVisibility.Locked) {
      return;
    }
    const kind = this.pick(['favorite', 'date', 'upload', 'remove', 'archive', 'lock', 'restore', 'stack', 'unstack']);
    const isStacked = !!row.stack;
    if (row.isTrashed && !this.options.isTrashed && (kind === 'favorite' || kind === 'date')) {
      return;
    }
    switch (kind) {
      case 'favorite': {
        row.isFavorite = !row.isFavorite;
        const { id, isFavorite } = row;
        if (this.random() < 0.5 && !(this.options.isFavorite && isFavorite)) {
          this.updated(row, () => eventManager.emit('AssetsUpdate', { ids: [id], isFavorite }));
        } else if (isStacked) {
          row.isFavorite = !row.isFavorite;
        } else {
          this.updated(row);
        }
        break;
      }
      case 'date': {
        const date = this.date();
        if (!isStacked && this.canChangeDate(row, date)) {
          row.fileCreatedAt = row.localDateTime = date;
          this.updated(row);
          this.dateChanges.add(this.events.at(-1)!);
        }
        break;
      }
      case 'upload': {
        const { inScope: _, ...asset } = this.create();
        if (this.options.albumId || this.options.personId) {
          this.rows.get(asset.id)!.inScope = false;
        }
        this.emit(() => void this.batch.add.push(asset));
        break;
      }
      case 'remove': {
        if (!isStacked) {
          const { id } = row;
          if (row.isTrashed) {
            this.rows.delete(id);
          } else if (!this.options.isTrashed) {
            row.isTrashed = true;
          }
          if (row.isTrashed) {
            this.emit(() => {
              this.batch.remove.push(id);
              eventManager.emit('AssetsDelete', [id]);
            });
          }
        }
        break;
      }
      case 'restore': {
        if (row.isTrashed) {
          row.isTrashed = false;
          const { inScope, ...asset } = row;
          this.emit(() => {
            this.flushBatch();
            for (const manager of this.managers) {
              if (this.options.isTrashed) {
                manager.removeAssets([asset.id]);
              } else if (inScope || !(this.options.albumId || this.options.personId)) {
                manager.upsertAssets([toTimelineAsset(asset)]);
              }
            }
          });
        }
        break;
      }
      case 'archive': {
        if (!isStacked && !row.isTrashed && !this.options.albumId && !this.options.personId) {
          const isArchived = row.visibility === AssetVisibility.Archive;
          row.visibility = isArchived ? AssetVisibility.Timeline : AssetVisibility.Archive;
          const { inScope: _, ...asset } = row;
          if (isArchived) {
            this.updated(row, () => eventManager.emit('AssetsUnarchive', [toTimelineAsset(asset)]));
          } else if (this.options.visibility === AssetVisibility.Archive) {
            this.updated(row);
          } else {
            this.updated(row, () => eventManager.emit('AssetsArchive', [asset.id]));
          }
        }
        break;
      }
      case 'lock': {
        if (!isStacked && !row.isTrashed && this.options.visibility) {
          row.visibility = AssetVisibility.Locked;
          const { id } = row;
          this.updated(row);
          this.emit(() => {
            for (const manager of this.managers) {
              manager.removeAssets([id]);
            }
          });
        }
        break;
      }
      case 'stack': {
        const other = this.pick(visible);
        const free = (asset?: Row) => asset && !asset.stack && !asset.isTrashed;
        if (other && other !== row && free(row) && free(other) && visible.includes(row)) {
          const stack = { id: crypto.randomUUID(), primaryAssetId: row.id, assetCount: 2 };
          row.stack = other.stack = stack;
          const dto = { ...stack, assets: [{ ...row }, { ...other }] } as unknown as StackResponseDto;
          this.emit(() => {
            this.flushBatch();
            eventManager.emit('StackCreate', dto);
          });
        }
        break;
      }
      case 'unstack': {
        if (row.stack) {
          const { stack } = row;
          const members = [...this.rows.values()].filter((asset) => asset.stack?.id === stack.id);
          for (const member of members) {
            member.stack = null;
          }
          const dto = { ...stack, assets: members.map((member) => ({ ...member })) } as unknown as StackResponseDto;
          this.emit(() => {
            this.flushBatch();
            eventManager.emit('StackDelete', dto);
          });
        }
        break;
      }
    }
  }

  async open() {
    const manager = new TimelineManager();
    const element = {
      scrollTop: 0,
      scrollTo: ({ top }: { top: number }) => (element.scrollTop = Math.max(0, top)),
      scrollBy: (_: number, y: number) => (element.scrollTop = Math.max(0, element.scrollTop + y)),
    };
    manager.scrollableElement = element as unknown as HTMLElement;
    await manager.updateOptions(this.options);
    await manager.updateViewport({ width: 1200, height: 700 });
    return manager;
  }
}

const loadAll = async (manager: TimelineManager) => {
  for (const { yearMonth } of manager.months) {
    await manager.loadTimelineMonth(yearMonth, { cancelable: false });
  }
};

const describeMonths = (manager: TimelineManager) => {
  const months = [];
  for (const month of manager.months) {
    updateGeometry(manager, month, { invalidateHeight: true, noDefer: true });
    if (month.assetsCount === 0) {
      expect(month.height).toBe(0);
      continue;
    }
    months.push({
      month: month.viewId,
      count: month.assetsCount,
      height: month.height,
      days: month.timelineDays.map(({ day, height, viewerAssets }) => ({
        day,
        height,
        assets: viewerAssets.map(({ asset }) => [
          asset.id,
          asset.isFavorite,
          asset.visibility,
          asset.stack?.assetCount,
        ]),
      })),
    });
  }
  return months;
};

describe('TimelineManager with live changes in random order', () => {
  test.for(Object.keys(views))(
    '%s shows the same months as a fresh page',
    { timeout: 60_000 },
    async (view, { api, logger }) => {
      const differentSeeds: number[] = [];
      for (let seed = 1; seed <= SEEDS; seed++) {
        const world = new World(seed, views[view]);
        for (let i = 0; i < 60; i++) {
          world.create();
        }
        world.serve(api);
        world.holdResponses = true;
        const sut = await world.open();
        world.managers.push(sut);

        for (let step = 0; step < STEPS; step++) {
          const roll = world.random();
          if (roll < 0.4) {
            world.change();
          } else if (roll < 0.65) {
            world.deliver();
          } else if (roll < 0.72) {
            world.flushBatch();
          } else if (roll < 0.85) {
            world.responses.splice(world.int(world.responses.length), 1)[0]?.(world.random() < 0.1);
          } else if (roll < 0.95) {
            sut.scrollTo(world.random() * sut.maxScroll);
          } else {
            void sut.loadTimelineMonth(world.pick(sut.months)?.yearMonth ?? { year: 2024, month: 1 }, {
              cancelable: false,
            });
          }
          await nextTask();
        }
        while (world.events.length > 0) {
          world.deliver();
        }
        world.flushBatch();
        world.holdResponses = false;
        for (const respond of world.responses.splice(0)) {
          respond();
        }
        await nextTask();
        await loadAll(sut);

        const { length } = world.requests;
        await loadAll(sut);
        expect(world.requests).toHaveLength(length);

        const fresh = await world.open();
        await loadAll(fresh);
        if (!isEqual(describeMonths(sut), describeMonths(fresh))) {
          differentSeeds.push(seed);
        }
        sut.destroy();
        fresh.destroy();
      }
      expect(differentSeeds).toEqual([]);
      expect(logger.error).toHaveBeenCalledWith(/handleError/);
    },
  );
});
