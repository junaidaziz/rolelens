import { JobExtractionSchema, QueryAnalysisSchema, ResumeProfileSchema } from '@rolelens/shared';
import { fixture } from '../../test/fixtures';
import {
  fakeFitVerdicts,
  fakeQueryAnalysis,
  fakeStructureJob,
  fakeStructureResume,
} from './fake-heuristics';

const documents = [
  { label: 'Resume', title: "Priya Raman's resume", kind: 'resume' },
  { label: 'Job #1', title: 'Senior Backend Engineer at Meridian Bank Technology', kind: 'job' },
  { label: 'Job #2', title: 'Site Reliability Engineer at Cloudreach Logistics', kind: 'job' },
];
const analyse = (question: string, selectedJobLabel: string | null = null) =>
  fakeQueryAnalysis({ question, history: [], documents, selectedJobLabel });

describe('fake structuring (demo mode)', () => {
  it('extracts must-have and nice-to-have requirements from a structured posting', () => {
    const job = JobExtractionSchema.parse(fakeStructureJob(fixture('job-strong.txt')));
    expect(job.title).toBe('Senior Backend Engineer - Payments Platform');
    expect(job.requirements.filter((r) => r.importance === 'must_have')).toHaveLength(6);
    expect(job.requirements.filter((r) => r.importance === 'nice_to_have')).toHaveLength(3);
    expect(job.requirements.map((r) => r.text).join(' ')).not.toMatch(/holiday|pension/);
  });

  it('keeps boilerplate out of the requirements', () => {
    const job = fakeStructureJob(fixture('job-boilerplate.txt'));
    expect(job.requirements.map((r) => r.text).join(' ')).not.toMatch(/equal opportunity|cookies/i);
  });

  it('handles an inline requirements list and a posting with none', () => {
    expect(fakeStructureJob(fixture('job-short.txt')).requirements.map((r) => r.text)).toContain(
      'PostgreSQL',
    );
    expect(fakeStructureJob(fixture('job-vague.txt')).requirements).toEqual([]);
  });

  it('extracts name, skills and roles from a resume', () => {
    const resume = ResumeProfileSchema.parse(fakeStructureResume(fixture('resume-backend.txt')));
    expect(resume.name).toBe('Priya Raman');
    expect(resume.skills.map((s) => s.name)).toEqual(
      expect.arrayContaining(['TypeScript', 'PostgreSQL', 'Terraform']),
    );
    expect(resume.roles.map((r) => r.company)).toContain('Northwind Pay');
  });
});

describe('fake query analysis (demo mode)', () => {
  it('routes "Job #2", ordinals and titles to the right posting', () => {
    expect(analyse('How does my experience align with Job #2?').target_job_labels).toEqual([
      'Job #2',
    ]);
    expect(analyse('What about the second role?').target_job_labels).toEqual(['Job #2']);
    expect(analyse('Am I a fit for the Meridian position?').target_job_labels).toEqual(['Job #1']);
    expect(analyse('Which job fits me best?').target_job_labels).toEqual([]);
  });

  it('uses the job selected in the UI for "this role"', () => {
    expect(analyse('What skills am I missing for this role?', 'Job #2').target_job_labels).toEqual([
      'Job #2',
    ]);
  });

  it('classifies intent and scope', () => {
    expect(analyse('What skills am I missing for this role?').intent).toBe('gap');
    expect(analyse('Help me prepare for the interview').intent).toBe('interview_prep');
    expect(analyse('Which job is the best fit?').intent).toBe('compare');
    expect(analyse("What's the weather in Lisbon?").in_scope).toBe(false);
    expect(QueryAnalysisSchema.safeParse(analyse('hello')).success).toBe(true);
  });
});

describe('fake fit verdicts (demo mode)', () => {
  it('marks a requirement met, partial or missing from keyword overlap and only cites supplied chunks', () => {
    const { verdicts } = fakeFitVerdicts({
      requirements: [
        {
          id: 'r1',
          text: 'Deep PostgreSQL experience, including indexing',
          evidence: [
            {
              chunk_id: 'c1',
              text: 'Redesigned PostgreSQL indexes; indexing strategy for the ledger',
            },
          ],
        },
        {
          id: 'r2',
          text: 'PhD in machine learning',
          evidence: [{ chunk_id: 'c2', text: 'BSc Computer Science' }],
        },
        { id: 'r3', text: 'Fluency in German', evidence: [] },
      ],
    });
    expect(verdicts[0]).toMatchObject({ verdict: 'met', evidence_chunk_ids: ['c1'] });
    expect(verdicts[1]).toMatchObject({ verdict: 'missing', evidence_chunk_ids: [] });
    expect(verdicts[2]).toMatchObject({ verdict: 'missing', evidence_chunk_ids: [] });
  });
});
