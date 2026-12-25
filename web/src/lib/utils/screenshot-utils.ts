import {
  ScreenshotState,
  type ScreenshotListResponseDto,
  type ScreenshotOverviewResponseDto,
  type ScreenshotResponseDto,
} from '@immich/sdk';
import type { InfiniteData } from '@tanstack/svelte-query';

export type ScreenshotFilter = {
  state: ScreenshotState;
  topicId?: string;
  query?: string;
};

export type ScreenshotLink = { href: string; label: string };

const screenshotStates = new Set<string>(Object.values(ScreenshotState));
const maxLinkLabelLength = 48;

export const parseScreenshotFilter = (searchParams: Pick<URLSearchParams, 'get'>): ScreenshotFilter => {
  const state = searchParams.get('state') ?? '';
  const topicId = searchParams.get('topic')?.trim();
  const query = searchParams.get('q')?.trim();
  return {
    state: screenshotStates.has(state) ? (state as ScreenshotState) : ScreenshotState.Inbox,
    topicId: topicId || undefined,
    query: query || undefined,
  };
};

const defaultGraphStates = [ScreenshotState.Inbox, ScreenshotState.Later, ScreenshotState.Done];

export const parseScreenshotStates = (value: string | null): ReadonlySet<ScreenshotState> =>
  new Set(
    value === null
      ? defaultGraphStates
      : value.split(',').filter((state): state is ScreenshotState => screenshotStates.has(state)),
  );

export const formatScreenshotStates = (states: ReadonlySet<ScreenshotState>) => {
  const isDefault = states.size === defaultGraphStates.length && defaultGraphStates.every((state) => states.has(state));
  return isDefault ? undefined : [...states].join(',') || 'none';
};

export const matchesScreenshotFilter = (
  screenshot: Pick<ScreenshotResponseDto, 'state' | 'topics'>,
  { state, topicId }: Pick<ScreenshotFilter, 'state' | 'topicId'>,
) =>
  screenshot.state === state &&
  (!topicId || screenshot.topics.some(({ id, parentId }) => id === topicId || parentId === topicId));

type NestableTopic = { id: string; parentId?: string | null };

export const getTopLevelTopics = <T extends NestableTopic>(topics: T[]) => topics.filter(({ parentId }) => !parentId);

export const getSubtopics = <T extends NestableTopic>(topics: T[], parentId: string) =>
  topics.filter((topic) => topic.parentId === parentId);

export const sortTopicsAsTree = <T extends NestableTopic>(topics: T[]) => {
  const ids = new Set(topics.map(({ id }) => id));
  return topics
    .filter(({ parentId }) => !parentId || !ids.has(parentId))
    .flatMap((topic) => [topic, ...getSubtopics(topics, topic.id)]);
};

export const toScreenshotLink = (raw: string): ScreenshotLink | undefined => {
  const value = raw.trim();
  if (!value || /\s/.test(value)) {
    return;
  }

  const hasHttpScheme = /^https?:\/\//i.test(value);
  if (!hasHttpScheme && /^[a-z][\d+.a-z-]*:(?!\d)/i.test(value)) {
    return;
  }

  let url: URL;
  try {
    url = new URL(hasHttpScheme ? value : `https://${value.replace(/^\/+/, '')}`);
  } catch {
    return;
  }

  if (!url.hostname.includes('.')) {
    return;
  }

  const path = url.pathname === '/' ? '' : url.pathname.replace(/\/$/, '');
  const label = url.hostname.replace(/^www\./, '') + path;
  return {
    href: url.href,
    label: label.length > maxLinkLabelLength ? `${label.slice(0, maxLinkLabelLength - 1)}…` : label,
  };
};

export const toScreenshotLinks = (links: string[]) => {
  const result = new Map<string, ScreenshotLink>();
  for (const link of links) {
    const normalized = toScreenshotLink(link);
    if (normalized && !result.has(normalized.href)) {
      result.set(normalized.href, normalized);
    }
  }
  return [...result.values()];
};

const isOverview = (data: object): data is ScreenshotOverviewResponseDto => 'counts' in data && 'topics' in data;
const isListPages = (data: object): data is InfiniteData<ScreenshotListResponseDto> => 'pages' in data;
const isScreenshot = (data: object): data is ScreenshotResponseDto => 'assetId' in data;

const patchOne = (screenshot: ScreenshotResponseDto, assetId: string, patch: Partial<ScreenshotResponseDto>) =>
  screenshot.assetId === assetId ? { ...screenshot, ...patch } : screenshot;

export const patchScreenshotData = <T>(data: T, assetId: string, patch: Partial<ScreenshotResponseDto>): T => {
  if (!data || typeof data !== 'object') {
    return data;
  }

  if (Array.isArray(data)) {
    return data.map((item: ScreenshotResponseDto) => patchOne(item, assetId, patch)) as T;
  }

  if (isListPages(data)) {
    return {
      ...data,
      pages: data.pages.map((page) => ({ ...page, items: page.items.map((item) => patchOne(item, assetId, patch)) })),
    };
  }

  if (isScreenshot(data)) {
    return patchOne(data, assetId, patch) as T;
  }

  return data;
};

export const moveScreenshotInOverview = <T>(
  data: T,
  screenshot: Pick<ScreenshotResponseDto, 'state' | 'topics'>,
  state: ScreenshotState,
): T => {
  if (!data || typeof data !== 'object' || !isOverview(data) || screenshot.state === state) {
    return data;
  }

  const from = screenshot.state;
  const topicIds = new Set(screenshot.topics.flatMap(({ id, parentId }) => [id, parentId]));
  const inboxDelta = (state === ScreenshotState.Inbox ? 1 : 0) - (from === ScreenshotState.Inbox ? 1 : 0);

  return {
    ...data,
    counts: {
      ...data.counts,
      [from]: Math.max(0, data.counts[from] - 1),
      [state]: data.counts[state] + 1,
    },
    topics: data.topics.map((topic) =>
      topicIds.has(topic.id) ? { ...topic, inboxCount: Math.max(0, topic.inboxCount + inboxDelta) } : topic,
    ),
  };
};

export const updateScreenshotCacheEntry = <T>(
  data: T,
  screenshot: Pick<ScreenshotResponseDto, 'assetId' | 'state' | 'topics'>,
  state: ScreenshotState,
): T => {
  if (data && typeof data === 'object' && isOverview(data)) {
    return moveScreenshotInOverview(data, screenshot, state);
  }
  return patchScreenshotData(data, screenshot.assetId, { state });
};
