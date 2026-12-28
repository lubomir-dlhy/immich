import {
  getSubtopics,
  getTopLevelTopics,
  matchesScreenshotFilter,
  parseScreenshotFilter,
  patchScreenshotData,
  revealInStrip,
  sortTopicsAsTree,
  toScreenshotLink,
  toScreenshotLinks,
  updateScreenshotCacheEntry,
} from '#lib/utils/screenshot-utils.ts';
import { factory } from '#test/unit/factories.ts';
import { ScreenshotState } from '@immich/sdk';

describe('parseScreenshotFilter', () => {
  it('defaults to the inbox', () => {
    expect(parseScreenshotFilter(new URLSearchParams())).toEqual({
      state: ScreenshotState.Inbox,
      topicId: undefined,
      query: undefined,
    });
  });

  it('reads state, topic and query', () => {
    expect(parseScreenshotFilter(new URLSearchParams('state=later&topic=abc&q=%20pasta%20'))).toEqual({
      state: ScreenshotState.Later,
      topicId: 'abc',
      query: 'pasta',
    });
  });

  it('ignores an unknown state', () => {
    expect(parseScreenshotFilter(new URLSearchParams('state=deleted')).state).toBe(ScreenshotState.Inbox);
  });
});

describe('matchesScreenshotFilter', () => {
  const topic = { id: 'topic-1', name: 'Recipes', icon: null, parentId: null };

  it('matches on state', () => {
    const screenshot = factory.screenshot({ state: ScreenshotState.Later });
    expect(matchesScreenshotFilter(screenshot, { state: ScreenshotState.Later })).toBe(true);
    expect(matchesScreenshotFilter(screenshot, { state: ScreenshotState.Inbox })).toBe(false);
  });

  it('matches on topic', () => {
    const screenshot = factory.screenshot({ topics: [topic] });
    expect(matchesScreenshotFilter(screenshot, { state: ScreenshotState.Inbox, topicId: 'topic-1' })).toBe(true);
    expect(matchesScreenshotFilter(screenshot, { state: ScreenshotState.Inbox, topicId: 'topic-2' })).toBe(false);
  });

  it('matches a parent topic through its subtopics', () => {
    const screenshot = factory.screenshot({
      topics: [{ id: 'llm', name: 'AI & LLMs', icon: null, parentId: 'software' }],
    });
    expect(matchesScreenshotFilter(screenshot, { state: ScreenshotState.Inbox, topicId: 'software' })).toBe(true);
    expect(matchesScreenshotFilter(screenshot, { state: ScreenshotState.Inbox, topicId: 'llm' })).toBe(true);
    expect(matchesScreenshotFilter(screenshot, { state: ScreenshotState.Inbox, topicId: 'cooking' })).toBe(false);
  });
});

describe('topic tree', () => {
  const software = { id: 'software', parentId: null };
  const cooking = { id: 'cooking', parentId: null };
  const llm = { id: 'llm', parentId: 'software' };
  const asr = { id: 'asr', parentId: 'software' };

  it('separates top-level topics and subtopics', () => {
    const topics = [llm, software, asr, cooking];
    expect(getTopLevelTopics(topics)).toEqual([software, cooking]);
    expect(getSubtopics(topics, 'software')).toEqual([llm, asr]);
  });

  it('orders subtopics under their parent and keeps orphans', () => {
    expect(sortTopicsAsTree([llm, cooking, software, asr])).toEqual([cooking, software, llm, asr]);
    expect(sortTopicsAsTree([llm, cooking])).toEqual([llm, cooking]);
  });
});

describe('toScreenshotLink', () => {
  it('prefixes a bare domain with https', () => {
    expect(toScreenshotLink('example.com')).toEqual({ href: 'https://example.com/', label: 'example.com' });
  });

  it('keeps a full url and shortens the label', () => {
    expect(toScreenshotLink('https://www.example.com/recipes/pasta/')).toEqual({
      href: 'https://www.example.com/recipes/pasta/',
      label: 'example.com/recipes/pasta',
    });
  });

  it('keeps a port on a bare domain', () => {
    expect(toScreenshotLink('example.com:8080/x')?.href).toBe('https://example.com:8080/x');
  });

  it.each(['javascript:alert(1)', 'mailto:me@example.com', 'not a link', 'localhost', '', ' '.repeat(3)])(
    'rejects %j',
    (value) => {
      expect(toScreenshotLink(value)).toBeUndefined();
    },
  );

  it('truncates long labels', () => {
    const link = toScreenshotLink(`example.com/${'a'.repeat(80)}`);
    expect(link?.label).toHaveLength(48);
    expect(link?.label.endsWith('…')).toBe(true);
  });

  it('deduplicates links that resolve to the same url', () => {
    expect(toScreenshotLinks(['example.com', 'https://example.com', 'github.com'])).toEqual([
      { href: 'https://example.com/', label: 'example.com' },
      { href: 'https://github.com/', label: 'github.com' },
    ]);
  });
});

