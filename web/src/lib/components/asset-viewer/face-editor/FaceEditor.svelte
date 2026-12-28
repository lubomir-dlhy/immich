<script lang="ts">
  import ImageThumbnail from '#lib/components/assets/thumbnail/ImageThumbnail.svelte';
  import PetThumbnail from '#lib/components/pets/PetThumbnail.svelte';
  import { assetViewerManager } from '#lib/managers/asset-viewer-manager.svelte.ts';
  import { eventManager } from '#lib/managers/event-manager.svelte.ts';
  import CreateFaceModal from '#lib/modals/CreateFaceModal.svelte';
  import { createQuery, executeMutation } from '#lib/queries/client.ts';
  import { createFaceMutation } from '#lib/queries/face.query.ts';
  import { getAllPeopleQuery } from '#lib/queries/person.query.ts';
  import { petManager } from '#lib/stores/pet.svelte.ts';
  import { getPeopleThumbnailUrl } from '#lib/utils.ts';
  import { getNaturalSize, scaleToFit } from '#lib/utils/container-utils.ts';
  import { handleError } from '#lib/utils/handle-error.ts';
  import { normalizeSearchString } from '#lib/utils/string-utils.ts';
  import { Species, createAssetPet, getPets, type PersonResponseDto, type PetResponseDto } from '@immich/sdk';
  import { Button, Input, LoadingSpinner, modalManager, shortcut, toastManager } from '@immich/ui';
  import { Canvas, InteractiveFabricObject, Rect } from 'fabric';
  import { clamp } from 'lodash-es';
  import { onDestroy, onMount, tick } from 'svelte';
  import { t } from 'svelte-i18n';

  type Props = {
    htmlElement: HTMLImageElement | HTMLVideoElement;
    containerWidth: number;
    containerHeight: number;
    assetId: string;
    mode?: 'people' | 'pets';
  };

  let { htmlElement, containerWidth, containerHeight, assetId, mode = 'people' }: Props = $props();

  let canvasEl: HTMLCanvasElement | undefined = $state();
  let canvas: Canvas | undefined = $state();
  let faceRect: Rect | undefined = $state();
  let faceSelectorEl: HTMLDivElement | undefined = $state();
  let scrollableListEl: HTMLDivElement | undefined = $state();
  let searchInputEl: HTMLInputElement | null = $state(null);
  const query = createQuery(() => ({ ...getAllPeopleQuery({ page: 1, size: 1000, withHidden: false }), staleTime: 0 }));
  const candidates = $derived(query.data?.people ?? []);
  let petCandidates = $state<PetResponseDto[]>([]);
  let petStatus = $state<'loading' | 'ready' | 'failed'>('loading');

  let searchTerm = $state('');
  let faceBoxPosition = $state({ left: 0, top: 0, width: 0, height: 0 });

  let filteredCandidates = $derived(
    searchTerm
      ? candidates.filter((person) => normalizeSearchString(person.name).includes(normalizeSearchString(searchTerm)))
      : candidates,
  );
  let filteredPetCandidates = $derived(
    searchTerm
      ? petCandidates.filter((pet) =>
          normalizeSearchString(pet.name || pet.species).includes(normalizeSearchString(searchTerm)),
        )
      : petCandidates,
  );

  const configureControlStyle = () => {
    InteractiveFabricObject.ownDefaults = {
      ...InteractiveFabricObject.ownDefaults,
      cornerStyle: 'circle',
      cornerColor: 'rgb(153,166,251)',
      cornerSize: 10,
      padding: 8,
      transparentCorners: false,
      lockRotation: true,
      hasBorders: true,
    };
  };

  const setupCanvas = () => {
    if (!canvasEl || !htmlElement) {
      return;
    }

    canvas = new Canvas(canvasEl);
    configureControlStyle();

    // eslint-disable-next-line tscompat/tscompat
    faceRect = new Rect({
      fill: 'rgba(66,80,175,0.25)',
      stroke: 'rgb(66,80,175)',
      strokeWidth: 2,
      strokeUniform: true,
      width: 112,
      height: 112,
      objectCaching: true,
      rx: 8,
      ry: 8,
    });

    canvas.add(faceRect);
    canvas.setActiveObject(faceRect);
    setDefaultFaceRectanglePosition(faceRect);
  };

  onMount(async () => {
    setupCanvas();
    if (mode === 'pets') {
      await loadPets();
    }
    await tick();
    searchInputEl?.focus();
  });

  const loadPets = async () => {
    petStatus = 'loading';
    try {
      const pets = await getPets();
      petCandidates = pets.filter(({ isHidden }) => !isHidden);
      petStatus = 'ready';
    } catch (error) {
      petStatus = 'failed';
      handleError(error, $t('failed_to_load_pets'), { notify: false });
    }
  };

  const imageContentMetrics = $derived.by(() => {
    const natural = getNaturalSize(htmlElement);
    const container = { width: containerWidth, height: containerHeight };
    const { width: contentWidth, height: contentHeight } = scaleToFit(natural, container);
    return {
      contentWidth,
      contentHeight,
      offsetX: (containerWidth - contentWidth) / 2,
      offsetY: (containerHeight - contentHeight) / 2,
    };
  });

  let isRectMoved = false;

  const setDefaultFaceRectanglePosition = (faceRect: Rect) => {
    const { offsetX, offsetY, contentWidth, contentHeight } = imageContentMetrics;

    faceRect.set({
      top: offsetY + clamp((contentHeight - faceRect.height) / 2, 0, 200),
      left: offsetX + clamp((contentWidth - faceRect.width) / 2, 0, 200),
    });

    faceRect.setCoords();
    positionFaceSelector();
  };

  $effect(() => {
    if (!canvas) {
      return;
    }

    canvas.setDimensions({
      width: containerWidth,
      height: containerHeight,
    });

    if (!faceRect) {
      return;
    }

    if (!isRectMoved || !isFaceRectIntersectingCanvas(faceRect, canvas)) {
      setDefaultFaceRectanglePosition(faceRect);
    }
  });

  const isFaceRectIntersectingCanvas = (faceRect: Rect, canvas: Canvas) => {
    const faceBox = faceRect.getBoundingRect();
    return !(
      0 > faceBox.left + faceBox.width ||
      0 > faceBox.top + faceBox.height ||
      canvas.width < faceBox.left ||
      canvas.height < faceBox.top
    );
  };

  const onClose = () => {
    assetViewerManager.closeFaceEditMode();
  };

  const MAX_LIST_HEIGHT = 250;

  const positionFaceSelector = () => {
    if (!faceRect || !faceSelectorEl || !scrollableListEl) {
      return;
    }

    const gap = 15;
    const padding = faceRect.padding ?? 0;
    const rawBox = faceRect.getBoundingRect();
    const faceBox = {
      left: rawBox.left - padding,
      top: rawBox.top - padding,
      width: rawBox.width + padding * 2,
      height: rawBox.height + padding * 2,
    };
    const selectorWidth = faceSelectorEl.offsetWidth;
    const chromeHeight = faceSelectorEl.offsetHeight - scrollableListEl.offsetHeight;
    const listHeight = Math.min(MAX_LIST_HEIGHT, containerHeight - gap * 2 - chromeHeight);
    const selectorHeight = listHeight + chromeHeight;

    const clampTop = (top: number) => clamp(top, gap, containerHeight - selectorHeight - gap);
    const clampLeft = (left: number) => clamp(left, gap, containerWidth - selectorWidth - gap);

    const overlapArea = (position: { top: number; left: number }) => {
      const selectorRight = position.left + selectorWidth;
      const selectorBottom = position.top + selectorHeight;
      const faceRight = faceBox.left + faceBox.width;
      const faceBottom = faceBox.top + faceBox.height;

      const overlapX = Math.max(0, Math.min(selectorRight, faceRight) - Math.max(position.left, faceBox.left));
      const overlapY = Math.max(0, Math.min(selectorBottom, faceBottom) - Math.max(position.top, faceBox.top));
      return overlapX * overlapY;
    };

    const faceBottom = faceBox.top + faceBox.height;
    const faceRight = faceBox.left + faceBox.width;

    const positions = [
      { top: clampTop(faceBottom + gap), left: clampLeft(faceBox.left) },
      { top: clampTop(faceBox.top - selectorHeight - gap), left: clampLeft(faceBox.left) },
      { top: clampTop(faceBox.top), left: clampLeft(faceRight + gap) },
      { top: clampTop(faceBox.top), left: clampLeft(faceBox.left - selectorWidth - gap) },
    ];

    let bestPosition = positions[0];
    let leastOverlap = Infinity;

    for (const position of positions) {
      const overlap = overlapArea(position);
      if (overlap >= leastOverlap) {
        continue;
      }

      leastOverlap = overlap;
      bestPosition = position;
      if (overlap === 0) {
        break;
      }
    }

    faceSelectorEl.style.top = `${bestPosition.top}px`;
    faceSelectorEl.style.left = `${bestPosition.left}px`;
    scrollableListEl.style.height = `${listHeight}px`;
    faceBoxPosition = { left: faceBox.left, top: faceBox.top, width: faceBox.width, height: faceBox.height };
  };

  $effect(() => {
    const rect = faceRect;
    const cvs = canvas;
    if (rect && cvs) {
      const markMoved = () => {
        isRectMoved = true;
      };
      rect.on('modified', markMoved);
      rect.on('moving', positionFaceSelector);
      rect.on('scaling', positionFaceSelector);
      cvs.on('object:modified', () => searchInputEl?.focus());
      return () => {
        rect.off('modified', markMoved);
        rect.off('moving', positionFaceSelector);
        rect.off('scaling', positionFaceSelector);
        cvs.off('object:modified', () => searchInputEl?.focus());
      };
    }
  });

  const getFaceCroppedCoordinates = () => {
    if (!faceRect || !htmlElement) {
      return;
    }

    const { left, top, width, height } = faceRect.getBoundingRect();
    const { offsetX, offsetY, contentWidth, contentHeight } = imageContentMetrics;
    const natural = getNaturalSize(htmlElement);

    const scaleX = natural.width / contentWidth;
    const scaleY = natural.height / contentHeight;
    const imageX = (left - offsetX) * scaleX;
    const imageY = (top - offsetY) * scaleY;

    return {
      imageWidth: natural.width,
      imageHeight: natural.height,
      x: Math.floor(imageX),
      y: Math.floor(imageY),
      width: Math.floor(width * scaleX),
      height: Math.floor(height * scaleY),
    };
  };

  type FaceCoordinates = NonNullable<ReturnType<typeof getFaceCroppedCoordinates>>;

  const getFacePreviewUrl = (data: FaceCoordinates) => {
    if (!htmlElement) {
      return;
    }

    const natural = getNaturalSize(htmlElement);
    if (natural.width <= 0 || natural.height <= 0) {
      return;
    }

    const x = clamp(data.x, 0, natural.width - 1);
    const y = clamp(data.y, 0, natural.height - 1);
    const width = clamp(data.width, 1, natural.width - x);
    const height = clamp(data.height, 1, natural.height - y);

    if (width <= 0 || height <= 0) {
      return;
    }

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;

    const context = canvas.getContext('2d');
    if (!context) {
      return;
    }

    try {
      context.drawImage(htmlElement, x, y, width, height, 0, 0, width, height);
      return canvas.toDataURL('image/png');
    } catch {
      return;
    }
  };

  const tagFace = async (person: PersonResponseDto) => {
    const data = getFaceCroppedCoordinates();
    if (!data) {
      toastManager.warning($t('error_tag_face_bounding_box'));
      return;
    }

    const onSuccess = async () => {
      await assetViewerManager.setAssetId(assetId);
    };

    await executeMutation(createFaceMutation, [{ assetFaceCreateDto: { assetId, personId: person.id, ...data } }], {
      confirm: {
        prompt: person.name
          ? $t('confirm_tag_face', { values: { name: person.name } })
          : $t('confirm_tag_face_unnamed'),
      },
      onSuccess: () => void onSuccess(),
      onSettled: onClose,
    });
  };

  const tagPet = async (pet: PetResponseDto) => {
    const data = getFaceCroppedCoordinates();
    if (!data) {
      toastManager.warning($t('error_tag_face_bounding_box'));
      return;
    }

    const isConfirmed = await modalManager.showDialog({
      prompt: $t('confirm_tag_pet', { values: { name: pet.name || $t('unrecognized_pet') } }),
    });
    if (!isConfirmed) {
      return;
    }

    await savePet(data, pet.species === Species.Cat ? Species.Cat : Species.Dog, pet.id);
  };

  const createPet = async (species: Species) => {
    const data = getFaceCroppedCoordinates();
    if (!data) {
      toastManager.warning($t('error_tag_face_bounding_box'));
      return;
    }
    await savePet(data, species);
  };

  const savePet = async (data: FaceCoordinates, species: Species, petId?: string) => {
    try {
      const isVideo = htmlElement instanceof HTMLVideoElement;
      const frameTimestampMs = isVideo ? Math.max(0, Math.round(htmlElement.currentTime * 1000)) : undefined;
      const remainingDurationMs =
        isVideo && Number.isFinite(htmlElement.duration)
          ? Math.max(1, Math.round((htmlElement.duration - htmlElement.currentTime) * 1000))
          : 1000;
      await createAssetPet({
        assetPetCreateDto: {
          assetId,
          petId,
          species,
          frameTimestampMs,
          frameDurationMs: isVideo ? Math.min(1000, remainingDurationMs) : undefined,
          ...data,
        },
      });
      petManager.invalidate();
      eventManager.emit('PetAssignmentsUpdate', { assetIds: [assetId] });
      await assetViewerManager.setAssetId(assetId);
      onClose();
    } catch (error) {
      handleError(error, $t('failed_to_update_pet'));
    }
  };

  const showCreateFaceModal = async () => {
    try {
      const data = getFaceCroppedCoordinates();
      if (!data) {
        return;
      }

      const created = await modalManager.show(CreateFaceModal, {
        assetId,
        ...data,
        previewUrl: getFacePreviewUrl(data),
      });
      if (!created) {
        return;
      }

      onClose();
    } catch (error) {
      handleError(error, 'Error creating and tagging face');
    }
  };

  onDestroy(() => {
    onClose();
  });
