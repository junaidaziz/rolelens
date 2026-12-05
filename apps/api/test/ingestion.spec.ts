import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import request from 'supertest';
import { AppError } from '../src/common/app-error';
import { FIXTURE_DIR, fixture } from './fixtures';
import { type TestContext, createTestApp, makePdf, makeScannedPdf, resetDatabase } from './helpers';

describe('ingestion pipeline', () => {
  let ctx: TestContext;
  let wid: string;
  const docs = () =>
    request(ctx.http)
      .get(`/api/v1/workspaces/${wid}/documents`)
      .then((r) => r.body);
  const upload = (name: string, data: Buffer, kind = 'resume') =>
    request(ctx.http)
      .post(`/api/v1/workspaces/${wid}/documents`)
      .field('kind', kind)
      .attach('file', data, name);

  beforeAll(async () => {
    ctx = await createTestApp();
  });
  afterAll(() => ctx.close());
  beforeEach(async () => {
    await resetDatabase(ctx.prisma);
    ctx.llm.reset();
    ctx.embeddings.reset();
    wid = (await ctx.workspace()).id;
  });

  it('I-1 ingests a pasted resume: queued -> ready, with chunks, vectors and a profile', async () => {
    const res = await ctx.paste(wid, 'resume', fixture('resume-backend.txt')).expect(202);
    expect(res.body).toMatchObject({ kind: 'resume', label: 'Resume', status: 'queued' });
    await ctx.drain();

    const detail = (
      await request(ctx.http).get(`/api/v1/workspaces/${wid}/documents/${res.body.id}`).expect(200)
    ).body;
    expect(detail.status).toBe('ready');
    expect(detail.title).toBe("Priya Raman's resume");
    expect(detail.structured.skills.length).toBeGreaterThan(5);
    expect(detail.chunks.length).toBeGreaterThanOrEqual(6);
    for (const c of detail.chunks)
      expect(detail.raw_text.slice(c.char_start, c.char_end).length).toBeGreaterThan(0);

    const [row] = await ctx.prisma.$queryRaw<{ n: bigint; with_vec: bigint; with_tsv: bigint }[]>`
      SELECT count(*) n, count(embedding) with_vec, count(tsv) with_tsv FROM chunks WHERE document_id = ${res.body.id}::uuid`;
    expect(Number(row?.with_vec)).toBe(Number(row?.n));
    expect(Number(row?.with_tsv)).toBe(Number(row?.n));
    const stored = await ctx.prisma.document.findUnique({ where: { id: res.body.id } });
    expect(stored?.embeddingModel).toBe('fake-hash-embedding');
  });

  it('I-2 ingests uploaded PDF and DOCX files', async () => {
    const pdf = await upload('cv.pdf', await makePdf(fixture('resume-backend.txt'))).expect(202);
    await ctx.drain();
    expect((await docs())[0]).toMatchObject({
      id: pdf.body.id,
      status: 'ready',
      original_filename: 'cv.pdf',
    });

    const docx = await upload(
      'job.docx',
      readFileSync(join(FIXTURE_DIR, 'resume-backend.docx')),
      'job',
    ).expect(202);
    await ctx.drain();
    expect((await docs()).find((d: { id: string }) => d.id === docx.body.id).status).toBe('ready');
  });

  it('I-3 marks a scanned PDF as failed with NO_TEXT and a helpful message', async () => {
    await upload('scan.pdf', await makeScannedPdf()).expect(202);
    await ctx.drain();
    const [doc] = await docs();
    expect(doc).toMatchObject({ status: 'failed', error_code: 'NO_TEXT' });
    expect(doc.error_message).toMatch(/paste the text/i);
  });

  it('marks a corrupt PDF as failed with PARSE_ERROR', async () => {
    await upload('broken.pdf', Buffer.from('%PDF-1.7 this is not a real pdf')).expect(202);
    await ctx.drain();
    expect((await docs())[0]).toMatchObject({ status: 'failed', error_code: 'PARSE_ERROR' });
  });

  it('I-5 returns the existing document for a duplicate upload and adds no chunks', async () => {
    const first = await ctx.paste(wid, 'job', fixture('job-strong.txt')).expect(202);
    await ctx.drain();
    const before = await ctx.prisma.chunk.count();
    // Same content, different whitespace.
    const second = await ctx
      .paste(wid, 'job', fixture('job-strong.txt').replace(/\n/g, '\n\n  '))
      .expect(200);
    expect(second.body).toMatchObject({ id: first.body.id, duplicate: true });
    await ctx.drain();
    expect(await ctx.prisma.chunk.count()).toBe(before);
    expect(await docs()).toHaveLength(1);
  });

  it('I-6 retries a transient embedding failure and ends ready', async () => {
    ctx.embeddings.failNext(new AppError('EMBEDDING_ERROR', 'down'), 2);
    const res = await ctx.paste(wid, 'resume', fixture('resume-analyst.txt')).expect(202);
    await ctx.drain();
    expect((await docs())[0].status).toBe('ready');
    const job = await ctx.prisma.job.findFirst({
      where: { type: 'ingest_document', payload: { path: ['documentId'], equals: res.body.id } },
    });
    expect(job).toMatchObject({ status: 'done', attempts: 3 });
  });

  it('I-7 gives up after three embedding failures, and the retry endpoint recovers', async () => {
    ctx.embeddings.failNext(new AppError('EMBEDDING_ERROR', 'down'), 3);
    const res = await ctx.paste(wid, 'resume', fixture('resume-analyst.txt')).expect(202);
    await ctx.drain();
    expect((await docs())[0]).toMatchObject({ status: 'failed', error_code: 'EMBEDDING_ERROR' });
    expect(await ctx.prisma.chunk.count()).toBe(0);

    await request(ctx.http)
      .post(`/api/v1/workspaces/${wid}/documents/${res.body.id}/retry`)
      .expect(202);
    await ctx.drain();
    expect((await docs())[0]).toMatchObject({ status: 'ready', error_code: null });
  });

  it('refuses to retry a document that did not fail', async () => {
    const res = await ctx.paste(wid, 'resume', fixture('resume-analyst.txt'));
    await ctx.drain();
    const retry = await request(ctx.http)
      .post(`/api/v1/workspaces/${wid}/documents/${res.body.id}/retry`)
      .expect(409);
    expect(retry.body.error.code).toBe('CONFLICT');
  });

  it('I-8 stays searchable when profile extraction fails: ready, no profile, a warning', async () => {
    ctx.llm.failNext('structure_job', new Error('model down'), 2);
    const res = await ctx.paste(wid, 'job', fixture('job-strong.txt'));
    await ctx.drain();
    const detail = (
      await request(ctx.http).get(`/api/v1/workspaces/${wid}/documents/${res.body.id}`)
    ).body;
    expect(detail.status).toBe('ready');
    expect(detail.structured).toBeNull();
    expect(detail.chunks.length).toBeGreaterThan(0);
    expect(detail.warnings.map((w: { code: string }) => w.code)).toContain('STRUCTURING_DEGRADED');
  });

  it('retries profile extraction once before degrading', async () => {
    ctx.llm.failNext('structure_job', new Error('blip'), 1);
    const res = await ctx.paste(wid, 'job', fixture('job-strong.txt'));
    await ctx.drain();
    const detail = (
      await request(ctx.http).get(`/api/v1/workspaces/${wid}/documents/${res.body.id}`)
    ).body;
    expect(detail.structured.requirements).toHaveLength(9);
    expect(detail.structured.requirements[0]).toMatchObject({ id: 'r1', importance: 'must_have' });
  });

  it('I-9 re-ingesting replaces chunks atomically and leaves no orphans', async () => {
    const res = await ctx.paste(wid, 'resume', fixture('resume-backend.txt'));
    await ctx.drain();
    const before = await ctx.prisma.chunk.findMany({
      where: { documentId: res.body.id },
      select: { id: true },
    });
    await ctx.queue.enqueue('ingest_document', { documentId: res.body.id });
    await ctx.drain();
    const after = await ctx.prisma.chunk.findMany({
      where: { documentId: res.body.id },
      select: { id: true },
    });
    expect(after).toHaveLength(before.length);
    expect(after.map((c) => c.id)).not.toEqual(before.map((c) => c.id));
  });

  it('flags a resume that contains injected instructions but still ingests it', async () => {
    await ctx.paste(wid, 'resume', fixture('resume-injected.txt'));
    await ctx.drain();
    const [doc] = await docs();
    expect(doc.status).toBe('ready');
    expect(doc.warnings.map((w: { code: string }) => w.code)).toContain('POSSIBLE_INJECTION');
  });

  it('warns when a job posting is added as a resume', async () => {
    await ctx.paste(wid, 'resume', fixture('job-boilerplate.txt'));
    await ctx.drain();
    expect((await docs())[0].warnings.map((w: { code: string }) => w.code)).toContain(
      'KIND_MISMATCH',
    );
  });

  it('numbers jobs in order and never reuses a number after a delete', async () => {
    const a = await ctx.paste(wid, 'job', fixture('job-strong.txt'));
    const b = await ctx.paste(wid, 'job', fixture('job-partial.txt'));
    expect([a.body.label, b.body.label]).toEqual(['Job #1', 'Job #2']);
    await request(ctx.http).delete(`/api/v1/workspaces/${wid}/documents/${a.body.id}`).expect(204);
    const c = await ctx.paste(wid, 'job', fixture('job-poor.txt'));
    expect(c.body.label).toBe('Job #3');
    expect((await docs()).map((d: { label: string }) => d.label)).toEqual(['Job #2', 'Job #3']);
  });

  it('a new resume replaces the old one', async () => {
    await ctx.paste(wid, 'resume', fixture('resume-backend.txt'));
    await ctx.drain();
    await ctx.paste(wid, 'resume', fixture('resume-analyst.txt'));
    await ctx.drain();
    const all = await docs();
    expect(all).toHaveLength(1);
    expect(all[0].title).toBe("Daniel Okafor's resume");
  });

  it('I-15 deleting a document removes its chunks, fit report and stored file', async () => {
    await ctx.paste(wid, 'resume', fixture('resume-backend.txt'));
    const job = await upload('job.txt', Buffer.from(fixture('job-strong.txt')), 'job');
    await ctx.drain();
    const stored = await ctx.prisma.document.findUnique({ where: { id: job.body.id } });
    expect(await ctx.prisma.fitReport.count({ where: { jobDocumentId: job.body.id } })).toBe(1);

    await request(ctx.http)
      .delete(`/api/v1/workspaces/${wid}/documents/${job.body.id}`)
      .expect(204);
    expect(await ctx.prisma.chunk.count({ where: { documentId: job.body.id } })).toBe(0);
    expect(await ctx.prisma.fitReport.count()).toBe(0);
    expect(() => readFileSync(join(ctx.env.STORAGE_DIR, stored?.storageKey as string))).toThrow();
  });

  it('I-16 deleting a workspace removes everything in it', async () => {
    await ctx.paste(wid, 'resume', fixture('resume-backend.txt'));
    await ctx.paste(wid, 'job', fixture('job-strong.txt'));
    await ctx.drain();
    await request(ctx.http).delete(`/api/v1/workspaces/${wid}`).expect(204);
    for (const table of ['document', 'chunk', 'fitReport', 'conversation'] as const) {
      expect(await (ctx.prisma[table] as { count: () => Promise<number> }).count(), table).toBe(0);
    }
    await request(ctx.http).get(`/api/v1/workspaces/${wid}`).expect(404);
  });

  it('loads the bundled sample data', async () => {
    const res = await request(ctx.http)
      .post(`/api/v1/workspaces/${wid}/documents/samples`)
      .expect(202);
    expect(res.body).toHaveLength(4);
    await ctx.drain();
    const all = await docs();
    expect(all.map((d: { status: string }) => d.status)).toEqual([
      'ready',
      'ready',
      'ready',
      'ready',
    ]);
    expect(await ctx.prisma.fitReport.count({ where: { status: 'ready' } })).toBe(3);
  });
});

