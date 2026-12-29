<script lang="ts">
  import ActionMenuItem from '#lib/components/ActionMenuItem.svelte';
  import OnEvents from '#lib/components/OnEvents.svelte';
  import PetSearchHeader from '#lib/components/pets/PetSearchHeader.svelte';
  import PetSearchThumbnailOverlay from '#lib/components/pets/PetSearchThumbnailOverlay.svelte';
  import ControlAppBar from '#lib/components/shared-components/ControlAppBar.svelte';
  import ButtonContextMenu from '#lib/components/shared-components/context-menu/ButtonContextMenu.svelte';
  import GalleryViewer from '#lib/components/shared-components/gallery-viewer/GalleryViewer.svelte';
  import SearchBar from '#lib/components/shared-components/search-bar/SearchBar.svelte';
  import AssetSelectControlBar from '#lib/components/timeline/AssetSelectControlBar.svelte';
  import DeleteAssetsAction from '#lib/components/timeline/actions/DeleteAssetsAction.svelte';
  import DownloadAction from '#lib/components/timeline/actions/DownloadAction.svelte';
  import SetVisibilityAction from '#lib/components/timeline/actions/SetVisibilityAction.svelte';
  import { QueryParameter } from '#lib/constants.ts';
  import { assetMultiSelectManager } from '#lib/managers/asset-multi-select-manager.svelte.ts';
  import { assetViewerManager } from '#lib/managers/asset-viewer-manager.svelte.ts';
  import { searchManager } from '#lib/managers/search-manager.svelte.ts';
  import type { TimelineAsset, Viewport } from '#lib/managers/timeline-manager/types.ts';
  import PetReassignModal from '#lib/modals/PetReassignModal.svelte';
  import { createInfiniteQuery, createPreloadedQuery, queryClient } from '#lib/queries/client.ts';
  import { getUserConfigQuery } from '#lib/queries/config-user.query.ts';
  import { getPersonQuery } from '#lib/queries/person.query.ts';
  import { searchAssetsQuery, searchSmartQuery, updateSearchResults } from '#lib/queries/search.query.ts';
  import { getTagByIdQuery } from '#lib/queries/tag.query.ts';
  import { Route } from '#lib/route.ts';
  import { getAssetBulkActions } from '#lib/services/asset.service.ts';
  import { lang, locale } from '#lib/stores/preferences.store.ts';
  import { parseUtcDate } from '#lib/utils/date-time.ts';
  import { handleError } from '#lib/utils/handle-error.ts';
  import { isAlbumsRoute, isPeopleRoute } from '#lib/utils/navigation.ts';
  import { PetSearchUpdates } from '#lib/utils/pet-search-updates.ts';
  import { toTimelineAsset } from '#lib/utils/timeline-util.ts';
  import {
    AssetOrder,
    AssetTypeEnum,
    AssetVisibility,
    getPet,
    getPets,
    rejectPetAppearances,
    searchAssetStatistics,
    type AssetBulkUpdateDto,
    type AssetResponseDto,
    type MetadataSearchDto,
    type PetResponseDto,
    type SmartSearchDto,
  } from '@immich/sdk';
  import {
    ActionButton,
    CommandPaletteDefaultProvider,
    Icon,
    IconButton,
    LoadingSpinner,
    modalManager,
    toastManager,
  } from '@immich/ui';
  import {
    mdiArrowLeft,
    mdiClose,
    mdiDotsVertical,
    mdiImageMove,
    mdiImageOffOutline,
    mdiPawOff,
    mdiSelectAll,
  } from '@mdi/js';
  import { isEqual } from 'lodash-es';
  import { onDestroy, onMount, tick } from 'svelte';
  import { t } from 'svelte-i18n';
  import { afterNavigate, goto } from '$app/navigation';
  import { page } from '$app/state';

  const query = createPreloadedQuery(getUserConfigQuery);
  const config = $derived(query.data);

  const viewport: Viewport = $state({ width: 0, height: 0 });
  let searchResultsElement: HTMLElement | undefined = $state();

  // The GalleryViewer pushes it's own history state, which causes weird
  // behavior for history.back(). To prevent that we store the previous page
  // manually and navigate back to that.
  let previousRoute = $state<string>(Route.explore());

  let scrollY = $state(0);
  let scrollYHistory = 0;
  let petRevision = $state(0);
  const petRequests: Record<string, Promise<PetResponseDto>> = {};

  type SearchTerms = MetadataSearchDto & Pick<SmartSearchDto, 'query' | 'queryAssetId'>;
  let searchQuery = $derived(page.url.searchParams.get(QueryParameter.QUERY));
  let terms = $derived<SearchTerms>(searchQuery ? JSON.parse(searchQuery) : {});
  let searchTermKeys = $derived(getObjectKeys(terms));
  let currentPetId = $derived(Array.isArray(terms.petIds) && terms.petIds.length === 1 ? terms.petIds[0] : undefined);

  const isSmartSearch = $derived(('query' in terms || 'queryAssetId' in terms) && config.machineLearning.clip.enabled);
  const searchDto = $derived({ withExif: true, visibility: AssetVisibility.Timeline, ...terms });
  const searchOptions = $derived(
    isSmartSearch ? searchSmartQuery({ ...searchDto, language: $lang }) : searchAssetsQuery(searchDto),
  );
  const resultsQuery = createInfiniteQuery(() => searchOptions);
  const searchResultAssets = $derived(resultsQuery.data?.pages.flatMap(({ assets }) => assets.items) ?? []);

  const loadNextPage = () => {
    if (resultsQuery.hasNextPage && !resultsQuery.isFetchingNextPage) {
      void resultsQuery.fetchNextPage();
    }
  };

  const reloadResults = () => void queryClient.resetQueries({ queryKey: searchOptions.queryKey });

  const replaceResult = (updated: AssetResponseDto) =>
    updateSearchResults(searchOptions.queryKey, (assets) =>
      assets.map((asset) => (asset.id === updated.id ? updated : asset)),
    );

  const onAssetsUpdate = ({ ids, isFavorite }: AssetBulkUpdateDto) => {
    if (isFavorite === undefined) {
      return;
    }

    const updatedIds = new Set(ids);
    updateSearchResults(searchOptions.queryKey, (assets) =>
      assets.map((asset) => (updatedIds.has(asset.id) ? { ...asset, isFavorite } : asset)),
    );
  };

  const removeResults = (assetIds: string[]) => {
    const ids = new Set(assetIds);
    updateSearchResults(searchOptions.queryKey, (assets) => assets.filter(({ id }) => !ids.has(id)));
  };

  $effect(() => {
    if (currentPetId && resultsQuery.isSuccess && !resultsQuery.isFetching && searchResultAssets.length === 0) {
      void goto(Route.pets(), { replaceState: true });
    }
  });

  $effect(() => {
    if (scrollY) {
      scrollYHistory = scrollY;
    }
  });

  afterNavigate(({ from, shallow, type }) => {
    if (shallow && type === 'goto') return;

    // Prevent setting previousRoute to the current page.
    if (from?.url && from.route.id !== page.route.id) {
      previousRoute = from.url.href;
    }
    const route = from?.route?.id;

    if (isPeopleRoute(route)) {
      previousRoute = Route.photos();
    }

    if (isAlbumsRoute(route)) {
      previousRoute = Route.explore();
    }

    tick()
      .then(() => {
        window.scrollTo(0, scrollYHistory);
      })
      .catch(() => {
        // do nothing
      });
  });

  const handleSetVisibility = (assetIds: string[]) => {
    assetMultiSelectManager.clear();
    removeResults(assetIds);
  };

  const handleSelectAll = () => {
    assetMultiSelectManager.selectAssets(searchResultAssets.map((asset) => toTimelineAsset(asset)));
  };

  const handleReassignPet = async () => {
    if (!currentPetId) {
      return;
    }

    try {
      const pets = await getPets();
      const source = pets.find(({ id }) => id === currentPetId);
      if (!source) {
        return;
      }

      const selectedAssetIds = assetMultiSelectManager.assets.map(({ id }) => id);
      const reassigned = await modalManager.show(PetReassignModal, {
        source,
        assetIds: selectedAssetIds,
        candidates: pets.filter(
          (pet: PetResponseDto) => pet.id !== source.id && pet.species === source.species && !pet.isHidden,
        ),
      });
      if (!reassigned) {
        return;
      }

      removeResults(selectedAssetIds);
      assetMultiSelectManager.clear();
    } catch (error) {
      handleError(error, $t('failed_to_update_pet'));
    }
  };

  const handleRejectPetAppearances = async () => {
    if (!currentPetId) {
      return;
    }

    const assetIds = assetMultiSelectManager.assets.map(({ id }) => id);
    const confirmed = await modalManager.showDialog({
      prompt: $t('not_a_pet_selected_confirmation', { values: { count: assetIds.length } }),
      confirmText: $t('not_a_pet'),
    });
    if (!confirmed) {
      return;
    }

    try {
      const { rejected } = await rejectPetAppearances({
        id: currentPetId,
        petRejectAppearancesDto: { assetIds },
      });
      assetMultiSelectManager.clear();
      toastManager.primary($t('not_a_pet_selected_count', { values: { count: rejected } }));
      removeResults(assetIds);
      petUpdates.add(assetIds, { immediate: true });
    } catch (error) {
      handleError(error, $t('pet_assignment_failed'));
    }
  };

  function getHumanReadableDate(dateString: string) {
    const date = parseUtcDate(dateString).startOf('day');
    return date.toLocaleString(
      {
        year: 'numeric',
        month: 'long',
        day: 'numeric',
      },
      { locale: $locale },
    );
  }

  function getHumanReadableSearchKey(key: keyof SearchTerms): string {
    const keyMap: Partial<Record<keyof SearchTerms, string>> = {
      takenAfter: $t('start_date'),
      takenBefore: $t('end_date'),
      visibility: $t('in_archive'),
      isFavorite: $t('favorite'),
      isNotInAlbum: $t('not_in_any_album'),
      type: $t('media_type'),
      query: $t('context'),
      city: $t('city'),
      country: $t('country'),
      state: $t('state'),
      make: $t('camera_brand'),
      model: $t('camera_model'),
      lensModel: $t('lens_model'),
      personIds: $t('people'),
      petIds: $t('pets'),
      tagIds: $t('tags'),
      originalFileName: $t('file_name_text'),
      originalPath: $t('full_path_or_folder'),
      description: $t('description'),
      queryAssetId: $t('query_asset_id'),
      ocr: $t('ocr'),
    };
    return keyMap[key] || key;
  }

  async function getPersonName(personIds: string[]) {
    const personNames = await Promise.all(
      personIds.map(async (personId) => {
        const person = await queryClient.query(getPersonQuery(personId));

        if (person.name === '') {
          return $t('no_name');
        }

        return person.name;
      }),
    );

    return personNames.join(', ');
  }

  function getPetNames(petIds: string[]) {
    return Promise.all(
      petIds.map(async (petId) => {
        try {
          const pet = await getPetDetails(petId);
          return pet.name || $t('unrecognized_pet');
        } catch {
          // A saved or shared search can outlive access to the pet.
          return $t('unrecognized_pet');
        }
      }),
    ).then((petNames) => petNames.join(', '));
  }

  function getPetDetails(petId: string) {
    return (petRequests[petId] ??= getPet({ id: petId }));
  }

  async function getTagNames(tagIds: string[] | null) {
    if (tagIds === null) {
      return $t('untagged');
    }
    const tagNames = await Promise.all(
      tagIds.map(async (tagId) => {
        const tag = await queryClient.query(getTagByIdQuery(tagId));

        return tag.value;
      }),
    );

    return tagNames.join(', ');
  }

  const onAlbumAddAssets = ({ assetIds }: { assetIds: string[] }) => {
    assetMultiSelectManager.clear();

    if (terms.isNotInAlbum) {
      removeResults(assetIds);
    }
  };

  const refreshPet = async (petId: string) => {
    const request = getPet({ id: petId });
    const [previous, current] = await Promise.allSettled([petRequests[petId], request]);
    if (!isEqual(previous, current)) {
      petRequests[petId] = request;
      petRevision++;
    }
  };

  const countMatchesInLoadedRange = async () => {
    if (isSmartSearch || terms.order === AssetOrder.Asc) {
      return;
    }
    const takenAfter = resultsQuery.hasNextPage ? searchResultAssets.at(-1)?.fileCreatedAt : terms.takenAfter;
    try {
      const { total } = await searchAssetStatistics({ statisticsSearchDto: { ...searchDto, takenAfter } });
      return total;
    } catch {
      return;
    }
  };

  const refreshPetResults = async (assetIds: Set<string>) => {
    const petId = currentPetId;
    if (!petId) {
      return true;
    }

    const pages = resultsQuery.data?.pages;
    const loadedIds = new Set(searchResultAssets.map(({ id }) => id));
    const isShown = searchResultAssets.some(({ id }) => assetIds.has(id));
    const [total] = await Promise.all([isShown ? undefined : countMatchesInLoadedRange(), refreshPet(petId)]);
    if (petId !== currentPetId) {
      return true;
    }
    if (resultsQuery.isFetching || pages !== resultsQuery.data?.pages) {
      return false;
    }
    if (total === loadedIds.size) {
      return true;
    }

    const { data } = await resultsQuery.refetch();
    return data?.pages.length === undefined || data.pages.length <= (pages?.length ?? 1);
  };

  const petUpdates = new PetSearchUpdates({ check: refreshPetResults });
  onDestroy(() => petUpdates.stop());

  const onPetAssignmentsUpdate = ({ assetIds }: { assetIds: string[] }) => {
    if (currentPetId) {
      const isOpen = assetViewerManager.isViewing && assetIds.includes(assetViewerManager.asset?.id ?? '');
      petUpdates.add(assetIds, { immediate: isOpen });
    }
  };

  const onAssetsDelete = (assetIds: string[]) => {
    if (currentPetId) {
      petUpdates.remember(assetIds);
    }
  };

  const onAssetsArchive = (assetIds: string[]) => {
    if (!terms.visibility || terms.visibility === AssetVisibility.Timeline) {
      removeResults(assetIds);
    }
  };

  // TODO: add back in opposite case
  const onAssetsUnarchive = (assets: TimelineAsset[]) => {
    if (terms.visibility === AssetVisibility.Archive) {
      removeResults(assets.map(({ id }) => id));
    }
  };

  function getObjectKeys<T extends object>(obj: T): (keyof T)[] {
    return Object.keys(obj) as (keyof T)[];
  }

  function removeFilter(key: keyof SearchTerms) {
    delete terms[key];
    assetMultiSelectManager.clear();
    void goto(Route.search(terms));
    searchManager.setQuery(terms);
  }

  onMount(() => searchManager.setQuery(terms));
