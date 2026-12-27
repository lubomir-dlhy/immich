import { chunk, countBy } from 'lodash-es';
import { BulkIdErrorReason, BulkIdResponseDto } from 'src/dtos/asset-ids.response.dto.js';
import { MapAsset } from 'src/dtos/asset-response.dto.js';
import { AuthDto } from 'src/dtos/auth.dto.js';
import { DuplicateResolveGroupDto } from 'src/dtos/duplicate.dto.js';
import { AssetStatus, AssetVisibility, JobName, Permission } from 'src/enum.js';
import { Resource } from 'src/resource-paths.js';
import { BaseService } from 'src/services/base.service.js';
import { DuplicateBatchGroup } from 'src/utils/duplicate-batch.js';

const BATCH_SIZE = 100;

export type DuplicateMergeResult = {
  assetUpdate: {
    isFavorite?: boolean;
    visibility?: AssetVisibility;
  };

  exifUpdate: {
    rating?: number;
    latitude?: number;
    longitude?: number;
    description?: string;
  };

  mergedAlbumIds: string[];

  mergedTagIds: string[];

  mergedTagValues: string[];
};

export abstract class DuplicateBatchService extends BaseService {
  protected abstract getSyncMergeResult(assets: MapAsset[], assetAlbumMap: Map<string, string[]>): DuplicateMergeResult;

  /** Resolves the groups it safely can, a group without a result is left for the caller to resolve on its own. */
  protected async resolveBatches(
    auth: AuthDto,
    groups: DuplicateResolveGroupDto[],
  ): Promise<Map<string, BulkIdResponseDto>> {
    const results = new Map<string, BulkIdResponseDto>();
    const counts = countBy(groups, ({ duplicateId }) => duplicateId);
    const uniqueGroups = groups.filter(({ duplicateId }) => counts[duplicateId] === 1);
    if (uniqueGroups.length < 2) {
      return results;
    }

    for (const batch of chunk(uniqueGroups, BATCH_SIZE)) {
      try {
        for (const result of await this.resolveBatch(auth, batch)) {
          results.set(result.id, result);
        }
      } catch (error: Error | any) {
        this.logger.warn(`Resolving ${batch.length} duplicate groups one at a time: ${error}`, error?.stack);
      }
    }

    return results;
  }

  private async resolveBatch(auth: AuthDto, dtos: DuplicateResolveGroupDto[]): Promise<BulkIdResponseDto[]> {
    const { trash } = await this.getConfig({ withCache: true });

    const groups = await this.mergeBatch(auth, await this.getBatch(auth, dtos));
    const deletedAt = new Date();
    const status = trash.enabled ? AssetStatus.Trashed : AssetStatus.Deleted;
    const resolved = await this.duplicateRepository.resolveMany(auth.user.id, groups, { deletedAt, status });

    const assetIds = resolved.flatMap(({ trashAssetIds }) => trashAssetIds);
    if (assetIds.length > 0) {
      try {
        await this.eventRepository.emit(trash.enabled ? 'AssetTrashAll' : 'AssetDeleteAll', {
          assetIds,
          userId: auth.user.id,
        });
      } catch (error: Error | any) {
        this.logger.error(`Error after resolving duplicate groups: ${error}`, error?.stack);
        return resolved.map(({ duplicateId: id, trashAssetIds }) =>
          trashAssetIds.length > 0 ? { id, success: false, error: BulkIdErrorReason.UNKNOWN } : { id, success: true },
        );
      }
    }

    return resolved.map(({ duplicateId: id }) => ({ id, success: true }));
  }

