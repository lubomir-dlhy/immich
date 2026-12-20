<script lang="ts">
  import Thumbhash from '#lib/components/Thumbhash.svelte';
  import { getAssetMediaUrl } from '#lib/utils.ts';
  import { AssetMediaSize } from '@immich/sdk';
  import type { ClassValue } from 'svelte/elements';

  type Props = {
    assetId: string;
    thumbhash?: string | null;
    size?: AssetMediaSize;
    fit?: 'cover' | 'contain';
    alt?: string;
    class?: ClassValue;
  };

  const {
    assetId,
    thumbhash,
    size = AssetMediaSize.Thumbnail,
    fit = 'cover',
    alt = '',
    class: className,
  }: Props = $props();

  let loaded = $state(false);

  const src = $derived(getAssetMediaUrl({ id: assetId, size, cacheKey: thumbhash }));
</script>

<div class={['relative overflow-hidden bg-light-200', className]}>
  {#if thumbhash && !loaded}
    <Thumbhash base64ThumbHash={thumbhash} class="absolute inset-0 size-full" fadeOut aria-hidden="true" />
  {/if}
  {#if fit === 'contain'}
    <img
      {src}
      alt=""
      aria-hidden="true"
      loading="lazy"
      draggable="false"
      class={[
        'absolute inset-0 size-full scale-125 object-cover blur-2xl transition-opacity duration-300',
        loaded ? 'opacity-60 dark:opacity-40' : 'opacity-0',
      ]}
    />
  {/if}
  <img
    {src}
    {alt}
    loading="lazy"
    draggable="false"
    class={[
      'relative size-full transition-opacity duration-300',
      fit === 'contain' ? 'object-contain p-3 drop-shadow-lg' : 'object-cover object-top',
      loaded ? 'opacity-100' : 'opacity-0',
    ]}
    onload={() => (loaded = true)}
  />
</div>
