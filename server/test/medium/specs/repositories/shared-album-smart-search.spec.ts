import { Kysely, sql } from 'kysely';
import { SearchFilter } from 'src/dtos/search.dto.js';
import { AlbumUserRole, AssetVisibility, VectorIndex } from 'src/enum.js';
import { DatabaseRepository, getVectorExtension } from 'src/repositories/database.repository.js';
import { LoggingRepository } from 'src/repositories/logging.repository.js';
import { SearchRepository } from 'src/repositories/search.repository.js';
import { DB } from 'src/schema/index.js';
import { BaseService } from 'src/services/base.service.js';
import { searchAssetBuilderLegacy, vectorIndexQuery } from 'src/utils/database.js';
import {
  getSharedAlbumScope,
  getSharedAlbumScopeLegacy,
  prepareSmartSearch,
} from 'src/utils/shared-album-smart-search.js';
import { newMediumService } from 'test/medium.factory.js';
import { newUuid } from 'test/small.factory.js';
import { getKyselyDB } from 'test/utils.js';

const LIBRARY_SIZE = 3000;
const LISTS = 16;
const notTrashed: SearchFilter = { trashedAt: { eq: null } };

interface Search {
  userIds: string[];
  viewerId: string;
  isElevated?: boolean;
  withDeleted?: boolean;
  isSharedAlbumSearchEnabled?: boolean;
}

let database: Kysely<DB>;
let libraryOwnerId: string;

const embedding = JSON.stringify(Array.from({ length: 512 }, (_, i) => Math.cos(i)));

const setup = () => {
  const { ctx } = newMediumService(BaseService, {
    database,
    real: [DatabaseRepository, SearchRepository],
    mock: [LoggingRepository],
  });
  return { ctx, searchRepository: ctx.get(SearchRepository) };
};

const addEmbeddings = (ownerIds: string[]) =>
  sql`
    insert into smart_search ("assetId", embedding)
    select id, (select array_agg(random() - 0.5) from generate_series(1, 512) where asset.id is not null)::real[]::vector::halfvec
    from asset
    where "ownerId" = any(${`{${ownerIds}}`}::uuid[])
  `.execute(database);

const byDistance = async (ids: string[]) => {
  const { rows } = await sql<{ id: string }>`
    select "assetId" as id from smart_search
    where "assetId" = any(${`{${ids}}`}::uuid[])
    order by (embedding <=> ${embedding}) + 0
  `.execute(database);
  return rows.map(({ id }) => id);
};

const searchLegacy = async ({
  userIds,
  viewerId,
  isElevated,
  withDeleted,
  isSharedAlbumSearchEnabled = true,
}: Search) => {
  const { searchRepository } = setup();
  const ids: string[] = [];
  for (let page = 1, hasNextPage = true; hasNextPage; page++) {
    const result = await searchRepository.searchSmart(
      { page, size: 7 },
      {
        userIds,
        embedding,
        viewingUserId: viewerId,
        visibility: isElevated ? undefined : 'not-locked',
        withDeleted,
        sharedAlbumWithUserId: isSharedAlbumSearchEnabled ? viewerId : undefined,
      },
    );
    ids.push(...result.items.map(({ id }) => id));
    hasNextPage = result.hasNextPage;
  }
  return ids;
};

const searchV3 = async (
  { userIds, viewerId, isElevated, withDeleted, isSharedAlbumSearchEnabled = true }: Search,
  filter: SearchFilter = withDeleted ? {} : notTrashed,
) => {
  const { searchRepository } = setup();
  const ids: string[] = [];
  let cursor: { distance: number } | undefined;
  do {
    const { items, hasNextPage } = await searchRepository.searchSmartV3(
      { take: 7, cursor },
      { embedding, filter: isElevated ? filter : { ...filter, visibility: { ne: AssetVisibility.Locked } } },
      {
        userIds,
        lockedOwnerId: viewerId,
        viewingUserId: viewerId,
        sharedAlbumWithUserId: isSharedAlbumSearchEnabled ? viewerId : undefined,
      },
    );
    ids.push(...items.map(({ id }) => id));
    cursor = hasNextPage ? items.at(-1) : undefined;
  } while (cursor);
  return ids;
};

