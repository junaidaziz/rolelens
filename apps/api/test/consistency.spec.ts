import { readdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import request from 'supertest';
import { StorageService } from '../src/storage/storage.service';
import { MaintenanceService } from '../src/workspaces/maintenance.service';
import { fixture } from './fixtures';
import { type TestContext, ask, createTestApp } from './helpers';

/**
 * Files live on disk and rows in Postgres, and no transaction spans both.
 * These tests inject a failure between the two and check that neither side
 * is left claiming something the other does not have.
 */
describe('storage and database stay consistent', () => {
  let ctx: TestContext;
  let wid: string;
  let maintenance: MaintenanceService;
  let storage: StorageService;

  const files = () => readdirSync(ctx.env.STORAGE_DIR);
  const upload = (name: string, text: string, kind: 'resume' | 'job' = 'job') =>
    request(ctx.http)
      .post(`/api/v1/workspaces/${wid}/documents`)
      .field('kind', kind)
      .attach('file', Buffer.from(text), name);
  const age = (key: string, hours: number) => {
    const then = new Date(Date.now() - hours * 3_600_000);
    utimesSync(join(ctx.env.STORAGE_DIR, key), then, then);
  };

  beforeAll(async () => {
    ctx = await createTestApp({ MAX_JOBS_PER_WORKSPACE: '1', WORKSPACE_RETENTION_DAYS: '30' });
    maintenance = ctx.app.get(MaintenanceService);
    storage = ctx.app.get(StorageService);
  });
  afterAll(async () => {
    await ctx.close();
  });
  beforeEach(async () => {
    vi.restoreAllMocks();
    for (const f of await storage.list()) await storage.delete(f.key);
    wid = (await ctx.workspace()).id;
  });

  it('S-1 an upload refused inside the transaction leaves no file behind', async () => {
    await upload('one.txt', fixture('job-strong.txt')).expect(202);
    const res = await upload('two.txt', fixture('job-partial.txt')).expect(409);
    expect(res.body.error.code).toBe('LIMIT_REACHED');
    expect(files()).toHaveLength(1);
  });

  it('S-2 a document is never saved without its job', async () => {
    vi.spyOn(ctx.queue, 'enqueue').mockRejectedValueOnce(new Error('queue down'));
    await upload('one.txt', fixture('job-strong.txt')).expect(500);
    expect(await ctx.prisma.document.count({ where: { workspaceId: wid } })).toBe(0);
    expect(files()).toHaveLength(0);

    // And the normal path writes both, together.
    const ok = await upload('one.txt', fixture('job-strong.txt')).expect(202);
    const jobs = await ctx.prisma.job.findMany({ where: { status: 'queued' } });
    expect(jobs.some((j) => (j.payload as { documentId?: string }).documentId === ok.body.id)).toBe(
      true,
    );
  });

  it('S-3 a resume that fails to replace the old one leaves the old file in place', async () => {
    const first = await upload('cv.txt', fixture('resume-backend.txt'), 'resume').expect(202);
    const before = await ctx.prisma.document.findUnique({ where: { id: first.body.id } });

    vi.spyOn(ctx.queue, 'enqueue').mockRejectedValueOnce(new Error('queue down'));
    await upload('cv2.txt', fixture('resume-analyst.txt'), 'resume').expect(500);
    expect(files()).toEqual([before?.storageKey]);
    expect(await ctx.prisma.document.count({ where: { id: first.body.id } })).toBe(1);

    await upload('cv2.txt', fixture('resume-analyst.txt'), 'resume').expect(202);
    expect(files()).toHaveLength(1);
    expect(files()).not.toContain(before?.storageKey);
  });

  it('S-4 a delete whose file cannot be removed fails whole and can be repeated', async () => {
    const doc = await upload('one.txt', fixture('job-strong.txt')).expect(202);
    const url = `/api/v1/workspaces/${wid}/documents/${doc.body.id}`;
    vi.spyOn(storage, 'delete').mockRejectedValueOnce(new Error('disk error'));
    await request(ctx.http).delete(url).expect(500);
    // Nothing was reported as deleted, so nothing is half gone.
    expect(await ctx.prisma.document.count({ where: { id: doc.body.id } })).toBe(1);
    expect(files()).toHaveLength(1);

    await request(ctx.http).delete(url).expect(204);
    expect(await ctx.prisma.document.count({ where: { id: doc.body.id } })).toBe(0);
    expect(files()).toHaveLength(0);
  });

  it('S-5 the sweep removes old files no document refers to, and nothing else', async () => {
    const doc = await upload('one.txt', fixture('job-strong.txt')).expect(202);
    const kept = (await ctx.prisma.document.findUnique({ where: { id: doc.body.id } }))
      ?.storageKey as string;
    writeFileSync(join(ctx.env.STORAGE_DIR, 'orphan-old'), 'left by a crash');
    writeFileSync(join(ctx.env.STORAGE_DIR, 'orphan-new'), 'upload in flight');
    age(kept, 5);
    age('orphan-old', 5);

    expect(await maintenance.removeOrphanFiles()).toBe(1);
    expect(files().sort()).toEqual([kept, 'orphan-new'].sort());
  });

  it('S-6 workspaces idle past the retention period are deleted with their files', async () => {
    await upload('one.txt', fixture('job-strong.txt')).expect(202);
    const active = (await ctx.workspace()).id;
    await ctx.prisma.workspace.update({
      where: { id: wid },
      data: { lastActiveAt: new Date(Date.now() - 31 * 86_400_000) },
    });

    expect(await maintenance.purgeIdleWorkspaces()).toBe(1);
    expect(await ctx.prisma.workspace.count({ where: { id: wid } })).toBe(0);
    expect(await ctx.prisma.workspace.count({ where: { id: active } })).toBe(1);
    expect(files()).toHaveLength(0);
  });

  it('S-7 asking a question counts as use', async () => {
    const ws = await ctx.workspace();
    await ctx.paste(ws.id, 'resume', fixture('resume-backend.txt')).expect(202);
    await ctx.drain();
    const long = new Date(Date.now() - 31 * 86_400_000);
    await ctx.prisma.workspace.updateMany({ data: { lastActiveAt: long } });
    expect((await ask(ctx, ws.id, ws.conversationId, 'What are my strongest skills?')).status).toBe(
      200,
    );
    await maintenance.purgeIdleWorkspaces();
    expect(await ctx.prisma.workspace.count({ where: { id: ws.id } })).toBe(1);
  });
});
