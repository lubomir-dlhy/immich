import { authManager } from '#lib/managers/auth-manager.svelte.ts';
import { createQuery } from '#lib/queries/client.ts';
import { getUserConfigQuery } from '#lib/queries/config-user.query.ts';
import { getScreenshotQuery } from '#lib/queries/screenshot.query.ts';
import { AssetTypeEnum, type AssetResponseDto } from '@immich/sdk';

export const createAssetScreenshotQuery = (getAsset: () => AssetResponseDto) => {
  const isOwner = $derived(
    authManager.authenticated && !authManager.isSharedLink && authManager.user.id === getAsset().ownerId,
  );
  const config = createQuery(() => ({ ...getUserConfigQuery(), enabled: isOwner }));
  const enabled = $derived(
    isOwner && getAsset().type === AssetTypeEnum.Image && !!config.data?.screenshotAnalysis.enabled,
  );
  const query = createQuery(() => ({ ...getScreenshotQuery(getAsset().id), enabled }));

  return {
    get isOwner() {
      return isOwner;
    },
    get enabled() {
      return enabled;
    },
    get failed() {
      return enabled && query.isError;
    },
    retry: () => query.refetch(),
    get screenshot() {
      return enabled ? query.data : undefined;
    },
  };
};
