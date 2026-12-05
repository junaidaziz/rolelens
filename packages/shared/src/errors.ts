/**
 * One error taxonomy for API and web. `retryable` tells the UI whether a
 * "Try again" button makes sense; `status` is the HTTP status the API uses.
 */
export const ERROR_CATALOG = {
  VALIDATION_ERROR: { status: 400, retryable: false },
  FILE_TOO_LARGE: { status: 413, retryable: false },
  UNSUPPORTED_FILE_TYPE: { status: 415, retryable: false },
  TEXT_TOO_SHORT: { status: 422, retryable: false },
  TEXT_TOO_LONG: { status: 422, retryable: false },
  LIMIT_REACHED: { status: 409, retryable: false },
  CONFLICT: { status: 409, retryable: false },
  NOT_FOUND: { status: 404, retryable: false },
  WORKSPACE_NOT_FOUND: { status: 404, retryable: false },
  DOCUMENT_NOT_FOUND: { status: 404, retryable: false },
  NOT_READY: { status: 409, retryable: true },
  RATE_LIMITED: { status: 429, retryable: true },
  BUDGET_EXCEEDED: { status: 429, retryable: false },
  LLM_RATE_LIMITED: { status: 503, retryable: true },
  LLM_UNAVAILABLE: { status: 503, retryable: true },
  LLM_TIMEOUT: { status: 504, retryable: true },
  LLM_REFUSED: { status: 200, retryable: false },
  LLM_TRUNCATED: { status: 200, retryable: true },
  LLM_BAD_OUTPUT: { status: 502, retryable: true },
  EMBEDDING_ERROR: { status: 503, retryable: true },
  DB_UNAVAILABLE: { status: 503, retryable: true },
  INTERNAL: { status: 500, retryable: false },
} as const;

export type ErrorCode = keyof typeof ERROR_CATALOG;

/** Reasons a document can end in `failed`. Stored on the document row. */
export const DOCUMENT_ERROR_CODES = [
  'PARSE_ERROR',
  'NO_TEXT',
  'ENCRYPTED',
  'TEXT_TOO_SHORT',
  'TEXT_TOO_LONG',
  'EMBEDDING_ERROR',
  'INTERNAL',
] as const;
export type DocumentErrorCode = (typeof DOCUMENT_ERROR_CODES)[number];

export interface ErrorEnvelope {
  error: {
    code: ErrorCode;
    message: string;
    retryable: boolean;
    request_id: string;
    details?: unknown;
  };
}
