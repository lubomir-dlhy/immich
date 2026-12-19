import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import z from 'zod';
import { OnJob } from 'src/decorators.js';
import { AuthDto } from 'src/dtos/auth.dto.js';
import {
  DEFAULT_SCREENSHOT_STATES,
  ScreenshotBulkUpdateDto,
  ScreenshotListResponseDto,
  ScreenshotOverviewResponseDto,
  ScreenshotResponseDto,
  ScreenshotReviewDto,
  ScreenshotSearchDto,
  ScreenshotTopicCreateDto,
  ScreenshotTopicMergeDto,
  ScreenshotTopicResponseDto,
  ScreenshotTopicUpdateDto,
  ScreenshotUpdateDto,
  mapScreenshot,
  mapScreenshotTopic,
} from 'src/dtos/screenshot.dto.js';
import {
  AssetType,
  AssetVisibility,
  JobName,
  JobStatus,
  Permission,
  QueueName,
  ScreenshotKind,
  ScreenshotTopicSource,
} from 'src/enum.js';
import { Resource } from 'src/resource-paths.js';
import { BaseService } from 'src/services/base.service.js';
import type { JobOf } from 'src/types.js';
import { mimeTypes } from 'src/utils/mime-types.js';
import { batched } from 'src/utils/misc.js';

export const SCREENSHOT_ANALYSIS_PROMPT = {
  system:
    'You analyse one image from a personal photo library. Decide whether it is a screenshot or other saved digital content (full screen or cropped: app UI, web page, social post, chat, code, document, map, slide, quote graphic, infographic). Photos of the real world, even of a screen, are not. Reply with JSON only.',
  instructions:
    'Return {"isScreenshot":bool,"confidence":0-1,"kind":one of [social_post,article,chat,code,product,place,recipe,video,document,quote,tool,other],"title":str,"summary":str,"topics":[1-2 str],"newTopicIcon":one emoji,"tags":[str],"keyPoints":[str],"links":[str],"language":ISO 639-1}. Topics are broad shelves that collect many screenshots, not a description of this one: reuse an existing topic whenever it is even roughly related. Only if none fits, propose a broad English topic of 1-3 words in Title Case, such as Software & Tools, Food & Recipes, Personal Finance, Health & Fitness, Travel & Places, Shopping, Home & Energy, Outdoors, Ideas & Inspiration. Never put product, brand, place or person names in a topic; they belong in tags. Title, summary and keyPoints in the language of the content. Max 5 keyPoints, max 8 tags. links: URLs or domains visible in the image.',
};

const SCREENSHOT_FILE_NAME =
  /screenshot|screen shot|screen_shot|snímka obrazovky|snimka|bildschirmfoto|capture d.?écran|скриншот/i;
const ANALYSIS_TIMEOUT_MS = 120_000;
const MAX_PROMPT_TOPICS = 80;
const REVIEW_MIN_AGE_MS = 2 * 24 * 60 * 60 * 1000;

const MAX_TOPICS = 2;
const MAX_TAGS = 8;
const MAX_KEY_POINTS = 5;
const MAX_LINKS = 10;

type CandidateAsset = {
  make: string | null;
  model: string | null;
  originalFileName: string;
  description: string | null;
};

export const isScreenshotCandidate = ({ make, model, originalFileName, description }: CandidateAsset) =>
  (!make && !model) || SCREENSHOT_FILE_NAME.test(originalFileName) || /screenshot/i.test(description ?? '');

export const buildScreenshotPrompt = (topicNames: string[]) =>
  `Existing topics: ${JSON.stringify(topicNames)}\n${SCREENSHOT_ANALYSIS_PROMPT.instructions}`;

const toTrimmedString = (value: unknown) =>
  typeof value === 'string' || typeof value === 'number' ? String(value).trim() : '';

const lenientString = z
  .unknown()
  .optional()
  .transform((value) => toTrimmedString(value));

const lenientStrings = z
  .unknown()
  .optional()
  .transform((value) =>
    (Array.isArray(value) ? value : typeof value === 'string' ? [value] : []).map((item) => toTrimmedString(item)),
  );

const ScreenshotAnalysisSchema = z.object({
  isScreenshot: z.union([z.boolean(), z.enum(['true', 'false']).transform((value) => value === 'true')]),
  confidence: z.coerce.number().catch(0),
  kind: lenientString,
  title: lenientString,
  summary: lenientString,
  topics: lenientStrings,
  newTopicIcon: lenientString,
  tags: lenientStrings,
  keyPoints: lenientStrings,
  links: lenientStrings,
  language: lenientString,
});

