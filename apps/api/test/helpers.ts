import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { ENV } from '../src/config/config.module';
import { type Env, parseEnv } from '../src/config/env';

/** Tests never call paid providers: both gateways are forced to `fake`. */
export function testEnv(overrides: Record<string, string> = {}): Env {
  return parseEnv({
    DATABASE_URL:
      process.env.TEST_DATABASE_URL ??
      'postgresql://rolelens:rolelens@localhost:54329/rolelens_test',
    NODE_ENV: 'test',
    LLM_PROVIDER: 'fake',
    EMBEDDING_PROVIDER: 'fake',
    ...overrides,
  });
}

export async function createTestApp(
  overrides: Record<string, string> = {},
): Promise<INestApplication> {
  const env = testEnv(overrides);
  process.env.DATABASE_URL = env.DATABASE_URL;
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(ENV)
    .useValue(env)
    .compile();
  const app = moduleRef.createNestApplication({ logger: false });
  configureApp(app, env);
  await app.init();
  return app;
}
