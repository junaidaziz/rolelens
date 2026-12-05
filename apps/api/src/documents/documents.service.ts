import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Inject, Injectable } from '@nestjs/common';
import type { Document, Prisma } from '@prisma/client';
import type {
  DocumentDetailDto,
  DocumentDto,
  DocumentErrorCode,
  DocumentKind,
  DocumentWarning,
  JobProfile,
  ResumeProfile,
} from '@rolelens/shared';
import { AppError } from '../common/app-error';
import { assertUuid } from '../common/validation';
import { ENV, type Env } from '../config/config.module';
import { detectFileType } from '../ingestion/file-type';
import { MAX_CHARS } from '../ingestion/ingestion.service';
import { contentHash, normalizeText, sha256 } from '../ingestion/normalize';
import { JobQueueService } from '../jobs/job-queue.service';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';

export const MIN_PASTE_CHARS = 100;

export interface UploadedFile {
  originalname: string;
  buffer: Buffer;
  size: number;
}

const SAMPLE_DIR = join(__dirname, '..', '..', 'fixtures');
const SAMPLES: { kind: DocumentKind; file: string }[] = [
  { kind: 'resume', file: 'resume-backend.txt' },
  { kind: 'job', file: 'job-strong.txt' },
  { kind: 'job', file: 'job-partial.txt' },
  { kind: 'job', file: 'job-poor.txt' },
];

