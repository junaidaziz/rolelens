import { execFileSync } from 'node:child_process';
import { testEnv } from './helpers';

/**
 * Integration tests need a real Postgres with pgvector (vector and full-text
 * SQL cannot be mocked meaningfully). Locally that is `docker compose up -d db`;
 * in CI it is a service container. We create a separate `_test` database and
 * apply migrations once per run.
 */
export default function setup(): void {
  const url = testEnv().DATABASE_URL;
  const dbName = new URL(url).pathname.slice(1);
  const adminUrl = url.replace(`/${dbName}`, '/postgres');
  const prisma = (args: string[], databaseUrl: string, input?: string) =>
    execFileSync('pnpm', ['exec', 'prisma', ...args], {
      env: { ...process.env, DATABASE_URL: databaseUrl },
      input,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
  try {
    prisma(
      ['db', 'execute', '--stdin', '--url', adminUrl],
      adminUrl,
      `CREATE DATABASE "${dbName}";`,
    );
  } catch (err) {
    const text = String((err as { stderr?: Buffer }).stderr ?? err);
    if (!text.includes('already exists')) {
      throw new Error(`Cannot reach the test database. Run "pnpm db:up" first.\n${text}`, {
        cause: err,
      });
    }
  }
  prisma(['migrate', 'deploy'], url);
}
