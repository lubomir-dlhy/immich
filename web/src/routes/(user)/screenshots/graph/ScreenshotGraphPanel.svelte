<script lang="ts">
  import ScreenshotCard from '#lib/components/screenshots/ScreenshotCard.svelte';
  import ScreenshotImage from '#lib/components/screenshots/ScreenshotImage.svelte';
  import { getScreenshotLabel, type ClusterGraphNode, type TopicGraphNode } from '#lib/utils/screenshot-graph.ts';
  import { sortTopicsAsTree } from '#lib/utils/screenshot-utils.ts';
  import type { ScreenshotResponseDto } from '@immich/sdk';
  import { Button, ContextMenuButton, IconButton, type ActionItem } from '@immich/ui';
  import { mdiArrowLeft, mdiChevronLeft, mdiChevronRight } from '@mdi/js';
  import { t } from 'svelte-i18n';

  type Props = {
    topics: TopicGraphNode[];
    clusters: ClusterGraphNode[];
    topic?: TopicGraphNode | ClusterGraphNode;
    screenshot?: ScreenshotResponseDto;
    screenshots: ScreenshotResponseDto[];
    topicMenu: ActionItem[];
    searchText: string;
    onPeek: (id?: string) => void;
    onSelect: (id?: string) => void;
    onStep: (offset: number) => void;
    onOpen: (assetId: string) => void;
  };

  const {
    topics,
    clusters,
    topic,
    screenshot,
    screenshots,
    searchText,
    topicMenu,
    onPeek,
    onSelect,
    onStep,
    onOpen,
  }: Props = $props();

  const query = $derived(searchText.trim().toLocaleLowerCase());
  const pageSize = 60;
  let visibleCount = $derived.by(() => {
    void [topic?.id, query];
    return pageSize;
  });

  const position = $derived(screenshot ? screenshots.findIndex(({ assetId }) => assetId === screenshot.assetId) : -1);
  const shortcuts = $derived([
    { keys: ['F'], label: $t('search') },
    { keys: ['←', '→'], label: $t('screenshot_graph_browse') },
    { keys: ['Esc'], label: $t('back') },
  ]);
  const matchCount = $derived($t('screenshot_graph_match_count', { values: { count: screenshots.length } }));
  const listedTopics = $derived.by(() => {
    if (topic) {
      return [...topics, ...clusters].filter(({ parentId }) => parentId === topic.id);
    }
    return query ? topics.filter(({ name }) => name.toLocaleLowerCase().includes(query)) : sortTopicsAsTree(topics);
  });

  const getPeekHandlers = (id: string) => ({
    onpointerenter: () => onPeek(id),
    onpointerleave: () => onPeek(),
    onfocus: () => onPeek(id),
    onblur: () => onPeek(),
  });
</script>

