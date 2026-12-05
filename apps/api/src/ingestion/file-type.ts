import { extname } from 'node:path';

export type FileType = 'pdf' | 'docx' | 'text';

const startsWith = (buf: Buffer, bytes: number[]) => bytes.every((b, i) => buf[i] === b);

/**
 * Decide what a file really is from its bytes. The extension and the
 * browser-supplied MIME type are both attacker-controlled, so they are only
 * used to tell text formats apart.
 */
export function detectFileType(buffer: Buffer, filename: string): FileType | null {
  if (buffer.length === 0) return null;
  if (startsWith(buffer, [0x25, 0x50, 0x44, 0x46])) return 'pdf'; // %PDF
  if (startsWith(buffer, [0x50, 0x4b, 0x03, 0x04])) {
    // A zip container. DOCX is a zip holding word/document.xml.
    return buffer.includes('word/') ? 'docx' : null;
  }
  const ext = extname(filename).toLowerCase();
  if (!['.txt', '.md', '.markdown', '.text'].includes(ext)) return null;
  // Text must be valid UTF-8 with no NUL bytes.
  if (buffer.includes(0)) return null;
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(buffer);
    return 'text';
  } catch {
    return null;
  }
}
