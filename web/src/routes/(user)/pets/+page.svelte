<script lang="ts">
  import UserPageLayout from '#lib/components/layouts/UserPageLayout.svelte';
  import PetMergeModal from '#lib/modals/PetMergeModal.svelte';
  import { Route } from '#lib/route.ts';
  import { type PetResponseDto } from '@immich/sdk';
  import { modalManager } from '@immich/ui';
  import { mdiChartScatterPlot, mdiEye, mdiEyeOff } from '@mdi/js';
  import { t } from 'svelte-i18n';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import type { PageData } from './$types';
  import PetCard from './PetCard.svelte';

  interface Props {
    data: PageData;
  }

  let { data }: Props = $props();
  let pets = $state(data.pets);
  const showHidden = $derived(page.url.searchParams.get('hidden') === 'true');
  const petPosition = new Map(data.pets.map((pet, index) => [pet.id, index]));
  let visiblePets = $derived(
    pets
      .filter((pet) => showHidden || !pet.isHidden)
      .sort((left, right) => (petPosition.get(left.id) ?? Infinity) - (petPosition.get(right.id) ?? Infinity)),
  );

  const onPetUpdate = (updatedPet: PetResponseDto) => {
    pets = pets.map((pet) => (pet.id === updatedPet.id ? updatedPet : pet));
  };

  const onPetMerge = async (source: PetResponseDto) => {
    const merged = await modalManager.show(PetMergeModal, {
      source,
      candidates: visiblePets.filter((pet) => pet.id !== source.id && pet.species === source.species),
    });
    if (!merged) {
      return;
    }
    pets = pets.filter(({ id }) => id !== source.id).map((pet) => (pet.id === merged.id ? merged : pet));
  };
</script>

<UserPageLayout
  title={$t('pets')}
  actions={[
    {
      title: showHidden ? $t('hide_hidden_pets') : $t('show_hidden_pets'),
      icon: showHidden ? mdiEyeOff : mdiEye,
      $if: () => pets.some(({ isHidden }) => isHidden),
      onAction: () => goto(Route.pets({ hidden: showHidden ? undefined : true }), { replace: true, reset: false }),
    },
    {
      title: $t('pet_similarity_map'),
      icon: mdiChartScatterPlot,
      $if: () => pets.length > 0,
      onAction: () => goto(Route.petClusters()),
    },
  ]}
>
  {#if visiblePets.length > 0}
    <div
      class="grid grid-cols-2 gap-2 pt-2 sm:grid-cols-[repeat(auto-fill,minmax(11rem,1fr))] md:gap-4 lg:grid-cols-[repeat(auto-fill,minmax(12rem,1fr))]"
    >
      {#each visiblePets as pet (pet.id)}
        <PetCard {pet} onUpdate={onPetUpdate} onMerge={onPetMerge} />
      {/each}
    </div>
  {:else}
    <div class="flex min-h-[calc(66vh-11rem)] items-center justify-center text-dark">
      <h2 class="text-xl font-medium">{pets.length > 0 ? $t('pets_all_hidden') : $t('pets_empty')}</h2>
    </div>
  {/if}
</UserPageLayout>
