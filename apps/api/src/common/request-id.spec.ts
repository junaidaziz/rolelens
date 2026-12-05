import type { IncomingMessage, ServerResponse } from 'node:http';
import { resolveRequestId } from './request-id';

function call(header?: string) {
  const setHeader = vi.fn();
  const req = {
    headers: header === undefined ? {} : { 'x-request-id': header },
  } as unknown as IncomingMessage;
  const id = resolveRequestId(req, { setHeader } as unknown as ServerResponse);
  return { id, setHeader };
}

describe('resolveRequestId', () => {
  it('mints a uuid when none is supplied and echoes it on the response', () => {
    const { id, setHeader } = call();
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    expect(setHeader).toHaveBeenCalledWith('x-request-id', id);
  });

  it('reuses a well-formed incoming id', () => {
    expect(call('trace-abc_123.x').id).toBe('trace-abc_123.x');
  });

  it('rejects ids that could be used for log injection', () => {
    expect(call('short').id).not.toBe('short');
    expect(call('bad id\nwith newline').id).toMatch(/^[0-9a-f-]{36}$/);
  });
});
