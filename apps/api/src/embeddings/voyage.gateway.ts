import { z } from 'zod';
import { AppError } from '../common/app-error';
import type { EmbeddingGateway, RerankResult } from './embedding.gateway';

const EmbedResponse = z.object({
  data: z.array(z.object({ index: z.number(), embedding: z.array(z.number()) })),
});
const RerankResponse = z.object({
  data: z.array(z.object({ index: z.number(), relevance_score: z.number() })),
});

const BASE_URL = 'https://api.voyageai.com/v1';
const BATCH_SIZE = 96;
const RETRYABLE = new Set([408, 429, 500, 502, 503, 504]);

class RateLimited extends Error {
  constructor() {
    super('Voyage rate limit reached (429)');
  }
}

export class VoyageEmbeddingGateway implements EmbeddingGateway {
  constructor(
    private readonly apiKey: string,
    readonly model: string,
    readonly dimensions: number,
    private readonly rerankModel: string,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly backoffMs = 500,
    /** Long enough for a per-minute limit to free up a slot. */
    private readonly rateLimitWaitMs = 21_000,
  ) {}

  async embed(
    texts: string[],
    kind: 'document' | 'query',
    options: { background?: boolean } = {},
  ): Promise<number[][]> {
    const out: number[][] = [];
    for (let i = 0; i < texts.length; i += BATCH_SIZE) {
      const batch = texts.slice(i, i + BATCH_SIZE);
      const json = await this.post(
        '/embeddings',
        { input: batch, model: this.model, input_type: kind },
        kind === 'document' || options.background === true, // background work can wait; a live search cannot
      );
      const parsed = EmbedResponse.safeParse(json);
      if (!parsed.success || parsed.data.data.length !== batch.length) {
        throw new AppError(
          'EMBEDDING_ERROR',
          'The embedding service returned an unexpected response.',
        );
      }
      const ordered = [...parsed.data.data].sort((a, b) => a.index - b.index);
      for (const item of ordered) {
        if (item.embedding.length !== this.dimensions) {
          throw new AppError(
            'EMBEDDING_ERROR',
            `Embedding size ${item.embedding.length} does not match EMBEDDING_DIM=${this.dimensions}.`,
          );
        }
        out.push(item.embedding);
      }
    }
    return out;
  }

  async rerank(query: string, documents: string[], topK: number): Promise<RerankResult[]> {
    if (documents.length === 0) return [];
    const json = await this.post('/rerank', {
      query,
      documents,
      model: this.rerankModel,
      top_k: topK,
    });
    const parsed = RerankResponse.safeParse(json);
    if (!parsed.success) {
      throw new AppError('EMBEDDING_ERROR', 'The rerank service returned an unexpected response.');
    }
    return parsed.data.data.map((d) => ({ index: d.index, score: d.relevance_score }));
  }

  /**
   * POST with retries for transient failures.
   *
   * Rate limits (429) are handled by who is waiting. Indexing a document is
   * background work, so it waits out the provider's per-minute window. A
   * search query has a person waiting, so it retries once quickly and then
   * fails, and the chat degrades to answering without retrieved passages.
   */
  private async post(path: string, body: unknown, patient = false): Promise<unknown> {
    let lastError: unknown;
    const attempts = patient ? 4 : 2;
    for (let attempt = 0; attempt < attempts; attempt++) {
      if (attempt > 0) {
        const rateLimited = lastError instanceof RateLimited;
        const wait =
          rateLimited && patient ? this.rateLimitWaitMs : this.backoffMs * 2 ** (attempt - 1);
        await new Promise((r) => setTimeout(r, wait));
      }
      try {
        const res = await this.fetchImpl(`${BASE_URL}${path}`, {
          method: 'POST',
          headers: { authorization: `Bearer ${this.apiKey}`, 'content-type': 'application/json' },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(30_000),
        });
        if (res.ok) return await res.json();
        lastError =
          res.status === 429
            ? new RateLimited()
            : new Error(`Voyage ${path} responded ${res.status}`);
        if (!RETRYABLE.has(res.status)) break;
      } catch (err) {
        lastError = err;
      }
    }
    throw new AppError(
      'EMBEDDING_ERROR',
      'The embedding service is unavailable. Please try again.',
      { cause: lastError },
    );
  }
}
