<script lang="ts">
  import UserPageLayout from '#lib/components/layouts/UserPageLayout.svelte';
  import Portal from '#lib/elements/Portal.svelte';
  import { assetViewerManager } from '#lib/managers/asset-viewer-manager.svelte.ts';
  import { createPreloadedQuery } from '#lib/queries/client.ts';
  import { getScreenshotCollectionQuery, getScreenshotOverviewQuery } from '#lib/queries/screenshot.query.ts';
  import { Route } from '#lib/route.ts';
  import { dropScreenshotOnTopic, getScreenshotTopicActions } from '#lib/services/screenshot.service.ts';
  import {
    buildScreenshotGraph,
    getDropResult,
    getRelatedNodeIds,
    matchesScreenshotQuery,
    noTopicId,
  } from '#lib/utils/screenshot-graph.ts';
  import { formatScreenshotStates, parseScreenshotStates } from '#lib/utils/screenshot-utils.ts';
  import { ScreenshotState } from '@immich/sdk';
  import { Button, IconButton, Input } from '@immich/ui';
  import { mdiFitToScreenOutline, mdiFormatListBulleted, mdiMagnify, mdiMinus, mdiPlus } from '@mdi/js';
  import { debounce, uniqBy } from 'lodash-es';
  import { onDestroy, onMount } from 'svelte';
  import { t } from 'svelte-i18n';
  import { goto, replaceState } from '$app/navigation';
  import { page } from '$app/state';
  import type { PageData } from './$types';
  import ScreenshotGraphCanvas from './ScreenshotGraphCanvas.svelte';
  import ScreenshotGraphPanel from './ScreenshotGraphPanel.svelte';
  import ScreenshotGraphPreview from './ScreenshotGraphPreview.svelte';
  import ScreenshotGraphStates from './ScreenshotGraphStates.svelte';

  type Props = {
    data: PageData;
  };

  const { data }: Props = $props();

  const overviewQuery = createPreloadedQuery(getScreenshotOverviewQuery);
  const collectionQueries = Object.values(ScreenshotState).map((state) =>
    createPreloadedQuery(() => getScreenshotCollectionQuery(state)),
  );

  let states = $state.raw<ReadonlySet<ScreenshotState>>(parseScreenshotStates(page.url.searchParams.get('states')));
  let searchText = $state(page.url.searchParams.get('q') ?? '');
  let selectedId = $state(page.url.searchParams.get('topic') ?? undefined);
  let contextTopicId = $state<string>();
  let peekedId = $state<string>();
  let searchInput = $state<HTMLInputElement | null>(null);
  let panel = $state<HTMLElement>();
  let canvas = $state<ReturnType<typeof ScreenshotGraphCanvas>>();

  const overview = $derived(overviewQuery.data);
  const screenshots = $derived(
    uniqBy(
      collectionQueries.flatMap((query) => query.data),
      'assetId',
    ).filter(({ state }) => states.has(state)),
  );
  const graph = $derived(
    buildScreenshotGraph(overview.topics, screenshots, { states, noTopicLabel: $t('screenshot_no_topic') }),
  );
  const topicNodes = $derived(graph.nodes.filter((node) => node.type === 'topic'));
  const clusterNodes = $derived(graph.nodes.filter((node) => node.type === 'cluster'));
  const groupNodes = $derived([...topicNodes, ...clusterNodes]);
  const isSearching = $derived(searchText.trim() !== '');
  const matches = $derived(
    isSearching ? screenshots.filter((screenshot) => matchesScreenshotQuery(screenshot, searchText)) : screenshots,
  );

  const selectedScreenshot = $derived(screenshots.find(({ assetId }) => assetId === selectedId));
  const selectedTopic = $derived(
    groupNodes.find(({ id }) => id === selectedId) ?? groupNodes.find(({ id }) => id === contextTopicId),
  );
  const topicMemberIds = $derived(selectedTopic && getRelatedNodeIds(graph, selectedTopic.id));
  const listedScreenshots = $derived(
    topicMemberIds ? matches.filter(({ assetId }) => topicMemberIds.has(assetId)) : matches,
  );
  const activeId = $derived(selectedScreenshot?.assetId ?? selectedTopic?.id);
  const highlightedIds = $derived.by(() => {
    if (isSearching) {
      return new Set([
        ...listedScreenshots.map(({ assetId }) => assetId),
        ...(selectedScreenshot ? getRelatedNodeIds(graph, selectedScreenshot.assetId) : []),
        ...(selectedTopic ? [selectedTopic.id] : []),
      ]);
    }
    if (selectedScreenshot) {
      return new Set([...getRelatedNodeIds(graph, selectedScreenshot.assetId), ...(topicMemberIds ?? [])]);
    }
    return topicMemberIds;
  });

  const topicMenu = $derived.by(() => {
    const topic = overview.topics.find(({ id }) => id === selectedTopic?.id);
    if (!topic) {
      return [];
    }
    const { Edit, AddSubtopic, SortIntoSubtopics, Merge, Delete } = getScreenshotTopicActions(
      $t,
      topic,
      overview.topics,
    );
    return [Edit, AddSubtopic, SortIntoSubtopics, Merge, Delete].filter((action) => action.$if?.() ?? true);
  });

  const updateUrl = () =>
    void replaceState(
      Route.screenshotGraph({
        topic: selectedTopic?.id,
        q: searchText.trim() || undefined,
        states: formatScreenshotStates(states),
      }),
      page.state,
    );

  const select = (id?: string) => {
    const isTopic = groupNodes.some((topic) => topic.id === id);
    if (!id || isTopic) {
      contextTopicId = id;
    } else if (!topicMemberIds?.has(id)) {
      contextTopicId = isSearching ? undefined : graph.links.find(({ source }) => source === id)?.target;
    }
    selectedId = id;
    peekedId = undefined;
    updateUrl();
    if (panel) {
      panel.scrollTop = 0;
    }
    return isTopic;
  };

  const focusMatches = () => canvas?.focus(isSearching && matches.length > 0 ? highlightedIds : undefined);

  const selectAndFocus = (id?: string) => {
    const isTopic = select(id);
    if (!id) {
      focusMatches();
    } else if (isTopic) {
      canvas?.focusGroup(id);
    } else {
      canvas?.reveal(id);
    }
  };

  const onCanvasSelect = (id?: string) => (id ? selectAndFocus(id) : void select());

  const focusMatchesSoon = debounce(focusMatches, 250);

  const onSearchInput = () => {
    select();
    focusMatchesSoon();
  };

  const onSearchKeydown = (event: KeyboardEvent) => {
    if (event.key === 'Enter' && isSearching && matches.length > 0) {
      event.preventDefault();
      focusMatchesSoon.cancel();
      searchInput?.blur();
      selectAndFocus(matches[0].assetId);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      searchText = '';
      searchInput?.blur();
      onSearchInput();
    }
  };

  const findScreenshot = (id: string) => screenshots.find(({ assetId }) => assetId === id);

  const getDropLabel = (assetId: string, topicId: string) => {
    const screenshot = findScreenshot(assetId);
    const topic = topicNodes.find(({ id }) => id === topicId);
    const result = screenshot && getDropResult(screenshot, topicId);
    if (!result || !topic) {
      return;
    }
    return result.isMove
      ? $t('screenshot_graph_move_to', { values: { topic: topic.name } })
      : $t('screenshot_graph_add_to', { values: { topic: topic.name } });
  };

  const onDrop = (assetId: string, topicId: string) => {
    const screenshot = findScreenshot(assetId);
    const topic = topicNodes.find(({ id }) => id === topicId);
    if (screenshot && topic) {
      void dropScreenshotOnTopic($t, screenshot, topic);
    }
  };

  const step = (offset: number) => {
    const count = listedScreenshots.length;
    if (count === 0) {
      return;
    }
    const index = listedScreenshots.findIndex(({ assetId }) => assetId === selectedScreenshot?.assetId);
    const next = index === -1 ? 0 : (index + offset + count) % count;
    selectAndFocus(listedScreenshots[next].assetId);
  };

  const toggleState = (state: ScreenshotState) => {
    states = new Set(states.has(state) ? [...states].filter((value) => value !== state) : [...states, state]);
    updateUrl();
  };

  const onKeydown = (event: KeyboardEvent) => {
    const isBusy =
      assetViewerManager.isViewing ||
      event.defaultPrevented ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      (event.target instanceof Element && event.target.closest('input, textarea, [role="dialog"], [role="menu"]'));
    if (isBusy) {
      return;
    }

    if (event.key.toLowerCase() === 'f') {
      event.preventDefault();
      searchInput?.focus();
    } else if (event.key === 'ArrowLeft' && activeId) {
      event.preventDefault();
      step(-1);
    } else if (event.key === 'ArrowRight' && (activeId || isSearching)) {
      event.preventDefault();
      step(1);
    } else if (event.key === 'Escape' && activeId) {
      selectAndFocus(selectedScreenshot ? selectedTopic?.id : (selectedTopic?.parentId ?? undefined));
    }
  };

  const onOpen = (assetId: string) => assetViewerManager.setAssetId(assetId);
  const assetCursor = $derived({ current: assetViewerManager.asset! });
  const listTopicId = $derived(selectedTopic?.type === 'cluster' ? selectedTopic.parentId : selectedTopic?.id);
  const listUrl = $derived(Route.screenshots({ topic: listTopicId === noTopicId ? undefined : listTopicId }));

  onDestroy(() => focusMatchesSoon.cancel());

  onMount(() => {
    if (selectedId) {
      selectedId = topicNodes.some(({ id }) => id === selectedId) ? selectedId : undefined;
      contextTopicId = selectedId;
      if (selectedId) {
        canvas?.focusGroup(selectedId);
      }
    } else if (isSearching) {
      focusMatches();
    }
  });
