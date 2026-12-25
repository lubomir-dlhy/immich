<script lang="ts">
  import Thumbhash from '#lib/components/Thumbhash.svelte';
  import BrokenAsset from '#lib/components/assets/BrokenAsset.svelte';
  import { getAssetMediaUrl } from '#lib/utils.ts';
  import { AssetMediaSize } from '@immich/sdk';
  import type { ClassValue } from 'svelte/elements';

  type Props = {
    assetId: string;
    thumbhash?: string | null;
    size?: AssetMediaSize;
    fit?: 'cover' | 'contain';
    class?: ClassValue;
  };

  const { assetId, thumbhash, size = AssetMediaSize.Thumbnail, fit = 'cover', class: className }: Props = $props();

  let loaded = $state(false);
  let failedSrc = $state<string>();

  const src = $derived(getAssetMediaUrl({ id: assetId, size, cacheKey: thumbhash }));
</script>

<div class={['relative overflow-hidden bg-light-200', className]}>
  {#if thumbhash && !loaded}
    <Thumbhash base64ThumbHash={thumbhash} class="absolute inset-0 size-full" fadeOut aria-hidden="true" />
  {/if}
  {#if failedSrc === src}
    <BrokenAsset class="absolute inset-0 size-full" />
  {:else}
    <img
      {src}
      alt=""
      loading="lazy"
      draggable="false"
      class={[
        'relative size-full transition-opacity duration-300',
        fit === 'contain' ? 'object-contain' : 'object-cover object-top',
        loaded ? 'opacity-100' : 'opacity-0',
      ]}
      onload={() => (loaded = true)}
      onerror={() => (failedSrc = src)}
    />
  {/if}
</div>
