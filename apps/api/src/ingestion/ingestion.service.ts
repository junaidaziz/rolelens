import { Inject, Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { type DocumentStatus, Prisma } from '@prisma/client';
import type { DocumentKind, DocumentWarning } from '@rolelens/shared';
import { AppError } from '../common/app-error';
import { ENV, type Env } from '../config/config.module';
import { EMBEDDING_GATEWAY, type EmbeddingGateway } from '../embeddings/embedding.gateway';
import { type JobContext, JobQueueService } from '../jobs/job-queue.service';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';
import { type ChunkDraft, chunkDocument, chunkFixedSize } from './chunker';
import type { FileType } from './file-type';
import { detectInjection } from './injection';
import { guessKind } from './kind-check';
import { normalizeText } from './normalize';
import { DOCUMENT_ERROR_MESSAGES, DocumentError, parseFile } from './parse';
import { StructureService, deriveTitle } from './structure.service';

export const MIN_CHARS = 100;
export const MAX_CHARS = 60_000;

@Injectable()
export class IngestionService implements OnModuleInit {
  private readonly logger = new Logger(IngestionService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly structure: StructureService,
    private readonly jobs: JobQueueService,
    @Inject(EMBEDDING_GATEWAY) private readonly embeddings: EmbeddingGateway,
    @Inject(ENV) private readonly env: Env,
  ) {}

  onModuleInit(): void {
    this.jobs.register('ingest_document', (payload, context) =>
      this.process(payload.documentId as string, context),
    );
  }

  /**
   * parse -> normalise -> structure -> chunk -> embed -> ready.
   * Idempotent: running it again replaces the document's chunks.
   */
  async process(
    documentId: string,
    context: JobContext = { attempt: 1, lastAttempt: true },
  ): Promise<void> {
    const doc = await this.prisma.document.findUnique({ where: { id: documentId } });
    if (!doc) return; // deleted while queued
    const startedAt = Date.now();

    try {
      await this.setStatus(documentId, 'parsing');
      const raw = doc.storageKey
        ? await parseFile(await this.storage.get(doc.storageKey), doc.mimeType as FileType)
        : (doc.rawText ?? '');
      const text = normalizeText(raw);
      if (text.length < MIN_CHARS)
        throw new DocumentError('TEXT_TOO_SHORT', DOCUMENT_ERROR_MESSAGES.TEXT_TOO_SHORT);
      if (text.length > MAX_CHARS)
        throw new DocumentError('TEXT_TOO_LONG', DOCUMENT_ERROR_MESSAGES.TEXT_TOO_LONG);

      const warnings = this.inspect(text, doc.kind);

      await this.setStatus(documentId, 'structuring');
      const structured = await this.structure.extract(doc.kind, text, documentId);
      if (!structured) {
        warnings.push({
          code: 'STRUCTURING_DEGRADED',
          message:
            'We could not fully analyse this document. You can still ask questions about it.',
        });
      }
      const title = deriveTitle(doc.kind, structured, doc.title);

      await this.setStatus(documentId, 'chunking');
      const chunker = this.env.CHUNK_STRATEGY === 'fixed' ? chunkFixedSize : chunkDocument;
      const chunks = chunker(text, { kind: doc.kind, label: doc.label, title });
      if (chunks.length === 0)
        throw new DocumentError('TEXT_TOO_SHORT', DOCUMENT_ERROR_MESSAGES.TEXT_TOO_SHORT);

      await this.setStatus(documentId, 'embedding');
      const vectors = await this.embeddings.embed(
        chunks.map((c) => c.contentWithContext),
        'document',
      );

      await this.prisma.$transaction(async (tx) => {
        await tx.chunk.deleteMany({ where: { documentId } });
        for (const [i, chunk] of chunks.entries()) {
          await tx.$executeRaw(
            insertChunk(documentId, doc.workspaceId, chunk, vectors[i] as number[]),
          );
        }
        await tx.document.update({
          where: { id: documentId },
          data: {
            status: 'ready',
            rawText: text,
            title,
            structured: structured ?? Prisma.JsonNull,
            warnings: warnings as unknown as Prisma.InputJsonValue,
            embeddingModel: this.embeddings.model,
            errorCode: null,
            errorMessage: null,
          },
        });
      });
      // Ids, sizes and timings only: document text is never logged.
      this.logger.log(
        {
          documentId,
          kind: doc.kind,
          chars: text.length,
          chunks: chunks.length,
          warnings: warnings.map((w) => w.code),
          ms: Date.now() - startedAt,
        },
        'document ingested',
      );
      await this.queueFitReports(doc.workspaceId, doc.kind, documentId);
    } catch (err) {
      if (err instanceof DocumentError) {
        await this.fail(documentId, err.code, err.message);
        return; // permanent: retrying will not help
      }
      const retryable = err instanceof AppError && err.retryable;
      if (retryable && !context.lastAttempt) throw err; // let the queue retry with backoff
      const code =
        err instanceof AppError && err.code === 'EMBEDDING_ERROR' ? 'EMBEDDING_ERROR' : 'INTERNAL';
      this.logger.error({ documentId, err }, 'ingestion failed');
      await this.fail(documentId, code, DOCUMENT_ERROR_MESSAGES[code]);
    }
  }

  private inspect(text: string, kind: DocumentKind): DocumentWarning[] {
    const warnings: DocumentWarning[] = [];
    if (detectInjection(text).flagged) {
      warnings.push({
        code: 'POSSIBLE_INJECTION',
        message:
          'This document contains text that looks like instructions to an AI. It is treated as ordinary content and will not be followed.',
      });
    }
    const guess = guessKind(text);
    if (guess && guess !== kind) {
      warnings.push({
        code: 'KIND_MISMATCH',
        message: `This looks like a ${guess === 'job' ? 'job posting' : 'resume'}, but it was added as a ${kind === 'job' ? 'job posting' : 'resume'}.`,
      });
    }
    return warnings;
  }

  /** A new job needs a report; a new resume invalidates every report. */
  private async queueFitReports(
    workspaceId: string,
    kind: DocumentKind,
    documentId: string,
  ): Promise<void> {
    const resume = await this.prisma.document.findFirst({
      where: { workspaceId, kind: 'resume', status: 'ready' },
    });
    if (!resume) return;
    const jobs =
      kind === 'job'
        ? [{ id: documentId }]
        : await this.prisma.document.findMany({
            where: { workspaceId, kind: 'job', status: 'ready' },
            select: { id: true },
          });
    for (const job of jobs) {
      await this.prisma.fitReport.upsert({
        where: { jobDocumentId: job.id },
        create: {
          workspaceId,
          jobDocumentId: job.id,
          resumeDocumentId: resume.id,
          status: 'pending',
        },
        update: { status: kind === 'resume' ? 'stale' : 'pending', resumeDocumentId: resume.id },
      });
      await this.jobs.enqueue('generate_fit_report', { jobDocumentId: job.id });
    }
  }

  private async setStatus(id: string, status: DocumentStatus): Promise<void> {
    await this.prisma.document.updateMany({ where: { id }, data: { status } });
  }

  private async fail(id: string, code: string, message: string): Promise<void> {
    await this.prisma.document.updateMany({
      where: { id },
      data: { status: 'failed', errorCode: code, errorMessage: message },
    });
  }
}

/** Raw SQL because Prisma cannot write `vector` or `tsvector` columns. */
function insertChunk(
  documentId: string,
  workspaceId: string,
  c: ChunkDraft,
  vector: number[],
): Prisma.Sql {
  return Prisma.sql`
    INSERT INTO chunks (id, document_id, workspace_id, ordinal, section, heading, content,
                        content_with_context, char_start, char_end, token_count, embedding, tsv)
    VALUES (gen_random_uuid(), ${documentId}::uuid, ${workspaceId}::uuid, ${c.ordinal}, ${c.section},
            ${c.heading}, ${c.content}, ${c.contentWithContext}, ${c.charStart}, ${c.charEnd},
            ${c.tokenCount}, ${`[${vector.join(',')}]`}::vector,
            -- Split on . / + # first: Postgres would otherwise index "Node.js" as one
            -- host-like token that a search for "node" never matches.
            to_tsvector('english', regexp_replace(${c.contentWithContext}, '[./+#]', ' ', 'g')))`;
}
