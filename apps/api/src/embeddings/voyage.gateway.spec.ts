import { VoyageEmbeddingGateway } from './voyage.gateway';

const ok = (vectors: number[][]) =>
  new Response(
    JSON.stringify({ data: vectors.map((embedding, index) => ({ index, embedding })) }),
    { status: 200 },
  );
const status = (code: number) => new Response('{}', { status: code });

function gateway(responses: (() => Response | Promise<Response>)[]) {
  const fetchImpl = vi.fn(async () =>
    (responses.shift() as () => Response)(),
  ) as unknown as typeof fetch;
  // 3 dimensions and no waiting, so the tests are instant.
  return {
    gw: new VoyageEmbeddingGateway('key', 'voyage-test', 3, 'rerank-test', fetchImpl, 0, 0),
    fetchImpl,
  };
}

describe('VoyageEmbeddingGateway', () => {
  it('returns embeddings in input order and sends the input type', async () => {
    const { gw, fetchImpl } = gateway([
      () =>
        new Response(
          JSON.stringify({
            data: [
              { index: 1, embedding: [0, 1, 0] },
              { index: 0, embedding: [1, 0, 0] },
            ],
          }),
        ),
    ]);
    expect(await gw.embed(['a', 'b'], 'query')).toEqual([
      [1, 0, 0],
      [0, 1, 0],
    ]);
    const body = JSON.parse(
      (vi.mocked(fetchImpl).mock.calls[0]?.[1] as RequestInit).body as string,
    );
    expect(body).toMatchObject({ model: 'voyage-test', input_type: 'query', input: ['a', 'b'] });
  });

  it('retries a transient failure and then succeeds', async () => {
    const { gw, fetchImpl } = gateway([() => status(503), () => ok([[1, 2, 3]])]);
    expect(await gw.embed(['a'], 'document')).toEqual([[1, 2, 3]]);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('waits out a rate limit for background indexing (up to four attempts)', async () => {
    const { gw, fetchImpl } = gateway([
      () => status(429),
      () => status(429),
      () => status(429),
      () => ok([[1, 2, 3]]),
    ]);
    expect(await gw.embed(['a'], 'document')).toEqual([[1, 2, 3]]);
    expect(fetchImpl).toHaveBeenCalledTimes(4);
  });

  it('fails fast on a rate limit when a person is waiting on a search', async () => {
    const { gw, fetchImpl } = gateway([
      () => status(429),
      () => status(429),
      () => ok([[1, 2, 3]]),
    ]);
    await expect(gw.embed(['a'], 'query')).rejects.toMatchObject({
      code: 'EMBEDDING_ERROR',
      retryable: true,
    });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('waits out a rate limit for a query embedded by a background job', async () => {
    const { gw, fetchImpl } = gateway([
      () => status(429),
      () => status(429),
      () => ok([[1, 2, 3]]),
    ]);
    expect(await gw.embed(['a'], 'query', { background: true })).toEqual([[1, 2, 3]]);
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });

  it('does not retry a client error such as a bad API key', async () => {
    const { gw, fetchImpl } = gateway([() => status(401), () => ok([[1, 2, 3]])]);
    await expect(gw.embed(['a'], 'document')).rejects.toMatchObject({ code: 'EMBEDDING_ERROR' });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('retries a network error', async () => {
    const { gw } = gateway([
      () => {
        throw new TypeError('fetch failed');
      },
      () => ok([[1, 2, 3]]),
    ]);
    expect(await gw.embed(['a'], 'document')).toEqual([[1, 2, 3]]);
  });

  it('rejects a vector of the wrong size instead of storing it', async () => {
    const { gw } = gateway([() => ok([[1, 2]])]);
    await expect(gw.embed(['a'], 'document')).rejects.toThrow(/does not match EMBEDDING_DIM=3/);
  });

  it('rejects a malformed response', async () => {
    const { gw } = gateway([() => new Response(JSON.stringify({ nope: true }))]);
    await expect(gw.embed(['a'], 'document')).rejects.toMatchObject({ code: 'EMBEDDING_ERROR' });
  });

  it('maps rerank results and skips the call when there is nothing to rank', async () => {
    const { gw, fetchImpl } = gateway([
      () =>
        new Response(
          JSON.stringify({
            data: [
              { index: 1, relevance_score: 0.9 },
              { index: 0, relevance_score: 0.2 },
            ],
          }),
        ),
    ]);
    expect(await gw.rerank('q', [], 5)).toEqual([]);
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(await gw.rerank('q', ['a', 'b'], 2)).toEqual([
      { index: 1, score: 0.9 },
      { index: 0, score: 0.2 },
    ]);
  });
});
