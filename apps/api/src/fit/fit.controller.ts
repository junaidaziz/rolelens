import { Controller, Get, HttpCode, Param, Post } from '@nestjs/common';
import type { FitReportDto } from '@rolelens/shared';
import { WorkspacesService } from '../workspaces/workspaces.service';
import { FitService } from './fit.service';

@Controller('workspaces/:wid/fit-reports')
export class FitController {
  constructor(
    private readonly fit: FitService,
    private readonly workspaces: WorkspacesService,
  ) {}

  @Get()
  async list(@Param('wid') wid: string): Promise<FitReportDto[]> {
    await this.workspaces.assertExists(wid);
    return this.fit.list(wid);
  }

  @Get(':jobId')
  async get(@Param('wid') wid: string, @Param('jobId') jobId: string): Promise<FitReportDto> {
    await this.workspaces.assertExists(wid);
    return this.fit.get(wid, jobId);
  }

  @Post(':jobId/regenerate')
  @HttpCode(202)
  async regenerate(
    @Param('wid') wid: string,
    @Param('jobId') jobId: string,
  ): Promise<{ status: 'pending' }> {
    await this.workspaces.assertExists(wid);
    await this.fit.regenerate(wid, jobId);
    return { status: 'pending' };
  }
}
