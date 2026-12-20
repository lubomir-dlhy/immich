import { Route } from '#lib/route.ts';
import { factory } from '#test/unit/factories.ts';
import { test } from '#test/unit/fixtures.ts';
import type { Mock } from '#test/unit/mocks/mock.ts';
import { ScreenshotState, type ScreenshotResponseDto } from '@immich/sdk';
import { expect } from 'vitest';
import { page } from 'vitest/browser';
import Page from './+page.svelte';
import { load } from './+page.ts';

const recipes = factory.screenshotTopic({ name: 'Recipes', icon: '🍳', count: 2, inboxCount: 1 });
const tools = factory.screenshotTopic({ name: 'Dev Tools', icon: '🛠️', count: 1, inboxCount: 1 });

const card = (title: string) => page.getByRole('article', { name: title });

const setup = (api: Mock['api'], screenshots: ScreenshotResponseDto[]) => {
  const counts = { inbox: 0, later: 0, done: 0, archived: 0, total: screenshots.length };
  for (const { state } of screenshots) {
    counts[state]++;
  }
  api.on({
    getScreenshotOverview: () => ({ json: factory.screenshotOverview({ counts, topics: [recipes, tools] }) }),
    searchScreenshots: ({ params }) => ({
      json: {
        items: screenshots.filter(
          (screenshot) =>
            screenshot.state === (params?.state ?? ScreenshotState.Inbox) &&
            (!params?.topicId || screenshot.topics.some(({ id }) => id === params.topicId)),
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
      topics: [{ id: recipes.id, name: recipes.name, icon: recipes.icon }],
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
    factory.screenshot({ title: 'Pasta', topics: [{ id: recipes.id, name: recipes.name, icon: recipes.icon }] }),
    factory.screenshot({ title: 'Ripgrep', topics: [{ id: tools.id, name: tools.name, icon: tools.icon }] }),
  ]);
  await router.goto(Route.screenshots());
  await render(Page, load);

  await page.getByRole('button', { name: 'screenshot_topic_filter' }).nth(1).click();
  await settle();

  expect(router.url.searchParams.get('topic')).toBe(recipes.id);
  await expect.element(card('Pasta')).toBeVisible();
  await expect.element(card('Ripgrep')).not.toBeInTheDocument();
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
