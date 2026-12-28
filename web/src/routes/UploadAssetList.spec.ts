import { uploadAssetsStore } from '#lib/stores/upload.ts';
import { UploadState } from '#lib/types.ts';
import { test } from '#test/unit/fixtures.ts';
import { beforeEach, describe, expect } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { page } from 'vitest/browser';
import UploadAssetList from './UploadAssetList.svelte';

const addDuplicates = (count: number) => {
  for (let i = 0; i < count; i++) {
    uploadAssetsStore.addItem({ id: `id-${i}`, file: new File([''], `file-${i}.jpg`) });
    uploadAssetsStore.updateItem(`id-${i}`, { state: UploadState.DUPLICATED });
  }
};

const rowNames = () =>
  page
    .getByText(/^file-\d+\.jpg$/)
    .elements()
    .map((element) => element.textContent);

describe('UploadAssetList', () => {
  beforeEach(() => uploadAssetsStore.reset());

  test('renders every row of a small upload', async () => {
    addDuplicates(20);
    await render(UploadAssetList);

    await expect.poll(rowNames).toEqual(Array.from({ length: 20 }, (_, i) => `file-${i}.jpg`));
  });

  test('renders only the rows near the scroll position of a large upload', async () => {
    addDuplicates(300);
    await render(UploadAssetList);
    await expect.element(page.getByText('file-0.jpg', { exact: true })).toBeVisible();
    expect(rowNames().length).toBeLessThan(100);

    const list = page.getByText('file-0.jpg', { exact: true }).element().closest<HTMLElement>('.overflow-y-auto')!;
    Object.assign(list.style, { height: '400px', overflowY: 'auto' });
    await expect
      .poll(() => {
        list.scrollTop = list.scrollHeight;
        return rowNames().at(-1);
      })
      .toBe('file-299.jpg');
    await expect.element(page.getByText('file-299.jpg', { exact: true })).toBeInViewport();

    list.scrollTop = 0;
    await expect.poll(() => rowNames().length).toBeLessThan(100);
  });

  test('shows a failed upload from the end of the list first', async () => {
    addDuplicates(300);
    await render(UploadAssetList);
    await expect.element(page.getByText('file-0.jpg', { exact: true })).toBeVisible();

    uploadAssetsStore.updateItem('id-250', { state: UploadState.ERROR, error: 'Disk is full' });

    await expect.poll(() => rowNames().slice(0, 2)).toEqual(['file-250.jpg', 'file-0.jpg']);
    await expect.element(page.getByText('Disk is full')).toBeInViewport();
  });
});
