<script lang="ts">
  import UserPageLayout from '#lib/components/layouts/UserPageLayout.svelte';
  import PetThumbnail from '#lib/components/pets/PetThumbnail.svelte';
  import { Route } from '#lib/route.ts';
  import type { PetClusterPointDto } from '@immich/sdk';
  import { IconButton, Input } from '@immich/ui';
  import {
    mdiClose,
    mdiEye,
    mdiEyeOff,
    mdiFitToScreenOutline,
    mdiMagnify,
    mdiMinus,
    mdiPawOutline,
    mdiPlus,
  } from '@mdi/js';
  import { select } from 'd3-selection';
  import { zoom, zoomIdentity, type ZoomBehavior, type ZoomTransform } from 'd3-zoom';
  import { onMount } from 'svelte';
  import { t } from 'svelte-i18n';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import type { PageData } from './$types';

  interface Props {
    data: PageData;
  }

  let { data }: Props = $props();
  const width = 1200;
  const height = 760;
  const padding = 90;
  const radius = (count = 0) => Math.min(25, 11 + Math.sqrt(Math.max(1, count)) * 2.2);
  let svgElement = $state<SVGSVGElement>();
  let zoomBehavior: ZoomBehavior<SVGSVGElement, unknown>;
  let plotTransform = $state('translate(0,0) scale(1)');
  let zoomScale = $state(1);
  const filter = $derived({
    q: page.url.searchParams.get('q') ?? undefined,
    species: page.url.searchParams.get('species') ?? undefined,
    hidden: page.url.searchParams.get('hidden') === 'true' || undefined,
    pet: page.url.searchParams.get('pet') ?? undefined,
  });
  const selectedId = $derived(filter.pet);
  const species = $derived(filter.species);
  const showHidden = $derived(!!filter.hidden);
  const search = $derived(filter.q ?? '');
  let searchText = $state(page.url.searchParams.get('q') ?? '');
  let viewportWidth = $state(1200);

  const points = $derived(
    data.clusterMap.points.filter(
      (point) =>
        (showHidden || !point.isHidden) &&
        (!species || point.species === species) &&
        (!search || (point.name || $t('unrecognized_pet')).toLocaleLowerCase().includes(search.toLocaleLowerCase())),
    ),
  );
  const pointById = $derived(new Map(data.clusterMap.points.map((point) => [point.id, point])));
  const visiblePointIds = $derived(new Set(points.map(({ id }) => id)));
  const selected = $derived(visiblePointIds.has(selectedId ?? '') ? pointById.get(selectedId ?? '') : undefined);
  const selectedNeighbors = $derived(
    selected?.neighbors
      .map(({ petId, distance }) => ({ point: pointById.get(petId), distance }))
      .filter(
        (neighbor): neighbor is { point: PetClusterPointDto; distance: number } =>
          !!neighbor.point && visiblePointIds.has(neighbor.point.id),
      ) ?? [],
  );
  const renderedPoints = $derived(selected ? [selected, ...selectedNeighbors.map(({ point }) => point)] : points);
  // Keep the map readable while zooming: geometry expands, but visual markers
  // become slightly smaller instead of being magnified with the plot.
  const semanticScale = $derived(Math.pow(zoomScale, -1.15));
  const mapViewBox = $derived(selected && viewportWidth < 640 ? '300 70 600 620' : `0 0 ${width} ${height}`);
  const focusMaxDistance = $derived(
    Math.max(data.clusterMap.recognitionThreshold, ...selectedNeighbors.map(({ distance }) => distance)),
  );
  const focusRadius = 265;
  const focusInnerRadius = $derived(
    selected
      ? radius(selected.assetCount) +
          Math.max(0, ...selectedNeighbors.map(({ point }) => radius(point.assetCount))) +
          18
      : 0,
  );
  const focusDistanceRadius = (distance: number) =>
    focusInnerRadius + (distance / focusMaxDistance) * (focusRadius - focusInnerRadius);
  const overviewPositions = $derived.by(() => {
    const positions: Record<string, { x: number; y: number }> = Object.fromEntries(
      points.map((point) => [
        point.id,
        {
          x: padding + ((point.x + 1) / 2) * (width - padding * 2),
          y: padding + ((point.y + 1) / 2) * (height - padding * 2),
        },
      ]),
    );

    for (let iteration = 0; iteration < 60; iteration++) {
      for (const [index, left] of points.entries()) {
        for (let candidateIndex = index + 1; candidateIndex < points.length; candidateIndex++) {
          const right = points[candidateIndex];
          const leftPosition = positions[left.id];
          const rightPosition = positions[right.id];
          let deltaX = rightPosition.x - leftPosition.x;
          let deltaY = rightPosition.y - leftPosition.y;
          let distance = Math.hypot(deltaX, deltaY);
          const minimumDistance = radius(left.assetCount) + radius(right.assetCount) + 16;
          if (distance >= minimumDistance) {
            continue;
          }
          if (distance < 0.001) {
            const angle = ((index + 1) * (candidateIndex + 1) * 1.618) % (Math.PI * 2);
            deltaX = Math.cos(angle);
            deltaY = Math.sin(angle);
            distance = 1;
          }
          const adjustment = (minimumDistance - distance) / 2;
          const unitX = deltaX / distance;
          const unitY = deltaY / distance;
          leftPosition.x -= unitX * adjustment;
          leftPosition.y -= unitY * adjustment;
          rightPosition.x += unitX * adjustment;
          rightPosition.y += unitY * adjustment;
        }
      }
      for (const point of points) {
        const pointRadius = radius(point.assetCount) + 8;
        positions[point.id].x = Math.max(pointRadius, Math.min(width - pointRadius, positions[point.id].x));
        positions[point.id].y = Math.max(pointRadius, Math.min(height - pointRadius, positions[point.id].y));
      }
    }

    return positions;
  });
  const toX = (x: number) => padding + ((x + 1) / 2) * (width - padding * 2);
  const toY = (y: number) => padding + ((y + 1) / 2) * (height - padding * 2);
  const focusPositions = $derived.by(() => {
    const positions: Record<string, { x: number; y: number }> = {};
    if (!selected) {
      return positions;
    }

    const center = { x: width / 2, y: height / 2 };
    const selectedOverviewPosition = overviewPositions[selected.id] ?? {
      x: toX(selected.x),
      y: toY(selected.y),
    };
    const anchors: Record<string, { angle: number; radius: number }> = {};
    positions[selected.id] = center;

    for (const [index, neighbor] of selectedNeighbors.entries()) {
      const overviewPosition = overviewPositions[neighbor.point.id] ?? {
        x: toX(neighbor.point.x),
        y: toY(neighbor.point.y),
      };
      const deltaX = overviewPosition.x - selectedOverviewPosition.x;
      const deltaY = overviewPosition.y - selectedOverviewPosition.y;
      const angle =
        Math.hypot(deltaX, deltaY) > 0.001
          ? Math.atan2(deltaY, deltaX)
          : -Math.PI / 2 + (index * Math.PI * 2) / Math.max(1, selectedNeighbors.length);
      const radialDistance = focusDistanceRadius(neighbor.distance);
      anchors[neighbor.point.id] = { angle, radius: radialDistance };
      positions[neighbor.point.id] = {
        x: center.x + Math.cos(angle) * radialDistance,
        y: center.y + Math.sin(angle) * radialDistance,
      };
    }

    // Resolve thumbnail collisions tangentially. Reprojecting each point onto
    // its exact distance radius after every adjustment preserves the metric;
    // the weak anchor pull keeps its bearing close to the global projection.
    for (let iteration = 0; iteration < 80; iteration++) {
      for (const [index, left] of selectedNeighbors.entries()) {
        for (let candidateIndex = index + 1; candidateIndex < selectedNeighbors.length; candidateIndex++) {
          const right = selectedNeighbors[candidateIndex];
          const leftPosition = positions[left.point.id];
          const rightPosition = positions[right.point.id];
          let deltaX = rightPosition.x - leftPosition.x;
          let deltaY = rightPosition.y - leftPosition.y;
          let distance = Math.hypot(deltaX, deltaY);
          const minimumDistance = radius(left.point.assetCount) + radius(right.point.assetCount) + 18;
          if (distance >= minimumDistance) {
            continue;
          }
          if (distance < 0.001) {
            const fallbackAngle = ((index + 1) * (candidateIndex + 1) * 1.618) % (Math.PI * 2);
            deltaX = Math.cos(fallbackAngle);
            deltaY = Math.sin(fallbackAngle);
            distance = 1;
          }
          const adjustment = (minimumDistance - distance) / 2;
          const unitX = deltaX / distance;
          const unitY = deltaY / distance;
          leftPosition.x -= unitX * adjustment;
          leftPosition.y -= unitY * adjustment;
          rightPosition.x += unitX * adjustment;
          rightPosition.y += unitY * adjustment;
        }
      }

      for (const neighbor of selectedNeighbors) {
        const position = positions[neighbor.point.id];
        const anchor = anchors[neighbor.point.id];
        const adjustedAngle = Math.atan2(position.y - center.y, position.x - center.x);
        const angleDelta = Math.atan2(Math.sin(anchor.angle - adjustedAngle), Math.cos(anchor.angle - adjustedAngle));
        const anchoredAngle = adjustedAngle + angleDelta * 0.035;
        position.x = center.x + Math.cos(anchoredAngle) * anchor.radius;
        position.y = center.y + Math.sin(anchoredAngle) * anchor.radius;
      }
    }

    return positions;
  });
  const positionFor = (point: PetClusterPointDto) =>
    focusPositions[point.id] ?? overviewPositions[point.id] ?? { x: toX(point.x), y: toY(point.y) };
  const hasHiddenPets = $derived(data.clusterMap.points.some(({ isHidden }) => isHidden));
  const isClose = (distance: number) => distance <= data.clusterMap.recognitionThreshold;

  const resetZoom = () => {
    if (svgElement && zoomBehavior) {
      select(svgElement).call(zoomBehavior.transform, zoomIdentity);
    }
  };

  const zoomBy = (factor: number) => {
    if (svgElement && zoomBehavior) {
      select(svgElement).call(zoomBehavior.scaleBy, factor);
    }
  };

  const applyFilter = (changes: Partial<typeof filter>) =>
    goto(Route.petClusters({ ...filter, ...changes }), { replace: true, reset: false });

  const selectPet = (id?: string) => {
    void applyFilter({ pet: id });
    resetZoom();
  };

  onMount(() => {
    if (!svgElement) {
      return;
    }
    zoomBehavior = zoom<SVGSVGElement, unknown>()
      .scaleExtent([0.7, 8])
      .touchable(() => true)
      .clickDistance(8)
      .on('zoom', ({ transform }: { transform: ZoomTransform }) => {
        plotTransform = transform.toString();
        zoomScale = transform.k;
      });
    select(svgElement).call(zoomBehavior);
  });
