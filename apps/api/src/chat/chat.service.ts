import { Inject, Injectable, Logger } from '@nestjs/common';
import type { Document, Prisma } from '@prisma/client';
import {
  type ChatEvent,
  type ConversationDto,
  type ErrorCode,
  type JobProfile,
  type LlmUsage,
  type MessageDto,
  type MessageStatus,
  type ResumeProfile,
  SummarySchema,
  type TraceDto,
  type Verdict,
} from '@rolelens/shared';
import { AppError } from '../common/app-error';
import { assertUuid } from '../common/validation';
import { ENV, type Env } from '../config/config.module';
import { LLM_GATEWAY, type LlmGateway } from '../llm/llm.gateway';
import { costUsd, totalTokens } from '../observability/cost';
import { PrismaService } from '../prisma/prisma.service';
import { PROMPT_VERSIONS, loadPrompt } from '../prompts/prompts';
import { type AnalysisResult, QueryAnalysisService } from '../retrieval/query-analysis.service';
import { type RetrievalResult, RetrievalService } from '../retrieval/retrieval.service';
import { type Turn, planContext } from './budget';
import { CitationCollector } from './citations';
import {
  type ContextDocument,
  buildContextBlock,
  buildQuestion,
  toCitableDocuments,
} from './prompt-builder';

export const OUT_OF_SCOPE_REPLY =
  "That's outside what I can help with here. I work from your resume and the job postings you've added: how well you fit a role, which skills are missing, how your experience lines up, how postings compare, and how to prepare for interviews. Try asking 'What skills am I missing for Job #1?'";
export const REFUSED_REPLY =
  "I can't help with that request. Try asking about your fit, skill gaps or interview preparation for one of your job postings.";

// Intents where an answer with no citation deserves a flag in the trace.
const EVIDENCE_INTENTS = new Set([
  'fit',
  'gap',
  'experience_alignment',
  'document_lookup',
  'compare',
]);

// Intents that are judged against a posting's requirements.
const PIN_INTENTS = new Set(['fit', 'gap', 'experience_alignment', 'interview_prep']);

export interface PreparedChat {
  workspaceId: string;
  conversationId: string;
  question: string;
  documents: Document[];
  /** Safe to call more than once. */
  release: () => Promise<void>;
}

/** Longer than any answer takes; short enough that a crashed instance does not block a conversation for long. */
export const GENERATION_LEASE_MS = 5 * 60_000;

@Injectable()
export class ChatService {
  private readonly logger = new Logger(ChatService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly analysis: QueryAnalysisService,
    private readonly retrieval: RetrievalService,
    @Inject(LLM_GATEWAY) private readonly llm: LlmGateway,
    @Inject(ENV) private readonly env: Env,
  ) {}

  /**
   * Everything that can be rejected with a normal HTTP error happens here,
   * before the response switches to a stream.
   */
  async prepare(
    workspaceId: string,
    conversationId: string,
    question: string,
  ): Promise<PreparedChat> {
    assertUuid(conversationId, 'NOT_FOUND', 'Conversation');
    const conversation = await this.prisma.conversation.findFirst({
      where: { id: conversationId, workspaceId },
    });
    if (!conversation) throw new AppError('NOT_FOUND', 'Conversation not found.');

    const all = await this.prisma.document.findMany({
      where: { workspaceId },
      orderBy: [{ kind: 'asc' }, { ordinal: 'asc' }],
    });
    const documents = all.filter((d) => d.status === 'ready');
    if (documents.length === 0) {
      const processing = all.filter((d) => d.status !== 'failed').length;
      throw new AppError(
        'NOT_READY',
        processing
          ? 'Your documents are still being processed. You can ask questions when processing finishes.'
          : 'Add a resume or a job posting first, then ask your question.',
      );
    }

    const usedToday = await this.tokensUsedToday(workspaceId);
    if (usedToday >= this.env.DAILY_TOKEN_BUDGET) {
      throw new AppError(
        'BUDGET_EXCEEDED',
        "This workspace has reached today's usage limit. Please try again tomorrow.",
      );
    }

    // Asking a question counts as use, for the idle-workspace retention rule.
    await this.prisma.workspace.updateMany({
      where: { id: workspaceId },
      data: { lastActiveAt: new Date() },
    });
    const release = await this.acquireLease(conversationId);
    return { workspaceId, conversationId, question, documents, release };
  }

