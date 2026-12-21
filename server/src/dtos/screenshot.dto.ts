import { createZodDto } from '@immich/nestjs-standard-schema/zod';
import z from 'zod';
import {
  ScreenshotKind,
  ScreenshotKindSchema,
  ScreenshotState,
  ScreenshotStateSchema,
  ScreenshotTopicSource,
  ScreenshotTopicSourceSchema,
} from 'src/enum.js';
import { hexOrBufferToBase64 } from 'src/utils/bytes.js';
import { asDateTimeString } from 'src/utils/date.js';

const topicName = z.string().trim().min(1).max(60).describe('Topic name');
const topicIcon = z.string().trim().min(1).max(16).describe('Topic icon (a single emoji)');
const topicParentId = z.uuidv4().describe('ID of the top-level topic this topic is a subtopic of');

const ScreenshotTopicSummarySchema = z
  .object({
    id: z.uuidv4().describe('Topic ID'),
    name: z.string().describe('Topic name'),
    icon: z.string().nullable().describe('Topic icon (a single emoji)'),
    parentId: topicParentId.nullable(),
  })
  .meta({ id: 'ScreenshotTopicSummaryDto' });

const ScreenshotAssetSchema = z
  .object({
    originalFileName: z.string().describe('Original file name'),
    fileCreatedAt: z.string().meta({ format: 'date-time' }).describe('File creation date'),
    width: z.int().nullable().describe('Width in pixels'),
    height: z.int().nullable().describe('Height in pixels'),
    thumbhash: z.string().nullable().describe('Base64 encoded thumbhash'),
  })
  .meta({ id: 'ScreenshotAssetDto' });

export const ScreenshotResponseSchema = z
  .object({
    assetId: z.uuidv4().describe('Asset ID'),
    isScreenshot: z.boolean().describe('Whether the analysis classified the image as a screenshot'),
    confidence: z.number().meta({ format: 'double' }).describe('Classification confidence between 0 and 1'),
    kind: ScreenshotKindSchema,
    title: z.string().describe('Title'),
    summary: z.string().describe('Summary'),
    keyPoints: z.array(z.string()).describe('Key points'),
    tags: z.array(z.string()).describe('Tags'),
    links: z.array(z.string()).describe('URLs or domains visible in the screenshot'),
    language: z.string().nullable().describe('ISO 639-1 language code of the content'),
    model: z.string().nullable().describe('Model that produced the analysis'),
    state: ScreenshotStateSchema,
    topics: z.array(ScreenshotTopicSummarySchema).describe('Topics'),
    analyzedAt: z.string().meta({ format: 'date-time' }).describe('Analysis date'),
    reviewedAt: z.string().meta({ format: 'date-time' }).nullable().describe('Date of the last state change'),
    asset: ScreenshotAssetSchema,
  })
  .meta({ id: 'ScreenshotResponseDto' });

export class ScreenshotResponseDto extends createZodDto(ScreenshotResponseSchema) {}

const ScreenshotTopicResponseSchema = z
  .object({
    id: z.uuidv4().describe('Topic ID'),
    parentId: topicParentId.nullable(),
    name: z.string().describe('Topic name'),
    icon: z.string().nullable().describe('Topic icon (a single emoji)'),
    source: ScreenshotTopicSourceSchema,
    count: z.int().describe('Number of screenshots in the topic and its subtopics'),
    inboxCount: z.int().describe('Number of screenshots in the topic and its subtopics that are in the inbox'),
    coverAssetIds: z.array(z.uuidv4()).describe('Up to three newest asset IDs in the topic'),
  })
  .meta({ id: 'ScreenshotTopicResponseDto' });

export class ScreenshotTopicResponseDto extends createZodDto(ScreenshotTopicResponseSchema) {}

const ScreenshotCountsSchema = z
  .object({
    inbox: z.int(),
    later: z.int(),
    done: z.int(),
    archived: z.int(),
    total: z.int(),
  })
  .meta({ id: 'ScreenshotCountsDto' });

export class ScreenshotOverviewResponseDto extends createZodDto(
  z
    .object({
      enabled: z.boolean().describe('Whether screenshot analysis is enabled'),
      counts: ScreenshotCountsSchema,
      topics: z.array(ScreenshotTopicResponseSchema).describe('Topics sorted by count'),
    })
    .meta({ id: 'ScreenshotOverviewResponseDto' }),
) {}

export class ScreenshotSearchDto extends createZodDto(
  z.object({
    state: ScreenshotStateSchema.optional().describe('Filter by state; omitted means inbox and later'),
    topicId: z.uuidv4().optional().describe('Filter by topic ID, including its subtopics'),
    query: z.string().trim().max(200).optional().describe('Text to search in titles, summaries, tags and topics'),
    page: z.coerce.number().int().min(1).default(1).describe('Page number'),
    size: z.coerce.number().int().min(1).max(200).default(50).describe('Number of items per page'),
  }),
) {}

