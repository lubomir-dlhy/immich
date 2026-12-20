<script lang="ts">
  import Thumbhash from '#lib/components/Thumbhash.svelte';
  import { getAssetMediaUrl } from '#lib/utils.ts';
  import { AssetMediaSize } from '@immich/sdk';
  import type { ClassValue } from 'svelte/elements';

  type Props = {
    assetId: string;
    thumbhash?: string | null;
    size?: AssetMediaSize;
    alt?: string;
    class?: ClassValue;
  };

  const { assetId, thumbhash, size = AssetMediaSize.Thumbnail, alt = '', class: className }: Props = $props();

  let loaded = $state(false);
</script>

<div class={['relative overflow-hidden bg-light-200', className]}>
  {#if thumbhash && !loaded}
    <Thumbhash base64ThumbHash={thumbhash} class="absolute inset-0 size-full" fadeOut aria-hidden="true" />
  {/if}
  <img
    src={getAssetMediaUrl({ id: assetId, size, cacheKey: thumbhash })}
    {alt}
    loading="lazy"
    draggable="false"
    class={['size-full object-cover object-top transition-opacity duration-300', loaded ? 'opacity-100' : 'opacity-0']}
    onload={() => (loaded = true)}
  />
</div>
