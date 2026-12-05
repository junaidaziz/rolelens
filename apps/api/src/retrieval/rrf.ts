/**
 * Reciprocal Rank Fusion: combine several ranked lists into one score per id.
 *
 *   score(id) = sum over lists of 1 / (k + rank)
 *
 * It only uses ranks, so it can merge vector similarity and keyword rank,
 * which are on scales that cannot be compared directly. k = 60 is the value
 * from the original paper and dampens the effect of any single top rank.
 */
export function reciprocalRankFusion(lists: string[][], k = 60): Map<string, number> {
  const scores = new Map<string, number>();
  for (const list of lists) {
    list.forEach((id, index) => {
      scores.set(id, (scores.get(id) ?? 0) + 1 / (k + index + 1));
    });
  }
  return scores;
}

/** Ids ordered by fused score, best first. Ties keep first-seen order. */
export function fuse(lists: string[][], k = 60): { id: string; score: number }[] {
  return [...reciprocalRankFusion(lists, k)]
    .map(([id, score]) => ({ id, score }))
    .sort((a, b) => b.score - a.score);
}
