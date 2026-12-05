import { Controller, Delete, Get, HttpCode, Param, Post } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { WorkspaceDto } from '@rolelens/shared';
import { rateLimits } from '../common/rate-limits';
import { DocumentsService } from '../documents/documents.service';
import { WorkspacesService } from './workspaces.service';

@Controller('workspaces')
export class WorkspacesController {
  constructor(
    private readonly workspaces: WorkspacesService,
    private readonly documents: DocumentsService,
  ) {}

  @Post()
  @Throttle({ default: { limit: () => rateLimits.upload, ttl: 60_000 } })
  async create(): Promise<WorkspaceDto> {
    const { id, conversationId } = await this.workspaces.create();
    return { id, documents: [], conversation_id: conversationId };
  }

  @Get(':wid')
  async get(@Param('wid') wid: string): Promise<WorkspaceDto> {
    await this.workspaces.assertExists(wid);
    return {
      id: wid,
      documents: await this.documents.list(wid),
      conversation_id: await this.workspaces.conversationId(wid),
    };
  }

  /** "Delete my data": removes every row and stored file for the workspace. */
  @Delete(':wid')
  @HttpCode(204)
  async remove(@Param('wid') wid: string): Promise<void> {
    await this.workspaces.delete(wid);
  }
}
