import { randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, rename, rmdir, stat, unlink, writeFile } from "node:fs/promises";
import { dirname, relative, resolve, sep } from "node:path";
import {
  BlobNotFoundError,
  del as blobDelete,
  get as blobGet,
  list as blobList,
  put as blobPut,
} from "@vercel/blob";
import { HttpError } from "../http-error.js";

export interface SpeakingAudioObject {
  pathname: string;
  bytes: number;
  uploadedAt: Date;
}

/** Moves opaque temporary speaking audio objects; metadata lives in the database. */
export interface SpeakingAudioStore {
  put(pathname: string, bytes: Buffer, contentType?: string): Promise<void>;
  get(pathname: string): Promise<Buffer | undefined>;
  list(prefix: string): Promise<SpeakingAudioObject[]>;
  delete(pathnames: readonly string[]): Promise<void>;
}

const isMissing = (error: unknown): boolean =>
  Boolean(error && typeof error === "object" && "code" in error && error.code === "ENOENT");

export class MemorySpeakingAudioStore implements SpeakingAudioStore {
  private readonly objects = new Map<string, { bytes: Buffer; uploadedAt: Date }>();

  async put(pathname: string, bytes: Buffer): Promise<void> {
    this.objects.set(pathname, { bytes: Buffer.from(bytes), uploadedAt: new Date() });
  }

  async get(pathname: string): Promise<Buffer | undefined> {
    const entry = this.objects.get(pathname);
    return entry ? Buffer.from(entry.bytes) : undefined;
  }

  async list(prefix: string): Promise<SpeakingAudioObject[]> {
    return [...this.objects.entries()]
      .filter(([pathname]) => pathname.startsWith(prefix))
      .map(([pathname, entry]) => ({ pathname, bytes: entry.bytes.length, uploadedAt: entry.uploadedAt }));
  }

  async delete(pathnames: readonly string[]): Promise<void> {
    for (const pathname of pathnames) this.objects.delete(pathname);
  }

  get size(): number {
    return this.objects.size;
  }
}

export class FileSpeakingAudioStore implements SpeakingAudioStore {
  private readonly root: string;

  constructor(root: string) {
    this.root = resolve(root);
  }

  private pathOf(pathname: string): string {
    const full = resolve(this.root, pathname);
    if (full !== this.root && !full.startsWith(this.root + sep)) throw new Error("临时音频路径无效");
    return full;
  }

  async put(pathname: string, bytes: Buffer): Promise<void> {
    const full = this.pathOf(pathname);
    await mkdir(dirname(full), { recursive: true });
    const temporary = `${full}.${randomUUID()}.tmp`;
    try {
      await writeFile(temporary, bytes);
      await rename(temporary, full);
    } catch (error) {
      await unlink(temporary).catch(() => undefined);
      throw error;
    }
  }

  async get(pathname: string): Promise<Buffer | undefined> {
    try {
      return await readFile(this.pathOf(pathname));
    } catch (error) {
      if (isMissing(error)) return undefined;
      throw error;
    }
  }

  async list(prefix: string): Promise<SpeakingAudioObject[]> {
    const base = this.pathOf(prefix);
    let info;
    try {
      info = await stat(base);
    } catch (error) {
      if (isMissing(error)) return [];
      throw error;
    }
    const files: string[] = [];
    if (info.isFile()) files.push(base);
    else if (info.isDirectory()) await walk(base, files);
    return Promise.all(files.map(async (file) => {
      const item = await stat(file);
      return {
        pathname: relative(this.root, file).split(sep).join("/"),
        bytes: item.size,
        uploadedAt: item.mtime,
      };
    }));
  }

  async delete(pathnames: readonly string[]): Promise<void> {
    const directories = new Set<string>();
    for (const pathname of pathnames) {
      const full = this.pathOf(pathname);
      directories.add(dirname(full));
      try {
        await unlink(full);
      } catch (error) {
        if (!isMissing(error)) throw error;
      }
    }
    for (const directory of directories) await this.prune(directory);
  }

  private async prune(directory: string): Promise<void> {
    let current = directory;
    while (current !== this.root && current.startsWith(this.root + sep)) {
      try {
        await rmdir(current);
      } catch {
        return;
      }
      current = dirname(current);
    }
  }
}

async function walk(directory: string, files: string[]): Promise<void> {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const full = resolve(directory, entry.name);
    if (entry.isDirectory()) await walk(full, files);
    else if (entry.isFile()) files.push(full);
  }
}

export interface BlobSpeakingAudioStoreOptions {
  token?: string;
  put?: typeof blobPut;
  get?: typeof blobGet;
  list?: typeof blobList;
  delete?: typeof blobDelete;
}

export class BlobSpeakingAudioStore implements SpeakingAudioStore {
  private readonly tokenValue: string | undefined;
  private readonly putBlob: typeof blobPut;
  private readonly getBlob: typeof blobGet;
  private readonly listBlobs: typeof blobList;
  private readonly deleteBlobs: typeof blobDelete;

  constructor(options: BlobSpeakingAudioStoreOptions = {}) {
    this.tokenValue = options.token ?? process.env.BLOB_READ_WRITE_TOKEN;
    this.putBlob = options.put ?? blobPut;
    this.getBlob = options.get ?? blobGet;
    this.listBlobs = options.list ?? blobList;
    this.deleteBlobs = options.delete ?? blobDelete;
  }

  private token(): string {
    if (!this.tokenValue) throw new HttpError("音频服务尚未完成配置。", 503);
    return this.tokenValue;
  }

  async put(pathname: string, bytes: Buffer, contentType = "application/octet-stream"): Promise<void> {
    await this.putBlob(pathname, bytes, {
      access: "private",
      token: this.token(),
      addRandomSuffix: false,
      allowOverwrite: true,
      contentType,
    });
  }

  async get(pathname: string): Promise<Buffer | undefined> {
    try {
      const result = await this.getBlob(pathname, {
        access: "private",
        token: this.token(),
        useCache: false,
      });
      if (!result || result.statusCode !== 200) return undefined;
      const stream = result.stream as unknown as ReadableStream<Uint8Array>;
      return Buffer.from(await new Response(stream).arrayBuffer());
    } catch (error) {
      if (error instanceof BlobNotFoundError) return undefined;
      throw error;
    }
  }

  async list(prefix: string): Promise<SpeakingAudioObject[]> {
    const objects: SpeakingAudioObject[] = [];
    let cursor: string | undefined;
    do {
      const page = await this.listBlobs({ prefix, token: this.token(), cursor, limit: 1000 });
      for (const blob of page.blobs) {
        objects.push({ pathname: blob.pathname, bytes: blob.size, uploadedAt: blob.uploadedAt });
      }
      cursor = page.hasMore ? page.cursor : undefined;
    } while (cursor);
    return objects;
  }

  async delete(pathnames: readonly string[]): Promise<void> {
    for (let index = 0; index < pathnames.length; index += 100) {
      await this.deleteBlobs(pathnames.slice(index, index + 100), { token: this.token() });
    }
  }
}
