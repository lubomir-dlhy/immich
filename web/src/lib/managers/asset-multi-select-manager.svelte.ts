import { authManager } from '#lib/managers/auth-manager.svelte.ts';
import { eventManager } from '#lib/managers/event-manager.svelte.ts';
import type { TimelineAsset } from '#lib/managers/timeline-manager/types.ts';
import { AssetVisibility } from '@immich/sdk';
import { SvelteMap, SvelteSet } from 'svelte/reactivity';

type AssetMultiSelectOptions = {
  resetOnNavigate?: boolean;
};
export class AssetMultiSelectManager {
  #selectedMap = new SvelteMap<string, TimelineAsset>();
  #selectAllController?: AbortController;
  #userId = $derived(authManager.authenticated ? authManager.user.id : undefined);

  selectAll = $state(false);
  startAsset = $state<TimelineAsset | null>(null);

  selectedGroup = new SvelteSet<string>();

  candidates = $state.raw<TimelineAsset[]>([]);
  #candidateIds = $state.raw<Set<string>>();

  selectionActive = $derived(this.#selectedMap.size > 0);

  assets = $derived(Array.from(this.#selectedMap.values()));
  ownedAssets = $derived.by(() => {
    const userId = this.#userId;
    return userId === undefined ? this.assets : this.assets.filter((asset) => asset.ownerId === userId);
  });

  isAllTrashed = $derived(this.assets.every((asset) => asset.isTrashed));
  isAllArchived = $derived(this.assets.every((asset) => asset.visibility === AssetVisibility.Archive));
  isAllFavorite = $derived(this.assets.every((asset) => asset.isFavorite));
  isAllUserOwned = $derived.by(() => {
    const userId = this.#userId;
    return userId !== undefined && this.assets.every((asset) => asset.ownerId === userId);
  });

  #unsubscribe?: () => void;

  constructor(options?: AssetMultiSelectOptions) {
    const { resetOnNavigate = false } = options ?? {};
    if (resetOnNavigate) {
      this.#unsubscribe = eventManager.on({ AppNavigate: () => this.clear() });
    }
  }

  destroy() {
    this.#unsubscribe?.();
  }

  getOwnedAssets() {
    return authManager.authenticated
      ? this.assets.filter((asset) => asset.ownerId === authManager.user.id)
      : this.assets;
  }

  hasSelectedAsset(assetId: string) {
    return this.#selectedMap.has(assetId);
  }

  hasSelectionCandidate(assetId: string) {
    return this.#candidateIds?.has(assetId) ?? false;
  }

  selectAsset(asset: TimelineAsset) {
    this.#selectedMap.set(asset.id, asset);
  }

  selectAssets(assets: TimelineAsset[]) {
    for (const asset of assets) {
      this.selectAsset(asset);
    }
  }

  removeAssetFromMultiselectGroup(assetId: string) {
    this.#selectedMap.delete(assetId);
  }

  addGroupToMultiselectGroup(group: string) {
    this.selectedGroup.add(group);
  }

  removeGroupFromMultiselectGroup(group: string) {
    this.selectedGroup.delete(group);
  }

  setAssetSelectionStart(asset: TimelineAsset | null) {
    this.startAsset = asset;
  }

  setAssetSelectionCandidates(assets: TimelineAsset[]) {
    this.candidates = assets;
    // eslint-disable-next-line svelte/prefer-svelte-reactivity
    this.#candidateIds = new Set(assets.map(({ id }) => id));
  }

  clearCandidates() {
    this.setAssetSelectionCandidates([]);
  }

  startSelectAll() {
    this.#selectAllController?.abort();
    this.#selectAllController = new AbortController();
    this.selectAll = true;
    return this.#selectAllController.signal;
  }

  clear() {
    this.#selectAllController?.abort();
    this.#selectAllController = undefined;
    this.selectAll = false;

    // Multi-selection
    this.#selectedMap.clear();
    this.selectedGroup.clear();

    // Range selection
    this.clearCandidates();
    this.startAsset = null;
  }
}

export const assetMultiSelectManager = new AssetMultiSelectManager({ resetOnNavigate: true });
