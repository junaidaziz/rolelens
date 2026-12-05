import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

// The evaluation is not a test: it calls real providers and costs money.
// Run it on purpose with `pnpm eval`.
export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    include: ['eval/**/*.eval.ts'],
    testTimeout: 30 * 60_000,
    hookTimeout: 30 * 60_000,
    fileParallelism: false,
  },
  plugins: [swc.vite({ module: { type: 'es6' } })],
});
