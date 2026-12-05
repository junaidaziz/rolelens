import { z } from 'zod';

/**
 * Schemas the LLM must fill. They double as structured-output formats, so
 * every field is required; "unknown" is expressed as null or an empty array.
 */

export const IMPORTANCE = ['must_have', 'nice_to_have'] as const;
export const REQUIREMENT_CATEGORY = [
  'skill',
  'experience',
  'education',
  'certification',
  'other',
] as const;
export const VERDICTS = ['met', 'partial', 'missing'] as const;
export type Importance = (typeof IMPORTANCE)[number];
export type Verdict = (typeof VERDICTS)[number];

export const ResumeProfileSchema = z.object({
  name: z.string().nullable(),
  headline: z.string().nullable(),
  total_years_experience: z.number().nullable(),
  skills: z.array(z.object({ name: z.string(), category: z.string() })),
  roles: z.array(
    z.object({
      title: z.string(),
      company: z.string().nullable(),
      start: z.string().nullable(),
      end: z.string().nullable(),
      highlights: z.array(z.string()),
    }),
  ),
  education: z.array(z.string()),
  certifications: z.array(z.string()),
});
export type ResumeProfile = z.infer<typeof ResumeProfileSchema>;

/** What the model returns for a job posting; ids are assigned in code. */
export const JobExtractionSchema = z.object({
  title: z.string().nullable(),
  company: z.string().nullable(),
  location: z.string().nullable(),
  seniority: z.string().nullable(),
  requirements: z.array(
    z.object({
      text: z.string(),
      importance: z.enum(IMPORTANCE),
      category: z.enum(REQUIREMENT_CATEGORY),
    }),
  ),
  responsibilities: z.array(z.string()),
});
export type JobExtraction = z.infer<typeof JobExtractionSchema>;

export const JobProfileSchema = JobExtractionSchema.extend({
  requirements: z.array(
    z.object({
      id: z.string(),
      text: z.string(),
      importance: z.enum(IMPORTANCE),
      category: z.enum(REQUIREMENT_CATEGORY),
    }),
  ),
});
export type JobProfile = z.infer<typeof JobProfileSchema>;
export type JobRequirement = JobProfile['requirements'][number];

export const INTENTS = [
  'fit',
  'gap',
  'experience_alignment',
  'interview_prep',
  'compare',
  'document_lookup',
  'smalltalk',
  'other',
] as const;
export type Intent = (typeof INTENTS)[number];

export const QueryAnalysisSchema = z.object({
  in_scope: z.boolean(),
  intent: z.enum(INTENTS),
  /** The question rewritten so it stands alone (pronouns resolved). */
  standalone_query: z.string(),
  /** Job labels such as "Job #2". Empty means all jobs. */
  target_job_labels: z.array(z.string()),
  needs_resume: z.boolean(),
  /** One to three focused search queries. */
  search_queries: z.array(z.string()),
});
export type QueryAnalysis = z.infer<typeof QueryAnalysisSchema>;

export const FitVerdictsSchema = z.object({
  verdicts: z.array(
    z.object({
      requirement_id: z.string(),
      verdict: z.enum(VERDICTS),
      evidence_chunk_ids: z.array(z.string()),
      rationale: z.string(),
    }),
  ),
});
export type FitVerdicts = z.infer<typeof FitVerdictsSchema>;

export const SummarySchema = z.object({ summary: z.string() });
