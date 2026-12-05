import type { DocumentErrorCode } from '@rolelens/shared';
import type { FileType } from './file-type';

/** A document that cannot be ingested, with a reason the UI can explain. */
export class DocumentError extends Error {
  constructor(
    readonly code: DocumentErrorCode,
    message: string,
    readonly retryable = false,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = 'DocumentError';
  }
}

export const DOCUMENT_ERROR_MESSAGES: Record<DocumentErrorCode, string> = {
  PARSE_ERROR: "We couldn't read this file. It may be corrupted. Try pasting the text instead.",
  NO_TEXT:
    'This file has no selectable text (it looks like a scan or an image). Paste the text instead.',
  ENCRYPTED: 'This PDF is password-protected. Upload an unlocked copy or paste the text.',
  TEXT_TOO_SHORT: 'There is too little text here to analyse.',
  TEXT_TOO_LONG: 'This document is too long. Upload a shorter version (up to about 15 pages).',
  EMBEDDING_ERROR: 'Processing failed while indexing the document. Please retry.',
  INTERNAL: 'Something went wrong while processing this document. Please retry.',
};

export type PdfExtractor = (data: Uint8Array) => Promise<string>;
export type DocxExtractor = (data: Buffer) => Promise<string>;

const defaultPdf: PdfExtractor = async (data) => {
  const { extractText, getDocumentProxy } = await import('unpdf');
  const pdf = await getDocumentProxy(data);
  const { text } = await extractText(pdf, { mergePages: false });
  return text.join('\n\n');
};

const defaultDocx: DocxExtractor = async (data) => {
  const mammoth = await import('mammoth');
  return (await mammoth.extractRawText({ buffer: data })).value;
};

/** Extract raw text. Extractors are injectable so failure modes can be tested. */
export async function parseFile(
  buffer: Buffer,
  type: FileType,
  extractors: { pdf?: PdfExtractor; docx?: DocxExtractor } = {},
): Promise<string> {
  if (type === 'text') return buffer.toString('utf8');
  try {
    const text =
      type === 'pdf'
        ? await (extractors.pdf ?? defaultPdf)(new Uint8Array(buffer))
        : await (extractors.docx ?? defaultDocx)(buffer);
    // A PDF made of scanned images parses fine but yields (almost) no text.
    if (type === 'pdf' && text.replace(/\s/g, '').length < 40) {
      throw new DocumentError('NO_TEXT', DOCUMENT_ERROR_MESSAGES.NO_TEXT);
    }
    return text;
  } catch (err) {
    if (err instanceof DocumentError) throw err;
    const detail = err instanceof Error ? `${err.name} ${err.message}` : String(err);
    if (/password|encrypt/i.test(detail)) {
      throw new DocumentError('ENCRYPTED', DOCUMENT_ERROR_MESSAGES.ENCRYPTED, false, {
        cause: err,
      });
    }
    throw new DocumentError('PARSE_ERROR', DOCUMENT_ERROR_MESSAGES.PARSE_ERROR, false, {
      cause: err,
    });
  }
}
