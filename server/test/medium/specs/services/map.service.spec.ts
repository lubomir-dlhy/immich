import { Kysely, sql } from 'kysely';
import { AlbumUserRole, AssetVisibility } from 'src/enum.js';
import { AlbumRepository } from 'src/repositories/album.repository.js';
import { LoggingRepository } from 'src/repositories/logging.repository.js';
import { MapRepository } from 'src/repositories/map.repository.js';
import { PartnerRepository } from 'src/repositories/partner.repository.js';
import { DB } from 'src/schema/index.js';
import { MapService } from 'src/services/map.service.js';
import { newMediumService } from 'test/medium.factory.js';
import { factory } from 'test/small.factory.js';
import { getKyselyDB } from 'test/utils.js';

let defaultDatabase: Kysely<DB>;

const setup = (database = defaultDatabase) =>
  newMediumService(MapService, {
    database,
    real: [AlbumRepository, MapRepository, PartnerRepository],
    mock: [LoggingRepository],
  });

type Context = ReturnType<typeof setup>['ctx'];

const newGeoAsset = async (ctx: Context, dto: Parameters<Context['newAsset']>[0]) => {
  const { asset } = await ctx.newAsset(dto);
  await ctx.newExif({ assetId: asset.id, latitude: 48.1, longitude: 17.1, city: 'Bratislava', country: 'Slovakia' });
  return asset.id;
};

const newSharedAlbum = async (ctx: Context, ownerId: string, userId: string, assetIds: string[]) => {
  const { album } = await ctx.newAlbum({ ownerId }, assetIds);
  await ctx.newAlbumUser({ albumId: album.id, userId, role: AlbumUserRole.Viewer });
  return album;
};

const newUsers = async (ctx: Context) => {
  const { user } = await ctx.newUser();
  const { user: other } = await ctx.newUser();
  return { user, other, auth: factory.auth({ user: { id: user.id } }) };
};

const ids = (markers: { id: string }[]) => markers.map(({ id }) => id);

beforeAll(async () => {
  defaultDatabase = await getKyselyDB();
});

