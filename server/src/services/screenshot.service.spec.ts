import { BadRequestException, NotFoundException } from '@nestjs/common';
import {
  AssetType,
  AssetVisibility,
  JobName,
  JobStatus,
  ScreenshotKind,
  ScreenshotState,
  ScreenshotTopicSource,
} from 'src/enum.js';
import { ScreenshotAnalysisError } from 'src/repositories/screenshot-analysis.repository.js';
import {
  SCREENSHOT_ANALYSIS_PROMPT,
  ScreenshotService,
  isScreenshotCandidate,
  parseScreenshotAnalysis,
} from 'src/services/screenshot.service.js';
import { factory, newUuid } from 'test/small.factory.js';
import { ServiceMocks, makeStream, newTestService } from 'test/utils.js';

const enabledConfig = {
  screenshotAnalysis: { enabled: true, url: 'http://router:8080/v1', apiKey: 'secret-key', model: 'image-extraction' },
};

const analysisAsset = (overrides: Record<string, unknown>) => ({
  id: 'asset-1',
  ownerId: 'user-1',
  type: AssetType.Image,
  visibility: AssetVisibility.Timeline,
  deletedAt: null,
  originalFileName: 'IMG_0001.PNG',
  make: null,
  model: null,
  description: null,
  previewFile: '/data/thumbs/user-1/asset-1-preview.jpeg',
  screenshotAnalyzedAt: null,
  screenshotAnalysisFailures: 0,
  screenshotRemovedAt: null,
  ...overrides,
});

const validResponse = {
  isScreenshot: true,
  confidence: 0.92,
  kind: 'recipe',
  title: 'Pasta carbonara',
  summary: 'A recipe for carbonara.',
  topics: ['Food & Recipes > Cooking'],
  newTopicIcon: '🍝',
  tags: ['pasta', 'dinner'],
  keyPoints: ['Use guanciale'],
  links: ['example.com'],
  language: 'en',
};

const screenshotRow = () => ({
  assetId: 'asset-1',
  isScreenshot: true,
  confidence: 0.9,
  kind: 'recipe',
  title: 'Title',
  summary: 'Summary',
  keyPoints: [],
  tags: [],
  links: [],
  language: 'en',
  model: 'model-a',
  state: ScreenshotState.Inbox,
  analyzedAt: new Date('2026-01-01T00:00:00.000Z'),
  reviewedAt: null,
  originalFileName: 'Screenshot.png',
  fileCreatedAt: new Date('2025-12-31T00:00:00.000Z'),
  width: 1170,
  height: 2532,
  thumbhash: null,
  topics: [],
});

