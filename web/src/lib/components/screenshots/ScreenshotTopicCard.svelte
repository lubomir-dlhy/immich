<script lang="ts">
  import ScreenshotImage from '#lib/components/screenshots/ScreenshotImage.svelte';
  import { revealInStrip } from '#lib/utils/screenshot-utils.ts';
  import { ContextMenuButton, type ActionItem } from '@immich/ui';
  import { t } from 'svelte-i18n';

  type Props = {
    name: string;
    icon?: string | null;
    count: number;
    inboxCount?: number;
    coverAssetIds?: string[];
    subtopicCount?: number;
    selected: boolean;
    menuItems?: ActionItem[];
    onSelect: () => void;
  };

  const {
    name,
    icon,
    count,
    inboxCount = 0,
    coverAssetIds = [],
    subtopicCount = 0,
    selected,
    menuItems = [],
    onSelect,
  }: Props = $props();

  const covers = $derived(coverAssetIds.slice(0, 3));
  const coverPlacement = [
    'z-30',
    'z-20 rotate-6 translate-x-3 -translate-y-0.5',
    'z-10 rotate-12 translate-x-6 -translate-y-1',
  ];
</script>

<div
  {@attach selected && revealInStrip}
  class={[
    'group/topic relative flex h-28 w-44 shrink-0 snap-start flex-col justify-between overflow-hidden rounded-2xl border p-3 transition-colors duration-200',
    selected
      ? 'border-primary bg-primary/10 ring-1 ring-primary'
      : 'border-light-200 bg-light hover:border-light-300 hover:bg-light-50',
  ]}
  data-testid="screenshot-topic"
>
  <button
    type="button"
    class="absolute inset-0 z-0 rounded-2xl outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-inset"
    aria-pressed={selected}
    aria-label={$t('screenshot_topic_filter', { values: { name, count } })}
    onclick={onSelect}
  ></button>

  <div class="pointer-events-none relative flex items-start justify-between gap-2">
    <span class="text-2xl leading-none" aria-hidden="true">{icon || '🗂️'}</span>
    {#if covers.length > 0}
      <div class="relative me-6 h-12 w-9" aria-hidden="true">
        {#each [...covers].reverse() as assetId, index (assetId)}
          <div class={['absolute inset-0', coverPlacement[covers.length - 1 - index]]}>
            <ScreenshotImage {assetId} class="size-full rounded-md shadow-sm ring-2 ring-light" />
          </div>
        {/each}
      </div>
    {/if}
  </div>

  <div class="pointer-events-none relative min-w-0">
    <p class={['truncate text-sm font-medium', selected ? 'text-primary' : 'text-dark']}>{name}</p>
    {#if subtopicCount > 0}
      <p class="truncate text-xs text-light-600">
        {$t('subtopics_count', { values: { count: subtopicCount } })}
      </p>
    {/if}
    <p class="flex items-center gap-1.5 text-xs text-light-600">
      <span class="tabular-nums">{$t('items_count', { values: { count } })}</span>
      {#if inboxCount > 0}
        <span class="rounded-full bg-primary px-1.5 text-[0.65rem]/4 font-semibold text-light tabular-nums">
          {$t('screenshot_topic_new_count', { values: { count: inboxCount } })}
        </span>
      {/if}
    </p>
  </div>

  {#if menuItems.length > 0}
    <div class="absolute inset-e-1 top-1 z-10">
      <ContextMenuButton
        items={menuItems}
        size="small"
        aria-label={$t('screenshot_topic_options', { values: { name } })}
      />
    </div>
  {/if}
</div>
