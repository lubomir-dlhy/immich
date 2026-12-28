import { Insertable, Kysely, sql } from 'kysely';
import { chunk } from 'lodash-es';
import { JOBS_LIBRARY_PAGINATION_SIZE } from 'src/constants.js';
import { AssetFileType, AssetOrder, AssetOrderBy, AssetStatus, AssetType, AssetVisibility } from 'src/enum.js';
import { AssetRepository, BoundingBox } from 'src/repositories/asset.repository.js';
import { LibraryRepository } from 'src/repositories/library.repository.js';
import { LoggingRepository } from 'src/repositories/logging.repository.js';
import { DB } from 'src/schema/index.js';
import { AssetTable } from 'src/schema/tables/asset.table.js';
import { BaseService } from 'src/services/base.service.js';
import { mediumFactory, newMediumService } from 'test/medium.factory.js';
import { factory } from 'test/small.factory.js';
import { getKyselyDB } from 'test/utils.js';

let defaultDatabase: Kysely<DB>;

const POSTGRES_INT_MAX = 2_147_483_647;

const setup = (database = defaultDatabase) => {
  const { ctx } = newMediumService(BaseService, {
    database,
    real: [],
    mock: [LoggingRepository],
  });
  return { ctx, sut: ctx.get(AssetRepository) };
};

beforeAll(async () => {
  defaultDatabase = await getKyselyDB();
});

const newExternalLibrary = async (ctx: ReturnType<typeof setup>['ctx']) => {
  const { user } = await ctx.newUser();
  return ctx
    .get(LibraryRepository)
    .create({ ownerId: user.id, name: 'library', importPaths: [], exclusionPatterns: [] });
};

const collectPaths = async (assets: AsyncIterable<{ originalPath: string }[]>) => {
  const batches: string[][] = [];
  for await (const batch of assets) {
    batches.push(batch.map(({ originalPath }) => originalPath));
  }
  return batches;
};

// Metadata extraction is repeatable: probing improves, files get repaired,
// and a re-run has to be able to correct what an earlier run stored.
const audioRow = (assetId: string, n: number) => ({
  assetId,
  bitrate: 100_000 + n,
  index: n,
  profile: n,
  codecName: `codec-${n}`,
});

const videoRow = (assetId: string, n: number) => ({
  assetId,
  bitrate: 200_000 + n,
  frameCount: 300 + n,
  timeBase: 600 + n,
  timeBaseNum: 1 + n,
  index: n,
  profile: n,
  level: n,
  colorPrimaries: n,
  colorTransfer: n,
  colorMatrix: n,
  dvProfile: n,
  dvLevel: n,
  dvBlSignalCompatibilityId: n,
  codecName: `vcodec-${n}`,
  formatName: `format-${n}`,
  formatLongName: `format long ${n}`,
  pixelFormat: `pixfmt-${n}`,
  isFragmented: n % 2 === 0,
});

const keyframeRow = (assetId: string, n: number) => ({
  assetId,
  pts: [n],
  accDuration: [n],
  ownDuration: [n],
  totalDuration: 1000 + n,
  packetCount: 10 + n,
  outputFrames: 20 + n,
});