</script>

<svelte:window bind:scrollY />
<OnEvents
  {onAlbumAddAssets}
  {onAssetsArchive}
  {onAssetsDelete}
  {onAssetsUnarchive}
  {onAssetsUpdate}
  {onPetAssignmentsUpdate}
/>

{#if searchTermKeys.length > 0}
  <section id="search-chips" class="mx-auto mt-24 w-full max-w-7xl px-4 sm:px-8 lg:px-12">
    <div class="flex w-full flex-wrap place-content-center place-items-center gap-2.5 sm:gap-3">
      {#each searchTermKeys as searchKey (searchKey)}
        {const value = $derived(terms[searchKey])}
        <div
          class="inline-flex max-w-full items-center rounded-full bg-primary/10 py-1 ps-1 pe-1 text-xs text-primary ring-1 ring-primary/15 transition-shadow hover:ring-primary/25 dark:bg-immich-dark-primary/15 dark:text-immich-dark-primary dark:ring-immich-dark-primary/20 dark:hover:ring-immich-dark-primary/30"
        >
          <span
            class="shrink-0 rounded-full bg-primary px-3 py-1.5 font-medium text-light dark:bg-immich-dark-primary dark:text-immich-dark-gray"
          >
            {getHumanReadableSearchKey(searchKey as keyof SearchTerms)}
          </span>

          {#if value !== true}
            <span class="max-w-[min(36rem,55vw)] min-w-0 truncate px-3 py-1.5 text-immich-fg dark:text-immich-dark-fg">
              {#if (searchKey === 'takenAfter' || searchKey === 'takenBefore') && typeof value === 'string'}
                {getHumanReadableDate(value)}
              {:else if searchKey === 'personIds' && Array.isArray(value)}
                {#await getPersonName(value) then personName}
                  {personName}
                {/await}
              {:else if searchKey === 'petIds' && Array.isArray(value)}
                {#await getPetNames(value) then petNames}
                  {petNames}
                {/await}
              {:else if searchKey === 'tagIds' && (Array.isArray(value) || value === null)}
                {#await getTagNames(value) then tagNames}
                  {tagNames}
                {/await}
              {:else if searchKey === 'rating'}
                {$t('rating_count', { values: { count: value ?? 0 } })}
              {:else if value === null || value === ''}
                {$t('unknown')}
              {:else}
                {value}
              {/if}
            </span>
          {/if}

          <button
            type="button"
            class="ms-0.5 flex size-7 shrink-0 items-center justify-center rounded-full text-primary outline-offset-2 outline-immich-primary transition-colors hover:bg-primary/15 focus-visible:outline-2 dark:text-immich-dark-primary dark:outline-immich-dark-primary dark:hover:bg-immich-dark-primary/20"
            aria-label={$t('remove_filter')}
            title={$t('remove_filter')}
            onclick={() => removeFilter(searchKey)}
          >
            <Icon icon={mdiClose} size="14" />
          </button>
        </div>
      {/each}
    </div>
  </section>
{/if}

{#if currentPetId}
  {#key `${currentPetId}:${petRevision}`}
    <PetSearchHeader petId={currentPetId} petPromise={getPetDetails(currentPetId)} />
  {/key}
{/if}

<section
  class={['m-4 mb-12 max-h-screen bg-immich-bg dark:bg-immich-dark-bg', searchTermKeys.length === 0 && 'mt-24']}
  bind:clientHeight={viewport.height}
  bind:clientWidth={viewport.width}
  bind:this={searchResultsElement}
>
  <section id="search-content">
    {#if searchResultAssets.length > 0}
      <GalleryViewer
        assets={searchResultAssets}
        assetInteraction={assetMultiSelectManager}
        onEndReached={loadNextPage}
        showArchiveIcon={true}
        {viewport}
        onReload={reloadResults}
        onAssetChange={replaceResult}
        onAssetRemove={(id) => removeResults([id])}
        slidingWindowOffset={searchResultsElement.offsetTop}
      >
        {#snippet customThumbnailLayout(asset: AssetResponseDto, selected: boolean)}
          {#if currentPetId && !assetViewerManager.isViewing}
            <PetSearchThumbnailOverlay
              assetId={asset.id}
              petId={currentPetId}
              isVideo={asset.type === AssetTypeEnum.Video}
              {selected}
            />
          {/if}
        {/snippet}
      </GalleryViewer>
    {:else if !resultsQuery.isLoading}
      <div class="flex min-h-[calc(66vh-11rem)] w-full place-content-center items-center dark:text-white">
        <div class="flex flex-col content-center items-center text-center">
          <Icon icon={mdiImageOffOutline} size="3.5em" />
          <p class="mt-5 text-3xl font-medium">{$t('no_results')}</p>
          <p class="text-base font-normal">{$t('no_results_description')}</p>
        </div>
      </div>
    {/if}

    {#if resultsQuery.isLoading || resultsQuery.isFetchingNextPage}
      <div class="flex items-center justify-center py-16">
        <LoadingSpinner size="giant" />
      </div>
    {/if}
  </section>

  <section>
    {#if assetMultiSelectManager.selectionActive}
      <div class="fixed inset-s-0 top-0 z-2 w-full">
        <AssetSelectControlBar>
          {const Actions = $derived(getAssetBulkActions($t))}
          <CommandPaletteDefaultProvider name={$t('assets')} actions={Object.values(Actions)} />

          <ActionButton action={Actions.CreateSharedLink} />
          {#if currentPetId}
            <IconButton
              shape="round"
              color="secondary"
              variant="ghost"
              aria-label={$t('reassign_pet_photos')}
              title={$t('reassign_pet_photos')}
              icon={mdiImageMove}
              onclick={handleReassignPet}
            />
            {#if assetMultiSelectManager.isAllUserOwned}
              <IconButton
                shape="round"
                color="secondary"
                variant="ghost"
                aria-label={$t('not_a_pet')}
                title={$t('not_a_pet')}
                icon={mdiPawOff}
                onclick={handleRejectPetAppearances}
              />
            {/if}
          {/if}
          <IconButton
            shape="round"
            color="secondary"
            variant="ghost"
            aria-label={$t('select_all')}
            icon={mdiSelectAll}
            onclick={handleSelectAll}
          />
          <ActionButton action={Actions.AddToAlbum} />
          {#if assetMultiSelectManager.isAllUserOwned}
            <ActionButton action={Actions.Favorite} />
            <ActionButton action={Actions.Unfavorite} />

            <ButtonContextMenu icon={mdiDotsVertical} title={$t('menu')}>
              <ActionMenuItem action={Actions.AddToAlbum} />
              <DownloadAction menuItem />
              <ActionMenuItem action={Actions.ChangeDate} />
              <ActionMenuItem action={Actions.ChangeDescription} />
              <ActionMenuItem action={Actions.ChangeLocation} />
              <ActionMenuItem action={Actions.Archive} />
              <ActionMenuItem action={Actions.Unarchive} />
              <SetVisibilityAction menuItem onVisibilitySet={handleSetVisibility} />
              <ActionMenuItem action={Actions.Tag} />

              <DeleteAssetsAction menuItem onAssetDelete={removeResults} onUndoDelete={reloadResults} />

              <hr />
              <ActionMenuItem action={Actions.RegenerateThumbnailJob} />
              <ActionMenuItem action={Actions.RefreshMetadataJob} />
              <ActionMenuItem action={Actions.TranscodeVideoJob} />
            </ButtonContextMenu>
          {:else}
            <DownloadAction />
          {/if}
        </AssetSelectControlBar>
      </div>
    {:else}
      <div class="fixed inset-s-0 top-0 z-2 w-full">
        <ControlAppBar onClose={() => goto(previousRoute)} backIcon={mdiArrowLeft}>
          <div class="mx-auto w-full max-w-2xl pe-2">
            <SearchBar grayTheme={false} />
          </div>
        </ControlAppBar>
      </div>
    {/if}
  </section>
</section>
