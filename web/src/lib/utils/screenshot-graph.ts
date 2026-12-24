import { ScreenshotState, type ScreenshotResponseDto, type ScreenshotTopicResponseDto } from '@immich/sdk';

export const noTopicId = 'no-topic';

export type TopicGraphNode = {
  type: 'topic';
  id: string;
  parentId: string | null;
  name: string;
  icon: string;
  count: number;
  radius: number;
};

export type ScreenshotGraphItemNode = {
  type: 'screenshot';
  id: string;
  label: string;
  state: ScreenshotState;
  thumbhash: string | null;
  radius: number;
};

export type ScreenshotGraphNode = TopicGraphNode | ScreenshotGraphItemNode;
export type ScreenshotGraphLink = { source: string; target: string };
export type ScreenshotGraph = { nodes: ScreenshotGraphNode[]; links: ScreenshotGraphLink[] };

type GraphOptions = { states: ReadonlySet<ScreenshotState>; noTopicLabel: string };

export const screenshotStateColors: Record<ScreenshotState, { light: string; dark: string }> = {
  [ScreenshotState.Inbox]: { light: '#257de0', dark: '#338ced' },
  [ScreenshotState.Later]: { light: '#f47230', dark: '#e76624' },
  [ScreenshotState.Done]: { light: '#00b894', dark: '#00a888' },
  [ScreenshotState.Archived]: { light: '#8a8a8a', dark: '#8a8a8a' },
};

const screenshotRadius = 9;
const topicRadius = (count: number, isSubtopic: boolean) =>
  Math.min(isSubtopic ? 34 : 48, (isSubtopic ? 14 : 20) + Math.sqrt(count) * 1.8);

export const getScreenshotLabel = ({ title, asset }: Pick<ScreenshotResponseDto, 'title' | 'asset'>) =>
  title || asset.originalFileName;

export const getDropResult = ({ topics }: Pick<ScreenshotResponseDto, 'topics'>, topicId: string) => {
  const coveredParents = new Set(topics.map(({ parentId }) => parentId));
  const directIds = topics.filter(({ id }) => !coveredParents.has(id)).map(({ id }) => id);
  if (topicId === noTopicId || directIds.includes(topicId)) {
    return;
  }

  const isMove = directIds.length <= 1;
  return { isMove, topicIds: isMove ? [topicId] : [...new Set([...topics.map(({ id }) => id), topicId])] };
};

const getAssignedTopicIds = (screenshot: ScreenshotResponseDto, topicIds: ReadonlySet<string>) => {
  const assigned = screenshot.topics.filter(({ id }) => topicIds.has(id));
  const coveredParents = new Set(assigned.map(({ parentId }) => parentId));
  return assigned.filter(({ id }) => !coveredParents.has(id)).map(({ id }) => id);
};

export const buildScreenshotGraph = (
  topics: ScreenshotTopicResponseDto[],
  screenshots: ScreenshotResponseDto[],
  { states, noTopicLabel }: GraphOptions,
): ScreenshotGraph => {
  const topicsById = new Map(topics.map((topic) => [topic.id, topic]));
  const topicIds = new Set(topicsById.keys());
  const members = new Map<string, Set<string>>();
  const links: ScreenshotGraphLink[] = [];
  const nodes: ScreenshotGraphNode[] = [];

  const addMember = (topicId: string, assetId: string) => {
    const assetIds = members.get(topicId) ?? new Set();
    members.set(topicId, assetIds.add(assetId));
  };

  for (const topic of topics) {
    if (topic.parentId && topicIds.has(topic.parentId)) {
      links.push({ source: topic.id, target: topic.parentId });
    }
  }

  for (const screenshot of screenshots) {
    if (!states.has(screenshot.state)) {
      continue;
    }

    nodes.push({
      type: 'screenshot',
      id: screenshot.assetId,
      label: getScreenshotLabel(screenshot),
      state: screenshot.state,
      thumbhash: screenshot.asset.thumbhash,
      radius: screenshotRadius,
    });

    const assignedIds = getAssignedTopicIds(screenshot, topicIds);
    for (const topicId of assignedIds.length > 0 ? assignedIds : [noTopicId]) {
      links.push({ source: screenshot.assetId, target: topicId });
      addMember(topicId, screenshot.assetId);
      const parentId = topicsById.get(topicId)?.parentId;
      if (parentId) {
        addMember(parentId, screenshot.assetId);
      }
    }
  }

  const topicNodes = topics.map(({ id, name, icon, parentId }): TopicGraphNode => {
    const count = members.get(id)?.size ?? 0;
    return { type: 'topic', id, parentId, name, icon: icon || '🗂️', count, radius: topicRadius(count, !!parentId) };
  });

  const unassignedCount = members.get(noTopicId)?.size ?? 0;
  if (unassignedCount > 0) {
    topicNodes.push({
      type: 'topic',
      id: noTopicId,
      parentId: null,
      name: noTopicLabel,
      icon: '❔',
      count: unassignedCount,
      radius: topicRadius(unassignedCount, false),
    });
  }

  return { nodes: [...topicNodes, ...nodes], links };
};

export const getRelatedNodeIds = ({ links }: ScreenshotGraph, id: string) => {
  const incoming = new Map<string, string[]>();
  for (const { source, target } of links) {
    const sources = incoming.get(target) ?? [];
    sources.push(source);
    incoming.set(target, sources);
  }

  const related = new Set([id, ...links.filter(({ source }) => source === id).map(({ target }) => target)]);
  const addDescendants = (parentId: string) => {
    for (const source of incoming.get(parentId) ?? []) {
      related.add(source);
      addDescendants(source);
    }
  };
  addDescendants(id);
  return related;
};

export const matchesScreenshotQuery = (screenshot: ScreenshotResponseDto, query: string) => {
  const text = [
    getScreenshotLabel(screenshot),
    screenshot.summary,
    ...screenshot.tags,
    ...screenshot.topics.map(({ name }) => name),
  ]
    .join('\n')
    .toLocaleLowerCase();
  return text.includes(query.trim().toLocaleLowerCase());
};
