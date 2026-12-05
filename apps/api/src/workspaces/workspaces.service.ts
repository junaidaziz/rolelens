import { Injectable } from '@nestjs/common';
import { AppError } from '../common/app-error';
import { assertUuid } from '../common/validation';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';

@Injectable()
export class WorkspacesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
  ) {}

  /** A workspace always has one conversation, created with it. */
  async create(): Promise<{ id: string; conversationId: string }> {
    const workspace = await this.prisma.workspace.create({
      data: { conversations: { create: {} } },
      include: { conversations: true },
    });
    return { id: workspace.id, conversationId: (workspace.conversations[0] as { id: string }).id };
  }

  /** Every workspace-scoped route calls this first. */
  async assertExists(id: string): Promise<void> {
    assertUuid(id, 'WORKSPACE_NOT_FOUND', 'Workspace');
    const found = await this.prisma.workspace.findUnique({ where: { id }, select: { id: true } });
    if (!found)
      throw new AppError('WORKSPACE_NOT_FOUND', 'Workspace not found. It may have been deleted.');
  }

  async conversationId(workspaceId: string): Promise<string> {
    const existing = await this.prisma.conversation.findFirst({
      where: { workspaceId },
      orderBy: { createdAt: 'asc' },
      select: { id: true },
    });
    if (existing) return existing.id;
    return (await this.prisma.conversation.create({ data: { workspaceId }, select: { id: true } }))
      .id;
  }

  /** Delete everything the user gave us: rows (by cascade) and stored files. */
  async delete(id: string): Promise<void> {
    await this.assertExists(id);
    const files = await this.prisma.document.findMany({
      where: { workspaceId: id, storageKey: { not: null } },
      select: { storageKey: true },
    });
    // Files first: if one cannot be removed the request fails and can be
    // repeated, instead of reporting "deleted" with a file still on disk.
    await Promise.all(files.map((f) => this.storage.delete(f.storageKey as string)));
    await this.prisma.workspace.delete({ where: { id } });
  }
}
