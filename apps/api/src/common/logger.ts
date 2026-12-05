import type { Params } from 'nestjs-pino';
import type { Env } from '../config/env';
import { resolveRequestId } from './request-id';

/**
 * Structured JSON logs. Privacy rule: we log ids, sizes and counts, never
 * document text, questions or answers. Request bodies are not logged at all.
 */
export function loggerOptions(env: Env): Params {
  return {
    pinoHttp: {
      level: env.NODE_ENV === 'test' ? 'silent' : env.LOG_LEVEL,
      genReqId: resolveRequestId,
      customProps: () => ({ service: 'api' }),
      redact: ['req.headers.authorization', 'req.headers.cookie'],
      serializers: {
        req: (req: { id: string; method: string; url: string }) => ({
          id: req.id,
          method: req.method,
          url: req.url,
        }),
        res: (res: { statusCode: number }) => ({ status: res.statusCode }),
      },
      autoLogging: { ignore: (req) => req.url?.includes('/health/') ?? false },
      transport:
        env.NODE_ENV === 'development'
          ? { target: 'pino-pretty', options: { singleLine: true, translateTime: 'HH:MM:ss' } }
          : undefined,
    },
  };
}
