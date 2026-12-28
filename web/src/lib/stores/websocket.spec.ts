import { assetViewerManager } from '#lib/managers/asset-viewer-manager.svelte.ts';
import { authManager } from '#lib/managers/auth-manager.svelte.ts';
import { eventManager } from '#lib/managers/event-manager.svelte.ts';
import { factory } from '#test/unit/factories.ts';

const { handlers } = vi.hoisted(() => ({ handlers: new Map<string, (...args: unknown[]) => void>() }));

vi.mock('socket.io-client', () => {
  const socket = {
    on: (event: string, handler: (...args: unknown[]) => void) => {
      handlers.set(event, handler);
      return socket;
    },
  };
  return { io: () => socket };
});

const { flushDeletedAssets } = await import('#lib/stores/websocket.ts');

const receive = (event: string, payload: unknown) => handlers.get(event)!(payload);
const receiveDeletes = (...ids: string[]) => {
  for (const id of ids) {
    receive('on_asset_delete', id);
  }
};

describe('deleted assets', () => {
  let now = 0;
  let batches: string[][];
  let unsubscribe: () => void;

  beforeEach(() => {
    now += 60_000;
    vi.useFakeTimers({ now });
    authManager.setUser(factory.user());
    authManager.setPreferences(factory.preferences());
    batches = [];
    unsubscribe = eventManager.on({ AssetsDelete: (ids) => void batches.push(ids) });
  });

  afterEach(() => {
    unsubscribe();
    vi.advanceTimersByTime(5000);
    eventManager.emit('AuthLogout');
    vi.useRealTimers();
  });

  it('should handle a single delete at once', () => {
    receiveDeletes('a');
    expect(batches).toEqual([['a']]);

    vi.advanceTimersByTime(5000);
    expect(batches).toEqual([['a']]);
  });

  it('should group the deletes that follow and keep every id in order', () => {
    const ids = Array.from({ length: 1000 }, (_, index) => String(index));
    for (const id of ids) {
      receiveDeletes(id);
      vi.advanceTimersByTime(3);
    }
    vi.advanceTimersByTime(1000);

    expect(batches.flat()).toEqual(ids);
    expect(batches.length).toBeLessThanOrEqual(5);
  });

  it('should not wait for a delayed timer when more deletes arrive, as in a hidden tab', () => {
    receiveDeletes('a', 'b');
    vi.setSystemTime(Date.now() + 5000);
    receiveDeletes('c');
    expect(batches).toEqual([['a'], ['b', 'c']]);
  });

  it('should not delay assets trashed in the meantime', () => {
    receiveDeletes('a', 'b');
    receive('on_asset_trash', ['c', 'd']);
    expect(batches).toEqual([['a'], ['c', 'd']]);

    vi.advanceTimersByTime(1000);
    expect(batches).toEqual([['a'], ['c', 'd'], ['b']]);
  });

  it('should emit waiting deletes when flushed, only once', () => {
    receiveDeletes('a', 'b', 'c');
    flushDeletedAssets();
    expect(batches).toEqual([['a'], ['b', 'c']]);

    flushDeletedAssets();
    vi.advanceTimersByTime(5000);
    expect(batches).toEqual([['a'], ['b', 'c']]);
  });

  it('should drop waiting deletes after logging out', () => {
    receiveDeletes('a', 'b');
    eventManager.emit('AuthLogout');
    flushDeletedAssets();
    vi.advanceTimersByTime(5000);
    expect(batches).toEqual([['a']]);
  });

  it('should not group deletes while an asset is open in the viewer', () => {
    receiveDeletes('a', 'b');
    assetViewerManager.showAssetViewer(true);
    receiveDeletes('c', 'd');
    expect(batches).toEqual([['a'], ['b', 'c'], ['d']]);

    assetViewerManager.showAssetViewer(false);
    receiveDeletes('e', 'f');
    expect(batches).toEqual([['a'], ['b', 'c'], ['d']]);

    vi.advanceTimersByTime(1000);
    expect(batches).toEqual([['a'], ['b', 'c'], ['d'], ['e', 'f']]);
  });
});