{#snippet topicButton(item: TopicGraphNode | ClusterGraphNode)}
  <button
    type="button"
    class={[
      'flex w-full items-center gap-2.5 rounded-lg py-1.5 pe-2 text-start text-sm transition-colors outline-none hover:bg-light-100 focus-visible:ring-2 focus-visible:ring-primary',
      item.parentId && !topic && !query ? 'ps-8' : 'ps-2',
    ]}
    onclick={() => onSelect(item.id)}
    {...getPeekHandlers(item.id)}
  >
    <span aria-hidden="true">{item.icon}</span>
    <span class="min-w-0 grow truncate text-dark">{item.name}</span>
    <span class="text-xs text-light-600 tabular-nums">{item.count}</span>
  </button>
{/snippet}

<div class="flex flex-col gap-4 p-3">
  {#if screenshot}
    <div class="flex items-center gap-1">
      <Button
        size="small"
        variant="ghost"
        color="secondary"
        leadingIcon={mdiArrowLeft}
        onclick={() => onSelect(topic?.id)}
      >
        <span class="max-w-32 truncate">{topic?.name ?? (query ? matchCount : $t('all_topics'))}</span>
      </Button>
      <span class="grow"></span>
      {#if position !== -1}
        <span class="text-xs whitespace-nowrap text-light-600 tabular-nums">
          {$t('screenshot_graph_position', { values: { index: position + 1, total: screenshots.length } })}
        </span>
      {/if}
      <IconButton
        icon={mdiChevronLeft}
        size="small"
        shape="round"
        variant="ghost"
        color="secondary"
        aria-label={$t('previous')}
        disabled={screenshots.length < 2}
        onclick={() => onStep(-1)}
      />
      <IconButton
        icon={mdiChevronRight}
        size="small"
        shape="round"
        variant="ghost"
        color="secondary"
        aria-label={$t('next')}
        disabled={screenshots.length < 2}
        onclick={() => onStep(1)}
      />
    </div>
    {#key screenshot.assetId}
      <ScreenshotCard {screenshot} {onOpen} onTopicSelect={onSelect} />
    {/key}
  {:else}
    {#if topic}
      <div class="flex items-center gap-2">
        <IconButton
          icon={mdiArrowLeft}
          size="small"
          shape="round"
          variant="ghost"
          color="secondary"
          aria-label={$t('back')}
          onclick={() => onSelect(topic.parentId ?? undefined)}
        />
        <span class="text-2xl" aria-hidden="true">{topic.icon}</span>
        <div class="min-w-0 grow">
          <h2 class="truncate font-medium text-dark">{topic.name}</h2>
          <p class="text-xs text-light-600">{$t('items_count', { values: { count: topic.count } })}</p>
        </div>
        {#if topicMenu.length > 0}
          <ContextMenuButton
            items={topicMenu}
            size="small"
            aria-label={$t('screenshot_topic_options', { values: { name: topic.name } })}
          />
        {/if}
      </div>
    {:else if query}
      <h2 class="font-medium text-dark" role="status">
        {matchCount}
      </h2>
    {:else}
      <div class="flex flex-col gap-2 rounded-xl bg-light-100 p-3 text-sm text-light-700">
        <p>{$t('screenshot_graph_hint')}</p>
        <p class="hidden flex-wrap items-center gap-x-3 gap-y-1 text-xs lg:flex">
          {#each shortcuts as { keys, label } (label)}
            <span class="flex items-center gap-1">
              {#each keys as key (key)}
                <kbd class="min-w-5 rounded-sm border border-light-300 bg-light px-1 text-center font-sans">{key}</kbd>
              {/each}
              {label}
            </span>
          {/each}
        </p>
      </div>
    {/if}

    {#if listedTopics.length > 0}
      <ul aria-label={$t('screenshot_topics')}>
        {#each listedTopics as item (item.id)}
          <li>{@render topicButton(item)}</li>
        {/each}
      </ul>
    {/if}

    {#if (topic || query) && screenshots.length > 0}
      <ul class="grid grid-cols-3 gap-2" aria-label={$t('screenshots')}>
        {#each screenshots.slice(0, visibleCount) as item (item.assetId)}
          {const label = $derived(getScreenshotLabel(item))}
          <li>
            <button
              type="button"
              class="block w-full overflow-hidden rounded-lg ring-primary transition-shadow outline-none hover:ring-2 focus-visible:ring-2"
              aria-label={label}
              title={label}
              onclick={() => onSelect(item.assetId)}
              {...getPeekHandlers(item.assetId)}
            >
              <ScreenshotImage assetId={item.assetId} thumbhash={item.asset.thumbhash} class="aspect-3/4 w-full" />
            </button>
          </li>
        {/each}
      </ul>
      {#if screenshots.length > visibleCount}
        <Button size="small" variant="outline" shape="round" onclick={() => (visibleCount += pageSize)}>
          {$t('load_more')}
        </Button>
      {/if}
    {/if}
  {/if}
</div>
