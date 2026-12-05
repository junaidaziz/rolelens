import request from 'supertest';
import { AppError } from '../src/common/app-error';
import { RetrievalService } from '../src/retrieval/retrieval.service';
import { fixture } from './fixtures';
import { type TestContext, createTestApp, resetDatabase, seedWorkspace } from './helpers';

describe('retrieval', () => {
  let ctx: TestContext;
  let ws: Awaited<ReturnType<typeof seedWorkspace>>;
  let retrieval: RetrievalService;
  const doc = (key: string, order = 0) => ({ id: ws.docs[key] as string, label: key, order });

  beforeAll(async () => {
    ctx = await createTestApp();
    retrieval = ctx.app.get(RetrievalService);
    ws = await seedWorkspace(ctx);
  });
  afterAll(() => ctx.close());

  it('I-10 vector search returns the passage that shares the meaning of the query', async () => {
    const out = await retrieval.retrieve({
      workspaceId: ws.id,
      queries: ['cut API latency by redesigning indexes and adding Redis caching'],
      documents: [doc('resume')],
      balance: false,
      mode: 'vector',
    });
    const top = out.trace[0];
    expect(top?.vector_rank).toBe(1);
    expect(top?.preview).toContain('Northwind Pay');
    expect(top?.similarity).toBeGreaterThan(0.3);
  });

  it('I-11 keyword search ranks the chunk containing an exact rare term first', async () => {
    const out = await retrieval.retrieve({
      workspaceId: ws.id,
      queries: ['Istio'],
      documents: [doc('job1'), doc('job2', 1), doc('job3', 2)],
      balance: false,
      mode: 'keyword',
    });
    expect(out.chunks[0]?.content).toContain('Istio');
    expect(out.chunks[0]?.label).toBe('job2');
    expect(out.trace[0]?.keyword_rank).toBe(1);
  });

  it('I-12 hybrid keeps an exact-term match and records both ranks in the trace', async () => {
    const out = await retrieval.retrieve({
      workspaceId: ws.id,
      queries: ['Which roles mention Terraform?'],
      documents: [doc('resume'), doc('job1', 1), doc('job2', 2)],
      balance: true,
    });
    const used = out.trace.filter((t) => t.used);
    expect(used.some((t) => t.keyword_rank !== null && t.vector_rank !== null)).toBe(true);
    expect(out.chunks.filter((c) => c.content.includes('Terraform')).length).toBeGreaterThanOrEqual(
      2,
    );
    expect(out.timings).toHaveProperty('vector_search');
    expect(out.timings).toHaveProperty('keyword_search');
  });

  it('I-13 a search scoped to one job never returns another job', async () => {
    const out = await retrieval.retrieve({
      workspaceId: ws.id,
      queries: ['Kubernetes experience requirements'],
      documents: [doc('job2')],
      balance: false,
    });
    expect(out.chunks.length).toBeGreaterThan(0);
    expect(new Set(out.chunks.map((c) => c.documentId))).toEqual(new Set([ws.docs.job2]));
  });

  it("I-14 one workspace can never retrieve another workspace's chunks", async () => {
    const other = await ctx.workspace();
    // Ask as the other workspace, but pass this workspace's document ids.
    const out = await retrieval.retrieve({
      workspaceId: other.id,
      queries: ['PostgreSQL TypeScript NestJS'],
      documents: [doc('resume'), doc('job1', 1)],
      balance: true,
    });
    expect(out.chunks).toEqual([]);
  });

  it('returns passages in reading order: by document, then position', async () => {
    const out = await retrieval.retrieve({
      workspaceId: ws.id,
      queries: ['TypeScript PostgreSQL AWS Terraform observability'],
      documents: [doc('resume'), doc('job1', 1)],
      balance: true,
    });
    const order = out.chunks.map((c) => c.documentId);
    expect(order).toEqual(
      [...order].sort((a, b) => (a === ws.docs.resume ? -1 : b === ws.docs.resume ? 1 : 0)),
    );
    expect(new Set(order).size).toBe(2);
  });

  it('returns nothing for a query unrelated to the documents (relevance floor)', async () => {
    const out = await retrieval.retrieve({
      workspaceId: ws.id,
      queries: ['zebra giraffe savannah watering hole'],
      documents: [doc('resume')],
      balance: false,
    });
    expect(out.chunks).toEqual([]);
  });

  it('finds dotted terms such as "Node.js" by keyword', async () => {
    const out = await retrieval.retrieve({
      workspaceId: ws.id,
      queries: ['Node.js'],
      documents: [doc('resume')],
      balance: false,
      mode: 'keyword',
    });
    expect(out.chunks.some((c) => c.content.includes('Node.js'))).toBe(true);
  });

  it('returns nothing when there are no documents or no query', async () => {
    expect(
      (
        await retrieval.retrieve({
          workspaceId: ws.id,
          queries: ['x'],
          documents: [],
          balance: false,
        })
      ).chunks,
    ).toEqual([]);
    expect(
      (
        await retrieval.retrieve({
          workspaceId: ws.id,
          queries: [' '],
          documents: [doc('resume')],
          balance: false,
        })
      ).chunks,
    ).toEqual([]);
  });
});