describe('screenshot cache updates', () => {
  it('patches a screenshot inside infinite list pages', () => {
    const first = factory.screenshot();
    const second = factory.screenshot();
    const data = { pages: [{ items: [first, second], hasNextPage: false }], pageParams: [undefined] };

    const patched = patchScreenshotData(data, second.assetId, { state: ScreenshotState.Done });

    expect(patched.pages[0].items.map(({ state }) => state)).toEqual([ScreenshotState.Inbox, ScreenshotState.Done]);
    expect(data.pages[0].items[1].state).toBe(ScreenshotState.Inbox);
  });

  it('patches arrays and single screenshots', () => {
    const screenshot = factory.screenshot();
    expect(patchScreenshotData([screenshot], screenshot.assetId, { title: 'New' })[0].title).toBe('New');
    expect(patchScreenshotData(screenshot, screenshot.assetId, { title: 'New' }).title).toBe('New');
    expect(patchScreenshotData(null, screenshot.assetId, { title: 'New' })).toBeNull();
  });

  it('adjusts the inbox count of the parent of a subtopic', () => {
    const parent = factory.screenshotTopic({ count: 1, inboxCount: 1 });
    const child = factory.screenshotTopic({ parentId: parent.id, count: 1, inboxCount: 1 });
    const overview = factory.screenshotOverview({
      counts: { inbox: 1, later: 0, done: 0, archived: 0, total: 1 },
      topics: [parent, child],
    });
    const screenshot = factory.screenshot({
      topics: [{ id: child.id, name: child.name, icon: child.icon, parentId: parent.id }],
    });

    const updated = updateScreenshotCacheEntry(overview, screenshot, ScreenshotState.Done);

    expect(updated.topics.map(({ inboxCount }) => inboxCount)).toEqual([0, 0]);
  });

  it('moves counts in the overview and adjusts topic inbox counts', () => {
    const topic = factory.screenshotTopic({ count: 2, inboxCount: 2 });
    const other = factory.screenshotTopic({ count: 1, inboxCount: 1 });
    const overview = factory.screenshotOverview({
      counts: { inbox: 3, later: 1, done: 0, archived: 0, total: 4 },
      topics: [topic, other],
    });
    const screenshot = factory.screenshot({
      topics: [{ id: topic.id, name: topic.name, icon: topic.icon, parentId: null }],
    });

    const updated = updateScreenshotCacheEntry(overview, screenshot, ScreenshotState.Done);

    expect(updated.counts).toEqual({ inbox: 2, later: 1, done: 1, archived: 0, total: 4 });
    expect(updated.topics.map(({ inboxCount }) => inboxCount)).toEqual([1, 1]);

    const undone = updateScreenshotCacheEntry(
      updated,
      { ...screenshot, state: ScreenshotState.Done },
      ScreenshotState.Inbox,
    );
    expect(undone).toEqual(overview);
  });
});

describe('revealInStrip', () => {
  const createStrip = () => {
    const strip = document.createElement('div');
    strip.style.cssText = 'display: flex; width: 300px; overflow-x: auto';
    const items = Array.from({ length: 10 }, () => {
      const item = document.createElement('div');
      item.style.cssText = 'flex: 0 0 100px; height: 20px';
      return item;
    });
    strip.append(...items);
    document.body.append(strip);
    return { strip, items };
  };

  it('scrolls to an item outside the visible part', () => {
    const { strip, items } = createStrip();
    revealInStrip(items[6]);
    expect(strip.scrollLeft).toBe(500);
    strip.remove();
  });

  it('leaves the strip alone when the item is visible', () => {
    const { strip, items } = createStrip();
    revealInStrip(items[1]);
    expect(strip.scrollLeft).toBe(0);
    strip.remove();
  });
});
