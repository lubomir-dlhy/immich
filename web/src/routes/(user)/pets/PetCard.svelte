<script lang="ts">
  import PetThumbnail from '#lib/components/pets/PetThumbnail.svelte';
  import ButtonContextMenu from '#lib/components/shared-components/context-menu/ButtonContextMenu.svelte';
  import MenuOption from '#lib/components/shared-components/context-menu/MenuOption.svelte';
  import { Route } from '#lib/route.ts';
  import { handleError } from '#lib/utils/handle-error.ts';
  import { Species, updatePet, type PetResponseDto } from '@immich/sdk';
  import { mdiCallMerge, mdiCat, mdiDog, mdiDotsVertical, mdiEye, mdiEyeOff } from '@mdi/js';
  import { t } from 'svelte-i18n';

  type Props = {
    pet: PetResponseDto;
    onUpdate: (pet: PetResponseDto) => void;
    onMerge: (pet: PetResponseDto) => void;
  };

  let { pet, onUpdate, onMerge }: Props = $props();
  let draftName = $derived(pet.name);
  let saving = $state(false);
  const otherSpecies = $derived(pet.species === Species.Dog ? Species.Cat : Species.Dog);

  const saveName = async () => {
    const name = draftName.trim();
    if (saving || name === pet.name) {
      return;
    }

    saving = true;
    try {
      const updatedPet = await updatePet({ id: pet.id, petUpdateDto: { name } });
      draftName = updatedPet.name;
      onUpdate({ ...pet, ...updatedPet });
    } catch (error) {
      draftName = pet.name;
      handleError(error, $t('failed_to_update_pet'));
    } finally {
      saving = false;
    }
  };

  const setHidden = async (isHidden: boolean) => {
    try {
      const updatedPet = await updatePet({ id: pet.id, petUpdateDto: { isHidden } });
      onUpdate({ ...pet, ...updatedPet });
    } catch (error) {
      handleError(error, $t('failed_to_update_pet'));
    }
  };

  const changeSpecies = async (species: Species) => {
    try {
      const updatedPet = await updatePet({ id: pet.id, petUpdateDto: { species } });
      onUpdate({ ...pet, ...updatedPet });
    } catch (error) {
      handleError(error, $t('failed_to_update_pet'));
    }
  };
</script>

<article class="relative p-2">
  <a
    href={Route.viewPet(pet, { previousRoute: Route.pets() })}
    aria-label={pet.name || $t('unrecognized_pet')}
    class="block rounded-full transition-opacity outline-none hover:opacity-85 focus-visible:ring-2 focus-visible:ring-primary"
    draggable="false"
  >
    <PetThumbnail {pet} class={['aspect-square rounded-full', pet.isHidden && 'opacity-40']} />
  </a>

  <div class="absolute top-2 right-2">
    <ButtonContextMenu
      color="secondary"
      size="medium"
      variant="ghost"
      icon={mdiDotsVertical}
      title={$t('show_pet_options')}
    >
      <MenuOption
        onClick={() => changeSpecies(otherSpecies)}
        icon={otherSpecies === Species.Dog ? mdiDog : mdiCat}
        text={otherSpecies === Species.Dog ? $t('mark_as_dog') : $t('mark_as_cat')}
      />
      <MenuOption onClick={() => onMerge(pet)} icon={mdiCallMerge} text={$t('merge_pets')} />
      <MenuOption
        onClick={() => setHidden(!pet.isHidden)}
        icon={pet.isHidden ? mdiEye : mdiEyeOff}
        text={pet.isHidden ? $t('unhide_pet') : $t('hide_pet')}
      />
    </ButtonContextMenu>
  </div>

  <form
    class="mt-2"
    onsubmit={(event) => {
      event.preventDefault();
      void saveName();
    }}
  >
    <input
      type="text"
      title={draftName || undefined}
      class="w-full truncate rounded-lg border-0 bg-transparent py-1.5 text-center text-sm font-medium text-dark placeholder-light-500 outline-none hover:bg-subtle focus:bg-subtle focus:ring-2 focus:ring-primary disabled:opacity-60"
      aria-label={$t('pet_name')}
      placeholder={$t('add_a_name')}
      disabled={saving}
      bind:value={draftName}
      onblur={() => void saveName()}
    />
  </form>
  {#if pet.isHidden}
    <p class="text-center text-xs text-light-600">{$t('hidden')}</p>
  {/if}
</article>
