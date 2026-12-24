<script lang="ts">
  import ScreenshotImage from '#lib/components/screenshots/ScreenshotImage.svelte';
  import type { ScreenshotGraphNode } from '#lib/utils/screenshot-graph.ts';
  import type { ScreenshotResponseDto } from '@immich/sdk';
  import { t } from 'svelte-i18n';

  type Props = {
    node: ScreenshotGraphNode;
    screenshot?: ScreenshotResponseDto;
  };

  const { node, screenshot }: Props = $props();
</script>

{#if node.type !== 'screenshot'}
  <div class="flex items-center gap-2.5 p-3">
    <span class="text-xl" aria-hidden="true">{node.icon}</span>
    <div class="min-w-0">
      <p class="truncate text-sm font-medium text-dark">{node.name}</p>
      <p class="text-xs text-light-600">{$t('items_count', { values: { count: node.count } })}</p>
    </div>
  </div>
{:else}
  {#key node.id}
    <ScreenshotImage assetId={node.id} thumbhash={node.thumbhash} class="h-40 w-full" />
  {/key}
  <div class="flex flex-col gap-1 p-3">
    <p class="line-clamp-2 text-sm/snug font-medium text-dark">{node.label}</p>
    {#if screenshot && screenshot.topics.length > 0}
      <p class="truncate text-xs text-light-600">
        {screenshot.topics.map(({ icon, name }) => `${icon ?? ''} ${name}`.trim()).join(' · ')}
      </p>
    {/if}
  </div>
{/if}
