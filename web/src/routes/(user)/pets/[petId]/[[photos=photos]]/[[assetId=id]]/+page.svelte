<script lang="ts">
  import PetThumbnail from '#lib/components/pets/PetThumbnail.svelte';
  import ControlAppBar from '#lib/components/shared-components/ControlAppBar.svelte';
  import ButtonContextMenu from '#lib/components/shared-components/context-menu/ButtonContextMenu.svelte';
  import MenuOption from '#lib/components/shared-components/context-menu/MenuOption.svelte';
  import AssetSelectControlBar from '#lib/components/timeline/AssetSelectControlBar.svelte';
  import Timeline from '#lib/components/timeline/Timeline.svelte';
  import DownloadAction from '#lib/components/timeline/actions/DownloadAction.svelte';
  import SelectAllAssets from '#lib/components/timeline/actions/SelectAllAction.svelte';
  import { assetMultiSelectManager } from '#lib/managers/asset-multi-select-manager.svelte.ts';
  import { TimelineManager } from '#lib/managers/timeline-manager/timeline-manager.svelte.ts';
  import PetMergeModal from '#lib/modals/PetMergeModal.svelte';
  import PetReassignModal from '#lib/modals/PetReassignModal.svelte';
  import { Route } from '#lib/route.ts';
  import { getAssetBulkActions } from '#lib/services/asset.service.ts';
  import { handleError } from '#lib/utils/handle-error.ts';
  import { AssetVisibility, Species, getPets, updatePet, type PetResponseDto } from '@immich/sdk';
  import {
    ActionButton,
    CommandPaletteDefaultProvider,
    ContextMenuButton,
    modalManager,
    toastManager,
    type ActionItem,
  } from '@immich/ui';
  import {
    mdiArrowLeft,
    mdiCallMerge,
    mdiCat,
    mdiDog,
    mdiDotsVertical,
    mdiEyeOffOutline,
    mdiEyeOutline,
    mdiImageMove,
  } from '@mdi/js';
  import { onMount } from 'svelte';
  import { t } from 'svelte-i18n';
  import { afterNavigate, goto } from '$app/navigation';
  import { page } from '$app/state';
  import type { PageData } from './$types';

  interface Props {
    data: PageData;
  }

  let { data }: Props = $props();
  let pet = $state(data.pet);
  let draftName = $state(data.pet.name);
  let savingName = $state(false);
  let previousRoute = $state<string>(Route.pets());
  let timelineManager = $state<TimelineManager>() as TimelineManager;
  const options = $derived({ visibility: AssetVisibility.Timeline, petId: pet.id });

  onMount(() => {
    previousRoute = Route.continue(page.url.searchParams.get('previousRoute'), Route.pets()).toString();
  });

  afterNavigate(({ from }) => {
    if (from?.url && from.route.id !== page.route.id) {
      previousRoute = from.url.href;
    }
  });

  const saveName = async () => {
    const name = draftName.trim();
    if (savingName || name === pet.name) {
      return;
    }

    savingName = true;
    try {
      pet = await updatePet({ id: pet.id, petUpdateDto: { name } });
      draftName = pet.name;
      toastManager.primary($t('change_name_successfully'));
    } catch (error) {
      draftName = pet.name;
      handleError(error, $t('failed_to_update_pet'));
    } finally {
      savingName = false;
    }
  };

  const setSpecies = async (species: Species) => {
    try {
      pet = await updatePet({ id: pet.id, petUpdateDto: { species } });
    } catch (error) {
      handleError(error, $t('failed_to_update_pet'));
    }
  };

  const hidePet = async () => {
    try {
      await updatePet({ id: pet.id, petUpdateDto: { isHidden: true } });
      await goto(Route.pets());
    } catch (error) {
      handleError(error, $t('failed_to_update_pet'));
    }
  };

  const unhidePet = async () => {
    try {
      const updated = await updatePet({ id: pet.id, petUpdateDto: { isHidden: false } });
      pet = { ...pet, ...updated };
    } catch (error) {
      handleError(error, $t('failed_to_update_pet'));
    }
  };

  const mergePet = async () => {
    try {
      const pets = await getPets();
      const merged = await modalManager.show(PetMergeModal, {
        source: pet,
        candidates: pets.filter(
          (candidate: PetResponseDto) =>
            candidate.id !== pet.id && candidate.species === pet.species && !candidate.isHidden,
        ),
      });
      if (merged) {
        await goto(Route.viewPet(merged, { previousRoute: Route.pets() }), { replaceState: true });
      }
    } catch (error) {
      handleError(error, $t('failed_to_update_pet'));
    }
  };

  const reassignSelectedAppearances = async () => {
    const assetIds = assetMultiSelectManager.assets.map(({ id }) => id);
    if (assetIds.length === 0) {
      return;
    }

    try {
      const pets = await getPets();
      const reassigned = await modalManager.show(PetReassignModal, {
        source: pet,
        assetIds,
        candidates: pets.filter(
          (candidate: PetResponseDto) =>
            candidate.id !== pet.id && candidate.species === pet.species && !candidate.isHidden,
        ),
      });
      if (reassigned) {
        timelineManager.removeAssets(assetIds);
        pet = { ...pet, assetCount: Math.max(0, (pet.assetCount ?? 0) - assetIds.length) };
        assetMultiSelectManager.clear();
      }
    } catch (error) {
      handleError(error, $t('failed_to_update_pet'));
    }
  };

  const HidePet: ActionItem = {
    title: $t('hide_pet'),
    icon: mdiEyeOffOutline,
    $if: () => !pet.isHidden,
    onAction: hidePet,
  };
  const UnhidePet: ActionItem = {
    title: $t('unhide_pet'),
    icon: mdiEyeOutline,
    $if: () => !!pet.isHidden,
    onAction: unhidePet,
  };
  const MergePet: ActionItem = {
    title: $t('merge_pets'),
    icon: mdiCallMerge,
    onAction: mergePet,
  };
  const MarkAsDog: ActionItem = {
    title: $t('mark_as_dog'),
    icon: mdiDog,
    $if: () => pet.species !== Species.Dog,
    onAction: () => setSpecies(Species.Dog),
  };
  const MarkAsCat: ActionItem = {
    title: $t('mark_as_cat'),
    icon: mdiCat,
    $if: () => pet.species !== Species.Cat,
    onAction: () => setSpecies(Species.Cat),
  };
