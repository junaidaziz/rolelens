import { computeFitScore, validateVerdicts } from './score';

const must = (verdict: 'met' | 'partial' | 'missing') => ({
  importance: 'must_have' as const,
  verdict,
});
const nice = (verdict: 'met' | 'partial' | 'missing') => ({
  importance: 'nice_to_have' as const,
  verdict,
});

describe('computeFitScore', () => {
  it('U-S1 is 100 when everything is met', () => {
    expect(computeFitScore([must('met'), must('met'), nice('met')])).toEqual({
      score: 100,
      mustHaveCoverage: 100,
    });
  });

  it('U-S2 is 0 when everything is missing', () => {
    expect(computeFitScore([must('missing'), nice('missing')])).toEqual({
      score: 0,
      mustHaveCoverage: 0,
    });
  });

  it('U-S3 matches a hand-computed value for a mixed report', () => {
    // must: met(3) + partial(1.5) + missing(0) = 4.5 of 9
    // nice: met(1) + missing(0)                 = 1   of 2
    // total 5.5 / 11 = 50%; must-haves 4.5 / 9 = 50%
    const out = computeFitScore([
      must('met'),
      must('partial'),
      must('missing'),
      nice('met'),
      nice('missing'),
    ]);
    expect(out).toEqual({ score: 50, mustHaveCoverage: 50 });
  });

  it('weighs must-haves three times as much as nice-to-haves', () => {
    expect(computeFitScore([must('met'), nice('missing')]).score).toBe(75);
    expect(computeFitScore([must('missing'), nice('met')]).score).toBe(25);
  });

  it('U-S4 returns null, not NaN, when there are no requirements', () => {
    expect(computeFitScore([])).toEqual({ score: null, mustHaveCoverage: null });
  });

  it('U-S5 scores a posting with only nice-to-haves and reports no must-have coverage', () => {
    expect(computeFitScore([nice('met'), nice('partial')])).toEqual({
      score: 75,
      mustHaveCoverage: null,
    });
  });
});

describe('validateVerdicts', () => {
  const requirements = [
    { id: 'r1', allowedChunkIds: ['c1', 'c2'] },
    { id: 'r2', allowedChunkIds: ['c3'] },
  ];
  const verdict = (
    requirement_id: string,
    v: 'met' | 'partial' | 'missing',
    evidence_chunk_ids: string[],
  ) => ({
    requirement_id,
    verdict: v,
    evidence_chunk_ids,
    rationale: 'Because.',
  });

  it('keeps a verdict whose evidence was supplied for that requirement', () => {
    const [r1] = validateVerdicts(requirements, [
      verdict('r1', 'met', ['c1']),
      verdict('r2', 'missing', []),
    ]);
    expect(r1).toMatchObject({ verdict: 'met', evidence_chunk_ids: ['c1'], corrected: false });
  });

  it('U-S6 downgrades "met" to "missing" when the evidence ids are invented', () => {
    const [r1] = validateVerdicts(requirements, [
      verdict('r1', 'met', ['made-up']),
      verdict('r2', 'missing', []),
    ]);
    expect(r1).toMatchObject({ verdict: 'missing', evidence_chunk_ids: [], corrected: true });
  });

  it('U-S6 rejects evidence borrowed from a different requirement', () => {
    const [, r2] = validateVerdicts(requirements, [
      verdict('r1', 'missing', []),
      verdict('r2', 'partial', ['c1']),
    ]);
    expect(r2).toMatchObject({ verdict: 'missing', corrected: true });
  });

  it('drops only the invalid ids when some evidence is real', () => {
    const [r1] = validateVerdicts(requirements, [verdict('r1', 'met', ['c2', 'nope'])]);
    expect(r1).toMatchObject({ verdict: 'met', evidence_chunk_ids: ['c2'], corrected: true });
  });

  it('treats a requirement the model skipped as missing', () => {
    const out = validateVerdicts(requirements, [verdict('r1', 'met', ['c1'])]);
    expect(out).toHaveLength(2);
    expect(out[1]).toMatchObject({ requirement_id: 'r2', verdict: 'missing', corrected: true });
  });

  it('ignores verdicts for requirements that do not exist and clears evidence on "missing"', () => {
    const out = validateVerdicts(requirements, [
      verdict('r9', 'met', ['c1']),
      verdict('r1', 'missing', ['c1']),
    ]);
    expect(out.map((v) => v.requirement_id)).toEqual(['r1', 'r2']);
    expect(out[0]?.evidence_chunk_ids).toEqual([]);
  });
});
