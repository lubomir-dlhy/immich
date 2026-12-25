<script lang="ts">
  import PetPicker from '#lib/components/pets/PetPicker.svelte';
  import PetThumbnail from '#lib/components/pets/PetThumbnail.svelte';
  import { handleError } from '#lib/utils/handle-error.ts';
  import { mergePets, type PetResponseDto } from '@immich/sdk';
  import { FormModal, toastManager } from '@immich/ui';
  import { t } from 'svelte-i18n';

  type Props = {
    source: PetResponseDto;
    candidates: PetResponseDto[];
    onClose: (pet?: PetResponseDto) => void;
  };

  let { source, candidates, onClose }: Props = $props();
  let targetId = $state<string>();
  const target = $derived(candidates.find(({ id }) => id === targetId));

  const onSubmit = async () => {
    if (!target) {
      return;
    }

    try {
      const merged = await mergePets({ id: target.id, petMergeDto: { ids: [source.id] } });
      toastManager.primary($t('merge_pets_successfully'));
      onClose(merged);
    } catch (error) {
      handleError(error, $t('failed_to_update_pet'));
    }
  };
</script>

<FormModal
  title={$t('merge_pets')}
  submitColor="primary"
  size="small"
  submitText={$t('merge_pets')}
  disabled={!target}
  {onClose}
  {onSubmit}
>
  <div class="flex items-center gap-3">
    <PetThumbnail pet={source} class="size-14 shrink-0 rounded-full" />
    <p class="text-sm">
      {$t('merge_pet_description', { values: { name: source.name || null } })}
    </p>
  </div>

  <PetPicker pets={candidates} bind:value={targetId} />
</FormModal>
