import {
  type ArgumentsHost,
  Catch,
  type ExceptionFilter,
  HttpException,
  Logger,
} from '@nestjs/common';
import { ERROR_CATALOG, type ErrorCode, type ErrorEnvelope } from '@rolelens/shared';
import type { Request, Response } from 'express';
import { ZodError } from 'zod';
import { AppError } from './app-error';

interface Normalised {
  status: number;
  code: ErrorCode;
  message: string;
  retryable: boolean;
  details?: unknown;
  retryAfterSeconds?: number;
}

const HTTP_STATUS_TO_CODE: Record<number, ErrorCode> = {
  400: 'VALIDATION_ERROR',
  404: 'NOT_FOUND',
  409: 'CONFLICT',
  413: 'FILE_TOO_LARGE',
  415: 'UNSUPPORTED_FILE_TYPE',
  429: 'RATE_LIMITED',
};

/** Pure mapping from "anything thrown" to our error shape. Unit tested. */
export function normaliseError(exception: unknown): Normalised {
  if (exception instanceof AppError) {
    return {
      status: exception.status,
      code: exception.code,
      message: exception.message,
      retryable: exception.retryable,
      details: exception.options.details,
      retryAfterSeconds: exception.options.retryAfterSeconds,
    };
  }
  if (exception instanceof ZodError) {
    return {
      status: 400,
      code: 'VALIDATION_ERROR',
      message: 'The request is not valid.',
      retryable: false,
      details: exception.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
    };
  }
  if (exception instanceof HttpException) {
    const status = exception.getStatus();
    const code = HTTP_STATUS_TO_CODE[status];
    if (code) {
      return { status, code, message: exception.message, retryable: ERROR_CATALOG[code].retryable };
    }
    if (status < 500) {
      return { status, code: 'VALIDATION_ERROR', message: exception.message, retryable: false };
    }
  }
  // Unknown: never leak internals to the client.
  return {
    status: 500,
    code: 'INTERNAL',
    message: 'Something went wrong on our side. Please try again.',
    retryable: false,
  };
}

@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger(AllExceptionsFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const req = http.getRequest<Request & { id?: string }>();
    const res = http.getResponse<Response>();
    const error = normaliseError(exception);
    const requestId = String(req.id ?? 'unknown');

    if (error.status >= 500) {
      this.logger.error({ err: exception, code: error.code }, 'request failed');
    } else {
      this.logger.warn({ code: error.code, status: error.status }, error.message);
    }

    // A streaming response has already sent its headers; the stream owner
    // reports the failure as an SSE `error` event instead.
    if (res.headersSent) return;

    if (error.retryAfterSeconds) res.setHeader('Retry-After', String(error.retryAfterSeconds));
    const body: ErrorEnvelope = {
      error: {
        code: error.code,
        message: error.message,
        retryable: error.retryable,
        request_id: requestId,
        ...(error.details === undefined ? {} : { details: error.details }),
      },
    };
    res.status(error.status).json(body);
  }
}
