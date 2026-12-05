import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Prompts are versioned markdown files. The version is stored with every
 * fit report and answer trace, so a change in quality can be attributed to
 * a specific prompt.
 */
export const PROMPT_VERSIONS = {
  chat: 'chat.system.v1',
  structure_resume: 'structure-resume.v1',
  structure_job: 'structure-job.v1',
  query_analysis: 'query-analysis.v1',
  fit_verdicts: 'fit-verdicts.v1',
  summary: 'summary.v1',
} as const;

export type PromptName = keyof typeof PROMPT_VERSIONS;

const cache = new Map<PromptName, string>();

export function loadPrompt(name: PromptName): string {
  let text = cache.get(name);
  if (text === undefined) {
    text = readFileSync(join(__dirname, `${PROMPT_VERSIONS[name]}.md`), 'utf8').trim();
    cache.set(name, text);
  }
  return text;
}