  /**
   * One answer at a time per conversation. The lease lives in Postgres, so it
   * holds when several API instances serve the same conversation, and it
   * expires by itself if the instance holding it dies. The single UPDATE is
   * the atomic check-and-set.
   */
  private async acquireLease(conversationId: string): Promise<() => Promise<void>> {
    const now = new Date();
    const until = new Date(now.getTime() + GENERATION_LEASE_MS);
    const taken = await this.prisma.conversation.updateMany({
      where: {
        id: conversationId,
        OR: [{ generatingUntil: null }, { generatingUntil: { lt: now } }],
      },
      data: { generatingUntil: until },
    });
    if (taken.count === 0) {
      throw new AppError(
        'CONFLICT',
        'An answer is already being written. Wait for it to finish or stop it first.',
      );
    }
    let released = false;
    return async () => {
      if (released) return;
      released = true;
      try {
        // Only clear our own lease, never one taken after ours expired.
        await this.prisma.conversation.updateMany({
          where: { id: conversationId, generatingUntil: until },
          data: { generatingUntil: null },
        });
      } catch (err) {
        this.logger.warn({ err, conversationId }, 'could not release the answer lease');
      }
    };
  }

  /** Analyse, retrieve, generate. Yields the events the browser renders. */
  async *run(
    prepared: PreparedChat,
    options: { selectedJobId?: string | null; requestId: string; signal: AbortSignal },
  ): AsyncGenerator<ChatEvent> {
    const { workspaceId, conversationId, question, documents } = prepared;
    const timings: Record<string, number> = {};
    const usages: LlmUsage[] = [];
    const signals: Record<string, number | boolean | string> = {};
    let analysis: AnalysisResult | null = null;
    let retrieval: RetrievalResult = { chunks: [], trace: [], timings: {} };
    let text = '';
    let status: MessageStatus = 'complete';
    let failure: { code: ErrorCode; message: string; retryable: boolean } | null = null;
    const collector = new CitationCollector([]);
    let citations = collector;
    const startedAt = Date.now();

    const history = await this.prisma.message.findMany({
      where: { conversationId },
      orderBy: { createdAt: 'asc' },
    });
    const userMessage = await this.prisma.message.create({
      data: { conversationId, role: 'user', content: question },
    });

    try {
      // 1. Understand the question.
      yield { type: 'status', stage: 'analyzing' };
      let t = Date.now();
      const selected =
        documents.find((d) => d.id === options.selectedJobId && d.kind === 'job') ?? null;
      analysis = await this.analysis.analyse({
        question,
        history: history.slice(-6).map((m) => ({ role: m.role, content: m.content })),
        documents: documents.map((d) => ({ label: d.label, title: d.title, kind: d.kind })),
        selectedJobLabel: selected?.label ?? null,
      });
      if (analysis.usage) usages.push(analysis.usage);
      timings.query_analysis = Date.now() - t;
      const { intent, in_scope: inScope, target_job_labels: targets } = analysis.analysis;

      if (!inScope) {
        // Scope guard: no retrieval and no large-model call for off-topic requests.
        signals.out_of_scope = true;
        text = OUT_OF_SCOPE_REPLY;
        yield { type: 'delta', text };
      } else {
        // 2. Find the evidence.
        yield { type: 'status', stage: 'retrieving' };
        const resume = documents.find((d) => d.kind === 'resume');
        const jobs = documents.filter((d) => d.kind === 'job');
        const targetJobs = targets.length ? jobs.filter((j) => targets.includes(j.label)) : jobs;
        const searchable = [
          ...(resume && (analysis.analysis.needs_resume || jobs.length === 0) ? [resume] : []),
          ...targetJobs,
        ].map((d, order) => ({ id: d.id, label: d.label, order }));

        t = Date.now();
        try {
          retrieval = await this.retrieval.retrieve({
            workspaceId,
            queries: [
              ...new Set([analysis.analysis.standalone_query, ...analysis.analysis.search_queries]),
            ],
            documents: searchable,
            balance: searchable.length > 1,
            priorityDocumentId: searchable.some((d) => d.id === resume?.id)
              ? resume?.id
              : undefined,
            // When the question is about specific postings, their requirements
            // are always part of the evidence.
            pin:
              targets.length > 0 && PIN_INTENTS.has(intent)
                ? {
                    documentIds: targetJobs.slice(0, 2).map((j) => j.id),
                    sections: ['requirements', 'nice_to_have'],
                  }
                : undefined,
          });
        } catch (err) {
          // Degrade: the structured profiles in the prompt can still answer a lot.
          signals.retrieval_failed = true;
          this.logger.warn(
            { err: err instanceof Error ? err.message : err },
            'retrieval failed; answering from profiles only',
          );
        }
        timings.retrieval = Date.now() - t;
        Object.assign(timings, retrieval.timings);

        // 3. Fit everything into the prompt.
        const turns = toTurns(history);
        const plan = planContext(turns, retrieval.chunks);
        signals.chunks_dropped_for_budget = plan.droppedChunkIds.length;
        const summary = await this.summarise(conversationId, turns, plan.olderTurns, usages);
        citations = new CitationCollector(plan.chunks);

        const context = buildContextBlock(
          await this.contextDocuments(workspaceId, documents, targetJobs, targets.length > 0),
        );
        const prompt = buildQuestion({
          question,
          summary,
          unknownLabels: analysis.unknownLabels,
          availableJobLabels: jobs.map((j) => j.label),
          hasPassages: plan.chunks.length > 0,
          selectedJobLabel: selected?.label ?? null,
        });

        // 4. Generate, streaming text and citations as they arrive.
        yield { type: 'status', stage: 'generating' };
        t = Date.now();
        let firstToken = 0;
        for await (const event of this.llm.streamAnswer({
          model: this.env.ANSWER_MODEL,
          system: loadPrompt('chat'),
          context,
          history: plan.turns.flatMap((turn) => [
            { role: 'user' as const, content: turn.user },
            { role: 'assistant' as const, content: turn.assistant },
          ]),
          documents: toCitableDocuments(plan.chunks),
          question: prompt,
          effort: this.env.ANSWER_EFFORT,
          // Reasoning tokens count toward this limit, so it is set well above
          // the length of a normal answer.
          maxTokens: 16_000,
          signal: options.signal,
        })) {
          if (event.type === 'text') {
            if (!firstToken) firstToken = timings.time_to_first_token = Date.now() - t;
            text += event.text;
            yield { type: 'delta', text: event.text };
          } else if (event.type === 'citation') {
            const added = citations.add(event);
            if (!added) continue;
            // The marker is part of the text so it survives a page reload.
            const marker = ` [${added.citation.index}]`;
            text += marker;
            if (added.isNew) yield { type: 'citation', citation: added.citation };
            yield { type: 'delta', text: marker };
          } else {
            usages.push(event.usage);
            if (event.stopReason === 'refusal') {
              status = 'refused';
              if (!text.trim()) {
                text = REFUSED_REPLY;
                yield { type: 'delta', text };
              }
            } else if (event.stopReason === 'max_tokens') {
              status = 'partial';
              signals.truncated = true;
            }
          }
        }
        timings.generation = Date.now() - t;
        if (options.signal.aborted) status = 'partial';

        signals.citations = citations.citations.length;
        signals.citations_dropped = citations.dropped;
        signals.uncited_answer =
          status === 'complete' &&
          plan.chunks.length > 0 &&
          citations.citations.length === 0 &&
          EVIDENCE_INTENTS.has(intent);
      }
    } catch (err) {
      if (options.signal.aborted) {
        status = 'partial'; // the user pressed Stop or left; keep what was written
      } else {
        const appError =
          err instanceof AppError
            ? err
            : new AppError('INTERNAL', 'Something went wrong while answering. Please try again.', {
                cause: err,
              });
        this.logger.error({ err, code: appError.code }, 'chat failed');
        failure = { code: appError.code, message: appError.message, retryable: appError.retryable };
        status = 'error';
      }
    } finally {
      await prepared.release();
    }

    timings.total = Date.now() - startedAt;
    // Persist whatever exists, so a failed or stopped answer is not lost.
    const assistant = await this.prisma.message.create({
      data: {
        conversationId,
        role: 'assistant',
        content: text,
        citations: citations.citations as unknown as Prisma.InputJsonValue,
        status,
        trace: {
          create: {
            requestId: options.requestId,
            queryAnalysis: analysis
              ? ({ ...analysis.analysis, fallback: analysis.fallback } as Prisma.InputJsonValue)
              : undefined,
            retrieved: retrieval.trace as unknown as Prisma.InputJsonValue,
            timingsMs: timings,
            usage: usages as unknown as Prisma.InputJsonValue,
            costUsd: costUsd(usages),
            models: { answer: this.env.ANSWER_MODEL, utility: this.env.UTILITY_MODEL },
            promptVersions: {
              chat: PROMPT_VERSIONS.chat,
              query_analysis: PROMPT_VERSIONS.query_analysis,
            },
            signals: { ...signals, total_tokens: totalTokens(usages) },
            error: failure ?? undefined,
          },
        },
      },
    });
    // Counts and timings only: no question or answer text in the logs.
    this.logger.log(
      {
        conversationId,
        status,
        intent: analysis?.analysis.intent,
        chunks: retrieval.chunks.length,
        citations: citations.citations.length,
        timings,
        tokens: totalTokens(usages),
        costUsd: costUsd(usages),
      },
      'chat answered',
    );

    if (failure) yield { type: 'error', ...failure };
    yield { type: 'done', message_id: assistant.id, user_message_id: userMessage.id, status };
  }

