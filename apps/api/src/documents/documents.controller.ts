import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Param,
  Post,
  Res,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { DocumentDetailDto, DocumentDto } from '@rolelens/shared';
import type { Response } from 'express';
import { z } from 'zod';
import { Throttle } from '@nestjs/throttler';
import { AppError } from '../common/app-error';
import { rateLimits } from '../common/rate-limits';
import { parseWith } from '../common/validation';
import { ENV, type Env } from '../config/config.module';
import { WorkspacesService } from '../workspaces/workspaces.service';
import { DocumentsService, type UploadedFile as Upload } from './documents.service';

const Kind = z.enum(['resume', 'job']);
const PasteBody = z.object({
  kind: Kind,
  text: z.string(),
  title: z.string().max(120).optional(),
});

/** Hard ceiling enforced while the upload streams in; the configured limit is checked after. */
const ABSOLUTE_MAX_BYTES = 25 * 1024 * 1024;

@Controller('workspaces/:wid/documents')
export class DocumentsController {
  constructor(
    private readonly documents: DocumentsService,
    private readonly workspaces: WorkspacesService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  /** Multipart (`file` + `kind`) for uploads, JSON (`kind` + `text`) for pasted text. */
  @Post()
  @Throttle({ default: { limit: () => rateLimits.upload, ttl: 60_000 } })
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: ABSOLUTE_MAX_BYTES, files: 1 } }))
  async create(
    @Param('wid') wid: string,
    @Body() body: unknown,
    @UploadedFile() file: Upload | undefined,
    @Res({ passthrough: true }) res: Response,
  ): Promise<DocumentDto> {
    await this.workspaces.assertExists(wid);
    let doc: DocumentDto;
    if (file) {
      const { kind } = parseWith(z.object({ kind: Kind }), body);
      if (file.size > this.env.MAX_UPLOAD_MB * 1024 * 1024) {
        throw new AppError(
          'FILE_TOO_LARGE',
          `That file is too large. The limit is ${this.env.MAX_UPLOAD_MB} MB.`,
        );
      }
      doc = await this.documents.createFromFile(wid, kind, file);
    } else {
      const { kind, text, title } = parseWith(PasteBody, body);
      doc = await this.documents.createFromText(wid, kind, text, title);
    }
    // 202: accepted for background processing. 200: we already had it.
    res.status(doc.duplicate ? 200 : 202);
    return doc;
  }

  @Post('samples')
  @Throttle({ default: { limit: () => rateLimits.upload, ttl: 60_000 } })
  @HttpCode(202)
  async samples(@Param('wid') wid: string): Promise<DocumentDto[]> {
    await this.workspaces.assertExists(wid);
    return this.documents.loadSamples(wid);
  }

  @Get()
  async list(@Param('wid') wid: string): Promise<DocumentDto[]> {
    await this.workspaces.assertExists(wid);
    return this.documents.list(wid);
  }

  @Get(':id')
  async get(@Param('wid') wid: string, @Param('id') id: string): Promise<DocumentDetailDto> {
    await this.workspaces.assertExists(wid);
    return this.documents.get(wid, id);
  }

  @Post(':id/retry')
  @Throttle({ default: { limit: () => rateLimits.upload, ttl: 60_000 } })
  @HttpCode(202)
  async retry(@Param('wid') wid: string, @Param('id') id: string): Promise<DocumentDto> {
    await this.workspaces.assertExists(wid);
    return this.documents.retry(wid, id);
  }

  @Delete(':id')
  @HttpCode(204)
  async remove(@Param('wid') wid: string, @Param('id') id: string): Promise<void> {
    await this.workspaces.assertExists(wid);
    await this.documents.delete(wid, id);
  }
}
