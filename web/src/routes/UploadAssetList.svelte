<script lang="ts">
  import { uploadAssetsStore } from '#lib/stores/upload.ts';
  import { UploadState } from '#lib/types.ts';
  import UploadAssetPreview from './UploadAssetPreview.svelte';

  const EXTRA_ROWS = 50;
  const MIN_ROW_HEIGHT = 40;

  let scrollTop = $state(0);

  const limit = $derived(EXTRA_ROWS + Math.ceil(scrollTop / MIN_ROW_HEIGHT));
  const errorsFirst = $derived([
    ...$uploadAssetsStore.filter(({ state }) => state === UploadState.ERROR),
    ...$uploadAssetsStore.filter(({ state }) => state !== UploadState.ERROR),
  ]);
  const hiddenRows = $derived(Math.max(0, errorsFirst.length - limit));
</script>

<div
  class="flex max-h-[400px] immich-scrollbar flex-col gap-2 overflow-y-auto rounded-lg"
  onscroll={(event) => (scrollTop = event.currentTarget.scrollTop)}
>
  {#each errorsFirst.slice(0, limit) as uploadAsset (uploadAsset.id)}
    <UploadAssetPreview {uploadAsset} />
  {/each}
  {#if hiddenRows > 0}
    <div class="shrink-0" style:height="{hiddenRows * MIN_ROW_HEIGHT}px"></div>
  {/if}
</div>
