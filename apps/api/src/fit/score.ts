import type { Importance, Verdict } from '@rolelens/shared';

export interface ScoredRequirement {
  importance: Importance;
  verdict: Verdict;
}

export const IMPORTANCE_WEIGHT: Record<Importance, number> = { must_have: 3, nice_to_have: 1 };
export const VERDICT_VALUE: Record<Verdict, number> = { met: 1, partial: 0.5, missing: 0 };

export interface FitScore {
  /** 0-100. Null when there is nothing to score. */
  score: number | null;
  /** 0-100 over must-haves only. Null when the posting has none. */
  mustHaveCoverage: number | null;
}

/**
 * The fit score is arithmetic, not a model's opinion:
 *
 *   score = sum(weight x value) / sum(weight)
 *
 * Must-haves weigh 3, nice-to-haves 1; met = 1, partial = 0.5, missing = 0.
 * The model only classifies each requirement, with evidence; this function
 * turns those classifications into a number anyone can re-derive by hand.
 */
export function computeFitScore(requirements: ScoredRequirement[]): FitScore {
  const weighted = (items: ScoredRequirement[]): number | null => {
    const total = items.reduce((sum, r) => sum + IMPORTANCE_WEIGHT[r.importance], 0);
    if (total === 0) return null;
    const earned = items.reduce(
      (sum, r) => sum + IMPORTANCE_WEIGHT[r.importance] * VERDICT_VALUE[r.verdict],
      0,
    );
    return Math.round((earned / total) * 100);
  };
  return {
    score: weighted(requirements),
    mustHaveCoverage: weighted(requirements.filter((r) => r.importance === 'must_have')),
  };
}

export interface RawVerdict {
  requirement_id: string;
  verdict: Verdict;
  evidence_chunk_ids: string[];
  rationale: string;
}

export interface ValidatedVerdict extends RawVerdict {
  /** True when the model's answer had to be corrected. */
  corrected: boolean;
}

/**
 * Never trust model output for anything that feeds the score.
 *  - evidence ids must be among the passages we supplied for that requirement
 *  - "met" or "partial" with no valid evidence is downgraded to "missing"
 *  - a requirement the model skipped is "missing"
 * This is also what stops an instruction hidden in a resume from talking
 * its way to a perfect score: a verdict without real evidence does not count.
 */
export function validateVerdicts(
  requirements: { id: string; allowedChunkIds: string[] }[],
  verdicts: RawVerdict[],
): ValidatedVerdict[] {
  const byId = new Map(verdicts.map((v) => [v.requirement_id, v]));
  return requirements.map((req) => {
    const raw = byId.get(req.id);
    if (!raw) {
      return {
        requirement_id: req.id,
        verdict: 'missing',
        evidence_chunk_ids: [],
        rationale: 'No evidence for this was found in your resume.',
        corrected: true,
      };
    }
    const allowed = new Set(req.allowedChunkIds);
    const evidence = [...new Set(raw.evidence_chunk_ids.filter((id) => allowed.has(id)))];
    if (raw.verdict !== 'missing' && evidence.length === 0) {
      return {
        requirement_id: req.id,
        verdict: 'missing',
        evidence_chunk_ids: [],
        rationale: 'No supporting evidence for this was found in your resume.',
        corrected: true,
      };
    }
    return {
      requirement_id: req.id,
      verdict: raw.verdict,
      evidence_chunk_ids: raw.verdict === 'missing' ? [] : evidence,
      rationale: raw.rationale.trim().slice(0, 300),
      corrected: evidence.length !== raw.evidence_chunk_ids.length && raw.verdict !== 'missing',
    };
  });
}
