<script lang="ts">
  import ScreenshotTopicChip from '#lib/components/screenshots/ScreenshotTopicChip.svelte';
  import type { ScreenshotTopicResponseDto } from '@immich/sdk';
  import type { ActionItem } from '@immich/ui';
  import { t } from 'svelte-i18n';

  type Props = {
    topic: ScreenshotTopicResponseDto;
    subtopics: ScreenshotTopicResponseDto[];
    selectedId?: string;
    getMenu: (topicId: string) => ActionItem[];
    onSelect: (topicId: string) => void;
  };

  const { topic, subtopics, selectedId, getMenu, onSelect }: Props = $props();
</script>

<div
  class="flex items-center gap-1 overflow-x-auto lg:flex-wrap"
  role="group"
  aria-label={$t('subtopics_of', { values: { name: topic.name } })}
  data-testid="screenshot-subtopics"
>
  <ScreenshotTopicChip
    name={$t('all_in_topic', { values: { name: topic.name } })}
    selected={selectedId === topic.id}
    onSelect={() => onSelect(topic.id)}
  />
  {#each subtopics as subtopic (subtopic.id)}
    <ScreenshotTopicChip
      name={subtopic.name}
      icon={subtopic.icon || '🗂️'}
      inboxCount={subtopic.inboxCount}
      selected={selectedId === subtopic.id}
      menuItems={selectedId === subtopic.id ? getMenu(subtopic.id) : []}
      onSelect={() => onSelect(subtopic.id)}
    />
  {/each}
</div>
