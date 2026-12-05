import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';

export interface ChunkRow {
  id: string;
  document_id: string;
  ordinal: number;
  section: string;
  heading: string | null;
  content: string;
  char_start: number;
  /** Cosine similarity for vector search, ts_rank for keyword search. */
  score: number;
}

const COLUMNS = Prisma.sql`id, document_id, ordinal, section, heading, content, char_start`;

/**
 * The two search queries. Both filter by workspace and document first (the
 * tenancy boundary and the "Job #2" routing), then rank, and both return the
 * best `perDocument` chunks of each document so no document is starved.
 */
@Injectable()
export class SearchRepository {
  constructor(private readonly prisma: PrismaService) {}

  vector(
    workspaceId: string,
    documentIds: string[],
    embedding: number[],
    perDocument: number,
  ): Promise<ChunkRow[]> {
    const vector = `[${embedding.join(',')}]`;
    return this.prisma.$queryRaw<ChunkRow[]>(Prisma.sql`
      SELECT ${COLUMNS}, score FROM (
        SELECT ${COLUMNS},
               1 - (embedding <=> ${vector}::vector) AS score,
               ROW_NUMBER() OVER (PARTITION BY document_id ORDER BY embedding <=> ${vector}::vector) AS rn
        FROM chunks
        WHERE workspace_id = ${workspaceId}::uuid
          AND document_id = ANY(${documentIds}::uuid[])
          AND embedding IS NOT NULL
      ) ranked
      WHERE rn <= ${perDocument}
      ORDER BY score DESC`);
  }

  keyword(
    workspaceId: string,
    documentIds: string[],
    tsquery: string,
    perDocument: number,
  ): Promise<ChunkRow[]> {
    return this.prisma.$queryRaw<ChunkRow[]>(Prisma.sql`
      SELECT ${COLUMNS}, score FROM (
        SELECT ${COLUMNS},
               ts_rank_cd(tsv, q)::float8 AS score,
               ROW_NUMBER() OVER (PARTITION BY document_id ORDER BY ts_rank_cd(tsv, q) DESC) AS rn
        FROM chunks, to_tsquery('english', ${tsquery}) q
        WHERE workspace_id = ${workspaceId}::uuid
          AND document_id = ANY(${documentIds}::uuid[])
          AND tsv @@ q
      ) ranked
      WHERE rn <= ${perDocument}
      ORDER BY score DESC`);
  }

  /** Chunks of the given sections, in document order. Used to pin a job's requirements. */
  bySection(
    workspaceId: string,
    documentIds: string[],
    sections: string[],
    perDocument: number,
  ): Promise<ChunkRow[]> {
    return this.prisma.$queryRaw<ChunkRow[]>(Prisma.sql`
      SELECT ${COLUMNS}, 0::float8 AS score FROM (
        SELECT ${COLUMNS}, ROW_NUMBER() OVER (PARTITION BY document_id ORDER BY ordinal) AS rn
        FROM chunks
        WHERE workspace_id = ${workspaceId}::uuid
          AND document_id = ANY(${documentIds}::uuid[])
          AND section = ANY(${sections})
      ) ranked
      WHERE rn <= ${perDocument}
      ORDER BY document_id, ordinal`);
  }
}
