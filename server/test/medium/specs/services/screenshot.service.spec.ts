import { Kysely } from 'kysely';
import {
  AssetFileType,
  AssetVisibility,
  JobStatus,
  ScreenshotState,
  ScreenshotTopicSource,
  SystemMetadataKey,
} from 'src/enum.js';
import { AccessRepository } from 'src/repositories/access.repository.js';
import { AssetRepository } from 'src/repositories/asset.repository.js';
import { ConfigRepository } from 'src/repositories/config.repository.js';
import { JobRepository } from 'src/repositories/job.repository.js';
import { LoggingRepository } from 'src/repositories/logging.repository.js';
import { ResourceRepository } from 'src/repositories/resource.repository.js';
import { ScreenshotAnalysisRepository } from 'src/repositories/screenshot-analysis.repository.js';
import { ScreenshotRepository } from 'src/repositories/screenshot.repository.js';
import { StorageRepository } from 'src/repositories/storage.repository.js';
import { SystemMetadataRepository } from 'src/repositories/system-metadata.repository.js';
import { DB } from 'src/schema/index.js';
import { ScreenshotService } from 'src/services/screenshot.service.js';
import { newMediumService } from 'test/medium.factory.js';
import { factory } from 'test/small.factory.js';
import { getKyselyDB } from 'test/utils.js';

let defaultDatabase: Kysely<DB>;

const setup = () => {
  return newMediumService(ScreenshotService, {
    database: defaultDatabase,
    real: [AccessRepository, AssetRepository, ConfigRepository, ScreenshotRepository, SystemMetadataRepository],
    mock: [JobRepository, LoggingRepository, ResourceRepository, ScreenshotAnalysisRepository, StorageRepository],
  });
};

const analysis = (overrides: Record<string, unknown> = {}) =>
  JSON.stringify({
    isScreenshot: true,
    confidence: 0.9,
    kind: 'tool',
    title: 'A handy CLI',
    summary: 'A command line tool for renaming files.',
    topics: ['Dev Tools'],
    newTopicIcon: '🛠️',
    tags: ['cli', 'rename'],
    keyPoints: ['Batch renames'],
    links: ['github.com/example/rename'],
    language: 'en',
    ...overrides,
  });

beforeAll(async () => {
  defaultDatabase = await getKyselyDB();
  await new SystemMetadataRepository(defaultDatabase).set(SystemMetadataKey.SystemConfig, {
    screenshotAnalysis: { enabled: true },
  } as never);
});

const newScreenshotAsset = async (ctx: ReturnType<typeof setup>['ctx'], ownerId: string, fileCreatedAt?: Date) => {
  const { asset } = await ctx.newAsset({
    ownerId,
    originalFileName: 'Screenshot 2026.png',
    ...(fileCreatedAt && { fileCreatedAt }),
  });
  await ctx.newAssetFile({ assetId: asset.id, type: AssetFileType.Preview, path: '/preview.jpeg' });
  return asset;
};

const analyse = async (
  { sut, ctx }: ReturnType<typeof setup>,
  assetId: string,
  content: string,
  model: string | null = 'model-a',
) => {
  ctx.getMock(StorageRepository).readFile.mockResolvedValue(Buffer.from('image'));
  ctx.getMock(ScreenshotAnalysisRepository).complete.mockResolvedValue({ content, model });
  return sut.handleScreenshotAnalysis({ id: assetId });
};

