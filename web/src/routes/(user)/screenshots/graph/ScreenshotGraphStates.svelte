<script lang="ts">
  import { screenshotStateColors } from '#lib/utils/screenshot-graph.ts';
  import { ScreenshotState, type ScreenshotCountsDto } from '@immich/sdk';
  import { Theme, themeManager } from '@immich/ui';
  import { t } from 'svelte-i18n';

  type Props = {
    value: ReadonlySet<ScreenshotState>;
    counts: ScreenshotCountsDto;
    onToggle: (state: ScreenshotState) => void;
  };

  const { value, counts, onToggle }: Props = $props();

  const theme = $derived(themeManager.value === Theme.Dark ? 'dark' : 'light');
  const options = $derived([
    { state: ScreenshotState.Inbox, label: $t('inbox') },
    { state: ScreenshotState.Later, label: $t('study_later') },
    { state: ScreenshotState.Done, label: $t('done') },
    { state: ScreenshotState.Archived, label: $t('archived') },
  ]);
</script>

<div
  class="flex max-w-full scrollbar-hidden gap-1.5 overflow-x-auto rounded-full"
  role="group"
  aria-label={$t('screenshot_state_filter')}
>
  {#each options as { state, label } (state)}
    {const active = $derived(value.has(state))}
    <button
      type="button"
      class={[
        'flex shrink-0 items-center gap-2 rounded-full border border-light-200 bg-light px-3 py-1.5 text-xs font-medium shadow-xs transition-colors outline-none hover:bg-light-100 focus-visible:ring-2 focus-visible:ring-primary',
        active ? 'text-dark' : 'text-light-500',
      ]}
      aria-pressed={active}
      onclick={() => onToggle(state)}
    >
      <span
        class="size-2.5 rounded-full border-2"
        style:border-color={screenshotStateColors[state][theme]}
        style:background-color={active ? screenshotStateColors[state][theme] : 'transparent'}
        aria-hidden="true"
      ></span>
      {label}
      <span class="tabular-nums">{counts[state]}</span>
    </button>
  {/each}
</div>
