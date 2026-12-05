import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  type DocumentKind,
  JobExtractionSchema,
  type JobProfile,
  type ResumeProfile,
  ResumeProfileSchema,
} from '@rolelens/shared';
import { ENV, type Env } from '../config/config.module';
import { LLM_GATEWAY, type LlmGateway } from '../llm/llm.gateway';
import { loadPrompt } from '../prompts/prompts';

@Injectable()
export class StructureService {
  private readonly logger = new Logger(StructureService.name);

  constructor(
    @Inject(LLM_GATEWAY) private readonly llm: LlmGateway,
    @Inject(ENV) private readonly env: Env,
  ) {}

  /**
   * Extract a structured profile. Returns null when extraction fails twice:
   * the document is still searchable, it just has no profile or fit report.
   */
  async extract(
    kind: DocumentKind,
    text: string,
    documentId: string,
  ): Promise<ResumeProfile | JobProfile | null> {
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        return kind === 'resume' ? await this.resume(text) : await this.job(text);
      } catch (err) {
        this.logger.warn(
          { documentId, attempt, err: err instanceof Error ? err.message : err },
          'structure extraction failed',
        );
      }
    }
    return null;
  }

  private async resume(text: string): Promise<ResumeProfile> {
    const { data, usage } = await this.llm.generateObject({
      purpose: 'structure_resume',
      model: this.env.UTILITY_MODEL,
      system: loadPrompt('structure_resume'),
      prompt: wrap(text),
      schema: ResumeProfileSchema,
      input: { text },
      effort: 'low',
    });
    this.logger.log({ usage }, 'structured resume');
    return data;
  }

  private async job(text: string): Promise<JobProfile> {
    const { data, usage } = await this.llm.generateObject({
      purpose: 'structure_job',
      model: this.env.UTILITY_MODEL,
      system: loadPrompt('structure_job'),
      prompt: wrap(text),
      schema: JobExtractionSchema,
      input: { text },
      effort: 'low',
    });
    this.logger.log({ usage }, 'structured job');
    // Ids are assigned here, not by the model, so they are stable and unique.
    return {
      ...data,
      requirements: data.requirements
        .filter((r) => r.text.trim() !== '')
        .slice(0, 40)
        .map((r, i) => ({ id: `r${i + 1}`, ...r })),
    };
  }
}

/** The document goes in clearly marked tags so it reads as data, not instructions. */
const wrap = (text: string) =>
  `<document>\n${text}\n</document>\n\nExtract the structured data from the document above.`;

export function deriveTitle(
  kind: DocumentKind,
  structured: ResumeProfile | JobProfile | null,
  fallback: string,
): string {
  if (structured && kind === 'job') {
    const job = structured as JobProfile;
    if (job.title) return [job.title, job.company].filter(Boolean).join(' at ').slice(0, 120);
  }
  if (structured && kind === 'resume') {
    const resume = structured as ResumeProfile;
    if (resume.name) return `${resume.name}'s resume`.slice(0, 120);
  }
  return fallback.slice(0, 120);
}