describe(AssetRepository.name, () => {
  describe('deleteFile', () => {
    it('should delete only the requested asset and file type', async () => {
      const { ctx, sut } = setup();
      const { user } = await ctx.newUser();
      const { asset } = await ctx.newAsset({ ownerId: user.id });
      const { asset: other } = await ctx.newAsset({ ownerId: user.id });
      await sut.upsertFiles([
        { assetId: asset.id, type: AssetFileType.Sidecar, path: '/photos/photo.jpg.xmp' },
        { assetId: asset.id, type: AssetFileType.Thumbnail, path: '/photos/thumbnail.jpg' },
        { assetId: other.id, type: AssetFileType.Sidecar, path: '/photos/other.jpg.xmp' },
      ]);

      await sut.deleteFile({ assetId: asset.id, type: AssetFileType.Sidecar });

      await expect(
        ctx.database
          .selectFrom('asset_file')
          .where('assetId', 'in', [asset.id, other.id])
          .select('path')
          .orderBy('path')
          .execute(),
      ).resolves.toEqual([{ path: '/photos/other.jpg.xmp' }, { path: '/photos/thumbnail.jpg' }]);
    });
  });

  describe('getTimeBuckets', () => {
    it('should only include shared-album assets of other users in an unfiltered person timeline', async () => {
      const { ctx, sut } = setup();
      const { user: viewer } = await ctx.newUser();
      const { user: owner } = await ctx.newUser();
      const auth = factory.auth({ user: { id: viewer.id } });
      const { person } = await ctx.newPerson({ ownerId: viewer.id });
      const personGroupId = person.personGroupId!;

      const newSharedAsset = async (dto: Partial<Insertable<AssetTable>>) => {
        const { asset } = await ctx.newAsset({ ownerId: owner.id, localDateTime: new Date('1970-02-12'), ...dto });
        await ctx.newExif({ assetId: asset.id, make: 'Canon' });
        await ctx.newAssetFace({ assetId: asset.id, personGroupId });
        return asset;
      };
      const timelineAsset = await newSharedAsset({});
      const archivedAsset = await newSharedAsset({ visibility: AssetVisibility.Archive });
      const trashedAsset = await newSharedAsset({ deletedAt: new Date(), isFavorite: true });
      const { album } = await ctx.newAlbum({ ownerId: owner.id }, [
        timelineAsset.id,
        archivedAsset.id,
        trashedAsset.id,
      ]);
      await ctx.newAlbumUser({ albumId: album.id, userId: viewer.id });

      const options = { userIds: [viewer.id], personId: personGroupId };
      await expect(sut.getTimeBuckets(options, auth)).resolves.toEqual([{ count: 1, timeBucket: '1970-02-01' }]);
      await expect(sut.getTimeBuckets({ ...options, isTrashed: true }, auth)).resolves.toEqual([]);
      await expect(sut.getTimeBuckets({ ...options, isFavorite: true }, auth)).resolves.toEqual([]);
      await expect(sut.getTimeBuckets({ ...options, visibility: AssetVisibility.Archive }, auth)).resolves.toEqual([]);
    });
  });

  describe('getTimeBucket', () => {
    it('should order assets by local day first and fileCreatedAt within each day', async () => {
      const { ctx, sut } = setup();
      const { user } = await ctx.newUser();
      const auth = factory.auth({ user: { id: user.id } });

      const [{ asset: previousLocalDayAsset }, { asset: nextLocalDayEarlierAsset }, { asset: nextLocalDayLaterAsset }] =
        await Promise.all([
          ctx.newAsset({
            ownerId: user.id,
            fileCreatedAt: new Date('2026-03-09T00:30:00.000Z'),
            localDateTime: new Date('2026-03-08T22:30:00.000Z'),
          }),
          ctx.newAsset({
            ownerId: user.id,
            fileCreatedAt: new Date('2026-03-08T23:30:00.000Z'),
            localDateTime: new Date('2026-03-09T01:30:00.000Z'),
          }),
          ctx.newAsset({
            ownerId: user.id,
            fileCreatedAt: new Date('2026-03-08T23:45:00.000Z'),
            localDateTime: new Date('2026-03-09T01:45:00.000Z'),
          }),
        ]);

      await Promise.all([
        ctx.newExif({ assetId: previousLocalDayAsset.id, timeZone: 'UTC-2' }),
        ctx.newExif({ assetId: nextLocalDayEarlierAsset.id, timeZone: 'UTC+2' }),
        ctx.newExif({ assetId: nextLocalDayLaterAsset.id, timeZone: 'UTC+2' }),
      ]);

      const descendingBucket = await sut.getTimeBucket(
        '2026-03-01',
        { order: AssetOrder.Desc, userIds: [user.id], visibility: AssetVisibility.Timeline },
        auth,
      );
      expect(JSON.parse(descendingBucket.assets)).toEqual(
        expect.objectContaining({
          id: [nextLocalDayLaterAsset.id, nextLocalDayEarlierAsset.id, previousLocalDayAsset.id],
        }),
      );

      const ascendingBucket = await sut.getTimeBucket(
        '2026-03-01',
        { order: AssetOrder.Asc, userIds: [user.id], visibility: AssetVisibility.Timeline },
        auth,
      );
      expect(JSON.parse(ascendingBucket.assets)).toEqual(
        expect.objectContaining({
          id: [previousLocalDayAsset.id, nextLocalDayEarlierAsset.id, nextLocalDayLaterAsset.id],
        }),
      );
    });

    it('should order assets by originalFileName when fileCreatedAt is the same (takenAt)', async () => {
      const { ctx, sut } = setup();
      const { user } = await ctx.newUser();
      const auth = factory.auth({ user: { id: user.id } });

      // create all the fake photos
      const [
        { asset: time1DSC0001Asset },
        { asset: time1DSC0002Asset },
        { asset: time2DSC0003Asset },
        { asset: time2DSC0004Asset },
      ] = await Promise.all([
        // both at 12:30AM
        ctx.newAsset({
          ownerId: user.id,
          fileCreatedAt: new Date('2026-03-09T00:30:00.000Z'),
          localDateTime: new Date('2026-03-09T00:30:00.000Z'),
          originalFileName: 'DSC0001.jpg',
        }),
        ctx.newAsset({
          ownerId: user.id,
          fileCreatedAt: new Date('2026-03-09T00:30:00.000Z'),
          localDateTime: new Date('2026-03-09T00:30:00.000Z'),
          originalFileName: 'DSC0002.jpg',
        }),
        // both at 1:45AM
        ctx.newAsset({
          ownerId: user.id,
          fileCreatedAt: new Date('2026-03-09T01:45:00.000Z'),
          localDateTime: new Date('2026-03-09T01:45:00.000Z'),
          originalFileName: 'DSC0003.jpg',
        }),
        ctx.newAsset({
          ownerId: user.id,
          fileCreatedAt: new Date('2026-03-09T01:45:00.000Z'),
          localDateTime: new Date('2026-03-09T01:45:00.000Z'),
          originalFileName: 'DSC0004.jpg',
        }),
      ]);

      // even though im not gonna do anything with these it's required!
      await Promise.all([
        ctx.newExif({ assetId: time1DSC0001Asset.id, timeZone: 'UTC+2' }),
        ctx.newExif({ assetId: time1DSC0002Asset.id, timeZone: 'UTC+2' }),
        ctx.newExif({ assetId: time2DSC0003Asset.id, timeZone: 'UTC+2' }),
        ctx.newExif({ assetId: time2DSC0004Asset.id, timeZone: 'UTC+2' }),
      ]);

      // check the values given by the bucket when descending
      const descendingBucket = await sut.getTimeBucket(
        '2026-03-01',
        {
          order: AssetOrder.Desc,
          userIds: [user.id],
          visibility: AssetVisibility.Timeline,
          orderBy: AssetOrderBy.TakenAt,
        },
        auth,
      );
      // make sure they're ordered correctly
      expect(JSON.parse(descendingBucket.assets)).toEqual(
        expect.objectContaining({
          id: [time2DSC0004Asset.id, time2DSC0003Asset.id, time1DSC0002Asset.id, time1DSC0001Asset.id],
        }),
      );

      // now do the same when ascending
      const ascendingBucket = await sut.getTimeBucket(
        '2026-03-01',
        {
          order: AssetOrder.Asc,
          userIds: [user.id],
          visibility: AssetVisibility.Timeline,
          orderBy: AssetOrderBy.TakenAt,
        },
        auth,
      );
      expect(JSON.parse(ascendingBucket.assets)).toEqual(
        expect.objectContaining({
          id: [time1DSC0001Asset.id, time1DSC0002Asset.id, time2DSC0003Asset.id, time2DSC0004Asset.id],
        }),
      );
    });

    it('should order assets by originalFileName when fileCreatedAt is the same (createdAt)', async () => {
      const { ctx, sut } = setup();
      const { user } = await ctx.newUser();
      const auth = factory.auth({ user: { id: user.id } });

      // create all the fake photos
      const [
        { asset: time1DSC0001Asset },
        { asset: time1DSC0002Asset },
        { asset: time2DSC0003Asset },
        { asset: time2DSC0004Asset },
      ] = await Promise.all([
        // createdAt = uploadedAt, fileCreatedAt = file metadata
        // both at 12:30AM
        ctx.newAsset({
          ownerId: user.id,
          fileCreatedAt: new Date('2026-03-09T00:30:00.000Z'),
          localDateTime: new Date('2026-03-09T00:30:00.000Z'),
          createdAt: new Date('2026-03-09T00:30:00.000Z'),
          originalFileName: 'DSC0001.jpg',
        }),
        ctx.newAsset({
          ownerId: user.id,
          fileCreatedAt: new Date('2026-03-09T00:30:00.000Z'),
          localDateTime: new Date('2026-03-09T00:30:00.000Z'),
          createdAt: new Date('2026-03-09T00:30:00.000Z'),
          originalFileName: 'DSC0002.jpg',
        }),
        // both at 1:45AM
        ctx.newAsset({
          ownerId: user.id,
          fileCreatedAt: new Date('2026-03-09T01:45:00.000Z'),
          localDateTime: new Date('2026-03-09T01:45:00.000Z'),
          createdAt: new Date('2026-03-09T01:45:00.000Z'),
          originalFileName: 'DSC0003.jpg',
        }),
        ctx.newAsset({
          ownerId: user.id,
          fileCreatedAt: new Date('2026-03-09T01:45:00.000Z'),
          localDateTime: new Date('2026-03-09T01:45:00.000Z'),
          createdAt: new Date('2026-03-09T01:45:00.000Z'),
          originalFileName: 'DSC0004.jpg',
        }),
      ]);

      // even though im not gonna do anything with these it's required!
      await Promise.all([
        ctx.newExif({ assetId: time1DSC0001Asset.id, timeZone: 'UTC+2' }),
        ctx.newExif({ assetId: time1DSC0002Asset.id, timeZone: 'UTC+2' }),
        ctx.newExif({ assetId: time2DSC0003Asset.id, timeZone: 'UTC+2' }),
        ctx.newExif({ assetId: time2DSC0004Asset.id, timeZone: 'UTC+2' }),
      ]);

      // check the values given by the bucket when descending
      const descendingBucket = await sut.getTimeBucket(
        '2026-03-01',
        {
          order: AssetOrder.Desc,
          userIds: [user.id],
          visibility: AssetVisibility.Timeline,
          orderBy: AssetOrderBy.CreatedAt,
        },
        auth,
      );
      // make sure they're ordered correctly
      expect(JSON.parse(descendingBucket.assets)).toEqual(
        expect.objectContaining({
          id: [time2DSC0004Asset.id, time2DSC0003Asset.id, time1DSC0002Asset.id, time1DSC0001Asset.id],
        }),
      );

      // now do the same when ascending
      const ascendingBucket = await sut.getTimeBucket(
        '2026-03-01',
        {
          order: AssetOrder.Asc,
          userIds: [user.id],
          visibility: AssetVisibility.Timeline,
          orderBy: AssetOrderBy.CreatedAt,
        },
        auth,
      );
      expect(JSON.parse(ascendingBucket.assets)).toEqual(
        expect.objectContaining({
          id: [time1DSC0001Asset.id, time1DSC0002Asset.id, time2DSC0003Asset.id, time2DSC0004Asset.id],
        }),
      );
    });
  });

  describe('getTimeBuckets and getTimeBucket with a map area', () => {
    const world = { west: -180, south: -90, east: 180, north: 90 };
    const places = {
      prague: [50.0755, 14.4378],
      newYork: [40.7128, -74.006],
      tokyo: [35.6762, 139.6503],
      bali: [-8.3405, 115.092],
      sydney: [-33.8688, 151.2093],
      auckland: [-36.8509, 174.7645],
      honolulu: [21.3099, -157.8581],
      dateLine: [10, 180],
      southPole: [-90, 0],
    };
    type Place = keyof typeof places;

    const newPlaces = async (ctx: ReturnType<typeof setup>['ctx'], ownerId: string) => {
      const names = new Map<string, Place>();
      for (const [name, [latitude, longitude]] of Object.entries(places)) {
        const { asset } = await ctx.newAsset({ ownerId, localDateTime: new Date('1970-02-12') });
        await ctx.newExif({ assetId: asset.id, latitude, longitude });
        names.set(asset.id, name as Place);
      }
      return names;
    };

    it.each<{ area: string; bbox: BoundingBox; expected: Place[] }>([
      { area: 'the whole world', bbox: world, expected: Object.keys(places) as Place[] },
      {
        area: 'almost the whole world',
        bbox: { west: -170, south: -80, east: 179, north: 80 },
        expected: ['prague', 'newYork', 'tokyo', 'bali', 'sydney', 'auckland', 'honolulu'],
      },
      {
        area: 'a wide area across the date line',
        bbox: { west: 139.6503, south: -40, east: -157.8581, north: 40 },
        expected: ['tokyo', 'sydney', 'auckland', 'honolulu', 'dateLine'],
      },
      {
        area: 'a tall and narrow area',
        bbox: { west: 14, south: -90, east: 15, north: 90 },
        expected: ['prague'],
      },
      {
        area: 'a small area across the date line',
        bbox: { west: 179.5, south: 9.5, east: -179.5, north: 10 },
        expected: ['dateLine'],
      },
      { area: 'a city', bbox: { west: 139, south: 35, east: 140, north: 36 }, expected: ['tokyo'] },
      {
        area: 'a single point',
        bbox: { west: 115.092, south: -8.3405, east: 115.092, north: -8.3405 },
        expected: ['bali'],
      },
    ])('should return exactly the photos inside $area', async ({ bbox, expected }) => {
      const { ctx, sut } = setup();
      const { user } = await ctx.newUser();
      const { user: other } = await ctx.newUser();
      const auth = factory.auth({ user: { id: user.id } });
      const names = await newPlaces(ctx, user.id);
      await newPlaces(ctx, other.id);
      const { asset: withoutLocation } = await ctx.newAsset({
        ownerId: user.id,
        localDateTime: new Date('1970-02-12'),
      });
      await ctx.newExif({ assetId: withoutLocation.id, make: 'Canon' });

      const options = { userIds: [user.id], visibility: AssetVisibility.Timeline, withStacked: true, bbox };
      const buckets = await sut.getTimeBuckets(options, auth);
      const { assets } = await sut.getTimeBucket('1970-02-01', options, auth);

      const ids: string[] = JSON.parse(assets).id;
      expect(ids).toHaveLength(expected.length);
      expect(new Set(ids.map((id) => names.get(id)))).toEqual(new Set(expected));
      expect(buckets).toEqual([{ timeBucket: '1970-02-01', count: expected.length }]);
    });

    it('should read only the own photos for a large area and only the nearby photos for a small one', async () => {
      await defaultDatabase.transaction().execute(async (trx) => {
        const { ctx, sut } = setup(trx);
        const { user } = await ctx.newUser();
        const { user: other } = await ctx.newUser();
        await newPlaces(ctx, user.id);
        await sql`
          insert into asset ("ownerId", type, "originalPath", "fileCreatedAt", "fileModifiedAt", checksum, "checksumAlgorithm", "originalFileName", "localDateTime")
          select ${other.id}, 'IMAGE', n::text, now(), now(), decode(md5(n::text), 'hex'), 'sha1', n::text, now()
          from generate_series(1, 5000) n
        `.execute(trx);
        await sql`
          insert into asset_exif ("assetId", latitude, longitude)
          select id, 48, 17 from asset where "ownerId" = ${other.id}
        `.execute(trx);
        await sql`analyze asset, asset_exif`.execute(trx);
        await sql`set local max_parallel_workers_per_gather = 0`.execute(trx);

        const getRowsRead = async () => {
          const { rows } = await sql<{ count: number }>`
            select sum(seq_tup_read + idx_tup_fetch)::int as count
            from pg_stat_xact_user_tables where relid in ('asset'::regclass, 'asset_exif'::regclass)
          `.execute(trx);
          return rows[0].count;
        };
        const getPhotos = async (userId: string, bbox: BoundingBox) => {
          const before = await getRowsRead();
          const buckets = await sut.getTimeBuckets(
            { userIds: [userId], visibility: AssetVisibility.Timeline, bbox },
            factory.auth({ user: { id: userId } }),
          );
          const rowsRead = (await getRowsRead()) - before;
          return { rowsRead, photos: buckets.reduce((sum, { count }) => sum + count, 0) };
        };

        const large = await getPhotos(user.id, world);
        expect(large.photos).toBe(Object.keys(places).length);
        expect(large.rowsRead).toBeLessThan(100);

        const small = await getPhotos(other.id, { west: 14, south: 50, east: 15, north: 51 });
        expect(small.photos).toBe(0);
        expect(small.rowsRead).toBeLessThan(100);
      });
    });
  });

  describe('upsertExif', () => {
    it('should replace stored audio metadata on a second extraction', async () => {
      const { ctx, sut } = setup();
      const { user } = await ctx.newUser();
      const { asset } = await ctx.newAsset({ ownerId: user.id });

      await sut.upsertExif({
        exif: { assetId: asset.id, description: 'first' },
        audio: audioRow(asset.id, 2),
        lockedPropertiesBehavior: 'skip',
      });
      await sut.upsertExif({
        exif: { assetId: asset.id, description: 'second' },
        audio: audioRow(asset.id, 1),
        lockedPropertiesBehavior: 'skip',
      });

      await expect(
        ctx.database.selectFrom('asset_audio').selectAll().where('assetId', '=', asset.id).executeTakeFirstOrThrow(),
      ).resolves.toEqual(audioRow(asset.id, 1));
    });

    it('should replace stored video metadata on a second extraction', async () => {
      const { ctx, sut } = setup();
      const { user } = await ctx.newUser();
      const { asset } = await ctx.newAsset({ ownerId: user.id });

      await sut.upsertExif({
        exif: { assetId: asset.id, description: 'first' },
        video: videoRow(asset.id, 2),
        lockedPropertiesBehavior: 'skip',
      });
      await sut.upsertExif({
        exif: { assetId: asset.id, description: 'second' },
        video: videoRow(asset.id, 1),
        lockedPropertiesBehavior: 'skip',
      });

      await expect(
        ctx.database.selectFrom('asset_video').selectAll().where('assetId', '=', asset.id).executeTakeFirstOrThrow(),
      ).resolves.toEqual(videoRow(asset.id, 1));
    });

    it('should replace stored keyframe metadata on a second extraction', async () => {
      const { ctx, sut } = setup();
      const { user } = await ctx.newUser();
      const { asset } = await ctx.newAsset({ ownerId: user.id });

      await sut.upsertExif({
        exif: { assetId: asset.id, description: 'first' },
        keyframes: keyframeRow(asset.id, 2),
        lockedPropertiesBehavior: 'skip',
      });
      await sut.upsertExif({
        exif: { assetId: asset.id, description: 'second' },
        keyframes: keyframeRow(asset.id, 1),
        lockedPropertiesBehavior: 'skip',
      });

      await expect(
        ctx.database.selectFrom('asset_keyframe').selectAll().where('assetId', '=', asset.id).executeTakeFirstOrThrow(),
      ).resolves.toEqual(keyframeRow(asset.id, 1));
    });

    it('should store a video bitrate above the signed 32-bit integer range', async () => {
      const { ctx, sut } = setup();
      const { user } = await ctx.newUser();
      const { asset } = await ctx.newAsset({ ownerId: user.id });
      const video = { ...videoRow(asset.id, 1), bitrate: POSTGRES_INT_MAX + 1 };

      await sut.upsertExif({
        exif: { assetId: asset.id, description: 'first' },
        video,
        lockedPropertiesBehavior: 'skip',
      });

      await expect(
        ctx.database.selectFrom('asset_video').selectAll().where('assetId', '=', asset.id).executeTakeFirstOrThrow(),
      ).resolves.toEqual(video);
    });

    it.each([
      { pts: [POSTGRES_INT_MAX + 1] },
      { accDuration: [POSTGRES_INT_MAX + 1] },
      { ownDuration: [POSTGRES_INT_MAX + 1] },
      { totalDuration: POSTGRES_INT_MAX + 1 },
    ])('should store keyframe %j above the signed 32-bit integer range', async (columnAboveIntegerRange) => {
      const { ctx, sut } = setup();
      const { user } = await ctx.newUser();
      const { asset } = await ctx.newAsset({ ownerId: user.id });
      const keyframes = { ...keyframeRow(asset.id, 1), ...columnAboveIntegerRange };

      await sut.upsertExif({
        exif: { assetId: asset.id, description: 'first' },
        keyframes,
        lockedPropertiesBehavior: 'skip',
      });

      await expect(
        ctx.database.selectFrom('asset_keyframe').selectAll().where('assetId', '=', asset.id).executeTakeFirstOrThrow(),
      ).resolves.toEqual(keyframes);
    });

    // A probe that could not read a stream sends no object at all, and that must
    // not be read as "delete what is already known".
    it('should leave stored media metadata alone when an extraction omits it', async () => {
      const { ctx, sut } = setup();
      const { user } = await ctx.newUser();
      const { asset } = await ctx.newAsset({ ownerId: user.id });

      await sut.upsertExif({
        exif: { assetId: asset.id, description: 'first' },
        audio: audioRow(asset.id, 2),
        lockedPropertiesBehavior: 'skip',
      });
      await sut.upsertExif({
        exif: { assetId: asset.id, description: 'second' },
        lockedPropertiesBehavior: 'skip',
      });

      await expect(
        ctx.database.selectFrom('asset_audio').selectAll().where('assetId', '=', asset.id).executeTakeFirstOrThrow(),
      ).resolves.toEqual(audioRow(asset.id, 2));
    });
    it('should append to locked columns', async () => {
      const { ctx, sut } = setup();
      const { user } = await ctx.newUser();
      const { asset } = await ctx.newAsset({ ownerId: user.id });
      await ctx.newExif({
        assetId: asset.id,
        dateTimeOriginal: '2023-11-19T18:11:00',
        lockedProperties: ['dateTimeOriginal'],
      });

      await expect(
        ctx.database
          .selectFrom('asset_exif')
          .select('lockedProperties')
          .where('assetId', '=', asset.id)
          .executeTakeFirstOrThrow(),
      ).resolves.toEqual({ lockedProperties: ['dateTimeOriginal'] });

      await sut.upsertExif({
        exif: { assetId: asset.id, lockedProperties: ['description'] },
        lockedPropertiesBehavior: 'append',
      });

      await expect(
        ctx.database
          .selectFrom('asset_exif')
          .select('lockedProperties')
          .where('assetId', '=', asset.id)
          .executeTakeFirstOrThrow(),
      ).resolves.toEqual({ lockedProperties: ['description', 'dateTimeOriginal'] });
    });

    it('should deduplicate locked columns', async () => {
      const { ctx, sut } = setup();
      const { user } = await ctx.newUser();
      const { asset } = await ctx.newAsset({ ownerId: user.id });
      await ctx.newExif({
        assetId: asset.id,
        dateTimeOriginal: '2023-11-19T18:11:00',
        lockedProperties: ['dateTimeOriginal', 'description'],
      });

      await expect(
        ctx.database
          .selectFrom('asset_exif')
          .select('lockedProperties')
          .where('assetId', '=', asset.id)
          .executeTakeFirstOrThrow(),
      ).resolves.toEqual({ lockedProperties: ['dateTimeOriginal', 'description'] });

      await sut.upsertExif({
        exif: { assetId: asset.id, lockedProperties: ['description'] },
        lockedPropertiesBehavior: 'append',
      });

      await expect(
        ctx.database
          .selectFrom('asset_exif')
          .select('lockedProperties')
          .where('assetId', '=', asset.id)
          .executeTakeFirstOrThrow(),
      ).resolves.toEqual({ lockedProperties: ['description', 'dateTimeOriginal'] });
    });
  });

  describe('unlockProperties', () => {
    it('should unlock one property', async () => {
      const { ctx, sut } = setup();
      const { user } = await ctx.newUser();
      const { asset } = await ctx.newAsset({ ownerId: user.id });
      await ctx.newExif({
        assetId: asset.id,
        dateTimeOriginal: '2023-11-19T18:11:00',
        lockedProperties: ['dateTimeOriginal', 'description'],
      });

      await expect(
        ctx.database
          .selectFrom('asset_exif')
          .select('lockedProperties')
          .where('assetId', '=', asset.id)
          .executeTakeFirstOrThrow(),
      ).resolves.toEqual({ lockedProperties: ['dateTimeOriginal', 'description'] });

      await sut.unlockProperties(asset.id, ['dateTimeOriginal']);

      await expect(
        ctx.database
          .selectFrom('asset_exif')
          .select('lockedProperties')
          .where('assetId', '=', asset.id)
          .executeTakeFirstOrThrow(),
      ).resolves.toEqual({ lockedProperties: ['description'] });
    });

    it('should unlock all properties', async () => {
      const { ctx, sut } = setup();
      const { user } = await ctx.newUser();
      const { asset } = await ctx.newAsset({ ownerId: user.id });
      await ctx.newExif({
        assetId: asset.id,
        dateTimeOriginal: '2023-11-19T18:11:00',
        lockedProperties: ['dateTimeOriginal', 'description'],
      });

      await expect(
        ctx.database
          .selectFrom('asset_exif')
          .select('lockedProperties')
          .where('assetId', '=', asset.id)
          .executeTakeFirstOrThrow(),
      ).resolves.toEqual({ lockedProperties: ['dateTimeOriginal', 'description'] });

      await sut.unlockProperties(asset.id, ['description', 'dateTimeOriginal']);

      await expect(
        ctx.database
          .selectFrom('asset_exif')
          .select('lockedProperties')
          .where('assetId', '=', asset.id)
          .executeTakeFirstOrThrow(),
      ).resolves.toEqual({ lockedProperties: null });
    });
  });

  describe('findLivePhotoMatch', () => {
    type LibraryKind = 'upload' | 'external' | 'other external';

    const setupLivePhoto = async ({ still, motion }: { still: LibraryKind; motion: LibraryKind }) => {
      const { ctx, sut } = setup();
      const { user } = await ctx.newUser();
      const newLibrary = () =>
        ctx
          .get(LibraryRepository)
          .create({ ownerId: user.id, name: 'library', importPaths: [], exclusionPatterns: [] });
      const [external, otherExternal] = await Promise.all([newLibrary(), newLibrary()]);
      const libraryIds = { upload: null, external: external.id, 'other external': otherExternal.id };
      const livePhotoCID = 'live-photo-cid';

      const [{ asset: stillAsset }, { asset: motionAsset }] = await Promise.all([
        ctx.newAsset({ ownerId: user.id, type: AssetType.Image, libraryId: libraryIds[still] }),
        ctx.newAsset({ ownerId: user.id, type: AssetType.Video, libraryId: libraryIds[motion] }),
      ]);
      await Promise.all([
        ctx.newExif({ assetId: stillAsset.id, livePhotoCID }),
        ctx.newExif({ assetId: motionAsset.id, livePhotoCID }),
      ]);

      const match = await sut.findLivePhotoMatch({
        ownerId: user.id,
        libraryId: libraryIds[still],
        livePhotoCID,
        otherAssetId: stillAsset.id,
        type: AssetType.Video,
      });

      return { match, motionAsset };
    };

    it.each<LibraryKind>(['upload', 'external'])(
      'should match a motion video in the same %s library',
      async (library) => {
        const { match, motionAsset } = await setupLivePhoto({ still: library, motion: library });

        expect(match).toEqual({ id: motionAsset.id, ownerId: motionAsset.ownerId });
      },
    );

    it.each<{ still: LibraryKind; motion: LibraryKind }>([
      { still: 'upload', motion: 'external' },
      { still: 'external', motion: 'upload' },
      { still: 'external', motion: 'other external' },
    ])('should not match a still in the $still library to a motion video in the $motion library', async (libraries) => {
      const { match } = await setupLivePhoto(libraries);

      expect(match).toBeUndefined();
    });
  });

  describe('createAll', () => {
    it('should return an empty array when given an empty input', async () => {
      const { sut } = setup();
      await expect(sut.createAll([])).resolves.toStrictEqual([]);
    });
  });

  describe('streamLibraryScan', () => {
    it('should stream the external assets of the library in UTF-8 byte order', async () => {
      const { ctx, sut } = setup();
      const [library, otherLibrary] = await Promise.all([newExternalLibrary(ctx), newExternalLibrary(ctx)]);
      const paths = [
        '/lib/a.jpg',
        '/lib/B.jpg',
        '/lib/a-b.jpg',
        '/lib/a/b.jpg',
        '/lib/\u{1F4F7}.jpg',
        '/lib/\u{FFFD}.jpg',
      ];
      for (const originalPath of paths) {
        await ctx.newAsset({ ownerId: library.ownerId, libraryId: library.id, isExternal: true, originalPath });
      }
      await ctx.newAsset({
        ownerId: otherLibrary.ownerId,
        libraryId: otherLibrary.id,
        isExternal: true,
        originalPath: '/lib/other.jpg',
      });
      await ctx.newAsset({
        ownerId: library.ownerId,
        libraryId: library.id,
        isExternal: false,
        originalPath: '/upload/motion.mp4',
      });

      await expect(collectPaths(sut.streamLibraryScan(library.id))).resolves.toEqual([
        paths.toSorted((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b))),
      ]);
    });

    it('should stream the assets in batches of 10000', async () => {
      const { ctx, sut } = setup();
      const library = await newExternalLibrary(ctx);
      const assets = Array.from({ length: JOBS_LIBRARY_PAGINATION_SIZE + 1 }, (_, index) =>
        mediumFactory.assetInsert({
          ownerId: library.ownerId,
          libraryId: library.id,
          isExternal: true,
          originalPath: `/lib/${index}.jpg`,
        }),
      );
      for (const batch of chunk(assets, 1000)) {
        await sut.createAll(batch);
      }

      const batches = await collectPaths(sut.streamLibraryScan(library.id));

      expect(batches.map((batch) => batch.length)).toEqual([10_000, 1]);
    }, 60_000);

    it('should stream an asset created after the batch before it was read', async () => {
      const { ctx, sut } = setup();
      const library = await newExternalLibrary(ctx);
      const newExternalAsset = (originalPath: string) =>
        ctx.newAsset({ ownerId: library.ownerId, libraryId: library.id, isExternal: true, originalPath });
      await newExternalAsset('/lib/a.jpg');

      const paths: string[] = [];
      for await (const batch of sut.streamLibraryScan(library.id)) {
        if (paths.length === 0) {
          await newExternalAsset('/lib/b.jpg');
        }
        paths.push(...batch.map(({ originalPath }) => originalPath));
      }

      expect(paths).toEqual(['/lib/a.jpg', '/lib/b.jpg']);
    });
  });

  describe('setOffline', () => {
    it('should offline assets and keep the trash date of a trashed asset', async () => {
      const { ctx, sut } = setup();
      const library = await newExternalLibrary(ctx);
      const deletedAt = new Date('2020-01-01T00:00:00.000Z');
      const newExternalAsset = (originalPath: string, dto: Partial<Insertable<AssetTable>> = {}) =>
        ctx.newAsset({ ownerId: library.ownerId, libraryId: library.id, isExternal: true, originalPath, ...dto });
      const [{ asset: kept }, { asset: rejected }, { asset: trashed }, { asset: alreadyOffline }] = await Promise.all([
        newExternalAsset('/keep/a.jpg'),
        newExternalAsset('/reject/b.jpg'),
        newExternalAsset('/reject/c.jpg', { status: AssetStatus.Trashed, deletedAt }),
        newExternalAsset('/reject/d.jpg', { isOffline: true, deletedAt }),
      ]);

      await sut.setOffline([rejected.id, trashed.id, alreadyOffline.id], new Date(Date.now() + 60_000));

      await expect(sut.getById(kept.id)).resolves.toMatchObject({ isOffline: false, deletedAt: null });
      await expect(sut.getById(rejected.id)).resolves.toMatchObject({ isOffline: true, deletedAt: expect.any(Date) });
      await expect(sut.getById(trashed.id)).resolves.toMatchObject({
        isOffline: true,
        status: AssetStatus.Trashed,
        deletedAt,
      });
      await expect(sut.getById(alreadyOffline.id)).resolves.toMatchObject({ isOffline: true, deletedAt });
    });

    it('should leave an asset created after the given time online', async () => {
      const { ctx, sut } = setup();
      const library = await newExternalLibrary(ctx);
      const { asset } = await ctx.newAsset({
        ownerId: library.ownerId,
        libraryId: library.id,
        isExternal: true,
        originalPath: '/lib/a.jpg',
      });

      await sut.setOffline([asset.id], new Date(Date.now() - 60_000));

      await expect(sut.getById(asset.id)).resolves.toMatchObject({ isOffline: false, deletedAt: null });
    });
  });

  describe('setOnline', () => {
    it('should bring assets online and keep a trashed asset in the trash', async () => {
      const { ctx, sut } = setup();
      const library = await newExternalLibrary(ctx);
      const deletedAt = new Date('2020-01-01T00:00:00.000Z');
      const newOfflineAsset = (originalPath: string, dto: Partial<Insertable<AssetTable>> = {}) =>
        ctx.newAsset({
          ownerId: library.ownerId,
          libraryId: library.id,
          isExternal: true,
          isOffline: true,
          deletedAt,
          originalPath,
          ...dto,
        });
      const [{ asset: restored }, { asset: trashed }, { asset: untouched }] = await Promise.all([
        newOfflineAsset('/lib/a.jpg'),
        newOfflineAsset('/lib/b.jpg', { status: AssetStatus.Trashed }),
        newOfflineAsset('/lib/c.jpg'),
      ]);

      await sut.setOnline([restored.id, trashed.id]);

      await expect(sut.getById(restored.id)).resolves.toMatchObject({ isOffline: false, deletedAt: null });
      await expect(sut.getById(trashed.id)).resolves.toMatchObject({
        isOffline: false,
        status: AssetStatus.Trashed,
        deletedAt,
      });
      await expect(sut.getById(untouched.id)).resolves.toMatchObject({ isOffline: true, deletedAt });
    });
  });
});