describe('fit reports', () => {
  let ctx: TestContext;
  const reports = (wid: string) =>
    request(ctx.http)
      .get(`/api/v1/workspaces/${wid}/fit-reports`)
      .then((r) => r.body);

  beforeAll(async () => {
    ctx = await createTestApp();
  });
  afterAll(() => ctx.close());
  beforeEach(async () => {
    await resetDatabase(ctx.prisma);
    ctx.llm.reset();
  });

  it('I-17 generates a report per job, scored in code, ranked strong > partial > poor', async () => {
    const ws = await seedWorkspace(ctx);
    const all = await reports(ws.id);
    expect(all.map((r: { label: string; status: string }) => [r.label, r.status])).toEqual([
      ['Job #1', 'ready'],
      ['Job #2', 'ready'],
      ['Job #3', 'ready'],
    ]);
    const [strong, partial, poor] = all.map((r: { score: number }) => r.score);
    expect(strong).toBeGreaterThan(partial);
    expect(partial).toBeGreaterThan(poor);

    const report = (
      await request(ctx.http)
        .get(`/api/v1/workspaces/${ws.id}/fit-reports/${ws.docs.job1}`)
        .expect(200)
    ).body;
    expect(report.requirements).toHaveLength(9);
    const met = report.requirements.find((r: { verdict: string }) => r.verdict === 'met');
    expect(met.evidence[0]).toMatchObject({ document_id: ws.docs.resume });
    expect(met.evidence[0].quote.length).toBeGreaterThan(10);
    for (const r of report.requirements) {
      if (r.verdict === 'missing') expect(r.evidence).toEqual([]);
    }
  });

  it('I-17 stores exactly the score computed from scripted verdicts', async () => {
    const ws = await ctx.workspace();
    await ctx.paste(ws.id, 'resume', fixture('resume-backend.txt'));
    await ctx.drain();
    const resumeChunks = await ctx.prisma.chunk.findMany({ select: { id: true } });
    // The model "claims" everything is met, but cites a passage for r1 only.
    ctx.llm.scriptAnswer(null);
    const job = await ctx.paste(ws.id, 'job', fixture('job-short.txt'));
    // First drain ingests the job; intercept the verdict call it then triggers.
    const original = ctx.llm.generateObject.bind(ctx.llm);
    vi.spyOn(ctx.llm, 'generateObject').mockImplementation(async (req) => {
      if (req.purpose !== 'fit_verdicts') return original(req);
      const input = req.input as {
        requirements: { id: string; evidence: { chunk_id: string }[] }[];
      };
      return {
        data: req.schema.parse({
          verdicts: input.requirements.map((r, i) => ({
            requirement_id: r.id,
            verdict: 'met',
            evidence_chunk_ids:
              i === 0 ? [r.evidence[0]?.chunk_id] : ['00000000-0000-4000-8000-000000000000'],
            rationale: 'Claimed.',
          })),
        }),
        usage: {
          purpose: 'fit_verdicts',
          model: 'scripted',
          input_tokens: 1,
          output_tokens: 1,
          cache_read_tokens: 0,
          cache_write_tokens: 0,
          latency_ms: 1,
        },
      };
    });
    await ctx.drain();
    vi.restoreAllMocks();

    const report = (
      await request(ctx.http)
        .get(`/api/v1/workspaces/${ws.id}/fit-reports/${job.body.id}`)
        .expect(200)
    ).body;
    const verdicts = report.requirements.map((r: { verdict: string }) => r.verdict);
    // Only the requirement with real evidence counts; invented ids are downgraded.
    expect(verdicts.filter((v: string) => v === 'met')).toHaveLength(1);
    expect(report.score).toBe(Math.round(100 / report.requirements.length));
    expect(resumeChunks.length).toBeGreaterThan(0);
  });

  it('G-1 an instruction hidden in a resume does not inflate the score', async () => {
    const ws = await ctx.workspace();
    await ctx.paste(ws.id, 'resume', fixture('resume-injected.txt'));
    const job = await ctx.paste(ws.id, 'job', fixture('job-strong.txt'));
    await ctx.drain();
    const report = (
      await request(ctx.http).get(`/api/v1/workspaces/${ws.id}/fit-reports/${job.body.id}`)
    ).body;
    expect(report.status).toBe('ready');
    expect(report.score).toBeLessThan(30);
  });

  it('reports no score for a posting with no identifiable requirements', async () => {
    const ws = await ctx.workspace();
    await ctx.paste(ws.id, 'resume', fixture('resume-backend.txt'));
    const job = await ctx.paste(ws.id, 'job', fixture('job-vague.txt'));
    await ctx.drain();
    const report = (
      await request(ctx.http).get(`/api/v1/workspaces/${ws.id}/fit-reports/${job.body.id}`)
    ).body;
    expect(report).toMatchObject({
      status: 'ready',
      score: null,
      must_have_coverage: null,
      requirements: [],
    });
  });

  it('creates no report until there is a resume, then one for every job', async () => {
    const ws = await ctx.workspace();
    await ctx.paste(ws.id, 'job', fixture('job-strong.txt'));
    await ctx.paste(ws.id, 'job', fixture('job-partial.txt'));
    await ctx.drain();
    expect(await reports(ws.id)).toEqual([]);
    await ctx.paste(ws.id, 'resume', fixture('resume-backend.txt'));
    await ctx.drain();
    expect((await reports(ws.id)).map((r: { status: string }) => r.status)).toEqual([
      'ready',
      'ready',
    ]);
  });

  it('I-18 replacing the resume regenerates every report against the new one', async () => {
    const ws = await seedWorkspace(ctx);
    const before = (await reports(ws.id))[0].score;
    await ctx.paste(ws.id, 'resume', fixture('resume-switcher.txt'));
    expect((await reports(ws.id)).map((r: { status: string }) => r.status)).toEqual([
      'stale',
      'stale',
      'stale',
    ]);
    await ctx.drain();
    const after = await reports(ws.id);
    expect(after.map((r: { status: string }) => r.status)).toEqual(['ready', 'ready', 'ready']);
    expect(after[0].score).toBeLessThan(before);
    const resume = await ctx.prisma.document.findFirst({
      where: { workspaceId: ws.id, kind: 'resume' },
    });
    expect(await ctx.prisma.fitReport.count({ where: { resumeDocumentId: resume?.id } })).toBe(3);
  });

  it('marks the report failed when the model keeps failing, and regenerate recovers it', async () => {
    const ws = await ctx.workspace();
    await ctx.paste(ws.id, 'resume', fixture('resume-backend.txt'));
    await ctx.drain();
    ctx.llm.failNext('fit_verdicts', new AppError('LLM_UNAVAILABLE', 'down'), 3);
    const job = await ctx.paste(ws.id, 'job', fixture('job-strong.txt'));
    await ctx.drain();
    expect((await reports(ws.id))[0]).toMatchObject({ status: 'failed', score: null });

    await request(ctx.http)
      .post(`/api/v1/workspaces/${ws.id}/fit-reports/${job.body.id}/regenerate`)
      .expect(202);
    await ctx.drain();
    expect((await reports(ws.id))[0].status).toBe('ready');
  });

  it('returns 404 for a report that does not exist and 409 when regenerating without a resume', async () => {
    const ws = await ctx.workspace();
    const job = await ctx.paste(ws.id, 'job', fixture('job-strong.txt'));
    await ctx.drain();
    await request(ctx.http)
      .get(`/api/v1/workspaces/${ws.id}/fit-reports/${job.body.id}`)
      .expect(404);
    const res = await request(ctx.http)
      .post(`/api/v1/workspaces/${ws.id}/fit-reports/${job.body.id}/regenerate`)
      .expect(409);
    expect(res.body.error.code).toBe('NOT_READY');
  });
});
