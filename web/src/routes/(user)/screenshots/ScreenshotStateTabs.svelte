<script lang="ts">
  import { ScreenshotState, type ScreenshotCountsDto } from '@immich/sdk';
  import { t } from 'svelte-i18n';

  type Props = {
    value: ScreenshotState;
    counts: ScreenshotCountsDto;
    onChange: (state: ScreenshotState) => void;
  };

  const { value, counts, onChange }: Props = $props();

  const tabs = $derived([
    { state: ScreenshotState.Inbox, label: $t('inbox'), count: counts.inbox },
    { state: ScreenshotState.Later, label: $t('study_later'), count: counts.later },
    { state: ScreenshotState.Done, label: $t('done') },
    { state: ScreenshotState.Archived, label: $t('archived') },
  ]);
</script>

<div class="-mx-2 overflow-x-auto px-2 pb-1">
  <div
    class="inline-flex min-w-max items-center gap-1 rounded-full bg-subtle p-1"
    role="group"
    aria-label={$t('screenshot_state_filter')}
  >
    {#each tabs as tab (tab.state)}
      {const active = tab.state === value}
      <button
        type="button"
        class={[
          'flex items-center gap-2 rounded-full px-3.5 py-1.5 text-sm font-medium outline-none focus-visible:ring-2 focus-visible:ring-primary',
          active ? 'bg-light text-primary' : 'text-light-600 hover:text-dark',
        ]}
        aria-pressed={active}
        onclick={() => onChange(tab.state)}
      >
        {tab.label}
        {#if tab.count}
          <span class="text-xs tabular-nums">{tab.count}</span>
        {/if}
      </button>
    {/each}
  </div>
</div>
