import type { DocumentKind } from '@rolelens/shared';

const JOB_SIGNALS = [
  /\bwe('re| are) (looking|hiring|seeking)\b/i,
  /\b(responsibilities|requirements|qualifications)\b/i,
  /\bwhat you('ll| will) do\b/i,
  /\b(apply now|equal opportunity|our team|join us|the ideal candidate|you will)\b/i,
];
const RESUME_SIGNALS = [
  /\b(curriculum vitae|resume|résumé)\b/i,
  /\b(education|work experience|professional experience|employment history)\b/i,
  /[\w.+-]+@[\w-]+\.[\w.]+/,
  /\b(linkedin\.com|github\.com)\b/i,
  /\b(I|my)\s+(led|built|managed|developed|designed)\b/i,
];

const score = (text: string, signals: RegExp[]) => signals.filter((s) => s.test(text)).length;

/** Guess what a document is. Returns null when the signals are not clear. */
export function guessKind(text: string): DocumentKind | null {
  const job = score(text, JOB_SIGNALS);
  const resume = score(text, RESUME_SIGNALS);
  if (job >= 2 && job >= resume + 2) return 'job';
  if (resume >= 2 && resume >= job + 2) return 'resume';
  return null;
}
