import type { DocumentKind } from '@rolelens/shared';

export interface Line {
  text: string;
  /** Offset of the first character in the document. */
  start: number;
  /** Offset just past the last character (excludes the newline). */
  end: number;
}

export interface Section {
  section: string;
  heading: string | null;
  /** Body lines, excluding the heading line itself. */
  lines: Line[];
}

export const BULLET = /^\s*([-*\u2022\u00b7\u25aa\u25e6\u2023\u2013]|\d{1,2}[.)])\s+/;

// Order matters: the first match wins, so more specific entries come first
// ("preferred qualifications" must not match plain "qualifications").
const VOCABULARY: [section: string, patterns: RegExp][] = [
  [
    'nice_to_have',
    /\b(nice[- ]to[- ]haves?|preferred|bonus|pluses|a plus|desirable|good to have)\b/,
  ],
  [
    'boilerplate',
    /\b(equal opportunity|eeo|diversity|accommodation|privacy notice|how to apply|application process)\b/,
  ],
  ['benefits', /\b(benefits|perks|what we offer|we offer|compensation|salary)\b/],
  [
    'requirements',
    /\b(requirements?|qualifications?|what you('ll| will)? (need|bring)|what we('re| are) looking for|must[- ]haves?|you have|about you|who you are|skills (and|&) experience)\b/,
  ],
  [
    'responsibilities',
    /\b(responsibilities|what you('ll| will) do|the role|your role|duties|about the (role|job|position)|role overview|job description)\b/,
  ],
  [
    'about',
    /\b(about (us|the company|the team)|who we are|our (company|mission|team)|company overview)\b/,
  ],
  ['experience', /\b(experience|work history|employment|career history)\b/],
  ['education', /\b(education|academic)\b/],
  ['certifications', /\b(certifications?|licenses?|certificates?)\b/],
  ['projects', /\b(projects?|portfolio|open source)\b/],
  ['skills', /\b(skills|competenc(ies|e)|technologies|tech stack|tools)\b/],
  ['summary', /\b(summary|profile|objective|about me|overview)\b/],
  ['languages', /^languages?$/],
  ['awards', /\b(awards?|honou?rs|achievements|publications?)\b/],
];

export function splitLines(text: string): Line[] {
  const lines: Line[] = [];
  let offset = 0;
  for (const raw of text.split('\n')) {
    lines.push({ text: raw, start: offset, end: offset + raw.length });
    offset += raw.length + 1;
  }
  return lines;
}

/** Returns the section a heading introduces, or null if the line is not a heading. */
export function classifyHeading(line: string, next: string | undefined): string | null {
  const text = line.trim();
  if (text.length < 3 || text.length > 60) return null;
  if (BULLET.test(text) || /[.,;]$/.test(text)) return null;
  const words = text.split(/\s+/);
  if (words.length > 7) return null;

  const bare = text
    .replace(/[:\-\u2013\u2014#*_]+$/g, '')
    .replace(/^[#*_\s]+/, '')
    .trim()
    .toLowerCase();
  const known = VOCABULARY.find(([, pattern]) => pattern.test(bare))?.[0];

  const letters = text.replace(/[^A-Za-z]/g, '');
  const allCaps = letters.length >= 3 && letters === letters.toUpperCase();
  const endsWithColon = text.endsWith(':');
  const markdown = /^#{1,4}\s/.test(text) || /^\*\*.+\*\*$/.test(text);
  const followedByBody =
    next === undefined || next.trim() === '' || BULLET.test(next) || next.length > 0;

  // A known word alone is not enough ("5 years of experience" is a sentence),
  // so require a heading-like shape as well.
  const headingShaped =
    allCaps || endsWithColon || markdown || (words.length <= 4 && /^[A-Z]/.test(text));
  if (known && headingShaped && followedByBody) return known;
  if ((allCaps && words.length <= 5) || markdown) return 'other';
  return null;
}

/** Split a document into sections by its headings. */
export function detectSections(text: string, kind: DocumentKind): Section[] {
  const lines = splitLines(text);
  const sections: Section[] = [];
  // Text before the first heading: contact block on a resume, intro on a job post.
  let current: Section = {
    section: kind === 'resume' ? 'summary' : 'about',
    heading: null,
    lines: [],
  };

  lines.forEach((line, i) => {
    const section = classifyHeading(line.text, lines[i + 1]?.text);
    if (section) {
      sections.push(current);
      current = { section, heading: cleanHeading(line.text), lines: [] };
    } else {
      current.lines.push(line);
    }
  });
  sections.push(current);

  return sections.filter((s) => s.lines.some((l) => l.text.trim() !== ''));
}

function cleanHeading(text: string): string {
  return text
    .trim()
    .replace(/^[#*_\s]+/, '')
    .replace(/[:*_\s]+$/, '');
}