</script>

<svelte:window bind:innerWidth={viewportWidth} />

<UserPageLayout
  title={$t('pet_similarity_map')}
  scrollbar={false}
  actions={[{ title: $t('pets'), icon: mdiPawOutline, onAction: () => goto(Route.pets()) }]}
>
  <div class="flex h-full flex-col gap-2 text-dark lg:flex-row">
    <section class="relative min-h-0 grow overflow-hidden rounded-2xl border border-light-200 bg-light">
      <div class="absolute top-3 left-3 z-10 flex flex-wrap items-center gap-2">
        <div class="w-56">
          <Input
            bind:value={searchText}
            oninput={() => applyFilter({ q: searchText || undefined })}
            type="search"
            shape="round"
            size="small"
            leadingIcon={mdiMagnify}
            placeholder={$t('search_pets')}
            aria-label={$t('search_pets')}
          />
        </div>
        <div class="flex rounded-full bg-subtle p-1" role="group" aria-label={$t('pet_category')}>
          {#each [{ label: $t('all') }, { label: $t('pet_category_dog'), value: 'dog' }, { label: $t('pet_category_cat'), value: 'cat' }] as option (option.label)}
            <button
              type="button"
              class={[
                'rounded-full px-3 py-1 text-sm font-medium outline-none focus-visible:ring-2 focus-visible:ring-primary',
                species === option.value ? 'bg-light text-primary' : 'text-light-600 hover:text-dark',
              ]}
              aria-pressed={species === option.value}
              onclick={() => applyFilter({ species: option.value })}
            >
              {option.label}
            </button>
          {/each}
        </div>
        {#if hasHiddenPets}
          <IconButton
            icon={showHidden ? mdiEyeOff : mdiEye}
            shape="round"
            variant="ghost"
            color="secondary"
            aria-label={showHidden ? $t('hide_hidden_pets') : $t('show_hidden_pets')}
            onclick={() => applyFilter({ hidden: showHidden ? undefined : true })}
          />
        {/if}
      </div>

      <div class="absolute inset-e-3 bottom-3 z-10 flex flex-col rounded-full border border-light-200 bg-light">
        <IconButton
          icon={mdiPlus}
          shape="round"
          variant="ghost"
          color="secondary"
          aria-label={$t('zoom_in')}
          onclick={() => zoomBy(1.5)}
        />
        <IconButton
          icon={mdiMinus}
          shape="round"
          variant="ghost"
          color="secondary"
          aria-label={$t('zoom_out')}
          onclick={() => zoomBy(1 / 1.5)}
        />
        <IconButton
          icon={mdiFitToScreenOutline}
          shape="round"
          variant="ghost"
          color="secondary"
          aria-label={$t('reset_view')}
          onclick={resetZoom}
        />
      </div>

      <svg
        bind:this={svgElement}
        viewBox={mapViewBox}
        class="size-full cursor-grab touch-none active:cursor-grabbing"
        aria-label={$t('pet_similarity_map')}
      >
        <g transform={plotTransform}>
          {#if selected}
            <circle
              cx={width / 2}
              cy={height / 2}
              r={focusDistanceRadius(data.clusterMap.recognitionThreshold)}
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              stroke-dasharray="8 8"
              opacity="0.4"
              vector-effect="non-scaling-stroke"
            />
            {#each selectedNeighbors as neighbor (neighbor.point.id)}
              {const neighborPosition = $derived(positionFor(neighbor.point))}
              <line
                x1={width / 2}
                y1={height / 2}
                x2={neighborPosition.x}
                y2={neighborPosition.y}
                class={isClose(neighbor.distance) ? 'stroke-primary' : 'stroke-light-400'}
                stroke-width={isClose(neighbor.distance) ? 3 : 1.5}
                stroke-dasharray={isClose(neighbor.distance) ? undefined : '6 7'}
                vector-effect="non-scaling-stroke"
              />
            {/each}
          {/if}

          {#each renderedPoints as point (point.id)}
            {const isSelected = $derived(point.id === selectedId)}
            {const position = $derived(positionFor(point))}
            {const nodeRadius = $derived(radius(point.assetCount) + (isSelected ? 5 : 1))}
            <g
              transform={`translate(${position.x},${position.y}) scale(${semanticScale})`}
              class="group cursor-pointer outline-none"
              role="button"
              tabindex="0"
              aria-label={`${point.name || $t('unrecognized_pet')}, ${$t('items_count', {
                values: { count: point.assetCount ?? 0 },
              })}`}
              onclick={() => selectPet(point.id)}
              onkeydown={(event) => event.key === 'Enter' && selectPet(point.id)}
            >
              <title>{point.name || $t('unrecognized_pet')}</title>
              <circle
                r={nodeRadius + 4}
                class={isSelected
                  ? 'fill-primary'
                  : 'fill-light-300 group-hover:fill-primary group-focus-visible:fill-primary'}
              />
              <foreignObject
                x={-nodeRadius}
                y={-nodeRadius}
                width={nodeRadius * 2}
                height={nodeRadius * 2}
                class="pointer-events-none overflow-hidden rounded-full"
              >
                <PetThumbnail pet={point} class="size-full rounded-full" />
              </foreignObject>
              {#if point.name || isSelected}
                <text
                  y={radius(point.assetCount) + 22}
                  text-anchor="middle"
                  class="pointer-events-none fill-current text-[13px] font-medium"
                >
                  {point.name || $t('unrecognized_pet')}
                </text>
              {/if}
            </g>
          {/each}
        </g>
      </svg>
    </section>

    {#if selected}
      <aside class="h-2/5 shrink-0 immich-scrollbar overflow-y-auto p-3 lg:h-full lg:w-80" aria-label={$t('details')}>
        <div class="flex items-center gap-3">
          <PetThumbnail pet={selected} class="size-12 shrink-0 rounded-full" />
          <a
            href={Route.viewPet(selected, { previousRoute: Route.petClusters(filter) })}
            class="min-w-0 grow truncate font-medium text-primary hover:underline"
          >
            {selected.name || $t('unrecognized_pet')}
          </a>
          <IconButton
            icon={mdiClose}
            shape="round"
            variant="ghost"
            color="secondary"
            aria-label={$t('close')}
            onclick={() => selectPet()}
          />
        </div>

        {#if selectedNeighbors.length > 0}
          <h2 class="mt-5 px-2 text-sm font-medium">{$t('nearest_pets')}</h2>
          <ul class="mt-1">
            {#each selectedNeighbors as { point, distance } (point.id)}
              <li>
                <button
                  type="button"
                  class="flex w-full items-center gap-2 rounded-lg p-2 text-start text-sm outline-none hover:bg-subtle focus-visible:ring-2 focus-visible:ring-primary"
                  onclick={() => selectPet(point.id)}
                >
                  <PetThumbnail pet={point} class="size-9 shrink-0 rounded-full" />
                  <span class="min-w-0 grow truncate">{point.name || $t('unrecognized_pet')}</span>
                  <span class={['tabular-nums', isClose(distance) ? 'font-medium text-primary' : 'text-light-600']}>
                    {distance.toFixed(3)}
                  </span>
                </button>
              </li>
            {/each}
          </ul>
          <p class="mt-2 px-2 text-xs text-light-600">
            {$t('pet_map_distance_hint', {
              values: { threshold: data.clusterMap.recognitionThreshold.toFixed(3) },
            })}
          </p>
        {/if}
      </aside>
    {/if}
  </div>
</UserPageLayout>
