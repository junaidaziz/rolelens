import type { LlmUsage } from '@rolelens/shared';

/** USD per million tokens. Update when prices change; unknown models cost 0. */
export const PRICES: Record<
  string,
  { input: number; output: number; cacheRead: number; cacheWrite: number }
> = {
  'claude-opus-5-5': { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
  'claude-sonnet-5-5': { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
  'claude-haiku-5-5': { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 },
};

export function costUsd(usages: LlmUsage[]): number {
  let total = 0;
  for (const u of usages) {
    const price = Object.entries(PRICES).find(([model]) => u.model.startsWith(model))?.[1];
    if (!price) continue;
    total +=
      (u.input_tokens * price.input +
        u.output_tokens * price.output +
        u.cache_read_tokens * price.cacheRead +
        u.cache_write_tokens * price.cacheWrite) /
      1_000_000;
  }
  return Number(total.toFixed(6));
}

export const totalTokens = (usages: LlmUsage[]): number =>
  usages.reduce(
    (n, u) => n + u.input_tokens + u.output_tokens + u.cache_read_tokens + u.cache_write_tokens,
    0,
  );
