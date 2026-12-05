export const EMBEDDING_GATEWAY = Symbol('EMBEDDING_GATEWAY');

export interface RerankResult {
  index: number;
  score: number;
}

export interface EmbeddingGateway {
  /** Stored with each document so a model change is detectable. */
  readonly model: string;
  readonly dimensions: number;
  /**
   * `document` at ingest time, `query` at search time. `background` says
   * nobody is waiting on the result, so a provider rate limit should be waited
   * out instead of failing fast. Indexing is always treated as background.
   */
  embed(
    texts: string[],
    kind: 'document' | 'query',
    options?: { background?: boolean },
  ): Promise<number[][]>;
  /** Reorder candidates by relevance to the query, best first. */
  rerank(query: string, documents: string[], topK: number): Promise<RerankResult[]>;
}
