import { Kysely, sql } from 'kysely';
import { SearchFilter } from 'src/dtos/search.dto.js';
import { AlbumUserRole, AssetVisibility, VectorIndex } from 'src/enum.js';
import { DatabaseRepository, getVectorExtension, probes } from 'src/repositories/database.repository.js';
import { LoggingRepository } from 'src/repositories/logging.repository.js';
import { SearchRepository } from 'src/repositories/search.repository.js';
import { DB } from 'src/schema/index.js';
import { BaseService } from 'src/services/base.service.js';
import { vectorIndexQuery } from 'src/utils/database.js';
import { prepareSmartSearch } from 'src/utils/shared-album-smart-search.js';
import { newMediumService } from 'test/medium.factory.js';
import { getKyselyDB } from 'test/utils.js';

const LIBRARY_SIZE = 3000;
const LISTS = 16;
const notTrashed: SearchFilter = { trashedAt: { eq: null } };

interface Search {
  userIds: string[];
  viewerId: string;
  isElevated?: boolean;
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

const searchLegacy = async ({ userIds, viewerId, isElevated, isSharedAlbumSearchEnabled = true }: Search) => {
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
        sharedAlbumWithUserId: isSharedAlbumSearchEnabled ? viewerId : undefined,
      },
    );
    ids.push(...result.items.map(({ id }) => id));
    hasNextPage = result.hasNextPage;
  }
  return ids;
};

const searchV3 = async (
  { userIds, viewerId, isElevated, isSharedAlbumSearchEnabled = true }: Search,
  filter: SearchFilter = notTrashed,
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
});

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

  it('should not narrow a search of an album outside the shared scope', async () => {
    const { ctx } = setup();
    const { user: viewer } = await ctx.newUser();
    const { user: owner } = await ctx.newUser();
    const { asset } = await ctx.newAsset({ ownerId: owner.id });
    const { album } = await ctx.newAlbum({ ownerId: owner.id }, [asset.id]);
    await addEmbeddings([owner.id]);

    probes[VectorIndex.Clip] = LISTS;
    onTestFinished(() => void (probes[VectorIndex.Clip] = 1));

    const options = { userIds: [viewer.id], viewerId: viewer.id };
    const albumIds = { any: [album.id!] };
    await expect(searchV3(options, { albumIds })).resolves.toEqual([asset.id]);
    await expect(searchV3(options, { or: [{ albumIds }, { isOffline: { eq: true } }] })).resolves.toEqual([asset.id]);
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
