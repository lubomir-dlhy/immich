import { execFile } from 'node:child_process';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { LoggingRepository } from 'src/repositories/logging.repository.js';
import { MediaRepository } from 'src/repositories/media.repository.js';
import { automock } from 'test/utils.js';

const frameFolders = async () => {
  const entries = await readdir(tmpdir());
  return entries.filter((entry) => entry.startsWith('immich-pet-frames-'));
};

describe('MediaRepository.extractVideoFrame', () => {
  let sut: MediaRepository;
  let folder: string;
  let video: string;

  beforeAll(async () => {
    folder = await mkdtemp(join(tmpdir(), 'immich-video-frame-spec-'));
    video = join(folder, 'video.mp4');
    await promisify(execFile)('ffmpeg', ['-f', 'lavfi', '-i', 'testsrc=size=64x48:rate=10:duration=2', video]);
  });

  beforeEach(() => {
    sut = new MediaRepository(
      automock(LoggingRepository, { args: [undefined, { getEnv: () => ({}) }], strict: false }),
    );
  });

  afterAll(async () => {
    await rm(folder, { recursive: true, force: true });
  });

  it('should return a different jpeg for each timestamp and clean up', async () => {
    const before = await frameFolders();
    const first = await sut.extractVideoFrame(video, 0);
    const second = await sut.extractVideoFrame(video, 1234);

    for (const frame of [first, second]) {
      expect(frame.subarray(0, 3)).toEqual(Buffer.from([0xff, 0xd8, 0xff]));
    }
    expect(second.equals(first)).toBe(false);
    expect(await frameFolders()).toEqual(before);
  });

  it('should reject when there is no frame at the timestamp', async () => {
    const before = await frameFolders();
    await expect(sut.extractVideoFrame(video, 60_000)).rejects.toThrow();
    expect(await frameFolders()).toEqual(before);
  });

  it('should reject when the video cannot be read', async () => {
    await expect(sut.extractVideoFrame(join(folder, 'missing.mp4'), 0)).rejects.toThrow();
  });
});
