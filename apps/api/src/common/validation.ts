import type { ZodType } from 'zod';
import { AppError } from './app-error';

/** Validate untrusted input. A ZodError becomes a 400 in the exception filter. */
export function parseWith<T>(schema: ZodType<T>, value: unknown): T {
  return schema.parse(value);
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** Path ids that are not UUIDs can never match a row; answer 404, not 500. */
export function assertUuid(
  id: string,
  code: 'WORKSPACE_NOT_FOUND' | 'DOCUMENT_NOT_FOUND' | 'NOT_FOUND',
  what: string,
): void {
  if (!UUID.test(id)) throw new AppError(code, `${what} not found.`);
}
