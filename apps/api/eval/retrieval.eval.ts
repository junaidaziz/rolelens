import { EMBEDDING_GATEWAY, type EmbeddingGateway } from '../src/embeddings/embedding.gateway';
import { RetrievalService } from '../src/retrieval/retrieval.service';
import { createEvalApp, dataset, ingest, pct, writeReport } from './harness';

const K = 8;
const MODES = ['hybrid', 'vector', 'keyword'] as const;
const STRATEGIES = ['section', 'fixed'] as const;

async function patiently<T>(work: () => Promise<T>, attempts = 8, waitMs = 25_000): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await work();
    } catch (err) {
      if (i >= attempts) throw err;
      await new Promise((r) => setTimeout(r, waitMs));
    }
  }
}

interface Score {
  recall: number;
  mrr: number;
  misses: string[];
}

/**
 * Retrieval quality, measured without any LLM: for each question we know
 * which passages should come back.
 *
 *  - recall@8: share of expected passages among the passages sent to the model
 *  - MRR: 1 / rank of the first expected passage in the fused candidate list
 *
 * Run across search modes and chunking strategies, so the README can show
 * what hybrid search and section-aware chunking actually buy.
 */
describe('retrieval evaluation', () => {
  it('compares search modes and chunking strategies', async () => {
    const results: Record<string, Score> = {};
    let model = '';

    for (const strategy of STRATEGIES) {
      const ctx = await createEvalApp({ CHUNK_STRATEGY: strategy });
      try {
        const embeddings = ctx.app.get<EmbeddingGateway>(EMBEDDING_GATEWAY);
        const retrieval = ctx.app.get(RetrievalService);
        model = embeddings.model;
        const ws = await ingest(
          ctx,
          // The injected posting is only for the answer evaluation's guardrail case.
          Object.keys(dataset.documents).filter((k) => k !== 'injected'),
        );
        const order = Object.keys(dataset.documents);
        // One batched request warms the cache for every question. Search
        // embeddings fail fast on a rate limit (a person is normally
        // waiting), so the eval does its own waiting here.
        await patiently(() =>
          embeddings.embed(
            dataset.retrieval.map((c) => c.question),
            'query',
          ),
        );

        for (const mode of MODES) {
          let recall = 0;
          let mrr = 0;
          const misses: string[] = [];
          for (const c of dataset.retrieval) {
            const out = await retrieval.retrieve({
              workspaceId: ws.id,
              queries: [c.question],
              documents: c.scope.map((key) => ({
                id: ws.docs[key] as string,
                label: key,
                order: order.indexOf(key),
              })),
              balance: c.scope.length > 1,
              mode,
              finalTopK: K,
            });
            const hit = (
              e: { doc: string; contains: string },
              chunk: { documentId: string; content: string },
            ) => chunk.documentId === ws.docs[e.doc] && chunk.content.includes(e.contains);
            const found = c.expect.filter((e) => out.chunks.some((chunk) => hit(e, chunk)));
            recall += found.length / c.expect.length;
            if (found.length < c.expect.length) misses.push(c.id);

            // Rank over all candidates, in fused order, using full chunk text.
            const ids = out.trace.map((t) => t.chunk_id);
            const rows = await ctx.prisma.chunk.findMany({
              where: { id: { in: ids } },
              select: { id: true, documentId: true, content: true },
            });
            const byId = new Map(rows.map((r) => [r.id, r]));
            const rank = ids.findIndex((id) =>
              c.expect.some((e) => hit(e, byId.get(id) as { documentId: string; content: string })),
            );
            mrr += rank >= 0 ? 1 / (rank + 1) : 0;
          }
          const n = dataset.retrieval.length;
          results[`${strategy}/${mode}`] = { recall: recall / n, mrr: mrr / n, misses };
        }
      } finally {
        await ctx.close();
      }
    }

    const rows = Object.entries(results).map(([key, s]) => {
      const [strategy, mode] = key.split('/');
      return `| ${strategy} | ${mode} | ${pct(s.recall)} | ${s.mrr.toFixed(2)} | ${s.misses.join(', ') || '-'} |`;
    });
    writeReport(
      'retrieval',
      [
        '# Retrieval evaluation',
        '',
        `Embedding model: \`${model}\` · ${dataset.retrieval.length} questions · ${Object.keys(dataset.documents).length} documents · k = ${K}`,
        '',
        '| Chunking | Search | Recall@8 | MRR | Questions with a miss |',
        '|---|---|---|---|---|',
        ...rows,
        '',
        'Recall@8: share of expected passages among the passages sent to the model.',
        'MRR: mean of 1 / rank of the first expected passage among all candidates.',
      ].join('\n'),
    );

    expect(results['section/hybrid']?.recall).toBeGreaterThan(0.5);
  });
});
