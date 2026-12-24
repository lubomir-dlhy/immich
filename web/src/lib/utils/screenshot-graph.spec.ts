import {
  buildScreenshotGraph,
  getDropResult,
  getRelatedNodeIds,
  matchesScreenshotQuery,
  noTopicId,
} from '#lib/utils/screenshot-graph.ts';
import { factory } from '#test/unit/factories.ts';
import { ScreenshotState, type ScreenshotTopicResponseDto } from '@immich/sdk';

const food = factory.screenshotTopic({ name: 'Food' });
const pasta = factory.screenshotTopic({ name: 'Pasta', parentId: food.id });
const tools = factory.screenshotTopic({ name: 'Tools' });
const topics = [food, pasta, tools];
const states = new Set([ScreenshotState.Inbox, ScreenshotState.Later]);
const options = { states, noTopicLabel: 'No topic' };

const summary = ({ id, name, icon, parentId }: ScreenshotTopicResponseDto) => ({ id, name, icon, parentId });
const countOf = (graph: ReturnType<typeof buildScreenshotGraph>, id: string) => {
  const node = graph.nodes.find((node) => node.id === id);
  return node?.type === 'topic' ? node.count : undefined;
};

describe('buildScreenshotGraph', () => {
  it('links subtopics to parents and screenshots to every topic they are in', () => {
    const shared = factory.screenshot({ topics: [summary(pasta), summary(tools)] });

    const graph = buildScreenshotGraph(topics, [shared], options);

    expect(graph.links).toEqual([
      { source: pasta.id, target: food.id },
      { source: shared.assetId, target: pasta.id },
      { source: shared.assetId, target: tools.id },
    ]);
    expect([food, pasta, tools].map(({ id }) => countOf(graph, id))).toEqual([1, 1, 1]);
  });

  it('counts a screenshot in a topic and its subtopic once and links it to the subtopic', () => {
    const screenshot = factory.screenshot({ topics: [summary(food), summary(pasta)] });

    const graph = buildScreenshotGraph(topics, [screenshot], options);

    expect(graph.links.filter(({ source }) => source === screenshot.assetId)).toEqual([
      { source: screenshot.assetId, target: pasta.id },
    ]);
    expect(countOf(graph, food.id)).toBe(1);
  });

  it('groups screenshots without a known topic', () => {
    const unknown = factory.screenshot({ topics: [summary(factory.screenshotTopic())] });

    const graph = buildScreenshotGraph(topics, [factory.screenshot(), unknown], options);

    expect(countOf(graph, noTopicId)).toBe(2);
  });

  it('leaves out screenshots in other states', () => {
    const done = factory.screenshot({ state: ScreenshotState.Done, topics: [summary(tools)] });

    const graph = buildScreenshotGraph(topics, [done], options);

    expect(graph.nodes.map(({ id }) => id)).toEqual(topics.map(({ id }) => id));
    expect(countOf(graph, tools.id)).toBe(0);
  });
});

describe('tag clusters', () => {
  const tagged = (count: number, tags: string[], inTopics = [summary(tools)]) =>
    Array.from({ length: count }, () => factory.screenshot({ tags, topics: inTopics }));
  const clustersOf = (graph: ReturnType<typeof buildScreenshotGraph>) =>
    graph.nodes.filter((node) => node.type === 'cluster');

  it('groups a large topic by its most shared tags, each screenshot once', () => {
    const slack = tagged(6, ['Slack', 'Chat']);
    const chat = tagged(4, ['chat']);
    const other = tagged(3, ['tools']);

    const graph = buildScreenshotGraph(topics, [...slack, ...chat, ...other], options);

    expect(clustersOf(graph).map(({ name, count, parentId }) => ({ name, count, parentId }))).toEqual([
      { name: 'Chat', count: 10, parentId: tools.id },
    ]);
    expect(graph.links.find(({ source }) => source === slack[0].assetId)?.target).toBe(`${tools.id}:chat`);
    expect(graph.links.find(({ source }) => source === other[0].assetId)?.target).toBe(tools.id);
    expect(countOf(graph, tools.id)).toBe(13);
  });

  it('keeps small topics and tags shared by nearly everything ungrouped', () => {
    const small = tagged(5, ['pasta'], [summary(food)]);
    const uniform = tagged(12, ['android']);

    expect(clustersOf(buildScreenshotGraph(topics, [...small, ...uniform], options))).toEqual([]);
  });

  it('relates a clustered screenshot to its cluster and topic', () => {
    const slack = tagged(6, ['slack']);
    const graph = buildScreenshotGraph(topics, [...slack, ...tagged(6, ['email'])], options);
    const clusterId = `${tools.id}:slack`;

    expect(getRelatedNodeIds(graph, slack[0].assetId)).toEqual(new Set([slack[0].assetId, clusterId, tools.id]));
    expect(getRelatedNodeIds(graph, clusterId)).toEqual(
      new Set([clusterId, tools.id, ...slack.map(({ assetId }) => assetId)]),
    );
  });
});

describe('getRelatedNodeIds', () => {
  const inPasta = factory.screenshot({ topics: [summary(pasta)] });
  const inTools = factory.screenshot({ topics: [summary(tools)] });
  const graph = buildScreenshotGraph(topics, [inPasta, inTools], options);

  it('includes everything below a topic', () => {
    expect(getRelatedNodeIds(graph, food.id)).toEqual(new Set([food.id, pasta.id, inPasta.assetId]));
  });

  it('includes the topics of a screenshot but not its siblings', () => {
    expect(getRelatedNodeIds(graph, inTools.assetId)).toEqual(new Set([inTools.assetId, tools.id]));
  });
});

describe('matchesScreenshotQuery', () => {
  const screenshot = factory.screenshot({ title: 'Creamy Tomato', tags: ['dinner'], topics: [summary(pasta)] });

  it.each(['tomato', ' DINNER ', 'pasta'])('matches %s', (query) => {
    expect(matchesScreenshotQuery(screenshot, query)).toBe(true);
  });

  it('does not match other text', () => {
    expect(matchesScreenshotQuery(screenshot, 'invoice')).toBe(false);
  });
});

describe('getDropResult', () => {
  it('replaces the only topic', () => {
    expect(getDropResult({ topics: [summary(tools)] }, pasta.id)).toEqual({ isMove: true, topicIds: [pasta.id] });
  });

  it('treats a subtopic and its parent as one topic', () => {
    const result = getDropResult({ topics: [summary(food), summary(pasta)] }, tools.id);
    expect(result).toEqual({ isMove: true, topicIds: [tools.id] });
  });

  it('keeps the topics of a screenshot that has several', () => {
    const other = factory.screenshotTopic();
    const result = getDropResult({ topics: [summary(tools), summary(other)] }, pasta.id);
    expect(result).toEqual({ isMove: false, topicIds: [tools.id, other.id, pasta.id] });
  });

  it('ignores the current topic and the group without a topic', () => {
    expect(getDropResult({ topics: [summary(tools)] }, tools.id)).toBeUndefined();
    expect(getDropResult({ topics: [summary(tools)] }, noTopicId)).toBeUndefined();
  });
});
