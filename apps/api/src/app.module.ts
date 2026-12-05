import { Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { LoggerModule } from 'nestjs-pino';
import { ChatModule } from './chat/chat.module';
import { AllExceptionsFilter } from './common/all-exceptions.filter';
import { applyRateLimits } from './common/rate-limits';
import { loggerOptions } from './common/logger';
import { ConfigModule, ENV, type Env } from './config/config.module';
import { DocumentsModule } from './documents/documents.module';
import { EmbeddingsModule } from './embeddings/embeddings.module';
import { FitModule } from './fit/fit.module';
import { HealthController } from './health/health.controller';
import { MetaController } from './health/meta.controller';
import { MetricsController } from './health/metrics.controller';
import { JobsModule } from './jobs/jobs.module';
import { LlmModule } from './llm/llm.module';
import { PrismaModule } from './prisma/prisma.module';
import { RetrievalModule } from './retrieval/retrieval.module';
import { StorageModule } from './storage/storage.module';

@Module({
  imports: [
    ConfigModule,
    LoggerModule.forRootAsync({ inject: [ENV], useFactory: (env: Env) => loggerOptions(env) }),
    // Per-IP rate limit for the whole API; chat has a tighter limit of its own.
    ThrottlerModule.forRootAsync({
      inject: [ENV],
      useFactory: (env: Env) => {
        applyRateLimits(env);
        return [{ ttl: 60_000, limit: env.RATE_LIMIT_PER_MIN }];
      },
    }),
    PrismaModule,
    StorageModule,
    JobsModule,
    LlmModule,
    EmbeddingsModule,
    RetrievalModule,
    DocumentsModule,
    FitModule,
    ChatModule,
  ],
  controllers: [HealthController, MetaController, MetricsController],
  providers: [
    { provide: APP_FILTER, useClass: AllExceptionsFilter },
    { provide: APP_GUARD, useClass: ThrottlerGuard },
  ],
})
export class AppModule {}