  /** Fold turns that no longer fit into a rolling summary. Optional: failure is tolerated. */
  private async summarise(
    conversationId: string,
    turns: Turn[],
    olderTurns: number,
    usages: LlmUsage[],
  ): Promise<string | null> {
    const conversation = await this.prisma.conversation.findUnique({
      where: { id: conversationId },
    });
    if (!conversation || olderTurns === 0) return conversation?.summary ?? null;
    if (olderTurns <= conversation.summarizedThrough) return conversation.summary;
    const fresh = turns.slice(conversation.summarizedThrough, olderTurns);
    const text = [
      conversation.summary
        ? `Existing summary:\n${conversation.summary}`
        : 'Existing summary: (none)',
      'New turns:',
      ...fresh.map(
        (turn) => `User: ${turn.user.slice(0, 1500)}\nAssistant: ${turn.assistant.slice(0, 1500)}`,
      ),
    ].join('\n\n');
    try {
      const { data, usage } = await this.llm.generateObject({
        purpose: 'summary',
        model: this.env.UTILITY_MODEL,
        system: loadPrompt('summary'),
        prompt: text,
        schema: SummarySchema,
        input: { text },
        effort: 'low',
        maxTokens: 4000,
        timeoutMs: 15_000,
      });
      usages.push(usage);
      await this.prisma.conversation.update({
        where: { id: conversationId },
        data: { summary: data.summary, summarizedThrough: olderTurns },
      });
      return data.summary;
    } catch (err) {
      this.logger.warn(
        { err: err instanceof Error ? err.message : err },
        'summary failed; older turns are dropped for this answer',
      );
      return conversation.summary;
    }
  }

