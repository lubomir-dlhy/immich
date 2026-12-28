<script lang="ts">
  import UserPageLayout from '#lib/components/layouts/UserPageLayout.svelte';
  import ScreenshotCard from '#lib/components/screenshots/ScreenshotCard.svelte';
  import ScreenshotSubtopicBar from '#lib/components/screenshots/ScreenshotSubtopicBar.svelte';
  import ScreenshotTopicCard from '#lib/components/screenshots/ScreenshotTopicCard.svelte';
  import { OpenQueryParam, timeDebounceOnSearch } from '#lib/constants.ts';
  import Portal from '#lib/elements/Portal.svelte';
  import { assetViewerManager } from '#lib/managers/asset-viewer-manager.svelte.ts';
  import { authManager } from '#lib/managers/auth-manager.svelte.ts';
  import { createInfiniteQuery, createPreloadedQuery } from '#lib/queries/client.ts';
  import { getScreenshotOverviewQuery, searchScreenshotsQuery } from '#lib/queries/screenshot.query.ts';
  import { Route } from '#lib/route.ts';
  import { getScreenshotTopicActions, getScreenshotTopicListActions } from '#lib/services/screenshot.service.ts';
  import {
    getSubtopics,
    getTopLevelTopics,
    matchesScreenshotFilter,
    parseScreenshotFilter,
    type ScreenshotFilter,
  } from '#lib/utils/screenshot-utils.ts';
  import { ScreenshotState } from '@immich/sdk';
  import { ActionButton, Button, Icon, Input, LoadingSpinner, type ActionItem } from '@immich/ui';
  import {
    mdiAlertCircleOutline,
    mdiCellphoneScreenshot,
    mdiClose,
    mdiCogOutline,
    mdiGraphOutline,
    mdiMagnify,
    mdiTextSearch,
  } from '@mdi/js';
  import { debounce } from 'lodash-es';
  import { onDestroy } from 'svelte';
  import { t } from 'svelte-i18n';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import type { PageData } from './$types';
  import ScreenshotStateTabs from './ScreenshotStateTabs.svelte';

  type Props = {
    data: PageData;
  };

  const { data }: Props = $props();

  const filter = $derived(parseScreenshotFilter(page.url.searchParams));
  const overviewQuery = createPreloadedQuery(getScreenshotOverviewQuery);
  const listQuery = createInfiniteQuery(() => searchScreenshotsQuery(filter));

  const overview = $derived(overviewQuery.data);
  const topics = $derived(overview.topics);
  const selectedTopic = $derived(topics.find(({ id }) => id === filter.topicId));
  const topLevelTopics = $derived(getTopLevelTopics(topics));
  const activeTopic = $derived(
    selectedTopic?.parentId ? topics.find(({ id }) => id === selectedTopic.parentId) : selectedTopic,
  );
  const activeSubtopics = $derived(activeTopic ? getSubtopics(topics, activeTopic.id) : []);
  const screenshots = $derived(
    (listQuery.data?.pages.flatMap(({ items }) => items) ?? []).filter((screenshot) =>
      matchesScreenshotFilter(screenshot, filter),
    ),
  );
  const isFiltered = $derived(!!filter.topicId || !!filter.query);
  const stats = $derived(
    [
      $t('screenshots_in_inbox_count', { values: { count: overview.counts.inbox } }),
      $t('screenshots_to_study_count', { values: { count: overview.counts.later } }),
    ].join(' · '),
  );

  let searchText = $state(parseScreenshotFilter(page.url.searchParams).query ?? '');

  const { CreateTopic } = $derived(getScreenshotTopicListActions($t));

  const applyFilter = (changes: Partial<ScreenshotFilter>, { replace = false } = {}) => {
    const next = { ...filter, ...changes };
    return goto(
      Route.screenshots({
        state: next.state === ScreenshotState.Inbox ? undefined : next.state,
        topic: next.topicId,
        q: next.query,
      }),
      { replace, reset: false },
    );
  };

  const applySearch = debounce(
    (value: string) => void applyFilter({ query: value.trim() || undefined }, { replace: true }),
    timeDebounceOnSearch,
  );

  const getTopicMenu = (topicId: string): ActionItem[] => {
    const topic = topics.find(({ id }) => id === topicId);
    if (!topic) {
      return [];
    }
    const { Rename, ChangeIcon, AddSubtopic, Move, SortIntoSubtopics, Merge, Delete } = getScreenshotTopicActions(
      $t,
      topic,
      topics,
      {
        onDelete: () =>
          filter.topicId === topic.id ? void applyFilter({ topicId: topic.parentId ?? undefined }) : undefined,
      },
    );
    return [Rename, ChangeIcon, AddSubtopic, Move, SortIntoSubtopics, Merge, Delete].filter(
      (action) => action.$if?.() ?? true,
    );
  };

  onDestroy(() => applySearch.cancel());

  const onOpen = (assetId: string) => assetViewerManager.setAssetId(assetId);

  const assetCursor = $derived({ current: assetViewerManager.asset! });
