import request from 'supertest';
import { type TestContext, createTestApp } from './helpers';

describe('health and error envelope', () => {
  let ctx: TestContext;

  beforeAll(async () => {
    ctx = await createTestApp();
  });
  afterAll(async () => {
    await ctx.close();
  });

  it('A-22 liveness returns ok with a request id', async () => {
    const res = await request(ctx.http).get('/api/v1/health/live').expect(200);
    expect(res.body).toEqual({ status: 'ok' });
    expect(res.headers['x-request-id']).toBeTruthy();
  });

  it('A-22 readiness returns ok when the database answers', async () => {
    await request(ctx.http).get('/api/v1/health/ready').expect(200);
  });

  it('A-22 readiness returns 503 DB_UNAVAILABLE when the database is down', async () => {
    const spy = vi.spyOn(ctx.prisma, '$queryRaw').mockRejectedValueOnce(new Error('down'));
    const res = await request(ctx.http).get('/api/v1/health/ready').expect(503);
    expect(res.body.error).toMatchObject({ code: 'DB_UNAVAILABLE', retryable: true });
    spy.mockRestore();
  });

  it('A-23 unknown routes return the error envelope, not a stack trace', async () => {
    const res = await request(ctx.http)
      .get('/api/v1/nope')
      .set('x-request-id', 'client-trace-0001')
      .expect(404);
    expect(res.body.error).toMatchObject({ code: 'NOT_FOUND', request_id: 'client-trace-0001' });
    expect(JSON.stringify(res.body)).not.toMatch(/at .*\.ts/);
  });

  it('A-24 exposes Prometheus metrics with counts and timings, never content', async () => {
    const res = await request(ctx.http).get('/api/v1/metrics').expect(200);
    expect(res.headers['content-type']).toContain('text/plain');
    expect(res.text).toContain('# TYPE rolelens_answers_total counter');
    expect(res.text).toContain('rolelens_oldest_queued_job_seconds ');
  });

  it('A-24 hides metrics behind a bearer token when one is configured', async () => {
    const locked = await createTestApp({ METRICS_TOKEN: 'a-long-metrics-token' });
    try {
      await request(locked.http).get('/api/v1/metrics').expect(404);
      await request(locked.http)
        .get('/api/v1/metrics')
        .set('authorization', 'Bearer wrong-token-of-same-len')
        .expect(404);
      await request(locked.http)
        .get('/api/v1/metrics')
        .set('authorization', 'Bearer a-long-metrics-token')
        .expect(200);
    } finally {
      await locked.close();
    }
  });

  it('the pgvector extension and vector index exist after migrations', async () => {
    const rows = await ctx.prisma.$queryRaw<{ indexname: string }[]>`
      SELECT indexname FROM pg_indexes WHERE tablename = 'chunks'`;
    const names = rows.map((r) => r.indexname);
    expect(names).toContain('chunks_embedding_hnsw_idx');
    expect(names).toContain('chunks_tsv_gin_idx');
  });
});
