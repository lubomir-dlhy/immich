import { AssetMultiSelectManager } from '#lib/managers/asset-multi-select-manager.svelte.ts';
import { authManager } from '#lib/managers/auth-manager.svelte.ts';
import { queryClient } from '#lib/queries/client.ts';
import { factory } from '#test/unit/factories.ts';
import { AssetVisibility } from '@immich/sdk';

describe('AssetMultiSelectManager', () => {
  let sut: AssetMultiSelectManager;

  beforeEach(() => {
    sut = new AssetMultiSelectManager();
  });

  it('looks up selection candidates without scanning the range', () => {
    let reads = 0;
    const candidates = Array.from({ length: 1000 }, (_, index) => {
      const asset = factory.timelineAsset();
      return Object.defineProperty(asset, 'id', { get: () => (reads++, `asset-${index}`), enumerable: true });
    });

    sut.setAssetSelectionCandidates(candidates);
    for (let index = 0; index < 50; index++) {
      expect(sut.hasSelectionCandidate(`asset-${999 - index}`)).toBe(true);
    }
    expect(sut.hasSelectionCandidate('other')).toBe(false);
    expect(reads).toBe(1000);

    sut.clearCandidates();
    expect(sut.hasSelectionCandidate('asset-0')).toBe(false);
  });

  it('calculates derived values from selection', () => {
    sut.selectAsset(factory.timelineAsset({ isFavorite: true, visibility: AssetVisibility.Archive, isTrashed: true }));
    sut.selectAsset(
      factory.timelineAsset({ isFavorite: true, visibility: AssetVisibility.Timeline, isTrashed: false }),
    );

    expect(sut.selectionActive).toBe(true);
    expect(sut.isAllTrashed).toBe(false);
    expect(sut.isAllArchived).toBe(false);
    expect(sut.isAllFavorite).toBe(true);
  });

  it('updates isAllUserOwned when the active user changes', () => {
    const [user1, user2] = factory.many(2, () => factory.user());
    sut.selectAsset(factory.timelineAsset({ ownerId: user1.id }));

    const cleanup = $effect.root(() => {
      expect(sut.isAllUserOwned).toBe(false);

      authManager.setUser(user1);
      authManager.setPreferences(factory.preferences());
      expect(sut.isAllUserOwned).toBe(true);

      authManager.setUser(user2);
      expect(sut.isAllUserOwned).toBe(false);
    });

    cleanup();
    queryClient.clear();
  });

  it('reads the active user once for the whole selection', () => {
    const user = factory.user();
    authManager.setUser(user);
    authManager.setPreferences(factory.preferences());
    const assets = factory.many(50, () => factory.timelineAsset({ ownerId: user.id }));
    const getUser = vi.spyOn(Object.getPrototypeOf(authManager), 'user', 'get');

    const cleanup = $effect.root(() => {
      sut.selectAssets(assets);
      expect(sut.isAllUserOwned).toBe(true);
      expect(sut.ownedAssets).toHaveLength(50);
    });

    expect(getUser.mock.calls.length).toBeLessThan(5);
    cleanup();
    getUser.mockRestore();
    queryClient.clear();
  });
});
