import { describe, expect, it, vi } from 'vitest';
import { json, sse } from '@/test/render';
import { ApiError, api, parseSseBlock, streamChat } from './api';
import { linkCitations, scoreTone } from './format';

describe('linkCitations', () => {
  it('turns known markers into links and leaves unknown ones alone', () => {
    expect(linkCitations('You know Kafka [1] and Go [3].', new Set([1]))).toBe(
      'You know Kafka[1](#cite-1) and Go [3].',
    );
  });
  it('does not touch text that only looks like a marker', () => {
    expect(linkCitations('array[0] and [note]', new Set([1]))).toBe('array[0] and [note]');
  });
});

describe('scoreTone', () => {
  it('maps a score to a tone with clear boundaries', () => {
    expect([
      scoreTone(100),
      scoreTone(70),
      scoreTone(69),
      scoreTone(40),
      scoreTone(39),
      scoreTone(0),
      scoreTone(null),
    ]).toEqual(['strong', 'strong', 'medium', 'medium', 'weak', 'weak', 'none']);
  });
});

describe('parseSseBlock', () => {
  it('parses a data line and ignores heartbeats and broken JSON', () => {
    expect(parseSseBlock('event: delta\ndata: {"type":"delta","text":"hi"}')).toEqual({
      type: 'delta',
      text: 'hi',
    });
    expect(parseSseBlock(': ping')).toBeNull();
    expect(parseSseBlock('data: {not json')).toBeNull();
  });
});

describe('api client', () => {
  it('turns an error envelope into an ApiError the UI can show', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        json(
          {
            error: {
              code: 'LIMIT_REACHED',
              message: 'Too many postings.',
              retryable: false,
              request_id: 'r1',
            },
          },
          409,
        ),
      ),
    );
    await expect(api.documents('w1')).rejects.toMatchObject({
      code: 'LIMIT_REACHED',
      message: 'Too many postings.',
      retryable: false,
      status: 409,
      requestId: 'r1',
    });
  });

  it('reports a network failure as retryable, with a plain message', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('Failed to fetch');
      }),
    );
    const error = await api.documents('w1').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ code: 'NETWORK', retryable: true });
  });

  it('survives a non-JSON error page from a proxy', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('<html>502</html>', { status: 502 })),
    );
    await expect(api.documents('w1')).rejects.toMatchObject({ code: 'INTERNAL', status: 502 });
  });
});

describe('streamChat', () => {
  const collect = async (response: Response) => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => response),
    );
    const out = [];
    for await (const e of streamChat('w', 'c', { content: 'q' }, new AbortController().signal))
      out.push(e);
    return out;
  };

  it('yields events in order, even when one is split across network chunks', async () => {
    const events = await collect(
      sse(
        [
          { type: 'status', stage: 'analyzing' },
          { type: 'delta', text: 'Hello' },
          { type: 'done', message_id: 'm', user_message_id: 'u', status: 'complete' },
        ],
        60,
      ),
    );
    expect(events.map((e) => e.type)).toEqual(['status', 'delta', 'done']);
  });

  it('throws the API error when the request is refused before streaming', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        json(
          {
            error: {
              code: 'NOT_READY',
              message: 'Still processing.',
              retryable: true,
              request_id: 'r',
            },
          },
          409,
        ),
      ),
    );
    const run = async () => {
      for await (const event of streamChat(
        'w',
        'c',
        { content: 'q' },
        new AbortController().signal,
      ))
        void event;
    };
    await expect(run()).rejects.toMatchObject({ code: 'NOT_READY', retryable: true });
  });

  it('ends quietly when the user stops the request', async () => {
    const controller = new AbortController();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw Object.assign(new Error('aborted'), { name: 'AbortError' });
      }),
    );
    controller.abort();
    const out = [];
    for await (const e of streamChat('w', 'c', { content: 'q' }, controller.signal)) out.push(e);
    expect(out).toEqual([]);
  });
});
