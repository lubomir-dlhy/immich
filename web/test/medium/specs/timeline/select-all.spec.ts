import { Route } from '#lib/route.ts';
import { factory } from '#test/common/factories.ts';
import { expect, test } from '#test/medium/fixtures.ts';

const MONTHS = ['2024-06', '2023-06', '2022-06', '2021-06', '2020-06', '2019-06'];

test.describe('select all', () => {
  // the page is shared by every test of the worker
  test.afterEach(({ page }, { project }) => page.setViewportSize(project.use.viewport!));

  test('stays incomplete when a month fails and sends every asset after a retry', async ({
    page,
    data,
    api,
    logger,
    app,
  }) => {
    const assets = MONTHS.flatMap((month) =>
      ['20', '10'].map((day) => factory.asset({ fileCreatedAt: `${month}-${day}T12:00:00.000Z` })),
    );
    data.addAssets(assets);
    let isBroken = true;
    api.on({
      getTimeBucket: ({ params }) =>
        isBroken && params.timeBucket.startsWith('2019-06')
          ? { status: 500, json: { message: 'Server error', statusCode: 500 } }
          : { json: data.timeBucket(params.timeBucket, params) },
    });
    await page.setViewportSize({ width: 1280, height: 300 });
    await page.goto(Route.photos());
    await app.timeline.select(assets[0]);

    await app.timeline.selectionBar.selectAllButton.click();
    await expect(app.toast(/Server error/)).toBeVisible();
    await expect(app.timeline.selectionBar.selectAllButton).toBeVisible();
    expect(logger.error).toHaveBeenCalledWith(/500/);
    expect(logger.error).toHaveBeenCalledWith(/handleError/);

    isBroken = false;
    await app.timeline.selectionBar.selectAllButton.click();
    await expect(app.timeline.selectionBar.selectAllButton).toHaveCount(0);
    await app.timeline.selectionBar.trash();

    expect(api.deleteAssets).toHaveBeenCalledWith({ body: { ids: assets.map(({ id }) => id), force: false } });
  });
});
