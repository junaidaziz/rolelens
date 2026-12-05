import type { INestApplication } from '@nestjs/common';
import helmet from 'helmet';
import type { Env } from './config/env';

export const API_PREFIX = 'api/v1';

/** Shared by main.ts and the API tests so both run the same HTTP stack. */
export function configureApp(app: INestApplication, env: Env): void {
  app.setGlobalPrefix(API_PREFIX);
  app.use(helmet());
  app.enableCors({ origin: env.WEB_ORIGIN, exposedHeaders: ['x-request-id'] });
  app.enableShutdownHooks();
}
