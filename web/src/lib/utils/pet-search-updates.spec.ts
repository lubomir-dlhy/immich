import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PetSearchUpdates, petUpdateInterval } from './pet-search-updates.ts';

describe('PetSearchUpdates', () => {
  const check = vi.fn<(assetIds: Set<string>) => Promise<boolean>>();
  const checkedIds = () => check.mock.calls.map(([assetIds]) => [...assetIds]);
  let updates: PetSearchUpdates;

  beforeEach(() => {
    vi.useFakeTimers();
    check.mockReset().mockResolvedValue(true);
    updates = new PetSearchUpdates({ check });
  });

  afterEach(() => {
    updates.stop();
    vi.useRealTimers();
  });

  it('checks at once and one more time after the last event', async () => {
    updates.add(['a']);
    expect(checkedIds()).toEqual([['a']]);

    await vi.advanceTimersByTimeAsync(petUpdateInterval);
    expect(checkedIds()).toEqual([['a'], []]);

    await vi.advanceTimersByTimeAsync(petUpdateInterval * 5);
    expect(check).toHaveBeenCalledTimes(2);
  });

  it('checks once per interval during a burst', async () => {
    for (let i = 0; i < 500; i++) {
      updates.add([`asset-${i}`]);
      await vi.advanceTimersByTimeAsync(300);
    }
    await vi.advanceTimersByTimeAsync(petUpdateInterval * 3);

    expect(check.mock.calls.length).toBeLessThanOrEqual(17);
    expect(new Set(checkedIds().flat()).size).toBe(500);
  });

  it('repeats a check that found the results busy with the same assets', async () => {
    check.mockResolvedValueOnce(false);
    updates.add(['a']);
    await vi.advanceTimersByTimeAsync(petUpdateInterval);

    expect(checkedIds()).toEqual([['a'], ['a']]);
  });

  it('hands remembered assets to the next check without starting one', async () => {
    updates.remember(['a']);
    await vi.advanceTimersByTimeAsync(petUpdateInterval);
    expect(check).not.toHaveBeenCalled();

    updates.add(['b']);
    expect(checkedIds()).toEqual([['a', 'b']]);
  });

  it('does not wait for an immediate update', async () => {
    updates.add(['a']);
    await vi.advanceTimersByTimeAsync(1000);
    updates.add(['b'], { immediate: true });
    await vi.advanceTimersByTimeAsync(0);

    expect(checkedIds()).toEqual([['a'], ['b']]);
  });

  it('runs an immediate update right after the check in progress', async () => {
    const { promise, resolve } = Promise.withResolvers<boolean>();
    check.mockReturnValueOnce(promise);
    updates.add(['a']);
    updates.add(['b'], { immediate: true });
    expect(check).toHaveBeenCalledTimes(1);

    resolve(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(checkedIds()).toEqual([['a'], ['b']]);
  });

  it('stops checking when the page is left', async () => {
    updates.add(['a']);
    updates.stop();
    await vi.advanceTimersByTimeAsync(petUpdateInterval * 3);

    expect(check).toHaveBeenCalledTimes(1);
  });
});
