import { createHash } from 'node:crypto';
import { Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { PrismaService } from '../prisma/prisma.service';
import type { EmbeddingGateway, RerankResult } from './embedding.gateway';

/**
 * Wraps an embedding provider with a Postgres-backed cache.
 *
 * An embedding depends only on the model and the text, so the same resume
 * section, requirement or question never needs to be embedded twice. This
 * cuts cost and latency, and matters most when the provider is rate limited.
 * Keys are hashes, so the cache holds no user text. A cache failure is never
 * fatal: we fall through to the provider.
 */
export class CachingEmbeddingGateway implements EmbeddingGateway {
  private readonly logger = new Logger(CachingEmbeddingGateway.name);

  constructor(
    private readonly inner: EmbeddingGateway,
    private readonly prisma: PrismaService,
  ) {}

  get model(): string {
    return this.inner.model;
  }
  get dimensions(): number {
    return this.inner.dimensions;
  }

  async embed(
    texts: string[],
    kind: 'document' | 'query',
    options?: { background?: boolean },
  ): Promise<number[][]> {
    if (texts.length === 0) return [];
    const keys = texts.map((t) =>
      createHash('sha256').update(`${this.model}\n${kind}\n${t}`).digest('hex'),
    );
    const cached = await this.read(keys);

    const missing = [...new Set(keys.filter((k) => !cached.has(k)))];
    if (missing.length) {
      const fresh = await this.inner.embed(
        missing.map((k) => texts[keys.indexOf(k)] as string),
        kind,
        options,
      );
      missing.forEach((k, i) => cached.set(k, fresh[i] as number[]));
      await this.write(missing.map((k, i) => ({ key: k, vector: fresh[i] as number[] })));
    }
    return keys.map((k) => cached.get(k) as number[]);
  }

  rerank(query: string, documents: string[], topK: number): Promise<RerankResult[]> {
    return this.inner.rerank(query, documents, topK);
  }

  private async read(keys: string[]): Promise<Map<string, number[]>> {
    try {
      const rows = await this.prisma.$queryRaw<{ key: string; embedding: string }[]>(Prisma.sql`
        SELECT key, embedding::text AS embedding FROM embedding_cache WHERE key = ANY(${keys})`);
      return new Map(rows.map((r) => [r.key, JSON.parse(r.embedding) as number[]]));
    } catch (err) {
      this.logger.warn(
        { err: err instanceof Error ? err.message : err },
        'embedding cache read failed',
      );
      return new Map();
    }
  }

  private async write(entries: { key: string; vector: number[] }[]): Promise<void> {
    try {
      for (const e of entries) {
        await this.prisma.$executeRaw(Prisma.sql`
          INSERT INTO embedding_cache (key, model, embedding)
          VALUES (${e.key}, ${this.model}, ${`[${e.vector.join(',')}]`}::vector)
          ON CONFLICT (key) DO NOTHING`);
      }
    } catch (err) {
      this.logger.warn(
        { err: err instanceof Error ? err.message : err },
        'embedding cache write failed',
      );
    }
  }
}
