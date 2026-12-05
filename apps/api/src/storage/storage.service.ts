import { mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { ENV, type Env } from '../config/config.module';

/**
 * Local-disk file store. Keys are UUIDs we generate, never user filenames,
 * so a hostile filename cannot escape the directory. In production this is
 * the class to replace with S3.
 */
@Injectable()
export class StorageService {
  private readonly logger = new Logger(StorageService.name);
  private readonly root: string;

  constructor(@Inject(ENV) env: Env) {
    this.root = resolve(env.STORAGE_DIR);
  }

  async put(key: string, data: Buffer): Promise<void> {
    await mkdir(this.root, { recursive: true });
    await writeFile(this.path(key), data);
  }

  get(key: string): Promise<Buffer> {
    return readFile(this.path(key));
  }

  async delete(key: string): Promise<void> {
    await rm(this.path(key), { force: true });
  }

  /**
   * For cleanup after the database has already committed: a file that cannot
   * be removed now must not fail the request. The maintenance sweep removes
   * any file no document points at.
   */
  async deleteQuietly(keys: string[]): Promise<void> {
    const results = await Promise.allSettled(keys.map((k) => this.delete(k)));
    const failed = results.filter((r) => r.status === 'rejected').length;
    if (failed) this.logger.warn({ failed }, 'files left for the maintenance sweep');
  }

  /** Every stored file with its last-modified time. */
  async list(): Promise<{ key: string; modifiedAt: Date }[]> {
    const names = await readdir(this.root).catch(() => [] as string[]);
    const out: { key: string; modifiedAt: Date }[] = [];
    for (const key of names) {
      if (!/^[A-Za-z0-9-]+$/.test(key)) continue; // not one of ours
      const info = await stat(join(this.root, key)).catch(() => null);
      if (info?.isFile()) out.push({ key, modifiedAt: info.mtime });
    }
    return out;
  }

  private path(key: string): string {
    if (!/^[A-Za-z0-9-]+$/.test(key)) throw new Error('Invalid storage key');
    return join(this.root, key);
  }
}
