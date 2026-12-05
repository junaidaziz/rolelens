import type { LlmUsage } from '@rolelens/shared';
import type { ZodType } from 'zod';

export const LLM_GATEWAY = Symbol('LLM_GATEWAY');

export type Effort = 'low' | 'medium' | 'high';

/** Names the job a structured call is doing. Used for logs, traces and the fake. */
export type ObjectPurpose =
  | 'structure_resume'
  | 'structure_job'
  | 'query_analysis'
  | 'fit_verdicts'
  | 'summary'
  | 'eval_judge';

export interface ObjectRequest<T> {
  purpose: ObjectPurpose;
  model: string;
  system: string;
  prompt: string;
  schema: ZodType<T>;
  /**
   * The structured inputs the prompt was built from. Real gateways ignore
   * it; the fake uses it so it does not have to re-parse prompt text.
   */
  input: unknown;
  effort: Effort;
  maxTokens?: number;
  timeoutMs?: number;
}

export interface CitableDocument {
  title: string;
  text: string;
}

export interface AnswerRequest {
  model: string;
  system: string;
  /** Stable context (profiles). Sits right after the system prompt so it can be cached. */
  context: string;
  history: { role: 'user' | 'assistant'; content: string }[];
  documents: CitableDocument[];
  question: string;
  effort: Effort;
  maxTokens: number;
  signal?: AbortSignal;
}

export type StopReason = 'end_turn' | 'max_tokens' | 'refusal' | 'other';

export type AnswerEvent =
  | { type: 'text'; text: string }
  | {
      type: 'citation';
      /** Index into AnswerRequest.documents. */
      documentIndex: number;
      quote: string;
      /** Character offsets inside that document's text. */
      start: number;
      end: number;
    }
  | { type: 'done'; stopReason: StopReason; usage: LlmUsage };

/**
 * The only seam between the application and a model vendor. Everything else
 * depends on this interface, which is what lets tests (and reviewers without
 * an API key) run the whole pipeline against FakeLlmGateway.
 */
export interface LlmGateway {
  /** A single call that must return data matching `schema`. */
  generateObject<T>(request: ObjectRequest<T>): Promise<{ data: T; usage: LlmUsage }>;
  /** A streamed, cited answer over the supplied documents. */
  streamAnswer(request: AnswerRequest): AsyncIterable<AnswerEvent>;
}