</script>

<svelte:window onkeydown={onKeydown} />

<UserPageLayout
  title={data.meta.title}
  scrollbar={false}
  actions={[{ title: $t('list'), icon: mdiFormatListBulleted, onAction: () => goto(listUrl) }]}
>
  {#if !overview.enabled || overview.counts.total === 0}
    <div class="flex flex-col items-center px-6 py-16 text-center">
      <h2 class="text-xl font-medium text-dark">
        {overview.enabled ? $t('screenshots_empty') : $t('screenshot_analysis_disabled')}
      </h2>
    </div>
  {:else}
    <div class="flex h-full flex-col gap-2 lg:flex-row">
      <section class="relative min-h-0 grow overflow-hidden rounded-2xl border border-light-200 bg-light">
        <ScreenshotGraphCanvas
          bind:this={canvas}
          {graph}
          selectedId={activeId}
          {highlightedIds}
          {peekedId}
          {getDropLabel}
          {onDrop}
          label={$t('screenshot_graph_canvas_label', {
            values: { topics: topicNodes.length, screenshots: screenshots.length },
          })}
          onSelect={onCanvasSelect}
          {onOpen}
        >
          {#snippet preview(node)}
            <ScreenshotGraphPreview {node} screenshot={findScreenshot(node.id)} />
          {/snippet}
        </ScreenshotGraphCanvas>

        {#if screenshots.length === 0}
          <div class="pointer-events-none absolute inset-x-0 bottom-6 flex flex-col items-center gap-3">
            <p class="rounded-full bg-light px-4 py-2 font-medium text-dark">{$t('screenshots_no_results')}</p>
            <Button
              class="pointer-events-auto"
              size="small"
              shape="round"
              onclick={() => {
                states = new Set(Object.values(ScreenshotState));
                updateUrl();
              }}
            >
              {$t('screenshot_graph_show_all_states')}
            </Button>
          </div>
        {/if}

        <div class="pointer-events-none absolute inset-x-3 top-3 flex flex-col items-start gap-2 *:pointer-events-auto">
          <div class="w-full max-w-72">
            <Input
              bind:ref={searchInput}
              bind:value={searchText}
              oninput={onSearchInput}
              onkeydown={onSearchKeydown}
              type="search"
              shape="round"
              size="small"
              leadingIcon={mdiMagnify}
              placeholder={$t('search_screenshots')}
              aria-label={$t('search_screenshots')}
            />
          </div>
          <ScreenshotGraphStates value={states} counts={overview.counts} onToggle={toggleState} />
        </div>

        <div class="absolute inset-e-3 bottom-3 flex flex-col rounded-full border border-light-200 bg-light">
          <IconButton
            icon={mdiPlus}
            shape="round"
            variant="ghost"
            color="secondary"
            aria-label={$t('zoom_in')}
            onclick={() => canvas?.zoomBy(1.5)}
          />
          <IconButton
            icon={mdiMinus}
            shape="round"
            variant="ghost"
            color="secondary"
            aria-label={$t('zoom_out')}
            onclick={() => canvas?.zoomBy(1 / 1.5)}
          />
          <IconButton
            icon={mdiFitToScreenOutline}
            shape="round"
            variant="ghost"
            color="secondary"
            aria-label={$t('reset_view')}
            onclick={() => selectAndFocus()}
          />
        </div>
      </section>

      <aside
        bind:this={panel}
        class="h-2/5 shrink-0 immich-scrollbar overflow-y-auto lg:h-full lg:w-88"
        aria-label={$t('details')}
      >
        <ScreenshotGraphPanel
          topics={topicNodes}
          clusters={clusterNodes}
          topic={selectedTopic}
          screenshot={selectedScreenshot}
          screenshots={listedScreenshots}
          {searchText}
          onPeek={(id) => (peekedId = id)}
          {topicMenu}
          onSelect={selectAndFocus}
          onStep={step}
          {onOpen}
        />
      </aside>
    </div>
  {/if}
</UserPageLayout>

{#if assetViewerManager.isViewing}
  {#await import('#lib/components/asset-viewer/AssetViewer.svelte') then { default: AssetViewer }}
    <Portal target="body">
      <AssetViewer
        cursor={assetCursor}
        showNavigation={false}
        onClose={() => assetViewerManager.showAssetViewer(false)}
      />
    </Portal>
  {/await}
{/if}
