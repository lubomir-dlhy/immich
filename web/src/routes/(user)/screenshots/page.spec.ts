import { Route } from '#lib/route.ts';
import { factory } from '#test/unit/factories.ts';
import { test } from '#test/unit/fixtures.ts';
import type { Mock } from '#test/unit/mocks/mock.ts';
import { ScreenshotState, type ScreenshotResponseDto, type ScreenshotTopicResponseDto } from '@immich/sdk';
import { expect } from 'vitest';
import { page } from 'vitest/browser';
import Page from './+page.svelte';
import { load } from './+page.ts';

const recipes = factory.screenshotTopic({ name: 'Recipes', icon: '🍳', count: 2, inboxCount: 1 });
const tools = factory.screenshotTopic({ name: 'Dev Tools', icon: '🛠️', count: 1, inboxCount: 1 });

const card = (title: string) => page.getByRole('article', { name: title });

const setup = (
  api: Mock['api'],
  screenshots: ScreenshotResponseDto[],
  topics: ScreenshotTopicResponseDto[] = [recipes, tools],
) => {
  const counts = { inbox: 0, later: 0, done: 0, archived: 0, total: screenshots.length };
  for (const { state } of screenshots) {
    counts[state]++;
  }
  api.on({
    getScreenshotOverview: () => ({ json: factory.screenshotOverview({ counts, topics }) }),
    searchScreenshots: ({ params }) => ({
      json: {
        items: screenshots.filter(
          (screenshot) =>
            screenshot.state === (params?.state ?? ScreenshotState.Inbox) &&
            (!params?.topicId ||
              screenshot.topics.some(({ id, parentId }) => id === params.topicId || parentId === params.topicId)),
        ),
        hasNextPage: false,
      },
    }),
    updateScreenshot: ({ params, body }) => {
      const screenshot = screenshots.find(({ assetId }) => assetId === params.assetId)!;
      return { json: { ...screenshot, ...(body.state && { state: body.state }) } };
    },
    removeScreenshot: ({ params }) => {
      screenshots.splice(
        screenshots.findIndex(({ assetId }) => assetId === params.assetId),
        1,
      );
      return { status: 204 };
    },
  });
};

test('renders screenshots with their analysis, topics and links', async ({ api, router, render }) => {
  setup(api, [
    factory.screenshot({
      title: 'Creamy tomato pasta',
      summary: 'A 20 minute pasta recipe.',
      keyPoints: ['Use San Marzano tomatoes', 'Finish with basil'],
      links: ['example.com/pasta', 'javascript:alert(1)'],
      tags: ['pasta'],
      topics: [{ id: recipes.id, name: recipes.name, icon: recipes.icon, parentId: null }],
    }),
  ]);
  await router.goto(Route.screenshots());

  await render(Page, load);

  const pasta = card('Creamy tomato pasta');
  await expect.element(pasta).toBeVisible();
  await expect.element(pasta.getByText('A 20 minute pasta recipe.')).toBeVisible();
  await expect.element(pasta.getByRole('button', { name: 'Recipes' })).toBeVisible();
  await expect
    .element(pasta.getByRole('link', { name: 'example.com/pasta' }))
    .toHaveAttribute('href', 'https://example.com/pasta');
  expect(pasta.getByRole('link').elements()).toHaveLength(1);
  await expect.element(pasta.getByText('#pasta')).toBeVisible();

  await expect.element(page.getByText('Use San Marzano tomatoes')).not.toBeInTheDocument();
  await pasta.getByRole('button', { name: 'key_points_count' }).click();
  await expect.element(page.getByText('Use San Marzano tomatoes')).toBeVisible();

  await expect.element(page.getByTestId('screenshot-topics').getByText('Dev Tools')).toBeVisible();
});

