import { Kysely, Transaction, sql } from 'kysely';
import { MapAsset } from 'src/dtos/asset-response.dto.js';
import { AssetStatus, AssetVisibility } from 'src/enum.js';
import { DB } from 'src/schema/index.js';
import { anyUuid, asUuid, withDefaultVisibility } from 'src/utils/database.js';

export type DuplicateBatchGroup = {
  duplicateId: string;
  assets: MapAsset[];
  keepAssetIds: string[];
  trashAssetIds: string[];
  merge?: {
    asset: { isFavorite?: boolean; visibility?: AssetVisibility };
    albumIds: string[];
    tagIds: string[];
    exif: { rating?: number; description?: string; latitude?: number; longitude?: number; tags?: string[] };
    writeSidecar: boolean;
  };
};

export type DuplicateTrashOptions = { deletedAt: Date; status: AssetStatus };

const lockUnchangedExif = async (tx: Transaction<DB>, groups: DuplicateBatchGroup[]) => {
  const rows = await tx
    .selectFrom('asset_exif')
    .select(['assetId', 'updateId'])
    .where('assetId', '=', anyUuid(groups.flatMap(({ assets }) => assets.map(({ id }) => id))))
    .orderBy('assetId')
    .forNoKeyUpdate()
    .execute();

  const updateIds = new Map(rows.map(({ assetId, updateId }) => [assetId, updateId]));
  return groups.filter(({ assets }) =>
    assets.every(({ id, exifInfo }) => updateIds.get(id) === (exifInfo as { updateId?: string } | undefined)?.updateId),
  );
};

const lockUnchangedAssets = async (tx: Transaction<DB>, userId: string, groups: DuplicateBatchGroup[]) => {
  const rows = await tx
    .selectFrom('asset')
    .$call(withDefaultVisibility)
    .select(['asset.id', 'asset.updateId', 'asset.duplicateId'])
    .where('asset.ownerId', '=', asUuid(userId))
    .where('asset.duplicateId', '=', anyUuid(groups.map(({ duplicateId }) => duplicateId)))
    .where('asset.deletedAt', 'is', null)
    .where('asset.stackId', 'is', null)
    .orderBy('asset.id')
    .forNoKeyUpdate()
    .execute();

  const members = Map.groupBy(rows, ({ duplicateId }) => duplicateId);
  return groups.filter(({ duplicateId, assets }) => {
    const updateIds = new Map(members.get(duplicateId)?.map(({ id, updateId }) => [id, updateId]));
    return updateIds.size === assets.length && assets.every(({ id, updateId }) => updateIds.get(id) === updateId);
  });
};

export const mergeDuplicates = (
  db: Kysely<DB>,
  userId: string,
  groups: DuplicateBatchGroup[],
): Promise<DuplicateBatchGroup[]> =>
  db.transaction().execute(async (tx) => {
    const unchanged = await lockUnchangedExif(tx, await lockUnchangedAssets(tx, userId, groups));
    const merges = unchanged.map(({ keepAssetIds: [assetId], merge }) => ({ assetId, ...merge! }));

    const albumAssets = merges.flatMap(({ assetId, albumIds }) => albumIds.map((albumId) => ({ albumId, assetId })));
    if (albumAssets.length > 0) {
      await tx
        .insertInto('album_asset')
        .values(albumAssets)
        .onConflict((oc) => oc.columns(['albumId', 'assetId']).doNothing())
        .execute();
    }

    const tagAssets = merges.flatMap(({ assetId, tagIds }) => tagIds.map((tagId) => ({ tagId, assetId })));
    if (tagAssets.length > 0) {
      await tx
        .deleteFrom('tag_asset')
        .where('assetId', '=', anyUuid(tagAssets.map(({ assetId }) => assetId)))
        .execute();
      await tx
        .insertInto('tag_asset')
        .values(tagAssets)
        .onConflict((oc) => oc.doNothing())
        .execute();
    }

    const exif = merges
      .filter((merge) => Object.keys(merge.exif).length > 0)
      .map((merge) => ({ ...merge.exif, assetId: merge.assetId, properties: Object.keys(merge.exif) }));
    if (exif.length > 0) {
      await sql`
        update asset_exif
        set
          "rating" = coalesce(merged."rating", asset_exif."rating"),
          "description" = coalesce(merged."description", asset_exif."description"),
          "latitude" = coalesce(merged."latitude", asset_exif."latitude"),
          "longitude" = coalesce(merged."longitude", asset_exif."longitude"),
          "tags" = coalesce(merged."tags", asset_exif."tags"),
          "lockedProperties" = array(select distinct unnest(asset_exif."lockedProperties" || merged."properties"))
        from
          jsonb_to_recordset(${JSON.stringify(exif)}::text::jsonb) as merged (
            "assetId" uuid,
            "rating" integer,
            "description" text,
            "latitude" double precision,
            "longitude" double precision,
            "tags" varchar[],
            "properties" varchar[]
          )
        where
          asset_exif."assetId" = merged."assetId"
      `.execute(tx);
    }

    return unchanged;
  });

export const resolveDuplicates = (
  db: Kysely<DB>,
  userId: string,
  groups: DuplicateBatchGroup[],
  options: DuplicateTrashOptions,
): Promise<DuplicateBatchGroup[]> =>
  db.transaction().execute(async (tx) => {
    const unchanged = await lockUnchangedAssets(tx, userId, groups);

    const keep = unchanged.flatMap(({ keepAssetIds, merge }) => keepAssetIds.map((id) => ({ ...merge?.asset, id })));
    if (keep.length > 0) {
      await sql`
        update asset
        set
          "duplicateId" = null,
          "isFavorite" = coalesce(kept."isFavorite", asset."isFavorite"),
          "visibility" = coalesce(kept."visibility", asset."visibility")
        from
          jsonb_to_recordset(${JSON.stringify(keep)}::text::jsonb) as kept (
            "id" uuid,
            "isFavorite" boolean,
            "visibility" asset_visibility_enum
          )
        where
          asset."id" = kept."id"
      `.execute(tx);
    }

    const trashAssetIds = unchanged.flatMap(({ trashAssetIds }) => trashAssetIds);
    if (trashAssetIds.length > 0) {
      await tx
        .updateTable('asset')
        .set({ ...options, duplicateId: null })
        .where('id', '=', anyUuid(trashAssetIds))
        .execute();
    }

    return unchanged;
  });
