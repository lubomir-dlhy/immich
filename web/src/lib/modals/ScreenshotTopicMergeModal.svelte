<script lang="ts">
  import { executeMutation } from '#lib/queries/client.ts';
  import { mergeScreenshotTopicsMutation } from '#lib/queries/screenshot.query.ts';
  import { sortTopicsAsTree } from '#lib/utils/screenshot-utils.ts';
  import type { ScreenshotTopicResponseDto } from '@immich/sdk';
  import { FormModal, Text } from '@immich/ui';
  import { mdiCallMerge } from '@mdi/js';
  import { t } from 'svelte-i18n';

  type Props = {
    source: ScreenshotTopicResponseDto;
    candidates: ScreenshotTopicResponseDto[];
    onClose: (merged?: ScreenshotTopicResponseDto) => void;
  };

  const { source, candidates, onClose }: Props = $props();

  let targetId = $state<string>();

  const onSubmit = async () => {
    if (!targetId) {
      return;
    }

    await executeMutation(
      mergeScreenshotTopicsMutation,
      [{ id: targetId, screenshotTopicMergeDto: { ids: [source.id] } }],
      { onSuccess: (merged) => onClose(merged) },
    );
  };
</script>

<FormModal
  title={$t('merge_screenshot_topic')}
  icon={mdiCallMerge}
  size="small"
  submitText={$t('merge')}
  disabled={!targetId}
  onClose={() => onClose()}
  {onSubmit}
>
  <Text size="small" class="mb-3">
    {$t('merge_screenshot_topic_description', { values: { name: source.name } })}
  </Text>

  <div class="flex max-h-72 flex-col gap-1 overflow-y-auto" role="radiogroup" aria-label={$t('merge_into')}>
    {#each sortTopicsAsTree(candidates) as topic (topic.id)}
      <label
        class={[
          'flex cursor-pointer items-center gap-3 rounded-xl px-3 py-2 transition-colors hover:bg-light-100 has-focus-visible:ring-2 has-focus-visible:ring-primary',
          targetId === topic.id && 'bg-primary/10',
          candidates.some(({ id }) => id === topic.parentId) && 'ms-6',
        ]}
      >
        <input type="radio" class="sr-only" name="merge-target" value={topic.id} bind:group={targetId} />
        <span class="flex size-8 items-center justify-center rounded-lg bg-light-100 text-lg" aria-hidden="true">
          {topic.icon || '🗂️'}
        </span>
        <span class="grow truncate text-sm font-medium">{topic.name}</span>
        <span class="text-xs text-light-600 tabular-nums">{topic.count}</span>
      </label>
    {:else}
      <Text size="small" color="muted">{$t('no_other_screenshot_topics')}</Text>
    {/each}
  </div>
</FormModal>
