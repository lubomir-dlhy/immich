<script lang="ts">
  import { ScreenshotState, type ScreenshotCountsDto } from '@immich/sdk';
  import { Icon } from '@immich/ui';
  import { mdiArchiveArrowDownOutline, mdiBookmarkOutline, mdiCheck, mdiInboxOutline } from '@mdi/js';
  import { t } from 'svelte-i18n';

  type Props = {
    value: ScreenshotState;
    counts: ScreenshotCountsDto;
    onChange: (state: ScreenshotState) => void;
  };

  const { value, counts, onChange }: Props = $props();

  const tabs = $derived([
    { state: ScreenshotState.Inbox, label: $t('inbox'), icon: mdiInboxOutline, count: counts.inbox },
    { state: ScreenshotState.Later, label: $t('study_later'), icon: mdiBookmarkOutline, count: counts.later },
    { state: ScreenshotState.Done, label: $t('done'), icon: mdiCheck, count: counts.done },
    {
      state: ScreenshotState.Archived,
      label: $t('archived'),
      icon: mdiArchiveArrowDownOutline,
      count: counts.archived,
    },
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
          'flex items-center gap-2 rounded-full px-3.5 py-1.5 text-sm font-medium transition-all duration-200 outline-none focus-visible:ring-2 focus-visible:ring-primary',
          active ? 'bg-light text-primary shadow-sm' : 'text-light-600 hover:text-dark',
        ]}
        aria-pressed={active}
        onclick={() => onChange(tab.state)}
      >
        <Icon icon={tab.icon} size="16" aria-hidden />
        {tab.label}
        <span
          class={[
            'min-w-5 rounded-full px-1.5 text-center text-xs tabular-nums',
            active ? 'bg-primary/15 text-primary' : 'bg-light-200 text-light-600',
          ]}
        >
          {tab.count}
        </span>
      </button>
    {/each}
  </div>
</div>
