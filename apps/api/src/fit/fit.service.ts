import { Inject, Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import type { FitReport, Prisma } from '@prisma/client';
import {
  type FitReportDto,
  type FitRequirementDto,
  FitVerdictsSchema,
  type Importance,
  type JobProfile,
  type Verdict,
} from '@rolelens/shared';
import { AppError } from '../common/app-error';
import { assertUuid } from '../common/validation';
import { ENV, type Env } from '../config/config.module';
import { EMBEDDING_GATEWAY, type EmbeddingGateway } from '../embeddings/embedding.gateway';
import { type JobContext, JobQueueService } from '../jobs/job-queue.service';
import { LLM_GATEWAY, type LlmGateway } from '../llm/llm.gateway';
import { PrismaService } from '../prisma/prisma.service';
import { PROMPT_VERSIONS, loadPrompt } from '../prompts/prompts';
import { RetrievalService } from '../retrieval/retrieval.service';
import { computeFitScore, validateVerdicts } from './score';

/** What is stored in fit_reports.requirements. */
interface StoredRequirement {
  id: string;
  text: string;
  importance: Importance;
  category: string;
  verdict: Verdict;
  rationale: string;
  evidence_chunk_ids: string[];
}

const EVIDENCE_PER_REQUIREMENT = 3;

@Injectable()
export class FitService implements OnModuleInit {
  private readonly logger = new Logger(FitService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly retrieval: RetrievalService,
    private readonly jobs: JobQueueService,
    @Inject(LLM_GATEWAY) private readonly llm: LlmGateway,
    @Inject(EMBEDDING_GATEWAY) private readonly embeddings: EmbeddingGateway,
    @Inject(ENV) private readonly env: Env,
  ) {}

  onModuleInit(): void {
    this.jobs.register('generate_fit_report', (payload, context) =>
      this.generate(payload.jobDocumentId as string, context),
    );
  }

  /**
   * Requirement-by-requirement comparison of the resume against one job.
   *  1. For each requirement, retrieve the resume passages most likely to
   *     be evidence (retrieval is what keeps this cheap and citable).
   *  2. One model call classifies every requirement, citing passage ids.
   *  3. Code validates the citations and computes the score.
   */
  async generate(
    jobDocumentId: string,
    context: JobContext = { attempt: 1, lastAttempt: true },
  ): Promise<void> {
    const job = await this.prisma.document.findUnique({ where: { id: jobDocumentId } });
    if (!job || job.kind !== 'job' || job.status !== 'ready') return;
    const resume = await this.prisma.document.findFirst({
      where: { workspaceId: job.workspaceId, kind: 'resume', status: 'ready' },
    });
    if (!resume) return; // nothing to compare against yet

    const base = { workspaceId: job.workspaceId, jobDocumentId, resumeDocumentId: resume.id };
    const requirements = (job.structured as JobProfile | null)?.requirements ?? [];
    if (requirements.length === 0) {
      // A vague posting has nothing to score. Say so instead of inventing a number.
      await this.save(base, {
        status: 'ready',
        requirements: [],
        score: null,
        mustHaveCoverage: null,
      });
      return;
    }

    try {
      // One embedding request for all requirements, not one per requirement.
      const vectors = await this.embeddings.embed(
        requirements.map((r) => r.text),
        'query',
        { background: true }, // runs in the job queue; wait out a rate limit
      );
      const withEvidence = [];
      for (const [i, requirement] of requirements.entries()) {
        const { chunks } = await this.retrieval.retrieve({
          workspaceId: job.workspaceId,
          queries: [requirement.text],
          queryVectors: [vectors[i] as number[]],
          documents: [{ id: resume.id, label: 'Resume', order: 0 }],
          balance: false,
          finalTopK: EVIDENCE_PER_REQUIREMENT,
        });
        withEvidence.push({
          ...requirement,
          evidence: chunks.map((c) => ({ chunk_id: c.id, text: c.content })),
        });
      }

      const { data, usage } = await this.llm.generateObject({
        purpose: 'fit_verdicts',
        model: this.env.ANSWER_MODEL,
        system: loadPrompt('fit_verdicts'),
        prompt: buildFitPrompt(job.title, withEvidence),
        schema: FitVerdictsSchema,
        input: { requirements: withEvidence },
        effort: this.env.FIT_EFFORT,
        maxTokens: 16_000,
        timeoutMs: 120_000,
      });

      const verdicts = validateVerdicts(
        withEvidence.map((r) => ({ id: r.id, allowedChunkIds: r.evidence.map((e) => e.chunk_id) })),
        data.verdicts,
      );
      const stored: StoredRequirement[] = requirements.map((r, i) => {
        const v = verdicts[i] as (typeof verdicts)[number];
        return {
          id: r.id,
          text: r.text,
          importance: r.importance,
          category: r.category,
          verdict: v.verdict,
          rationale: v.rationale,
          evidence_chunk_ids: v.evidence_chunk_ids,
        };
      });
      const { score, mustHaveCoverage } = computeFitScore(stored);
      await this.save(base, {
        status: 'ready',
        requirements: stored,
        score,
        mustHaveCoverage,
        model: usage.model,
      });
      this.logger.log(
        {
          jobDocumentId,
          requirements: stored.length,
          score,
          corrected: verdicts.filter((v) => v.corrected).length,
          usage,
        },
        'fit report generated',
      );
    } catch (err) {
      const retryable = err instanceof AppError && err.retryable;
      if (retryable && !context.lastAttempt) throw err;
      this.logger.error({ jobDocumentId, err }, 'fit report failed');
      await this.save(base, {
        status: 'failed',
        requirements: [],
        score: null,
        mustHaveCoverage: null,
        errorCode: err instanceof AppError ? err.code : 'INTERNAL',
      });
    }
  }

  private async save(
    base: { workspaceId: string; jobDocumentId: string; resumeDocumentId: string },
    data: {
      status: 'ready' | 'failed';
      requirements: StoredRequirement[];
      score: number | null;
      mustHaveCoverage: number | null;
      model?: string;
      errorCode?: string;
    },
  ): Promise<void> {
    const values = {
      ...data,
      requirements: data.requirements as unknown as Prisma.InputJsonValue,
      promptVersion: PROMPT_VERSIONS.fit_verdicts,
      errorCode: data.errorCode ?? null,
    };
    // The job may have been deleted while we worked; then there is nothing to save.
    const exists = await this.prisma.document.count({ where: { id: base.jobDocumentId } });
    if (!exists) return;
    await this.prisma.fitReport.upsert({
      where: { jobDocumentId: base.jobDocumentId },
      create: { ...base, ...values },
      update: { resumeDocumentId: base.resumeDocumentId, ...values },
    });
  }

  async list(workspaceId: string): Promise<FitReportDto[]> {
    const reports = await this.prisma.fitReport.findMany({
      where: { workspaceId },
      include: { job: true },
      orderBy: { job: { ordinal: 'asc' } },
    });
    return Promise.all(reports.map((r) => this.toDto(r, r.job)));
  }

  async get(workspaceId: string, jobDocumentId: string): Promise<FitReportDto> {
    assertUuid(jobDocumentId, 'NOT_FOUND', 'Fit report');
    const report = await this.prisma.fitReport.findFirst({
      where: { workspaceId, jobDocumentId },
      include: { job: true },
    });
    if (!report)
      throw new AppError(
        'NOT_FOUND',
        'There is no fit report for this job yet. Add a resume first.',
      );
    return this.toDto(report, report.job);
  }

  async regenerate(workspaceId: string, jobDocumentId: string): Promise<void> {
    assertUuid(jobDocumentId, 'DOCUMENT_NOT_FOUND', 'Document');
    const job = await this.prisma.document.findFirst({
      where: { id: jobDocumentId, workspaceId, kind: 'job' },
    });
    if (!job) throw new AppError('DOCUMENT_NOT_FOUND', 'Job posting not found.');
    const resume = await this.prisma.document.findFirst({
      where: { workspaceId, kind: 'resume', status: 'ready' },
    });
    if (!resume || job.status !== 'ready') {
      throw new AppError('NOT_READY', 'A fit report needs a processed resume and job posting.');
    }
    await this.prisma.fitReport.upsert({
      where: { jobDocumentId },
      create: { workspaceId, jobDocumentId, resumeDocumentId: resume.id, status: 'pending' },
      update: { status: 'pending' },
    });
    await this.jobs.enqueue('generate_fit_report', { jobDocumentId });
  }

  private async toDto(
    report: FitReport,
    job: { label: string; title: string },
  ): Promise<FitReportDto> {
    const stored = report.requirements as unknown as StoredRequirement[];
    const ids = [...new Set(stored.flatMap((r) => r.evidence_chunk_ids))];
    const chunks = await this.prisma.chunk.findMany({
      where: { id: { in: ids }, workspaceId: report.workspaceId },
      select: { id: true, documentId: true, content: true },
    });
    const byId = new Map(chunks.map((c) => [c.id, c]));
    const requirements: FitRequirementDto[] = stored.map((r) => ({
      id: r.id,
      text: r.text,
      importance: r.importance,
      category: r.category,
      verdict: r.verdict,
      rationale: r.rationale,
      evidence: r.evidence_chunk_ids.flatMap((id) => {
        const chunk = byId.get(id);
        return chunk
          ? [{ chunk_id: id, document_id: chunk.documentId, quote: chunk.content.slice(0, 320) }]
          : [];
      }),
    }));
    return {
      job_document_id: report.jobDocumentId,
      label: job.label,
      title: job.title,
      status: report.status,
      score: report.score,
      must_have_coverage: report.mustHaveCoverage,
      requirements,
      model: report.model,
      updated_at: report.updatedAt.toISOString(),
    };
  }
}

export function buildFitPrompt(
  jobTitle: string,
  requirements: {
    id: string;
    text: string;
    importance: string;
    evidence: { chunk_id: string; text: string }[];
  }[],
): string {
  const blocks = requirements.map((r) => {
    const passages = r.evidence.length
      ? r.evidence.map((e) => `<passage id="${e.chunk_id}">\n${e.text}\n</passage>`).join('\n')
      : '(no candidate passages were found in the resume)';
    return `<requirement id="${r.id}" importance="${r.importance}">\n${r.text}\n<resume_passages>\n${passages}\n</resume_passages>\n</requirement>`;
  });
  return `Job: ${jobTitle}\n\n${blocks.join('\n\n')}\n\nGive one verdict per requirement.`;
}
