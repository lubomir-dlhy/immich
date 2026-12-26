import { Kysely } from 'kysely';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { StorageCore } from 'src/cores/storage.core.js';
import { SystemConfig, defaults } from 'src/dtos/config.dto.js';
import { AssetFileType, AssetPathType, AssetType, AssetVisibility, JobStatus } from 'src/enum.js';
import { AlbumRepository } from 'src/repositories/album.repository.js';
import { AssetJobRepository } from 'src/repositories/asset-job.repository.js';
import { AssetRepository } from 'src/repositories/asset.repository.js';
import { ConfigRepository } from 'src/repositories/config.repository.js';
import { CryptoRepository } from 'src/repositories/crypto.repository.js';
import { DatabaseRepository } from 'src/repositories/database.repository.js';
import { LoggingRepository } from 'src/repositories/logging.repository.js';
import { MoveRepository } from 'src/repositories/move.repository.js';
import { PersonRepository } from 'src/repositories/person.repository.js';
import { StorageRepository } from 'src/repositories/storage.repository.js';
import { SystemMetadataRepository } from 'src/repositories/system-metadata.repository.js';
import { UserRepository } from 'src/repositories/user.repository.js';
import { DB } from 'src/schema/index.js';
import { StorageTemplateService } from 'src/services/storage-template.service.js';
import { clearConfigCache } from 'src/utils/config.js';
import { newMediumService } from 'test/medium.factory.js';
import { mockEnvData } from 'test/repositories/config.repository.mock.js';
import { getKyselyDB } from 'test/utils.js';

type PhotoOptions = {
  name: string;
  path: string;
  content?: string | null;
  size?: number | null;
  sidecar?: string;
  type?: AssetType;
  visibility?: AssetVisibility;
  livePhotoVideoId?: string;
};

let database: Kysely<DB>;
let media: string;

const write = async (path: string, content: string) => {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, content);
};

const setup = async () => {
  StorageCore.reset();
  clearConfigCache();
  const { sut, ctx } = newMediumService(StorageTemplateService, {
    database,
    real: [
      AlbumRepository,
      AssetJobRepository,
      AssetRepository,
      CryptoRepository,
      DatabaseRepository,
      MoveRepository,
      PersonRepository,
      StorageRepository,
      SystemMetadataRepository,
      UserRepository,
    ],
    mock: [ConfigRepository, LoggingRepository],
  });
  ctx.getMock(ConfigRepository).getEnv.mockReturnValue(mockEnvData({}));
  vi.spyOn(ctx.get(SystemMetadataRepository), 'get').mockResolvedValue({
    storageTemplate: { enabled: true },
  } as SystemConfig);
  sut.onConfigInit({ newConfig: defaults });

  const { user } = await ctx.newUser();
  const library = join(media, 'library', user.id, '2022', '2022-06-19');

  const newPhoto = async ({ name, path, content = name, size, sidecar, ...dto }: PhotoOptions) => {
    const { asset } = await ctx.newAsset({
      ownerId: user.id,
      originalFileName: name,
      originalPath: path,
      fileCreatedAt: new Date('2022-06-19T12:00:00.000Z'),
      checksum: ctx.get(CryptoRepository).hashSha1(content ?? name),
      ...dto,
    });
    await ctx.newExif({ assetId: asset.id, fileSizeInByte: size === undefined ? (content ?? name).length : size });
    if (content !== null) {
      await write(path, content);
    }
    if (sidecar) {
      await ctx.newAssetFile({ assetId: asset.id, type: AssetFileType.Sidecar, path: sidecar });
      await write(sidecar, `sidecar of ${name}`);
    }
    return asset.id;
  };

  const getPath = async (id: string) => {
    const asset = await database.selectFrom('asset').select('originalPath').where('id', '=', id).executeTakeFirst();
    return asset?.originalPath;
  };

  const getHistory = (id: string) =>
    database.selectFrom('move_history').select(['pathType', 'oldPath', 'newPath']).where('entityId', '=', id).execute();

  const withLock = vi.spyOn(ctx.get(DatabaseRepository), 'withLock');
  const migrate = async () => {
    withLock.mockClear();
    await expect(sut.handleMigration()).resolves.toBe(JobStatus.Success);
    return withLock.mock.calls.length;
  };

  return { sut, ctx, user, library, upload: join(media, 'upload', user.id), newPhoto, getPath, getHistory, migrate };
};

