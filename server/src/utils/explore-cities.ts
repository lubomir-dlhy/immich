import { Kysely, NotNull, sql } from 'kysely';
import { AssetType, AssetVisibility } from 'src/enum.js';
import { DB } from 'src/schema/index.js';
import { asUuid } from 'src/utils/database.js';

const SMALL_LIBRARY_SIZE = 3000;

interface ExploreCityOptions {
  maxFields: number;
  minAssetsPerField: number;
}

const isSmallLibrary = async (db: Kysely<DB>, ownerId: string) => {
  const assetBeyondLimit = await db
    .selectFrom('asset')
    .select('updateId')
    .where('ownerId', '=', asUuid(ownerId))
    .orderBy('updateId')
    .limit(1)
    .offset(SMALL_LIBRARY_SIZE)
    .executeTakeFirst();

  return !assetBeyondLimit;
};

export const getSmallLibraryCities = async (
  db: Kysely<DB>,
  ownerId: string,
  { minAssetsPerField, maxFields }: ExploreCityOptions,
) => {
  if (!(await isSmallLibrary(db, ownerId))) {
    return;
  }

  return db
    .with(
      (cte) => cte('own_cities').materialized(),
      (qb) =>
        qb
          .selectFrom('asset_exif')
          .distinctOn('city')
          .select(['assetId', 'city'])
          .where('assetId', '=', ({ selectFrom }) => {
            const ownAssets = selectFrom('asset')
              .select('id')
              .where('ownerId', '=', asUuid(ownerId))
              .where('visibility', '=', AssetVisibility.Timeline)
              .where('type', '=', AssetType.Image)
              .where('deletedAt', 'is', null)
              .orderBy('updateId')
              .limit(SMALL_LIBRARY_SIZE);
            return sql<string>`any(array(${ownAssets}))`;
          })
          .where('city', 'is not', null)
          .orderBy('city')
          .orderBy(sql`asset_exif.ctid`),
    )
    .selectFrom('own_cities')
    .select(['assetId as data', 'city as value'])
    .$narrowType<{ value: NotNull }>()
    .where(
      ({ selectFrom }) =>
        selectFrom(
          selectFrom('asset_exif')
            .select('asset_exif.assetId')
            .whereRef('asset_exif.city', '=', 'own_cities.city')
            .limit(minAssetsPerField)
            .as('city_assets'),
        ).select((eb) => eb.fn.countAll().as('count')),
      '>=',
      minAssetsPerField,
    )
    .orderBy('city')
    .limit(maxFields)
    .execute();
};
