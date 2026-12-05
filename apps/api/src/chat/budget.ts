import { estimateTokens } from '../ingestion/normalize';

export interface Turn {
  user: string;
  assistant: string;
}

export interface BudgetChunk {
  id: string;
  content: string;
  /** 0 = most relevant. */
  rank: number;
}

export interface ContextLimits {
  maxHistoryTurns: number;
  maxHistoryTokens: number;
  maxChunkTokens: number;
}

export const DEFAULT_LIMITS: ContextLimits = {
  maxHistoryTurns: 6,
  maxHistoryTokens: 3000,
  maxChunkTokens: 3500,
};

export interface ContextPlan<C extends BudgetChunk> {
  /** Recent turns sent verbatim, oldest first. */
  turns: Turn[];
  /** How many of the oldest turns were left out (they are covered by the summary). */
  olderTurns: number;
  /** Chunks to send, in their original (reading) order. */
  chunks: C[];
  droppedChunkIds: string[];
  /** Id of a chunk that had to be cut to fit, if any. */
  truncatedChunkId: string | null;
}

/**
 * Decide what fits in the prompt. Pure, so the policy is easy to test:
 *  - history: the most recent turns that fit; anything older is summarised
 *  - passages: when over budget, the least relevant are dropped first
 */
export function planContext<C extends BudgetChunk>(
  turns: Turn[],
  chunks: C[],
  limits: ContextLimits = DEFAULT_LIMITS,
): ContextPlan<C> {
  const kept: Turn[] = [];
  let historyTokens = 0;
  for (const turn of [...turns].reverse()) {
    const size = estimateTokens(turn.user) + estimateTokens(turn.assistant);
    if (kept.length >= limits.maxHistoryTurns || historyTokens + size > limits.maxHistoryTokens)
      break;
    kept.unshift(turn);
    historyTokens += size;
  }

  const keep = new Set<string>();
  const dropped: string[] = [];
  let truncatedChunkId: string | null = null;
  let chunkTokens = 0;
  const out = new Map<string, C>();
  for (const chunk of [...chunks].sort((a, b) => a.rank - b.rank)) {
    const size = estimateTokens(chunk.content);
    if (chunkTokens + size <= limits.maxChunkTokens) {
      keep.add(chunk.id);
      out.set(chunk.id, chunk);
      chunkTokens += size;
    } else if (keep.size === 0) {
      // Even the best passage is too big on its own: cut it at a sentence.
      const cut = truncateAtSentence(chunk.content, limits.maxChunkTokens * 4);
      keep.add(chunk.id);
      out.set(chunk.id, { ...chunk, content: cut });
      truncatedChunkId = chunk.id;
      chunkTokens += estimateTokens(cut);
    } else {
      dropped.push(chunk.id);
    }
  }

  return {
    turns: kept,
    olderTurns: turns.length - kept.length,
    chunks: chunks.filter((c) => keep.has(c.id)).map((c) => out.get(c.id) as C),
    droppedChunkIds: dropped,
    truncatedChunkId,
  };
}

export function truncateAtSentence(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const window = text.slice(0, maxChars);
  const end = Math.max(window.lastIndexOf('. '), window.lastIndexOf('\n'));
  return end > maxChars / 2 ? window.slice(0, end + 1).trimEnd() : window.trimEnd();
}
