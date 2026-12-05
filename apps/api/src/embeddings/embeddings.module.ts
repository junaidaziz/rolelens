import { Global, Module } from '@nestjs/common';
import { ENV, type Env } from '../config/config.module';
import { PrismaService } from '../prisma/prisma.service';
import { CachingEmbeddingGateway } from './caching.gateway';
import { EMBEDDING_GATEWAY } from './embedding.gateway';
import { FakeEmbeddingGateway } from './fake.gateway';
import { VoyageEmbeddingGateway } from './voyage.gateway';

@Global()
@Module({
  providers: [
    {
      provide: EMBEDDING_GATEWAY,
      inject: [ENV, PrismaService],
      useFactory: (env: Env, prisma: PrismaService) => {
        if (env.EMBEDDING_PROVIDER === 'fake') return new FakeEmbeddingGateway(env.EMBEDDING_DIM);
        const voyage = new VoyageEmbeddingGateway(
          env.VOYAGE_API_KEY as string,
          env.EMBEDDING_MODEL,
          env.EMBEDDING_DIM,
          env.RERANK_MODEL,
        );
        // Identical text is embedded once; see CachingEmbeddingGateway.
        return new CachingEmbeddingGateway(voyage, prisma);
      },
    },
  ],
  exports: [EMBEDDING_GATEWAY],
})
export class EmbeddingsModule {}
