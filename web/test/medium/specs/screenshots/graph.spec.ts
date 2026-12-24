import { Route } from '#lib/route.ts';
import { factory } from '#test/common/factories.ts';
import { expect, test } from '#test/medium/fixtures.ts';

test('selects a topic on the canvas and clears it from the background', async ({ page, api }) => {
  const topic = factory.screenshotTopic({ name: 'Recipes' });
  api.on({
    getScreenshotOverview: () => ({
      json: factory.screenshotOverview({
        counts: { inbox: 0, later: 0, done: 0, archived: 0, total: 1 },
        topics: [topic],
      }),
    }),
  });
  await page.goto(Route.screenshotGraph());
  const canvas = page.locator('canvas');
  const heading = page.getByRole('heading', { name: 'Recipes' });

  const toolbarHeight = 72;
  const box = (await canvas.boundingBox())!;
  await canvas.click({ position: { x: box.width / 2, y: (box.height + toolbarHeight) / 2 } });
  await expect(heading).toBeVisible();

  await canvas.click({ position: { x: 20, y: box.height - 20 } });
  await expect(heading).toBeHidden();
});

test('moves a screenshot by dragging it onto a topic and undoes it', async ({ page, api }) => {
  const [recipes, tools] = ['Recipes', 'Tools'].map((name) => factory.screenshotTopic({ name }));
  const toSummary = ({ id, name, icon, parentId }: typeof recipes) => ({ id, name, icon, parentId });
  const screenshot = factory.screenshot({ title: 'Terminal tips', topics: [toSummary(recipes)] });
  api.on({
    getScreenshotOverview: () => ({
      json: factory.screenshotOverview({
        counts: { inbox: 1, later: 0, done: 0, archived: 0, total: 1 },
        topics: [recipes, tools],
      }),
    }),
    searchScreenshots: ({ params }) => ({
      json: { items: params?.state === screenshot.state ? [screenshot] : [], hasNextPage: false },
    }),
    updateScreenshot: ({ body }) => ({
      json: {
        ...screenshot,
        topics: [recipes, tools].filter(({ id }) => body.topicIds?.includes(id)).map((topic) => toSummary(topic)),
      },
    }),
  });
  await page.goto(Route.screenshotGraph());

  const find = (name: string) =>
    page.locator('canvas').evaluate(async (canvas, name) => {
      const { left, top, right, bottom } = canvas.getBoundingClientRect();
      for (let y = top; y < bottom; y += 6) {
        for (let x = left; x < right; x += 6) {
          canvas.dispatchEvent(new PointerEvent('pointermove', { clientX: x, clientY: y, bubbles: true }));
          await Promise.resolve();
          const preview = document.querySelector('[data-testid="screenshot-graph-preview"]');
          if (preview?.textContent.includes(name)) {
            return { x, y };
          }
        }
      }
      throw new Error(`${name} is not on the canvas`);
    }, name);

  await expect(page.locator('canvas')).toBeVisible();
  const target = await find('Tools');
  const start = await find('Terminal tips');
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(target.x, target.y, { steps: 4 });
  await expect(page.getByText('screenshot_graph_move_to')).toBeVisible();
  await page.mouse.up();

  await expect(page.getByText('screenshot_moved_to_topic')).toBeVisible();
  expect(api.updateScreenshot).toHaveBeenCalledWith({
    params: { assetId: screenshot.assetId },
    body: { topicIds: [tools.id] },
  });

  await page.getByRole('button', { name: 'undo' }).click();
  await expect.poll(() => api.updateScreenshot.calls.length).toBe(2);
  expect(api.updateScreenshot).toHaveBeenCalledWith({
    params: { assetId: screenshot.assetId },
    body: { topicIds: [recipes.id] },
  });
});
