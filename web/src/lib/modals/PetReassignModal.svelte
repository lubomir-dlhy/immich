<script lang="ts">
  import PetPicker from '#lib/components/pets/PetPicker.svelte';
  import PetThumbnail from '#lib/components/pets/PetThumbnail.svelte';
  import { handleError } from '#lib/utils/handle-error.ts';
  import { reassignPetSightings, type PetResponseDto } from '@immich/sdk';
  import { FormModal, toastManager } from '@immich/ui';
  import { t } from 'svelte-i18n';

  type Props = {
    source: PetResponseDto;
    candidates: PetResponseDto[];
    assetIds: string[];
    onClose: (pet?: PetResponseDto) => void;
  };

  let { source, candidates, assetIds, onClose }: Props = $props();
  let targetId = $state<string>();
  const target = $derived(candidates.find(({ id }) => id === targetId));

  const onSubmit = async () => {
    try {
      const reassigned = await reassignPetSightings({
        id: source.id,
        petReassignDto: { assetIds, targetPetId: target?.id },
      });
      toastManager.primary($t('pet_photos_reassigned', { values: { count: assetIds.length } }));
      onClose(reassigned);
    } catch (error) {
      handleError(error, $t('failed_to_update_pet'));
    }
  };
</script>

<FormModal
  title={$t('reassign_pet_photos')}
  submitColor="primary"
  size="small"
  submitText={$t('reassign_pet_photos_submit', { values: { count: assetIds.length } })}
  {onClose}
  {onSubmit}
>
  <div class="flex items-center gap-3">
    <PetThumbnail pet={source} class="size-14 shrink-0 rounded-full" />
    <p class="text-sm">
      {$t('reassign_pet_photos_description', { values: { name: source.name || null, count: assetIds.length } })}
    </p>
  </div>

  <PetPicker pets={candidates} bind:value={targetId} allowNew />
</FormModal>
