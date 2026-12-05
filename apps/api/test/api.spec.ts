import request from 'supertest';
import { AppError } from '../src/common/app-error';
import { OUT_OF_SCOPE_REPLY, REFUSED_REPLY } from '../src/chat/chat.service';
import type { AnswerRequest } from '../src/llm/llm.gateway';
import { fixture } from './fixtures';
import { type TestContext, ask, createTestApp, resetDatabase, seedWorkspace } from './helpers';

// Generous: these wait on real sockets and can be slow on a busy machine.
const WAIT = { timeout: 15_000, interval: 50 };

const usage = {
  purpose: 'answer',
  model: 'scripted',
  input_tokens: 10,
  output_tokens: 5,
  cache_read_tokens: 0,
  cache_write_tokens: 0,
  latency_ms: 1,
};

describe('workspaces and documents API', () => {
  let ctx: TestContext;
  let wid: string;
  const url = () => `/api/v1/workspaces/${wid}/documents`;

  beforeAll(async () => {
    ctx = await createTestApp({ MAX_UPLOAD_MB: '1', MAX_JOBS_PER_WORKSPACE: '2' });
  });
  afterAll(() => ctx.close());
  beforeEach(async () => {
    await resetDatabase(ctx.prisma);
    wid = (await ctx.workspace()).id;
  });

  it('A-1 creates a workspace with a conversation', async () => {
    const res = await request(ctx.http).post('/api/v1/workspaces').expect(201);
    expect(res.body.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(res.body.conversation_id).toMatch(/^[0-9a-f-]{36}$/);
    const get = await request(ctx.http).get(`/api/v1/workspaces/${res.body.id}`).expect(200);
    expect(get.body).toMatchObject({
      id: res.body.id,
      documents: [],
      conversation_id: res.body.conversation_id,
    });
  });

  it('A-2 accepts a valid upload for background processing', async () => {
    const res = await request(ctx.http)
      .post(url())
      .field('kind', 'job')
      .attach('file', Buffer.from(fixture('job-strong.txt')), 'job.txt')
      .expect(202);
    expect(res.body).toMatchObject({
      kind: 'job',
      label: 'Job #1',
      status: 'queued',
      original_filename: 'job.txt',
    });
  });

  it('A-3 rejects a file over the size limit with 413', async () => {
    const big = Buffer.alloc(1024 * 1024 + 10, 'a');
    const res = await request(ctx.http)
      .post(url())
      .field('kind', 'resume')
      .attach('file', big, 'big.txt')
      .expect(413);
    expect(res.body.error).toMatchObject({ code: 'FILE_TOO_LARGE', retryable: false });
    expect(await ctx.prisma.document.count()).toBe(0);
  });

  it('A-4 rejects unsupported and disguised files with 415', async () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    for (const [name, data] of [
      ['cv.pdf', png],
      ['setup.exe', Buffer.from('MZ binary')],
      ['page.html', Buffer.from('<html></html>')],
    ] as const) {
      const res = await request(ctx.http)
        .post(url())
        .field('kind', 'resume')
        .attach('file', data, name)
        .expect(415);
      expect(res.body.error.code).toBe('UNSUPPORTED_FILE_TYPE');
    }
  });

  it('A-5 rejects pasted text that is too short or too long with 422', async () => {
    const short = await ctx.paste(wid, 'job', 'Too short.').expect(422);
    expect(short.body.error.code).toBe('TEXT_TOO_SHORT');
    const long = await ctx.paste(wid, 'job', 'word '.repeat(20_000)).expect(422);
    expect(long.body.error.code).toBe('TEXT_TOO_LONG');
  });

  it('A-6 rejects one job more than the limit with 409', async () => {
    await ctx.paste(wid, 'job', fixture('job-strong.txt')).expect(202);
    await ctx.paste(wid, 'job', fixture('job-partial.txt')).expect(202);
    const res = await ctx.paste(wid, 'job', fixture('job-poor.txt')).expect(409);
    expect(res.body.error.code).toBe('LIMIT_REACHED');
  });

  it('A-7 returns 404 with a request id for an unknown or malformed workspace id', async () => {
    for (const id of ['2b0f3c66-1111-4222-8333-444455556666', 'not-a-uuid']) {
      const res = await request(ctx.http).get(`/api/v1/workspaces/${id}/documents`).expect(404);
      expect(res.body.error.code).toBe('WORKSPACE_NOT_FOUND');
      expect(res.body.error.request_id).toBeTruthy();
    }
  });

  it('rejects an invalid kind and a missing body with 400 and field details', async () => {
    const res = await request(ctx.http)
      .post(url())
      .send({ kind: 'cover-letter', text: fixture('job-strong.txt') })
      .expect(400);
    expect(res.body.error).toMatchObject({ code: 'VALIDATION_ERROR' });
    expect(res.body.error.details[0].path).toBe('kind');
    await request(ctx.http).post(url()).send({}).expect(400);
  });

  it('A-23 answers malformed JSON with the error envelope', async () => {
    const res = await request(ctx.http)
      .post(url())
      .set('content-type', 'application/json')
      .send('{"kind": ')
      .expect(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
    expect(JSON.stringify(res.body)).not.toMatch(/SyntaxError|at JSON/);
  });

  it('A-24 a document id from another workspace is not found', async () => {
    const mine = await ctx.paste(wid, 'job', fixture('job-strong.txt'));
    const other = (await ctx.workspace()).id;
    for (const call of [
      request(ctx.http).get(`/api/v1/workspaces/${other}/documents/${mine.body.id}`),
      request(ctx.http).delete(`/api/v1/workspaces/${other}/documents/${mine.body.id}`),
      request(ctx.http).post(`/api/v1/workspaces/${other}/documents/${mine.body.id}/retry`),
    ]) {
      expect((await call.expect(404)).body.error.code).toBe('DOCUMENT_NOT_FOUND');
    }
    expect(await ctx.prisma.document.count({ where: { id: mine.body.id } })).toBe(1);
  });

  it('stores an uploaded file under a random key, never the user-supplied name', async () => {
    await request(ctx.http)
      .post(url())
      .field('kind', 'job')
      .attach('file', Buffer.from(fixture('job-strong.txt')), '../../etc/passwd.txt')
      .expect(202);
    const doc = await ctx.prisma.document.findFirst();
    expect(doc?.storageKey).toMatch(/^[0-9a-f-]{36}$/);
    expect(doc?.originalFilename).toBe('passwd.txt');
  });
});

describe('chat API', () => {
  let ctx: TestContext;
  let ws: Awaited<ReturnType<typeof seedWorkspace>>;

  beforeAll(async () => {
    ctx = await createTestApp();
  });
  afterAll(() => ctx.close());
  beforeEach(async () => {
    await resetDatabase(ctx.prisma);
    ctx.llm.reset();
    ctx.embeddings.reset();
    ws = await seedWorkspace(ctx);
    ctx.llm.reset(); // forget the calls made while seeding
    ctx.embeddings.reset();
  });

  const messages = () =>
    request(ctx.http)
      .get(`/api/v1/workspaces/${ws.id}/conversations/${ws.conversationId}`)
      .then((r) => r.body.messages);
  const lastTrace = async () => {
    const all = await messages();
    return (
      await request(ctx.http)
        .get(`/api/v1/workspaces/${ws.id}/messages/${all.at(-1).id}/trace`)
        .expect(200)
    ).body;
  };

  it('A-8 refuses to chat before any document is ready', async () => {
    const empty = await ctx.workspace();
    const res = await ask(ctx, empty.id, empty.conversationId, 'Am I a fit?');
    expect(res.status).toBe(409);
    expect(res.body.error).toMatchObject({ code: 'NOT_READY', retryable: true });

    await ctx.paste(empty.id, 'resume', fixture('resume-backend.txt')); // queued, not processed
    const processing = await ask(ctx, empty.id, empty.conversationId, 'Am I a fit?');
    expect(processing.body.error.message).toMatch(/still being processed/);
  });

  it('A-9 streams status, text and citations in order, then persists the answer and its trace', async () => {
    const res = await ask(ctx, ws.id, ws.conversationId, 'What skills am I missing for Job #1?');
    expect(res.status).toBe(200);
    const types = res.events.map((e) => e.type);
    expect(types.slice(0, 3)).toEqual(['status', 'status', 'status']);
    expect(res.events.slice(0, 3).map((e) => (e as { stage: string }).stage)).toEqual([
      'analyzing',
      'retrieving',
      'generating',
    ]);
    expect(types.at(-1)).toBe('done');
    expect(types).toContain('delta');
    expect(types).toContain('citation');
    expect(types.indexOf('citation')).toBeGreaterThan(types.indexOf('delta'));

    const [user, assistant] = await messages();
    expect(user).toMatchObject({ role: 'user', content: 'What skills am I missing for Job #1?' });
    expect(assistant).toMatchObject({ role: 'assistant', status: 'complete', content: res.text });
    expect(assistant.citations.length).toBeGreaterThan(0);
    expect(assistant.content).toContain('[1]');

    // Every citation points at real text in the cited document.
    for (const c of assistant.citations) {
      const doc = await ctx.prisma.document.findUnique({ where: { id: c.document_id } });
      expect(doc?.rawText?.slice(c.doc_start, c.doc_end)).toBe(c.quote);
    }
  });

  it('routes "Job #1" to that posting: other postings are not retrieved', async () => {
    await ask(ctx, ws.id, ws.conversationId, 'What skills am I missing for Job #1?');
    const trace = await lastTrace();
    expect(trace.query_analysis).toMatchObject({
      intent: 'gap',
      target_job_labels: ['Job #1'],
      fallback: false,
    });
    const labels = new Set(
      trace.retrieved
        .filter((r: { used: boolean }) => r.used)
        .map((r: { label: string }) => r.label),
    );
    expect(labels.has('Job #2')).toBe(false);
    expect(labels.has('Job #3')).toBe(false);
    expect(labels.has('Job #1')).toBe(true);
    // The targeted job's requirements are pinned in, whatever the wording of the question.
    const pinned = trace.retrieved.filter((r: { pinned?: boolean }) => r.pinned);
    expect(pinned.map((r: { section: string }) => r.section)).toEqual(
      expect.arrayContaining(['requirements', 'nice_to_have']),
    );
    const [call] = ctx.llm.callsFor('answer') as AnswerRequest[];
    expect(
      call?.documents.some((d) => d.text.includes('6+ years of backend engineering experience')),
    ).toBe(true);
  });

  it('A-21 records stages, usage, cost, models and prompt versions in the trace', async () => {
    await ask(ctx, ws.id, ws.conversationId, 'How does my experience align with Job #2?');
    const trace = await lastTrace();
    for (const stage of ['query_analysis', 'retrieval', 'generation', 'total'])
      expect(trace.timings_ms).toHaveProperty(stage);
    expect(trace.usage.map((u: { purpose: string }) => u.purpose)).toEqual([
      'query_analysis',
      'answer',
    ]);
    expect(trace.cost_usd).toBe(0);
    expect(trace.models).toEqual({ answer: 'claude-opus-5-5', utility: 'claude-haiku-5-5' });
    expect(trace.prompt_versions.chat).toBe('chat.system.v2');
    expect(trace.signals.total_tokens).toBeGreaterThan(0);
    expect(trace.request_id).toBeTruthy();
  });

  it('gives the model the requirement analysis and only the passages for this turn', async () => {
    await ask(ctx, ws.id, ws.conversationId, 'What skills am I missing for Job #1?');
    await ask(ctx, ws.id, ws.conversationId, 'And how should I prepare for the interview?');
    const [first, second] = ctx.llm.callsFor('answer') as AnswerRequest[];
    expect(first?.context).toContain('Requirement analysis:');
    expect(first?.context).toContain('Fit score:');
    expect(first?.history).toEqual([]);
    // U-P5: history carries the earlier question and answer text, never the earlier passages.
    expect(second?.history.map((h) => h.role)).toEqual(['user', 'assistant']);
    expect(second?.history[0]?.content).toBe('What skills am I missing for Job #1?');
    for (const doc of first?.documents ?? [])
      expect(second?.history[1]?.content).not.toContain(doc.text);
    // U-P2: the user's words arrive last, wrapped as a question.
    expect(
      second?.question.endsWith(
        '<question>\nAnd how should I prepare for the interview?\n</question>',
      ),
    ).toBe(true);
  });

  it('tells the model when the user names a job that does not exist', async () => {
    await ask(ctx, ws.id, ws.conversationId, 'Am I a fit for Job #7?');
    const [call] = ctx.llm.callsFor('answer') as AnswerRequest[];
    expect(call?.question).toContain(
      'Job #7, which does not exist. Available postings: Job #1, Job #2, Job #3.',
    );
  });

  it('uses the job open in the UI for "this role"', async () => {
    await ask(ctx, ws.id, ws.conversationId, 'What am I missing for this role?', {
      selected_job_id: ws.docs.job2,
    });
    expect((await lastTrace()).query_analysis.target_job_labels).toEqual(['Job #2']);
  });

  it('A-10/A-11 rejects empty and over-long questions with 400', async () => {
    for (const content of ['', '   ', 'x'.repeat(4001)]) {
      const res = await ask(ctx, ws.id, ws.conversationId, content);
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    }
    expect(await messages()).toEqual([]);
  });

  it('A-12 when the model fails before any text, the question is kept and the error is retryable', async () => {
    ctx.llm.failNext(
      'answer',
      new AppError('LLM_RATE_LIMITED', 'The AI service is busy. Please try again in a moment.'),
    );
    const res = await ask(ctx, ws.id, ws.conversationId, 'Am I a fit for Job #1?');
    const error = res.events.find((e) => e.type === 'error');
    expect(error).toMatchObject({ code: 'LLM_RATE_LIMITED', retryable: true });
    expect(res.events.at(-1)).toMatchObject({ type: 'done', status: 'error' });
    const [user, assistant] = await messages();
    expect(user.content).toBe('Am I a fit for Job #1?');
    expect(assistant).toMatchObject({ status: 'error', content: '' });

    // The failed turn is left out of the next prompt, and the lock was released.
    const retry = await ask(ctx, ws.id, ws.conversationId, 'Am I a fit for Job #1?');
    expect(retry.events.at(-1)).toMatchObject({ type: 'done', status: 'complete' });
    expect((ctx.llm.callsFor('answer').at(-1) as AnswerRequest).history).toEqual([]);
  });

  it('A-13 when the model fails mid-stream, the partial text is kept and an error event is sent', async () => {
    ctx.llm.scriptAnswer(async function* () {
      yield { type: 'text', text: 'You meet the TypeScript requirement' };
      throw new AppError(
        'LLM_UNAVAILABLE',
        'The AI service is temporarily unavailable. Please try again.',
      );
    });
    const res = await ask(ctx, ws.id, ws.conversationId, 'Am I a fit for Job #1?');
    expect(res.text).toBe('You meet the TypeScript requirement');
    expect(res.events.find((e) => e.type === 'error')).toMatchObject({
      code: 'LLM_UNAVAILABLE',
      retryable: true,
    });
    expect((await messages())[1]).toMatchObject({
      status: 'error',
      content: 'You meet the TypeScript requirement',
    });
    expect((await lastTrace()).signals.total_tokens).toBeGreaterThanOrEqual(0);
  });

  it('hides the details of an unexpected error from the client', async () => {
    ctx.llm.failNext('answer', new Error('connect ECONNREFUSED 10.0.0.5:443 key=sk-ant-secret'));
    const res = await ask(ctx, ws.id, ws.conversationId, 'Am I a fit?');
    const error = res.events.find((e) => e.type === 'error') as { code: string; message: string };
    expect(error.code).toBe('INTERNAL');
    expect(error.message).not.toMatch(/ECONNREFUSED|sk-ant/);
  });

  it('A-14 cancels the model call when the client disconnects, and keeps the partial answer', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => (release = r));
    let seenSignal: AbortSignal | undefined;
    ctx.llm.scriptAnswer(async function* (req) {
      seenSignal = req.signal;
      yield { type: 'text', text: 'Starting to answer' };
      await gate; // hold the stream open until the test has disconnected
      if (req.signal?.aborted) throw new AppError('LLM_TIMEOUT', 'The request was cancelled.');
      yield { type: 'done', stopReason: 'end_turn', usage };
    });

    // A real socket is needed to disconnect mid-stream. Supertest reuses a
    // server that is already listening; app.close() shuts it down.
    if (!ctx.http.listening) await new Promise<void>((r) => ctx.http.listen(0, r));
    const port = (ctx.http.address() as { port: number }).port;
    const controller = new AbortController();
    const response = await fetch(
      `http://127.0.0.1:${port}/api/v1/workspaces/${ws.id}/conversations/${ws.conversationId}/messages`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ content: 'Am I a fit for Job #1?' }),
        signal: controller.signal,
      },
    );
    const reader = (response.body as ReadableStream<Uint8Array>).getReader();
    expect(response.status).toBe(200);
    let received = '';
    while (!received.includes('Starting to answer')) {
      const { value, done } = await reader.read();
      if (done) throw new Error(`stream ended early: ${received}`);
      received += new TextDecoder().decode(value);
    }

    controller.abort(); // the user pressed Stop
    await vi.waitFor(() => expect(seenSignal?.aborted).toBe(true), WAIT);
    release();
    await vi.waitFor(
      async () =>
        expect((await messages())[1]).toMatchObject({
          status: 'partial',
          content: 'Starting to answer',
        }),
      WAIT,
    );

    // The conversation is usable again straight away.
    ctx.llm.scriptAnswer(null);
    expect((await ask(ctx, ws.id, ws.conversationId, 'Try again')).status).toBe(200);
  });

  it('A-15 answers an off-topic question with a redirect and never calls the answer model', async () => {
    const res = await ask(ctx, ws.id, ws.conversationId, "What's the weather in Lisbon today?");
    expect(res.text).toBe(OUT_OF_SCOPE_REPLY);
    expect(ctx.llm.callsFor('answer')).toHaveLength(0);
    expect(ctx.embeddings.calls).toBe(0);
    expect((await lastTrace()).signals.out_of_scope).toBe(true);
    expect((await messages())[1]).toMatchObject({ status: 'complete', citations: [] });
  });

  it('A-16 still answers when query analysis fails, using rules instead', async () => {
    ctx.llm.failNext('query_analysis', new AppError('LLM_TIMEOUT', 'slow'));
    const res = await ask(ctx, ws.id, ws.conversationId, 'What am I missing for Job #2?');
    expect(res.events.at(-1)).toMatchObject({ type: 'done', status: 'complete' });
    expect((await lastTrace()).query_analysis).toMatchObject({
      fallback: true,
      target_job_labels: ['Job #2'],
    });
  });

  it('still answers from the profiles when retrieval fails', async () => {
    ctx.embeddings.failNext(new AppError('EMBEDDING_ERROR', 'down'));
    const res = await ask(ctx, ws.id, ws.conversationId, 'Am I a fit for Job #1?');
    expect(res.events.at(-1)).toMatchObject({ type: 'done', status: 'complete' });
    expect((await lastTrace()).signals.retrieval_failed).toBe(true);
    const [call] = ctx.llm.callsFor('answer') as AnswerRequest[];
    expect(call?.documents).toEqual([]);
    expect(call?.question).toContain('No passages in the documents matched');
  });

  it('A-17 turns a model refusal into a neutral message marked refused', async () => {
    ctx.llm.scriptAnswer(async function* () {
      yield { type: 'done', stopReason: 'refusal', usage };
    });
    const res = await ask(ctx, ws.id, ws.conversationId, 'Am I a fit?');
    expect(res.text).toBe(REFUSED_REPLY);
    expect(res.events.at(-1)).toMatchObject({ type: 'done', status: 'refused' });
  });

  it('marks an answer cut off at the token limit as partial', async () => {
    ctx.llm.scriptAnswer(async function* () {
      yield { type: 'text', text: 'A long answer that was cut' };
      yield { type: 'done', stopReason: 'max_tokens', usage };
    });
    const res = await ask(ctx, ws.id, ws.conversationId, 'Tell me everything');
    expect(res.events.at(-1)).toMatchObject({ type: 'done', status: 'partial' });
    expect((await lastTrace()).signals.truncated).toBe(true);
  });

  it('U-G4 drops a citation that points at a passage that was never sent', async () => {
    ctx.llm.scriptAnswer(async function* () {
      yield { type: 'text', text: 'You have ten years of Rust.' };
      yield { type: 'citation', documentIndex: 99, quote: 'ten years of Rust', start: 0, end: 17 };
      yield { type: 'done', stopReason: 'end_turn', usage };
    });
    const res = await ask(ctx, ws.id, ws.conversationId, 'Am I a fit for Job #1?');
    expect(res.events.some((e) => e.type === 'citation')).toBe(false);
    expect(res.text).not.toContain('[1]');
    const trace = await lastTrace();
    expect(trace.signals).toMatchObject({
      citations: 0,
      citations_dropped: 1,
      uncited_answer: true,
    });
  });

  it('A-18 refuses a second question while an answer is still streaming', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => (release = r));
    ctx.llm.scriptAnswer(async function* () {
      await gate;
      yield { type: 'text', text: 'done' };
      yield { type: 'done', stopReason: 'end_turn', usage };
    });
    const first = ask(ctx, ws.id, ws.conversationId, 'First question');
    await vi.waitFor(() => expect(ctx.llm.callsFor('answer')).toHaveLength(1), WAIT);
    const second = await ask(ctx, ws.id, ws.conversationId, 'Second question');
    expect(second.status).toBe(409);
    expect(second.body.error.code).toBe('CONFLICT');
    release();
    expect((await first).events.at(-1)).toMatchObject({ type: 'done', status: 'complete' });
  });

  it('A-18b holds the one-answer rule across API instances and frees it when done', async () => {
    // Another instance is writing an answer: the lease is in the database, not in memory.
    await ctx.prisma.conversation.update({
      where: { id: ws.conversationId },
      data: { generatingUntil: new Date(Date.now() + 60_000) },
    });
    const blocked = await ask(ctx, ws.id, ws.conversationId, 'Blocked question');
    expect(blocked.status).toBe(409);

    // That instance died without releasing: once the lease expires we take over.
    await ctx.prisma.conversation.update({
      where: { id: ws.conversationId },
      data: { generatingUntil: new Date(Date.now() - 1_000) },
    });
    const taken = await ask(ctx, ws.id, ws.conversationId, 'Question after a crash');
    expect(taken.status).toBe(200);

    // A finished answer releases the lease, so the next question goes through.
    const after = await ctx.prisma.conversation.findUniqueOrThrow({
      where: { id: ws.conversationId },
    });
    expect(after.generatingUntil).toBeNull();
    expect((await ask(ctx, ws.id, ws.conversationId, 'Next question')).status).toBe(200);
  });

  it('summarises older turns once the history no longer fits, and reuses the summary', async () => {
    for (let i = 0; i < 8; i++)
      await ask(ctx, ws.id, ws.conversationId, `Question number ${i} about Job #1?`);
    const calls = ctx.llm.callsFor('answer') as AnswerRequest[];
    expect(calls.at(-1)?.history.length).toBeLessThanOrEqual(12);
    expect(calls.at(-1)?.question).toContain('<earlier_conversation_summary>');
    const conversation = await ctx.prisma.conversation.findUnique({
      where: { id: ws.conversationId },
    });
    expect(conversation?.summarizedThrough).toBeGreaterThan(0);
    // One summary call per turn that fell out of the window, not one per message.
    expect(ctx.llm.callsFor('summary').length).toBe(conversation?.summarizedThrough);
  });

  it('A-20 stores feedback and rejects invalid values', async () => {
    await ask(ctx, ws.id, ws.conversationId, 'Am I a fit for Job #1?');
    const id = (await messages())[1].id;
    const url = `/api/v1/workspaces/${ws.id}/messages/${id}/feedback`;
    await request(ctx.http).post(url).send({ value: 'up' }).expect(204);
    expect((await messages())[1].feedback).toBe('up');
    await request(ctx.http).post(url).send({ value: null }).expect(204);
    expect((await messages())[1].feedback).toBeNull();
    await request(ctx.http).post(url).send({ value: 'meh' }).expect(400);
  });

  it('does not expose messages, traces or conversations across workspaces', async () => {
    await ask(ctx, ws.id, ws.conversationId, 'Am I a fit for Job #1?');
    const id = (await messages())[1].id;
    const other = await ctx.workspace();
    await request(ctx.http).get(`/api/v1/workspaces/${other.id}/messages/${id}/trace`).expect(404);
    await request(ctx.http)
      .post(`/api/v1/workspaces/${other.id}/messages/${id}/feedback`)
      .send({ value: 'up' })
      .expect(404);
    await request(ctx.http)
      .get(`/api/v1/workspaces/${other.id}/conversations/${ws.conversationId}`)
      .expect(404);
    expect((await ask(ctx, other.id, ws.conversationId, 'hello')).status).toBe(404);
  });

  it('refuses to chat once the daily token budget is used up', async () => {
    const tight = await createTestApp({ DAILY_TOKEN_BUDGET: '1' });
    try {
      const seeded = await seedWorkspace(tight);
      expect(
        (await ask(tight, seeded.id, seeded.conversationId, 'First question about Job #1')).status,
      ).toBe(200);
      const second = await ask(tight, seeded.id, seeded.conversationId, 'Second question');
      expect(second.status).toBe(429);
      expect(second.body.error.code).toBe('BUDGET_EXCEEDED');
    } finally {
      await tight.close();
    }
  });
});