describe(ScreenshotService.name, () => {
  it('should save the analysis, create topics and record the job status', async () => {
    const context = setup();
    const { sut, ctx } = context;
    const { user } = await ctx.newUser();
    const auth = factory.auth({ user });
    const asset = await newScreenshotAsset(ctx, user.id);

    await expect(analyse(context, asset.id, `\`\`\`json\n${analysis()}\n\`\`\``)).resolves.toBe(JobStatus.Success);

    const screenshot = await sut.get(auth, asset.id);
    expect(screenshot).toMatchObject({
      assetId: asset.id,
      kind: 'tool',
      title: 'A handy CLI',
      state: ScreenshotState.Inbox,
      model: 'model-a',
      topics: [{ name: 'Dev Tools', icon: '🛠️' }],
      asset: { originalFileName: 'Screenshot 2026.png' },
    });

    const jobStatus = await ctx.database
      .selectFrom('asset_job_status')
      .select('screenshotAnalyzedAt')
      .where('assetId', '=', asset.id)
      .executeTakeFirstOrThrow();
    expect(jobStatus.screenshotAnalyzedAt).toBeInstanceOf(Date);

    const overview = await sut.getOverview(auth);
    expect(overview).toEqual({
      enabled: true,
      counts: { inbox: 1, later: 0, done: 0, archived: 0, total: 1 },
      topics: [
        {
          id: screenshot.topics[0].id,
          name: 'Dev Tools',
          icon: '🛠️',
          source: ScreenshotTopicSource.Ai,
          count: 1,
          inboxCount: 1,
          coverAssetIds: [asset.id],
        },
      ],
    });
  });

  it('should reuse existing topics case-insensitively', async () => {
    const context = setup();
    const { sut, ctx } = context;
    const { user } = await ctx.newUser();
    const auth = factory.auth({ user });
    const first = await newScreenshotAsset(ctx, user.id);
    const second = await newScreenshotAsset(ctx, user.id);

    await analyse(context, first.id, analysis({ topics: ['Dev Tools'] }));
    await analyse(context, second.id, analysis({ topics: ['dev tools', 'Productivity'] }));

    const { topics } = await sut.getOverview(auth);
    expect(topics.map(({ name, count }) => ({ name, count }))).toEqual([
      { name: 'Dev Tools', count: 2 },
      { name: 'Productivity', count: 1 },
    ]);
  });

  it('should keep state and user topics when re-analysing and drop empty ai topics', async () => {
    const context = setup();
    const { sut, ctx } = context;
    const { user } = await ctx.newUser();
    const auth = factory.auth({ user });
    const asset = await newScreenshotAsset(ctx, user.id);

    await analyse(context, asset.id, analysis({ topics: ['Old Topic'] }));
    const userTopic = await sut.createTopic(auth, { name: 'Read Later', icon: '📚' });
    const {
      topics: [aiTopic],
    } = await sut.get(auth, asset.id);
    await sut.update(auth, asset.id, { topicIds: [aiTopic.id, userTopic.id], state: ScreenshotState.Later });

    await analyse(context, asset.id, analysis({ topics: ['New Topic'], title: 'Updated title' }), 'model-b');

    const screenshot = await sut.get(auth, asset.id);
    expect(screenshot.state).toBe(ScreenshotState.Later);
    expect(screenshot.reviewedAt).not.toBeNull();
    expect(screenshot.title).toBe('Updated title');
    expect(screenshot.model).toBe('model-b');
    expect(screenshot.topics.map(({ name }) => name)).toEqual(['New Topic', 'Read Later']);

    const { topics } = await sut.getOverview(auth);
    expect(topics.map(({ name }) => name).toSorted()).toEqual(['New Topic', 'Read Later']);
  });

  it('should keep rows for images that are not screenshots but hide them', async () => {
    const context = setup();
    const { sut, ctx } = context;
    const { user } = await ctx.newUser();
    const auth = factory.auth({ user });
    const asset = await newScreenshotAsset(ctx, user.id);

    await analyse(context, asset.id, analysis({ isScreenshot: false }));

    await expect(sut.get(auth, asset.id)).rejects.toThrow('Screenshot not found');
    await expect(sut.getOverview(auth)).resolves.toMatchObject({ counts: { total: 0 }, topics: [] });
    const row = await ctx.database
      .selectFrom('screenshot')
      .select('isScreenshot')
      .where('assetId', '=', asset.id)
      .executeTakeFirstOrThrow();
    expect(row.isScreenshot).toBe(false);
  });

  it('should skip non-candidates and stream only unprocessed images', async () => {
    const { sut, ctx } = setup();
    const { user } = await ctx.newUser();
    const { asset: photo } = await ctx.newAsset({ ownerId: user.id, originalFileName: 'IMG_1.HEIC' });
    await ctx.newAssetFile({ assetId: photo.id, type: AssetFileType.Preview, path: '/preview.jpeg' });
    await ctx.newExif({ assetId: photo.id, make: 'Canon', model: 'EOS R6' });
    const { asset: hidden } = await ctx.newAsset({ ownerId: user.id, visibility: AssetVisibility.Hidden });

    await expect(sut.handleScreenshotAnalysis({ id: photo.id })).resolves.toBe(JobStatus.Success);
    expect(ctx.getMock(ScreenshotAnalysisRepository).complete).not.toHaveBeenCalled();

    const streamed: string[] = [];
    for await (const { id } of ctx.get(ScreenshotRepository).streamAssetsForAnalysis(false)) {
      streamed.push(id);
    }
    expect(streamed).not.toContain(photo.id);
    expect(streamed).not.toContain(hidden.id);
  });

  it('should search, filter by topic and paginate', async () => {
    const context = setup();
    const { sut, ctx } = context;
    const { user } = await ctx.newUser();
    const auth = factory.auth({ user });
    const older = await newScreenshotAsset(ctx, user.id, new Date('2025-01-01T00:00:00.000Z'));
    const newer = await newScreenshotAsset(ctx, user.id, new Date('2025-02-01T00:00:00.000Z'));
    await analyse(context, older.id, analysis({ title: 'Carbonara', topics: ['Cooking'], tags: ['pasta'] }));
    await analyse(context, newer.id, analysis({ title: '100% CLI', topics: ['Dev Tools'] }));

    const all = await sut.search(auth, { page: 1, size: 1 });
    expect(all.items.map(({ assetId }) => assetId)).toEqual([newer.id]);
    expect(all.hasNextPage).toBe(true);

    await expect(sut.search(auth, { page: 1, size: 50, query: 'PASTA' })).resolves.toMatchObject({
      items: [{ assetId: older.id }],
    });
    await expect(sut.search(auth, { page: 1, size: 50, query: 'cooking' })).resolves.toMatchObject({
      items: [{ assetId: older.id }],
    });
    await expect(sut.search(auth, { page: 1, size: 50, query: '100%' })).resolves.toMatchObject({
      items: [{ assetId: newer.id }],
    });

    const overview = await sut.getOverview(auth);
    const devTools = overview.topics.find(({ name }) => name === 'Dev Tools')!;
    await expect(sut.search(auth, { page: 1, size: 50, topicId: devTools.id })).resolves.toMatchObject({
      items: [{ assetId: newer.id }],
    });

    await sut.updateAll(auth, { assetIds: [older.id], state: ScreenshotState.Done });
    await expect(sut.search(auth, { page: 1, size: 50 })).resolves.toMatchObject({ items: [{ assetId: newer.id }] });
    await expect(sut.search(auth, { page: 1, size: 50, state: ScreenshotState.Done })).resolves.toMatchObject({
      items: [{ assetId: older.id }],
    });
  });

  it('should prefer screenshots saved for later in the review', async () => {
    const context = setup();
    const { sut, ctx } = context;
    const { user } = await ctx.newUser();
    const auth = factory.auth({ user });
    const old = new Date('2025-01-01T00:00:00.000Z');
    const inbox = await newScreenshotAsset(ctx, user.id, old);
    const later = await newScreenshotAsset(ctx, user.id, old);
    const recent = await newScreenshotAsset(ctx, user.id, new Date());
    for (const asset of [inbox, later, recent]) {
      await analyse(context, asset.id, analysis());
    }
    await sut.updateAll(auth, { assetIds: [later.id], state: ScreenshotState.Later });

    const review = await sut.getReview(auth, { count: 6 });
    expect(review.map(({ assetId }) => assetId)).toEqual([later.id, inbox.id]);
  });

  it('should rename, merge and delete topics', async () => {
    const context = setup();
    const { sut, ctx } = context;
    const { user } = await ctx.newUser();
    const auth = factory.auth({ user });
    const first = await newScreenshotAsset(ctx, user.id);
    const second = await newScreenshotAsset(ctx, user.id);
    await analyse(context, first.id, analysis({ topics: ['Cooking'] }));
    await analyse(context, second.id, analysis({ topics: ['Recipes'] }));

    const { topics } = await sut.getOverview(auth);
    const cooking = topics.find(({ name }) => name === 'Cooking')!;
    const recipes = topics.find(({ name }) => name === 'Recipes')!;

    await expect(sut.updateTopic(auth, recipes.id, { name: 'cooking' })).rejects.toThrow('already exists');

    const renamed = await sut.updateTopic(auth, cooking.id, { name: 'Food', icon: '🍲' });
    expect(renamed).toMatchObject({ name: 'Food', icon: '🍲', source: ScreenshotTopicSource.User, count: 1 });
    await expect(sut.search(auth, { page: 1, size: 50, query: 'food' })).resolves.toMatchObject({
      items: [{ assetId: first.id }],
    });

    await expect(sut.updateTopic(auth, cooking.id, { icon: null })).resolves.toMatchObject({
      name: 'Food',
      icon: null,
    });

    const merged = await sut.mergeTopics(auth, cooking.id, { ids: [recipes.id] });
    expect(merged).toMatchObject({ name: 'Food', count: 2 });
    await expect(sut.getOverview(auth)).resolves.toMatchObject({ topics: [{ id: cooking.id }] });

    await sut.deleteTopic(auth, cooking.id);
    await expect(sut.getOverview(auth)).resolves.toMatchObject({ topics: [] });
    await expect(sut.get(auth, first.id)).resolves.toMatchObject({ topics: [] });
  });

  it('should not expose screenshots of other users', async () => {
    const context = setup();
    const { sut, ctx } = context;
    const { user } = await ctx.newUser();
    const { user: other } = await ctx.newUser();
    const asset = await newScreenshotAsset(ctx, user.id);
    await analyse(context, asset.id, analysis());

    const otherAuth = factory.auth({ user: other });
    await expect(sut.get(otherAuth, asset.id)).rejects.toThrow('Screenshot not found');
    await expect(sut.search(otherAuth, { page: 1, size: 50 })).resolves.toEqual({ items: [], hasNextPage: false });
    await expect(sut.updateAll(otherAuth, { assetIds: [asset.id], state: ScreenshotState.Done })).rejects.toThrow();
  });
});