  private async contextDocuments(
    workspaceId: string,
    documents: Document[],
    targetJobs: Document[],
    specific: boolean,
  ): Promise<ContextDocument[]> {
    const reports = await this.prisma.fitReport.findMany({
      where: { workspaceId, status: 'ready' },
    });
    const byJob = new Map(reports.map((r) => [r.jobDocumentId, r]));
    const detailedIds = new Set(
      (specific || targetJobs.length <= 2 ? targetJobs : []).map((j) => j.id),
    );
    return documents.map((d) => {
      const report = byJob.get(d.id);
      return {
        label: d.label,
        title: d.title,
        kind: d.kind,
        structured: (d.structured as ResumeProfile | JobProfile | null) ?? null,
        detailed: detailedIds.has(d.id),
        fit: report
          ? {
              score: report.score,
              mustHaveCoverage: report.mustHaveCoverage,
              requirements: report.requirements as unknown as {
                text: string;
                importance: string;
                verdict: Verdict;
                rationale: string;
              }[],
            }
          : null,
      };
    });
  }

  private async tokensUsedToday(workspaceId: string): Promise<number> {
    const since = new Date();
    since.setUTCHours(0, 0, 0, 0);
    const traces = await this.prisma.queryTrace.findMany({
      where: { createdAt: { gte: since }, message: { conversation: { workspaceId } } },
      select: { usage: true },
    });
    return traces.reduce((n, trace) => n + totalTokens(trace.usage as unknown as LlmUsage[]), 0);
  }

