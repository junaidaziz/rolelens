import { Inject, Injectable, Logger } from '@nestjs/common';
import type { RetrievedChunkTrace } from '@rolelens/shared';
import { ENV, type Env } from '../config/config.module';
import { EMBEDDING_GATEWAY, type EmbeddingGateway } from '../embeddings/embedding.gateway';
import { fuse } from './rrf';
import { type ChunkRow, SearchRepository } from './search.repository';
import { type Candidate, selectChunks } from './select';
import { buildTsQuery } from './tsquery';

export interface SearchableDocument {
  id: string;
  label: string;
  /** Resume first, then jobs by number. Controls reading order in the prompt. */
  order: number;
}

export interface RetrievedChunk {
  id: string;
  documentId: string;
  label: string;
  section: string;
  heading: string | null;
  content: string;
  charStart: number;
  /** 0 = most relevant. The context budget drops the highest rank first. */
  rank: number;
}

export interface RetrievalResult {
  chunks: RetrievedChunk[];
  trace: RetrievedChunkTrace[];
  timings: Record<string, number>;
}

export interface RetrievalRequest {
  workspaceId: string;
  queries: string[];
  documents: SearchableDocument[];
  balance: boolean;
  /** `vector` and `keyword` exist so the eval can measure what hybrid adds. */
  mode?: 'hybrid' | 'vector' | 'keyword';
  finalTopK?: number;
  /** Embeddings for `queries`, when the caller has already computed them in a batch. */
  queryVectors?: number[][];
  /**
   * Always include these sections of these documents. A question like
   * "what am I missing for Job #2?" needs that job's requirements whether or
   * not they resemble the wording of the question.
   */
  pin?: { documentIds: string[]; sections: string[] };
  /** A document that must not be starved by balancing (the resume). See `selectChunks`. */
  priorityDocumentId?: string;
}

/** Enough to cover a typical resume's sections in full. */
export const PRIORITY_QUOTA = 6;

export const MIN_SIMILARITY = 0.25;

@Injectable()
export class RetrievalService {
  private readonly logger = new Logger(RetrievalService.name);

  constructor(
    private readonly search: SearchRepository,
    @Inject(EMBEDDING_GATEWAY) private readonly embeddings: EmbeddingGateway,
    @Inject(ENV) private readonly env: Env,
  ) {}

