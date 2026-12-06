import { createHash } from 'node:crypto';

// Zero-width and bidi control characters: invisible to a reader, visible to
// a model. Stripping them removes a common way to hide instructions.
const INVISIBLE = /[\u200B-\u200F\u202A-\u202E\u2060-\u2064\uFEFF\u00AD]/g;
// Control characters except tab and newline (built from code points so the
// source file itself stays printable).
const CONTROL = new RegExp(
  `[${['\\u0000-\\u0008', '\\u000B', '\\u000C', '\\u000E-\\u001F', '\\u007F'].join('')}]`,
  'g',
);
const PAGE_NUMBER = /^\s*(page\s+)?\d{1,3}(\s*(of|\/)\s*\d{1,3})?\s*$/i;

/**
 * Clean extracted text without destroying its line structure, because
 * section detection and chunking depend on lines and bullets.
 */
export function normalizeText(input: string): string {
  let text = input
    .normalize('NFKC')
    .replace(/\r\n?/g, '\n')
    .replace(INVISIBLE, '')
    .replace(CONTROL, '');
  // "micro-\nservices" -> "microservices" (only when a lowercase letter follows)
  text = text.replace(/([A-Za-z])-\n([a-z])/g, '$1$2');

  let lines = text.split('\n').map((l) => l.replace(/[ \t\f\v]+/g, ' ').trimEnd());
  lines = dropRepeatedFurniture(lines);
  text = lines.join('\n');

  // At most one blank line in a row.
  return text.replace(/\n{3,}/g, '\n\n').trim();
}

/**
 * Remove page numbers and headers/footers. A short line is treated as page
 * furniture when the same text appears three or more times.
 */
function dropRepeatedFurniture(lines: string[]): string[] {
  const counts = new Map<string, number>();
  for (const line of lines) {
    const key = line.trim();
    if (key.length >= 4 && key.length <= 80) counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return lines.filter((line) => {
    const key = line.trim();
    if (PAGE_NUMBER.test(key) && key !== '') return false;
    // Bullets legitimately repeat ("- Python"); only drop non-bullet lines.
    if ((counts.get(key) ?? 0) >= 3 && !/^[-*\u2022\u00b7\u25aa\u25e6\u2023\u2013]/.test(key))
      return false;
    return true;
  });
}

export function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

/** Hash that ignores whitespace differences, used for duplicate detection. */
export function contentHash(normalizedText: string): string {
  return sha256(normalizedText.replace(/\s+/g, ' ').trim().toLowerCase());
}

/** Cheap token estimate. Good enough for sizing chunks and budgets. */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}
