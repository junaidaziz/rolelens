/** Numbers the metrics endpoint reports. Counts and timings only; never content. */
export interface MetricsSnapshot {
  answersByStatus: Record<string, number>;
  jobsByStatus: Record<string, number>;
  documentsByStatus: Record<string, number>;
  fitReportsByStatus: Record<string, number>;
  /** Over the last 24 hours. Null when there were no answers. */
  latencyMs: { p50: number; p95: number } | null;
  firstTokenMs: { p50: number; p95: number } | null;
  costUsd24h: number;
  tokens24h: number;
  /** Answers in the last 24 hours that stated document facts without a citation. */
  uncitedAnswers24h: number;
  /** Oldest queued job, in seconds. A growing value means the worker is behind. */
  oldestQueuedJobSeconds: number;
}

function series(name: string, help: string, type: 'gauge' | 'counter', lines: string[]): string {
  return [`# HELP ${name} ${help}`, `# TYPE ${name} ${type}`, ...lines].join('\n');
}

function byLabel(name: string, label: string, values: Record<string, number>): string[] {
  return Object.entries(values)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, value]) => `${name}{${label}="${key}"} ${value}`);
}

function quantiles(name: string, q: { p50: number; p95: number } | null): string[] {
  if (!q) return [];
  return [`${name}{quantile="0.5"} ${q.p50}`, `${name}{quantile="0.95"} ${q.p95}`];
}

/** Prometheus text exposition format, written by hand to avoid a dependency for a dozen lines. */
export function renderMetrics(s: MetricsSnapshot): string {
  return (
    [
      series(
        'rolelens_answers_total',
        'Assistant answers by final status.',
        'counter',
        byLabel('rolelens_answers_total', 'status', s.answersByStatus),
      ),
      series(
        'rolelens_answer_latency_ms',
        'End-to-end answer latency over the last 24 hours.',
        'gauge',
        quantiles('rolelens_answer_latency_ms', s.latencyMs),
      ),
      series(
        'rolelens_answer_first_token_ms',
        'Time to first streamed token over the last 24 hours.',
        'gauge',
        quantiles('rolelens_answer_first_token_ms', s.firstTokenMs),
      ),
      series('rolelens_llm_cost_usd_24h', 'Estimated chat model spend, last 24 hours.', 'gauge', [
        `rolelens_llm_cost_usd_24h ${s.costUsd24h}`,
      ]),
      series('rolelens_llm_tokens_24h', 'Chat tokens used, last 24 hours.', 'gauge', [
        `rolelens_llm_tokens_24h ${s.tokens24h}`,
      ]),
      series(
        'rolelens_uncited_answers_24h',
        'Answers without any citation, last 24 hours. A quality alarm.',
        'gauge',
        [`rolelens_uncited_answers_24h ${s.uncitedAnswers24h}`],
      ),
      series(
        'rolelens_jobs',
        'Background jobs by status.',
        'gauge',
        byLabel('rolelens_jobs', 'status', s.jobsByStatus),
      ),
      series('rolelens_oldest_queued_job_seconds', 'Age of the oldest queued job.', 'gauge', [
        `rolelens_oldest_queued_job_seconds ${s.oldestQueuedJobSeconds}`,
      ]),
      series(
        'rolelens_documents',
        'Documents by ingestion status.',
        'gauge',
        byLabel('rolelens_documents', 'status', s.documentsByStatus),
      ),
      series(
        'rolelens_fit_reports',
        'Fit reports by status.',
        'gauge',
        byLabel('rolelens_fit_reports', 'status', s.fitReportsByStatus),
      ),
    ].join('\n') + '\n'
  );
}