  async conversation(workspaceId: string, conversationId: string): Promise<ConversationDto> {
    assertUuid(conversationId, 'NOT_FOUND', 'Conversation');
    const conversation = await this.prisma.conversation.findFirst({
      where: { id: conversationId, workspaceId },
      include: { messages: { orderBy: { createdAt: 'asc' } } },
    });
    if (!conversation) throw new AppError('NOT_FOUND', 'Conversation not found.');
    return { id: conversation.id, messages: conversation.messages.map(toMessageDto) };
  }

  async feedback(
    workspaceId: string,
    messageId: string,
    value: 'up' | 'down' | null,
  ): Promise<void> {
    await this.findMessage(workspaceId, messageId);
    await this.prisma.message.update({ where: { id: messageId }, data: { feedback: value } });
  }

  async trace(workspaceId: string, messageId: string): Promise<TraceDto> {
    await this.findMessage(workspaceId, messageId);
    const trace = await this.prisma.queryTrace.findUnique({ where: { messageId } });
    if (!trace) throw new AppError('NOT_FOUND', 'There is no trace for this message.');
    return {
      request_id: trace.requestId,
      query_analysis: trace.queryAnalysis as TraceDto['query_analysis'],
      retrieved: trace.retrieved as unknown as TraceDto['retrieved'],
      timings_ms: trace.timingsMs as Record<string, number>,
      usage: trace.usage as unknown as LlmUsage[],
      cost_usd: trace.costUsd,
      models: trace.models as Record<string, string>,
      prompt_versions: trace.promptVersions as Record<string, string>,
      signals: trace.signals as TraceDto['signals'],
    };
  }

  private async findMessage(workspaceId: string, messageId: string): Promise<void> {
    assertUuid(messageId, 'NOT_FOUND', 'Message');
    const found = await this.prisma.message.findFirst({
      where: { id: messageId, conversation: { workspaceId } },
      select: { id: true },
    });
    if (!found) throw new AppError('NOT_FOUND', 'Message not found.');
  }
}

/**
 * Pair each user message with the answer that followed it. Questions whose
 * answer failed are skipped, so the history always alternates user/assistant
 * as the API requires.
 */
export function toTurns(messages: { role: string; content: string; status: string }[]): Turn[] {
  const turns: Turn[] = [];
  for (let i = 0; i < messages.length - 1; i++) {
    const user = messages[i] as (typeof messages)[number];
    const assistant = messages[i + 1] as (typeof messages)[number];
    if (
      user.role === 'user' &&
      assistant.role === 'assistant' &&
      assistant.content.trim() &&
      assistant.status !== 'error'
    ) {
      turns.push({ user: user.content, assistant: assistant.content });
      i++;
    }
  }
  return turns;
}

function toMessageDto(m: {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  citations: unknown;
  status: MessageStatus;
  feedback: string | null;
  createdAt: Date;
}): MessageDto {
  return {
    id: m.id,
    role: m.role,
    content: m.content,
    citations: (m.citations as MessageDto['citations']) ?? [],
    status: m.status,
    feedback: (m.feedback as MessageDto['feedback']) ?? null,
    created_at: m.createdAt.toISOString(),
  };
}
