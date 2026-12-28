import { Kysely, sql } from 'kysely';
import { AlbumRepository } from 'src/repositories/album.repository.js';
import { LoggingRepository } from 'src/repositories/logging.repository.js';
import { DB } from 'src/schema/index.js';
import { BaseService } from 'src/services/base.service.js';
import { newMediumService } from 'test/medium.factory.js';
import { getKyselyDB } from 'test/utils.js';

let defaultDatabase: Kysely<DB>;

const setup = () => {
  const { ctx } = newMediumService(BaseService, {
    database: defaultDatabase,
    real: [],
    mock: [LoggingRepository],
  });
  return { ctx, sut: ctx.get(AlbumRepository) };
};

const getCover = async (id: string) => {
  const { albumThumbnailAssetId } = await defaultDatabase
    .selectFrom('album')
    .select('albumThumbnailAssetId')
    .where('id', '=', id)
    .executeTakeFirstOrThrow();
  return albumThumbnailAssetId;
};

beforeAll(async () => {
  defaultDatabase = await getKyselyDB();
});

describe(AlbumRepository.name, () => {
  describe('getUserIds', () => {
    it('should return the owner and shared users of the album', async () => {
      const { ctx, sut } = setup();
      const { album, owner, sharedWith } = await ctx.newSharedAlbum();
      await ctx.newSharedAlbum();

      const userIds = await sut.getUserIds(album.id);

      expect(userIds.toSorted()).toEqual([owner.id, sharedWith.id].toSorted());
    });

    it('should return no users for a deleted album', async () => {
      const { ctx, sut } = setup();
      const { album, owner } = await ctx.newSharedAlbum();
      await sut.softDeleteAll(owner.id);

      const userIds = await sut.getUserIds(album.id);

      expect(userIds).toEqual([]);
    });
  });

  describe('updateThumbnails', () => {
    beforeEach(async () => {
      await defaultDatabase.deleteFrom('album').execute();
    });

    it('should replace a trashed cover with the newest remaining asset', async () => {
      const { ctx, sut } = setup();
      const { user } = await ctx.newUser();
      const { asset: oldest } = await ctx.newAsset({ ownerId: user.id, fileCreatedAt: new Date('2020-01-01') });
      const { asset: newest } = await ctx.newAsset({ ownerId: user.id, fileCreatedAt: new Date('2022-01-01') });
      const { asset: trashed } = await ctx.newAsset({
        ownerId: user.id,
        fileCreatedAt: new Date('2023-01-01'),
        deletedAt: new Date(),
      });
      await ctx.newAsset({ ownerId: user.id, fileCreatedAt: new Date('2024-01-01') });
      const { album } = await ctx.newAlbum({ ownerId: user.id, albumThumbnailAssetId: trashed.id }, [
        oldest.id,
        newest.id,
        trashed.id,
      ]);

      await expect(sut.updateThumbnails()).resolves.toBe(1);

      await expect(getCover(album.id)).resolves.toBe(newest.id);
      await expect(sut.updateThumbnails()).resolves.toBe(0);
    });

    it('should clear the cover of an album without remaining assets', async () => {
      const { ctx, sut } = setup();
      const { user } = await ctx.newUser();
      const { asset } = await ctx.newAsset({ ownerId: user.id, deletedAt: new Date() });
      const { album } = await ctx.newAlbum({ ownerId: user.id, albumThumbnailAssetId: asset.id }, [asset.id]);

      await expect(sut.updateThumbnails()).resolves.toBe(1);

      await expect(getCover(album.id)).resolves.toBeNull();
      await expect(sut.updateThumbnails()).resolves.toBe(0);
    });

    it('should not walk newer assets outside the album to find a cover', async () => {
      const { ctx } = setup();
      const { user } = await ctx.newUser();
      const { asset } = await ctx.newAsset({ ownerId: user.id, fileCreatedAt: new Date('2010-01-01') });
      const { album: oldAlbum } = await ctx.newAlbum({ ownerId: user.id }, [asset.id]);
      const { album: newAlbum } = await ctx.newAlbum({ ownerId: user.id, albumThumbnailAssetId: asset.id }, [asset.id]);

      await defaultDatabase.transaction().execute(async (trx) => {
        await sql`
          with inserted as (
            insert into asset ("ownerId", type, "originalPath", "fileCreatedAt", "fileModifiedAt", "localDateTime", checksum, "checksumAlgorithm", "originalFileName")
            select "ownerId", type, "originalPath", date, date, date, decode(md5(n::text), 'hex'), "checksumAlgorithm", "originalFileName"
            from asset, generate_series(1, 5000) n, lateral (
              select case when n <= 200 then timestamptz '2000-01-01' else timestamptz '2020-01-01' end + n * interval '1 minute' as date
            ) dates
            where id = ${asset.id}
            returning id, "fileCreatedAt"
          )
          insert into album_asset ("albumId", "assetId")
          select case when "fileCreatedAt" < '2010-01-01' then ${oldAlbum.id}::uuid else ${newAlbum.id}::uuid end, id
          from inserted`.execute(trx);
        await sql`analyze asset, album_asset, album`.execute(trx);

        await expect(new AlbumRepository(trx).updateThumbnails()).resolves.toBe(1);

        const { rows } = await sql<{ entriesRead: number }>`
          select pg_stat_get_xact_tuples_returned('"asset_fileCreatedAt_idx"'::regclass)::int as "entriesRead"
        `.execute(trx);
        expect(rows[0].entriesRead).toBe(0);
      });

      await expect(getCover(oldAlbum.id)).resolves.toBe(asset.id);
    });
  });
});
