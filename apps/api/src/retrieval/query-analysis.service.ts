import { Inject, Injectable, Logger } from '@nestjs/common';
import { type LlmUsage, type QueryAnalysis, QueryAnalysisSchema } from '@rolelens/shared';
import { ENV, type Env } from '../config/config.module';
import { type QueryAnalysisInput, fakeQueryAnalysis } from '../llm/fake-heuristics';
import { LLM_GATEWAY, type LlmGateway } from '../llm/llm.gateway';
import { loadPrompt } from '../prompts/prompts';

export interface AnalysisResult {
  analysis: QueryAnalysis;
  /** Labels the user named that do not exist, e.g. "Job #7" with three jobs. */
  unknownLabels: string[];
  /** True when the model call failed and rules were used instead. */
  fallback: boolean;
  usage: LlmUsage | null;
}

@Injectable()
export class QueryAnalysisService {
  private readonly logger = new Logger(QueryAnalysisService.name);

  constructor(
    @Inject(LLM_GATEWAY) private readonly llm: LlmGateway,
    @Inject(ENV) private readonly env: Env,
  ) {}

  /**
   * Turn a chat message into something retrievable: resolve follow-ups
   * ("what about the second one?"), map "Job #2" to a document filter, and
   * decide whether the question is in scope at all.
   *
   * This is a helper, so it must never fail the chat: on any error we fall
   * back to simple rules and carry on.
   */
  async analyse(input: QueryAnalysisInput): Promise<AnalysisResult> {
    let analysis: QueryAnalysis;
    let usage: LlmUsage | null = null;
    let fallback = false;
    try {
      const result = await this.llm.generateObject({
        purpose: 'query_analysis',
        model: this.env.UTILITY_MODEL,
        system: loadPrompt('query_analysis'),
        prompt: buildAnalysisPrompt(input),
        schema: QueryAnalysisSchema,
        input,
        effort: 'low',
        maxTokens: 2000,
        timeoutMs: 8_000,
      });
      analysis = result.data;
      usage = result.usage;
    } catch (err) {
      this.logger.warn(
        { err: err instanceof Error ? err.message : err },
        'query analysis failed; using rules',
      );
      analysis = fakeQueryAnalysis(input);
      fallback = true;
    }
    return { ...sanitise(analysis, input), fallback, usage };
  }
}

/** Keep only labels that exist, and make sure there is something to search for. */
export function sanitise(
  analysis: QueryAnalysis,
  input: QueryAnalysisInput,
): { analysis: QueryAnalysis; unknownLabels: string[] } {
  const known = new Set(input.documents.filter((d) => d.kind === 'job').map((d) => d.label));
  const named = [...new Set(analysis.target_job_labels.map((l) => l.trim()))];
  const standalone = analysis.standalone_query.trim() || input.question;
  const queries = analysis.search_queries
    .map((q) => q.trim())
    .filter(Boolean)
    .slice(0, 3);
  return {
    analysis: {
      ...analysis,
      standalone_query: standalone,
      target_job_labels: named.filter((l) => known.has(l)),
      search_queries: queries.length ? queries : [standalone],
    },
    unknownLabels: named.filter((l) => !known.has(l)),
  };
}

export function buildAnalysisPrompt(input: QueryAnalysisInput): string {
  const documents = input.documents.map((d) => `- ${d.label}: ${d.title} (${d.kind})`).join('\n');
  const history = input.history.length
    ? input.history.map((h) => `${h.role}: ${h.content.slice(0, 500)}`).join('\n')
    : '(none)';
  return [
    `<documents>\n${documents}\n</documents>`,
    `<selected_posting>${input.selectedJobLabel ?? 'none'}</selected_posting>`,
    `<conversation>\n${history}\n</conversation>`,
    `<message>\n${input.question}\n</message>`,
    'Describe the message.',
  ].join('\n\n');
}
