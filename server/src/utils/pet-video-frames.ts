import { constants } from 'node:fs';
import { join } from 'node:path';
import { finished } from 'node:stream/promises';
import { StorageCore } from 'src/cores/storage.core.js';
import { StorageFolder } from 'src/enum.js';
import { AssetRepository } from 'src/repositories/asset.repository.js';
import { CryptoRepository } from 'src/repositories/crypto.repository.js';
import { LoggingRepository } from 'src/repositories/logging.repository.js';
import { MediaRepository } from 'src/repositories/media.repository.js';
import { StorageRepository } from 'src/repositories/storage.repository.js';

const MAX_CONCURRENT_EXTRACTIONS = 2;
const SLOT_TIMEOUT_MS = 60_000;
const JPEG_START = Buffer.from([0xff, 0xd8]);
const JPEG_END = Buffer.from([0xff, 0xd9]);

type FrameOwner = { assetId: string; ownerId: string };
type FrameSource = FrameOwner & { originalPath: string; frameTimestampMs: number };
type FramePath = { folder: string; version: string; path: string };

type Repositories = {
  asset: AssetRepository;
  crypto: CryptoRepository;
  logger: LoggingRepository;
  media: MediaRepository;
  storage: StorageRepository;
};

const isCompleteJpeg = (frame: Buffer) =>
  frame.subarray(0, 2).equals(JPEG_START) && frame.subarray(-2).equals(JPEG_END);

export class PetVideoFrames {
  private readonly pending = new Map<string, Promise<Buffer>>();
  private readonly waiting: Array<() => void> = [];
  private active = 0;

  constructor(private repositories: Repositories) {}

  async get(source: FrameSource): Promise<Buffer> {
    const target = await this.getPath(source);
    const key = target?.path ?? `${source.originalPath}:${source.frameTimestampMs}`;
    const pending = this.pending.get(key);
    if (pending) {
      return pending;
    }

    const frame = this.load(source, target);
    this.pending.set(key, frame);
    try {
      return await frame;
    } finally {
      this.pending.delete(key);
    }
  }

  async extract(originalPath: string, frameTimestampMs: number): Promise<Buffer> {
    if (this.active < MAX_CONCURRENT_EXTRACTIONS) {
      this.active++;
    } else {
      await new Promise<void>((resolve) => {
        this.waiting.push(resolve);
      });
    }

    let isHeld = true;
    const release = () => {
      if (!isHeld) {
        return;
      }
      isHeld = false;
      const next = this.waiting.shift();
      if (next) {
        next();
      } else {
        this.active--;
      }
    };
    const timeout = setTimeout(release, SLOT_TIMEOUT_MS);

    try {
      return await this.repositories.media.extractVideoFrame(originalPath, frameTimestampMs);
    } finally {
      clearTimeout(timeout);
      release();
    }
  }

  async deleteAll(owner: FrameOwner): Promise<void> {
    try {
      await this.repositories.storage.unlinkDir(this.getFolder(owner), { recursive: true, force: true });
    } catch (error) {
      this.repositories.logger.warn(`Unable to delete the pet video frames of asset ${owner.assetId}: ${error}`);
    }
  }

  private getFolder({ assetId, ownerId }: FrameOwner) {
    return join(StorageCore.getNestedFolder(StorageFolder.Thumbnails, ownerId, assetId), `.${assetId}_pet-frames`);
  }

  private async getPath(source: FrameSource): Promise<FramePath | undefined> {
    const { storage } = this.repositories;
    if (!(await storage.checkFileExists(source.originalPath, constants.R_OK))) {
      return;
    }

    try {
      const { size, mtime } = await storage.stat(source.originalPath);
      const folder = this.getFolder(source);
      const version = `${size}-${mtime.getTime()}_`;
      return { folder, version, path: join(folder, `${version}${source.frameTimestampMs}.jpg`) };
    } catch {
      return;
    }
  }

  private async load(source: FrameSource, target?: FramePath): Promise<Buffer> {
    if (target) {
      try {
        const saved = await this.repositories.storage.readFile(target.path);
        if (isCompleteJpeg(saved)) {
          return saved;
        }
      } catch (error) {
        this.repositories.logger.debug(`No saved pet video frame: ${error}`);
      }
    }

    const frame = await this.extract(source.originalPath, source.frameTimestampMs);
    if (target && isCompleteJpeg(frame)) {
      await this.save(source, target, frame);
    }
    return frame;
  }

  private async save(owner: FrameOwner, { folder, version, path }: FramePath, frame: Buffer): Promise<void> {
    const { asset, crypto, logger, storage } = this.repositories;
    const temporaryPath = `${path}.${crypto.randomUUID()}.tmp`;

    try {
      storage.mkdirSync(folder);
      try {
        await finished(storage.createWriteStream(temporaryPath).end(frame));
        await storage.rename(temporaryPath, path);
      } catch (error) {
        await storage.unlink(temporaryPath);
        throw error;
      }

      if (!(await asset.getById(owner.assetId))) {
        await this.deleteAll(owner);
        return;
      }

      const files = await storage.readdir(folder);
      await Promise.all(
        files.filter((file) => !file.startsWith(version)).map((file) => storage.unlink(join(folder, file))),
      );
    } catch (error) {
      logger.warn(`Unable to save a pet video frame of asset ${owner.assetId}: ${error}`);
    }
  }
}
