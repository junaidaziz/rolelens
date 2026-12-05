import { ERROR_CATALOG, type ErrorCode } from '@rolelens/shared';

/**
 * The only error type application code should throw. `message` is shown to
 * the user, so it must be safe and helpful; put internals in `cause`.
 */
export class AppError extends Error {
  readonly status: number;
  readonly retryable: boolean;

  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly options: { details?: unknown; cause?: unknown; retryAfterSeconds?: number } = {},
  ) {
    super(message, { cause: options.cause });
    this.name = 'AppError';
    this.status = ERROR_CATALOG[code].status;
    this.retryable = ERROR_CATALOG[code].retryable;
  }
}
