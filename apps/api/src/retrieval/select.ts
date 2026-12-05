export interface Candidate {
  id: string;
  documentId: string;
  /** Position of the document in the workspace: resume first, then jobs in order. */
  documentOrder: number;
  ordinal: number;
  rrfScore: number;
  similarity: number | null;
  keywordRank: number | null;
  rerankScore: number | null;
}

export interface SelectOptions {
  finalTopK: number;
  /** Spread the budget across documents instead of taking a global top-k. */
  balance: boolean;
  /** Vector-only matches below this cosine similarity are treated as noise. */
  minSimilarity: number;
  /**
   * A document that gets a larger share when balancing. Used for the resume:
   * every answer about "you" depends on it, and with several postings sharing
   * the budget an even split leaves it two passages. That is how an answer
   * ends up saying "your resume does not show this" about something it does show.
   */
  priority?: { documentId: string; quota: number };
}

const relevance = (c: Candidate) => c.rerankScore ?? c.rrfScore;

/**
 * Choose which chunks go into the prompt.
 *  1. Relevance floor: drop weak vector-only matches, so an off-topic
 *     question yields nothing and the model says "not in your documents".
 *  2. Balance: for cross-document questions give each document a quota, so
 *     one long posting cannot crowd out the others (or the resume).
 *  3. Reading order: group by document, then by position in the document.
 */
export function selectChunks(candidates: Candidate[], options: SelectOptions): Candidate[] {
  const relevant = candidates
    .filter((c) => c.keywordRank !== null || (c.similarity ?? 0) >= options.minSimilarity)
    .sort((a, b) => relevance(b) - relevance(a));

  let chosen: Candidate[];
  const documents = new Set(relevant.map((c) => c.documentId));
  if (options.balance && documents.size > 1) {
    const baseBudget = Math.min(16, Math.max(options.finalTopK, documents.size * 2));
    const quota = Math.max(2, Math.floor(baseBudget / documents.size));
    const priority = options.priority;
    const quotaFor = (documentId: string) =>
      priority?.documentId === documentId ? Math.max(quota, priority.quota) : quota;
    // The priority document's extra share is added to the budget, not taken from the others.
    const budget =
      baseBudget +
      (priority && documents.has(priority.documentId) ? quotaFor(priority.documentId) - quota : 0);
    const taken = new Map<string, number>();
    chosen = [];
    for (const c of relevant) {
      const n = taken.get(c.documentId) ?? 0;
      if (n < quotaFor(c.documentId)) {
        chosen.push(c);
        taken.set(c.documentId, n + 1);
      }
    }
    // Spend whatever is left of the budget on the best remaining chunks.
    for (const c of relevant) {
      if (chosen.length >= budget) break;
      if (!chosen.includes(c)) chosen.push(c);
    }
    chosen = chosen.slice(0, budget);
  } else {
    chosen = relevant.slice(0, options.finalTopK);
  }

  return chosen.sort((a, b) => a.documentOrder - b.documentOrder || a.ordinal - b.ordinal);
}
