import {
  BadRequestException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { z } from 'zod';
import { normaliseError } from './all-exceptions.filter';
import { AppError } from './app-error';

describe('normaliseError', () => {
  it('passes AppError through with catalogue status and retryable flag', () => {
    const e = normaliseError(new AppError('LLM_RATE_LIMITED', 'Busy', { retryAfterSeconds: 5 }));
    expect(e).toMatchObject({
      status: 503,
      code: 'LLM_RATE_LIMITED',
      retryable: true,
      retryAfterSeconds: 5,
    });
  });

  it('maps ZodError to VALIDATION_ERROR with field paths', () => {
    const result = z.object({ kind: z.enum(['resume', 'job']) }).safeParse({ kind: 'x' });
    const e = normaliseError(result.error);
    expect(e.status).toBe(400);
    expect(e.code).toBe('VALIDATION_ERROR');
    expect(e.details).toEqual([expect.objectContaining({ path: 'kind' })]);
  });

  it('maps framework 4xx exceptions to stable codes', () => {
    expect(normaliseError(new NotFoundException('Cannot GET /nope')).code).toBe('NOT_FOUND');
    expect(normaliseError(new BadRequestException('bad json')).code).toBe('VALIDATION_ERROR');
  });

  it('hides the details of unknown errors and framework 5xx', () => {
    for (const thrown of [
      new Error('password=hunter2'),
      'boom',
      new ServiceUnavailableException('db dsn'),
    ]) {
      const e = normaliseError(thrown);
      expect(e).toMatchObject({ status: 500, code: 'INTERNAL', retryable: false });
      expect(e.message).not.toMatch(/hunter2|dsn|boom/);
    }
  });
});
