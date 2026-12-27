import { expressionBuilder, sql, type RawBuilder, type Transaction } from 'kysely';
import { isAlbumConfined } from 'src/dtos/search.dto.js';
import { VectorIndex } from 'src/enum.js';
import { probes } from 'src/repositories/database.repository.js';
import type {
  AssetSearchBuilderV3Options,
  AssetSearchScope,
  SearchAlbumOptions,
  SmartSearchOptions,
} from 'src/repositories/search.repository.js';
import { DB } from 'src/schema/index.js';
import { anyUuid } from 'src/utils/database.js';

interface SharedAlbumScope {
  userIds: string[];
  userId: string;
}

export const getSharedAlbumScopeLegacy = (
  options: SmartSearchOptions & SearchAlbumOptions,
): SharedAlbumScope | undefined =>
  options.sharedAlbumWithUserId && options.isFavorite === undefined && !options.albumIds?.length
    ? { userIds: options.userIds, userId: options.sharedAlbumWithUserId }
    : undefined;

export const getSharedAlbumScope = (
  { filter = {} }: AssetSearchBuilderV3Options,
  { userIds, sharedAlbumWithUserId }: AssetSearchScope,
): SharedAlbumScope | undefined => {
  const searchesOutsideScope = [filter, ...(filter.or ?? [])].some(
    (branch) => branch.isFavorite || isAlbumConfined(branch),
  );
  return sharedAlbumWithUserId && !searchesOutsideScope ? { userIds, userId: sharedAlbumWithUserId } : undefined;
};

const MAX_CANDIDATES = 5000;
const MAX_SHARED_BY_OTHERS = 1000;

const ownPhotos = ({ userIds }: SharedAlbumScope) => {
  const eb = expressionBuilder<DB>();
  return eb.selectFrom('asset').select('asset.id').where('asset.ownerId', '=', anyUuid(userIds));
};

// may contain more than the user can see: the search query itself still checks access
const albumPhotos = ({ userId }: SharedAlbumScope) => {
  const eb = expressionBuilder<DB>();
  return eb
    .selectFrom('album_user')
    .innerJoin('album_asset', 'album_asset.albumId', 'album_user.albumId')
    .select('album_asset.assetId as id')
    .where('album_user.userId', '=', userId);
};

// Sets the index probes and returns a condition for ranking few photos exactly, or undefined to walk the vector index.
// Without table statistics reltuples is -1 or 0, which keeps the vector index.
export const prepareSmartSearch = async (trx: Transaction<DB>, scope?: SharedAlbumScope) => {
  const clipProbes = probes[VectorIndex.Clip];
  if (!scope) {
    await sql`set local vchordrq.probes = ${sql.lit(clipProbes)}`.execute(trx);
    return;
  }

  // walking reads about (page size * library / candidates) rows, exact ranking reads all candidates
  const limit = sql`(
    select least(${sql.lit(MAX_CANDIDATES)}, floor(sqrt(150 * greatest(reltuples, 0))))::int
    from pg_class where oid = 'smart_search'::regclass
  )`;
  const { rows } = await sql<{ sharedByOthers: string[] | null }>`
    with
      own as materialized (${ownPhotos(scope)} limit ${limit} + 1),
      shared as materialized (${albumPhotos(scope)} limit ${limit} + 1)
    select
      set_config('vchordrq.probes', ${String(clipProbes)}, true),
      case
        when greatest((select count(*) from own), (select count(*) from shared)) <= ${limit}
        then to_json(array(select id from shared except select id from own limit ${sql.lit(MAX_SHARED_BY_OTHERS + 1)}))
      end as "sharedByOthers"
  `.execute(trx);
  const { sharedByOthers } = rows[0];
  if (!sharedByOthers || sharedByOthers.length > MAX_SHARED_BY_OTHERS) {
    return;
  }

  const eb = expressionBuilder<DB, 'asset'>();
  return eb.or([eb('asset.ownerId', '=', anyUuid(scope.userIds)), eb('asset.id', '=', anyUuid(sharedByOthers))]);
};

// an expression that is not the plain distance keeps the planner off the approximate vector index
export const smartSearchOrder = (distance: RawBuilder<unknown>, isExact: boolean) =>
  isExact ? sql`(${distance}) + 0` : distance;