describe(MapService.name, () => {
  describe('getMapMarkers with shared albums', () => {
    it('should return own and shared photos by date, without other photos of the album owner', async () => {
      const { sut, ctx } = setup();
      const { user, other, auth } = await newUsers(ctx);
      const oldest = await newGeoAsset(ctx, { ownerId: user.id, fileCreatedAt: new Date('2020-01-01') });
      const middle = await newGeoAsset(ctx, { ownerId: other.id, fileCreatedAt: new Date('2021-01-01') });
      const newest = await newGeoAsset(ctx, { ownerId: user.id, fileCreatedAt: new Date('2022-01-01') });
      await newGeoAsset(ctx, { ownerId: other.id });
      const { asset: withoutLocation } = await ctx.newAsset({ ownerId: other.id });
      await ctx.newExif({ assetId: withoutLocation.id, city: null });
      await newSharedAlbum(ctx, other.id, user.id, [middle, withoutLocation.id]);

      const markers = await sut.getMapMarkers(auth, { withSharedAlbums: true });

      expect(ids(markers)).toEqual([newest, middle, oldest]);
      expect(markers[1]).toEqual({
        id: middle,
        lat: 48.1,
        lon: 17.1,
        city: 'Bratislava',
        state: null,
        country: 'Slovakia',
      });
      expect(ids(await sut.getMapMarkers(auth, {}))).toEqual([newest, oldest]);
    });

    it('should return a photo once when it is owned, from a partner or in several albums', async () => {
      const { sut, ctx } = setup();
      const { user, other, auth } = await newUsers(ctx);
      const { user: partner } = await ctx.newUser();
      await ctx.newPartner({ sharedById: partner.id, sharedWithId: user.id });
      const own = await newGeoAsset(ctx, { ownerId: user.id });
      const shared = await newGeoAsset(ctx, { ownerId: other.id });
      const fromPartner = await newGeoAsset(ctx, { ownerId: partner.id });
      const fromPartnerOnly = await newGeoAsset(ctx, { ownerId: partner.id });
      await newSharedAlbum(ctx, other.id, user.id, [own, shared, fromPartner]);
      await newSharedAlbum(ctx, other.id, user.id, [own, shared, fromPartner]);

      const withAlbums = await sut.getMapMarkers(auth, { withSharedAlbums: true });
      const withBoth = await sut.getMapMarkers(auth, { withSharedAlbums: true, withPartners: true });

      expect(ids(withAlbums).toSorted()).toEqual([own, shared, fromPartner].toSorted());
      expect(ids(withBoth).toSorted()).toEqual([own, shared, fromPartner, fromPartnerOnly].toSorted());
    });

    it('should hide trashed, locked, hidden and archived shared photos', async () => {
      const { sut, ctx } = setup();
      const { user, other, auth } = await newUsers(ctx);
      const own = await newGeoAsset(ctx, { ownerId: user.id });
      const ownArchived = await newGeoAsset(ctx, { ownerId: user.id, visibility: AssetVisibility.Archive });
      const offline = await newGeoAsset(ctx, { ownerId: other.id, isOffline: true });
      const unavailable = [
        await newGeoAsset(ctx, { ownerId: user.id, visibility: AssetVisibility.Locked }),
        await newGeoAsset(ctx, { ownerId: user.id, visibility: AssetVisibility.Hidden }),
        await newGeoAsset(ctx, { ownerId: user.id, deletedAt: new Date() }),
        await newGeoAsset(ctx, { ownerId: other.id, visibility: AssetVisibility.Archive }),
        await newGeoAsset(ctx, { ownerId: other.id, visibility: AssetVisibility.Locked }),
        await newGeoAsset(ctx, { ownerId: other.id, visibility: AssetVisibility.Hidden }),
        await newGeoAsset(ctx, { ownerId: other.id, deletedAt: new Date() }),
      ];
      await newSharedAlbum(ctx, other.id, user.id, [own, ownArchived, offline, ...unavailable]);

      const markers = await sut.getMapMarkers(auth, { withSharedAlbums: true });
      const withArchived = await sut.getMapMarkers(auth, { withSharedAlbums: true, isArchived: true });

      expect(ids(markers).toSorted()).toEqual([own, offline].toSorted());
      expect(ids(withArchived).toSorted()).toEqual([own, ownArchived, offline].toSorted());
    });

    it('should not return photos of deleted albums or albums the user was removed from', async () => {
      const { sut, ctx } = setup();
      const { user, other, auth } = await newUsers(ctx);
      const own = await newGeoAsset(ctx, { ownerId: user.id });
      const shared = await newGeoAsset(ctx, { ownerId: other.id });
      await newSharedAlbum(ctx, other.id, user.id, [shared]);
      const deleted = await newSharedAlbum(ctx, other.id, user.id, [await newGeoAsset(ctx, { ownerId: other.id })]);
      const removed = await newSharedAlbum(ctx, other.id, user.id, [await newGeoAsset(ctx, { ownerId: other.id })]);
      await ctx.softDeleteAlbum(deleted.id);
      await ctx.database
        .deleteFrom('album_user')
        .where('albumId', '=', removed.id)
        .where('userId', '=', user.id)
        .execute();

      const markers = await sut.getMapMarkers(auth, { withSharedAlbums: true });

      expect(ids(markers).toSorted()).toEqual([own, shared].toSorted());
    });

    it('should apply the favorite and date filters to own and shared photos', async () => {
      const { sut, ctx } = setup();
      const { user, other, auth } = await newUsers(ctx);
      const albumAssets: string[] = [];
      const matching: string[] = [];
      for (const ownerId of [user.id, other.id]) {
        const match = await newGeoAsset(ctx, { ownerId, isFavorite: true, fileCreatedAt: new Date('2021-06-01') });
        matching.push(match);
        albumAssets.push(
          match,
          await newGeoAsset(ctx, { ownerId, isFavorite: false, fileCreatedAt: new Date('2021-06-01') }),
          await newGeoAsset(ctx, { ownerId, isFavorite: true, fileCreatedAt: new Date('2020-06-01') }),
          await newGeoAsset(ctx, { ownerId, isFavorite: true, fileCreatedAt: new Date('2022-06-01') }),
        );
      }
      await newSharedAlbum(ctx, other.id, user.id, albumAssets);

      const markers = await sut.getMapMarkers(auth, {
        withSharedAlbums: true,
        isFavorite: true,
        fileCreatedAfter: new Date('2021-01-01'),
        fileCreatedBefore: new Date('2021-12-31'),
      });

      expect(ids(markers).toSorted()).toEqual(matching.toSorted());
    });

    it('should not read the photos of the whole server', async () => {
      await defaultDatabase.transaction().execute(async (trx) => {
        const { sut, ctx } = setup(trx);
        const { user, other, auth } = await newUsers(ctx);
        const own = await newGeoAsset(ctx, { ownerId: user.id });
        const shared = await newGeoAsset(ctx, { ownerId: other.id });
        await newSharedAlbum(ctx, other.id, user.id, [shared]);
        await sql`
          insert into asset ("ownerId", type, "originalPath", "fileCreatedAt", "fileModifiedAt", checksum, "checksumAlgorithm", "originalFileName", "localDateTime")
          select ${other.id}, 'IMAGE', n::text, now(), now(), decode(md5(n::text), 'hex'), 'sha1', n::text, now()
          from generate_series(1, 5000) n
        `.execute(trx);
        await sql`
          insert into asset_exif ("assetId", latitude, longitude)
          select id, 48, 17 from asset where "ownerId" = ${other.id} on conflict do nothing
        `.execute(trx);
        await sql`analyze asset, asset_exif, album_asset`.execute(trx);
        await sql`set local max_parallel_workers_per_gather = 0`.execute(trx);

        const getRowsRead = async () => {
          const { rows } = await sql<{ count: number }>`
            select (seq_tup_read + idx_tup_fetch)::int as count
            from pg_stat_xact_user_tables where relid = 'asset'::regclass
          `.execute(trx);
          return rows[0].count;
        };

        const before = await getRowsRead();
        const markers = await sut.getMapMarkers(auth, { withSharedAlbums: true });
        const rowsRead = (await getRowsRead()) - before;

        expect(ids(markers).toSorted()).toEqual([own, shared].toSorted());
        expect(rowsRead).toBeLessThan(50);
      });
    });
  });
});
