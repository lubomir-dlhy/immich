<script lang="ts">
  import { createQuery, executeMutation } from '#lib/queries/client.ts';
  import {
    createScreenshotTopicMutation,
    getScreenshotOverviewQuery,
    setScreenshotTopicsMutation,
  } from '#lib/queries/screenshot.query.ts';
  import { sortTopicsAsTree } from '#lib/utils/screenshot-utils.ts';
  import type { ScreenshotResponseDto } from '@immich/sdk';
  import { Button, Checkbox, FormModal, Input, Label, Text } from '@immich/ui';
  import { mdiPlus, mdiShapeOutline } from '@mdi/js';
  import { t } from 'svelte-i18n';
  import { SvelteSet } from 'svelte/reactivity';

  type Props = {
    screenshot: ScreenshotResponseDto;
    onClose: (screenshot?: ScreenshotResponseDto) => void;
  };

  const { screenshot, onClose }: Props = $props();

  const overviewQuery = createQuery(getScreenshotOverviewQuery);
  const availableTopics = $derived(sortTopicsAsTree(overviewQuery.data?.topics ?? screenshot.topics));
  const selectedIds = new SvelteSet(screenshot.topics.map(({ id }) => id));
  let newTopicName = $state('');
  let creating = $state(false);

  const createTopic = async () => {
    const name = newTopicName.trim();
    if (!name || creating) {
      return;
    }

    creating = true;
    await executeMutation(createScreenshotTopicMutation, [{ screenshotTopicCreateDto: { name } }], {
      onSuccess: (topic) => {
        selectedIds.add(topic.id);
        newTopicName = '';
      },
    });
    creating = false;
  };

  const onSubmit = async () => {
    await executeMutation(setScreenshotTopicsMutation, [{ assetId: screenshot.assetId, topicIds: [...selectedIds] }], {
      onSuccess: (updated) => onClose(updated),
    });
  };

  const toggle = (id: string, checked: boolean) => {
    if (checked) {
      selectedIds.add(id);
    } else {
      selectedIds.delete(id);
    }
  };
</script>

<FormModal
  title={$t('change_screenshot_topics')}
  icon={mdiShapeOutline}
  size="small"
  submitText={$t('save')}
  onClose={() => onClose()}
  {onSubmit}
>
  <div class="flex max-h-72 flex-col gap-1 overflow-y-auto">
    {#each availableTopics as topic (topic.id)}
      {const id = `screenshot-topic-${topic.id}`}
      <div class={['flex items-center gap-3 rounded-xl px-3 py-2 hover:bg-light-100', topic.parentId && 'ms-6']}>
        <Checkbox
          {id}
          size="small"
          checked={selectedIds.has(topic.id)}
          onCheckedChange={(checked) => toggle(topic.id, checked)}
        />
        <Label for={id} class="flex grow cursor-pointer items-center gap-2 text-sm">
          <span aria-hidden="true">{topic.icon || '🗂️'}</span>
          <span class="truncate">{topic.name}</span>
        </Label>
      </div>
    {:else}
      <Text size="small" color="muted">{$t('no_screenshot_topics_yet')}</Text>
    {/each}
  </div>

  <div class="mt-4 flex items-center gap-2 border-t border-light-200 pt-4">
    <Input
      bind:value={newTopicName}
      size="small"
      maxlength={60}
      class="grow"
      placeholder={$t('new_screenshot_topic')}
      aria-label={$t('new_screenshot_topic')}
      onkeydown={(event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          void createTopic();
        }
      }}
    />
    <Button
      size="small"
      variant="ghost"
      leadingIcon={mdiPlus}
      disabled={!newTopicName.trim() || creating}
      onclick={() => void createTopic()}
    >
      {$t('create')}
    </Button>
  </div>
</FormModal>
