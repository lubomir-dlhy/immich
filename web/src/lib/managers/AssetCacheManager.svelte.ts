import { authManager } from '#lib/managers/auth-manager.svelte.ts';
import { eventManager } from '#lib/managers/event-manager.svelte.ts';
import { getAssetInfoQuery, type AssetInfoParams } from '#lib/queries/asset.query.ts';
import { queryClient } from '#lib/queries/client.ts';
import { getAssetPets } from '@immich/sdk';

const defaultSerializer = <K>(params: K) => JSON.stringify(params);

class AsyncCache<K, V> {
  #cache = new Map<string, V>();
  #pending = new Map<string, Promise<V>>();

  constructor(private fetcher: (params: K) => Promise<V>) {}

  async getOrFetch(params: K, updateCache: boolean): Promise<V> {
    const cacheKey = defaultSerializer(params);

    const cached = this.#cache.get(cacheKey);
    if (cached) {
      return cached;
    }

    const pending = this.#pending.get(cacheKey);
    if (pending) {
      return pending;
    }

    const request = this.fetcher(params);
    this.#pending.set(cacheKey, request);
    try {
      const value = await request;
      if (value && updateCache && this.#pending.get(cacheKey) === request) {
        this.#cache.set(cacheKey, value);
      }
      return value;
    } finally {
      if (this.#pending.get(cacheKey) === request) {
        this.#pending.delete(cacheKey);
      }
    }
  }

  clearKey(params: K) {
    const cacheKey = defaultSerializer(params);
    this.#cache.delete(cacheKey);
    this.#pending.delete(cacheKey);
  }

  clear() {
    this.#cache.clear();
    this.#pending.clear();
  }
}

class AssetCacheManager {
  #assetCache = new AsyncCache((params: AssetInfoParams) => queryClient.query(getAssetInfoQuery(params)));
  #petCache = new AsyncCache(getAssetPets);

  constructor() {
    eventManager.on({
      AssetEditsApplied: (assetId) => {
        this.invalidateAsset(assetId);
      },
      AssetUpdate: (asset) => {
        this.invalidateAsset(asset.id);
      },
    });
  }

  async getAsset({ id, key, slug }: { id: string; key?: string; slug?: string }, updateCache = true) {
    return this.#assetCache.getOrFetch({ id, key, slug }, updateCache);
  }

  async getAssetPets(id: string) {
    return this.#petCache.getOrFetch({ id }, true);
  }

  invalidateAsset(id: string) {
    const { key, slug } = authManager.params;
    this.#assetCache.clearKey({ id, key, slug });
    this.#petCache.clearKey({ id });
  }

  clearAssetCache() {
    this.#assetCache.clear();
  }

  clearPetCache() {
    this.#petCache.clear();
  }

  invalidate() {
    this.clearAssetCache();
    this.clearPetCache();
  }
}

export const assetCacheManager = new AssetCacheManager();
