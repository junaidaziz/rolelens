import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { ENV, type Env } from '../config/config.module';
import { PrismaService } from '../prisma/prisma.service';

export type JobType = 'ingest_document' | 'generate_fit_report';
export interface JobContext {
  attempt: number;
  /** True when a failure now will not be retried. */
  lastAttempt: boolean;
}
export type JobHandler = (payload: Record<string, string>, context: JobContext) => Promise<void>;

/** Thrown by a handler to say "do not retry this". */
export class PermanentJobError extends Error {}

interface ClaimedJob {
  id: string;
  type: JobType;
  payload: Record<string, string>;
  attempts: number;
}

export const MAX_ATTEMPTS = 3;
const STUCK_AFTER_MS = 5 * 60_000;

/**
 * A small Postgres-backed work queue. Jobs are claimed with
 * FOR UPDATE SKIP LOCKED so several workers never take the same job, and
 * they survive a restart because the state lives in the database.
 *
 * Chosen over Redis/BullMQ to keep the stack to one stateful service. In
 * production this is the piece to swap for SQS plus a separate worker.
 */
@Injectable()
export class JobQueueService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(JobQueueService.name);
  private readonly handlers = new Map<JobType, JobHandler>();
  private timer: NodeJS.Timeout | null = null;
  private active = 0;
  private stopping = false;
  /** Base delay for retries. Overridden to 0 in tests. */
  backoffMs = 5_000;
  concurrency = 2;

  constructor(
    private readonly prisma: PrismaService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  register(type: JobType, handler: JobHandler): void {
    this.handlers.set(type, handler);
  }

  /**
   * Queue a job. Pass the caller's transaction to make "the row exists" and
   * "its job exists" one fact: neither is saved without the other. The job is
   * then only visible after commit, so the caller calls wake() afterwards.
   */
  async enqueue(
    type: JobType,
    payload: Record<string, string>,
    tx?: Prisma.TransactionClient,
  ): Promise<string> {
    const job = await (tx ?? this.prisma).job.create({ data: { type, payload } });
    if (!tx) this.kick();
    return job.id;
  }

  /** Start work now instead of waiting for the next poll. */
  wake(): void {
    this.kick();
  }

  onApplicationBootstrap(): void {
    // Tests drive the queue explicitly with runUntilIdle() so they are deterministic.
    if (this.env.NODE_ENV === 'test') return;
    void this.recoverStuck();
    this.timer = setInterval(() => this.kick(), 1_000);
  }

  async onModuleDestroy(): Promise<void> {
    this.stopping = true;
    if (this.timer) clearInterval(this.timer);
    // Let in-flight jobs finish so a deploy does not strand a document mid-way.
    const deadline = Date.now() + 10_000;
    while (this.active > 0 && Date.now() < deadline) await sleep(50);
  }

  /** Re-queue jobs left `running` by a process that died. */
  async recoverStuck(olderThanMs = STUCK_AFTER_MS): Promise<number> {
    const result = await this.prisma.job.updateMany({
      where: { status: 'running', lockedAt: { lt: new Date(Date.now() - olderThanMs) } },
      data: { status: 'queued', lockedAt: null },
    });
    if (result.count) this.logger.warn({ count: result.count }, 'recovered stuck jobs');
    return result.count;
  }

  /** Process jobs until none are runnable. Used by tests. */
  async runUntilIdle(): Promise<void> {
    for (;;) {
      const job = await this.claim();
      if (!job) return;
      await this.run(job);
    }
  }

  private kick(): void {
    if (this.stopping || this.env.NODE_ENV === 'test') return;
    while (this.active < this.concurrency) {
      this.active += 1;
      void this.claim()
        .then((job) => (job ? this.run(job).then(() => true) : false))
        .catch((err: unknown) => {
          this.logger.error({ err }, 'job loop error');
          return false;
        })
        .then((didWork) => {
          this.active -= 1;
          if (didWork) this.kick();
        });
    }
  }

  /** Atomically take the oldest runnable job, if any. */
  async claim(): Promise<ClaimedJob | null> {
    // Timestamps come from the application clock on both sides of the
    // comparison. Prisma fills `run_after` with the app's time, so comparing
    // it with the database's now() breaks when the two clocks drift apart.
    const now = new Date();
    const rows = await this.prisma.$queryRaw<ClaimedJob[]>(Prisma.sql`
      UPDATE jobs SET status = 'running', locked_at = ${now}, attempts = attempts + 1
      WHERE id = (
        SELECT id FROM jobs
        WHERE status = 'queued' AND run_after <= ${now}
        ORDER BY created_at
        FOR UPDATE SKIP LOCKED
        LIMIT 1
      )
      RETURNING id, type, payload, attempts`);
    return rows[0] ?? null;
  }

  private async run(job: ClaimedJob): Promise<void> {
    const handler = this.handlers.get(job.type);
    try {
      if (!handler) throw new PermanentJobError(`No handler for job type ${job.type}`);
      await handler(job.payload, {
        attempt: job.attempts,
        lastAttempt: job.attempts >= MAX_ATTEMPTS,
      });
      await this.prisma.job.update({
        where: { id: job.id },
        data: { status: 'done', lockedAt: null },
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const retry = !(err instanceof PermanentJobError) && job.attempts < MAX_ATTEMPTS;
      this.logger.warn(
        { jobId: job.id, type: job.type, attempts: job.attempts, retry },
        `job failed: ${message}`,
      );
      await this.prisma.job.update({
        where: { id: job.id },
        data: {
          status: retry ? 'queued' : 'failed',
          lockedAt: null,
          lastError: message.slice(0, 500),
          // Exponential backoff: 1x, 6x, 36x the base delay.
          runAfter: new Date(Date.now() + this.backoffMs * 6 ** (job.attempts - 1)),
        },
      });
    }
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
