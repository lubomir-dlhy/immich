<script lang="ts">
  import ScreenshotImage from '#lib/components/screenshots/ScreenshotImage.svelte';
  import ScreenshotKindBadge from '#lib/components/screenshots/ScreenshotKindBadge.svelte';
  import { getScreenshotActions } from '#lib/services/screenshot.service.ts';
  import { type ScreenshotResponseDto } from '@immich/sdk';
  import { ActionButton } from '@immich/ui';
  import { t } from 'svelte-i18n';

  type Props = {
    screenshot: ScreenshotResponseDto;
    onOpen: (assetId: string) => void;
  };

  const { screenshot, onOpen }: Props = $props();

  const title = $derived(screenshot.title || screenshot.asset.originalFileName);
  const { Done, StudyLater } = $derived(getScreenshotActions($t, screenshot));
</script>

<article
  class="flex gap-3 overflow-hidden rounded-2xl border border-light-200 bg-light p-2 transition-shadow hover:shadow-md"
  aria-label={title}
  data-testid="screenshot-review-card"
>
  <button
    type="button"
    class="relative w-24 shrink-0 overflow-hidden rounded-xl outline-none focus-visible:ring-2 focus-visible:ring-primary sm:w-28"
    aria-label={$t('view_screenshot', { values: { title } })}
    onclick={() => onOpen(screenshot.assetId)}
  >
    <ScreenshotImage assetId={screenshot.assetId} thumbhash={screenshot.asset.thumbhash} class="aspect-3/4 w-full" />
  </button>

  <div class="flex min-w-0 grow flex-col py-1 pe-1">
    <div class="flex items-center gap-2">
      <ScreenshotKindBadge kind={screenshot.kind} variant="subtle" />
      {#each screenshot.topics.slice(0, 1) as topic (topic.id)}
        <span class="truncate text-xs text-light-600">{topic.icon || '🗂️'} {topic.name}</span>
      {/each}
    </div>
    <p class="mt-2 line-clamp-2 text-sm/snug font-medium text-dark">{title}</p>
    {#if screenshot.summary}
      <p class="mt-1 line-clamp-2 text-xs/relaxed text-light-600">{screenshot.summary}</p>
    {/if}
    <div class="mt-auto flex items-center gap-1 pt-2">
      <ActionButton action={Done} type="button" size="tiny" />
      <ActionButton action={StudyLater} type="button" size="tiny" />
    </div>
  </div>
</article>
