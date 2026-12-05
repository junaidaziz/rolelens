import { defineConfig, devices } from '@playwright/test';

/**
 * Browser tests for the journeys a reviewer would click through.
 *
 * They start their own API and web server on separate ports, in demo mode
 * (fake model and embeddings), so they need Postgres but no API keys and
 * never touch a dev server that may be running with real providers.
 * Build the API first: `pnpm --filter @rolelens/api build`.
 */
const API_PORT = 4010;
const WEB_PORT = 3110;
const DATABASE_URL =
  process.env.DATABASE_URL ?? 'postgresql://rolelens:rolelens@localhost:54329/rolelens';

export default defineConfig({
  testDir: './e2e',
  timeout: 60_000,
  expect: { timeout: 15_000 },
  fullyParallel: true,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: `http://localhost:${WEB_PORT}`,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'] }, testIgnore: /responsive\.spec\.ts/ },
    { name: 'phone', use: { ...devices['Pixel 7'] }, testMatch: /responsive\.spec\.ts/ },
  ],
  webServer: [
    {
      command: 'pnpm --filter @rolelens/api db:migrate && pnpm --filter @rolelens/api start',
      url: `http://localhost:${API_PORT}/api/v1/health/ready`,
      timeout: 60_000,
      reuseExistingServer: false,
      env: {
        DATABASE_URL,
        PORT: String(API_PORT),
        WEB_ORIGIN: `http://localhost:${WEB_PORT}`,
        LLM_PROVIDER: 'fake',
        EMBEDDING_PROVIDER: 'fake',
        STORAGE_DIR: './storage',
        LOG_LEVEL: 'warn',
        RATE_LIMIT_PER_MIN: '100000',
        RATE_LIMIT_CHAT_PER_MIN: '100000',
        RATE_LIMIT_UPLOAD_PER_MIN: '100000',
      },
    },
    {
      command: `pnpm exec next dev -p ${WEB_PORT}`,
      url: `http://localhost:${WEB_PORT}`,
      timeout: 120_000,
      reuseExistingServer: false,
      env: { NEXT_PUBLIC_API_URL: `http://localhost:${API_PORT}/api/v1` },
    },
  ],
});
