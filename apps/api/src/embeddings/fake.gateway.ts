import { createHash } from 'node:crypto';
import type { EmbeddingGateway, RerankResult } from './embedding.gateway';

/**
 * Deterministic embeddings: a hashed bag of words. Texts that share words
 * get similar vectors, so retrieval tests are meaningful and repeatable
 * without calling a paid API.
 */
export class FakeEmbeddingGateway implements EmbeddingGateway {
  readonly model = 'fake-hash-embedding';
  calls = 0;
  private failuresLeft = 0;
  private failure: unknown = null;

  constructor(readonly dimensions = 1024) {}

  failNext(error: unknown, times = 1): void {
    this.failure = error;
    this.failuresLeft = times;
  }

  reset(): void {
    this.calls = 0;
    this.failuresLeft = 0;
  }

  async embed(texts: string[]): Promise<number[][]> {
    this.calls += 1;
    if (this.failuresLeft > 0) {
      this.failuresLeft -= 1;
      throw this.failure;
    }
    return texts.map((t) => this.vector(t));
  }

  async rerank(query: string, documents: string[], topK: number): Promise<RerankResult[]> {
    const q = this.vector(query);
    return documents
      .map((d, index) => ({ index, score: dot(q, this.vector(d)) }))
      .sort((a, b) => b.score - a.score)
      .slice(0, topK);
  }

  private vector(text: string): number[] {
    const v = new Array<number>(this.dimensions).fill(0);
    for (const word of text.toLowerCase().match(/[a-z0-9+#]+/g) ?? []) {
      if (word.length < 2) continue;
      const hash = createHash('md5').update(word).digest();
      const slot = hash.readUInt32BE(0) % this.dimensions;
      v[slot] = (v[slot] ?? 0) + 1;
    }
    const norm = Math.sqrt(v.reduce((s, x) => s + x * x, 0)) || 1;
    return v.map((x) => x / norm);
  }
}

const dot = (a: number[], b: number[]) => a.reduce((s, x, i) => s + x * (b[i] ?? 0), 0);
