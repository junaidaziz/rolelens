import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    include: ['src/**/*.spec.ts', 'test/**/*.spec.ts'],
    testTimeout: 30_000,
    hookTimeout: 120_000,
    // Integration tests share one Postgres; run files one at a time.
    fileParallelism: false,
    globalSetup: ['test/global-setup.ts'],
    // `pnpm --filter @rolelens/api test:coverage`
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      exclude: ['**/*.spec.ts', 'src/main.ts'],
      reporter: ['text-summary', 'text'],
    },
  },
  // Nest relies on emitDecoratorMetadata, which esbuild does not emit.
  plugins: [swc.vite({ module: { type: 'es6' } })],
});
