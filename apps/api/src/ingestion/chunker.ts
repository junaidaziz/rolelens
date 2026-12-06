import type { DocumentKind } from '@rolelens/shared';
import { estimateTokens } from './normalize';
import { BULLET, type Line, type Section, detectSections, splitLines } from './sections';

export interface ChunkDraft {
  ordinal: number;
  section: string;
  heading: string | null;
  /** Exactly text.slice(charStart, charEnd). */
  content: string;
  /** What gets embedded: a context prefix plus the content. */
  contentWithContext: string;
  charStart: number;
  charEnd: number;
  tokenCount: number;
}

export interface ChunkOptions {
  kind: DocumentKind;
  label: string;
  title: string;
  targetTokens?: number;
  maxTokens?: number;
  minTokens?: number;
}

interface Span {
  section: string;
  heading: string | null;
  start: number;
  end: number;
}

const DATE_RANGE =
  /\b((jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+)?(19|20)\d{2}\s*(-|\u2013|\u2014|to)\s*(present|current|now|((jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+)?(19|20)\d{2})\b/i;
// Sections where each entry (a role, a project) should be its own chunk.
const ENTRY_SECTIONS = new Set(['experience', 'projects']);

/**
 * Section-aware chunking. Resumes and job postings are short and strongly
 * structured, so chunks follow that structure (one role, one section)
 * instead of fixed-size windows. Every chunk is a contiguous span of the
 * source text, which is what makes click-to-highlight citations possible.
 */
export function chunkDocument(text: string, options: ChunkOptions): ChunkDraft[] {
  const target = options.targetTokens ?? 300;
  const max = options.maxTokens ?? 500;
  const min = options.minTokens ?? 40;
  if (text.trim() === '') return [];

  const sections = detectSections(text, options.kind);
  const hasStructure = sections.some((s) => s.heading !== null);

  let spans: Span[] = [];
  if (!hasStructure) {
    // No headings at all: fall back to overlapping windows.
    spans = splitByBudget(
      splitLines(text),
      { section: 'body', heading: null },
      target,
      max,
      text,
      true,
    );
  } else {
    for (const section of sections) {
      const units =
        options.kind === 'resume' && ENTRY_SECTIONS.has(section.section)
          ? splitEntries(section.lines)
          : [section.lines];
      for (const unit of units) {
        spans.push(...splitByBudget(unit, section, target, max, text, false));
      }
    }
  }

  spans = mergeSmall(spans, text, min, max);

  return spans.map((span, ordinal) => {
    const content = text.slice(span.start, span.end);
    const prefix = [options.label, options.title, span.section.replace(/_/g, ' '), span.heading]
      .filter((p, i, all) => p && all.indexOf(p) === i)
      .join(' · ');
    return {
      ordinal,
      section: span.section,
      heading: span.heading,
      content,
      contentWithContext: `${prefix}\n${content}`,
      charStart: span.start,
      charEnd: span.end,
      tokenCount: estimateTokens(content),
    };
  });
}

/** Group the lines of an Experience section into one unit per role. */
function splitEntries(lines: Line[]): Line[][] {
  const entries: Line[][] = [];
  let current: Line[] = [];
  lines.forEach((line, i) => {
    const text = line.text.trim();
    const isBullet = BULLET.test(text);
    // A role starts at a non-bullet line that carries a date range, or at the
    // title line just above one ("Senior Engineer, Acme" / "2019 - 2024").
    const next = lines[i + 1]?.text.trim() ?? '';
    const startsEntry =
      text !== '' &&
      !isBullet &&
      (DATE_RANGE.test(text) ||
        (DATE_RANGE.test(next) &&
          !BULLET.test(next) &&
          !DATE_RANGE.test(lines[i - 1]?.text ?? '')));
    const previousWasHeader =
      current.length > 0 &&
      current.every((l) => !BULLET.test(l.text.trim())) &&
      current.filter((l) => l.text.trim()).length <= 2;
    if (startsEntry && current.some((l) => l.text.trim() !== '') && !previousWasHeader) {
      entries.push(current);
      current = [];
    }
    current.push(line);
  });
  if (current.length) entries.push(current);
  return entries;
}

/** Turn a run of lines into one or more spans that respect the token budget. */
function splitByBudget(
  lines: Line[],
  meta: Pick<Section, 'section' | 'heading'>,
  target: number,
  max: number,
  text: string,
  overlap: boolean,
): Span[] {
  const content = trimBlank(lines);
  if (content.length === 0) return [];
  const first = content[0] as Line;
  const last = content[content.length - 1] as Line;
  const whole: Span = {
    section: meta.section,
    heading: meta.heading,
    start: first.start,
    end: last.end,
  };
  if (estimateTokens(text.slice(whole.start, whole.end)) <= max) return [whole];

  // Too big: break very long lines into sentence-sized pieces first, then
  // pack pieces up to the target size.
  const pieces = content.flatMap((line) => splitLongLine(line, max));
  const spans: Span[] = [];
  let group: Line[] = [];
  const flush = () => {
    const kept = trimBlank(group);
    if (kept.length) {
      spans.push({
        section: meta.section,
        heading: meta.heading,
        start: (kept[0] as Line).start,
        end: (kept[kept.length - 1] as Line).end,
      });
    }
  };
  for (const piece of pieces) {
    const size = group.length ? estimateTokens(text.slice((group[0] as Line).start, piece.end)) : 0;
    if (group.length && size > target) {
      flush();
      // Carry the last piece forward so a thought is not cut cold.
      const tail = group[group.length - 1] as Line;
      const carry = overlap || BULLET.test(tail.text) ? [tail] : [];
      group = carry.length && estimateTokens(tail.text) < target / 2 ? carry : [];
    }
    group.push(piece);
  }
  flush();
  return spans;
}

/** Split one over-long line at sentence boundaries, then hard-split if needed. */
function splitLongLine(line: Line, max: number): Line[] {
  const maxChars = max * 4;
  if (line.text.length <= maxChars) return [line];
  const out: Line[] = [];
  let cursor = 0;
  while (cursor < line.text.length) {
    let end = Math.min(cursor + maxChars, line.text.length);
    if (end < line.text.length) {
      const window = line.text.slice(cursor, end);
      const sentence = Math.max(window.lastIndexOf('. '), window.lastIndexOf('; '));
      const space = window.lastIndexOf(' ');
      if (sentence > maxChars / 2) end = cursor + sentence + 1;
      else if (space > maxChars / 2) end = cursor + space;
    }
    out.push({
      text: line.text.slice(cursor, end),
      start: line.start + cursor,
      end: line.start + end,
    });
    cursor = end;
    while (line.text[cursor] === ' ') cursor++;
  }
  return out;
}

/** Fold fragments that are too small to retrieve well into a neighbour. */
function mergeSmall(spans: Span[], text: string, min: number, max: number): Span[] {
  const size = (s: Span) => estimateTokens(text.slice(s.start, s.end));
  const out: Span[] = [];
  for (const span of spans) {
    const prev = out[out.length - 1];
    const sameSection = prev && prev.section === span.section && prev.heading === span.heading;
    if (prev && sameSection && (size(span) < min || size(prev) < min)) {
      const merged = { ...prev, end: span.end };
      if (size(merged) <= max) {
        out[out.length - 1] = merged;
        continue;
      }
    }
    out.push(span);
  }
  return out;
}

function trimBlank(lines: Line[]): Line[] {
  let start = 0;
  let end = lines.length;
  while (start < end && (lines[start] as Line).text.trim() === '') start++;
  while (end > start && (lines[end - 1] as Line).text.trim() === '') end--;
  return lines.slice(start, end).map((line, i, all) => {
    // Trim leading spaces of the first line and trailing of the last so the
    // span has no ragged edges.
    let { start: s, end: e } = line;
    if (i === 0) s += line.text.length - line.text.trimStart().length;
    if (i === all.length - 1) e -= line.text.length - line.text.trimEnd().length;
    return { text: line.text, start: s, end: Math.max(e, s) };
  });
}

/** Baseline used by the eval to compare against section-aware chunking. */
export function chunkFixedSize(text: string, options: ChunkOptions): ChunkDraft[] {
  const size = (options.targetTokens ?? 300) * 4;
  const step = Math.floor(size * 0.85);
  const out: ChunkDraft[] = [];
  for (let start = 0; start < text.length; start += step) {
    const end = Math.min(start + size, text.length);
    const content = text.slice(start, end);
    out.push({
      ordinal: out.length,
      section: 'body',
      heading: null,
      content,
      contentWithContext: content,
      charStart: start,
      charEnd: end,
      tokenCount: estimateTokens(content),
    });
    if (end === text.length) break;
  }
  return out;
}