beforeAll(async () => {
  database = await getKyselyDB();
});

beforeEach(async () => {
  media = await realpath(await mkdtemp(join(tmpdir(), 'immich-storage-template-')));
  StorageCore.setMediaLocation(media);
  await mkdir(join(media, 'library'));
  await database.deleteFrom('asset').execute();
  await database.deleteFrom('move_history').execute();
});

afterEach(async () => {
  await rm(media, { recursive: true, force: true });
});

describe(StorageTemplateService.name, () => {
  it('should only take the lock for photos that need work', async () => {
    const { library, upload, newPhoto, getPath, migrate } = await setup();
    const inPlace = await newPhoto({ name: 'a.jpg', path: join(library, 'a.jpg') });
    const duplicate = await newPhoto({ name: 'gone.jpg', path: join(library, 'gone+1.jpg') });
    const withSidecar = await newPhoto({
      name: 'b.jpg',
      path: join(library, 'b.jpg'),
      sidecar: join(library, 'b.jpg.xmp'),
    });
    const moving = await newPhoto({ name: 'c.jpg', path: join(upload, 'c.jpg'), sidecar: join(upload, 'c.xmp') });

    await expect(migrate()).resolves.toBe(1);
    await expect(migrate()).resolves.toBe(0);

    await expect(getPath(inPlace)).resolves.toBe(join(library, 'a.jpg'));
    await expect(getPath(duplicate)).resolves.toBe(join(library, 'gone+1.jpg'));
    await expect(getPath(withSidecar)).resolves.toBe(join(library, 'b.jpg'));
    await expect(getPath(moving)).resolves.toBe(join(library, 'c.jpg'));
    await expect(readFile(join(library, 'c.jpg'), 'utf8')).resolves.toBe('c.jpg');
    await expect(readFile(join(library, 'c.jpg.xmp'), 'utf8')).resolves.toBe('sidecar of c.jpg');
    expect(existsSync(join(upload, 'c.jpg'))).toBe(false);
    expect(existsSync(join(library, 'gone.jpg'))).toBe(false);
  });

  it('should give photos with the same target their own name and keep it on the next run', async () => {
    const { library, upload, newPhoto, getPath, migrate } = await setup();
    const ids = [
      await newPhoto({ name: 'same.jpg', path: join(upload, '1.jpg'), content: 'first' }),
      await newPhoto({ name: 'same.jpg', path: join(upload, '2.jpg'), content: 'second' }),
      await newPhoto({ name: 'same.jpg', path: join(upload, '3.jpg'), content: 'third' }),
    ];

    await expect(migrate()).resolves.toBe(3);
    const paths = await Promise.all(ids.map((id) => getPath(id)));
    expect(new Set(paths)).toEqual(
      new Set(['same.jpg', 'same+1.jpg', 'same+2.jpg'].map((name) => join(library, name))),
    );

    await rm(join(library, 'same.jpg'));
    await expect(migrate()).resolves.toBe(0);
    await expect(Promise.all(ids.map((id) => getPath(id)))).resolves.toEqual(paths);
  });

  it('should move a sidecar that is not next to a photo in place', async () => {
    const { library, upload, newPhoto, migrate } = await setup();
    await newPhoto({ name: 'a.jpg', path: join(library, 'a.jpg'), sidecar: join(upload, 'a.xmp') });

    await expect(migrate()).resolves.toBe(1);
    await expect(readFile(join(library, 'a.jpg.xmp'), 'utf8')).resolves.toBe('sidecar of a.jpg');
    await expect(migrate()).resolves.toBe(0);
  });

  it('should move the motion part of a live photo that is already in place', async () => {
    const { library, upload, newPhoto, getPath, migrate } = await setup();
    const motion = await newPhoto({
      name: 'live.mov',
      path: join(upload, 'live.mov'),
      type: AssetType.Video,
      visibility: AssetVisibility.Hidden,
    });
    await newPhoto({ name: 'live.heic', path: join(library, 'live.heic'), livePhotoVideoId: motion });

    await expect(migrate()).resolves.toBe(1);
    await expect(getPath(motion)).resolves.toBe(join(library, 'live.mov'));
    await expect(migrate()).resolves.toBe(0);
  });

  it('should finish an interrupted move', async () => {
    const { ctx, library, upload, newPhoto, getPath, getHistory, migrate } = await setup();
    const id = await newPhoto({ name: 'a.jpg', path: join(upload, 'a.jpg') });
    await ctx.get(MoveRepository).create({
      entityId: id,
      pathType: AssetPathType.Original,
      oldPath: join(upload, 'a.jpg'),
      newPath: join(library, 'a.jpg'),
    });

    await expect(migrate()).resolves.toBe(1);
    await expect(getPath(id)).resolves.toBe(join(library, 'a.jpg'));
    await expect(readFile(join(library, 'a.jpg'), 'utf8')).resolves.toBe('a.jpg');
    await expect(getHistory(id)).resolves.toEqual([]);
  });

  it('should leave a photo in place alone when its file is missing or a move is unfinished', async () => {
    const { ctx, library, upload, newPhoto, getPath, getHistory, migrate } = await setup();
    const missing = await newPhoto({ name: 'missing.jpg', path: join(library, 'missing.jpg'), content: null });
    const unfinished = await newPhoto({ name: 'a.jpg', path: join(library, 'a.jpg') });
    const move = {
      pathType: AssetPathType.Original,
      oldPath: join(upload, 'a.jpg'),
      newPath: join(library, 'a.jpg'),
    };
    await ctx.get(MoveRepository).create({ entityId: unfinished, ...move });

    await expect(migrate()).resolves.toBe(0);
    await expect(getPath(missing)).resolves.toBe(join(library, 'missing.jpg'));
    await expect(getPath(unfinished)).resolves.toBe(join(library, 'a.jpg'));
    await expect(getHistory(unfinished)).resolves.toEqual([move]);
    expect(existsSync(join(library, 'missing.jpg'))).toBe(false);
  });

  it('should still report a photo in place without a file size', async () => {
    const { ctx, library, newPhoto, migrate } = await setup();
    const id = await newPhoto({ name: 'a.jpg', path: join(library, 'a.jpg'), size: null });

    await migrate();
    expect(ctx.getMock(LoggingRepository).error).toHaveBeenCalledExactlyOnceWith(
      `Asset ${id} missing exif info, skipping storage template migration`,
    );
  });

  it('should follow an album change on the next run', async () => {
    const { sut, ctx, user, upload, newPhoto, getPath, migrate } = await setup();
    const config = structuredClone(defaults);
    config.storageTemplate.template = '{{#if album}}{{album}}{{else}}none{{/if}}/{{filename}}';
    sut.onConfigInit({ newConfig: config });
    const id = await newPhoto({ name: 'a.jpg', path: join(upload, 'a.jpg') });

    await migrate();
    await expect(getPath(id)).resolves.toBe(join(media, 'library', user.id, 'none', 'a.jpg'));

    await ctx.newAlbum({ ownerId: user.id, albumName: 'Trip' }, [id]);
    await migrate();
    await expect(getPath(id)).resolves.toBe(join(media, 'library', user.id, 'Trip', 'a.jpg'));
  });
});
