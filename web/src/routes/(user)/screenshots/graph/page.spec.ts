import { Route } from '#lib/route.ts';
import { factory } from '#test/unit/factories.ts';
import { test } from '#test/unit/fixtures.ts';
import type { Mock } from '#test/unit/mocks/mock.ts';
import { ScreenshotState, type ScreenshotTopicResponseDto } from '@immich/sdk';
import { expect } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import Page from './+page.svelte';
import { load } from './+page.ts';

const recipes = factory.screenshotTopic({ name: 'Recipes', count: 3 });
const tools = factory.screenshotTopic({ name: 'Dev Tools', count: 1 });
const summary = ({ id, name, icon, parentId }: ScreenshotTopicResponseDto) => ({ id, name, icon, parentId });

const setup = (api: Mock['api']) => {
  const screenshots = [
    factory.screenshot({ title: 'Tomato pasta', topics: [summary(recipes)] }),
    factory.screenshot({ title: 'Lentil soup', topics: [summary(recipes)], state: ScreenshotState.Later }),
    factory.screenshot({ title: 'Old cake', topics: [summary(recipes)], state: ScreenshotState.Archived }),
    factory.screenshot({ title: 'Terminal tips', topics: [summary(tools)] }),
  ];
  api.on({
    getScreenshotOverview: () => ({
      json: factory.screenshotOverview({
        counts: { inbox: 2, later: 1, done: 0, archived: 1, total: 4 },
        topics: [recipes, tools],
      }),
    }),
    searchScreenshots: ({ params }) => {
      const items = screenshots.filter(({ state }) => state === params?.state);
      const index = (params?.page ?? 1) - 1;
      return { json: { items: items.slice(index, index + 1), hasNextPage: index + 1 < items.length } };
    },
  });
};

const recipesButton = page.getByRole('list', { name: 'screenshot_topics' }).getByText('Recipes');
const thumbnail = (name: string) => page.getByRole('list', { name: 'screenshots' }).getByRole('button', { name });
const card = (name: string) => page.getByRole('article', { name });

test('walks from a topic through its screenshots', async ({ api, router, render }) => {
  setup(api);
  await router.goto(Route.screenshotGraph());
  await render(Page, load);

  await recipesButton.click();
  await expect.element(thumbnail('Lentil soup')).toBeVisible();
  await expect.element(thumbnail('Terminal tips')).not.toBeInTheDocument();
  await expect.element(thumbnail('Old cake')).not.toBeInTheDocument();

  await thumbnail('Tomato pasta').click();
  await expect.element(card('Tomato pasta')).toBeVisible();

  await userEvent.keyboard('{ArrowRight}');
  await expect.element(card('Lentil soup')).toBeVisible();

  await userEvent.keyboard('{Escape}');
  await expect.element(thumbnail('Tomato pasta')).toBeVisible();
});

test('opens on the topic from the url and adds a state on demand', async ({ api, router, render }) => {
  setup(api);
  await router.goto(Route.screenshotGraph({ topic: recipes.id }));
  await render(Page, load);

  await expect.element(page.getByRole('heading', { name: 'Recipes' })).toBeVisible();
  await page.getByRole('button', { name: 'archived 1' }).click();
  await expect.element(thumbnail('Old cake')).toBeVisible();
});

test('loads every page and searches across topics', async ({ api, router, render }) => {
  setup(api);
  await router.goto(Route.screenshotGraph());
  await render(Page, load);

  await page.getByRole('searchbox', { name: 'search_screenshots' }).fill('terminal');
  await expect.element(thumbnail('Terminal tips')).toBeVisible();
  await expect.element(thumbnail('Tomato pasta')).not.toBeInTheDocument();

  await userEvent.keyboard('{Enter}');
  await expect.element(card('Terminal tips')).toBeVisible();

  await userEvent.keyboard('f{Escape}');
  await expect.element(recipesButton).toBeVisible();
});
