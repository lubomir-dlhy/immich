import { Kysely } from 'kysely';
import { AlbumUserRole, AssetStatus, AssetVisibility, JobName } from 'src/enum.js';
import { AccessRepository } from 'src/repositories/access.repository.js';
import { AlbumRepository } from 'src/repositories/album.repository.js';
import { AssetRepository } from 'src/repositories/asset.repository.js';
import { ConfigRepository } from 'src/repositories/config.repository.js';
import { DuplicateRepository } from 'src/repositories/duplicate.repository.js';
import { EventRepository } from 'src/repositories/event.repository.js';
import { JobRepository } from 'src/repositories/job.repository.js';
import { LoggingRepository } from 'src/repositories/logging.repository.js';
import { ResourceRepository } from 'src/repositories/resource.repository.js';
import { SystemMetadataRepository } from 'src/repositories/system-metadata.repository.js';
import { TagRepository } from 'src/repositories/tag.repository.js';
import { DB } from 'src/schema/index.js';
import { DuplicateService } from 'src/services/duplicate.service.js';
import { clearConfigCache } from 'src/utils/config.js';
import { MediumTestContext, newMediumService } from 'test/medium.factory.js';
import { factory } from 'test/small.factory.js';
import { getKyselyDB } from 'test/utils.js';

let database: Kysely<DB>;

const setup = async () => {
  const { sut, ctx } = newMediumService(DuplicateService, {
    database,
    real: [
      AccessRepository,
      AlbumRepository,
      AssetRepository,
      ConfigRepository,
      DuplicateRepository,
      SystemMetadataRepository,
      TagRepository,
    ],
    mock: [ResourceRepository, EventRepository, JobRepository, LoggingRepository],
  });
  ctx.getMock(EventRepository).emit.mockResolvedValue();
  ctx.getMock(JobRepository).queueAll.mockResolvedValue();
  const { user } = await ctx.newUser();
  return { sut, ctx, user, auth: factory.auth({ user: { id: user.id } }) };
};

const newGroup = async (ctx: MediumTestContext, ownerId: string, exif: { rating?: number; description?: string }[]) => {
  const duplicateId = factory.uuid();
  const ids: string[] = [];
  for (const [index, item] of exif.entries()) {
    const localDateTime = new Date(Date.UTC(2024, 0, index + 1));
    const { asset } = await ctx.newAsset({ ownerId, duplicateId, localDateTime });
    await ctx.newExif({ assetId: asset.id, fileSizeInByte: 1000, ...item });
    ids.push(asset.id);
  }
  return { ids, dto: { duplicateId, keepAssetIds: [ids[0]], trashAssetIds: ids.slice(1) } };
};

const getAsset = (ctx: MediumTestContext, id: string) =>
  ctx.database
    .selectFrom('asset')
    .innerJoin('asset_exif', 'asset_exif.assetId', 'asset.id')
    .select(['duplicateId', 'status', 'isFavorite', 'visibility', 'rating', 'description', 'tags', 'lockedProperties'])
    .where('asset.id', '=', id)
    .executeTakeFirstOrThrow();

beforeAll(async () => {
  database = await getKyselyDB();
});

beforeEach(() => {
  clearConfigCache();
});

