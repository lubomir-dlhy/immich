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
  usesTextPattern?: boolean;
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
  const branches = [filter, ...(filter.or ?? [])];
  if (!sharedAlbumWithUserId || branches.some((branch) => branch.isFavorite || isAlbumConfined(branch))) {
    return;
  }

  const usesTextPattern = branches.some(
    (branch) => !!(branch.description || branch.originalFileName || branch.originalPath),
  );
  return { userIds, userId: sharedAlbumWithUserId, usesTextPattern };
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
  // a cached generic plan can be many times slower than one made for this user's photos,
  // but forcing custom plans also plans f_unaccent again for every row a text pattern is matched against
  const planCacheMode = scope.usesTextPattern ? sql`current_setting('plan_cache_mode')` : sql`'force_custom_plan'`;
  const { rows } = await sql<{ sharedByOthers: string[] | null }>`
    with
      own as materialized (${ownPhotos(scope)} limit ${limit} + 1),
      shared as materialized (${albumPhotos(scope)} limit ${limit} + 1),
      candidates as materialized (
        select array(select id from shared except select id from own) as "sharedByOthers"
        where greatest((select count(*) from own), (select count(*) from shared)) <= ${limit}
      ),
      few as materialized (
        select * from candidates where cardinality("sharedByOthers") <= ${sql.lit(MAX_SHARED_BY_OTHERS)}
      )
    select
      set_config('vchordrq.probes', ${String(clipProbes)}, true),
      set_config(
        'plan_cache_mode',
        case when exists (select from few) then ${planCacheMode} else current_setting('plan_cache_mode') end,
        true
      ),
      (select to_json("sharedByOthers") from few) as "sharedByOthers"
  `.execute(trx);
  const { sharedByOthers } = rows[0];
  if (!sharedByOthers) {
    return;
  }

  const eb = expressionBuilder<DB, 'asset'>();
  return eb.or([eb('asset.ownerId', '=', anyUuid(scope.userIds)), eb('asset.id', '=', anyUuid(sharedByOthers))]);
};

// an expression that is not the plain distance keeps the planner off the approximate vector index
export const smartSearchOrder = (distance: RawBuilder<unknown>, isExact: boolean) =>
  isExact ? sql`(${distance}) + 0` : distance;
