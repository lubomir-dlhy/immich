import { beforeEach, describe, expect, it } from 'vitest';
import { BulkIdErrorReason } from 'src/dtos/asset-ids.response.dto.js';
import { MapAsset } from 'src/dtos/asset-response.dto.js';
import { DuplicateService } from 'src/services/duplicate.service.js';
import { AssetFactory } from 'test/factories/asset.factory.js';
import { AuthFactory } from 'test/factories/auth.factory.js';
import { ServiceMocks, newTestService } from 'test/utils.js';

const newGroups = (count: number) =>
  Array.from({ length: count }, (_, index) => {
    const assets = [AssetFactory.create(), AssetFactory.create()] as unknown as MapAsset[];
    const dto = { duplicateId: `group-${index}`, keepAssetIds: [assets[0].id], trashAssetIds: [assets[1].id] };
    return { assets, dto };
  });

describe('DuplicateBatchService', () => {
  let sut: DuplicateService;
  let mocks: ServiceMocks;

  const auth = AuthFactory.create();

  const mockGroups = (groups: ReturnType<typeof newGroups>) => {
    const duplicates = new Map(
      groups.map(({ assets, dto: { duplicateId } }) => [duplicateId, { duplicateId, assets }]),
    );
    mocks.access.duplicate.checkOwnerAccess.mockResolvedValue(new Set(duplicates.keys()));
    mocks.access.asset.checkOwnerAccess.mockImplementation((_, ids) => Promise.resolve(ids));
    mocks.album.getByAssetIds.mockResolvedValue(new Map());
    mocks.duplicateRepository.get.mockImplementation((_, id) => Promise.resolve(duplicates.get(id)));
    mocks.duplicateRepository.getMany.mockImplementation((_, ids) =>
      Promise.resolve(ids.map((id) => duplicates.get(id)).filter((group) => !!group)),
    );
    mocks.duplicateRepository.mergeMany.mockImplementation((_, groups) => Promise.resolve(groups));
    mocks.duplicateRepository.resolveMany.mockImplementation((_, groups) => Promise.resolve(groups));
  };

  beforeEach(() => {
    ({ sut, mocks } = newTestService(DuplicateService));
  });

  it('should resolve many groups in batches with one event per batch', async () => {
    const groups = newGroups(150);
    mockGroups(groups);

    await expect(sut.resolve(auth, { groups: groups.map(({ dto }) => dto) })).resolves.toEqual(
      groups.map(({ dto }) => ({ id: dto.duplicateId, success: true })),
    );

    expect(mocks.duplicateRepository.get).not.toHaveBeenCalled();
    expect(mocks.duplicateRepository.resolveMany).toHaveBeenCalledTimes(2);
    const events = mocks.event.emit.mock.calls as unknown as [string, { assetIds: string[]; userId: string }][];
    expect(events.map(([name, { userId }]) => [name, userId])).toEqual([
      ['AssetTrashAll', auth.user.id],
      ['AssetTrashAll', auth.user.id],
    ]);
    expect(events.flatMap(([, { assetIds }]) => assetIds)).toEqual(groups.flatMap(({ dto }) => dto.trashAssetIds));
  });

  it('should resolve a single group on its own', async () => {
    const groups = newGroups(1);
    mockGroups(groups);

    await expect(sut.resolve(auth, { groups: [groups[0].dto] })).resolves.toEqual([{ id: 'group-0', success: true }]);

    expect(mocks.duplicateRepository.getMany).not.toHaveBeenCalled();
  });

  it('should resolve a repeated group on its own', async () => {
    const groups = newGroups(3);
    mockGroups(groups);

    await sut.resolve(auth, { groups: [groups[0].dto, groups[1].dto, groups[2].dto, groups[0].dto] });

    expect(mocks.duplicateRepository.getMany).toHaveBeenCalledWith(auth.user.id, ['group-1', 'group-2']);
    expect(mocks.duplicateRepository.get.mock.calls).toEqual([
      [auth.user.id, 'group-0'],
      [auth.user.id, 'group-0'],
    ]);
  });

  it('should resolve groups on their own when they changed since they were read', async () => {
    const groups = newGroups(3);
    mockGroups(groups);
    mocks.duplicateRepository.mergeMany.mockImplementation((_, groups) => Promise.resolve(groups.slice(1)));
    mocks.duplicateRepository.resolveMany.mockImplementation((_, groups) => Promise.resolve(groups.slice(1)));

    await expect(sut.resolve(auth, { groups: groups.map(({ dto }) => dto) })).resolves.toEqual(
      groups.map(({ dto }) => ({ id: dto.duplicateId, success: true })),
    );

    expect(mocks.duplicateRepository.get.mock.calls.map(([, id]) => id)).toEqual(['group-0', 'group-1']);
  });

  it('should only fail the bad group when a batch fails', async () => {
    const groups = newGroups(3);
    mockGroups(groups);
    mocks.duplicateRepository.resolveMany.mockRejectedValue(new Error('Database error'));
    mocks.asset.updateAll.mockImplementation((ids) =>
      ids.includes(groups[1].assets[0].id) ? Promise.reject(new Error('Database error')) : Promise.resolve(),
    );

    await expect(sut.resolve(auth, { groups: groups.map(({ dto }) => dto) })).resolves.toEqual([
      { id: 'group-0', success: true },
      { id: 'group-1', success: false, error: BulkIdErrorReason.UNKNOWN },
      { id: 'group-2', success: true },
    ]);
  });

  it('should not trash anything when the sidecar jobs cannot be queued', async () => {
    const groups = newGroups(2);
    for (const { assets } of groups) {
      assets[0].exifInfo = { rating: 5 } as MapAsset['exifInfo'];
    }
    mockGroups(groups);
    mocks.job.queueAll.mockRejectedValue(new Error('Redis error'));

    await expect(sut.resolve(auth, { groups: groups.map(({ dto }) => dto) })).resolves.toEqual(
      groups.map(({ dto }) => ({ id: dto.duplicateId, success: false, error: BulkIdErrorReason.UNKNOWN })),
    );

    expect(mocks.duplicateRepository.resolveMany).not.toHaveBeenCalled();
    expect(mocks.asset.updateAll).not.toHaveBeenCalled();
  });

  it('should report trashed groups as failed when the event fails, without resolving them again', async () => {
    const groups = newGroups(2);
    mockGroups(groups);
    mocks.event.emit.mockRejectedValue(new Error('Redis error'));

    await expect(sut.resolve(auth, { groups: groups.map(({ dto }) => dto) })).resolves.toEqual(
      groups.map(({ dto }) => ({ id: dto.duplicateId, success: false, error: BulkIdErrorReason.UNKNOWN })),
    );

    expect(mocks.duplicateRepository.get).not.toHaveBeenCalled();
  });
});
