<script lang="ts">
  import ScreenshotImage from '#lib/components/screenshots/ScreenshotImage.svelte';
  import ScreenshotKindBadge from '#lib/components/screenshots/ScreenshotKindBadge.svelte';
  import ScreenshotLinks from '#lib/components/screenshots/ScreenshotLinks.svelte';
  import { getScreenshotActions } from '#lib/services/screenshot.service.ts';
  import { locale } from '#lib/stores/preferences.store.ts';
  import { AssetMediaSize, type ScreenshotResponseDto } from '@immich/sdk';
  import { ActionButton, ContextMenuButton, Icon, type ActionItem } from '@immich/ui';
  import { mdiChevronDown } from '@mdi/js';
  import { DateTime } from 'luxon';
  import { t } from 'svelte-i18n';
  import { slide } from 'svelte/transition';

  type Props = {
    screenshot: ScreenshotResponseDto;
    onOpen: (assetId: string) => void;
    onTopicSelect?: (topicId: string) => void;
  };

  const { screenshot, onOpen, onTopicSelect }: Props = $props();

  let showKeyPoints = $state(false);

  const isVisible = (action: ActionItem) => action.$if?.() ?? true;

  const title = $derived(screenshot.title || screenshot.asset.originalFileName);
  const titleId = $derived(`screenshot-title-${screenshot.assetId}`);
  const keyPointsId = $derived(`screenshot-key-points-${screenshot.assetId}`);
  const date = $derived(
    DateTime.fromISO(screenshot.asset.fileCreatedAt).toLocaleString(DateTime.DATE_MED, { locale: $locale }),
  );
  const actions = $derived(getScreenshotActions($t, screenshot));
  const stateActions = $derived(
    [actions.StudyLater, actions.Done, actions.MoveToInbox].filter((action) => isVisible(action)),
  );
  const primaryActions = $derived(stateActions.slice(0, 2));
  const menuActions = $derived(
    [
      ...stateActions.slice(2),
      actions.ChangeTopics,
      actions.Reanalyse,
      actions.RemoveFromScreenshots,
      actions.MoveToTrash,
    ].filter((action) => isVisible(action)),
  );
</script>

<article
  class="group/card flex flex-col overflow-hidden rounded-2xl border border-light-200 bg-light shadow-xs transition-shadow duration-200 focus-within:shadow-md hover:shadow-md"
  aria-labelledby={titleId}
  data-testid="screenshot-card"
>
  <button
    type="button"
    class="relative block w-full overflow-hidden outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-inset"
    aria-label={$t('view_screenshot', { values: { title } })}
    onclick={() => onOpen(screenshot.assetId)}
  >
    <ScreenshotImage
      assetId={screenshot.assetId}
      thumbhash={screenshot.asset.thumbhash}
      size={AssetMediaSize.Preview}
      fit="contain"
      class="aspect-4/3 w-full transition-transform duration-500 group-hover/card:scale-[1.015]"
    />
    <span
      class="pointer-events-none absolute inset-x-0 top-0 h-20 bg-linear-to-b from-black/35 to-transparent"
      aria-hidden="true"
    ></span>
    <ScreenshotKindBadge kind={screenshot.kind} class="absolute inset-s-3 top-3" />
  </button>

  <div class="flex grow flex-col gap-3 p-4">
    <div>
      <h3 id={titleId} class="line-clamp-2 leading-snug font-medium text-dark" {title}>{title}</h3>
      <p class="mt-1 text-xs text-light-600">
        <time datetime={screenshot.asset.fileCreatedAt}>{date}</time>
      </p>
    </div>

    {#if screenshot.topics.length > 0}
      <ul class="flex flex-wrap gap-1.5" aria-label={$t('screenshot_topics')}>
        {#each screenshot.topics as topic (topic.id)}
          <li>
            {#if onTopicSelect}
              <button
                type="button"
                class="inline-flex items-center gap-1 rounded-full bg-primary/10 px-2.5 py-0.5 text-xs font-medium text-primary transition-colors outline-none hover:bg-primary/20 focus-visible:ring-2 focus-visible:ring-primary"
                onclick={() => onTopicSelect(topic.id)}
              >
                <span aria-hidden="true">{topic.icon || '🗂️'}</span>
                {topic.name}
              </button>
            {:else}
              <span
                class="inline-flex items-center gap-1 rounded-full bg-primary/10 px-2.5 py-0.5 text-xs font-medium text-primary"
              >
                <span aria-hidden="true">{topic.icon || '🗂️'}</span>
                {topic.name}
              </span>
            {/if}
          </li>
        {/each}
      </ul>
    {/if}

    {#if screenshot.summary}
      <p class="line-clamp-3 text-sm/relaxed text-light-700">{screenshot.summary}</p>
    {/if}

    {#if screenshot.keyPoints.length > 0}
      <div>
        <button
          type="button"
          class="-ms-1 inline-flex items-center gap-1 rounded-md px-1 py-0.5 text-xs font-medium text-light-700 transition-colors outline-none hover:text-primary focus-visible:ring-2 focus-visible:ring-primary"
          aria-expanded={showKeyPoints}
          aria-controls={keyPointsId}
          onclick={() => (showKeyPoints = !showKeyPoints)}
        >
          {$t('key_points_count', { values: { count: screenshot.keyPoints.length } })}
          <Icon
            icon={mdiChevronDown}
            size="16"
            class={showKeyPoints ? 'rotate-180 transition-transform duration-200' : 'transition-transform duration-200'}
            aria-hidden
          />
        </button>
        {#if showKeyPoints}
          <ul id={keyPointsId} class="mt-2 flex flex-col gap-1.5 text-sm text-light-700" transition:slide>
            {#each screenshot.keyPoints as point, index (index)}
              <li class="flex gap-2">
                <span class="mt-2 size-1.5 shrink-0 rounded-full bg-primary/60" aria-hidden="true"></span>
                <span>{point}</span>
              </li>
            {/each}
          </ul>
        {/if}
      </div>
    {/if}

    <ScreenshotLinks links={screenshot.links} />

    {#if screenshot.tags.length > 0}
      <p class="flex flex-wrap gap-x-2 gap-y-0.5 text-xs text-light-500" aria-label={$t('tags')}>
        {#each screenshot.tags as tag (tag)}
          <span>#{tag}</span>
        {/each}
      </p>
    {/if}
  </div>

  <div class="flex items-center gap-1 border-t border-light-200 px-2 py-1.5">
    {#each primaryActions as action (action.title)}
      <ActionButton {action} type="button" />
    {/each}
    <span class="grow"></span>
    <ActionButton action={actions.Archive} size="small" />
    <ContextMenuButton
      items={menuActions}
      size="small"
      aria-label={$t('more_screenshot_actions')}
      position="top-right"
    />
  </div>
</article>