</script>

<svelte:window {@attach shortcut({ shortcut: { key: 'Escape' }, onShortcut: onClose, ignoreInputFields: false })} />

<div
  data-testid="face-editor-data"
  class="absolute inset-s-0 top-0 z-5 size-full overflow-hidden"
  data-overlay-interactive
  data-face-left={faceBoxPosition.left}
  data-face-top={faceBoxPosition.top}
  data-face-width={faceBoxPosition.width}
  data-face-height={faceBoxPosition.height}
>
  <canvas bind:this={canvasEl} data-testid="face-editor" class="absolute inset-s-0 top-0"></canvas>

  <div
    data-testid="face-selector"
    bind:this={faceSelectorEl}
    class="absolute inset-s-[calc(50%-125px)] top-[calc(50%-250px)] w-62.5 max-w-62.5 rounded-xl border border-gray-200 bg-white px-2 py-4 backdrop-blur-sm transition-[top,left] duration-200 ease-out dark:border-gray-800 dark:bg-immich-dark-gray dark:text-immich-dark-fg"
  >
    <p class="text-center text-sm">
      {mode === 'pets' ? $t('select_pet_to_tag') : $t('select_person_to_tag')}
    </p>

    <div class="relative my-3">
      <Input
        placeholder={mode === 'pets' ? $t('search_pets') : $t('search_people')}
        bind:value={searchTerm}
        bind:ref={searchInputEl}
        size="tiny"
      />
    </div>

    <div bind:this={scrollableListEl} class="mt-2 h-62.5 overflow-y-auto">
      {#if mode === 'pets' && filteredPetCandidates.length > 0}
        <div class="mt-2 rounded-lg">
          {#each filteredPetCandidates as pet (pet.id)}
            <button
              onclick={() => tagPet(pet)}
              type="button"
              class="flex w-full place-items-center gap-2 rounded-lg py-2 ps-1 pe-4 hover:bg-immich-primary/25"
            >
              <PetThumbnail {pet} class="size-8 rounded-full shadow-sm" />
              <div class="min-w-0 text-start">
                <p class="truncate text-sm">{pet.name || $t('unrecognized_pet')}</p>
                <p class="text-xs text-gray-500">
                  {pet.species === Species.Cat ? $t('pet_category_cat') : $t('pet_category_dog')}
                </p>
              </div>
            </button>
          {/each}
        </div>
      {:else if mode === 'pets' && petStatus === 'loading'}
        <div class="flex justify-center py-4"><LoadingSpinner /></div>
      {:else if mode === 'pets' && petStatus === 'failed'}
        <div class="flex flex-col items-center gap-2 py-4" role="alert">
          <p class="text-sm text-danger">{$t('failed_to_load_pets')}</p>
          <Button size="small" variant="ghost" onclick={() => void loadPets()}>{$t('retry')}</Button>
        </div>
      {:else if mode === 'people' && filteredCandidates.length > 0}
        <div class="mt-2 rounded-lg">
          {#each filteredCandidates as person (person.id)}
            <button
              onclick={() => tagFace(person)}
              type="button"
              class="flex w-full place-items-center gap-2 rounded-lg py-2 ps-1 pe-4 hover:bg-immich-primary/25"
            >
              <ImageThumbnail
                curve
                shadow
                url={getPeopleThumbnailUrl(person)}
                altText={person.name}
                title={person.name}
                widthStyle="30px"
                heightStyle="30px"
              />
              <p class="text-sm">
                {person.name}
              </p>
            </button>
          {/each}
        </div>
      {:else}
        <div class="flex items-center justify-center py-4">
          <p class="text-sm text-gray-500">
            {mode === 'pets' ? $t('no_pets_found') : $t('no_people_found')}
          </p>
        </div>
      {/if}
    </div>

    {#if mode === 'pets'}
      <div class="mt-2 grid grid-cols-2 gap-2">
        <Button size="small" fullWidth onclick={() => createPet(Species.Dog)} variant="outline">
          {$t('create_new_dog')}
        </Button>
        <Button size="small" fullWidth onclick={() => createPet(Species.Cat)} variant="outline">
          {$t('create_new_cat')}
        </Button>
      </div>
    {:else}
      <Button size="small" fullWidth onclick={showCreateFaceModal} variant="outline" class="mt-2">
        {$t('create_person')}
      </Button>
    {/if}

    <Button size="small" fullWidth onclick={onClose} color="danger" class="mt-2">
      {$t('cancel')}
    </Button>
  </div>
</div>
