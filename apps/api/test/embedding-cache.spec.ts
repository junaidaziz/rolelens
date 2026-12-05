import { CachingEmbeddingGateway } from '../src/embeddings/caching.gateway';
import { FakeEmbeddingGateway } from '../src/embeddings/fake.gateway';
import { type TestContext, createTestApp } from './helpers';

describe('embedding cache', () => {
  let ctx: TestContext;
  let inner: FakeEmbeddingGateway;
  let cache: CachingEmbeddingGateway;

  beforeAll(async () => {
    ctx = await createTestApp();
  });
  afterAll(() => ctx.close());
  beforeEach(async () => {
    await ctx.prisma.$executeRawUnsafe('TRUNCATE embedding_cache');
    inner = new FakeEmbeddingGateway(1024);
    cache = new CachingEmbeddingGateway(inner, ctx.prisma);
  });

  it('embeds a text once and serves it from the cache afterwards', async () => {
    const first = await cache.embed(['PostgreSQL indexing', 'Kubernetes'], 'document');
    const second = await cache.embed(['PostgreSQL indexing', 'Kubernetes'], 'document');
    expect(inner.calls).toBe(1);
    expect(second[0]?.length).toBe(1024);
    second.forEach((v, i) =>
      v.forEach((x, j) => expect(x).toBeCloseTo(first[i]?.[j] as number, 5)),
    );
  });

  it('only sends the texts it has not seen, and keeps the input order', async () => {
    await cache.embed(['alpha'], 'document');
    const spy = vi.spyOn(inner, 'embed');
    const out = await cache.embed(['beta', 'alpha', 'beta'], 'document');
    expect(spy).toHaveBeenCalledWith(['beta'], 'document', undefined);
    expect(out).toHaveLength(3);
    expect(out[0]).toEqual(out[2]);
    expect(out[0]).not.toEqual(out[1]);
  });

  it('keeps document and query embeddings apart, and stores no text', async () => {
    await cache.embed(['same text'], 'document');
    await cache.embed(['same text'], 'query');
    expect(inner.calls).toBe(2);
    const rows = await ctx.prisma.$queryRaw<
      { key: string; model: string }[]
    >`SELECT key, model FROM embedding_cache`;
    expect(rows).toHaveLength(2);
    for (const row of rows) expect(row.key).toMatch(/^[0-9a-f]{64}$/);
  });

  it('falls through to the provider when the cache is unavailable', async () => {
    const broken = new CachingEmbeddingGateway(inner, {
      $queryRaw: () => Promise.reject(new Error('db down')),
      $executeRaw: () => Promise.reject(new Error('db down')),
    } as never);
    expect(await broken.embed(['still works'], 'query')).toHaveLength(1);
  });

  it('makes no provider call for an empty batch', async () => {
    expect(await cache.embed([], 'document')).toEqual([]);
    expect(inner.calls).toBe(0);
  });
});
