import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { ENV } from '../src/config/config.module';
import { type Env, parseEnv } from '../src/config/env';
import { EMBEDDING_GATEWAY } from '../src/embeddings/embedding.gateway';
import type { FakeEmbeddingGateway } from '../src/embeddings/fake.gateway';
import { JobQueueService } from '../src/jobs/job-queue.service';
import type { FakeLlmGateway } from '../src/llm/fake.gateway';
import { LLM_GATEWAY } from '../src/llm/llm.gateway';
import { PrismaService } from '../src/prisma/prisma.service';

/** Tests never call paid providers: both gateways are forced to `fake`. */
export function testEnv(overrides: Record<string, string> = {}): Env {
  return parseEnv({
    DATABASE_URL:
      process.env.TEST_DATABASE_URL ??
      'postgresql://rolelens:rolelens@localhost:54329/rolelens_test',
    NODE_ENV: 'test',
    LLM_PROVIDER: 'fake',
    EMBEDDING_PROVIDER: 'fake',
    // Limits are tested on purpose in one place; everywhere else they stay out of the way.
    RATE_LIMIT_PER_MIN: '100000',
    RATE_LIMIT_CHAT_PER_MIN: '100000',
    RATE_LIMIT_UPLOAD_PER_MIN: '100000',
    STORAGE_DIR: mkdtempSync(join(tmpdir(), 'rolelens-test-')),
    ...overrides,
  });
}

export interface TestContext {
  app: INestApplication;
  http: ReturnType<INestApplication['getHttpServer']>;
  prisma: PrismaService;
  queue: JobQueueService;
  llm: FakeLlmGateway;
  embeddings: FakeEmbeddingGateway;
  env: Env;
  /** Create a workspace and return its id and conversation id. */
  workspace(): Promise<{ id: string; conversationId: string }>;
  /** Paste a fixture as a document. Does not run the queue. */
  paste(workspaceId: string, kind: 'resume' | 'job', text: string): request.Test;
  /** Run every queued background job to completion. */
  drain(): Promise<void>;
  close(): Promise<void>;
}

export async function createTestApp(overrides: Record<string, string> = {}): Promise<TestContext> {
  const env = testEnv(overrides);
  process.env.DATABASE_URL = env.DATABASE_URL;
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(ENV)
    .useValue(env)
    .compile();
  const app = moduleRef.createNestApplication({ logger: false });
  configureApp(app, env);
  await app.init();

  const prisma = app.get(PrismaService);
  const queue = app.get(JobQueueService);
  queue.backoffMs = 0;
  const http = app.getHttpServer();
  await resetDatabase(prisma);

  return {
    app,
    http,
    prisma,
    queue,
    env,
    llm: app.get<FakeLlmGateway>(LLM_GATEWAY),
    embeddings: app.get<FakeEmbeddingGateway>(EMBEDDING_GATEWAY),
    async workspace() {
      const res = await request(http).post('/api/v1/workspaces').expect(201);
      return { id: res.body.id as string, conversationId: res.body.conversation_id as string };
    },
    paste: (workspaceId, kind, text) =>
      request(http).post(`/api/v1/workspaces/${workspaceId}/documents`).send({ kind, text }),
    drain: () => queue.runUntilIdle(),
    close: () => app.close(),
  };
}

export async function resetDatabase(prisma: PrismaService): Promise<void> {
  await prisma.$executeRawUnsafe('TRUNCATE workspaces, jobs RESTART IDENTITY CASCADE');
}

/** A real, text-based PDF built in memory. */
export async function makePdf(text: string): Promise<Buffer> {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  let page = pdf.addPage([595, 842]);
  let y = 800;
  for (const line of text.split('\n')) {
    if (y < 40) {
      page = pdf.addPage([595, 842]);
      y = 800;
    }
    page.drawText(line, { x: 40, y, size: 9, font });
    y -= 12;
  }
  return Buffer.from(await pdf.save());
}

/** A PDF with pages but no text layer, like a scanned document. */
export async function makeScannedPdf(): Promise<Buffer> {
  const pdf = await PDFDocument.create();
  pdf.addPage([595, 842]).drawRectangle({ x: 50, y: 50, width: 400, height: 600 });
  return Buffer.from(await pdf.save());
}

export interface SseResult {
  status: number;
  events: import('@rolelens/shared').ChatEvent[];
  /** Concatenated `delta` text. */
  text: string;
  body: Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
}

/** POST a chat question and parse the server-sent events of the reply. */
export async function ask(
  ctx: TestContext,
  workspaceId: string,
  conversationId: string,
  content: string,
  extra: Record<string, unknown> = {},
): Promise<SseResult> {
  const res = await request(ctx.http)
    .post(`/api/v1/workspaces/${workspaceId}/conversations/${conversationId}/messages`)
    .send({ content, ...extra })
    .buffer(true)
    .parse((response, done) => {
      let data = '';
      response.setEncoding('utf8');
      response.on('data', (chunk: string) => (data += chunk));
      response.on('end', () => done(null, data));
    });
  const raw = String(res.body);
  if (!String(res.headers['content-type']).includes('text/event-stream')) {
    return { status: res.status, events: [], text: '', body: JSON.parse(raw || '{}') };
  }
  const events = raw
    .split('\n\n')
    .map((block) => block.split('\n').find((line) => line.startsWith('data: ')))
    .filter((line): line is string => Boolean(line))
    .map((line) => JSON.parse(line.slice(6)));
  const text = events
    .filter((e) => e.type === 'delta')
    .map((e) => e.text)
    .join('');
  return { status: res.status, events, text, body: {} };
}

/** A workspace with the sample resume and three jobs, fully processed. */
export async function seedWorkspace(ctx: TestContext): Promise<{
  id: string;
  conversationId: string;
  docs: Record<string, string>;
}> {
  const { fixture } = await import('./fixtures');
  const ws = await ctx.workspace();
  const docs: Record<string, string> = {};
  for (const [key, kind, file] of [
    ['resume', 'resume', 'resume-backend.txt'],
    ['job1', 'job', 'job-strong.txt'],
    ['job2', 'job', 'job-partial.txt'],
    ['job3', 'job', 'job-poor.txt'],
  ] as const) {
    docs[key] = (await ctx.paste(ws.id, kind, fixture(file))).body.id;
  }
  await ctx.drain();
  return { ...ws, docs };
}