export class ScreenshotListResponseDto extends createZodDto(
  z
    .object({
      items: z.array(ScreenshotResponseSchema),
      hasNextPage: z.boolean(),
    })
    .meta({ id: 'ScreenshotListResponseDto' }),
) {}

export class ScreenshotReviewDto extends createZodDto(
  z.object({
    count: z.coerce.number().int().min(1).max(50).default(6).describe('Number of screenshots to return'),
  }),
) {}

export class ScreenshotAssetParamDto extends createZodDto(
  z.object({
    assetId: z.uuidv4().describe('Asset ID'),
  }),
) {}

export class ScreenshotUpdateDto extends createZodDto(
  z
    .object({
      state: ScreenshotStateSchema.optional(),
      topicIds: z.array(z.uuidv4()).max(20).optional().describe('Topic IDs that replace the current topics'),
    })
    .meta({ id: 'ScreenshotUpdateDto' }),
) {}

export class ScreenshotBulkUpdateDto extends createZodDto(
  z
    .object({
      assetIds: z.array(z.uuidv4()).min(1).max(1000).describe('Asset IDs'),
      state: ScreenshotStateSchema,
    })
    .meta({ id: 'ScreenshotBulkUpdateDto' }),
) {}

export class ScreenshotTopicCreateDto extends createZodDto(
  z
    .object({ name: topicName, icon: topicIcon.optional(), parentId: topicParentId.optional() })
    .meta({ id: 'ScreenshotTopicCreateDto' }),
) {}

export class ScreenshotTopicUpdateDto extends createZodDto(
  z
    .object({
      name: topicName.optional(),
      icon: topicIcon.nullable().optional(),
      parentId: topicParentId.nullable().optional(),
    })
    .meta({ id: 'ScreenshotTopicUpdateDto' }),
) {}

export class ScreenshotTopicMergeDto extends createZodDto(
  z
    .object({ ids: z.array(z.uuidv4()).min(1).max(100).describe('IDs of the topics to merge into this topic') })
    .meta({ id: 'ScreenshotTopicMergeDto' }),
) {}

export const DEFAULT_SCREENSHOT_STATES = [ScreenshotState.Inbox, ScreenshotState.Later];

const screenshotKinds = new Set<string>(Object.values(ScreenshotKind));

export const toScreenshotKind = (kind: string) =>
  screenshotKinds.has(kind) ? (kind as ScreenshotKind) : ScreenshotKind.Other;

type ScreenshotRow = {
  assetId: string;
  isScreenshot: boolean;
  confidence: number;
  kind: string;
  title: string;
  summary: string;
  keyPoints: string[];
  tags: string[];
  links: string[];
  language: string | null;
  model: string | null;
  state: ScreenshotState;
  analyzedAt: Date;
  reviewedAt: Date | null;
  originalFileName: string;
  fileCreatedAt: Date;
  width: number | null;
  height: number | null;
  thumbhash: Buffer | null;
  topics: Array<{ id: string; name: string; icon: string | null; parentId: string | null }>;
};

export const mapScreenshot = (row: ScreenshotRow): ScreenshotResponseDto => ({
  assetId: row.assetId,
  isScreenshot: row.isScreenshot,
  confidence: row.confidence,
  kind: toScreenshotKind(row.kind),
  title: row.title,
  summary: row.summary,
  keyPoints: row.keyPoints,
  tags: row.tags,
  links: row.links,
  language: row.language,
  model: row.model,
  state: row.state,
  topics: row.topics.map(({ id, name, icon, parentId }) => ({ id, name, icon, parentId })),
  analyzedAt: asDateTimeString(row.analyzedAt),
  reviewedAt: row.reviewedAt ? asDateTimeString(row.reviewedAt) : null,
  asset: {
    originalFileName: row.originalFileName,
    fileCreatedAt: asDateTimeString(row.fileCreatedAt),
    width: row.width,
    height: row.height,
    thumbhash: row.thumbhash ? hexOrBufferToBase64(row.thumbhash) : null,
  },
});

type ScreenshotTopicRow = {
  id: string;
  parentId: string | null;
  name: string;
  icon: string | null;
  source: ScreenshotTopicSource;
  count: number;
  inboxCount: number;
  coverAssetIds: string[];
};

export const mapScreenshotTopic = (row: ScreenshotTopicRow): ScreenshotTopicResponseDto => ({
  id: row.id,
  parentId: row.parentId,
  name: row.name,
  icon: row.icon,
  source: row.source,
  count: row.count,
  inboxCount: row.inboxCount,
  coverAssetIds: [...new Set(row.coverAssetIds)].slice(0, 3),
});
