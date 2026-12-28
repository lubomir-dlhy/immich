import { Writable } from 'node:stream';
import { SyncEntityType, SyncRequestType } from 'src/enum.js';
import { SyncTestContext } from 'test/medium.factory.js';
import { getKyselyDB, wait } from 'test/utils.js';

const ASSET_COUNT = 100;

const setup = async () => {
  const db = await getKyselyDB();
  const ctx = new SyncTestContext(db);
  const { auth, user, session } = await ctx.newSyncAuthUser();

  for (let i = 0; i < ASSET_COUNT; i++) {
    await ctx.newAsset({ ownerId: auth.user.id });
  }

  return { auth, user, session, ctx };
};

// automatically destroy the stream after X lines are written
class LineAutoClosingStream extends Writable {
  private count: number;
  lines: string[] = [];

  constructor({ after }: { after: number }) {
    super({ highWaterMark: 1 });
    this.count = after;
  }

  // eslint-disable-next-line unicorn/prefer-private-class-fields
  _write(chunk: any, _encoding: string, callback: () => void) {
    this.lines.push(chunk.toString());

    if (this.lines.length >= this.count) {
      this.destroy();
      return;
    }

    setImmediate(callback);
  }
}

// accepts the first line and never asks for more
class StalledStream extends Writable {
  constructor() {
    super({ highWaterMark: 1 });
  }

  // eslint-disable-next-line unicorn/prefer-private-class-fields
  _write() {}
}

const mockClock = () => {
  const now = performance.now.bind(performance);
  const clock = { offset: 0 };
  vi.spyOn(performance, 'now').mockImplementation(() => now() + clock.offset);
  return clock;
};

const isStalled = (stream: Writable) => vi.waitFor(() => expect(stream.writableNeedDrain).toBe(true));

describe('client disconnect', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('should stop streaming when the client disconnects mid-stream', async () => {
    const { auth, ctx } = await setup();

    const stream = new LineAutoClosingStream({ after: 5 });

    await expect(ctx.sut.stream(auth, stream, { types: [SyncRequestType.AssetsV2] })).resolves.toBeUndefined();

    expect(stream.lines).toHaveLength(5);
    expect(stream.lines.length).toBeLessThan(ASSET_COUNT);
  });

  it('should release the database connection when the client disconnects', async () => {
    const { auth, ctx } = await setup();

    // more than the pool size
    for (let i = 0; i < 12; i++) {
      const stream = new LineAutoClosingStream({ after: 5 });
      await ctx.sut.stream(auth, stream, { types: [SyncRequestType.AssetsV2] });
    }

    const response = await ctx.syncStream(auth, [SyncRequestType.UsersV1]);
    expect(response).toEqual(
      expect.arrayContaining([expect.objectContaining({ type: SyncEntityType.SyncCompleteV1 })]),
    );
  });

  it('should keep the backfill checkpoint when the client disconnects', async () => {
    const { auth, ctx } = await setup();
    const { user: partnerUser } = await ctx.newUser();
    for (let i = 0; i < 5; i++) {
      await ctx.newAsset({ ownerId: partnerUser.id });
    }
    const { result: partner } = await ctx.newPartner({ sharedById: partnerUser.id, sharedWithId: auth.user.id });
    await wait(2);

    const stream = new LineAutoClosingStream({ after: 2 });
    await ctx.sut.stream(auth, stream, { types: [SyncRequestType.PartnerAssetsV2] });

    expect(stream.lines).toHaveLength(2);
    await expect(ctx.sut.getAcks(auth)).resolves.toEqual([
      {
        type: SyncEntityType.PartnerAssetBackfillV2,
        ack: `${SyncEntityType.PartnerAssetBackfillV2}|${partner.createId}|complete`,
      },
    ]);
  });

  it('should release the connections of stalled streams when the same session syncs again', async () => {
    const { auth, ctx } = await setup();
    const clock = mockClock();
    const streams: StalledStream[] = [];
    const results: Promise<void>[] = [];

    // more than the pool size
    for (let i = 0; i < 12; i++) {
      clock.offset += 10_000;
      const stream = new StalledStream();
      streams.push(stream);
      results.push(ctx.sut.stream(auth, stream, { types: [SyncRequestType.AssetsV2] }));
      await isStalled(stream);
    }

    expect(streams.filter(({ destroyed }) => !destroyed)).toEqual([streams.at(-1)]);

    streams.at(-1)!.destroy();
    await expect(Promise.all(results)).resolves.toHaveLength(12);
  });

  it('should keep recent streams and streams of other sessions', async () => {
    const { auth, ctx } = await setup();
    const { auth: otherAuth } = await ctx.newSyncAuthUser();
    await ctx.newAsset({ ownerId: otherAuth.user.id });
    const clock = mockClock();

    const other = new StalledStream();
    const otherResult = ctx.sut.stream(otherAuth, other, { types: [SyncRequestType.AssetsV2] });
    await isStalled(other);

    clock.offset += 60_000;
    const recent = new StalledStream();
    const recentResult = ctx.sut.stream(auth, recent, { types: [SyncRequestType.AssetsV2] });
    await isStalled(recent);

    clock.offset += 5000;
    await ctx.syncStream(auth, [SyncRequestType.UsersV1]);

    expect(other.destroyed).toBe(false);
    expect(recent.destroyed).toBe(false);

    other.destroy();
    recent.destroy();
    await Promise.all([otherResult, recentResult]);
  });
});
