<script lang="ts">
  import PetSightingThumbnail from '#lib/components/pets/PetSightingThumbnail.svelte';
  import PetThumbnail from '#lib/components/pets/PetThumbnail.svelte';
  import { eventManager } from '#lib/managers/event-manager.svelte.ts';
  import { petManager } from '#lib/stores/pet.svelte.ts';
  import { handleError } from '#lib/utils/handle-error.ts';
  import { normalizeSearchString } from '#lib/utils/string-utils.ts';
  import {
    PetTrackTargetExisting,
    PetTrackTargetNew,
    PetTrackTargetRejected,
    PetTrackTargetRestore,
    PetTrackTargetUnassigned,
    Species,
    assignTracks,
    getPets,
    getTrackSuggestions,
    type AssetPetResponseDto,
    type PetResponseDto,
    type PetSuggestionDto,
    type PetTrackAssignmentDto,
  } from '@immich/sdk';
  import { Button, Input, LoadingSpinner, Modal, ModalBody, toastManager } from '@immich/ui';
  import { onMount } from 'svelte';
  import { t } from 'svelte-i18n';

  type Props = {
    assetId: string;
    sighting: AssetPetResponseDto;
    trackIds: string[];
    name: string;
    timeLabel?: string;
    imageUrl?: string;
    canReject: boolean;
    onClose: (updated?: boolean) => void;
  };

  let { assetId, sighting, trackIds, name, timeLabel, imageUrl, canReject, onClose }: Props = $props();
  const pageSize = 40;
  let loading = $state(true);
  let failed = $state(false);
  let saving = $state(false);
  let creating = $state(false);
  let searchTerm = $state('');
  let visibleCount = $state(pageSize);
  let newName = $state('');
  let newSpecies = $state(sighting.species === Species.Cat ? Species.Cat : Species.Dog);
  let scope = $state<'track' | 'video'>('track');
  let pets = $state<PetResponseDto[]>([]);
  let suggestions = $state<PetSuggestionDto[]>([]);

  const currentPet = $derived(sighting.pet ?? undefined);
  const selectedTrackIds = $derived(scope === 'video' ? [...new Set(trackIds)] : [sighting.trackId]);
  const suggestionIds = $derived(new Set(suggestions.map(({ pet }) => pet.id)));
  const getMatchPercentage = (distance: number) => Math.round(Math.max(0, Math.min(1, 1 - distance)) * 100);
  const filteredPets = $derived(
    pets
      .filter(({ id, isHidden }) => id !== currentPet?.id && !isHidden && (!!searchTerm || !suggestionIds.has(id)))
      .filter((pet) => pet.species === sighting.species)
      .filter(
        (pet) =>
          !searchTerm || normalizeSearchString(pet.name || pet.species).includes(normalizeSearchString(searchTerm)),
      ),
  );

  const load = async () => {
    loading = true;
    failed = false;
    try {
      const [allPets, matches] = await Promise.all([
        getPets(),
        getTrackSuggestions({ id: assetId, trackId: sighting.trackId }),
      ]);
      pets = allPets;
      suggestions = matches.filter(({ pet }) => pet.id !== currentPet?.id);
    } catch (error) {
      failed = true;
      handleError(error, $t('failed_to_load_pets'), { notify: false });
    } finally {
      loading = false;
    }
  };

  onMount(load);

  const refreshPets = async () => {
    petManager.invalidate();
    await petManager.getAssetPets(assetId);
  };

  const applyTarget = async (target: PetTrackAssignmentDto['target'], description: string) => {
    if (saving) {
      return;
    }

    saving = true;
    const selectors = selectedTrackIds.map((trackId) => ({ assetId, trackId }));
    const previousTarget: PetTrackAssignmentDto['target'] =
      target.type === PetTrackTargetRejected.Rejected
        ? { type: PetTrackTargetRestore.Restore }
        : currentPet
          ? { type: PetTrackTargetExisting.Existing, petId: currentPet.id }
          : { type: PetTrackTargetUnassigned.Unassigned };

    try {
      await assignTracks({ petTrackAssignmentDto: { selectors, target } });
      await refreshPets();
      eventManager.emit('PetAssignmentsUpdate', { assetIds: [assetId] });
      toastManager.primary({
        description,
        button: {
          label: $t('undo'),
          onclick: async () => {
            try {
              await assignTracks({ petTrackAssignmentDto: { selectors, target: previousTarget } });
              await refreshPets();
              eventManager.emit('PetAssignmentsUpdate', { assetIds: [assetId] });
            } catch (error) {
              handleError(error, $t('pet_assignment_failed'));
            }
          },
        },
      });
      onClose(true);
    } catch (error) {
      handleError(error, $t('pet_assignment_failed'));
    } finally {
      saving = false;
    }
  };

  const assignPet = (pet: PetResponseDto) =>
    applyTarget({ type: PetTrackTargetExisting.Existing, petId: pet.id }, $t('pet_track_updated'));

  const createPet = () =>
    applyTarget(
      { type: PetTrackTargetNew.New, species: newSpecies, name: newName.trim() || undefined },
      $t('pet_track_updated'),
    );
</script>

