import { defaults } from 'src/dtos/config.dto.js';
import { AssetFileType, AssetType, JobStatus } from 'src/enum.js';
import { StorageTemplateService } from 'src/services/storage-template.service.js';
import { AssetFactory } from 'test/factories/asset.factory.js';
import { UserFactory } from 'test/factories/user.factory.js';
import { getForStorageTemplate } from 'test/mappers.js';
import { ServiceMocks, makeStream, newTestService } from 'test/utils.js';

const user = UserFactory.create();
const folder = `/data/library/${user.id}/2022/2022-06-19`;
const sidecar = (path: string) => ({ type: AssetFileType.Sidecar, path });

const newAsset = (dto: { originalPath: string; originalFileName?: string; livePhotoVideoId?: string }) =>
  AssetFactory.from({ fileCreatedAt: new Date('2022-06-19T12:00:00.000Z'), originalFileName: 'photo.jpg', ...dto })
    .owner(user)
    .exif({ fileSizeInByte: 5000 });

describe('StorageTemplateService (photos already in place)', () => {
  let sut: StorageTemplateService;
  let mocks: ServiceMocks;

  const migrate = async (...assets: ReturnType<typeof getForStorageTemplate>[]) => {
    mocks.assetJob.streamForStorageTemplateJob.mockReturnValue(makeStream(assets));
    await expect(sut.handleMigration()).resolves.toBe(JobStatus.Success);
  };

  const expectNoWork = () => {
    expect(mocks.database.withLock).not.toHaveBeenCalled();
    expect(mocks.move.getByEntity).not.toHaveBeenCalled();
    expect(mocks.move.create).not.toHaveBeenCalled();
    expect(mocks.storage.checkFileExists).not.toHaveBeenCalled();
    expect(mocks.storage.rename).not.toHaveBeenCalled();
    expect(mocks.asset.update).not.toHaveBeenCalled();
  };

  beforeEach(() => {
    ({ sut, mocks } = newTestService(StorageTemplateService));
    mocks.systemMetadata.get.mockResolvedValue({ storageTemplate: { enabled: true } });
    mocks.user.getList.mockResolvedValue([user]);
    mocks.move.create.mockImplementation((move) => Promise.resolve({ id: 'move-id', ...move }));
    sut.onConfigInit({ newConfig: defaults });
  });

  it('should not take the lock for photos that stay where they are', async () => {
    await migrate(
      getForStorageTemplate(newAsset({ originalPath: `${folder}/photo.jpg` }).build()),
      getForStorageTemplate(newAsset({ originalPath: `${folder}/photo+7.jpg` }).build()),
      getForStorageTemplate(
        newAsset({ originalPath: `${folder}/photo+8.jpg` })
          .file(sidecar(`${folder}/photo+8.jpg.xmp`))
          .build(),
      ),
    );

    expectNoWork();
  });

  it('should not take the lock for a live photo when both parts stay where they are', async () => {
    const motion = AssetFactory.from({ type: AssetType.Video, originalPath: `${folder}/photo.mp4` })
      .owner(user)
      .exif({ fileSizeInByte: 5000 })
      .build();
    const still = newAsset({ originalPath: `${folder}/photo.jpg`, livePhotoVideoId: motion.id }).build();
    mocks.assetJob.getForStorageTemplateJob.mockResolvedValue(getForStorageTemplate(motion));

    await migrate(getForStorageTemplate(still));

    expectNoWork();
  });

  it('should take the lock once when one photo of several has to move', async () => {
    const moving = newAsset({ originalPath: '/data/upload/photo.jpg', originalFileName: 'moving.jpg' }).build();

    await migrate(
      getForStorageTemplate(newAsset({ originalPath: `${folder}/photo.jpg` }).build()),
      getForStorageTemplate(moving),
      getForStorageTemplate(newAsset({ originalPath: `${folder}/photo+1.jpg` }).build()),
    );

    expect(mocks.database.withLock).toHaveBeenCalledOnce();
    expect(mocks.asset.update).toHaveBeenCalledExactlyOnceWith({
      id: moving.id,
      originalPath: `${folder}/moving.jpg`,
    });
  });

  it('should still move a sidecar that is not next to its photo', async () => {
    const asset = newAsset({ originalPath: `${folder}/photo.jpg` })
      .file(sidecar('/data/upload/photo.xmp'))
      .build();

    await migrate(getForStorageTemplate(asset));

    expect(mocks.database.withLock).toHaveBeenCalledOnce();
    expect(mocks.storage.rename).toHaveBeenCalledExactlyOnceWith('/data/upload/photo.xmp', `${folder}/photo.jpg.xmp`);
    expect(mocks.asset.update).not.toHaveBeenCalled();
  });

  it('should still rename a photo when only the case of its name differs', async () => {
    const asset = newAsset({ originalPath: `${folder}/PHOTO.jpg` }).build();

    await migrate(getForStorageTemplate(asset));

    expect(mocks.storage.rename).toHaveBeenCalledExactlyOnceWith(`${folder}/PHOTO.jpg`, `${folder}/photo.jpg`);
    expect(mocks.asset.update).toHaveBeenCalledExactlyOnceWith({ id: asset.id, originalPath: `${folder}/photo.jpg` });
  });

  it('should still report a photo without a file size', async () => {
    const asset = getForStorageTemplate(newAsset({ originalPath: `${folder}/photo.jpg` }).build());

    await migrate({ ...asset, fileSizeInByte: null });

    expect(mocks.logger.error).toHaveBeenCalledExactlyOnceWith(
      `Asset ${asset.id} missing exif info, skipping storage template migration`,
    );
  });

  it('should look up albums under the lock when the template needs them', async () => {
    const config = structuredClone(defaults);
    config.storageTemplate.template = '{{y}}/{{#if album}}{{album}}{{else}}other{{/if}}/{{filename}}';
    sut.onConfigInit({ newConfig: config });
    mocks.album.getByAssetId.mockResolvedValue([]);

    await migrate(
      getForStorageTemplate(newAsset({ originalPath: `/data/library/${user.id}/2022/other/photo.jpg` }).build()),
    );

    expect(mocks.database.withLock).toHaveBeenCalledOnce();
    expect(mocks.album.getByAssetId).toHaveBeenCalledOnce();
  });

  it('should warn once when the template points outside the library', async () => {
    const config = structuredClone(defaults);
    config.storageTemplate.template = '../{{filename}}';
    sut.onConfigInit({ newConfig: config });

    await migrate(getForStorageTemplate(newAsset({ originalPath: '/data/upload/photo.jpg' }).build()));

    expect(mocks.logger.warn).toHaveBeenCalledOnce();
    expect(mocks.move.create).not.toHaveBeenCalled();
  });
});
