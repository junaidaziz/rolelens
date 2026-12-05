import { Global, Module } from '@nestjs/common';
import { RetrievalService } from './retrieval.service';
import { SearchRepository } from './search.repository';

@Global()
@Module({
  providers: [SearchRepository, RetrievalService],
  exports: [RetrievalService, SearchRepository],
})
export class RetrievalModule {}