  private async getBatch(auth: AuthDto, dtos: DuplicateResolveGroupDto[]): Promise<DuplicateBatchGroup[]> {
    const duplicateIds = dtos.map(({ duplicateId }) => duplicateId);
    const duplicates = await this.duplicateRepository.getMany(auth.user.id, duplicateIds);
    const assetsById = new Map(duplicates.map(({ duplicateId, assets }) => [duplicateId, assets]));

    const groups: DuplicateBatchGroup[] = [];
    for (const { duplicateId, ...dto } of dtos) {
      const assets = assetsById.get(duplicateId) ?? [];
      const groupAssetIds = new Set(assets.map(({ id }) => id));
      const keepAssetIds = dto.keepAssetIds.filter((id) => groupAssetIds.has(id));
      const trashAssetIds = dto.trashAssetIds.filter((id) => groupAssetIds.has(id));
      const assetIds = [...keepAssetIds, ...trashAssetIds];
      if (assets.length > 0 && assetIds.length === assets.length && new Set(assetIds).size === assets.length) {
        groups.push({ duplicateId, assets, keepAssetIds, trashAssetIds });
      }
    }

    const allowedIds = await this.checkAccess({
      auth,
      permission: Permission.AssetDelete,
      ids: groups.flatMap(({ trashAssetIds }) => trashAssetIds),
    });

    return groups.filter(({ trashAssetIds }) => trashAssetIds.every((id) => allowedIds.has(id)));
  }

  private async mergeBatch(auth: AuthDto, groups: DuplicateBatchGroup[]): Promise<DuplicateBatchGroup[]> {
    const candidates = groups.filter(
      ({ keepAssetIds, trashAssetIds }) => keepAssetIds.length === 1 && trashAssetIds.length > 0,
    );
    if (candidates.length === 0) {
      return groups;
    }

    const assetAlbumMap = await this.albumRepository.getByAssetIds(
      auth.user.id,
      candidates.flatMap(({ assets }) => assets.map(({ id }) => id)),
    );
    const results = candidates.map((group) => {
      const albums = group.assets.map(({ id }): [string, string[]] => [id, assetAlbumMap.get(id) ?? []]);
      return { group, result: this.getSyncMergeResult(group.assets, new Map(albums)) };
    });

    const [allowedAlbumIds, allowedShareIds, allowedTagIds] = await Promise.all([
      this.checkAccess({
        auth,
        permission: Permission.AlbumAssetCreate,
        ids: results.flatMap(({ result }) => result.mergedAlbumIds),
      }),
      this.checkAccess({
        auth,
        permission: Permission.AssetShare,
        ids: candidates.map(({ keepAssetIds }) => keepAssetIds[0]),
      }),
      this.checkAccess({
        auth,
        permission: Permission.TagAsset,
        ids: results.flatMap(({ result }) => result.mergedTagIds),
      }),
    ]);

    const mergeable = results.filter(({ result }) => result.mergedTagIds.every((id) => allowedTagIds.has(id)));
    for (const { group, result } of mergeable) {
      group.merge = {
        asset: result.assetUpdate,
        albumIds: allowedShareIds.has(group.keepAssetIds[0])
          ? result.mergedAlbumIds.filter((id) => allowedAlbumIds.has(id))
          : [],
        tagIds: result.mergedTagIds,
        exif: { ...result.exifUpdate, ...(result.mergedTagIds.length > 0 && { tags: result.mergedTagValues }) },
        writeSidecar: Object.keys(result.exifUpdate).length > 0 || result.mergedTagIds.length > 0,
      };
    }

    const merged = await this.duplicateRepository.mergeMany(
      auth.user.id,
      mergeable.map(({ group }) => group),
    );
    await this.notifyMerged(auth, merged);

    const skipped = new Set(candidates).difference(new Set(merged));
    return groups.filter((group) => !skipped.has(group));
  }

  private async notifyMerged(auth: AuthDto, groups: DuplicateBatchGroup[]) {
    const albumIds = new Set(groups.flatMap(({ merge }) => merge?.albumIds ?? []));
    await Promise.all(
      [...albumIds].map(async (id) => {
        const userIds = await this.albumRepository.getUserIds(id);
        this.resourceRepository.send({ userIds, changed: [Resource.album({ id })] });
      }),
    );

    if (groups.some(({ merge }) => merge && merge.tagIds.length > 0)) {
      this.resourceRepository.send({ userIds: [auth.user.id], changed: [Resource.tags()] });
    }

    await this.jobRepository.queueAll(
      groups
        .filter(({ merge }) => merge?.writeSidecar)
        .map(({ keepAssetIds }) => ({ name: JobName.SidecarWrite, data: { id: keepAssetIds[0] } })),
    );
  }
}
