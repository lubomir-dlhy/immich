<script lang="ts">
  import PetThumbnail from '#lib/components/pets/PetThumbnail.svelte';
  import { normalizeSearchString } from '#lib/utils/string-utils.ts';
  import type { PetResponseDto } from '@immich/sdk';
  import { Icon, Input } from '@immich/ui';
  import { mdiMagnify, mdiPlus } from '@mdi/js';
  import { t } from 'svelte-i18n';

  type Props = {
    pets: PetResponseDto[];
    value?: string;
    allowNew?: boolean;
  };

  let { pets, value = $bindable(), allowNew = false }: Props = $props();

  const searchThreshold = 8;
  let searchTerm = $state('');
  const matches = $derived(
    pets.filter(({ name }) => normalizeSearchString(name).includes(normalizeSearchString(searchTerm))),
  );

  const getOptionClass = (selected: boolean) => [
    'min-w-0 rounded-xl p-1.5 text-center transition-colors outline-none hover:bg-subtle focus-visible:ring-2 focus-visible:ring-primary',
    selected && 'bg-primary/10 ring-2 ring-primary',
  ];
</script>

{#if pets.length > searchThreshold}
  <Input
    class="mt-4"
    size="small"
    shape="round"
    leadingIcon={mdiMagnify}
    placeholder={$t('search_pets')}
    aria-label={$t('search_pets')}
    bind:value={searchTerm}
  />
{/if}

<div class="mt-4 grid max-h-80 grid-cols-3 gap-3 overflow-y-auto p-1">
  {#if allowNew && !searchTerm}
    <button
      type="button"
      class={getOptionClass(!value)}
      aria-pressed={!value}
      onclick={() => {
        value = undefined;
      }}
    >
      <div class="flex aspect-square items-center justify-center rounded-full bg-subtle text-primary">
        <Icon icon={mdiPlus} size="32" />
      </div>
      <p class="mt-1 line-clamp-2 text-xs">{$t('create_new_pet')}</p>
    </button>
  {/if}
  {#each matches as pet (pet.id)}
    <button
      type="button"
      class={getOptionClass(pet.id === value)}
      aria-pressed={pet.id === value}
      onclick={() => {
        value = pet.id;
      }}
    >
      <PetThumbnail {pet} class="aspect-square rounded-full" />
      <p class="mt-1 line-clamp-2 text-xs wrap-break-word">{pet.name || $t('unrecognized_pet')}</p>
    </button>
  {:else}
    {#if !allowNew || searchTerm}
      <p class="col-span-full text-sm text-light-600">{$t('no_pets_found')}</p>
    {/if}
  {/each}
</div>
