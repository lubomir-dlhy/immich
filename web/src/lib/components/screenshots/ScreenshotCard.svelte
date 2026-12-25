<script lang="ts">
  import ScreenshotImage from '#lib/components/screenshots/ScreenshotImage.svelte';
  import ScreenshotLinks from '#lib/components/screenshots/ScreenshotLinks.svelte';
  import { getScreenshotActions } from '#lib/services/screenshot.service.ts';
  import { AssetMediaSize, type ScreenshotResponseDto } from '@immich/sdk';
  import { ActionButton, ContextMenuButton, Icon, type ActionItem } from '@immich/ui';
  import { mdiChevronDown } from '@mdi/js';
  import { t } from 'svelte-i18n';
  import { slide } from 'svelte/transition';

  type Props = {
    screenshot: ScreenshotResponseDto;
    onOpen: (assetId: string) => void;
    onTopicSelect: (topicId: string) => void;
  };

  const { screenshot, onOpen, onTopicSelect }: Props = $props();

  let showKeyPoints = $state(false);

  const isVisible = (action: ActionItem) => action.$if?.() ?? true;

  const isLandscape = $derived((screenshot.asset.width ?? 0) > (screenshot.asset.height ?? 0));
  const title = $derived(screenshot.title || screenshot.asset.originalFileName);
  const titleId = $derived(`screenshot-title-${screenshot.assetId}`);
  const keyPointsId = $derived(`screenshot-key-points-${screenshot.assetId}`);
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
  class="flex flex-col overflow-hidden rounded-2xl border border-light-200 bg-light"
  aria-labelledby={titleId}
  data-testid="screenshot-card"
>
  <div class={['flex grow', isLandscape && 'flex-col']}>
    <button
      type="button"
      class={[
        'relative shrink-0 overflow-hidden outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-inset',
        isLandscape ? 'aspect-video w-full' : 'min-h-56 w-2/5 max-w-40',
      ]}
      aria-label={$t('view_screenshot', { values: { title } })}
      onclick={() => onOpen(screenshot.assetId)}
    >
      <ScreenshotImage
        assetId={screenshot.assetId}
        thumbhash={screenshot.asset.thumbhash}
        size={AssetMediaSize.Preview}
        fit="contain"
        class="absolute! inset-0 size-full transition-opacity hover:opacity-85"
      />
    </button>

    <div class="flex min-w-0 grow flex-col gap-2.5 p-4">
      <h3 id={titleId} class="line-clamp-2 leading-snug font-medium text-dark" {title}>{title}</h3>

      {#if screenshot.topics.length > 0}
        <ul class="flex flex-wrap gap-1.5" aria-label={$t('screenshot_topics')}>
          {#each screenshot.topics as topic (topic.id)}
            <li>
              <button
                type="button"
                class="inline-flex items-center gap-1 rounded-full bg-primary/10 px-2.5 py-0.5 text-xs font-medium text-primary transition-colors outline-none hover:bg-primary/20 focus-visible:ring-2 focus-visible:ring-primary"
                onclick={() => onTopicSelect(topic.id)}
              >
                <span aria-hidden="true">{topic.icon || '🗂️'}</span>
                {topic.name}
              </button>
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
              class={showKeyPoints
                ? 'rotate-180 transition-transform duration-200'
                : 'transition-transform duration-200'}
              aria-hidden
            />
          </button>
          {#if showKeyPoints}
            <ul id={keyPointsId} class="mt-2 list-disc space-y-1.5 ps-4 text-sm text-light-700" transition:slide>
              {#each screenshot.keyPoints as point, index (index)}
                <li>{point}</li>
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
  </div>

  <div class="flex items-center gap-1 border-t border-light-200 p-1.5">
    {#each primaryActions as action (action.title)}
      <ActionButton {action} type="button" size="small" />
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