describe('DuplicateBatchService', () => {
  it('should merge metadata, albums and tags of each group into its own keeper', async () => {
    const { sut, ctx, user, auth } = await setup();
    const { user: other } = await ctx.newUser();
    const first = await newGroup(ctx, user.id, [
      { rating: 2, description: 'one' },
      { rating: 4, description: 'two' },
    ]);
    const second = await newGroup(ctx, user.id, [{}, {}]);
    await ctx.get(AssetRepository).updateAll([first.ids[1]], { isFavorite: true, visibility: AssetVisibility.Archive });
    const { album: own } = await ctx.newAlbum({ ownerId: user.id }, [first.ids[1]]);
    const { album: viewOnly } = await ctx.newAlbum({ ownerId: other.id }, [first.ids[1]]);
    await ctx.newAlbumUser({ albumId: viewOnly.id, userId: user.id, role: AlbumUserRole.Viewer });
    const tag = await ctx.get(TagRepository).create({ userId: user.id, value: 'tag' });
    await ctx.newTagAsset({ tagIds: [tag.id], assetIds: [first.ids[1]] });
    const get = vi.spyOn(ctx.get(DuplicateRepository), 'get');

    await expect(sut.resolve(auth, { groups: [first.dto, second.dto] })).resolves.toEqual([
      { id: first.dto.duplicateId, success: true },
      { id: second.dto.duplicateId, success: true },
    ]);

    expect(get).not.toHaveBeenCalled();
    const { lockedProperties, ...keeper } = await getAsset(ctx, first.ids[0]);
    expect(keeper).toEqual({
      duplicateId: null,
      status: AssetStatus.Active,
      isFavorite: true,
      visibility: AssetVisibility.Archive,
      rating: 4,
      description: 'one\ntwo',
      tags: ['tag'],
    });
    expect(lockedProperties?.toSorted()).toEqual(['description', 'rating', 'tags']);
    await expect(getAsset(ctx, second.ids[0])).resolves.toMatchObject({
      duplicateId: null,
      isFavorite: false,
      visibility: AssetVisibility.Timeline,
      rating: null,
      lockedProperties: null,
    });
    for (const id of [first.ids[1], second.ids[1]]) {
      await expect(getAsset(ctx, id)).resolves.toMatchObject({ duplicateId: null, status: AssetStatus.Trashed });
    }
    const albums = await ctx.get(AlbumRepository).getByAssetIds(user.id, [first.ids[0], second.ids[0]]);
    expect(albums).toEqual(new Map([[first.ids[0], [own.id]]]));
    expect(ctx.getMock(JobRepository).queueAll.mock.calls).toEqual([
      [[{ name: JobName.SidecarWrite, data: { id: first.ids[0] } }]],
    ]);
  });

  it('should not trash an asset that left its group after it was read', async () => {
    const { sut, ctx, user, auth } = await setup();
    const first = await newGroup(ctx, user.id, [{}, {}]);
    const second = await newGroup(ctx, user.id, [{}, {}]);
    const duplicateRepository = ctx.get(DuplicateRepository);
    const mergeMany = duplicateRepository.mergeMany.bind(duplicateRepository);
    vi.spyOn(duplicateRepository, 'mergeMany').mockImplementation(async (...args) => {
      const merged = await mergeMany(...args);
      await ctx.get(AssetRepository).updateAll([first.ids[1]], { duplicateId: null });
      return merged;
    });

    await expect(sut.resolve(auth, { groups: [first.dto, second.dto] })).resolves.toEqual([
      { id: first.dto.duplicateId, success: true },
      { id: second.dto.duplicateId, success: true },
    ]);

    await expect(getAsset(ctx, first.ids[1])).resolves.toMatchObject({ status: AssetStatus.Active });
    await expect(getAsset(ctx, second.ids[1])).resolves.toMatchObject({ status: AssetStatus.Trashed });
  });

  it('should keep an edit made while the groups are merged', async () => {
    const { sut, ctx, user, auth } = await setup();
    const first = await newGroup(ctx, user.id, [{ description: 'old' }, { description: 'other' }]);
    const second = await newGroup(ctx, user.id, [{}, {}]);
    const duplicateRepository = ctx.get(DuplicateRepository);
    const getMany = duplicateRepository.getMany.bind(duplicateRepository);
    vi.spyOn(duplicateRepository, 'getMany').mockImplementation(async (...args) => {
      const groups = await getMany(...args);
      await ctx.get(AssetRepository).updateAllExif([first.ids[0]], { description: 'edited' });
      return groups;
    });

    await sut.resolve(auth, { groups: [first.dto, second.dto] });

    await expect(getAsset(ctx, first.ids[0])).resolves.toMatchObject({ description: 'edited\nother' });
  });

  it('should leave nothing behind when a batch fails', async () => {
    const { ctx, user } = await setup();
    const { ids, dto } = await newGroup(ctx, user.id, [{}, {}]);
    const duplicateRepository = ctx.get(DuplicateRepository);
    const [{ assets }] = await duplicateRepository.getMany(user.id, [dto.duplicateId]);
    const { album } = await ctx.newAlbum({ ownerId: user.id });
    const merge = {
      asset: {},
      albumIds: [album.id],
      tagIds: [factory.uuid()],
      exif: { rating: 5, tags: ['missing'] },
      writeSidecar: true,
    };

    await expect(duplicateRepository.mergeMany(user.id, [{ ...dto, assets, merge }])).rejects.toThrow('foreign key');

    await expect(getAsset(ctx, ids[0])).resolves.toMatchObject({ rating: null, duplicateId: dto.duplicateId });
    await expect(ctx.get(AlbumRepository).getByAssetIds(user.id, ids)).resolves.toEqual(new Map());
  });
});