const uniqueCaseInsensitive = (values: string[], limit: number) => {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const value of values) {
    const key = value.toLowerCase();
    if (!value || seen.has(key)) {
      continue;
    }
    seen.add(key);
    result.push(value);
    if (result.length >= limit) {
      break;
    }
  }
  return result;
};

const toLanguage = (value: string) => {
  const match = /^([a-z]{2})(?:[-_].*)?$/.exec(value.toLowerCase());
  return match ? match[1] : null;
};

const toKind = (value: string) => {
  const kind = value.toLowerCase().replaceAll(/[\s-]+/g, '_');
  return (Object.values(ScreenshotKind) as string[]).includes(kind) ? (kind as ScreenshotKind) : ScreenshotKind.Other;
};

export type ScreenshotAnalysis = {
  isScreenshot: boolean;
  confidence: number;
  kind: ScreenshotKind;
  title: string;
  summary: string;
  topics: string[];
  newTopicIcon: string | null;
  tags: string[];
  keyPoints: string[];
  links: string[];
  language: string | null;
};

const parseJsonObject = (content: string): unknown => {
  const start = content.indexOf('{');
  const end = content.lastIndexOf('}');
  if (start === -1 || end <= start) {
    return undefined;
  }

  try {
    return JSON.parse(content.slice(start, end + 1));
  } catch {
    return undefined;
  }
};