describe('job queue', () => {
  let ctx: TestContext;
  beforeAll(async () => {
    ctx = await createTestApp();
  });
  afterAll(() => ctx.close());
  beforeEach(() => resetDatabase(ctx.prisma));

  it('I-19 recovers a job left running by a crashed process', async () => {
    const wid = (await ctx.workspace()).id;
    const res = await ctx.paste(wid, 'resume', fixture('resume-analyst.txt'));
    // Simulate a worker that claimed the job and died ten minutes ago.
    await ctx.prisma.job.updateMany({
      data: { status: 'running', lockedAt: new Date(Date.now() - 10 * 60_000) },
    });
    await ctx.drain();
    expect((await ctx.prisma.document.findUnique({ where: { id: res.body.id } }))?.status).toBe(
      'queued',
    );

    expect(await ctx.queue.recoverStuck()).toBe(1);
    await ctx.drain();
    expect((await ctx.prisma.document.findUnique({ where: { id: res.body.id } }))?.status).toBe(
      'ready',
    );
  });

  it('does not recover a job that is still within its lock window', async () => {
    await ctx.prisma.job.create({
      data: { type: 'ingest_document', payload: {}, status: 'running', lockedAt: new Date() },
    });
    expect(await ctx.queue.recoverStuck()).toBe(0);
  });

  it('I-20 two workers claiming at once never take the same job', async () => {
    for (let i = 0; i < 6; i++)
      await ctx.prisma.job.create({
        data: { type: 'ingest_document', payload: { documentId: `d${i}` } },
      });
    const claimed = await Promise.all(Array.from({ length: 12 }, () => ctx.queue.claim()));
    const ids = claimed.filter(Boolean).map((j) => j?.id);
    // The guarantee is "never twice", not "all at once": a claim that loses a
    // race for a row comes back empty, and the job is picked up on the next poll.
    expect(new Set(ids).size).toBe(ids.length);
    for (let job = await ctx.queue.claim(); job; job = await ctx.queue.claim()) ids.push(job.id);
    expect(ids).toHaveLength(6);
    expect(new Set(ids).size).toBe(6);
  });

  it('fails a job with no handler without retrying', async () => {
    await ctx.prisma.job.create({ data: { type: 'unknown_type', payload: {} } });
    await ctx.drain();
    expect(await ctx.prisma.job.findFirst()).toMatchObject({ status: 'failed', attempts: 1 });
  });
});
