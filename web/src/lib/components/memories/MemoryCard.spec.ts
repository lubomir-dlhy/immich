import MemoryCard from '#lib/components/memories/MemoryCard.svelte';
import { expect } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { page } from 'vitest/browser';

describe('MemoryCard component', () => {
  const item = { id: 'memory-1', title: '1 year ago', href: '/memories/memory-1', src: '/1.jpg' };

  it('loads its picture only when it comes near the screen', async () => {
    await render(MemoryCard, { item });

    await expect.element(page.getByRole('img', { name: item.title })).toHaveAttribute('loading', 'lazy');
  });

  it('loads its picture right away when preloaded', async () => {
    await render(MemoryCard, { item: { ...item, preload: true } });

    await expect.element(page.getByRole('img', { name: item.title })).toHaveAttribute('loading', 'eager');
  });
});