{#snippet segments(label: string, value: string, options: { label: string; value: string; onSelect: () => void }[])}
  <div class="grid grid-cols-2 rounded-lg bg-subtle p-1" role="group" aria-label={label}>
    {#each options as option (option.value)}
      <button
        type="button"
        class={[
          'rounded-md px-2 py-1.5 text-xs font-medium outline-none focus-visible:ring-2 focus-visible:ring-primary',
          value === option.value ? 'bg-light text-primary' : 'text-light-600 hover:text-dark',
        ]}
        aria-pressed={value === option.value}
        onclick={option.onSelect}
      >
        {option.label}
      </button>
    {/each}
  </div>
{/snippet}

<Modal title={currentPet ? $t('change_pet') : $t('identify_pet')} size="small" {onClose}>
  <ModalBody>
    <div class="flex items-center gap-3">
      <PetSightingThumbnail {sighting} {name} {imageUrl} class="size-14 shrink-0 rounded-lg" />
      <div class="min-w-0">
        <p class="truncate text-sm font-semibold">{name}</p>
        {#if timeLabel}
          <p class="truncate text-xs text-light-600">{timeLabel}</p>
        {/if}
      </div>
    </div>

    {#if trackIds.length > 1}
      <div class="mt-3">
        {@render segments($t('assignment_scope'), scope, [
          { label: $t('this_clip'), value: 'track', onSelect: () => (scope = 'track') },
          { label: $t('all_in_video'), value: 'video', onSelect: () => (scope = 'video') },
        ])}
      </div>
    {/if}

    {#if loading}
      <div class="flex h-44 items-center justify-center">
        <LoadingSpinner size="large" />
      </div>
    {:else if creating}
      <div class="mt-4 space-y-3">
        <Input
          aria-label={$t('pet_name')}
          name="pet-name"
          autocomplete="off"
          placeholder="{$t('pet_name')}…"
          bind:value={newName}
        />
        {@render segments($t('pet_category'), newSpecies, [
          { label: $t('pet_category_dog'), value: Species.Dog, onSelect: () => (newSpecies = Species.Dog) },
          { label: $t('pet_category_cat'), value: Species.Cat, onSelect: () => (newSpecies = Species.Cat) },
        ])}
        <div class="grid grid-cols-2 gap-2">
          <Button size="small" fullWidth variant="outline" onclick={() => (creating = false)} disabled={saving}>
            {$t('cancel')}
          </Button>
          <Button size="small" fullWidth onclick={createPet} loading={saving}>
            {$t('create_new_pet')}
          </Button>
        </div>
      </div>
    {:else}
      {#if failed}
        <div class="mt-4 flex items-center justify-between gap-2" role="alert">
          <p class="text-sm text-danger">{$t('failed_to_load_pets')}</p>
          <Button size="small" variant="ghost" onclick={() => void load()}>{$t('retry')}</Button>
        </div>
      {:else}
        {#if suggestions.length > 0 && !searchTerm}
          <p class="mt-4 mb-2 text-xs font-medium text-gray-500 dark:text-gray-400">{$t('suggestions')}</p>
          <div class="grid grid-cols-3 gap-2">
            {#each suggestions as suggestion (suggestion.pet.id)}
              {const pet = $derived(suggestion.pet)}
              {const matchPercentage = $derived(getMatchPercentage(suggestion.distance))}
              <button
                type="button"
                class="min-w-0 rounded-xl p-1.5 text-center hover:bg-gray-100 focus-visible:ring-2 focus-visible:ring-immich-primary dark:hover:bg-gray-800"
                onclick={() => assignPet(pet)}
                disabled={saving}
              >
                <PetThumbnail {pet} class="mx-auto aspect-square w-full rounded-lg" />
                <p class="mt-1 truncate text-xs font-medium">{pet.name || $t('unrecognized_pet')}</p>
                <p class="text-xs text-light-600">
                  {$t('match_percentage', { values: { value: matchPercentage } })}
                </p>
              </button>
            {/each}
          </div>
        {/if}

        <div class="mt-3">
          <Input
            aria-label={$t('search_pets')}
            name="pet-search"
            autocomplete="off"
            placeholder="{$t('search_pets')}…"
            bind:value={searchTerm}
          />
        </div>

        <div class="mt-2 max-h-48 overflow-y-auto overscroll-contain">
          {#each filteredPets.slice(0, visibleCount) as pet (pet.id)}
            <button
              type="button"
              class="flex w-full min-w-0 items-center gap-2 rounded-lg p-2 text-start hover:bg-gray-100 focus-visible:ring-2 focus-visible:ring-immich-primary dark:hover:bg-gray-800"
              onclick={() => assignPet(pet)}
              disabled={saving}
            >
              <PetThumbnail {pet} class="size-9 shrink-0 rounded-full" />
              <span class="truncate text-sm font-medium">{pet.name || $t('unrecognized_pet')}</span>
            </button>
          {:else}
            {#if searchTerm || suggestions.length === 0}
              <p class="p-2 text-sm text-light-600">{$t('no_pets_found')}</p>
            {/if}
          {/each}
          {#if filteredPets.length > visibleCount}
            <Button size="small" variant="ghost" fullWidth onclick={() => (visibleCount += pageSize)}>
              {$t('load_more')}
            </Button>
          {/if}
        </div>
      {/if}

      <div class="mt-3 grid grid-cols-2 gap-2">
        <Button size="small" fullWidth variant="outline" onclick={() => (creating = true)} disabled={saving}>
          {$t('create_new_pet')}
        </Button>
        {#if canReject}
          <Button
            size="small"
            fullWidth
            color="danger"
            variant="outline"
            onclick={() => applyTarget({ type: PetTrackTargetRejected.Rejected }, $t('pet_track_removed'))}
            disabled={saving}
          >
            {$t('not_a_pet')}
          </Button>
        {/if}
      </div>
    {/if}
  </ModalBody>
</Modal>
