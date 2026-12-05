import { Module } from '@nestjs/common';
import { IngestionService } from '../ingestion/ingestion.service';
import { StructureService } from '../ingestion/structure.service';
import { WorkspacesController } from '../workspaces/workspaces.controller';
import { WorkspacesService } from '../workspaces/workspaces.service';
import { DocumentsController } from './documents.controller';
import { DocumentsService } from './documents.service';

@Module({
  controllers: [WorkspacesController, DocumentsController],
  providers: [WorkspacesService, DocumentsService, IngestionService, StructureService],
  exports: [WorkspacesService, DocumentsService, IngestionService],
})
export class DocumentsModule {}