export const parseScreenshotAnalysis = (content: string): ScreenshotAnalysis | null => {
  const result = ScreenshotAnalysisSchema.safeParse(parseJsonObject(content));
  if (!result.success) {
    return null;
  }

  const analysis = result.data;
  const confidence = Number.isFinite(analysis.confidence) ? Math.min(1, Math.max(0, analysis.confidence)) : 0;

  return {
    isScreenshot: analysis.isScreenshot,
    confidence,
    kind: toKind(analysis.kind),
    title: analysis.title.slice(0, 200),
    summary: analysis.summary.slice(0, 2000),
    topics: uniqueCaseInsensitive(
      analysis.topics.map((topic) => topic.slice(0, 60)),
      MAX_TOPICS,
    ),
    newTopicIcon: analysis.newTopicIcon ? analysis.newTopicIcon.slice(0, 16) : null,
    tags: uniqueCaseInsensitive(
      analysis.tags.map((tag) => tag.replace(/^#+/, '').trim()),
      MAX_TAGS,
    ),
    keyPoints: analysis.keyPoints.filter(Boolean).slice(0, MAX_KEY_POINTS),
    links: [...new Set(analysis.links.filter(Boolean))].slice(0, MAX_LINKS),
    language: toLanguage(analysis.language),
  };
};

@Injectable()
export class ScreenshotService extends BaseService {
  async getOverview(auth: AuthDto): Promise<ScreenshotOverviewResponseDto> {
    const { screenshotAnalysis } = await this.getConfig({ withCache: true });
    const [stateCounts, topics] = await Promise.all([
      this.screenshotRepository.getStateCounts(auth.user.id),
      this.screenshotRepository.getTopicsWithCounts(auth.user.id),
    ]);

    const counts = { inbox: 0, later: 0, done: 0, archived: 0, total: 0 };
    for (const { state, count } of stateCounts) {
      counts[state] = count;
      counts.total += count;
    }

    return { enabled: screenshotAnalysis.enabled, counts, topics: topics.map((topic) => mapScreenshotTopic(topic)) };
  }

  async search(auth: AuthDto, dto: ScreenshotSearchDto): Promise<ScreenshotListResponseDto> {
    const { items, hasNextPage } = await this.screenshotRepository.search(auth.user.id, {
      states: dto.state ? [dto.state] : DEFAULT_SCREENSHOT_STATES,
      topicId: dto.topicId,
      query: dto.query || undefined,
      page: dto.page,
      size: dto.size,
    });

    return { items: items.map((item) => mapScreenshot(item)), hasNextPage };
  }

  async getReview(auth: AuthDto, { count }: ScreenshotReviewDto): Promise<ScreenshotResponseDto[]> {
    const now = new Date();
    const seed = now.toISOString().slice(0, 10);
    const items = await this.screenshotRepository.getForReview(
      auth.user.id,
      count,
      seed,
      new Date(now.getTime() - REVIEW_MIN_AGE_MS),
    );
    return items.map((item) => mapScreenshot(item));
  }

  async get(auth: AuthDto, assetId: string): Promise<ScreenshotResponseDto> {
    const allowed = await this.checkAccess({ auth, permission: Permission.ScreenshotRead, ids: [assetId] });
    const screenshot = allowed.has(assetId) ? await this.screenshotRepository.get(auth.user.id, assetId) : undefined;
    if (!screenshot) {
      throw new NotFoundException('Screenshot not found');
    }

    return mapScreenshot(screenshot);
  }

  async update(auth: AuthDto, assetId: string, dto: ScreenshotUpdateDto): Promise<ScreenshotResponseDto> {
    await this.requireAccess({ auth, permission: Permission.ScreenshotUpdate, ids: [assetId] });
    await this.findOrFail(auth.user.id, assetId);

    if (dto.topicIds) {
      const topicIds = [...new Set(dto.topicIds)];
      const owned = await this.accessRepository.screenshotTopic.checkOwnerAccess(auth.user.id, new Set(topicIds));
      if (owned.size !== topicIds.length) {
        throw new BadRequestException('Not found or no access to one or more topics');
      }
      await this.screenshotRepository.setTopics(auth.user.id, assetId, topicIds);
    }

    if (dto.state) {
      await this.screenshotRepository.updateState(auth.user.id, [assetId], dto.state);
    }

    this.sendChanged(auth);
    return mapScreenshot(await this.findOrFail(auth.user.id, assetId));
  }

  async updateAll(auth: AuthDto, { assetIds, state }: ScreenshotBulkUpdateDto): Promise<void> {
    await this.requireAccess({ auth, permission: Permission.ScreenshotUpdate, ids: assetIds });
    const updated = await this.screenshotRepository.updateState(auth.user.id, assetIds, state);
    if (updated.length > 0) {
      this.sendChanged(auth);
    }
  }

  async analyze(auth: AuthDto, assetId: string): Promise<void> {
    await this.requireAccess({ auth, permission: Permission.ScreenshotUpdate, ids: [assetId] });
    const { screenshotAnalysis } = await this.getConfig({ withCache: true });
    if (!screenshotAnalysis.enabled) {
      throw new BadRequestException('Screenshot analysis is disabled');
    }

    await this.jobRepository.queue({ name: JobName.ScreenshotAnalysis, data: { id: assetId, force: true } });
  }

  async createTopic(auth: AuthDto, { name, icon }: ScreenshotTopicCreateDto): Promise<ScreenshotTopicResponseDto> {
    if (await this.screenshotRepository.getTopicByName(auth.user.id, name)) {
      throw new BadRequestException('A topic with that name already exists');
    }

    const topic = await this.screenshotRepository.createTopic({
      ownerId: auth.user.id,
      name,
      icon: icon ?? null,
      source: ScreenshotTopicSource.User,
    });
    this.sendChanged(auth);

    return mapScreenshotTopic({ ...topic, count: 0, inboxCount: 0, coverAssetIds: [] });
  }

  async updateTopic(auth: AuthDto, id: string, dto: ScreenshotTopicUpdateDto): Promise<ScreenshotTopicResponseDto> {
    await this.requireAccess({ auth, permission: Permission.ScreenshotTopicUpdate, ids: [id] });

    if (dto.name) {
      const duplicate = await this.screenshotRepository.getTopicByName(auth.user.id, dto.name);
      if (duplicate && duplicate.id !== id) {
        throw new BadRequestException('A topic with that name already exists');
      }
    }

    await this.screenshotRepository.updateTopic(id, {
      ...(dto.name !== undefined && { name: dto.name }),
      ...(dto.icon !== undefined && { icon: dto.icon }),
      source: ScreenshotTopicSource.User,
    });
    this.sendChanged(auth);

    return this.getTopicResponse(auth.user.id, id);
  }

  async deleteTopic(auth: AuthDto, id: string): Promise<void> {
    await this.requireAccess({ auth, permission: Permission.ScreenshotTopicDelete, ids: [id] });
    await this.screenshotRepository.deleteTopic(id);
    this.sendChanged(auth);
  }

  async mergeTopics(auth: AuthDto, id: string, dto: ScreenshotTopicMergeDto): Promise<ScreenshotTopicResponseDto> {
    const sourceIds = [...new Set(dto.ids)].filter((sourceId) => sourceId !== id);
    if (sourceIds.length === 0) {
      throw new BadRequestException('Cannot merge a topic into itself');
    }

    await this.requireAccess({ auth, permission: Permission.ScreenshotTopicUpdate, ids: [id] });
    await this.requireAccess({ auth, permission: Permission.ScreenshotTopicDelete, ids: sourceIds });

    await this.screenshotRepository.mergeTopics(auth.user.id, id, sourceIds);
    this.sendChanged(auth);

    return this.getTopicResponse(auth.user.id, id);
  }

  @OnJob({ name: JobName.ScreenshotAnalysisQueueAll, queue: QueueName.ScreenshotAnalysis })
  async handleQueueScreenshotAnalysis({ force }: JobOf<JobName.ScreenshotAnalysisQueueAll>): Promise<JobStatus> {
    const { screenshotAnalysis } = await this.getConfig({ withCache: false });
    if (!screenshotAnalysis.enabled) {
      return JobStatus.Skipped;
    }

    for await (const assets of batched(this.screenshotRepository.streamAssetsForAnalysis(force))) {
      await this.jobRepository.queueAll(
        assets.map((asset) => ({ name: JobName.ScreenshotAnalysis, data: { id: asset.id } })),
      );
    }

    return JobStatus.Success;
  }

  @OnJob({ name: JobName.ScreenshotAnalysis, queue: QueueName.ScreenshotAnalysis })
  async handleScreenshotAnalysis({ id, force }: JobOf<JobName.ScreenshotAnalysis>): Promise<JobStatus> {
    const { screenshotAnalysis: config } = await this.getConfig({ withCache: true });
    if (!config.enabled) {
      return JobStatus.Skipped;
    }

    const asset = await this.screenshotRepository.getAssetForAnalysis(id);
    if (!asset) {
      return JobStatus.Failed;
    }

    if (asset.type !== AssetType.Image || asset.visibility === AssetVisibility.Hidden || asset.deletedAt) {
      return JobStatus.Skipped;
    }

    if (!asset.previewFile) {
      return JobStatus.Failed;
    }

    if (!force && !isScreenshotCandidate(asset)) {
      await this.assetRepository.upsertJobStatus({ assetId: id, screenshotAnalyzedAt: new Date() });
      return JobStatus.Success;
    }

    const [image, topicNames] = await Promise.all([
      this.storageRepository.readFile(asset.previewFile),
      this.screenshotRepository.getTopicNames(asset.ownerId, MAX_PROMPT_TOPICS),
    ]);

    let result;
    try {
      result = await this.screenshotAnalysisRepository.complete({
        url: config.url,
        apiKey: config.apiKey,
        model: config.model,
        timeoutMs: ANALYSIS_TIMEOUT_MS,
        messages: [
          { role: 'system', content: SCREENSHOT_ANALYSIS_PROMPT.system },
          {
            role: 'user',
            content: [
              { type: 'text', text: buildScreenshotPrompt(topicNames) },
              {
                type: 'image_url',
                image_url: { url: `data:${mimeTypes.lookup(asset.previewFile)};base64,${image.toString('base64')}` },
              },
            ],
          },
        ],
      });
    } catch (error: any) {
      this.logger.error(`Screenshot analysis request for asset ${id} failed: ${error?.message ?? error}`);
      return JobStatus.Failed;
    }

    const analysis = parseScreenshotAnalysis(result.content);
    if (!analysis) {
      this.logger.warn(
        `Screenshot analysis for asset ${id} returned an invalid response: ${result.content.slice(0, 200)}`,
      );
      return JobStatus.Failed;
    }

    const topics = analysis.isScreenshot ? analysis.topics.map((name) => ({ name, icon: analysis.newTopicIcon })) : [];

    await this.screenshotRepository.saveAnalysis(
      {
        assetId: id,
        ownerId: asset.ownerId,
        isScreenshot: analysis.isScreenshot,
        confidence: analysis.confidence,
        kind: analysis.kind,
        title: analysis.title,
        summary: analysis.summary,
        keyPoints: analysis.keyPoints,
        tags: analysis.tags,
        links: analysis.links,
        language: analysis.language,
        model: result.model,
        analyzedAt: new Date(),
      },
      topics,
    );
    await this.assetRepository.upsertJobStatus({ assetId: id, screenshotAnalyzedAt: new Date() });
    this.resourceRepository.send({ userIds: [asset.ownerId], changed: [Resource.screenshots()] });

    this.logger.debug(`Analysed asset ${id} as ${analysis.isScreenshot ? analysis.kind : 'not a screenshot'}`);
    return JobStatus.Success;
  }

  private async findOrFail(ownerId: string, assetId: string) {
    const screenshot = await this.screenshotRepository.get(ownerId, assetId);
    if (!screenshot) {
      throw new NotFoundException('Screenshot not found');
    }
    return screenshot;
  }

  private async getTopicResponse(ownerId: string, id: string) {
    const topics = await this.screenshotRepository.getTopicsWithCounts(ownerId);
    const topic = topics.find((topic) => topic.id === id);
    if (!topic) {
      throw new NotFoundException('Topic not found');
    }
    return mapScreenshotTopic(topic);
  }

  private sendChanged(auth: AuthDto) {
    this.resourceRepository.send({ userIds: [auth.user.id], changed: [Resource.screenshots()] });
  }
}
