import { Global, Module } from '@nestjs/common';
import { ENV, type Env } from '../config/config.module';
import { EMBEDDING_GATEWAY } from './embedding.gateway';
import { FakeEmbeddingGateway } from './fake.gateway';
import { VoyageEmbeddingGateway } from './voyage.gateway';

@Global()
@Module({
  providers: [
    {
      provide: EMBEDDING_GATEWAY,
      inject: [ENV],
      useFactory: (env: Env) =>
        env.EMBEDDING_PROVIDER === 'fake'
          ? new FakeEmbeddingGateway(env.EMBEDDING_DIM)
          : new VoyageEmbeddingGateway(
              env.VOYAGE_API_KEY as string,
              env.EMBEDDING_MODEL,
              env.EMBEDDING_DIM,
              env.RERANK_MODEL,
            ),
    },
  ],
  exports: [EMBEDDING_GATEWAY],
})
export class EmbeddingsModule {}
