import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import z from 'zod';
import { SCREENSHOT_ANALYSIS_MAX_FAILURES } from 'src/constants.js';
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
import {
  ScreenshotAnalysisError,
  type ScreenshotAnalysisErrorCategory,
} from 'src/repositories/screenshot-analysis.repository.js';
import { VISIBLE_ASSET_STATES } from 'src/repositories/screenshot.repository.js';
import { Resource } from 'src/resource-paths.js';
import { BaseService } from 'src/services/base.service.js';
import type { JobOf } from 'src/types.js';
import { isScreenshotTopicNameConstraint } from 'src/utils/database.js';
import { mimeTypes } from 'src/utils/mime-types.js';
import { batched } from 'src/utils/misc.js';

export const SCREENSHOT_ANALYSIS_PROMPT = {
  system:
    'You analyse one image from a personal photo library. Decide whether it is a screenshot or other saved digital content (full screen or cropped: app UI, web page, social post, chat, code, document, map, slide, quote graphic, infographic). Photos of the real world, even of a screen, are not. Reply with JSON only.',
  instructions:
    'Return {"isScreenshot":bool,"confidence":0-1,"kind":one of [social_post,article,chat,code,product,place,recipe,video,document,quote,tool,other],"title":str,"summary":str,"topics":[1-2 str],"newTopicIcon":one emoji,"tags":[str],"keyPoints":[str],"links":[str],"language":ISO 639-1}. Each topic is a path "Shelf > Subtopic". A shelf is a broad area that collects many screenshots, such as Software & Tools, Food & Recipes, Personal Finance, Health & Fitness, Travel & Places, Shopping, Home & Energy, Outdoors, Ideas & Inspiration. A subtopic is a narrower field inside it that still collects many screenshots, such as Software & Tools > AI & LLMs, Software & Tools > Speech & ASR, Software & Tools > Developer Tools, Software & Tools > Design Tools, Food & Recipes > Baking. Topics are not a description of this screenshot: reuse an existing topic whenever it is even roughly related, and an existing shelf whenever possible. Only if none fits, propose a new one in English, 1-3 words per level in Title Case. Never put product, brand, place or person names in a topic; they belong in tags. Title, summary and keyPoints in the language of the content. Max 5 keyPoints, max 8 tags. links: URLs or domains visible in the image.',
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

export const buildScreenshotPrompt = (topicPaths: string[]) =>
  `Existing topics: ${JSON.stringify(topicPaths)}\n${SCREENSHOT_ANALYSIS_PROMPT.instructions}`;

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

export type ScreenshotTopicPath = { name: string; parent: string | null };

const TOPIC_PATH_SEPARATOR = /\s*[>›»]\s*/;

const toTopicPaths = (values: string[]) => {
  const paths = values.flatMap((value): ScreenshotTopicPath[] => {
    const levels = value
      .split(TOPIC_PATH_SEPARATOR)
      .map((level) => level.trim().slice(0, 60))
      .filter(Boolean);
    if (levels.length === 0) {
      return [];
    }

    const name = levels.at(-1)!;
    const parent = levels.length > 1 ? levels[0] : null;
    return [{ name, parent: parent && parent.toLowerCase() !== name.toLowerCase() ? parent : null }];
  });

  const parents = new Set(paths.map(({ parent }) => parent?.toLowerCase()));
  const seen = new Set<string>();
  const result: ScreenshotTopicPath[] = [];
  for (const path of paths) {
    const key = path.name.toLowerCase();
    if (seen.has(key) || (!path.parent && parents.has(key))) {
      continue;
    }
    seen.add(key);
    result.push(path);
    if (result.length >= MAX_TOPICS) {
      break;
    }
  }
  return result;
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
  topics: ScreenshotTopicPath[];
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

export type ScreenshotAnalysisParseResult =
  | { analysis: ScreenshotAnalysis }
  | { error: Extract<ScreenshotAnalysisErrorCategory, 'invalid_json' | 'schema_mismatch'> };

export const parseScreenshotAnalysis = (content: string): ScreenshotAnalysisParseResult => {
  const json = parseJsonObject(content);
  if (json === undefined) {
    return { error: 'invalid_json' };
  }

  const result = ScreenshotAnalysisSchema.safeParse(json);
  if (!result.success) {
    return { error: 'schema_mismatch' };
  }

  const analysis = result.data;
  const confidence = Number.isFinite(analysis.confidence) ? Math.min(1, Math.max(0, analysis.confidence)) : 0;

  return {
    analysis: {
      isScreenshot: analysis.isScreenshot,
      confidence,
      kind: toKind(analysis.kind),
      title: analysis.title.slice(0, 200),
      summary: analysis.summary.slice(0, 2000),
      topics: toTopicPaths(analysis.topics),
      newTopicIcon: analysis.newTopicIcon ? analysis.newTopicIcon.slice(0, 16) : null,
      tags: uniqueCaseInsensitive(
        analysis.tags.map((tag) => tag.replace(/^#+/, '').trim()),
        MAX_TAGS,
      ),
      keyPoints: analysis.keyPoints.filter(Boolean).slice(0, MAX_KEY_POINTS),
      links: [...new Set(analysis.links.filter(Boolean))].slice(0, MAX_LINKS),
      language: toLanguage(analysis.language),
    },
  };
};

const DUPLICATE_TOPIC_MESSAGE = 'A topic with that name already exists';

const rethrowDuplicateTopic = (error: unknown): never => {
  if (isScreenshotTopicNameConstraint(error)) {
    throw new BadRequestException(DUPLICATE_TOPIC_MESSAGE);
  }
  throw error;
};

type AnalyzableAsset = { type: AssetType; visibility: AssetVisibility; deletedAt: Date | null };

const isAnalyzable = ({ type, visibility, deletedAt }: AnalyzableAsset) =>
  type === AssetType.Image && VISIBLE_ASSET_STATES.includes(visibility) && !deletedAt;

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

  async remove(auth: AuthDto, assetId: string): Promise<void> {
    await this.requireAccess({ auth, permission: Permission.ScreenshotUpdate, ids: [assetId] });
    await this.findOrFail(auth.user.id, assetId);
    await this.screenshotRepository.remove(auth.user.id, assetId);
    this.sendChanged(auth);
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

    const asset = await this.screenshotRepository.getAssetForAnalysis(assetId);
    if (!asset || !isAnalyzable(asset)) {
      throw new BadRequestException('Only images on the timeline or in the archive can be analysed');
    }

    await this.jobRepository.queue({
      name: JobName.ScreenshotAnalysis,
      data: { id: assetId, force: true, skipCandidateCheck: true },
    });
  }

  async createTopic(
    auth: AuthDto,
    { name, icon, parentId }: ScreenshotTopicCreateDto,
  ): Promise<ScreenshotTopicResponseDto> {
    if (await this.screenshotRepository.getTopicByName(auth.user.id, name)) {
      throw new BadRequestException(DUPLICATE_TOPIC_MESSAGE);
    }

    if (parentId) {
      await this.requireParentTopic(auth, parentId);
    }

    const topic = await this.screenshotRepository
      .createTopic({
        ownerId: auth.user.id,
        parentId: parentId ?? null,
        name,
        icon: icon ?? null,
        source: ScreenshotTopicSource.User,
      })
      .catch(rethrowDuplicateTopic);
    this.sendChanged(auth);

    return mapScreenshotTopic({ ...topic, count: 0, inboxCount: 0, coverAssetIds: [] });
  }

  async updateTopic(auth: AuthDto, id: string, dto: ScreenshotTopicUpdateDto): Promise<ScreenshotTopicResponseDto> {
    await this.requireAccess({ auth, permission: Permission.ScreenshotTopicUpdate, ids: [id] });

    if (dto.name) {
      const duplicate = await this.screenshotRepository.getTopicByName(auth.user.id, dto.name);
      if (duplicate && duplicate.id !== id) {
        throw new BadRequestException(DUPLICATE_TOPIC_MESSAGE);
      }
    }

    if (dto.parentId) {
      if (dto.parentId === id) {
        throw new BadRequestException('A topic cannot be its own subtopic');
      }
      await this.requireParentTopic(auth, dto.parentId);
      if (await this.screenshotRepository.hasSubtopics(id)) {
        throw new BadRequestException('A topic with subtopics cannot become a subtopic');
      }
    }

    await this.screenshotRepository
      .updateTopic(id, {
        ...(dto.name !== undefined && { name: dto.name }),
        ...(dto.icon !== undefined && { icon: dto.icon }),
        ...(dto.parentId !== undefined && { parentId: dto.parentId }),
        source: ScreenshotTopicSource.User,
      })
      .catch(rethrowDuplicateTopic);
    this.sendChanged(auth);

    return this.getTopicResponse(auth.user.id, id);
  }

  async deleteTopic(auth: AuthDto, id: string): Promise<void> {
    await this.requireAccess({ auth, permission: Permission.ScreenshotTopicDelete, ids: [id] });
    await this.screenshotRepository.deleteTopic(auth.user.id, id);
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

  async analyzeTopic(auth: AuthDto, id: string): Promise<void> {
    await this.requireAccess({ auth, permission: Permission.ScreenshotTopicUpdate, ids: [id] });
    const { screenshotAnalysis } = await this.getConfig({ withCache: true });
    if (!screenshotAnalysis.enabled) {
      throw new BadRequestException('Screenshot analysis is disabled');
    }

    const assetIds = await this.screenshotRepository.getTopicAssetIds(id);
    await this.jobRepository.queueAll(
      assetIds.map((assetId) => ({ name: JobName.ScreenshotAnalysis, data: { id: assetId, force: true } })),
    );
  }

  @OnJob({ name: JobName.ScreenshotAnalysisQueueAll, queue: QueueName.ScreenshotAnalysis })
  async handleQueueScreenshotAnalysis({ force }: JobOf<JobName.ScreenshotAnalysisQueueAll>): Promise<JobStatus> {
    const { screenshotAnalysis } = await this.getConfig({ withCache: false });
    if (!screenshotAnalysis.enabled) {
      return JobStatus.Skipped;
    }

    for await (const assets of batched(this.screenshotRepository.streamAssetsForAnalysis(force))) {
      await this.jobRepository.queueAll(
        assets.map((asset) => ({ name: JobName.ScreenshotAnalysis, data: { id: asset.id, ...(force && { force }) } })),
      );
    }

    return JobStatus.Success;
  }

  @OnJob({ name: JobName.ScreenshotAnalysis, queue: QueueName.ScreenshotAnalysis })
  async handleScreenshotAnalysis({
    id,
    force,
    skipCandidateCheck,
  }: JobOf<JobName.ScreenshotAnalysis>): Promise<JobStatus> {
    const { screenshotAnalysis: config } = await this.getConfig({ withCache: true });
    if (!config.enabled) {
      return JobStatus.Skipped;
    }

    const asset = await this.screenshotRepository.getAssetForAnalysis(id);
    if (!asset) {
      return JobStatus.Failed;
    }

    if (!isAnalyzable(asset)) {
      return JobStatus.Skipped;
    }

    if (
      !force &&
      (asset.screenshotAnalyzedAt || (asset.screenshotAnalysisFailures ?? 0) >= SCREENSHOT_ANALYSIS_MAX_FAILURES)
    ) {
      return JobStatus.Skipped;
    }

    if (asset.screenshotRemovedAt && !skipCandidateCheck) {
      return JobStatus.Skipped;
    }

    if (!asset.previewFile) {
      return JobStatus.Failed;
    }

    if (!skipCandidateCheck && !isScreenshotCandidate(asset)) {
      await this.screenshotRepository.markAnalyzed(id);
      return JobStatus.Success;
    }

    const [image, topicPaths] = await Promise.all([
      this.storageRepository.readFile(asset.previewFile),
      this.screenshotRepository.getTopicPaths(asset.ownerId, MAX_PROMPT_TOPICS),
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
              { type: 'text', text: buildScreenshotPrompt(topicPaths) },
              {
                type: 'image_url',
                image_url: { url: `data:${mimeTypes.lookup(asset.previewFile)};base64,${image.toString('base64')}` },
              },
            ],
          },
        ],
      });
    } catch (error) {
      if (!(error instanceof ScreenshotAnalysisError)) {
        throw error;
      }
      return this.failAnalysis(id, error.category, error.status, null);
    }

    const parsed = parseScreenshotAnalysis(result.content);
    if ('error' in parsed) {
      return this.failAnalysis(id, parsed.error, undefined, result.model);
    }

    const { analysis } = parsed;
    const topics = analysis.isScreenshot
      ? analysis.topics.map((topic) => ({ ...topic, icon: analysis.newTopicIcon }))
      : [];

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
    await this.screenshotRepository.markAnalyzed(id);
    this.resourceRepository.send({ userIds: [asset.ownerId], changed: [Resource.screenshots()] });

    this.logger.debug(`Analysed asset ${id} as ${analysis.isScreenshot ? analysis.kind : 'not a screenshot'}`);
    return JobStatus.Success;
  }

  private async failAnalysis(
    id: string,
    category: ScreenshotAnalysisErrorCategory,
    status: number | undefined,
    model: string | null,
  ) {
    await this.screenshotRepository.recordFailure(id);
    this.logger.warn(
      `Screenshot analysis failed for asset ${id}: category=${category} status=${status ?? 'none'} model=${model ?? 'unknown'}`,
    );
    return JobStatus.Failed;
  }

  private async requireParentTopic(auth: AuthDto, parentId: string) {
    await this.requireAccess({ auth, permission: Permission.ScreenshotTopicUpdate, ids: [parentId] });
    const parent = await this.screenshotRepository.getTopic(parentId);
    if (!parent || parent.parentId) {
      throw new BadRequestException('Subtopics can only be added to a top-level topic');
    }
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
