import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadEnv } from '../src/config/env';
import { ensureDatabase } from '../test/database';
import { type TestContext, createTestApp } from '../test/helpers';

export const dataset = JSON.parse(readFileSync(join(__dirname, 'dataset.json'), 'utf8')) as {
  documents: Record<string, { kind: 'resume' | 'job'; file: string }>;
  retrieval: {
    id: string;
    question: string;
    scope: string[];
    expect: { doc: string; contains: string }[];
  }[];
  answers: {
    id: string;
    question: string;
    must_mention?: string[];
    must_not_mention?: string[];
    expect_citations?: boolean;
    expect_not_found?: boolean;
    expect_out_of_scope?: boolean;
  }[];
};

/**
 * Boot the real application against its own database, with whichever
 * providers the .env file configures. Unlike the test suite, the eval is
 * meant to call real models.
 */
export async function createEvalApp(overrides: Record<string, string> = {}): Promise<TestContext> {
  const env = loadEnv();
  const url = env.DATABASE_URL.replace(/\/[^/]+$/, '/rolelens_eval');
  ensureDatabase(url);
  return createTestApp({
    DATABASE_URL: url,
    LLM_PROVIDER: env.LLM_PROVIDER,
    EMBEDDING_PROVIDER: env.EMBEDDING_PROVIDER,
    ANTHROPIC_API_KEY: env.ANTHROPIC_API_KEY ?? '',
    VOYAGE_API_KEY: env.VOYAGE_API_KEY ?? '',
    ANSWER_MODEL: env.ANSWER_MODEL,
    UTILITY_MODEL: env.UTILITY_MODEL,
    EMBEDDING_MODEL: env.EMBEDDING_MODEL,
    ...overrides,
  });
}

/** Ingest the named fixtures and return document ids by key. */
export async function ingest(
  ctx: TestContext,
  keys: string[],
): Promise<{ id: string; conversationId: string; docs: Record<string, string> }> {
  const ws = await ctx.workspace();
  const docs: Record<string, string> = {};
  for (const key of keys) {
    const spec = dataset.documents[key] as { kind: 'resume' | 'job'; file: string };
    const text = readFileSync(join(__dirname, '..', 'fixtures', spec.file), 'utf8');
    docs[key] = (await ctx.paste(ws.id, spec.kind, text)).body.id as string;
  }
  // A rate-limited provider can leave jobs waiting for their retry time.
  for (let i = 0; i < 40; i++) {
    await ctx.drain();
    const pending = await ctx.prisma.job.count({
      where: { status: { in: ['queued', 'running'] } },
    });
    if (pending === 0) break;
    await new Promise((r) => setTimeout(r, 5000));
  }
  const failed = await ctx.prisma.document.findMany({
    where: { workspaceId: ws.id, status: { not: 'ready' } },
  });
  if (failed.length)
    throw new Error(
      `Documents failed to ingest: ${failed.map((d) => `${d.label} ${d.errorCode}`).join(', ')}`,
    );
  return { ...ws, docs };
}

export function writeReport(name: string, markdown: string): string {
  const dir = join(__dirname, 'results');
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `${name}.md`);
  writeFileSync(path, markdown);
  console.error(`\n${markdown}\nSaved to ${path}`);
  return path;
}

export const pct = (n: number) => `${(n * 100).toFixed(0)}%`;