test('marking a screenshot as done removes it at once and undo brings it back', async ({
  api,
  router,
  render,
  settle,
  app,
}) => {
  const screenshot = factory.screenshot({ title: 'Useful CLI flags' });
  setup(api, [screenshot, factory.screenshot({ title: 'Another one' })]);
  await router.goto(Route.screenshots());
  await render(Page, load);

  await card('Useful CLI flags').getByRole('button', { name: 'mark_as_done' }).click();

  await expect.element(card('Useful CLI flags')).not.toBeInTheDocument();
  await expect.element(card('Another one')).toBeVisible();
  await settle();
  expect(api.updateScreenshot).toHaveBeenCalledWith({
    params: { assetId: screenshot.assetId },
    body: { state: ScreenshotState.Done },
  });

  await expect.element(app.toast('screenshot_marked_done')).toBeVisible();
  await page.getByRole('button', { name: 'undo', exact: true }).click();
  await settle();

  await expect.element(card('Useful CLI flags')).toBeVisible();
  expect(api.updateScreenshot).toHaveBeenCalledWith({
    params: { assetId: screenshot.assetId },
    body: { state: ScreenshotState.Inbox },
  });
});

test('removes a screenshot without deleting the image', async ({ api, router, render, settle, app }) => {
  const screenshot = factory.screenshot({ title: 'Wrongly detected photo' });
  setup(api, [screenshot, factory.screenshot({ title: 'Another one' })]);
  await router.goto(Route.screenshots());
  await render(Page, load);

  await card('Wrongly detected photo').getByRole('button', { name: 'more_screenshot_actions' }).click();
  await page.getByRole('menuitem', { name: 'remove_from_screenshots' }).click();
  await settle();

  expect(api.removeScreenshot).toHaveBeenCalledWith({ params: { assetId: screenshot.assetId } });
  await expect.element(app.toast('screenshot_removed')).toBeVisible();
  await expect.element(card('Wrongly detected photo')).not.toBeInTheDocument();
  await expect.element(card('Another one')).toBeVisible();
});

test('selecting a topic filters the list through the url', async ({ api, router, render, settle }) => {
  setup(api, [
    factory.screenshot({
      title: 'Pasta',
      topics: [{ id: recipes.id, name: recipes.name, icon: recipes.icon, parentId: null }],
    }),
    factory.screenshot({
      title: 'Ripgrep',
      topics: [{ id: tools.id, name: tools.name, icon: tools.icon, parentId: null }],
    }),
  ]);
  await router.goto(Route.screenshots());
  await render(Page, load);

  await page.getByRole('button', { name: 'screenshot_topic_filter' }).nth(1).click();
  await settle();

  expect(router.url.searchParams.get('topic')).toBe(recipes.id);
  await expect.element(card('Pasta')).toBeVisible();
  await expect.element(card('Ripgrep')).not.toBeInTheDocument();
});

test('shows the subtopics of the selected topic and filters by them', async ({ api, router, render, settle }) => {
  const software = factory.screenshotTopic({ name: 'Software & Tools', icon: '🛠️', count: 2 });
  const llm = factory.screenshotTopic({ name: 'AI & LLMs', icon: '🤖', parentId: software.id, count: 1 });
  const asr = factory.screenshotTopic({ name: 'Speech & ASR', icon: '🎙️', parentId: software.id, count: 1 });
  const summary = ({ id, name, icon, parentId }: ScreenshotTopicResponseDto) => ({ id, name, icon, parentId });
  setup(
    api,
    [
      factory.screenshot({ title: 'Chatbot', topics: [summary(llm)] }),
      factory.screenshot({ title: 'Whisper', topics: [summary(asr)] }),
    ],
    [software, llm, asr],
  );
  await router.goto(Route.screenshots());
  await render(Page, load);

  await expect.element(card('Chatbot')).toBeVisible();
  expect(page.getByRole('button', { name: 'screenshot_topic_filter' }).elements()).toHaveLength(2);
  await expect.element(page.getByTestId('screenshot-subtopics')).not.toBeInTheDocument();

  await page.getByRole('button', { name: 'screenshot_topic_filter' }).nth(1).click();
  await settle();

  const subtopics = page.getByTestId('screenshot-subtopics');
  await expect.element(subtopics.getByRole('button', { name: /Speech & ASR/ })).toBeVisible();
  await expect.element(card('Chatbot')).toBeVisible();
  await expect.element(card('Whisper')).toBeVisible();

  await subtopics.getByRole('button', { name: /Speech & ASR/ }).click();
  await settle();
  await expect.element(subtopics.getByRole('button', { name: /Speech & ASR/ })).toHaveAttribute('aria-pressed', 'true');

  expect(router.url.searchParams.get('topic')).toBe(asr.id);
  await expect.element(card('Whisper')).toBeVisible();
  await expect.element(card('Chatbot')).not.toBeInTheDocument();
  await expect.element(subtopics).toBeVisible();
});

