import type { LlmUsage } from '@rolelens/shared';
import { estimateTokens } from '../ingestion/normalize';
import {
  type FitInput,
  type QueryAnalysisInput,
  fakeFitVerdicts,
  fakeQueryAnalysis,
  fakeStructureJob,
  fakeStructureResume,
  keywords,
} from './fake-heuristics';
import type {
  AnswerEvent,
  AnswerRequest,
  LlmGateway,
  ObjectPurpose,
  ObjectRequest,
} from './llm.gateway';

type Target = ObjectPurpose | 'answer';

/**
 * Deterministic LLM used when LLM_PROVIDER=fake and in every automated test.
 * It also records calls and can be told to fail, which is how the error
 * paths (rate limits, mid-stream failures, refusals) are tested.
 */
export class FakeLlmGateway implements LlmGateway {
  readonly model = 'fake-llm';
  readonly calls: { target: Target; request: unknown }[] = [];
  /** Set to true when a streamed answer was cancelled through its AbortSignal. */
  aborted = false;
  /** Delay between streamed words; 0 in tests, small in demo mode so it looks live. */
  streamDelayMs = 0;

  private failures = new Map<Target, { error: unknown; remaining: number }>();
  private objectOverrides = new Map<ObjectPurpose, unknown>();
  private answerOverride: ((request: AnswerRequest) => AsyncIterable<AnswerEvent>) | null = null;

  /** Make the next `times` calls for this target throw `error`. */
  failNext(target: Target, error: unknown, times = 1): void {
    this.failures.set(target, { error, remaining: times });
  }

  /** Return fixed data for a structured call (it is still schema-validated). */
  respondWith(purpose: ObjectPurpose, data: unknown): void {
    this.objectOverrides.set(purpose, data);
  }

  /** Replace the streamed answer, e.g. to simulate a refusal or a mid-stream error. */
  scriptAnswer(script: ((request: AnswerRequest) => AsyncIterable<AnswerEvent>) | null): void {
    this.answerOverride = script;
  }

  reset(): void {
    this.calls.length = 0;
    this.failures.clear();
    this.objectOverrides.clear();
    this.answerOverride = null;
    this.aborted = false;
  }

  callsFor(target: Target): unknown[] {
    return this.calls.filter((c) => c.target === target).map((c) => c.request);
  }

  async generateObject<T>(request: ObjectRequest<T>): Promise<{ data: T; usage: LlmUsage }> {
    this.calls.push({ target: request.purpose, request });
    this.maybeFail(request.purpose);
    const raw = this.objectOverrides.has(request.purpose)
      ? this.objectOverrides.get(request.purpose)
      : this.heuristic(request);
    return {
      data: request.schema.parse(raw),
      usage: this.usage(request.purpose, request.prompt, JSON.stringify(raw ?? '')),
    };
  }

  async *streamAnswer(request: AnswerRequest): AsyncIterable<AnswerEvent> {
    this.calls.push({ target: 'answer', request });
    this.maybeFail('answer');
    if (this.answerOverride) {
      yield* this.answerOverride(request);
      return;
    }

    let output = '';
    const say = async function* (this: FakeLlmGateway, text: string): AsyncIterable<AnswerEvent> {
      for (const word of text.split(/(?<=\s)/)) {
        if (request.signal?.aborted) {
          this.aborted = true;
          return;
        }
        if (this.streamDelayMs) await new Promise((r) => setTimeout(r, this.streamDelayMs));
        output += word;
        yield { type: 'text', text: word };
      }
    }.bind(this);

    if (request.documents.length === 0) {
      yield* say("I couldn't find anything in your documents that answers that.");
    } else {
      yield* say(
        'Demo mode (no AI model connected). The most relevant passages in your documents are:\n\n',
      );
      const terms = new Set(keywords(request.question));
      for (const [index, doc] of request.documents.slice(0, 4).entries()) {
        if (request.signal?.aborted) break;
        const quote = bestLine(doc.text, terms);
        const start = doc.text.indexOf(quote);
        yield* say(`- **${doc.title}**: ${quote}`);
        yield { type: 'citation', documentIndex: index, quote, start, end: start + quote.length };
        yield* say('\n');
      }
    }
    if (request.signal?.aborted) {
      this.aborted = true;
      return;
    }
    yield {
      type: 'done',
      stopReason: 'end_turn',
      usage: this.usage('answer', promptText(request), output),
    };
  }

  private heuristic(request: ObjectRequest<unknown>): unknown {
    const input = request.input as Record<string, unknown>;
    switch (request.purpose) {
      case 'structure_job':
        return fakeStructureJob(String(input.text));
      case 'structure_resume':
        return fakeStructureResume(String(input.text));
      case 'query_analysis':
        return fakeQueryAnalysis(input as unknown as QueryAnalysisInput);
      case 'fit_verdicts':
        return fakeFitVerdicts(input as unknown as FitInput);
      case 'summary':
        return { summary: String(input.text).slice(0, 400) };
      case 'eval_judge':
        throw new Error('The eval judge needs a real model (LLM_PROVIDER=anthropic).');
    }
  }

  private maybeFail(target: Target): void {
    const failure = this.failures.get(target);
    if (!failure || failure.remaining <= 0) return;
    failure.remaining -= 1;
    throw failure.error;
  }

  private usage(purpose: string, input: string, output: string): LlmUsage {
    return {
      purpose,
      model: this.model,
      input_tokens: estimateTokens(input),
      output_tokens: estimateTokens(output),
      cache_read_tokens: 0,
      cache_write_tokens: 0,
      latency_ms: 1,
    };
  }
}

function promptText(request: AnswerRequest): string {
  return [
    request.system,
    request.context,
    ...request.history.map((h) => h.content),
    ...request.documents.map((d) => d.text),
    request.question,
  ].join('\n');
}

/** The line of a passage that shares the most words with the question. */
function bestLine(text: string, terms: Set<string>): string {
  const lines = text
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 12);
  let best = lines[0] ?? text.trim();
  let bestScore = -1;
  for (const line of lines) {
    const score = keywords(line).filter((w) => terms.has(w)).length;
    if (score > bestScore) {
      best = line;
      bestScore = score;
    }
  }
  return best;
}
