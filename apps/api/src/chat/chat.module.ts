import { Module } from '@nestjs/common';
import { DocumentsModule } from '../documents/documents.module';
import { QueryAnalysisService } from '../retrieval/query-analysis.service';
import { ChatController } from './chat.controller';
import { ChatService } from './chat.service';

@Module({
  imports: [DocumentsModule],
  controllers: [ChatController],
  providers: [ChatService, QueryAnalysisService],
})
export class ChatModule {}
