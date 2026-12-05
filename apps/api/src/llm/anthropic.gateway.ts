import Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import type { LlmUsage } from '@rolelens/shared';
import { AppError } from '../common/app-error';
import type {
  AnswerEvent,
  AnswerRequest,
  LlmGateway,
  ObjectPurpose,
  ObjectRequest,
  StopReason,
} from './llm.gateway';

/** Translate SDK errors into our taxonomy. Most specific class first. */
export function mapAnthropicError(err: unknown): AppError {
  if (err instanceof AppError) return err;
  if (err instanceof Anthropic.APIUserAbortError) {
    return new AppError('LLM_TIMEOUT', 'The request was cancelled.', { cause: err });
  }
  if (err instanceof Anthropic.APIConnectionTimeoutError) {
    return new AppError(
      'LLM_TIMEOUT',
      'The AI service took too long to respond. Please try again.',
      { cause: err },
    );
  }
  if (err instanceof Anthropic.RateLimitError) {
    return new AppError(
      'LLM_RATE_LIMITED',
      'The AI service is busy. Please try again in a moment.',
      { cause: err },
    );
  }
  if (err instanceof Anthropic.APIConnectionError) {
    return new AppError('LLM_UNAVAILABLE', 'Could not reach the AI service. Please try again.', {
      cause: err,
    });
  }
  if (err instanceof Anthropic.APIError) {
    const status = err.status ?? 500;
    if (status >= 500) {
      return new AppError(
        'LLM_UNAVAILABLE',
        'The AI service is temporarily unavailable. Please try again.',
        { cause: err },
      );
    }
    // 4xx: our request or our account (bad key, quota). Not the user's fault,
    // and retrying will not help.
    return new AppError(
      'INTERNAL',
      'The AI service rejected the request. Check the API key and usage limits.',
      { cause: err },
    );
  }
  return new AppError('INTERNAL', 'Unexpected error while calling the AI service.', { cause: err });
}

function toStopReason(reason: string | null): StopReason {
  if (reason === 'end_turn' || reason === 'max_tokens' || reason === 'refusal') return reason;
  if (reason === 'stop_sequence') return 'end_turn';
  return 'other';
}

function toUsage(
  purpose: string,
  model: string,
  usage: Anthropic.Usage | Anthropic.MessageDeltaUsage,
  startedAt: number,
): LlmUsage {
  return {
    purpose,
    model,
    input_tokens: usage.input_tokens ?? 0,
    output_tokens: usage.output_tokens ?? 0,
    cache_read_tokens: usage.cache_read_input_tokens ?? 0,
    cache_write_tokens: usage.cache_creation_input_tokens ?? 0,
    latency_ms: Date.now() - startedAt,
  };
}

export class AnthropicLlmGateway implements LlmGateway {
  private readonly client: Anthropic;

  constructor(apiKey: string) {
    // The SDK already retries 429/5xx/connection errors with backoff.
    this.client = new Anthropic({ apiKey, maxRetries: 2 });
  }

  async generateObject<T>(request: ObjectRequest<T>): Promise<{ data: T; usage: LlmUsage }> {
    const startedAt = Date.now();
    let response;
    try {
      response = await this.client.messages.parse(
        {
          model: request.model,
          // Reasoning tokens count toward max_tokens; leave room for them.
          max_tokens: request.maxTokens ?? 16_000,
          system: request.system,
          messages: [{ role: 'user', content: request.prompt }],
          // No temperature: current models reject sampling parameters.
          // Consistency comes from the schema and the prompt.
          output_config: { effort: request.effort, format: zodOutputFormat(request.schema) },
        },
        { timeout: request.timeoutMs ?? 60_000 },
      );
    } catch (err) {
      throw mapAnthropicError(err);
    }
    this.assertUsable(request.purpose, response.stop_reason);
    // parse() validated the JSON against the schema; re-check so a null never
    // escapes as a typed value.
    const parsed = request.schema.safeParse(response.parsed_output);
    if (!parsed.success) {
      throw new AppError('LLM_BAD_OUTPUT', 'The AI service returned data in an unexpected shape.', {
        cause: parsed.error,
      });
    }
    return {
      data: parsed.data,
      usage: toUsage(request.purpose, response.model, response.usage, startedAt),
    };
  }

  async *streamAnswer(request: AnswerRequest): AsyncIterable<AnswerEvent> {
    const startedAt = Date.now();
    const documents: Anthropic.DocumentBlockParam[] = request.documents.map((doc) => ({
      type: 'document',
      source: { type: 'text', media_type: 'text/plain', data: doc.text },
      title: doc.title,
      // Native citations: the API returns the exact quoted span for each
      // claim, so a citation can never point at text we did not supply.
      citations: { enabled: true },
    }));

    const stream = this.client.messages.stream(
      {
        model: request.model,
        max_tokens: request.maxTokens,
        output_config: { effort: request.effort },
        system: [
          { type: 'text', text: request.system },
          // Stable prefix ends here. The breakpoint lets follow-up questions
          // in the same workspace reuse the system prompt and profiles.
          { type: 'text', text: request.context, cache_control: { type: 'ephemeral' } },
        ],
        messages: [
          ...request.history.map((turn) => ({ role: turn.role, content: turn.content })),
          { role: 'user', content: [...documents, { type: 'text', text: request.question }] },
        ],
      },
      { signal: request.signal, timeout: 120_000 },
    );

    // Citations for a text block are released when the block ends, so the
    // marker lands right after the sentence it supports.
    let pending: Extract<AnswerEvent, { type: 'citation' }>[] = [];
    try {
      for await (const event of stream) {
        if (event.type === 'content_block_delta') {
          if (event.delta.type === 'text_delta') {
            yield { type: 'text', text: event.delta.text };
          } else if (
            event.delta.type === 'citations_delta' &&
            event.delta.citation.type === 'char_location'
          ) {
            const c = event.delta.citation;
            pending.push({
              type: 'citation',
              documentIndex: c.document_index,
              quote: c.cited_text,
              start: c.start_char_index,
              end: c.end_char_index,
            });
          }
        } else if (event.type === 'content_block_stop') {
          yield* pending;
          pending = [];
        }
      }
      const message = await stream.finalMessage();
      yield {
        type: 'done',
        stopReason: toStopReason(message.stop_reason),
        usage: toUsage('answer', message.model, message.usage, startedAt),
      };
    } catch (err) {
      throw mapAnthropicError(err);
    }
  }

  private assertUsable(purpose: ObjectPurpose, stopReason: string | null): void {
    if (stopReason === 'refusal') {
      throw new AppError('LLM_REFUSED', `The AI service declined the ${purpose} request.`);
    }
    if (stopReason === 'max_tokens') {
      throw new AppError(
        'LLM_BAD_OUTPUT',
        'The AI service response was cut off before it finished.',
      );
    }
  }
}
