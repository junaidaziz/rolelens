import { Controller, Get, Header, Headers, Inject } from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import { Prisma } from '@prisma/client';
import { timingSafeEqual } from 'node:crypto';
import { AppError } from '../common/app-error';
import { ENV, type Env } from '../config/config.module';
import { type MetricsSnapshot, renderMetrics } from '../observability/metrics';
import { PrismaService } from '../prisma/prisma.service';

type Count = { key: string; n: bigint };

/**
 * Prometheus scrape endpoint. Everything is read from Postgres, not from
 * in-process counters, so every API instance reports the same numbers and a
 * restart loses nothing. It exposes counts and timings across all workspaces,
 * never content; set METRICS_TOKEN to require a bearer token.
 */
@SkipThrottle()
@Controller('metrics')
export class MetricsController {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  @Get()
  @Header('content-type', 'text/plain; version=0.0.4; charset=utf-8')
  @Header('cache-control', 'no-store')
  async metrics(@Headers('authorization') authorization?: string): Promise<string> {
    this.authorize(authorization);
    return renderMetrics(await this.snapshot());
  }

  private authorize(header: string | undefined): void {
    const expected = this.env.METRICS_TOKEN;
    if (!expected) return;
    const given = Buffer.from(header?.replace(/^Bearer /i, '') ?? '');
    const want = Buffer.from(expected);
    if (given.length !== want.length || !timingSafeEqual(given, want)) {
      throw new AppError('NOT_FOUND', 'Not found.');
    }
  }

  private async snapshot(): Promise<MetricsSnapshot> {
    const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const [answers, jobs, documents, fits, traces, oldest] = await Promise.all([
      this.prisma.$queryRaw<Count[]>(Prisma.sql`
        SELECT status::text AS key, count(*) AS n FROM messages WHERE role = 'assistant' GROUP BY 1`),
      this.prisma.$queryRaw<Count[]>(Prisma.sql`
        SELECT status::text AS key, count(*) AS n FROM jobs GROUP BY 1`),
      this.prisma.$queryRaw<Count[]>(Prisma.sql`
        SELECT status::text AS key, count(*) AS n FROM documents GROUP BY 1`),
      this.prisma.$queryRaw<Count[]>(Prisma.sql`
        SELECT status::text AS key, count(*) AS n FROM fit_reports GROUP BY 1`),
      this.prisma.$queryRaw<
        {
          n: bigint;
          p50: number | null;
          p95: number | null;
          ttft50: number | null;
          ttft95: number | null;
          cost: number | null;
          tokens: number | null;
          uncited: bigint;
        }[]
      >(Prisma.sql`
        SELECT count(*) AS n,
          percentile_cont(0.5) WITHIN GROUP (ORDER BY (timings_ms->>'total')::float) AS p50,
          percentile_cont(0.95) WITHIN GROUP (ORDER BY (timings_ms->>'total')::float) AS p95,
          percentile_cont(0.5) WITHIN GROUP (ORDER BY (timings_ms->>'time_to_first_token')::float) AS ttft50,
          percentile_cont(0.95) WITHIN GROUP (ORDER BY (timings_ms->>'time_to_first_token')::float) AS ttft95,
          sum(cost_usd)::float AS cost,
          sum((signals->>'total_tokens')::float)::float AS tokens,
          count(*) FILTER (WHERE (signals->>'uncited_answer')::boolean) AS uncited
        FROM query_traces WHERE created_at >= ${since}`),
      this.prisma.job.findFirst({
        where: { status: 'queued' },
        orderBy: { createdAt: 'asc' },
        select: { createdAt: true },
      }),
    ]);
    const toRecord = (rows: Count[]) => Object.fromEntries(rows.map((r) => [r.key, Number(r.n)]));
    const t = traces[0];
    const pair = (a: number | null | undefined, b: number | null | undefined) =>
      a == null || b == null ? null : { p50: Math.round(a), p95: Math.round(b) };
    return {
      answersByStatus: toRecord(answers),
      jobsByStatus: toRecord(jobs),
      documentsByStatus: toRecord(documents),
      fitReportsByStatus: toRecord(fits),
      latencyMs: pair(t?.p50, t?.p95),
      firstTokenMs: pair(t?.ttft50, t?.ttft95),
      costUsd24h: Number((t?.cost ?? 0).toFixed(4)),
      tokens24h: Math.round(t?.tokens ?? 0),
      uncitedAnswers24h: Number(t?.uncited ?? 0),
      oldestQueuedJobSeconds: oldest
        ? Math.max(0, Math.round((Date.now() - oldest.createdAt.getTime()) / 1000))
        : 0,
    };
  }
}
