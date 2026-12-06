import type { DocumentStatus, Verdict } from '@rolelens/shared';

export const STATUS_LABEL: Record<DocumentStatus, string> = {
  queued: 'Waiting...',
  parsing: 'Reading the file...',
  structuring: 'Identifying skills and requirements...',
  chunking: 'Splitting into sections...',
  embedding: 'Indexing...',
  ready: 'Ready',
  failed: 'Failed',
};

/** Rough progress for the status bar. */
export const STATUS_PROGRESS: Record<DocumentStatus, number> = {
  queued: 5,
  parsing: 20,
  structuring: 45,
  chunking: 70,
  embedding: 85,
  ready: 100,
  failed: 100,
};

export const isProcessing = (status: DocumentStatus) => status !== 'ready' && status !== 'failed';

export const VERDICT_LABEL: Record<Verdict, string> = {
  met: 'Met',
  partial: 'Partial',
  missing: 'Missing',
};

export function scoreTone(score: number | null): 'strong' | 'medium' | 'weak' | 'none' {
  if (score === null) return 'none';
  if (score >= 70) return 'strong';
  if (score >= 40) return 'medium';
  return 'weak';
}

export const SCORE_WORD = {
  strong: 'Strong match',
  medium: 'Partial match',
  weak: 'Weak match',
  none: 'No score',
} as const;

/** Replace citation markers like " [2]" with markdown links the renderer turns into chips. */
export function linkCitations(text: string, known: Set<number>): string {
  return text.replace(/\s?\[(\d{1,2})\]/g, (whole, n: string) =>
    known.has(Number(n)) ? `[${n}](#cite-${n})` : whole,
  );
}

export const formatMs = (ms: number) =>
  ms >= 1000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.round(ms)} ms`;
