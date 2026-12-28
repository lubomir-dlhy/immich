<script lang="ts">
  import ScreenshotTopicEditModal from '#lib/modals/ScreenshotTopicEditModal.svelte';
  import { revealInStrip } from '#lib/utils/screenshot-utils.ts';
  import type { ScreenshotTopicResponseDto } from '@immich/sdk';
  import { ContextMenuButton, Icon, modalManager, type ActionItem } from '@immich/ui';
  import { mdiPlus } from '@mdi/js';
  import { t } from 'svelte-i18n';

  type Props = {
    topic: ScreenshotTopicResponseDto;
    subtopics: ScreenshotTopicResponseDto[];
    selectedId?: string;
    getMenu: (topicId: string) => ActionItem[];
    onSelect: (topicId: string) => void;
  };

  const { topic, subtopics, selectedId, getMenu, onSelect }: Props = $props();

  const chipClass = (selected: boolean) => [
    'inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full border px-3 text-sm transition-colors outline-none focus-visible:ring-2 focus-visible:ring-primary',
    selected
      ? 'border-primary bg-primary/10 font-medium text-primary'
      : 'border-light-200 bg-light text-light-800 hover:border-light-300 hover:bg-light-50',
  ];
</script>

<div
  class="-mx-1 flex items-center gap-2 overflow-x-auto px-1 pb-1"
  role="group"
  aria-label={$t('subtopics_of', { values: { name: topic.name } })}
  data-testid="screenshot-subtopics"
>
  <button
    type="button"
    class={chipClass(selectedId === topic.id)}
    aria-pressed={selectedId === topic.id}
    onclick={() => onSelect(topic.id)}
  >
    {$t('all_in_topic', { values: { name: topic.name } })}
    <span class="text-xs text-light-600 tabular-nums">{topic.count}</span>
  </button>

  {#each subtopics as subtopic (subtopic.id)}
    {const selected = $derived(selectedId === subtopic.id)}
    <div {@attach selected && revealInStrip} class={[chipClass(selected), 'pe-1']}>
      <button
        type="button"
        class="inline-flex items-center gap-1.5 outline-none"
        aria-pressed={selected}
        onclick={() => onSelect(subtopic.id)}
      >
        <span aria-hidden="true">{subtopic.icon || '🗂️'}</span>
        {subtopic.name}
        <span class="text-xs text-light-600 tabular-nums">{subtopic.count}</span>
        {#if subtopic.inboxCount > 0}
          <span class="rounded-full bg-primary px-1.5 text-[0.65rem]/4 font-semibold text-light tabular-nums">
            {$t('screenshot_topic_new_count', { values: { count: subtopic.inboxCount } })}
          </span>
        {/if}
      </button>
      <ContextMenuButton
        items={getMenu(subtopic.id)}
        size="tiny"
        aria-label={$t('screenshot_topic_options', { values: { name: subtopic.name } })}
      />
    </div>
  {/each}

  <button
    type="button"
    class={[chipClass(false), 'border-dashed text-light-700']}
    onclick={() => modalManager.show(ScreenshotTopicEditModal, { parentId: topic.id })}
  >
    <Icon icon={mdiPlus} size="16" aria-hidden />
    {$t('new_screenshot_subtopic')}
  </button>
</div>
