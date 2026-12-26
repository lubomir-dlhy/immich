<script lang="ts">
  import ButtonContextMenu from '#lib/components/shared-components/context-menu/ButtonContextMenu.svelte';
  import MenuOption from '#lib/components/shared-components/context-menu/MenuOption.svelte';
  import PetMergeModal from '#lib/modals/PetMergeModal.svelte';
  import { Route } from '#lib/route.ts';
  import { handleError } from '#lib/utils/handle-error.ts';
  import { Species, getPet, getPets, updatePet, type PetResponseDto } from '@immich/sdk';
  import { Button, LoadingSpinner, modalManager } from '@immich/ui';
  import { mdiCallMerge, mdiCat, mdiDog, mdiDotsVertical, mdiViewGridOutline } from '@mdi/js';
  import { onMount } from 'svelte';
  import { t } from 'svelte-i18n';
  import { goto } from '$app/navigation';
  import PetThumbnail from './PetThumbnail.svelte';

  type Props = {
    petId: string;
    petPromise?: Promise<PetResponseDto>;
  };

  let { petId, petPromise }: Props = $props();
  let pet = $state<PetResponseDto>();
  let draftName = $state('');
  let loading = $state(true);
  let saving = $state(false);
  const otherSpecies = $derived(pet?.species === Species.Dog ? Species.Cat : Species.Dog);

  const load = async (request?: Promise<PetResponseDto>) => {
    loading = true;
    try {
      pet = await (request ?? getPet({ id: petId }));
      draftName = pet.name;
    } catch (error) {
      handleError(error, $t('failed_to_load_pet'), { notify: false });
    } finally {
      loading = false;
    }
  };

  onMount(() => load(petPromise));

  const save = async (updates: { name?: string; species?: Species }) => {
    if (!pet || saving) {
      return;
    }

    saving = true;
    try {
      const updated = await updatePet({ id: pet.id, petUpdateDto: updates });
      pet = { ...pet, ...updated };
      draftName = pet.name;
    } catch (error) {
      draftName = pet.name;
      handleError(error, $t('failed_to_update_pet'));
    } finally {
      saving = false;
    }
  };

  const saveName = async () => {
    const name = draftName.trim();
    if (!pet || name === pet.name) {
      return;
    }
    await save({ name });
  };

  const merge = async () => {
    if (!pet) {
      return;
    }

    try {
      const pets = await getPets();
      const merged = await modalManager.show(PetMergeModal, {
        source: pet,
        candidates: pets.filter(
          (candidate) => candidate.id !== pet?.id && candidate.species === pet?.species && !candidate.isHidden,
        ),
      });
      if (merged) {
        await goto(Route.viewPet(merged, { previousRoute: Route.pets() }));
      }
    } catch (error) {
      handleError(error, $t('failed_to_update_pet'));
    }
  };
</script>

<div class="mt-4 flex min-h-16 w-full items-center gap-3 p-2">
  {#if loading}
    <div class="flex w-full justify-center py-1">
      <LoadingSpinner size="small" />
    </div>
  {:else if pet}
    <PetThumbnail {pet} class="size-12 shrink-0 rounded-full" />

    <div class="min-w-0 flex-1">
      <form
        onsubmit={(event) => {
          event.preventDefault();
          void saveName();
        }}
      >
        <input
          type="text"
          class="w-full truncate border-0 bg-transparent p-0 font-medium text-immich-fg outline-none placeholder:text-gray-400 focus:ring-0 disabled:opacity-60 dark:text-immich-dark-fg"
          aria-label={$t('pet_name')}
          placeholder={$t('add_a_name')}
          disabled={saving}
          bind:value={draftName}
          onblur={() => void saveName()}
        />
      </form>
    </div>

    <ButtonContextMenu icon={mdiDotsVertical} title={$t('show_pet_options')} direction="left" align="top-right">
      <MenuOption icon={mdiViewGridOutline} text={$t('pets')} onClick={() => void goto(Route.pets())} />
      <MenuOption
        icon={otherSpecies === Species.Dog ? mdiDog : mdiCat}
        text={otherSpecies === Species.Dog ? $t('mark_as_dog') : $t('mark_as_cat')}
        onClick={() => void save({ species: otherSpecies })}
      />
      <MenuOption icon={mdiCallMerge} text={$t('merge_pets')} onClick={() => void merge()} />
    </ButtonContextMenu>
  {:else}
    <div class="flex w-full items-center gap-2 py-1 text-sm" role="alert">
      <span class="text-danger">{$t('failed_to_load_pet')}</span>
      <Button size="small" variant="ghost" onclick={() => void load()}>{$t('retry')}</Button>
    </div>
  {/if}
</div>
