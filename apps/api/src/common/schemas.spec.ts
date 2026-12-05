import { FitVerdictsSchema, QueryAnalysisSchema } from '@rolelens/shared';
import { ZodError } from 'zod';
import { parseWith } from './validation';

/**
 * U-G6: the schemas are the contract for model output. Anything the model
 * invents outside that contract must either fail loudly, with the path of the
 * bad field, or be dropped; it must never flow into scoring or the prompt.
 */
describe('model output schemas', () => {
  const verdict = {
    requirement_id: 'r1',
    verdict: 'met',
    evidence_chunk_ids: ['c1'],
    rationale: 'Shown in the resume.',
  };

  const issuePaths = (fn: () => unknown): string[] => {
    try {
      fn();
    } catch (err) {
      if (err instanceof ZodError) return err.issues.map((i) => i.path.join('.'));
      throw err;
    }
    return [];
  };

  it('rejects a verdict outside the allowed values, naming the field', () => {
    const bad = { verdicts: [verdict, { ...verdict, verdict: 'excellent' }] };
    expect(issuePaths(() => parseWith(FitVerdictsSchema, bad))).toEqual(['verdicts.1.verdict']);
  });

  it('rejects a missing field and a wrong type, reporting every problem at once', () => {
    const bad = { verdicts: [{ requirement_id: 7, verdict: 'met', evidence_chunk_ids: 'c1' }] };
    expect(issuePaths(() => parseWith(FitVerdictsSchema, bad)).sort()).toEqual([
      'verdicts.0.evidence_chunk_ids',
      'verdicts.0.rationale',
      'verdicts.0.requirement_id',
    ]);
  });

  it('drops fields the schema does not define, so a model cannot smuggle in a score', () => {
    const parsed = parseWith(FitVerdictsSchema, {
      score: 100,
      verdicts: [{ ...verdict, confidence: 0.99, override_score: 100 }],
    });
    expect(parsed).toEqual({ verdicts: [verdict] });
  });

  it('rejects a query analysis with an unknown intent or a non-boolean scope flag', () => {
    const analysis = {
      in_scope: 'yes',
      intent: 'jailbreak',
      standalone_query: 'q',
      target_job_labels: [],
      needs_resume: true,
      search_queries: ['q'],
    };
    expect(issuePaths(() => parseWith(QueryAnalysisSchema, analysis)).sort()).toEqual([
      'in_scope',
      'intent',
    ]);
  });
});