beforeAll(async () => {
  database = await getKyselyDB();
  const { ctx } = setup();
  const { user } = await ctx.newUser();
  libraryOwnerId = user.id;

  await sql`
    insert into asset ("ownerId", type, "originalPath", "fileCreatedAt", "fileModifiedAt", "localDateTime", checksum, "checksumAlgorithm", "originalFileName")
    select ${user.id}, 'IMAGE', '/' || n, now(), now(), now(), decode(md5(n::text), 'hex'), 'sha1', n || '.jpg'
    from generate_series(1, ${sql.lit(LIBRARY_SIZE)}) n
  `.execute(database);
  await addEmbeddings([user.id]);

  const vectorExtension = await getVectorExtension(database);
  await sql`drop index if exists clip_index`.execute(database);
  await sql
    .raw(vectorIndexQuery({ vectorExtension, table: 'smart_search', indexName: VectorIndex.Clip, lists: LISTS }))
    .execute(database);
  await sql`analyze`.execute(database);
}, 60_000);

describe('shared album smart search (fork)', () => {
  describe.each([
    { shape: 'legacy', search: searchLegacy },
    { shape: 'v3', search: searchV3 },
  ])('$shape', ({ search }) => {
    it('should return every visible photo in order when the user sees few photos', async () => {
      const { ctx } = setup();
      const { user: viewer } = await ctx.newUser();
      const { user: owner } = await ctx.newUser();
      const own: string[] = [];
      const shared: string[] = [];
      for (let i = 0; i < 20; i++) {
        const { asset: ownAsset } = await ctx.newAsset({ ownerId: viewer.id });
        const { asset: sharedAsset } = await ctx.newAsset({ ownerId: owner.id });
        own.push(ownAsset.id);
        shared.push(sharedAsset.id);
      }
      const { album } = await ctx.newAlbum({ ownerId: owner.id }, shared);
      await ctx.newAlbumUser({ albumId: album.id, userId: viewer.id, role: AlbumUserRole.Viewer });
      await addEmbeddings([viewer.id, owner.id]);

      const options = { userIds: [viewer.id], viewerId: viewer.id };
      await expect(search(options)).resolves.toEqual(await byDistance([...own, ...shared]));
      await expect(search({ ...options, isSharedAlbumSearchEnabled: false })).resolves.toSatisfy((ids: string[]) =>
        ids.every((id) => own.includes(id)),
      );
    });

    it('should only return photos the user may see', async () => {
      const { ctx } = setup();
      const { user: viewer } = await ctx.newUser();
      const { user: owner } = await ctx.newUser();
      const { user: partner } = await ctx.newUser();
      const names = new Map<string, string>();
      const add = async (name: string, ownerId: string, dto: Partial<Parameters<typeof ctx.newAsset>[0]> = {}) => {
        const { asset } = await ctx.newAsset({ ownerId, ...dto });
        names.set(asset.id, name);
        return asset.id;
      };

      await add('own', viewer.id);
      await add('own locked', viewer.id, { visibility: AssetVisibility.Locked });
      await add('own trashed', viewer.id, { deletedAt: new Date() });
      await add('partner', partner.id);
      await add('partner locked', partner.id, { visibility: AssetVisibility.Locked });
      await add('not in an album', owner.id);

      const { album } = await ctx.newAlbum({ ownerId: owner.id }, [
        await add('shared', owner.id),
        await add('shared archived', owner.id, { visibility: AssetVisibility.Archive }),
        await add('shared hidden', owner.id, { visibility: AssetVisibility.Hidden }),
        await add('shared offline', owner.id, { isOffline: true }),
        await add('shared locked', owner.id, { visibility: AssetVisibility.Locked }),
        await add('shared trashed', owner.id, { deletedAt: new Date() }),
      ]);
      const { album: deletedAlbum } = await ctx.newAlbum({ ownerId: owner.id }, [await add('deleted album', owner.id)]);
      const { album: leftAlbum } = await ctx.newAlbum({ ownerId: owner.id }, [await add('removed member', owner.id)]);
      await ctx.newAlbum({ ownerId: owner.id }, [await add('album of others', owner.id)]);
      for (const { id } of [album, deletedAlbum, leftAlbum]) {
        await ctx.newAlbumUser({ albumId: id!, userId: viewer.id, role: AlbumUserRole.Viewer });
      }
      await ctx.softDeleteAlbum(deletedAlbum.id!);
      await database
        .deleteFrom('album_user')
        .where('albumId', '=', leftAlbum.id!)
        .where('userId', '=', viewer.id)
        .execute();
      await addEmbeddings([viewer.id, owner.id, partner.id]);

      const find = async (options: Partial<Search> = {}) => {
        const ids = await search({ userIds: [viewer.id], viewerId: viewer.id, ...options });
        return new Set(ids.map((id) => names.get(id)));
      };
      const visible = ['own', 'shared', 'shared archived', 'shared hidden', 'shared offline'];

      await expect(find()).resolves.toEqual(new Set(visible));
      await expect(find({ isElevated: true })).resolves.toEqual(new Set([...visible, 'own locked']));
      await expect(find({ userIds: [viewer.id, partner.id], isElevated: true })).resolves.toEqual(
        new Set([...visible, 'own locked', 'partner']),
      );
    });
  });

  it('should keep trashed photos of others out of a search that includes trashed photos', async () => {
    const { ctx } = setup();
    const { user: viewer } = await ctx.newUser();
    const { user: owner } = await ctx.newUser();
    const { asset: own } = await ctx.newAsset({ ownerId: viewer.id, deletedAt: new Date() });
    const { asset: shared } = await ctx.newAsset({ ownerId: owner.id, deletedAt: new Date() });
    const { album } = await ctx.newAlbum({ ownerId: owner.id }, [shared.id]);
    await ctx.newAlbumUser({ albumId: album.id!, userId: viewer.id });
    await addEmbeddings([viewer.id, owner.id]);

    await expect(searchV3({ userIds: [viewer.id], viewerId: viewer.id }, {})).resolves.toEqual([own.id]);
  });

  it('should leave favorite and album searches on the vector index', () => {
    const userId = newUuid();
    const legacy = { userIds: [userId], embedding, sharedAlbumWithUserId: userId };
    const scope = { userIds: [userId], lockedOwnerId: userId, sharedAlbumWithUserId: userId };
    const albumIds = { any: [newUuid()] };
    const isFavorite = { eq: true };

    expect(getSharedAlbumScopeLegacy(legacy)).toEqual({ userIds: [userId], userId });
    expect(getSharedAlbumScopeLegacy({ ...legacy, isFavorite: false })).toBeUndefined();
    expect(getSharedAlbumScopeLegacy({ ...legacy, albumIds: albumIds.any })).toBeUndefined();
    expect(getSharedAlbumScope({ filter: {} }, scope)).toEqual({ userIds: [userId], userId, usesTextPattern: false });
    expect(getSharedAlbumScope({ filter: { or: [{ description: { like: 'a' } }] } }, scope)).toMatchObject({
      usesTextPattern: true,
    });
    for (const branch of [{ albumIds }, { isFavorite }]) {
      expect(getSharedAlbumScope({ filter: branch }, scope)).toBeUndefined();
      expect(getSharedAlbumScope({ filter: { or: [branch, { isOffline: { eq: true } }] } }, scope)).toBeUndefined();
    }
  });

  it("should match today's access rules for random libraries", { timeout: 60_000 }, async () => {
    const { ctx } = setup();
    let seed = 1;
    const random = (max: number) => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      return Math.floor((seed / 2_147_483_648) * max);
    };

    const users: string[] = [];
    for (let i = 0; i < 4; i++) {
      const { user } = await ctx.newUser();
      users.push(user.id);
    }
    const visibilities = Object.values(AssetVisibility);
    const assets: { id: string; ownerId: string; visibility: AssetVisibility; deletedAt: Date | null }[] = [];
    for (let i = 0; i < 60; i++) {
      const dto = {
        ownerId: users[random(4)],
        visibility: visibilities[random(8)] ?? AssetVisibility.Timeline,
        deletedAt: random(6) === 0 ? new Date() : null,
        isOffline: random(8) === 0,
      };
      const { asset } = await ctx.newAsset(dto);
      assets.push({ id: asset.id, ...dto });
    }
    const albums: { assetIds: Set<string>; members: Set<string>; isDeleted: boolean }[] = [];
    for (let i = 0; i < 8; i++) {
      const ownerId = users[random(4)];
      const assetIds = assets.filter(() => random(5) === 0).map(({ id }) => id);
      const { album } = await ctx.newAlbum({ ownerId }, assetIds);
      const members = new Set([ownerId]);
      for (const userId of users) {
        const membership = userId === ownerId ? 0 : random(4);
        if (membership < 2) {
          continue;
        }
        await ctx.newAlbumUser({ albumId: album.id!, userId, role: AlbumUserRole.Viewer });
        members.add(userId);
        if (membership !== 3) {
          continue;
        }

        await database.deleteFrom('album_user').where('albumId', '=', album.id!).where('userId', '=', userId).execute();
        members.delete(userId);
      }
      const isDeleted = random(4) === 0;
      if (isDeleted) {
        await ctx.softDeleteAlbum(album.id!);
      }
      albums.push({ assetIds: new Set(assetIds), members, isDeleted });
    }
    await addEmbeddings(users);

    for (const viewerId of users) {
      for (const userIds of [[viewerId], [viewerId, users.find((id) => id !== viewerId)!]]) {
        for (const isElevated of [false, true]) {
          for (const [isSharedAlbumSearchEnabled, withDeleted] of [
            [true, false],
            [true, true],
            [false, false],
          ]) {
            const canSee = (asset: (typeof assets)[number]) =>
              (userIds.includes(asset.ownerId) ||
                (isSharedAlbumSearchEnabled &&
                  albums.some(
                    (album) => !album.isDeleted && album.members.has(viewerId) && album.assetIds.has(asset.id),
                  ))) &&
              (asset.visibility !== AssetVisibility.Locked || (isElevated && asset.ownerId === viewerId)) &&
              (!asset.deletedAt || (withDeleted && userIds.includes(asset.ownerId)));
            const expected = await byDistance(assets.filter((asset) => canSee(asset)).map(({ id }) => id));
            const options = { userIds, viewerId, isElevated, withDeleted, isSharedAlbumSearchEnabled };
            const current = await searchAssetBuilderLegacy(database, {
              userIds,
              viewingUserId: viewerId,
              visibility: isElevated ? undefined : 'not-locked',
              withDeleted,
              sharedAlbumWithUserId: isSharedAlbumSearchEnabled ? viewerId : undefined,
            })
              .select('asset.id')
              .execute();

            expect(new Set(current.map(({ id }) => id))).toEqual(new Set(expected));
            if (isSharedAlbumSearchEnabled) {
              await expect(searchLegacy(options)).resolves.toEqual(expected);
              await expect(searchV3(options)).resolves.toEqual(expected);
            } else {
              const ids = [...(await searchLegacy(options)), ...(await searchV3(options))];
              expect(ids.filter((id) => !expected.includes(id))).toEqual([]);
            }
          }
        }
      }
    }
  });

  it.each([-1, 0, 1])('should fall back to the vector index when reltuples is %i', async (reltuples) => {
    const { ctx } = setup();
    const { user: viewer } = await ctx.newUser();
    for (let i = 0; i < 13; i++) {
      await ctx.newAsset({ ownerId: viewer.id });
    }

    const condition = await database.transaction().execute(async (trx) => {
      await sql`update pg_class set reltuples = ${reltuples} where oid = 'smart_search'::regclass`.execute(trx);
      const result = await prepareSmartSearch(trx, { userIds: [viewer.id], userId: viewer.id });
      await sql`update pg_class set reltuples = ${LIBRARY_SIZE} where oid = 'smart_search'::regclass`.execute(trx);
      return result;
    });
    expect(condition).toBeUndefined();
  });

  it('should plan every exact ranking for its own photos and leave other searches alone', async () => {
    const { ctx } = setup();
    const { user: viewer } = await ctx.newUser();
    const planCacheMode = (userIds: string[], usesTextPattern = false) =>
      database.transaction().execute(async (trx) => {
        await prepareSmartSearch(trx, { userIds, userId: viewer.id, usesTextPattern });
        const { rows } = await sql<{ mode: string }>`select current_setting('plan_cache_mode') as mode`.execute(trx);
        return rows[0].mode;
      });

    await expect(planCacheMode([viewer.id])).resolves.toBe('force_custom_plan');
    await expect(planCacheMode([viewer.id], true)).resolves.toBe('auto');
    await expect(planCacheMode([libraryOwnerId])).resolves.toBe('auto');
  });

  it('should keep using the vector index when the user sees many photos', async () => {
    const { ctx } = setup();
    const { user: viewer } = await ctx.newUser();
    const prepare = (userIds: string[]) =>
      database.transaction().execute((trx) => prepareSmartSearch(trx, { userIds, userId: viewer.id }));

    await expect(prepare([viewer.id])).resolves.toBeDefined();
    await expect(prepare([libraryOwnerId])).resolves.toBeUndefined();
  });
});