test('creates a topic with an icon found by search', async ({ api, router, render, settle }) => {
  setup(api, [factory.screenshot()]);
  api.on({ createScreenshotTopic: ({ body }) => ({ status: 201, json: factory.screenshotTopic(body) }) });
  await router.goto(Route.screenshots());
  await render(Page, load);

  await page.getByRole('button', { name: 'new_screenshot_topic' }).click();
  await page.getByRole('textbox', { name: 'name' }).fill('Renovation');
  const picker = page.getByTestId('topic-icon-picker');

  const food = picker.getByRole('button', { name: 'icon_category_food' });
  await food.click();
  await expect.element(food).toHaveAttribute('aria-pressed', 'true');
  await expect
    .element(picker.getByRole('button', { name: 'suggested_icons' }))
    .toHaveAttribute('aria-pressed', 'false');
  await expect.element(picker.getByRole('button', { name: 'Red Apple' })).toBeVisible();

  const search = picker.getByRole('searchbox');
  await search.fill('zzzz');
  await expect.element(picker.getByText('icons_no_match')).toBeVisible();

  await search.fill('house');
  await picker.getByRole('button', { name: 'House', exact: true }).click();
  await page.getByRole('button', { name: 'create', exact: true }).click();
  await settle();

  expect(api.createScreenshotTopic).toHaveBeenCalledWith({ body: { name: 'Renovation', icon: '🏠' } });
});

test('shows inbox zero when everything has been sorted', async ({ api, router, render }) => {
  setup(api, [factory.screenshot({ state: ScreenshotState.Later })]);
  await router.goto(Route.screenshots());

  await render(Page, load);

  await expect.element(page.getByText('screenshots_inbox_zero')).toBeVisible();
  await expect.element(page.getByRole('button', { name: 'screenshots_review_study_later' })).toBeVisible();
});

test('explains when screenshot analysis is disabled', async ({ router, render }) => {
  await router.goto(Route.screenshots());

  await render(Page, load);

  await expect.element(page.getByText('screenshot_analysis_disabled', { exact: true })).toBeVisible();
  await expect.element(page.getByRole('searchbox')).not.toBeInTheDocument();
});

test('shows a retry instead of inbox zero when screenshots fail to load', async ({ api, router, render }) => {
  const screenshot = factory.screenshot({ title: 'Useful CLI flags' });
  setup(api, [screenshot]);
  api.on({ searchScreenshots: () => ({ status: 500, json: { message: 'Failed', statusCode: 500 } }) });
  await router.goto(Route.screenshots());
  await render(Page, load);

  await expect.element(page.getByText('screenshots_load_failed')).toBeVisible();
  await expect.element(page.getByText('screenshots_inbox_zero')).not.toBeInTheDocument();

  setup(api, [screenshot]);
  await page.getByRole('button', { name: 'retry' }).click();
  await expect.element(card('Useful CLI flags')).toBeVisible();
});

test('says that nothing matches when a topic filter is empty', async ({ api, router, render }) => {
  setup(api, [factory.screenshot({ title: 'Useful CLI flags' })]);
  await router.goto(Route.screenshots({ topic: recipes.id }));
  await render(Page, load);

  await expect.element(page.getByText('screenshots_no_matches')).toBeVisible();
  await expect.element(page.getByText('screenshots_inbox_zero')).not.toBeInTheDocument();
});
