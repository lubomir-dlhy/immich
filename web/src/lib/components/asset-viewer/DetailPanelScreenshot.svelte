<script lang="ts">
  import ScreenshotKindBadge from '#lib/components/screenshots/ScreenshotKindBadge.svelte';
  import ScreenshotLinks from '#lib/components/screenshots/ScreenshotLinks.svelte';
  import { createAssetScreenshotQuery } from '#lib/components/screenshots/asset-screenshot.svelte.ts';
  import { Route } from '#lib/route.ts';
  import { getScreenshotActions } from '#lib/services/screenshot.service.ts';
  import { ScreenshotState, type AssetResponseDto } from '@immich/sdk';
  import { ActionButton, Button, Link, Text, type ActionItem } from '@immich/ui';
  import { t } from 'svelte-i18n';

  type Props = {
    asset: AssetResponseDto;
  };

  const { asset }: Props = $props();

  const assetScreenshot = createAssetScreenshotQuery(() => asset);
  const screenshot = $derived(assetScreenshot.screenshot);

  const isVisible = (action: ActionItem) => action.$if?.() ?? true;

  const stateLabels = $derived<Record<ScreenshotState, string>>({
    [ScreenshotState.Inbox]: $t('inbox'),
    [ScreenshotState.Later]: $t('study_later'),
    [ScreenshotState.Done]: $t('done'),
    [ScreenshotState.Archived]: $t('archived'),
  });
</script>

{#if screenshot}
  {const actions = $derived(getScreenshotActions($t, screenshot))}
  <section class="mt-4 px-4" aria-labelledby="detail-panel-screenshot-heading" data-testid="detail-panel-screenshot">
    <div class="flex h-10 w-full items-center justify-between text-sm">
      <Text id="detail-panel-screenshot-heading" size="small" color="muted">{$t('screenshot')}</Text>
      <Link href={Route.screenshots({ state: screenshot.state })} class="text-xs">
        {stateLabels[screenshot.state]}
      </Link>
    </div>

    <div class="flex flex-col gap-3 rounded-2xl border border-light-200 p-4">
      <div class="flex flex-wrap items-center gap-2">
        <ScreenshotKindBadge kind={screenshot.kind} variant="subtle" />
        {#each screenshot.topics as topic (topic.id)}
          <a
            href={Route.screenshots({ topic: topic.id })}
            class="inline-flex items-center gap-1 rounded-full bg-primary/10 px-2.5 py-1 text-xs font-medium text-primary outline-none hover:bg-primary/20 focus-visible:ring-2 focus-visible:ring-primary"
          >
            <span aria-hidden="true">{topic.icon || '🗂️'}</span>
            {topic.name}
          </a>
        {/each}
      </div>

      {#if screenshot.title}
        <p class="leading-snug font-medium">{screenshot.title}</p>
      {/if}

      {#if screenshot.summary}
        <p class="text-sm/relaxed text-light-700">{screenshot.summary}</p>
      {/if}

      {#if screenshot.keyPoints.length > 0}
        <ul class="flex flex-col gap-1.5 text-sm text-light-700" aria-label={$t('key_points')}>
          {#each screenshot.keyPoints as point, index (index)}
            <li class="flex gap-2">
              <span class="mt-2 size-1.5 shrink-0 rounded-full bg-primary/60" aria-hidden="true"></span>
              <span>{point}</span>
            </li>
          {/each}
        </ul>
      {/if}

      <ScreenshotLinks links={screenshot.links} />

      <div class="-mx-1 flex flex-wrap items-center gap-1 border-t border-light-200 pt-2">
        {#each [actions.StudyLater, actions.Done, actions.MoveToInbox, actions.Archive].filter( (action) => isVisible(action) ) as action (action.title)}
          <ActionButton {action} type="button" size="tiny" />
        {/each}
        <span class="grow"></span>
        <ActionButton action={actions.ChangeTopics} type="button" size="tiny" />
        <ActionButton action={actions.RemoveFromScreenshots} type="button" size="tiny" />
      </div>
    </div>
  </section>
{:else if assetScreenshot.failed}
  <section class="mt-4 px-4 text-sm">
    <Text size="small" color="muted">{$t('screenshot')}</Text>
    <div class="flex items-center justify-between gap-2" role="alert">
      <p class="text-danger">{$t('screenshot_details_failed')}</p>
      <Button size="small" variant="ghost" onclick={() => void assetScreenshot.retry()}>{$t('retry')}</Button>
    </div>
  </section>
{/if}
