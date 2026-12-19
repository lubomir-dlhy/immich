<script lang="ts">
  import ImageThumbnail from '#lib/components/assets/thumbnail/ImageThumbnail.svelte';
  import PersonIndicator from '#lib/components/faces-page/PersonIndicator.svelte';
  import UserPageLayout from '#lib/components/layouts/UserPageLayout.svelte';
  import MemoryCard from '#lib/components/memories/MemoryCard.svelte';
  import ScreenshotReviewCard from '#lib/components/screenshots/ScreenshotReviewCard.svelte';
  import EmptyPlaceholder from '#lib/components/shared-components/EmptyPlaceholder.svelte';
  import SingleGridRow from '#lib/components/shared-components/SingleGridRow.svelte';
  import Portal from '#lib/elements/Portal.svelte';
  import { assetViewerManager } from '#lib/managers/asset-viewer-manager.svelte.ts';
  import { authManager } from '#lib/managers/auth-manager.svelte.ts';
  import { getAssetInfoQuery } from '#lib/queries/asset.query.ts';
  import { createPreloadedQuery, createQuery, queryClient } from '#lib/queries/client.ts';
  import { getUserConfigQuery } from '#lib/queries/config-user.query.ts';
  import { getAllPeopleQuery } from '#lib/queries/person.query.ts';
  import { getScreenshotsForReviewQuery, screenshotReviewCount } from '#lib/queries/screenshot.query.ts';
  import { getExploreDataQuery } from '#lib/queries/search.query.ts';
  import { Route } from '#lib/route.ts';
  import { getAssetMediaUrl, getPeopleThumbnailUrl, memoryLaneTitle } from '#lib/utils.ts';
  import { getAltText } from '#lib/utils/thumbnail-util.ts';
  import { toTimelineAsset } from '#lib/utils/timeline-util.ts';
  import { AssetMediaSize, ScreenshotState } from '@immich/sdk';
  import { Icon, ImageCarousel } from '@immich/ui';
  import { mdiPaw } from '@mdi/js';
  import { t } from 'svelte-i18n';
  import type { PageData } from './$types';

  interface Props {
    data: PageData;
  }

  let { data }: Props = $props();

  const queries = {
    explore: createPreloadedQuery(getExploreDataQuery),
    people: createPreloadedQuery(() => getAllPeopleQuery({ withHidden: false })),
    config: createPreloadedQuery(getUserConfigQuery),
  };
  const screenshotsQuery = createQuery(() => ({
    ...getScreenshotsForReviewQuery(screenshotReviewCount),
    enabled: queries.config.data.screenshotAnalysis.enabled,
  }));
  const screenshotsToRevisit = $derived(
    (screenshotsQuery.data ?? []).filter(
      ({ state }) => state === ScreenshotState.Inbox || state === ScreenshotState.Later,
    ),
  );
  const explore = $derived(queries.explore.data);

  const getFieldItems = (field: string) => {
    const targetField = explore.find((item) => item.fieldName === field);
    return targetField?.items || [];
  };

  let places = $derived(getFieldItems('exifInfo.city'));
  let recents = $derived(
    getFieldItems('createdAt').sort((a, b) => new Date(b.value).getTime() - new Date(a.value).getTime()),
  );
  const people = $derived(queries.people.data.people);
  const pets = $derived(data.pets);
  let memories = $derived(
    data.memories.map((memory) => ({
      id: memory.id,
      title: $memoryLaneTitle(memory),
      href: Route.viewMemory({ id: memory.id, assetId: memory.assets[0].id }),
      alt: $t('memory_lane_title', { values: { title: $getAltText(toTimelineAsset(memory.assets[0])) } }),
      src: getAssetMediaUrl({ id: memory.assets[0].id }),
      type: memory.type,
    })),
  );

  const hasPeople = $derived(queries.people.data.total > 0);

  const onViewAsset = async (id: string) => {
    const asset = await queryClient.query(getAssetInfoQuery({ ...authManager.params, id }));
    assetViewerManager.setAsset(asset);
  };

  const assetCursor = $derived({
    current: assetViewerManager.asset!,
  });
</script>

