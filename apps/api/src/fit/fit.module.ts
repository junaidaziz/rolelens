import { Module } from '@nestjs/common';
import { DocumentsModule } from '../documents/documents.module';
import { FitController } from './fit.controller';
import { FitService } from './fit.service';

@Module({
  imports: [DocumentsModule],
  controllers: [FitController],
  providers: [FitService],
  exports: [FitService],
})
export class FitModule {}