  /**
   * Hybrid retrieval: vector search finds passages that mean the same thing,
   * keyword search finds exact terms (tool names, certifications) that
   * embeddings blur. The two rankings are merged with reciprocal rank fusion.
   */
  async retrieve(request: RetrievalRequest): Promise<RetrievalResult> {
    const timings: Record<string, number> = {};
    const mode = request.mode ?? 'hybrid';
    const documentIds = request.documents.map((d) => d.id);
    const queries = request.queries.filter((q) => q.trim() !== '').slice(0, 3);
    if (documentIds.length === 0 || queries.length === 0) return { chunks: [], trace: [], timings };

    const perDocument =
      documentIds.length === 1 ? this.env.VECTOR_TOP_K : Math.max(this.env.PER_JOB_TOP_N + 2, 6);
    const rows = new Map<string, ChunkRow>();
    const vectorLists: ChunkRow[][] = [];
    const keywordLists: ChunkRow[][] = [];

    let t = Date.now();
    if (mode !== 'keyword') {
      const vectors = request.queryVectors ?? (await this.embeddings.embed(queries, 'query'));
      timings.embed_query = Date.now() - t;
      t = Date.now();
      for (const vector of vectors) {
        vectorLists.push(
          await this.search.vector(request.workspaceId, documentIds, vector, perDocument),
        );
      }
      timings.vector_search = Date.now() - t;
    }

    t = Date.now();
    if (mode !== 'vector') {
      for (const query of queries) {
        const tsquery = buildTsQuery(query);
        if (tsquery)
          keywordLists.push(
            await this.search.keyword(request.workspaceId, documentIds, tsquery, perDocument),
          );
      }
      timings.keyword_search = Date.now() - t;
    }

    for (const list of [...vectorLists, ...keywordLists])
      for (const row of list) rows.set(row.id, row);
    const fused = fuse([...vectorLists, ...keywordLists].map((list) => list.map((r) => r.id)));
    const best = (lists: ChunkRow[][], id: string) => {
      const ranks = lists.map((l) => l.findIndex((r) => r.id === id)).filter((i) => i >= 0);
      return ranks.length ? Math.min(...ranks) + 1 : null;
    };
    const order = new Map(request.documents.map((d) => [d.id, d]));

    let candidates: Candidate[] = fused.map(({ id, score }) => {
      const row = rows.get(id) as ChunkRow;
      const similarity = vectorLists.flat().find((r) => r.id === id)?.score ?? null;
      return {
        id,
        documentId: row.document_id,
        documentOrder: order.get(row.document_id)?.order ?? 0,
        ordinal: row.ordinal,
        rrfScore: score,
        similarity,
        keywordRank: best(keywordLists, id),
        rerankScore: null,
      };
    });

    if (this.env.RERANK_ENABLED && candidates.length > 1) {
      t = Date.now();
      candidates = await this.rerank(queries[0] as string, candidates, rows);
      timings.rerank = Date.now() - t;
    }

    const selected = selectChunks(candidates, {
      finalTopK: request.finalTopK ?? this.env.FINAL_TOP_K,
      balance: request.balance,
      priority: request.priorityDocumentId
        ? { documentId: request.priorityDocumentId, quota: PRIORITY_QUOTA }
        : undefined,
      // Keyword-only mode has no similarity; the floor does not apply.
      minSimilarity: mode === 'keyword' ? 0 : MIN_SIMILARITY,
    });
    const byRelevance = [...selected].sort(
      (a, b) => (b.rerankScore ?? b.rrfScore) - (a.rerankScore ?? a.rrfScore),
    );

    // Pinned sections are chosen by structure, not similarity, and count as
    // the most relevant passages so the context budget never drops them.
    const pinnedIds = new Set<string>();
    if (request.pin?.documentIds.length) {
      t = Date.now();
      const pinned = await this.search.bySection(
        request.workspaceId,
        request.pin.documentIds,
        request.pin.sections,
        3,
      );
      timings.pinned_sections = Date.now() - t;
      for (const row of pinned) {
        pinnedIds.add(row.id);
        rows.set(row.id, rows.get(row.id) ?? row);
        const existing = selected.find((c) => c.id === row.id);
        if (existing) {
          byRelevance.splice(byRelevance.indexOf(existing), 1);
          byRelevance.unshift(existing);
          continue;
        }
        const candidate: Candidate = {
          id: row.id,
          documentId: row.document_id,
          documentOrder: order.get(row.document_id)?.order ?? 0,
          ordinal: row.ordinal,
          rrfScore: 0,
          similarity: null,
          keywordRank: null,
          rerankScore: null,
        };
        selected.push(candidate);
        byRelevance.unshift(candidate);
        if (!candidates.some((c) => c.id === row.id)) candidates.unshift(candidate);
      }
      selected.sort((a, b) => a.documentOrder - b.documentOrder || a.ordinal - b.ordinal);
    }
    const used = new Set(selected.map((c) => c.id));

    const toChunk = (c: Candidate): RetrievedChunk => {
      const row = rows.get(c.id) as ChunkRow;
      return {
        id: c.id,
        documentId: c.documentId,
        label: order.get(c.documentId)?.label ?? '',
        section: row.section,
        heading: row.heading,
        content: row.content,
        charStart: row.char_start,
        rank: byRelevance.indexOf(c),
      };
    };

    return {
      chunks: selected.map(toChunk),
      timings,
      trace: candidates.slice(0, 30).map((c) => {
        const row = rows.get(c.id) as ChunkRow;
        return {
          chunk_id: c.id,
          document_id: c.documentId,
          label: order.get(c.documentId)?.label ?? '',
          section: row.section,
          preview: row.content.slice(0, 140),
          vector_rank: best(vectorLists, c.id),
          keyword_rank: c.keywordRank,
          similarity: c.similarity === null ? null : Number(c.similarity.toFixed(4)),
          rrf_score: Number(c.rrfScore.toFixed(5)),
          rerank_score: c.rerankScore === null ? null : Number(c.rerankScore.toFixed(4)),
          used: used.has(c.id),
          ...(pinnedIds.has(c.id) ? { pinned: true } : {}),
        };
      }),
    };
  }

  /** Optional precision stage. If the reranker fails we keep the fused order. */
  private async rerank(
    query: string,
    candidates: Candidate[],
    rows: Map<string, ChunkRow>,
  ): Promise<Candidate[]> {
    const top = candidates.slice(0, 20);
    try {
      const results = await this.embeddings.rerank(
        query,
        top.map((c) => (rows.get(c.id) as ChunkRow).content),
        top.length,
      );
      const scores = new Map(results.map((r) => [top[r.index]?.id, r.score]));
      return top.map((c) => ({ ...c, rerankScore: scores.get(c.id) ?? 0 }));
    } catch (err) {
      this.logger.warn(
        { err: err instanceof Error ? err.message : err },
        'rerank failed; using fused order',
      );
      return candidates;
    }
  }
}