<UserPageLayout title={data.meta.title}>
  {#if hasPeople}
    <div class="mt-2 mb-6">
      <div class="flex justify-between">
        <p class="mb-4 font-medium dark:text-immich-dark-fg">{$t('people')}</p>
        <a
          href={Route.people()}
          class="pe-4 text-sm font-medium hover:text-immich-primary dark:text-immich-dark-fg dark:hover:text-immich-dark-primary"
          draggable="false"
        >
          {$t('view_all')}
        </a>
      </div>
      <SingleGridRow class="grid grid-flow-col grid-auto-fill-20 gap-x-4 md:grid-auto-fill-28">
        {#snippet children({ itemCount })}
          {#each people.slice(0, itemCount) as person (person.id)}
            <a href={Route.viewPerson(person)} class="text-center">
              <div class="@container relative">
                <ImageThumbnail
                  circle
                  shadow
                  url={getPeopleThumbnailUrl(person)}
                  altText={person.name}
                  widthStyle="100%"
                />
                <PersonIndicator {person} />
              </div>
              <p class="mt-2 text-sm font-medium text-ellipsis dark:text-white">{person.name}</p>
            </a>
          {/each}
        {/snippet}
      </SingleGridRow>
    </div>
  {/if}

  {#if pets.length > 0}
    <div class="mt-2 mb-6">
      <div class="flex justify-between">
        <p class="mb-4 font-medium dark:text-immich-dark-fg">{$t('pets')}</p>
        <a
          href={Route.pets()}
          class="pe-4 text-sm font-medium hover:text-immich-primary dark:text-immich-dark-fg dark:hover:text-immich-dark-primary"
          draggable="false"
        >
          {$t('view_all')}
        </a>
      </div>
      <SingleGridRow class="grid grid-flow-col grid-auto-fill-20 gap-x-4 md:grid-auto-fill-28">
        {#snippet children({ itemCount })}
          {#each pets.slice(0, itemCount) as pet (pet.id)}
            <a href={Route.search({ petIds: [pet.id] })} class="relative text-center">
              <div
                class="aspect-square overflow-hidden rounded-full bg-gray-100 shadow-md ring-1 ring-black/5 dark:bg-gray-800"
              >
                {#if pet.featureAssetId && pet.imageWidth && pet.imageHeight && pet.boundingBoxX1 !== undefined && pet.boundingBoxY1 !== undefined && pet.boundingBoxX2 !== undefined && pet.boundingBoxY2 !== undefined}
                  <svg
                    class="size-full"
                    viewBox={`${pet.boundingBoxX1} ${pet.boundingBoxY1} ${Math.max(1, pet.boundingBoxX2 - pet.boundingBoxX1)} ${Math.max(1, pet.boundingBoxY2 - pet.boundingBoxY1)}`}
                    role="img"
                    aria-label={pet.name || $t('unrecognized_pet')}
                  >
                    <image
                      href={getAssetMediaUrl({ id: pet.featureAssetId, size: AssetMediaSize.Preview })}
                      width={pet.imageWidth}
                      height={pet.imageHeight}
                      preserveAspectRatio="xMidYMid slice"
                    />
                  </svg>
                {:else}
                  <div class="flex size-full items-center justify-center">
                    <Icon icon={mdiPaw} size="40" class="text-gray-400" />
                  </div>
                {/if}
              </div>
              <p class="mt-2 truncate text-sm font-medium dark:text-white">
                {pet.name || $t('unrecognized_pet')}
              </p>
              <p class="text-xs text-gray-500 dark:text-gray-400">
                {$t('items_count', { values: { count: pet.assetCount ?? 0 } })}
              </p>
            </a>
          {/each}
        {/snippet}
      </SingleGridRow>
    </div>
  {/if}

  {#if screenshotsToRevisit.length > 0}
    <section class="mt-2 mb-6" aria-labelledby="explore-screenshots-heading" data-testid="explore-screenshots">
      <div class="flex justify-between">
        <h2 id="explore-screenshots-heading" class="mb-4 font-medium dark:text-immich-dark-fg">{$t('to_revisit')}</h2>
        <a
          href={Route.screenshots()}
          class="pe-4 text-sm font-medium hover:text-immich-primary dark:text-immich-dark-fg dark:hover:text-immich-dark-primary"
          draggable="false"
        >
          {$t('view_all')}
        </a>
      </div>
      <div class="grid grid-cols-1 gap-3 md:grid-cols-2 2xl:grid-cols-3">
        {#each screenshotsToRevisit as screenshot (screenshot.assetId)}
          <ScreenshotReviewCard {screenshot} onOpen={onViewAsset} />
        {/each}
      </div>
    </section>
  {/if}

  {#if places.length > 0}
    <div class="mt-2 mb-6">
      <div class="flex justify-between">
        <p class="mb-4 font-medium dark:text-immich-dark-fg">{$t('places')}</p>
        <a
          href={Route.places()}
          class="pe-4 text-sm font-medium hover:text-immich-primary dark:text-immich-dark-fg dark:hover:text-immich-dark-primary"
          draggable="false"
        >
          {$t('view_all')}
        </a>
      </div>
      <SingleGridRow class="grid grid-flow-col grid-auto-fill-28 gap-x-4 md:grid-auto-fill-36">
        {#snippet children({ itemCount })}
          {#each places.slice(0, itemCount) as item (item.data.id)}
            <a class="relative" href={Route.search({ city: item.value })} draggable="false">
              <div class="flex justify-center overflow-hidden rounded-xl brightness-75 filter">
                <img
                  src={getAssetMediaUrl({ id: item.data.id, size: AssetMediaSize.Thumbnail })}
                  alt={item.value}
                  class="aspect-square w-full object-cover"
                />
              </div>
              <span
                class="absolute bottom-2 w-full px-1 text-center text-sm font-medium text-ellipsis text-white capitalize backdrop-blur-[1px] hover:cursor-pointer"
              >
                {item.value}
              </span>
            </a>
          {/each}
        {/snippet}
      </SingleGridRow>
    </div>
  {/if}

  {#if memories.length > 0}
    <div class="mt-2 mb-6">
      <div class="flex justify-between">
        <p class="mb-4 font-medium dark:text-immich-dark-fg">{$t('memories')}</p>
        <a
          href={Route.memories()}
          class="pe-4 text-sm font-medium hover:text-immich-primary dark:text-immich-dark-fg dark:hover:text-immich-dark-primary"
          draggable="false"
        >
          {$t('view_all')}
        </a>
      </div>
      <ImageCarousel items={memories}>
        {#snippet child(item)}
          <MemoryCard {item} />
        {/snippet}
      </ImageCarousel>
    </div>
  {/if}

  {#if recents.length > 0}
    <div class="mt-2 mb-6">
      <div class="flex justify-between">
        <p class="mb-4 font-medium dark:text-immich-dark-fg">{$t('recently_added')}</p>
        <a
          href={Route.recentlyAdded()}
          class="pe-4 text-sm font-medium hover:text-immich-primary dark:text-immich-dark-fg dark:hover:text-immich-dark-primary"
          draggable="false"
        >
          {$t('view_all')}
        </a>
      </div>
      <div class="flex h-24 max-w-fit flex-wrap gap-x-1 overflow-hidden md:h-42">
        {#each recents as item (item.data.id)}
          <button
            type="button"
            class="relative h-full flex-auto"
            onclick={() => onViewAsset(item.data.id)}
            draggable="false"
          >
            <img
              src={getAssetMediaUrl({ id: item.data.id, size: AssetMediaSize.Thumbnail })}
              alt={$getAltText(toTimelineAsset(item.data))}
              class="size-full min-w-max rounded-xl object-cover"
            />
          </button>
        {/each}
      </div>
    </div>
  {/if}

  {#if !hasPeople && places.length === 0 && recents.length === 0}
    <EmptyPlaceholder text={$t('no_explore_results_message')} class="mx-auto mt-10" />
  {/if}
</UserPageLayout>

{#if assetViewerManager.isViewing}
  {#await import('#lib/components/asset-viewer/AssetViewer.svelte') then { default: AssetViewer }}
    <Portal target="body">
      <AssetViewer
        cursor={assetCursor}
        showNavigation={false}
        onClose={() => assetViewerManager.showAssetViewer(false)}
      />
    </Portal>
  {/await}
{/if}
