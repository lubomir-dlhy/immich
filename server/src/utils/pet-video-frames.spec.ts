import { chmod, mkdir, mkdtemp, readFile, readdir, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Mock } from 'vitest';
import { StorageCore } from 'src/cores/storage.core.js';
import { LoggingRepository } from 'src/repositories/logging.repository.js';
import { StorageRepository } from 'src/repositories/storage.repository.js';
import { PetVideoFrames } from 'src/utils/pet-video-frames.js';
import { automock } from 'test/utils.js';

const assetId = 'abcd0000-0000-4000-8000-000000000001';
const ownerId = '40000000-0000-4000-8000-000000000001';
const jpeg = (content: string) =>
  Buffer.concat([Buffer.from([0xff, 0xd8]), Buffer.from(content), Buffer.from([0xff, 0xd9])]);

describe(PetVideoFrames.name, () => {
  let root: string;
  let originalPath: string;
  let framesFolder: string;
  let storage: StorageRepository;
  let extractVideoFrame: Mock<(input: string, timestampMs: number) => Promise<Buffer>>;
  let getById: ReturnType<typeof vi.fn>;
  let warn: ReturnType<typeof vi.fn>;
  let id: number;

  const create = () =>
    new PetVideoFrames({
      asset: { getById },
      crypto: { randomUUID: () => `id-${id++}` },
      logger: { debug: vi.fn(), warn },
      media: { extractVideoFrame },
      storage,
    } as never);
  const source = (frameTimestampMs = 1000) => ({ assetId, ownerId, originalPath, frameTimestampMs });
  const savedFiles = async () => {
    try {
      return await readdir(framesFolder);
    } catch {
      return [];
    }
  };

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'immich-pet-video-frames-spec-'));
    StorageCore.setMediaLocation(root);
    originalPath = join(root, 'video.mp4');
    framesFolder = join(root, 'thumbs', ownerId, 'ab', 'cd', `.${assetId}_pet-frames`);
    await writeFile(originalPath, 'video');
    storage = new StorageRepository(
      automock(LoggingRepository, { args: [undefined, { getEnv: () => ({}) }], strict: false }),
    );
    extractVideoFrame = vi.fn((_: string, timestampMs: number) => Promise.resolve(jpeg(`frame-${timestampMs}`)));
    getById = vi.fn().mockResolvedValue({ id: assetId });
    warn = vi.fn();
    id = 0;
  });

  afterEach(async () => {
    vi.useRealTimers();
    await rm(root, { recursive: true, force: true });
  });

  it('should extract a frame once and reuse it after a restart', async () => {
    await expect(create().get(source())).resolves.toEqual(jpeg('frame-1000'));
    await expect(create().get(source())).resolves.toEqual(jpeg('frame-1000'));
    await expect(create().get(source(2000))).resolves.toEqual(jpeg('frame-2000'));

    expect(extractVideoFrame).toHaveBeenCalledTimes(2);
    await expect(savedFiles()).resolves.toHaveLength(2);
  });

  it('should share one extraction between identical requests', async () => {
    const sut = create();
    const frames = await Promise.all(Array.from({ length: 30 }, () => sut.get(source())));

    expect(frames.every((frame) => frame.equals(jpeg('frame-1000')))).toBe(true);
    expect(extractVideoFrame).toHaveBeenCalledTimes(1);
  });

  it('should run at most two extractions at once', async () => {
    let active = 0;
    let peak = 0;
    extractVideoFrame.mockImplementation(async () => {
      peak = Math.max(peak, ++active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active--;
      return jpeg('frame');
    });
    const sut = create();

    await Promise.all(Array.from({ length: 19 }, (_, index) => sut.get(source(index))));
    await Promise.all(Array.from({ length: 6 }, (_, index) => sut.extract(originalPath, index)));

    expect(peak).toBe(2);
    expect(extractVideoFrame).toHaveBeenCalledTimes(25);
  });

  it('should not save a failed extraction or block the queue', async () => {
    const sut = create();
    extractVideoFrame.mockRejectedValue(new Error('ffmpeg failed'));
    const results = await Promise.allSettled(Array.from({ length: 5 }, (_, index) => sut.get(source(index))));
    expect(results.every(({ status }) => status === 'rejected')).toBe(true);
    await expect(savedFiles()).resolves.toEqual([]);

    extractVideoFrame.mockResolvedValue(jpeg('frame'));
    await expect(sut.get(source(0))).resolves.toEqual(jpeg('frame'));
  });

  it('should let others continue when an extraction hangs', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { promise: hanging } = Promise.withResolvers<Buffer>();
    extractVideoFrame.mockReturnValueOnce(hanging).mockReturnValueOnce(hanging);
    const sut = create();
    void sut.extract(originalPath, 0);
    void sut.extract(originalPath, 1);
    const next = sut.extract(originalPath, 2);
    expect(extractVideoFrame).toHaveBeenCalledTimes(2);

    vi.advanceTimersByTime(60_000);

    await expect(next).resolves.toEqual(jpeg('frame-2'));
  });

  it('should answer but not save an incomplete picture', async () => {
    const incomplete = jpeg('frame').subarray(0, -2);
    extractVideoFrame.mockResolvedValue(incomplete);

    await expect(create().get(source())).resolves.toEqual(incomplete);
    await expect(savedFiles()).resolves.toEqual([]);
  });

  it('should answer and leave nothing behind when saving fails', async () => {
    vi.spyOn(storage, 'rename').mockRejectedValue(new Error('no space left on device'));

    await expect(create().get(source())).resolves.toEqual(jpeg('frame-1000'));
    await expect(savedFiles()).resolves.toEqual([]);
    expect(warn).toHaveBeenCalledOnce();
  });

  it('should answer when the folder cannot be created', async () => {
    await writeFile(join(root, 'thumbs'), 'not a folder');

    await expect(create().get(source())).resolves.toEqual(jpeg('frame-1000'));
    expect(warn).toHaveBeenCalledOnce();
  });

  it('should ignore a half-written temporary file', async () => {
    await create().get(source());
    const [file] = await savedFiles();
    const content = await readFile(join(framesFolder, file));
    await rm(join(framesFolder, file));
    await writeFile(join(framesFolder, `${file}.crashed.tmp`), content.subarray(0, 4));

    await expect(create().get(source())).resolves.toEqual(jpeg('frame-1000'));
    expect(extractVideoFrame).toHaveBeenCalledTimes(2);
  });

  it('should replace the saved frames when the original changes', async () => {
    const sut = create();
    await sut.get(source());
    const before = await savedFiles();
    await utimes(originalPath, new Date(), new Date('2030-01-01'));
    extractVideoFrame.mockResolvedValue(jpeg('changed'));

    await expect(sut.get(source())).resolves.toEqual(jpeg('changed'));

    const after = await savedFiles();
    expect(after).toHaveLength(1);
    expect(after).not.toEqual(before);
  });

  it('should not serve a saved frame when the original is missing', async () => {
    const sut = create();
    await sut.get(source());
    await rm(originalPath);
    extractVideoFrame.mockRejectedValue(new Error('No such file or directory'));

    await expect(sut.get(source())).rejects.toThrow('No such file or directory');
  });

  it('should not serve a saved frame when the original cannot be read', async () => {
    const sut = create();
    await sut.get(source());
    await chmod(originalPath, 0o000);
    extractVideoFrame.mockRejectedValue(new Error('Permission denied'));

    await expect(sut.get(source())).rejects.toThrow('Permission denied');
  });

  it('should replace a damaged saved frame', async () => {
    await create().get(source());
    const [file] = await savedFiles();
    await writeFile(join(framesFolder, file), '');

    await expect(create().get(source())).resolves.toEqual(jpeg('frame-1000'));
    await expect(readFile(join(framesFolder, file))).resolves.toEqual(jpeg('frame-1000'));
    expect(extractVideoFrame).toHaveBeenCalledTimes(2);
  });

  it('should delete the saved frames of one asset only', async () => {
    const sut = create();
    const otherFolder = join(root, 'thumbs', ownerId, 'ab', 'cd', '.other_pet-frames');
    await mkdir(otherFolder, { recursive: true });
    await sut.get(source());

    await sut.deleteAll({ assetId, ownerId });

    await expect(readdir(join(root, 'thumbs', ownerId, 'ab', 'cd'))).resolves.toEqual(['.other_pet-frames']);
  });

  it('should not leave a frame behind when the asset was deleted during the extraction', async () => {
    getById.mockResolvedValue(void 0);

    await expect(create().get(source())).resolves.toEqual(jpeg('frame-1000'));
    await expect(readdir(join(root, 'thumbs', ownerId, 'ab', 'cd'))).resolves.toEqual([]);
  });

  it('should stay hidden from the untracked files scan', async () => {
    await create().get(source());
    await writeFile(join(root, 'thumbs', ownerId, 'visible.jpg'), 'visible');

    const files: string[] = [];
    for await (const batch of storage.walk({ pathsToCrawl: [join(root, 'thumbs')], includeHidden: false, take: 10 })) {
      files.push(...batch);
    }

    expect(files).toEqual([join(root, 'thumbs', ownerId, 'visible.jpg')]);
  });

  it('should not fail when saved frames cannot be deleted', async () => {
    vi.spyOn(storage, 'unlinkDir').mockRejectedValue(new Error('permission denied'));

    await expect(create().deleteAll({ assetId, ownerId })).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledOnce();
  });
});
