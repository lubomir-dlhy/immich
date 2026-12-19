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
import {
  SCREENSHOT_ANALYSIS_PROMPT,
  ScreenshotService,
  isScreenshotCandidate,
  parseScreenshotAnalysis,
} from 'src/services/screenshot.service.js';
import { factory, newUuid } from 'test/small.factory.js';
import { ServiceMocks, makeStream, newTestService } from 'test/utils.js';

const enabledConfig = { screenshotAnalysis: { enabled: true, apiKey: 'secret-key', model: 'image-extraction' } };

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
  ...overrides,
});

const validResponse = {
  isScreenshot: true,
  confidence: 0.92,
  kind: 'recipe',
  title: 'Pasta carbonara',
  summary: 'A recipe for carbonara.',
  topics: ['Cooking'],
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
        isScreenshot: true,
        confidence: 0.92,
        kind: ScreenshotKind.Recipe,
        title: 'Pasta carbonara',
        summary: 'A recipe for carbonara.',
        topics: ['Cooking'],
        newTopicIcon: '🍝',
        tags: ['pasta', 'dinner'],
        keyPoints: ['Use guanciale'],
        links: ['example.com'],
        language: 'en',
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
        isScreenshot: true,
        confidence: 1,
        kind: ScreenshotKind.SocialPost,
        title: 'Title',
        summary: '42',
        topics: ['Tools', 'Design'],
        newTopicIcon: null,
        tags: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'],
        keyPoints: ['1', '2', '3', '4', '5'],
        links: ['a.com', 'b.com'],
        language: 'en',
      });
    });

    it('should fall back for unknown kinds and languages', () => {
      const result = parseScreenshotAnalysis(
        JSON.stringify({ isScreenshot: false, kind: 'meme', language: 'english' }),
      );
      expect(result).toMatchObject({ isScreenshot: false, kind: ScreenshotKind.Other, language: null, topics: [] });
    });

    it.each(['no json here', '{ broken json', JSON.stringify({ confidence: 1 }), '[]'])(
      'should reject an invalid response (%s)',
      (content) => {
        expect(parseScreenshotAnalysis(content)).toBeNull();
      },
    );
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
  });

  describe('handleScreenshotAnalysis', () => {
    beforeEach(() => {
      mocks.systemMetadata.get.mockResolvedValue(enabledConfig);
      mocks.screenshot.getAssetForAnalysis.mockResolvedValue(analysisAsset({}));
      mocks.screenshot.getTopicNames.mockResolvedValue(['Cooking', 'Tools']);
      mocks.screenshot.saveAnalysis.mockResolvedValue();
      mocks.storage.readFile.mockResolvedValue(Buffer.from('image'));
      mocks.asset.upsertJobStatus.mockResolvedValue();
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

    it('should skip videos and hidden assets', async () => {
      mocks.screenshot.getAssetForAnalysis.mockResolvedValue(analysisAsset({ type: AssetType.Video }));
      await expect(sut.handleScreenshotAnalysis({ id: 'asset-1' })).resolves.toBe(JobStatus.Skipped);

      mocks.screenshot.getAssetForAnalysis.mockResolvedValue(analysisAsset({ visibility: AssetVisibility.Hidden }));
      await expect(sut.handleScreenshotAnalysis({ id: 'asset-1' })).resolves.toBe(JobStatus.Skipped);

      expect(mocks.screenshotAnalysis.complete).not.toHaveBeenCalled();
    });

    it('should mark non-candidates as processed without calling the model', async () => {
      mocks.screenshot.getAssetForAnalysis.mockResolvedValue(analysisAsset({ make: 'Canon', model: 'EOS R6' }));

      await expect(sut.handleScreenshotAnalysis({ id: 'asset-1' })).resolves.toBe(JobStatus.Success);

      expect(mocks.screenshotAnalysis.complete).not.toHaveBeenCalled();
      expect(mocks.screenshot.saveAnalysis).not.toHaveBeenCalled();
      expect(mocks.asset.upsertJobStatus).toHaveBeenCalledWith({
        assetId: 'asset-1',
        screenshotAnalyzedAt: expect.any(Date),
      });
    });

    it('should analyse non-candidates when forced', async () => {
      mocks.screenshot.getAssetForAnalysis.mockResolvedValue(analysisAsset({ make: 'Canon', model: 'EOS R6' }));
      mocks.screenshotAnalysis.complete.mockResolvedValue({ content: JSON.stringify(validResponse), model: 'gpt' });

      await expect(sut.handleScreenshotAnalysis({ id: 'asset-1', force: true })).resolves.toBe(JobStatus.Success);
      expect(mocks.screenshotAnalysis.complete).toHaveBeenCalled();
    });

    it('should send the preview and existing topics and save the analysis', async () => {
      mocks.screenshotAnalysis.complete.mockResolvedValue({
        content: `Here: ${JSON.stringify(validResponse)} done`,
        model: 'served-model',
      });

      await expect(sut.handleScreenshotAnalysis({ id: 'asset-1' })).resolves.toBe(JobStatus.Success);

      expect(mocks.storage.readFile).toHaveBeenCalledWith('/data/thumbs/user-1/asset-1-preview.jpeg');
      expect(mocks.screenshot.getTopicNames).toHaveBeenCalledWith('user-1', 80);
      expect(mocks.screenshotAnalysis.complete).toHaveBeenCalledWith({
        url: 'http://192.168.2.15:8080/v1',
        apiKey: 'secret-key',
        model: 'image-extraction',
        timeoutMs: 120_000,
        messages: [
          { role: 'system', content: SCREENSHOT_ANALYSIS_PROMPT.system },
          {
            role: 'user',
            content: [
              { type: 'text', text: expect.stringContaining('Existing topics: ["Cooking","Tools"]') },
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
        [{ name: 'Cooking', icon: '🍝' }],
      );
      expect(mocks.asset.upsertJobStatus).toHaveBeenCalledWith({
        assetId: 'asset-1',
        screenshotAnalyzedAt: expect.any(Date),
      });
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

    it('should fail and log the router error without the api key', async () => {
      mocks.screenshotAnalysis.complete.mockRejectedValue(
        new Error('Chat completion request failed with status 503: all providers failed'),
      );

      await expect(sut.handleScreenshotAnalysis({ id: 'asset-1' })).resolves.toBe(JobStatus.Failed);

      expect(mocks.screenshot.saveAnalysis).not.toHaveBeenCalled();
      expect(mocks.asset.upsertJobStatus).not.toHaveBeenCalled();
      const logged = vi.mocked(mocks.logger.error).mock.calls.flat().join(' ');
      expect(logged).toContain('all providers failed');
      expect(logged).not.toContain('secret-key');
    });

    it('should fail on an invalid model response', async () => {
      mocks.screenshotAnalysis.complete.mockResolvedValue({ content: 'I cannot help with that.', model: null });

      await expect(sut.handleScreenshotAnalysis({ id: 'asset-1' })).resolves.toBe(JobStatus.Failed);
      expect(mocks.screenshot.saveAnalysis).not.toHaveBeenCalled();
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
          name: 'Cooking',
          icon: '🍝',
          source: ScreenshotTopicSource.Ai,
          count: 5,
          inboxCount: 3,
          coverAssetIds: ['asset-1'],
        },
      ]);

      await expect(sut.getOverview(factory.auth())).resolves.toEqual({
        enabled: false,
        counts: { inbox: 3, later: 0, done: 2, archived: 0, total: 5 },
        topics: [
          {
            id: 'topic-1',
            name: 'Cooking',
            icon: '🍝',
            source: ScreenshotTopicSource.Ai,
            count: 5,
            inboxCount: 3,
            coverAssetIds: ['asset-1'],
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

  describe('analyze', () => {
    it('should queue a forced analysis', async () => {
      mocks.systemMetadata.get.mockResolvedValue(enabledConfig);
      mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set(['asset-1']));

      await sut.analyze(factory.auth(), 'asset-1');

      expect(mocks.job.queue).toHaveBeenCalledWith({
        name: JobName.ScreenshotAnalysis,
        data: { id: 'asset-1', force: true },
      });
    });

    it('should reject when disabled', async () => {
      mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set(['asset-1']));
      await expect(sut.analyze(factory.auth(), 'asset-1')).rejects.toBeInstanceOf(BadRequestException);
    });
  });

  describe('createTopic', () => {
    it('should reject duplicate names', async () => {
      mocks.screenshot.getTopicByName.mockResolvedValue({ id: 'topic-1' } as any);
      await expect(sut.createTopic(factory.auth(), { name: 'cooking' })).rejects.toBeInstanceOf(BadRequestException);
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
