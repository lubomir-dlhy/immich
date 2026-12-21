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
import {
  ScreenshotAnalysisError,
  ScreenshotAnalysisRepository,
} from 'src/repositories/screenshot-analysis.repository.js';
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
    screenshotAnalysis: { enabled: true, url: 'http://router:8080/v1' },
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
  { model = 'model-a', force = false }: { model?: string | null; force?: boolean } = {},
) => {
  ctx.getMock(StorageRepository).readFile.mockResolvedValue(Buffer.from('image'));
  ctx.getMock(ScreenshotAnalysisRepository).complete.mockResolvedValue({ content, model });
  return sut.handleScreenshotAnalysis({ id: assetId, force });
};

const getLinks = (ctx: ReturnType<typeof setup>['ctx'], assetId: string) =>
  ctx.database
    .selectFrom('screenshot_topic_asset')
    .innerJoin('screenshot_topic', 'screenshot_topic.id', 'screenshot_topic_asset.topicId')
    .select(['screenshot_topic.name', 'screenshot_topic_asset.source'])
    .where('screenshot_topic_asset.assetId', '=', assetId)
    .orderBy('screenshot_topic.name')
    .execute();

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
          parentId: null,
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

  it('should file screenshots into subtopics and count them in the parent', async () => {
    const context = setup();
    const { sut, ctx } = context;
    const { user } = await ctx.newUser();
    const auth = factory.auth({ user });
    const llm = await newScreenshotAsset(ctx, user.id);
    const asr = await newScreenshotAsset(ctx, user.id);
    const both = await newScreenshotAsset(ctx, user.id);

    await analyse(context, llm.id, analysis({ title: 'Chatbot', topics: ['Software & Tools > AI & LLMs'] }));
    await analyse(context, asr.id, analysis({ title: 'Whisper', topics: ['software & tools > Speech & ASR'] }));
    await analyse(
      context,
      both.id,
      analysis({ title: 'Voice agent', topics: ['Software & Tools > AI & LLMs', 'Software & Tools > Speech & ASR'] }),
    );

    const { topics } = await sut.getOverview(auth);
    const parent = topics.find(({ name }) => name === 'Software & Tools')!;
    expect(topics.map(({ name, parentId, count }) => ({ name, parentId, count }))).toEqual([
      { name: 'Software & Tools', parentId: null, count: 3 },
      { name: 'AI & LLMs', parentId: parent.id, count: 2 },
      { name: 'Speech & ASR', parentId: parent.id, count: 2 },
    ]);
    expect(parent.coverAssetIds).toHaveLength(3);
    expect(new Set(parent.coverAssetIds)).toEqual(new Set([llm.id, asr.id, both.id]));

    const inParent = await sut.search(auth, { topicId: parent.id, page: 1, size: 50 });
    expect(inParent.items.map(({ title }) => title).toSorted()).toEqual(['Chatbot', 'Voice agent', 'Whisper']);

    const speech = topics.find(({ name }) => name === 'Speech & ASR')!;
    const inSpeech = await sut.search(auth, { topicId: speech.id, page: 1, size: 50 });
    expect(inSpeech.items.map(({ title }) => title).toSorted()).toEqual(['Voice agent', 'Whisper']);

    const bySearch = await sut.search(auth, { query: 'software', page: 1, size: 50 });
    expect(bySearch.items).toHaveLength(3);

    await expect(ctx.get(ScreenshotRepository).getTopicPaths(user.id, 80)).resolves.toEqual([
      'Software & Tools > AI & LLMs',
      'Software & Tools > Speech & ASR',
    ]);
  });

  it('should move a flat topic into subtopics when re-analysed and keep the parent', async () => {
    const context = setup();
    const { sut, ctx } = context;
    const { user } = await ctx.newUser();
    const auth = factory.auth({ user });
    const asset = await newScreenshotAsset(ctx, user.id);

    await analyse(context, asset.id, analysis({ topics: ['Software & Tools'] }));
    const {
      topics: [flat],
    } = await sut.getOverview(auth);

    await analyse(context, asset.id, analysis({ topics: ['Software & Tools > AI & LLMs'] }), { force: true });

    const { topics } = await sut.getOverview(auth);
    expect(topics.map(({ id, name, parentId, count }) => ({ id, name, parentId, count }))).toEqual([
      { id: expect.any(String), name: 'AI & LLMs', parentId: flat.id, count: 1 },
      { id: flat.id, name: 'Software & Tools', parentId: null, count: 1 },
    ]);
    await expect(getLinks(ctx, asset.id)).resolves.toEqual([{ name: 'AI & LLMs', source: ScreenshotTopicSource.Ai }]);
  });

  it('should nest new subtopics under the top-level topic when the proposed parent is a subtopic', async () => {
    const context = setup();
    const { sut, ctx } = context;
    const { user } = await ctx.newUser();
    const auth = factory.auth({ user });
    const first = await newScreenshotAsset(ctx, user.id);
    const second = await newScreenshotAsset(ctx, user.id);

    await analyse(context, first.id, analysis({ topics: ['Software & Tools > AI & LLMs'] }));
    await analyse(context, second.id, analysis({ topics: ['AI & LLMs > Prompting'] }));

    const { topics } = await sut.getOverview(auth);
    const parent = topics.find(({ name }) => name === 'Software & Tools')!;
    expect(topics.find(({ name }) => name === 'Prompting')).toMatchObject({ parentId: parent.id });
  });

  it('should drop an ai parent once its last subtopic is gone', async () => {
    const context = setup();
    const { sut, ctx } = context;
    const { user } = await ctx.newUser();
    const auth = factory.auth({ user });
    const asset = await newScreenshotAsset(ctx, user.id);

    await analyse(context, asset.id, analysis({ topics: ['Software & Tools > AI & LLMs'] }));
    await analyse(context, asset.id, analysis({ topics: ['Food & Recipes > Baking'] }), { force: true });

    const { topics } = await sut.getOverview(auth);
    expect(topics.map(({ name }) => name)).toEqual(['Baking', 'Food & Recipes']);
  });

  it('should keep an ai parent that holds a user subtopic', async () => {
    const context = setup();
    const { sut, ctx } = context;
    const { user } = await ctx.newUser();
    const auth = factory.auth({ user });
    const asset = await newScreenshotAsset(ctx, user.id);

    await analyse(context, asset.id, analysis({ topics: ['Software & Tools > AI & LLMs'] }));
    const { topics: before } = await sut.getOverview(auth);
    const parent = before.find(({ name }) => name === 'Software & Tools')!;
    await sut.createTopic(auth, { name: 'Speech & ASR', parentId: parent.id });
    await analyse(context, asset.id, analysis({ topics: ['Food & Recipes'] }), { force: true });

    const { topics } = await sut.getOverview(auth);
    expect(topics.map(({ name }) => name).toSorted()).toEqual(['Food & Recipes', 'Software & Tools', 'Speech & ASR']);
  });

  it('should move, merge and delete parents without losing subtopics', async () => {
    const context = setup();
    const { sut, ctx } = context;
    const { user } = await ctx.newUser();
    const auth = factory.auth({ user });
    const llm = await newScreenshotAsset(ctx, user.id);
    const tool = await newScreenshotAsset(ctx, user.id);

    await analyse(context, llm.id, analysis({ title: 'Chatbot', topics: ['Software > AI & LLMs'] }));
    await analyse(context, tool.id, analysis({ title: 'CLI', topics: ['Dev Tools'] }));
    const { topics: initial } = await sut.getOverview(auth);
    const software = initial.find(({ name }) => name === 'Software')!;
    const ai = initial.find(({ name }) => name === 'AI & LLMs')!;
    const devTools = initial.find(({ name }) => name === 'Dev Tools')!;

    await expect(sut.updateTopic(auth, software.id, { parentId: devTools.id })).rejects.toThrow('subtopics');
    await expect(sut.updateTopic(auth, devTools.id, { parentId: ai.id })).rejects.toThrow('top-level');

    await expect(sut.updateTopic(auth, devTools.id, { parentId: software.id })).resolves.toMatchObject({
      parentId: software.id,
    });
    await expect(sut.getOverview(auth)).resolves.toMatchObject({
      topics: expect.arrayContaining([expect.objectContaining({ id: software.id, count: 2 })]),
    });

    const target = await sut.createTopic(auth, { name: 'Software & Tools', icon: '🛠️' });
    await sut.mergeTopics(auth, target.id, { ids: [software.id] });
    const { topics: merged } = await sut.getOverview(auth);
    expect(merged.map(({ name, parentId }) => ({ name, parentId }))).toEqual([
      { name: 'Software & Tools', parentId: null },
      { name: 'AI & LLMs', parentId: target.id },
      { name: 'Dev Tools', parentId: target.id },
    ]);
    expect(merged[0].count).toBe(2);

    await sut.deleteTopic(auth, target.id);
    const { topics: remaining } = await sut.getOverview(auth);
    expect(remaining.map(({ name, parentId }) => ({ name, parentId }))).toEqual([
      { name: 'AI & LLMs', parentId: null },
      { name: 'Dev Tools', parentId: null },
    ]);
    await expect(sut.search(auth, { query: 'software', page: 1, size: 50 })).resolves.toMatchObject({ items: [] });
  });

  it('should queue every screenshot of a topic and its subtopics for re-analysis', async () => {
    const context = setup();
    const { sut, ctx } = context;
    const { user } = await ctx.newUser();
    const auth = factory.auth({ user });
    const direct = await newScreenshotAsset(ctx, user.id);
    const nested = await newScreenshotAsset(ctx, user.id);
    const other = await newScreenshotAsset(ctx, user.id);

    await analyse(context, direct.id, analysis({ topics: ['Software & Tools'] }));
    await analyse(context, nested.id, analysis({ topics: ['Software & Tools > AI & LLMs'] }));
    await analyse(context, other.id, analysis({ topics: ['Cooking'] }));
    const { topics: before } = await sut.getOverview(auth);
    const parent = before.find(({ name }) => name === 'Software & Tools')!;

    ctx.getMock(JobRepository).queueAll.mockResolvedValue();
    await sut.analyzeTopic(auth, parent.id);

    const queued = ctx.getMock(JobRepository).queueAll.mock.calls.at(-1)![0];
    expect(queued.map(({ data }) => (data as { id: string }).id).toSorted()).toEqual([direct.id, nested.id].toSorted());
  });

  it('should not re-run a finished analysis unless forced', async () => {
    const context = setup();
    const { sut, ctx } = context;
    const { user } = await ctx.newUser();
    const auth = factory.auth({ user });
    const asset = await newScreenshotAsset(ctx, user.id);

    await analyse(context, asset.id, analysis());
    await expect(analyse(context, asset.id, analysis({ title: 'Changed' }))).resolves.toBe(JobStatus.Skipped);
    await expect(sut.get(auth, asset.id)).resolves.toMatchObject({ title: 'A handy CLI' });

    await expect(analyse(context, asset.id, analysis({ title: 'Changed' }), { force: true })).resolves.toBe(
      JobStatus.Success,
    );
    await expect(sut.get(auth, asset.id)).resolves.toMatchObject({ title: 'Changed' });
  });

  it('should replace only ai topic links when re-analysing and drop empty ai topics', async () => {
    const context = setup();
    const { sut, ctx } = context;
    const { user } = await ctx.newUser();
    const auth = factory.auth({ user });
    const asset = await newScreenshotAsset(ctx, user.id);
    const other = await newScreenshotAsset(ctx, user.id);

    await analyse(context, asset.id, analysis({ topics: ['Old Topic', 'Recipes'] }));
    await analyse(context, other.id, analysis({ topics: ['Cooking'] }));
    const { topics } = await sut.getOverview(auth);
    const cooking = topics.find(({ name }) => name === 'Cooking')!;
    const recipes = topics.find(({ name }) => name === 'Recipes')!;
    await sut.mergeTopics(auth, cooking.id, { ids: [recipes.id] });
    await sut.updateAll(auth, { assetIds: [asset.id], state: ScreenshotState.Later });

    await expect(getLinks(ctx, asset.id)).resolves.toEqual([
      { name: 'Cooking', source: ScreenshotTopicSource.User },
      { name: 'Old Topic', source: ScreenshotTopicSource.Ai },
    ]);

    await analyse(context, asset.id, analysis({ topics: ['New Topic'], title: 'Updated title' }), {
      model: 'model-b',
      force: true,
    });

    const screenshot = await sut.get(auth, asset.id);
    expect(screenshot).toMatchObject({ state: ScreenshotState.Later, title: 'Updated title', model: 'model-b' });
    expect(screenshot.reviewedAt).not.toBeNull();
    await expect(getLinks(ctx, asset.id)).resolves.toEqual([
      { name: 'Cooking', source: ScreenshotTopicSource.User },
      { name: 'New Topic', source: ScreenshotTopicSource.Ai },
    ]);

    const overview = await sut.getOverview(auth);
    expect(overview.topics.map(({ name }) => name).toSorted()).toEqual(['Cooking', 'New Topic']);
  });

  it('should leave topics untouched on re-analysis once the user edited them', async () => {
    const context = setup();
    const { sut, ctx } = context;
    const { user } = await ctx.newUser();
    const auth = factory.auth({ user });
    const asset = await newScreenshotAsset(ctx, user.id);

    await analyse(context, asset.id, analysis({ topics: ['Dev Tools', 'Productivity'] }));
    const userTopic = await sut.createTopic(auth, { name: 'Read Later', icon: '📚' });
    const { topics } = await sut.get(auth, asset.id);
    const devTools = topics.find(({ name }) => name === 'Dev Tools')!;
    await sut.update(auth, asset.id, { topicIds: [devTools.id, userTopic.id] });

    await analyse(context, asset.id, analysis({ topics: ['Productivity', 'Other'] }), { force: true });

    await expect(getLinks(ctx, asset.id)).resolves.toEqual([
      { name: 'Dev Tools', source: ScreenshotTopicSource.User },
      { name: 'Read Later', source: ScreenshotTopicSource.User },
    ]);
    const overview = await sut.getOverview(auth);
    expect(overview.topics.map(({ name }) => name).toSorted()).toEqual(['Dev Tools', 'Read Later']);
  });

  it('should remove a screenshot until it is analysed again on request', async () => {
    const context = setup();
    const { sut, ctx } = context;
    const { user } = await ctx.newUser();
    const auth = factory.auth({ user });
    const asset = await newScreenshotAsset(ctx, user.id);

    await analyse(context, asset.id, analysis());
    await sut.remove(auth, asset.id);

    await expect(sut.get(auth, asset.id)).rejects.toThrow('Screenshot not found');
    await expect(getLinks(ctx, asset.id)).resolves.toEqual([]);
    await expect(sut.getOverview(auth)).resolves.toMatchObject({ topics: [] });

    await expect(analyse(context, asset.id, analysis(), { force: true })).resolves.toBe(JobStatus.Skipped);
    await expect(sut.get(auth, asset.id)).rejects.toThrow('Screenshot not found');

    ctx.getMock(ScreenshotAnalysisRepository).complete.mockResolvedValue({ content: analysis(), model: 'model-a' });
    await expect(sut.handleScreenshotAnalysis({ id: asset.id, force: true, skipCandidateCheck: true })).resolves.toBe(
      JobStatus.Success,
    );
    await expect(sut.get(auth, asset.id)).resolves.toMatchObject({ title: 'A handy CLI' });
  });

  it('should back off after three failures and reset on success', async () => {
    const context = setup();
    const { sut, ctx } = context;
    const { user } = await ctx.newUser();
    const asset = await newScreenshotAsset(ctx, user.id);
    const repository = ctx.get(ScreenshotRepository);
    const stream = async () => {
      const ids: string[] = [];
      for await (const { id } of repository.streamAssetsForAnalysis(false)) {
        ids.push(id);
      }
      return ids;
    };
    const failures = async () => {
      const row = await ctx.database
        .selectFrom('asset_job_status')
        .select(['screenshotAnalysisFailures', 'screenshotAnalyzedAt'])
        .where('assetId', '=', asset.id)
        .executeTakeFirstOrThrow();
      return row;
    };

    ctx.getMock(StorageRepository).readFile.mockResolvedValue(Buffer.from('image'));
    ctx.getMock(ScreenshotAnalysisRepository).complete.mockRejectedValue(new ScreenshotAnalysisError('timeout'));
    for (let attempt = 0; attempt < 3; attempt++) {
      await expect(stream()).resolves.toContain(asset.id);
      await expect(sut.handleScreenshotAnalysis({ id: asset.id })).resolves.toBe(JobStatus.Failed);
    }

    await expect(failures()).resolves.toEqual({ screenshotAnalysisFailures: 3, screenshotAnalyzedAt: null });
    await expect(stream()).resolves.not.toContain(asset.id);
    await expect(sut.handleScreenshotAnalysis({ id: asset.id })).resolves.toBe(JobStatus.Skipped);

    await expect(analyse(context, asset.id, analysis(), { force: true })).resolves.toBe(JobStatus.Success);
    await expect(failures()).resolves.toEqual({
      screenshotAnalysisFailures: 0,
      screenshotAnalyzedAt: expect.any(Date),
    });
  });

  it('should never analyse or stream locked images', async () => {
    const { sut, ctx } = setup();
    const { user } = await ctx.newUser();
    const { asset: locked } = await ctx.newAsset({
      ownerId: user.id,
      originalFileName: 'Screenshot.png',
      visibility: AssetVisibility.Locked,
    });
    await ctx.newAssetFile({ assetId: locked.id, type: AssetFileType.Preview, path: '/preview.jpeg' });

    const streamed: string[] = [];
    for await (const { id } of ctx.get(ScreenshotRepository).streamAssetsForAnalysis(true)) {
      streamed.push(id);
    }
    expect(streamed).not.toContain(locked.id);

    await expect(sut.handleScreenshotAnalysis({ id: locked.id, force: true, skipCandidateCheck: true })).resolves.toBe(
      JobStatus.Skipped,
    );
    expect(ctx.getMock(ScreenshotAnalysisRepository).complete).not.toHaveBeenCalled();

    const elevated = factory.auth({ user, session: { hasElevatedPermission: true } });
    await expect(sut.analyze(elevated, locked.id)).rejects.toThrow(
      'Only images on the timeline or in the archive can be analysed',
    );
  });

  it('should reject a duplicate topic name with a bad request', async () => {
    const { sut, ctx } = setup();
    const { user } = await ctx.newUser();
    const auth = factory.auth({ user });

    await sut.createTopic(auth, { name: 'Cooking' });
    const results = await Promise.allSettled([
      sut.createTopic(auth, { name: 'Travel' }),
      sut.createTopic(auth, { name: 'travel' }),
    ]);

    expect(results.filter(({ status }) => status === 'fulfilled')).toHaveLength(1);
    expect(results.find(({ status }) => status === 'rejected')).toMatchObject({
      reason: { message: 'A topic with that name already exists' },
    });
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