describe(ScreenshotService.name, () => {
  let sut: ScreenshotService;
  let mocks: ServiceMocks;

  beforeEach(() => {
    ({ sut, mocks } = newTestService(ScreenshotService));
  });

  it('should work', () => {
    expect(sut).toBeDefined();
  });

  describe('isScreenshotCandidate', () => {
    it('should accept images without camera make and model', () => {
      expect(isScreenshotCandidate({ make: null, model: null, originalFileName: 'IMG_1.PNG', description: null })).toBe(
        true,
      );
    });

    it('should reject camera photos with a regular file name', () => {
      expect(
        isScreenshotCandidate({ make: 'Apple', model: 'iPhone 15', originalFileName: 'IMG_1.HEIC', description: '' }),
      ).toBe(false);
    });

    it.each(['Screenshot 2024-01-01.png', 'Snímka obrazovky 2024.png', 'Bildschirmfoto.png', 'Capture d’écran.png'])(
      'should accept a screenshot file name (%s) even with camera exif',
      (originalFileName) => {
        expect(isScreenshotCandidate({ make: 'Apple', model: 'iPhone', originalFileName, description: null })).toBe(
          true,
        );
      },
    );

    it('should accept a screenshot description', () => {
      expect(
        isScreenshotCandidate({
          make: 'Apple',
          model: 'iPhone',
          originalFileName: 'IMG_1.PNG',
          description: 'Screenshot',
        }),
      ).toBe(true);
    });
  });

  describe('parseScreenshotAnalysis', () => {
    it('should parse JSON surrounded by text and code fences', () => {
      const content = 'Sure! Here you go:\n```json\n' + JSON.stringify(validResponse) + '\n```\nAnything else?';
      expect(parseScreenshotAnalysis(content)).toEqual({
        analysis: {
          isScreenshot: true,
          confidence: 0.92,
          kind: ScreenshotKind.Recipe,
          title: 'Pasta carbonara',
          summary: 'A recipe for carbonara.',
          topics: [{ name: 'Cooking', parent: 'Food & Recipes' }],
          newTopicIcon: '🍝',
          tags: ['pasta', 'dinner'],
          keyPoints: ['Use guanciale'],
          links: ['example.com'],
          language: 'en',
        },
      });
    });

    it('should normalise values', () => {
      const result = parseScreenshotAnalysis(
        JSON.stringify({
          isScreenshot: 'true',
          confidence: 3,
          kind: 'Social Post',
          title: '  Title  ',
          summary: 42,
          topics: ['Tools', 'tools', 'Design', 'Extra'],
          newTopicIcon: null,
          tags: ['#a', 'b', 'B', 'c', 'd', 'e', 'f', 'g', 'h', 'i'],
          keyPoints: ['1', '', '2', '3', '4', '5', '6'],
          links: ['a.com', 'a.com', ' b.com '],
          language: 'EN-us',
        }),
      );

      expect(result).toEqual({
        analysis: {
          isScreenshot: true,
          confidence: 1,
          kind: ScreenshotKind.SocialPost,
          title: 'Title',
          summary: '42',
          topics: [
            { name: 'Tools', parent: null },
            { name: 'Design', parent: null },
          ],
          newTopicIcon: null,
          tags: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'],
          keyPoints: ['1', '2', '3', '4', '5'],
          links: ['a.com', 'b.com'],
          language: 'en',
        },
      });
    });

    it('should parse topic paths into subtopics', () => {
      const result = parseScreenshotAnalysis(
        JSON.stringify({
          ...validResponse,
          topics: ['Software & Tools > AI & LLMs', 'Software & Tools › Speech & ASR', 'Extra > Third'],
        }),
      );

      expect(result).toMatchObject({
        analysis: {
          topics: [
            { name: 'AI & LLMs', parent: 'Software & Tools' },
            { name: 'Speech & ASR', parent: 'Software & Tools' },
          ],
        },
      });
    });

    it('should drop a top-level topic that is also the parent of another topic', () => {
      const result = parseScreenshotAnalysis(
        JSON.stringify({ ...validResponse, topics: ['Software & Tools', 'software & tools > AI & LLMs'] }),
      );

      expect(result).toMatchObject({ analysis: { topics: [{ name: 'AI & LLMs', parent: 'software & tools' }] } });
    });

    it('should treat a subtopic named like its parent as a top-level topic', () => {
      const result = parseScreenshotAnalysis(
        JSON.stringify({ ...validResponse, topics: ['Shopping > Shopping', ' > Travel > '] }),
      );

      expect(result).toMatchObject({
        analysis: {
          topics: [
            { name: 'Shopping', parent: null },
            { name: 'Travel', parent: null },
          ],
        },
      });
    });

    it('should fall back for unknown kinds and languages', () => {
      const result = parseScreenshotAnalysis(
        JSON.stringify({ isScreenshot: false, kind: 'meme', language: 'english' }),
      );
      expect(result).toMatchObject({
        analysis: { isScreenshot: false, kind: ScreenshotKind.Other, language: null, topics: [] },
      });
    });

    it.each(['no json here', '{ broken json', '[]'])('should report invalid json (%s)', (content) => {
      expect(parseScreenshotAnalysis(content)).toEqual({ error: 'invalid_json' });
    });

    it('should report a schema mismatch', () => {
      expect(parseScreenshotAnalysis(JSON.stringify({ confidence: 1 }))).toEqual({ error: 'schema_mismatch' });
    });
  });

  describe('handleQueueScreenshotAnalysis', () => {
    it('should skip when disabled', async () => {
      await expect(sut.handleQueueScreenshotAnalysis({ force: false })).resolves.toBe(JobStatus.Skipped);
      expect(mocks.job.queueAll).not.toHaveBeenCalled();
    });

    it('should queue assets missing analysis', async () => {
      mocks.systemMetadata.get.mockResolvedValue(enabledConfig);
      mocks.screenshot.streamAssetsForAnalysis.mockReturnValue(makeStream([{ id: 'asset-1' }, { id: 'asset-2' }]));

      await expect(sut.handleQueueScreenshotAnalysis({ force: false })).resolves.toBe(JobStatus.Success);

      expect(mocks.screenshot.streamAssetsForAnalysis).toHaveBeenCalledWith(false);
      expect(mocks.job.queueAll).toHaveBeenCalledWith([
        { name: JobName.ScreenshotAnalysis, data: { id: 'asset-1' } },
        { name: JobName.ScreenshotAnalysis, data: { id: 'asset-2' } },
      ]);
    });

    it('should pass force to the queued jobs', async () => {
      mocks.systemMetadata.get.mockResolvedValue(enabledConfig);
      mocks.screenshot.streamAssetsForAnalysis.mockReturnValue(makeStream([{ id: 'asset-1' }]));

      await sut.handleQueueScreenshotAnalysis({ force: true });

      expect(mocks.job.queueAll).toHaveBeenCalledWith([
        { name: JobName.ScreenshotAnalysis, data: { id: 'asset-1', force: true } },
      ]);
    });
  });

  describe('handleScreenshotAnalysis', () => {
    beforeEach(() => {
      mocks.systemMetadata.get.mockResolvedValue(enabledConfig);
      mocks.screenshot.getAssetForAnalysis.mockResolvedValue(analysisAsset({}));
      mocks.screenshot.getTopicPaths.mockResolvedValue(['Food & Recipes > Cooking', 'Tools']);
      mocks.screenshot.saveAnalysis.mockResolvedValue();
      mocks.storage.readFile.mockResolvedValue(Buffer.from('image'));
      mocks.screenshot.markAnalyzed.mockResolvedValue();
      mocks.screenshot.recordFailure.mockResolvedValue();
    });

    it('should skip when disabled', async () => {
      mocks.systemMetadata.get.mockResolvedValue({});

      await expect(sut.handleScreenshotAnalysis({ id: 'asset-1' })).resolves.toBe(JobStatus.Skipped);
      expect(mocks.screenshot.getAssetForAnalysis).not.toHaveBeenCalled();
    });

    it('should fail when the asset does not exist', async () => {
      mocks.screenshot.getAssetForAnalysis.mockResolvedValue(void 0);
      await expect(sut.handleScreenshotAnalysis({ id: 'asset-1' })).resolves.toBe(JobStatus.Failed);
    });

    it.each([
      { type: AssetType.Video },
      { visibility: AssetVisibility.Hidden },
      { visibility: AssetVisibility.Locked },
      { deletedAt: new Date() },
    ])('should never analyse %o, even when forced', async (overrides) => {
      mocks.screenshot.getAssetForAnalysis.mockResolvedValue(analysisAsset(overrides));

      await expect(
        sut.handleScreenshotAnalysis({ id: 'asset-1', force: true, skipCandidateCheck: true }),
      ).resolves.toBe(JobStatus.Skipped);
      expect(mocks.storage.readFile).not.toHaveBeenCalled();
      expect(mocks.screenshotAnalysis.complete).not.toHaveBeenCalled();
    });

    it('should skip assets that were already analysed unless forced', async () => {
      mocks.screenshot.getAssetForAnalysis.mockResolvedValue(analysisAsset({ screenshotAnalyzedAt: new Date() }));
      mocks.screenshotAnalysis.complete.mockResolvedValue({ content: JSON.stringify(validResponse), model: null });

      await expect(sut.handleScreenshotAnalysis({ id: 'asset-1' })).resolves.toBe(JobStatus.Skipped);
      expect(mocks.screenshotAnalysis.complete).not.toHaveBeenCalled();

      await expect(sut.handleScreenshotAnalysis({ id: 'asset-1', force: true })).resolves.toBe(JobStatus.Success);
      expect(mocks.screenshotAnalysis.complete).toHaveBeenCalledTimes(1);
    });

    it('should skip assets that failed three times unless forced', async () => {
      mocks.screenshot.getAssetForAnalysis.mockResolvedValue(analysisAsset({ screenshotAnalysisFailures: 3 }));
      mocks.screenshotAnalysis.complete.mockResolvedValue({ content: JSON.stringify(validResponse), model: null });

      await expect(sut.handleScreenshotAnalysis({ id: 'asset-1' })).resolves.toBe(JobStatus.Skipped);
      await expect(sut.handleScreenshotAnalysis({ id: 'asset-1', force: true })).resolves.toBe(JobStatus.Success);
      expect(mocks.screenshot.markAnalyzed).toHaveBeenCalledWith('asset-1');
    });

    it('should skip removed screenshots unless analysed on request', async () => {
      mocks.screenshot.getAssetForAnalysis.mockResolvedValue(analysisAsset({ screenshotRemovedAt: new Date() }));
      mocks.screenshotAnalysis.complete.mockResolvedValue({ content: JSON.stringify(validResponse), model: null });

      await expect(sut.handleScreenshotAnalysis({ id: 'asset-1', force: true })).resolves.toBe(JobStatus.Skipped);
      expect(mocks.screenshotAnalysis.complete).not.toHaveBeenCalled();

      await expect(
        sut.handleScreenshotAnalysis({ id: 'asset-1', force: true, skipCandidateCheck: true }),
      ).resolves.toBe(JobStatus.Success);
      expect(mocks.screenshotAnalysis.complete).toHaveBeenCalledTimes(1);
    });

    it('should mark non-candidates as processed without calling the model', async () => {
      mocks.screenshot.getAssetForAnalysis.mockResolvedValue(analysisAsset({ make: 'Canon', model: 'EOS R6' }));

      await expect(sut.handleScreenshotAnalysis({ id: 'asset-1' })).resolves.toBe(JobStatus.Success);

      expect(mocks.screenshotAnalysis.complete).not.toHaveBeenCalled();
      expect(mocks.screenshot.saveAnalysis).not.toHaveBeenCalled();
      expect(mocks.screenshot.markAnalyzed).toHaveBeenCalledWith('asset-1');
    });

    it('should keep the candidate filter for forced re-runs', async () => {
      mocks.screenshot.getAssetForAnalysis.mockResolvedValue(analysisAsset({ make: 'Canon', model: 'EOS R6' }));

      await expect(sut.handleScreenshotAnalysis({ id: 'asset-1', force: true })).resolves.toBe(JobStatus.Success);
      expect(mocks.screenshotAnalysis.complete).not.toHaveBeenCalled();
    });

    it('should analyse non-candidates when the candidate check is skipped', async () => {
      mocks.screenshot.getAssetForAnalysis.mockResolvedValue(analysisAsset({ make: 'Canon', model: 'EOS R6' }));
      mocks.screenshotAnalysis.complete.mockResolvedValue({ content: JSON.stringify(validResponse), model: 'gpt' });

      await expect(
        sut.handleScreenshotAnalysis({ id: 'asset-1', force: true, skipCandidateCheck: true }),
      ).resolves.toBe(JobStatus.Success);
      expect(mocks.screenshotAnalysis.complete).toHaveBeenCalled();
    });

    it('should send the preview and existing topics and save the analysis', async () => {
      mocks.screenshotAnalysis.complete.mockResolvedValue({
        content: `Here: ${JSON.stringify(validResponse)} done`,
        model: 'served-model',
      });

      await expect(sut.handleScreenshotAnalysis({ id: 'asset-1' })).resolves.toBe(JobStatus.Success);

      expect(mocks.storage.readFile).toHaveBeenCalledWith('/data/thumbs/user-1/asset-1-preview.jpeg');
      expect(mocks.screenshot.getTopicPaths).toHaveBeenCalledWith('user-1', 80);
      expect(mocks.screenshotAnalysis.complete).toHaveBeenCalledWith({
        url: 'http://router:8080/v1',
        apiKey: 'secret-key',
        model: 'image-extraction',
        timeoutMs: 120_000,
        messages: [
          { role: 'system', content: SCREENSHOT_ANALYSIS_PROMPT.system },
          {
            role: 'user',
            content: [
              { type: 'text', text: expect.stringContaining('Existing topics: ["Food & Recipes > Cooking","Tools"]') },
              {
                type: 'image_url',
                image_url: { url: `data:image/jpeg;base64,${Buffer.from('image').toString('base64')}` },
              },
            ],
          },
        ],
      });
      expect(mocks.screenshot.saveAnalysis).toHaveBeenCalledWith(
        {
          assetId: 'asset-1',
          ownerId: 'user-1',
          isScreenshot: true,
          confidence: 0.92,
          kind: ScreenshotKind.Recipe,
          title: 'Pasta carbonara',
          summary: 'A recipe for carbonara.',
          keyPoints: ['Use guanciale'],
          tags: ['pasta', 'dinner'],
          links: ['example.com'],
          language: 'en',
          model: 'served-model',
          analyzedAt: expect.any(Date),
        },
        [{ name: 'Cooking', parent: 'Food & Recipes', icon: '🍝' }],
      );
      expect(mocks.screenshot.markAnalyzed).toHaveBeenCalledWith('asset-1');
      expect(mocks.screenshot.recordFailure).not.toHaveBeenCalled();
    });

    it('should not assign topics to images that are not screenshots', async () => {
      mocks.screenshotAnalysis.complete.mockResolvedValue({
        content: JSON.stringify({ ...validResponse, isScreenshot: false }),
        model: null,
      });

      await expect(sut.handleScreenshotAnalysis({ id: 'asset-1' })).resolves.toBe(JobStatus.Success);

      expect(mocks.screenshot.saveAnalysis).toHaveBeenCalledWith(
        expect.objectContaining({ isScreenshot: false, model: null }),
        [],
      );
    });

    it('should record a failure and log only the category and status on an upstream error', async () => {
      mocks.screenshotAnalysis.complete.mockRejectedValue(new ScreenshotAnalysisError('http_status', 503));

      await expect(sut.handleScreenshotAnalysis({ id: 'asset-1' })).resolves.toBe(JobStatus.Failed);

      expect(mocks.screenshot.saveAnalysis).not.toHaveBeenCalled();
      expect(mocks.screenshot.markAnalyzed).not.toHaveBeenCalled();
      expect(mocks.screenshot.recordFailure).toHaveBeenCalledWith('asset-1');
      const logged = vi.mocked(mocks.logger.warn).mock.calls.flat().join(' ');
      expect(logged).toContain('category=http_status');
      expect(logged).toContain('status=503');
      expect(logged).not.toContain('secret-key');
    });

    it('should record a failure without logging the model output', async () => {
      mocks.screenshotAnalysis.complete.mockResolvedValue({ content: 'I cannot help with that.', model: 'model-x' });

      await expect(sut.handleScreenshotAnalysis({ id: 'asset-1' })).resolves.toBe(JobStatus.Failed);

      expect(mocks.screenshot.saveAnalysis).not.toHaveBeenCalled();
      expect(mocks.screenshot.recordFailure).toHaveBeenCalledWith('asset-1');
      const logged = vi.mocked(mocks.logger.warn).mock.calls.flat().join(' ');
      expect(logged).toContain('category=invalid_json');
      expect(logged).toContain('model=model-x');
      expect(logged).not.toContain('cannot help');
    });
  });

  describe('getOverview', () => {
    it('should aggregate counts per state', async () => {
      mocks.screenshot.getStateCounts.mockResolvedValue([
        { state: ScreenshotState.Inbox, count: 3 },
        { state: ScreenshotState.Done, count: 2 },
      ]);
      mocks.screenshot.getTopicsWithCounts.mockResolvedValue([
        {
          id: 'topic-1',
          parentId: null,
          name: 'Cooking',
          icon: '🍝',
          source: ScreenshotTopicSource.Ai,
          count: 5,
          inboxCount: 3,
          coverAssetIds: ['asset-1', 'asset-1', 'asset-2', 'asset-3', 'asset-4'],
        },
      ]);

      await expect(sut.getOverview(factory.auth())).resolves.toEqual({
        enabled: false,
        counts: { inbox: 3, later: 0, done: 2, archived: 0, total: 5 },
        topics: [
          {
            id: 'topic-1',
            parentId: null,
            name: 'Cooking',
            icon: '🍝',
            source: ScreenshotTopicSource.Ai,
            count: 5,
            inboxCount: 3,
            coverAssetIds: ['asset-1', 'asset-2', 'asset-3'],
          },
        ],
      });
    });
  });

  describe('search', () => {
    it('should default to inbox and later', async () => {
      const auth = factory.auth();
      mocks.screenshot.search.mockResolvedValue({ items: [screenshotRow()], hasNextPage: true });

      const result = await sut.search(auth, { page: 1, size: 50 });

      expect(mocks.screenshot.search).toHaveBeenCalledWith(auth.user.id, {
        states: [ScreenshotState.Inbox, ScreenshotState.Later],
        topicId: undefined,
        query: undefined,
        page: 1,
        size: 50,
      });
      expect(result.hasNextPage).toBe(true);
      expect(result.items[0]).toMatchObject({
        assetId: 'asset-1',
        kind: ScreenshotKind.Recipe,
        analyzedAt: '2026-01-01T00:00:00.000Z',
        reviewedAt: null,
        asset: { originalFileName: 'Screenshot.png', fileCreatedAt: '2025-12-31T00:00:00.000Z', thumbhash: null },
      });
    });
  });

  describe('getReview', () => {
    it('should use a daily seed and a two day minimum age', async () => {
      vi.useFakeTimers({ now: new Date('2026-05-10T12:00:00.000Z') });
      const auth = factory.auth();
      mocks.screenshot.getForReview.mockResolvedValue([]);

      await sut.getReview(auth, { count: 6 });

      expect(mocks.screenshot.getForReview).toHaveBeenCalledWith(
        auth.user.id,
        6,
        '2026-05-10',
        new Date('2026-05-08T12:00:00.000Z'),
      );
      vi.useRealTimers();
    });
  });

  describe('get', () => {
    it('should throw not found for assets that are not screenshots', async () => {
      const auth = factory.auth();
      mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set(['asset-1']));
      mocks.screenshot.get.mockResolvedValue(void 0);

      await expect(sut.get(auth, 'asset-1')).rejects.toBeInstanceOf(NotFoundException);
    });

    it('should throw not found without access', async () => {
      await expect(sut.get(factory.auth(), 'asset-1')).rejects.toBeInstanceOf(NotFoundException);
      expect(mocks.screenshot.get).not.toHaveBeenCalled();
    });
  });

  describe('update', () => {
    beforeEach(() => {
      mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set(['asset-1']));
      mocks.screenshot.get.mockResolvedValue(screenshotRow());
    });

    it('should reject topics of other users', async () => {
      const topicId = newUuid();

      await expect(sut.update(factory.auth(), 'asset-1', { topicIds: [topicId] })).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(mocks.screenshot.setTopics).not.toHaveBeenCalled();
    });

    it('should replace topics and change the state', async () => {
      const auth = factory.auth();
      const topicId = newUuid();
      mocks.access.screenshotTopic.checkOwnerAccess.mockResolvedValue(new Set([topicId]));
      mocks.screenshot.setTopics.mockResolvedValue();
      mocks.screenshot.updateState.mockResolvedValue(['asset-1']);

      await sut.update(auth, 'asset-1', { topicIds: [topicId], state: ScreenshotState.Later });

      expect(mocks.screenshot.setTopics).toHaveBeenCalledWith(auth.user.id, 'asset-1', [topicId]);
      expect(mocks.screenshot.updateState).toHaveBeenCalledWith(auth.user.id, ['asset-1'], ScreenshotState.Later);
    });
  });

  describe('remove', () => {
    it('should remove a screenshot of the owner', async () => {
      const auth = factory.auth();
      mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set(['asset-1']));
      mocks.screenshot.get.mockResolvedValue(screenshotRow());
      mocks.screenshot.remove.mockResolvedValue();

      await sut.remove(auth, 'asset-1');

      expect(mocks.screenshot.remove).toHaveBeenCalledWith(auth.user.id, 'asset-1');
    });

    it('should reject assets that are not screenshots', async () => {
      mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set(['asset-1']));
      mocks.screenshot.get.mockResolvedValue(void 0);

      await expect(sut.remove(factory.auth(), 'asset-1')).rejects.toBeInstanceOf(NotFoundException);
      expect(mocks.screenshot.remove).not.toHaveBeenCalled();
    });

    it('should reject assets of other users', async () => {
      await expect(sut.remove(factory.auth(), 'asset-1')).rejects.toBeInstanceOf(BadRequestException);
      expect(mocks.screenshot.remove).not.toHaveBeenCalled();
    });
  });

  describe('analyze', () => {
    it('should queue a forced analysis', async () => {
      mocks.systemMetadata.get.mockResolvedValue(enabledConfig);
      mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set(['asset-1']));
      mocks.screenshot.getAssetForAnalysis.mockResolvedValue(analysisAsset({}));

      await sut.analyze(factory.auth(), 'asset-1');

      expect(mocks.job.queue).toHaveBeenCalledWith({
        name: JobName.ScreenshotAnalysis,
        data: { id: 'asset-1', force: true, skipCandidateCheck: true },
      });
    });

    it('should reject when disabled', async () => {
      mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set(['asset-1']));
      await expect(sut.analyze(factory.auth(), 'asset-1')).rejects.toBeInstanceOf(BadRequestException);
    });

    it.each([AssetVisibility.Locked, AssetVisibility.Hidden])('should reject %s assets', async (visibility) => {
      mocks.systemMetadata.get.mockResolvedValue(enabledConfig);
      mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set(['asset-1']));
      mocks.screenshot.getAssetForAnalysis.mockResolvedValue(analysisAsset({ visibility }));

      await expect(sut.analyze(factory.auth(), 'asset-1')).rejects.toThrow(
        'Only images on the timeline or in the archive can be analysed',
      );
      expect(mocks.job.queue).not.toHaveBeenCalled();
    });
  });

  describe('createTopic', () => {
    it('should reject duplicate names', async () => {
      mocks.screenshot.getTopicByName.mockResolvedValue({ id: 'topic-1' } as any);
      await expect(sut.createTopic(factory.auth(), { name: 'cooking' })).rejects.toBeInstanceOf(BadRequestException);
    });

    it('should turn a concurrent unique violation into a bad request', async () => {
      mocks.screenshot.getTopicByName.mockResolvedValue(void 0);
      mocks.screenshot.createTopic.mockRejectedValue(
        Object.assign(new Error('duplicate key'), { constraint_name: 'screenshot_topic_ownerId_name_idx' }),
      );

      await expect(sut.createTopic(factory.auth(), { name: 'Cooking' })).rejects.toThrow(
        new BadRequestException('A topic with that name already exists'),
      );
    });

    it('should rethrow other errors', async () => {
      mocks.screenshot.getTopicByName.mockResolvedValue(void 0);
      mocks.screenshot.createTopic.mockRejectedValue(new Error('connection lost'));

      await expect(sut.createTopic(factory.auth(), { name: 'Cooking' })).rejects.toThrow('connection lost');
    });

    it('should create a subtopic under a top-level topic', async () => {
      const parentId = newUuid();
      mocks.screenshot.getTopicByName.mockResolvedValue(void 0);
      mocks.access.screenshotTopic.checkOwnerAccess.mockResolvedValue(new Set([parentId]));
      mocks.screenshot.getTopic.mockResolvedValue({ id: parentId, parentId: null } as any);
      mocks.screenshot.createTopic.mockResolvedValue({
        id: 'topic-2',
        parentId,
        name: 'Speech & ASR',
        icon: null,
        source: ScreenshotTopicSource.User,
      } as any);

      await expect(sut.createTopic(factory.auth(), { name: 'Speech & ASR', parentId })).resolves.toMatchObject({
        id: 'topic-2',
        parentId,
      });
      expect(mocks.screenshot.createTopic).toHaveBeenCalledWith(expect.objectContaining({ parentId }));
    });

    it('should reject a parent that is itself a subtopic', async () => {
      const parentId = newUuid();
      mocks.screenshot.getTopicByName.mockResolvedValue(void 0);
      mocks.access.screenshotTopic.checkOwnerAccess.mockResolvedValue(new Set([parentId]));
      mocks.screenshot.getTopic.mockResolvedValue({ id: parentId, parentId: newUuid() } as any);

      await expect(sut.createTopic(factory.auth(), { name: 'Deep', parentId })).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(mocks.screenshot.createTopic).not.toHaveBeenCalled();
    });

    it('should reject a parent of another user', async () => {
      const parentId = newUuid();
      mocks.screenshot.getTopicByName.mockResolvedValue(void 0);
      mocks.access.screenshotTopic.checkOwnerAccess.mockResolvedValue(new Set());

      await expect(sut.createTopic(factory.auth(), { name: 'Deep', parentId })).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(mocks.screenshot.createTopic).not.toHaveBeenCalled();
    });
  });

  describe('updateTopic', () => {
    it('should turn a concurrent unique violation into a bad request', async () => {
      const id = newUuid();
      mocks.access.screenshotTopic.checkOwnerAccess.mockResolvedValue(new Set([id]));
      mocks.screenshot.getTopicByName.mockResolvedValue(void 0);
      mocks.screenshot.updateTopic.mockRejectedValue(
        Object.assign(new Error('duplicate key'), { constraint_name: 'screenshot_topic_ownerId_name_idx' }),
      );

      await expect(sut.updateTopic(factory.auth(), id, { name: 'Cooking' })).rejects.toThrow(
        new BadRequestException('A topic with that name already exists'),
      );
    });
  });

  describe('updateTopic parent', () => {
    it('should reject making a topic its own subtopic', async () => {
      const id = newUuid();
      mocks.access.screenshotTopic.checkOwnerAccess.mockResolvedValue(new Set([id]));

      await expect(sut.updateTopic(factory.auth(), id, { parentId: id })).rejects.toBeInstanceOf(BadRequestException);
      expect(mocks.screenshot.updateTopic).not.toHaveBeenCalled();
    });

    it('should reject moving a topic that has subtopics', async () => {
      const id = newUuid();
      const parentId = newUuid();
      mocks.access.screenshotTopic.checkOwnerAccess.mockResolvedValue(new Set([id, parentId]));
      mocks.screenshot.getTopic.mockResolvedValue({ id: parentId, parentId: null } as any);
      mocks.screenshot.hasSubtopics.mockResolvedValue(true);

      await expect(sut.updateTopic(factory.auth(), id, { parentId })).rejects.toBeInstanceOf(BadRequestException);
      expect(mocks.screenshot.updateTopic).not.toHaveBeenCalled();
    });

    it('should move a topic to the top level', async () => {
      const id = newUuid();
      mocks.access.screenshotTopic.checkOwnerAccess.mockResolvedValue(new Set([id]));
      mocks.screenshot.updateTopic.mockResolvedValue({} as any);
      mocks.screenshot.getTopicsWithCounts.mockResolvedValue([
        {
          id,
          parentId: null,
          name: 'AI',
          icon: null,
          source: ScreenshotTopicSource.User,
          count: 0,
          inboxCount: 0,
          coverAssetIds: [],
        },
      ]);

      await expect(sut.updateTopic(factory.auth(), id, { parentId: null })).resolves.toMatchObject({ parentId: null });
      expect(mocks.screenshot.updateTopic).toHaveBeenCalledWith(id, {
        parentId: null,
        source: ScreenshotTopicSource.User,
      });
    });
  });

  describe('analyzeTopic', () => {
    it('should reject when analysis is disabled', async () => {
      const id = newUuid();
      mocks.access.screenshotTopic.checkOwnerAccess.mockResolvedValue(new Set([id]));

      await expect(sut.analyzeTopic(factory.auth(), id)).rejects.toBeInstanceOf(BadRequestException);
      expect(mocks.job.queueAll).not.toHaveBeenCalled();
    });

    it('should queue a forced analysis for every screenshot in the topic', async () => {
      const id = newUuid();
      mocks.systemMetadata.get.mockResolvedValue(enabledConfig);
      mocks.access.screenshotTopic.checkOwnerAccess.mockResolvedValue(new Set([id]));
      mocks.screenshot.getTopicAssetIds.mockResolvedValue(['asset-1', 'asset-2']);
      mocks.job.queueAll.mockResolvedValue();

      await sut.analyzeTopic(factory.auth(), id);

      expect(mocks.screenshot.getTopicAssetIds).toHaveBeenCalledWith(id);
      expect(mocks.job.queueAll).toHaveBeenCalledWith([
        { name: JobName.ScreenshotAnalysis, data: { id: 'asset-1', force: true } },
        { name: JobName.ScreenshotAnalysis, data: { id: 'asset-2', force: true } },
      ]);
    });
  });

  describe('mergeTopics', () => {
    it('should reject merging a topic into itself', async () => {
      const id = newUuid();
      await expect(sut.mergeTopics(factory.auth(), id, { ids: [id] })).rejects.toBeInstanceOf(BadRequestException);
      expect(mocks.screenshot.mergeTopics).not.toHaveBeenCalled();
    });
  });
});
