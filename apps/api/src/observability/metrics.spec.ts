import { type MetricsSnapshot, renderMetrics } from './metrics';

const snapshot: MetricsSnapshot = {
  answersByStatus: { complete: 12, error: 1 },
  jobsByStatus: { queued: 2, done: 30 },
  documentsByStatus: { ready: 8, failed: 1 },
  fitReportsByStatus: { ready: 6 },
  latencyMs: { p50: 9000, p95: 14000 },
  firstTokenMs: { p50: 2100, p95: 3900 },
  costUsd24h: 0.52,
  tokens24h: 81234,
  uncitedAnswers24h: 1,
  oldestQueuedJobSeconds: 4,
};

describe('renderMetrics', () => {
  it('writes Prometheus text with a HELP and TYPE line per metric', () => {
    const text = renderMetrics(snapshot);
    expect(text).toContain('# TYPE rolelens_answers_total counter');
    expect(text).toContain('rolelens_answers_total{status="complete"} 12');
    expect(text).toContain('rolelens_answers_total{status="error"} 1');
    expect(text).toContain('rolelens_answer_latency_ms{quantile="0.95"} 14000');
    expect(text).toContain('rolelens_jobs{status="queued"} 2');
    expect(text).toContain('rolelens_llm_cost_usd_24h 0.52');
    expect(text.endsWith('\n')).toBe(true);
    // Every sample line is "name[{labels}] number".
    for (const line of text
      .trim()
      .split('\n')
      .filter((l) => !l.startsWith('#'))) {
      expect(line).toMatch(/^[a-z_0-9]+(\{[a-z]+="[a-z0-9_.]+"\})? -?\d+(\.\d+)?$/);
    }
  });

  it('omits latency samples when there were no answers, instead of reporting zero', () => {
    const text = renderMetrics({ ...snapshot, latencyMs: null, firstTokenMs: null });
    expect(text).toContain('# TYPE rolelens_answer_latency_ms gauge');
    expect(text).not.toContain('rolelens_answer_latency_ms{');
  });
});
