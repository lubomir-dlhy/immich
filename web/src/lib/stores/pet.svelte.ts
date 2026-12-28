import { assetCacheManager } from '#lib/managers/AssetCacheManager.svelte.ts';
import { CancellableTask } from '#lib/utils/cancellable-task.ts';
import type { AssetPetResponseDto } from '@immich/sdk';

class PetManager {
  #data = $state<AssetPetResponseDto[]>([]);
  #loading = $state(false);
  #failed = $state(false);
  #petLoader = new CancellableTask();
  #cleared = false;

  get data() {
    return this.#data;
  }

  get loading() {
    return this.#loading;
  }

  get failed() {
    return this.#failed;
  }

  async getAssetPets(id: string) {
    if (this.#cleared) {
      await this.#petLoader.reset();
      this.#cleared = false;
    }

    await this.#petLoader.execute(async () => {
      this.#loading = true;
      this.#failed = false;
      try {
        this.#data = await assetCacheManager.getAssetPets(id);
      } catch (error) {
        this.#failed = true;
        throw error;
      } finally {
        this.#loading = false;
      }
    }, false);
  }

  clear() {
    this.#cleared = true;
    this.#loading = false;
    this.#failed = false;
    this.#data = [];
  }

  invalidate() {
    this.clear();
    assetCacheManager.clearPetCache();
  }
}

export const petManager = new PetManager();
