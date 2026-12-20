<script lang="ts">
  import { executeMutation } from '#lib/queries/client.ts';
  import { createScreenshotTopicMutation, updateScreenshotTopicMutation } from '#lib/queries/screenshot.query.ts';
  import type { ScreenshotTopicResponseDto } from '@immich/sdk';
  import { Field, FormModal, Input } from '@immich/ui';
  import { mdiShapeOutline } from '@mdi/js';
  import { t } from 'svelte-i18n';

  type Props = {
    topic?: ScreenshotTopicResponseDto;
    onClose: (topic?: ScreenshotTopicResponseDto) => void;
  };

  const { topic, onClose }: Props = $props();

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
  const trimmedName = $derived(name.trim());
  const trimmedIcon = $derived(icon.trim());

  const onSubmit = async () => {
    if (!trimmedName) {
      return;
    }

    if (!topic) {
      await executeMutation(
        createScreenshotTopicMutation,
        [{ screenshotTopicCreateDto: { name: trimmedName, icon: trimmedIcon || undefined } }],
        { onSuccess: (created) => onClose(created) },
      );
      return;
    }

    await executeMutation(
      updateScreenshotTopicMutation,
      [{ id: topic.id, screenshotTopicUpdateDto: { name: trimmedName, icon: trimmedIcon || null } }],
      { onSuccess: (updated) => onClose(updated) },
    );
  };
</script>

<FormModal
  title={topic ? $t('edit_screenshot_topic') : $t('new_screenshot_topic')}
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