@Injectable()
export class DocumentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly jobs: JobQueueService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  async createFromFile(
    workspaceId: string,
    kind: DocumentKind,
    file: UploadedFile,
  ): Promise<DocumentDto> {
    const type = detectFileType(file.buffer, file.originalname);
    if (!type) {
      throw new AppError(
        'UNSUPPORTED_FILE_TYPE',
        'Unsupported file. Upload a PDF, DOCX, TXT or MD file.',
      );
    }
    const storageKey = randomUUID();
    return this.create(workspaceId, kind, {
      // Identical bytes are the same document.
      contentHash: `file:${sha256(file.buffer.toString('base64'))}`,
      title: sanitiseFilename(file.originalname),
      originalFilename: sanitiseFilename(file.originalname),
      mimeType: type,
      sizeBytes: file.size,
      storageKey,
      writeFile: () => this.storage.put(storageKey, file.buffer),
    });
  }

  async createFromText(
    workspaceId: string,
    kind: DocumentKind,
    text: string,
    title?: string,
  ): Promise<DocumentDto> {
    const normalized = normalizeText(text);
    if (normalized.length < MIN_PASTE_CHARS) {
      throw new AppError(
        'TEXT_TOO_SHORT',
        `Paste at least ${MIN_PASTE_CHARS} characters so there is something to analyse.`,
      );
    }
    if (normalized.length > MAX_CHARS) {
      throw new AppError(
        'TEXT_TOO_LONG',
        `That is too long. The limit is ${MAX_CHARS.toLocaleString('en')} characters.`,
      );
    }
    const firstLine = normalized.split('\n')[0] ?? '';
    return this.create(workspaceId, kind, {
      contentHash: `text:${contentHash(normalized)}`,
      title:
        title?.trim() || firstLine.slice(0, 100) || (kind === 'resume' ? 'Resume' : 'Job posting'),
      rawText: normalized,
      sizeBytes: Buffer.byteLength(normalized),
    });
  }

  /** Load the bundled synthetic resume and three postings. */
  async loadSamples(workspaceId: string): Promise<DocumentDto[]> {
    const out: DocumentDto[] = [];
    for (const sample of SAMPLES) {
      out.push(
        await this.createFromText(
          workspaceId,
          sample.kind,
          readFileSync(join(SAMPLE_DIR, sample.file), 'utf8'),
        ),
      );
    }
    return out;
  }

  private async create(
    workspaceId: string,
    kind: DocumentKind,
    input: {
      contentHash: string;
      title: string;
      originalFilename?: string;
      mimeType?: string;
      sizeBytes: number;
      storageKey?: string;
      rawText?: string;
      writeFile?: () => Promise<void>;
    },
  ): Promise<DocumentDto> {
    const duplicate = await this.prisma.document.findUnique({
      where: { workspaceId_contentHash: { workspaceId, contentHash: input.contentHash } },
    });
    if (duplicate) return { ...toDto(duplicate), duplicate: true };

    const { writeFile, ...data } = input;
    // The file goes first, so a saved document always has its bytes. If the
    // transaction below fails, the file is removed again; if the process dies
    // in between, the maintenance sweep removes it.
    await writeFile?.();

    const replacedFiles: string[] = [];
    let doc: Document;
    try {
      doc = await this.prisma.$transaction(async (tx) => {
        const created = await this.insert(tx, workspaceId, kind, data, replacedFiles);
        // Same transaction: a document is never saved without its job.
        await this.jobs.enqueue('ingest_document', { documentId: created.id }, tx);
        return created;
      });
    } catch (err) {
      if (input.storageKey) await this.storage.deleteQuietly([input.storageKey]);
      throw err;
    }
    this.jobs.wake();
    // Only after commit: a rollback must not have destroyed the old resume's file.
    await this.storage.deleteQuietly(replacedFiles);
    return toDto(doc);
  }

  private async insert(
    tx: Prisma.TransactionClient,
    workspaceId: string,
    kind: DocumentKind,
    data: Omit<Prisma.DocumentUncheckedCreateInput, 'workspaceId' | 'kind' | 'label'>,
    replacedFiles: string[],
  ): Promise<Document> {
    if (kind === 'resume') {
      // One resume per workspace: a new upload replaces the old one.
      const old = await tx.document.findMany({ where: { workspaceId, kind: 'resume' } });
      await tx.document.deleteMany({ where: { id: { in: old.map((d) => d.id) } } });
      await tx.fitReport.updateMany({ where: { workspaceId }, data: { status: 'stale' } });
      await tx.workspace.update({
        where: { id: workspaceId },
        data: { lastActiveAt: new Date() },
      });
      for (const d of old) if (d.storageKey) replacedFiles.push(d.storageKey);
      return tx.document.create({ data: { ...data, workspaceId, kind, label: 'Resume' } });
    }
    const count = await tx.document.count({ where: { workspaceId, kind: 'job' } });
    if (count >= this.env.MAX_JOBS_PER_WORKSPACE) {
      throw new AppError(
        'LIMIT_REACHED',
        `You can compare up to ${this.env.MAX_JOBS_PER_WORKSPACE} job postings. Remove one to add another.`,
      );
    }
    // The counter only goes up, so "Job #2" never changes meaning after a delete.
    const workspace = await tx.workspace.update({
      where: { id: workspaceId },
      data: { nextJobOrdinal: { increment: 1 }, lastActiveAt: new Date() },
    });
    const ordinal = workspace.nextJobOrdinal - 1;
    return tx.document.create({
      data: { ...data, workspaceId, kind, ordinal, label: `Job #${ordinal}` },
    });
  }

  async list(workspaceId: string): Promise<DocumentDto[]> {
    const docs = await this.prisma.document.findMany({
      where: { workspaceId },
      orderBy: [{ kind: 'asc' }, { ordinal: 'asc' }],
    });
    return docs.map(toDto);
  }

  async get(workspaceId: string, id: string): Promise<DocumentDetailDto> {
    const doc = await this.find(workspaceId, id);
    const chunks = await this.prisma.chunk.findMany({
      where: { documentId: id },
      orderBy: { ordinal: 'asc' },
      select: {
        id: true,
        ordinal: true,
        section: true,
        heading: true,
        charStart: true,
        charEnd: true,
      },
    });
    return {
      ...toDto(doc),
      raw_text: doc.rawText ?? '',
      structured: (doc.structured as ResumeProfile | JobProfile | null) ?? null,
      chunks: chunks.map((c) => ({
        id: c.id,
        ordinal: c.ordinal,
        section: c.section,
        heading: c.heading,
        char_start: c.charStart,
        char_end: c.charEnd,
      })),
    };
  }

  async retry(workspaceId: string, id: string): Promise<DocumentDto> {
    const doc = await this.find(workspaceId, id);
    if (doc.status !== 'failed') {
      throw new AppError('CONFLICT', 'Only documents that failed to process can be retried.');
    }
    const updated = await this.prisma.$transaction(async (tx) => {
      const row = await tx.document.update({
        where: { id },
        data: { status: 'queued', errorCode: null, errorMessage: null },
      });
      await this.jobs.enqueue('ingest_document', { documentId: id }, tx);
      return row;
    });
    this.jobs.wake();
    return toDto(updated);
  }

  async delete(workspaceId: string, id: string): Promise<void> {
    const doc = await this.find(workspaceId, id);
    // The file goes first. If that fails, the request fails with everything
    // still in place and can be repeated; we never report "deleted" while the
    // user's file is still on disk.
    if (doc.storageKey) await this.storage.delete(doc.storageKey);
    await this.prisma.$transaction(async (tx) => {
      await tx.document.delete({ where: { id } }); // chunks and the job's fit report cascade
      if (doc.kind === 'resume') await tx.fitReport.deleteMany({ where: { workspaceId } });
    });
  }

  /** Scoped by workspace: an id from another workspace is simply "not found". */
  private async find(workspaceId: string, id: string): Promise<Document> {
    assertUuid(id, 'DOCUMENT_NOT_FOUND', 'Document');
    const doc = await this.prisma.document.findFirst({ where: { id, workspaceId } });
    if (!doc)
      throw new AppError('DOCUMENT_NOT_FOUND', 'Document not found. It may have been deleted.');
    return doc;
  }
}

export function toDto(doc: Document): DocumentDto {
  return {
    id: doc.id,
    kind: doc.kind,
    label: doc.label,
    title: doc.title,
    status: doc.status,
    error_code: (doc.errorCode as DocumentErrorCode | null) ?? null,
    error_message: doc.errorMessage,
    warnings: (doc.warnings as unknown as DocumentWarning[]) ?? [],
    original_filename: doc.originalFilename,
    created_at: doc.createdAt.toISOString(),
  };
}

/** Keep a display name only; the file is stored under a random key. */
export function sanitiseFilename(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? 'document';
  const cleaned = Array.from(base)
    .filter((ch) => ch.charCodeAt(0) >= 32 && ch.charCodeAt(0) !== 127)
    .join('')
    .trim();
  return cleaned.slice(0, 120) || 'document';
}
