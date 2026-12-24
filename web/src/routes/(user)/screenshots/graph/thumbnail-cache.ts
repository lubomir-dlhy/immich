import { getAssetMediaUrl } from '#lib/utils.ts';
import { AssetMediaSize } from '@immich/sdk';

const maxThumbnails = 600;

export class ThumbnailCache {
  private images = new Map<string, HTMLImageElement>();

  constructor(private onLoad: () => void) {}

  get(id: string, cacheKey: string | null) {
    let image = this.images.get(id);
    if (image) {
      this.images.delete(id);
    } else {
      image = new Image();
      image.addEventListener('load', this.onLoad, { once: true });
      image.src = getAssetMediaUrl({ id, size: AssetMediaSize.Thumbnail, cacheKey });
    }
    this.images.set(id, image);
    return image.complete && image.naturalWidth > 0 ? image : undefined;
  }

  trim() {
    const excess = [...this.images.keys()].slice(0, Math.max(0, this.images.size - maxThumbnails));
    for (const id of excess) {
      this.images.delete(id);
    }
  }
}
