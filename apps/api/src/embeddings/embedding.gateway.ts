export const EMBEDDING_GATEWAY = Symbol('EMBEDDING_GATEWAY');

export interface RerankResult {
  index: number;
  score: number;
}

export interface EmbeddingGateway {
  /** Stored with each document so a model change is detectable. */
  readonly model: string;
  readonly dimensions: number;
  /** `document` at ingest time, `query` at search time. */
  embed(texts: string[], kind: 'document' | 'query'): Promise<number[][]>;
  /** Reorder candidates by relevance to the query, best first. */
  rerank(query: string, documents: string[], topK: number): Promise<RerankResult[]>;
}
