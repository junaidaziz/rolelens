import { execFileSync } from 'node:child_process';

/** Create the database if it is missing and apply every migration. */
export function ensureDatabase(url: string): void {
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
      throw new Error(`Cannot reach the database. Run "pnpm db:up" first.\n${text}`, {
        cause: err,
      });
    }
  }
  prisma(['migrate', 'deploy'], url);
}