</script>

<svelte:head>
  <title>{pet.name || $t('unrecognized_pet')} - Immich</title>
</svelte:head>

<main class="relative z-0 h-dvh overflow-hidden px-2 pt-(--navbar-height) md:px-6 md:pt-(--navbar-height-md)">
  {#key pet.id}
    <Timeline enableRouting={true} bind:timelineManager {options} assetInteraction={assetMultiSelectManager}>
      <div class="relative w-fit p-4 pt-12 sm:px-6">
        <section class="flex w-72 items-center sm:w-96">
          <PetThumbnail {pet} class="size-14 shrink-0 rounded-full" />
          <div class="min-w-0 flex-1 px-4">
            <form
              onsubmit={(event) => {
                event.preventDefault();
                void saveName();
              }}
            >
              <input
                class="w-full truncate border-0 bg-transparent p-0 font-medium text-primary outline-none focus:ring-0"
                aria-label={$t('pet_name')}
                placeholder={$t('add_a_name')}
                disabled={savingName}
                bind:value={draftName}
                onblur={() => void saveName()}
              />
            </form>
            <p class="text-sm text-gray-500 dark:text-gray-400">
              {$t('assets_count', { values: { count: pet.assetCount ?? 0 } })}
            </p>
            {#if pet.isHidden}
              <p class="text-sm text-gray-500 dark:text-gray-400">{$t('hidden')}</p>
            {/if}
          </div>
        </section>
      </div>
    </Timeline>
  {/key}
</main>

<header>
  {#if assetMultiSelectManager.selectionActive}
    <AssetSelectControlBar>
      {const Actions = $derived(getAssetBulkActions($t))}
      <CommandPaletteDefaultProvider name={$t('assets')} actions={Object.values(Actions)} />
      <ActionButton action={Actions.CreateSharedLink} />
      <SelectAllAssets {timelineManager} assetInteraction={assetMultiSelectManager} />
      <ActionButton action={Actions.AddToAlbum} />
      <ActionButton action={Actions.Favorite} />
      <ActionButton action={Actions.Unfavorite} />
      <ButtonContextMenu icon={mdiDotsVertical} title={$t('menu')}>
        <DownloadAction menuItem filename="{pet.name || 'pets'}.zip" />
        <MenuOption
          icon={mdiImageMove}
          text={$t('fix_incorrect_match')}
          onClick={() => void reassignSelectedAppearances()}
        />
      </ButtonContextMenu>
    </AssetSelectControlBar>
  {:else}
    <ControlAppBar backIcon={mdiArrowLeft} onClose={() => goto(previousRoute)}>
      {#snippet trailing()}
        <ContextMenuButton
          items={[HidePet, UnhidePet, MergePet, MarkAsDog, MarkAsCat]}
          aria-label={$t('show_pet_options')}
        />
      {/snippet}
    </ControlAppBar>
  {/if}
</header>