describe('rate limiting', () => {
  it('A-19b limits the routes that trigger paid model work', async () => {
    const ctx = await createTestApp({ RATE_LIMIT_UPLOAD_PER_MIN: '1' });
    try {
      const ws = await request(ctx.http).post('/api/v1/workspaces').expect(201);
      // Creating workspaces shares the write limit, so one more is refused.
      await request(ctx.http).post('/api/v1/workspaces').expect(429);
      await request(ctx.http)
        .post(`/api/v1/workspaces/${ws.body.id}/documents/samples`)
        .expect(202);
      const res = await request(ctx.http)
        .post(`/api/v1/workspaces/${ws.body.id}/documents/samples`)
        .expect(429);
      expect(res.body.error.code).toBe('RATE_LIMITED');
    } finally {
      await ctx.close();
    }
  });

  it('A-19 returns 429 with Retry-After once the chat limit is exceeded', async () => {
    const ctx = await createTestApp({ RATE_LIMIT_CHAT_PER_MIN: '2' });
    try {
      const ws = await seedWorkspace(ctx);
      expect((await ask(ctx, ws.id, ws.conversationId, 'One')).status).toBe(200);
      expect((await ask(ctx, ws.id, ws.conversationId, 'Two')).status).toBe(200);
      const res = await request(ctx.http)
        .post(`/api/v1/workspaces/${ws.id}/conversations/${ws.conversationId}/messages`)
        .send({ content: 'Three' })
        .expect(429);
      expect(res.body.error).toMatchObject({ code: 'RATE_LIMITED', retryable: true });
      expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
      // Health checks are exempt.
      await request(ctx.http).get('/api/v1/health/live').expect(200);
    } finally {
      await ctx.close();
    }
  });
});