</script>

<UserPageLayout
  title={data.meta.title}
  description={overview.enabled ? stats : undefined}
  actions={[
    {
      title: $t('screenshot_graph_open'),
      icon: mdiGraphOutline,
      $if: () => overview.enabled && overview.counts.total > 0,
      onAction: () => goto(Route.screenshotGraph({ topic: filter.topicId })),
    },
  ]}
>
  <div class="mx-auto flex w-full max-w-7xl flex-col gap-6 px-1 pt-3 pb-12 md:px-3">
    {#if !overview.enabled}
      <section class="flex min-h-[calc(66vh-11rem)] flex-col items-center justify-center px-6 text-center">
        <div class="flex size-20 items-center justify-center rounded-3xl bg-primary/10 text-primary">
          <Icon icon={mdiCellphoneScreenshot} size="40" aria-hidden />
        </div>
        <h2 class="mt-6 text-2xl font-medium text-dark">{$t('screenshot_analysis_disabled')}</h2>
        <p class="mt-2 max-w-md text-sm text-light-600">
          {authManager.user.isAdmin
            ? $t('screenshot_analysis_disabled_admin_description')
            : $t('screenshot_analysis_disabled_description')}
        </p>
        {#if authManager.user.isAdmin}
          <Button
            class="mt-6"
            leadingIcon={mdiCogOutline}
            href={Route.systemSettings({ isOpen: OpenQueryParam.SCREENSHOT_ANALYSIS })}
          >
            {$t('open_screenshot_settings')}
          </Button>
        {/if}
      </section>
    {:else}
      <section class="flex flex-col gap-4" aria-label={$t('screenshot_filters')}>
        <div class="flex flex-col-reverse gap-3 lg:flex-row lg:items-center lg:justify-between">
          <ScreenshotStateTabs
            value={filter.state}
            counts={overview.counts}
            onChange={(state) => void applyFilter({ state })}
          />
          <form
            class="w-full lg:max-w-sm"
            role="search"
            onsubmit={(event) => {
              event.preventDefault();
              applySearch(searchText);
              applySearch.flush();
            }}
          >
            <Input
              bind:value={searchText}
              type="search"
              shape="round"
              leadingIcon={mdiMagnify}
              placeholder={$t('search_screenshots')}
              aria-label={$t('search_screenshots')}
              oninput={() => applySearch(searchText)}
            />
          </form>
        </div>
      </section>

      <section aria-labelledby="screenshot-topics-heading">
        <div class="mb-3 flex items-center justify-between">
          <h2 id="screenshot-topics-heading" class="text-sm font-medium text-light-700">{$t('screenshot_topics')}</h2>
          <ActionButton action={CreateTopic} type="button" size="small" />
        </div>
        <div class="-mx-1 flex snap-x gap-3 overflow-x-auto px-1 pt-1 pb-3" data-testid="screenshot-topics">
          <ScreenshotTopicCard
            name={$t('all_topics')}
            icon="✨"
            count={overview.counts.total}
            selected={!filter.topicId}
            onSelect={() => void applyFilter({ topicId: undefined })}
          />
          {#each topLevelTopics as topic (topic.id)}
            <ScreenshotTopicCard
              name={topic.name}
              icon={topic.icon}
              count={topic.count}
              inboxCount={topic.inboxCount}
              coverAssetIds={topic.coverAssetIds}
              subtopicCount={getSubtopics(topics, topic.id).length}
              selected={topic.id === activeTopic?.id}
              menuItems={getTopicMenu(topic.id)}
              onSelect={() => void applyFilter({ topicId: topic.id === filter.topicId ? undefined : topic.id })}
            />
          {/each}
        </div>
        {#if activeTopic}
          <ScreenshotSubtopicBar
            topic={activeTopic}
            subtopics={activeSubtopics}
            selectedId={filter.topicId}
            getMenu={getTopicMenu}
            onSelect={(topicId) => void applyFilter({ topicId })}
          />
        {/if}
      </section>

      <section aria-label={selectedTopic?.name ?? $t('screenshots')} aria-busy={listQuery.isFetching}>
        {#if screenshots.length > 0}
          <div class="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3" data-testid="screenshot-grid">
            {#each screenshots as screenshot (screenshot.assetId)}
              <ScreenshotCard {screenshot} {onOpen} onTopicSelect={(topicId) => void applyFilter({ topicId })} />
            {/each}
          </div>

          {#if listQuery.hasNextPage}
            <div class="mt-8 flex justify-center">
              <Button
                variant="outline"
                shape="round"
                loading={listQuery.isFetchingNextPage}
                onclick={() => void listQuery.fetchNextPage()}
              >
                {$t('load_more')}
              </Button>
            </div>
          {/if}
        {:else if listQuery.isPending}
          <div class="flex justify-center py-16"><LoadingSpinner size="large" /></div>
        {:else if listQuery.isError}
          <div class="flex flex-col items-center px-6 py-16 text-center" role="alert">
            <div class="flex size-16 items-center justify-center rounded-3xl bg-danger/10 text-danger">
              <Icon icon={mdiAlertCircleOutline} size="32" aria-hidden />
            </div>
            <h2 class="mt-5 text-xl font-medium text-dark">{$t('screenshots_load_failed')}</h2>
            <Button class="mt-6" variant="outline" shape="round" onclick={() => void listQuery.refetch()}>
              {$t('retry')}
            </Button>
          </div>
        {:else if overview.counts.total === 0}
          <div class="flex flex-col items-center px-6 py-16 text-center">
            <div class="flex size-16 items-center justify-center rounded-3xl bg-primary/10 text-primary">
              <Icon icon={mdiCellphoneScreenshot} size="32" aria-hidden />
            </div>
            <h2 class="mt-5 text-xl font-medium text-dark">{$t('screenshots_empty')}</h2>
            <p class="mt-2 max-w-md text-sm text-light-600">{$t('screenshots_empty_description')}</p>
          </div>
        {:else if filter.state === ScreenshotState.Inbox && !isFiltered}
          <div class="flex flex-col items-center px-6 py-16 text-center">
            <span class="text-5xl" aria-hidden="true">🎉</span>
            <h2 class="mt-5 text-xl font-medium text-dark">{$t('screenshots_inbox_zero')}</h2>
            <p class="mt-2 max-w-md text-sm text-light-600">{$t('screenshots_inbox_zero_description')}</p>
            {#if overview.counts.later > 0}
              <Button
                class="mt-6"
                variant="outline"
                shape="round"
                onclick={() => void applyFilter({ state: ScreenshotState.Later })}
              >
                {$t('screenshots_review_study_later', { values: { count: overview.counts.later } })}
              </Button>
            {/if}
          </div>
        {:else}
          <div class="flex flex-col items-center px-6 py-16 text-center">
            <Icon icon={mdiTextSearch} size="40" class="text-light-500" aria-hidden />
            <h2 class="mt-4 text-lg font-medium text-dark">
              {isFiltered ? $t('screenshots_no_matches') : $t('screenshots_no_results')}
            </h2>
            {#if isFiltered}
              <Button
                class="mt-4"
                variant="ghost"
                shape="round"
                leadingIcon={mdiClose}
                onclick={() => {
                  searchText = '';
                  void applyFilter({ topicId: undefined, query: undefined });
                }}
              >
                {$t('clear_filters')}
              </Button>
            {/if}
          </div>
        {/if}
      </section>
    {/if}
  </div>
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
