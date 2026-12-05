import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { Logger } from 'nestjs-pino';
import { AppModule } from './app.module';
import { configureApp } from './app.setup';
import { ENV, type Env } from './config/config.module';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule, { bufferLogs: true });
  app.useLogger(app.get(Logger));
  const env = app.get<Env>(ENV);
  configureApp(app, env);
  await app.listen(env.PORT);
  app
    .get(Logger)
    .log(
      `API listening on :${env.PORT} (llm=${env.LLM_PROVIDER}, embeddings=${env.EMBEDDING_PROVIDER})`,
    );
}

bootstrap().catch((err: unknown) => {
  // Config errors land here: fail fast with a readable message.
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
