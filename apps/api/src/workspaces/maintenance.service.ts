import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import { ENV, type Env } from '../config/config.module';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';
import { WorkspacesService } from './workspaces.service';

const HOUR_MS = 60 * 60_000;
const DAY_MS = 24 * HOUR_MS;
/** A file younger than this may belong to an upload whose row is not committed yet. */
export const ORPHAN_GRACE_MS = HOUR_MS;

/**
 * Housekeeping that keeps the disk and the database telling the same story.
 *
 * Files and rows cannot be changed in one transaction, so every write path is
 * ordered to fail safe and this sweep repairs what a crash in between leaves
 * behind. Both tasks are idempotent, so several API instances may run them.
 */
@Injectable()
export class MaintenanceService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(MaintenanceService.name);
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly workspaces: WorkspacesService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  onApplicationBootstrap(): void {
    if (this.env.NODE_ENV === 'test') return; // tests call the tasks directly
    void this.runAll();
    this.timer = setInterval(() => void this.runAll(), HOUR_MS);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  private async runAll(): Promise<void> {
    try {
      await this.purgeIdleWorkspaces();
      await this.removeOrphanFiles();
    } catch (err) {
      this.logger.warn({ err: err instanceof Error ? err.message : err }, 'maintenance failed');
    }
  }

  /** Delete stored files that no document refers to. Returns how many. */
  async removeOrphanFiles(graceMs = ORPHAN_GRACE_MS): Promise<number> {
    const cutoff = Date.now() - graceMs;
    const old = (await this.storage.list()).filter((f) => f.modifiedAt.getTime() <= cutoff);
    if (old.length === 0) return 0;
    const referenced = await this.prisma.document.findMany({
      where: { storageKey: { in: old.map((f) => f.key) } },
      select: { storageKey: true },
    });
    const keep = new Set(referenced.map((d) => d.storageKey));
    const orphans = old.filter((f) => !keep.has(f.key)).map((f) => f.key);
    await this.storage.deleteQuietly(orphans);
    if (orphans.length) this.logger.log({ count: orphans.length }, 'removed orphan files');
    return orphans.length;
  }

  /** Delete workspaces nobody has used for the retention period. Returns how many. */
  async purgeIdleWorkspaces(now = new Date()): Promise<number> {
    const days = this.env.WORKSPACE_RETENTION_DAYS;
    if (days === 0) return 0;
    const idle = await this.prisma.workspace.findMany({
      where: { lastActiveAt: { lt: new Date(now.getTime() - days * DAY_MS) } },
      select: { id: true },
      take: 200,
    });
    let purged = 0;
    for (const { id } of idle) {
      try {
        await this.workspaces.delete(id);
        purged += 1;
      } catch (err) {
        // One stubborn workspace must not block the rest; it is retried next hour.
        this.logger.warn(
          { workspaceId: id, err: err instanceof Error ? err.message : err },
          'purge failed',
        );
      }
    }
    if (purged) this.logger.log({ count: purged }, 'purged idle workspaces');
    return purged;
  }
}
