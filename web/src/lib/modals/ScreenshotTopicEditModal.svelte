<script lang="ts">
  import { createQuery, executeMutation } from '#lib/queries/client.ts';
  import {
    createScreenshotTopicMutation,
    getScreenshotOverviewQuery,
    updateScreenshotTopicMutation,
  } from '#lib/queries/screenshot.query.ts';
  import { getSubtopics, getTopLevelTopics } from '#lib/utils/screenshot-utils.ts';
  import type { ScreenshotTopicResponseDto } from '@immich/sdk';
  import { Field, FormModal, Input, Select, type SelectOption } from '@immich/ui';
  import { mdiShapeOutline } from '@mdi/js';
  import { t } from 'svelte-i18n';

  type Props = {
    topic?: ScreenshotTopicResponseDto;
    parentId?: string;
    onClose: (topic?: ScreenshotTopicResponseDto) => void;
  };

  const { topic, parentId: initialParentId, onClose }: Props = $props();

  const topLevel = '';
  const overviewQuery = createQuery(getScreenshotOverviewQuery);
  const topics = $derived(overviewQuery.data?.topics ?? []);
  const hasSubtopics = $derived(!!topic && getSubtopics(topics, topic.id).length > 0);
  const parentOptions = $derived<SelectOption[]>([
    { label: $t('screenshot_topic_top_level'), value: topLevel },
    ...getTopLevelTopics(topics)
      .filter(({ id }) => id !== topic?.id)
      .map(({ id, name, icon }) => ({ label: `${icon || '🗂️'} ${name}`, value: id })),
  ]);

  const suggestedIcons = [
    '📚',
    '💡',
    '🍳',
    '🛠️',
    '🛒',
    '📍',
    '💻',
    '🎬',
    '📰',
    '💬',
    '✈️',
    '💪',
    '🎨',
    '🎵',
    '💰',
    '🧠',
  ];

  let name = $state(topic?.name ?? '');
  let icon = $state(topic?.icon ?? '');
  let parentId = $state(topic ? (topic.parentId ?? topLevel) : (initialParentId ?? topLevel));
  const trimmedName = $derived(name.trim());
  const trimmedIcon = $derived(icon.trim());

  const onSubmit = async () => {
    if (!trimmedName) {
      return;
    }

    if (!topic) {
      await executeMutation(
        createScreenshotTopicMutation,
        [
          {
            screenshotTopicCreateDto: {
              name: trimmedName,
              icon: trimmedIcon || undefined,
              parentId: parentId || undefined,
            },
          },
        ],
        { onSuccess: (created) => onClose(created) },
      );
      return;
    }

    await executeMutation(
      updateScreenshotTopicMutation,
      [
        {
          id: topic.id,
          screenshotTopicUpdateDto: {
            name: trimmedName,
            icon: trimmedIcon || null,
            ...(parentId !== (topic.parentId ?? topLevel) && { parentId: parentId || null }),
          },
        },
      ],
      { onSuccess: (updated) => onClose(updated) },
    );
  };
</script>

<FormModal
  title={topic
    ? $t('edit_screenshot_topic')
    : initialParentId
      ? $t('new_screenshot_subtopic')
      : $t('new_screenshot_topic')}
  icon={mdiShapeOutline}
  size="small"
  submitText={topic ? $t('save') : $t('create')}
  disabled={!trimmedName}
  onClose={() => onClose()}
  {onSubmit}
>
  <div class="flex flex-col gap-4">
    <div class="flex items-end gap-3">
      <Field label={$t('icon')} class="w-20 shrink-0">
        <Input bind:value={icon} maxlength={16} class="text-center text-xl" />
      </Field>
      <Field label={$t('name')} required class="grow">
        <Input bind:value={name} maxlength={60} placeholder={$t('screenshot_topic_name_placeholder')} />
      </Field>
    </div>

    <Field
      label={$t('screenshot_topic_parent')}
      description={hasSubtopics ? $t('screenshot_topic_parent_has_subtopics') : undefined}
      disabled={hasSubtopics}
    >
      <Select bind:value={parentId} options={parentOptions} />
    </Field>

    <div class="flex flex-wrap gap-1" role="group" aria-label={$t('suggested_icons')}>
      {#each suggestedIcons as suggestion (suggestion)}
        <button
          type="button"
          class={[
            'flex size-9 items-center justify-center rounded-lg text-lg transition-colors outline-none hover:bg-light-200 focus-visible:ring-2 focus-visible:ring-primary',
            icon === suggestion && 'bg-primary/15 ring-1 ring-primary/40',
          ]}
          aria-label={suggestion}
          aria-pressed={icon === suggestion}
          onclick={() => (icon = suggestion)}
        >
          {suggestion}
        </button>
      {/each}
    </div>
  </div>
</FormModal>
