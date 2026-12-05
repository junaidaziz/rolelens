import type { CitationDto } from '@rolelens/shared';
import type { RetrievedChunk } from '../retrieval/retrieval.service';

/**
 * Turns the model's citations into numbered references the UI can render.
 * A citation is only accepted if it points at a passage we actually sent,
 * so a reference can never lead to text that was not in the user's documents.
 */
export class CitationCollector {
  readonly citations: CitationDto[] = [];
  /** Citations that pointed at a passage we never supplied. Reported in the trace. */
  dropped = 0;

  constructor(private readonly chunks: RetrievedChunk[]) {}

  /** Returns the citation to show, or null if it had to be dropped. `isNew` is false for a repeat. */
  add(event: {
    documentIndex: number;
    quote: string;
    start: number;
    end: number;
  }): { citation: CitationDto; isNew: boolean } | null {
    const chunk = this.chunks[event.documentIndex];
    if (!chunk || event.start < 0 || event.end > chunk.content.length || event.start >= event.end) {
      this.dropped += 1;
      return null;
    }
    const docStart = chunk.charStart + event.start;
    const docEnd = chunk.charStart + event.end;
    const existing = this.citations.find(
      (c) => c.chunk_id === chunk.id && c.doc_start === docStart && c.doc_end === docEnd,
    );
    if (existing) return { citation: existing, isNew: false };
    const citation: CitationDto = {
      index: this.citations.length + 1,
      chunk_id: chunk.id,
      document_id: chunk.documentId,
      label: chunk.label,
      section: chunk.section,
      quote: event.quote.trim().slice(0, 400),
      doc_start: docStart,
      doc_end: docEnd,
    };
    this.citations.push(citation);
    return { citation, isNew: true };
  }
}
