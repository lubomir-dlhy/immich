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

// may contain more than the user can see: the search query itself still checks access
const candidateIds = ({ userIds, userId }: SharedAlbumScope) => {
  const eb = expressionBuilder<DB>();
  return eb
    .selectFrom('asset as candidate')
    .select('candidate.id')
    .where('candidate.ownerId', '=', anyUuid(userIds))
    .unionAll(
      eb
        .selectFrom('album_user')
        .innerJoin('album_asset', 'album_asset.albumId', 'album_user.albumId')
        .select('album_asset.assetId as id')
        .where('album_user.userId', '=', userId),
    );
};

// walking the vector index reads about (page size * library / candidates) rows, exact ranking reads all candidates
export const prepareSmartSearch = async (trx: Transaction<DB>, scope?: SharedAlbumScope) => {
  const clipProbes = probes[VectorIndex.Clip];
  if (!scope) {
    await sql`set local vchordrq.probes = ${sql.lit(clipProbes)}`.execute(trx);
    return;
  }

  const { rows } = await sql<{ isSmall: boolean }>`
    select
      set_config('vchordrq.probes', ${String(clipProbes)}, true),
      not exists (
        select from (${candidateIds(scope)}) as candidates
        offset (select sqrt(150 * greatest(reltuples, 0)) from pg_class where oid = 'smart_search'::regclass)
      ) as "isSmall"
  `.execute(trx);
  // an array is built once, `in (subquery)` can be repeated for every row of a joined filter
  return rows[0].isSmall ? sql<string>`any(array(${candidateIds(scope)}))` : undefined;
};

// an expression that is not the plain distance keeps the planner off the approximate vector index
export const smartSearchOrder = (distance: RawBuilder<unknown>, isExact: boolean) =>
  isExact ? sql`(${distance}) + 0` : distance;
