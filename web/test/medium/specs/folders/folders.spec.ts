import { Route } from '#lib/route.ts';
import { factory } from '#test/common/factories.ts';
import { expect, test } from '#test/medium/fixtures.ts';

const numberedAssets = (count: number) =>
  Array.from({ length: count }, (_, i) => {
    const originalFileName = `${String(i).padStart(4, '0')}.jpg`;
    return factory.asset({ originalPath: `/library/trip/${originalFileName}`, originalFileName });
  });

test.describe('folders', () => {
  test('trashing the only asset in a folder closes the viewer on the folder', async ({ page, data, api, app }) => {
    const asset = factory.asset({ originalPath: '/library/trip/beach.jpg', originalFileName: 'beach.jpg' });
    data.addAssets(asset);
    const folderUrl = Route.folders({ path: '/library/trip' });
    await page.goto(folderUrl);
    await app.timeline.thumbnail(asset).click();
    await app.viewer.waitForAsset(asset);

    await app.viewer.deleteButton.click();

    await expect(page).toHaveURL(folderUrl);
    await expect(app.viewer.root).toHaveCount(0);
    expect(api.deleteAssets).toHaveBeenCalledWith({ body: { ids: [asset.id], force: false } });
  });

  test('trashing an asset from the viewer removes it from the folder', async ({ page, data, api, app }) => {
    const asset = factory.asset({ originalPath: '/library/trip/a.jpg', originalFileName: 'a.jpg' });
    const next = factory.asset({ originalPath: '/library/trip/b.jpg', originalFileName: 'b.jpg' });
    data.addAssets([asset, next]);
    await page.goto(Route.folders({ path: '/library/trip' }));
    await app.timeline.thumbnail(asset).click();
    await app.viewer.waitForAsset(asset);

    await app.viewer.deleteButton.click();
    await app.viewer.waitForAsset(next);
    await app.viewer.backButton.click();

    await expect(app.timeline.thumbnail(next)).toBeVisible();
    await expect(app.timeline.thumbnail(asset)).toHaveCount(0);
    expect(api.deleteAssets).toHaveBeenCalledWith({ body: { ids: [asset.id], force: false } });
  });

  test('back from the viewer restores the folder scroll position', async ({ page, data, app }) => {
    const assets = data.addTimeline({ years: 1 });
    const asset = assets[200];
    await page.goto(Route.folders({ path: '/photos' }));
    await app.folders.scrollToAsset(asset);
    const scrollTopBefore = await app.folders.scrollTop();
    await app.timeline.thumbnail(asset).click();
    await app.viewer.waitForAsset(asset);

    await app.viewer.backButton.click();

    await expect(app.viewer.root).toBeHidden();
    await expect.poll(app.folders.currentScrollTop).toBe(scrollTopBefore);
  });

  test('only photos near the visible area are rendered', async ({ page, data, app }) => {
    const assets = numberedAssets(300);
    data.addAssets(assets);
    await page.goto(Route.folders({ path: '/library/trip' }));
    await expect(app.timeline.thumbnail(assets[0])).toBeVisible();
    await expect(app.timeline.thumbnail(assets[299])).toHaveCount(0);

    await app.folders.scrollToAsset(assets[299]);

    await expect(app.timeline.thumbnail(assets[299])).toBeInViewport();
    await expect(app.timeline.thumbnail(assets[0])).toHaveCount(0);
  });

  test('photos below a long list of subfolders are rendered when scrolled to', async ({ page, data, app }) => {
    const assets = numberedAssets(60);
    const subfolders = Array.from({ length: 120 }, (_, i) =>
      factory.asset({ originalPath: `/library/trip/day-${i}/a.jpg`, originalFileName: 'a.jpg' }),
    );
    data.addAssets([...assets, ...subfolders]);
    await page.goto(Route.folders({ path: '/library/trip' }));
    await expect(page.getByTitle('day-0', { exact: true }).last()).toBeVisible();

    await page.getByTitle('day-99', { exact: true }).last().scrollIntoViewIfNeeded();
    await expect(app.timeline.thumbnail(assets[0])).toBeAttached();
    await app.folders.scrollToAsset(assets[59]);

    await expect(app.timeline.thumbnail(assets[59])).toBeInViewport();
  });

  test('closing a photo opened from a link shows the folder', async ({ page, data, app }) => {
    const assets = numberedAssets(300);
    data.addAssets(assets);
    await page.goto(`/folders/photos/${assets[150].id}?path=${encodeURIComponent('/library/trip')}`);
    await app.viewer.waitForAsset(assets[150]);

    await app.viewer.backButton.click();

    await expect(app.viewer.root).toHaveCount(0);
    await expect(app.timeline.thumbnail(assets[0])).toBeVisible();
  });
});
