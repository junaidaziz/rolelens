import type {
  FitVerdicts,
  Intent,
  JobExtraction,
  QueryAnalysis,
  ResumeProfile,
} from '@rolelens/shared';
import { BULLET, detectSections } from '../ingestion/sections';

/**
 * Rule-based stand-ins for the model, used when LLM_PROVIDER=fake. They are
 * deliberately simple: good enough to run the whole product without an API
 * key (tests, CI, a reviewer clicking around), not a substitute for a model.
 */

const STOPWORDS = new Set(
  'a an and are as at be by for from has have in is it its of on or that the this to was were will with you your our we they their experience experienced strong deep ideally including such other another using used years year plus etc ability able work working knowledge good solid'.split(
    ' ',
  ),
);

export function keywords(text: string): string[] {
  return (text.toLowerCase().match(/[a-z][a-z0-9+#.]*[a-z0-9+#]|[a-z]/g) ?? []).filter(
    (w) => w.length > 1 && !STOPWORDS.has(w),
  );
}

const bullets = (lines: { text: string }[]) =>
  lines
    .map((l) => l.text.trim())
    .filter((t) => BULLET.test(t))
    .map((t) => t.replace(BULLET, '').trim());

const categoryOf = (text: string): JobExtraction['requirements'][number]['category'] => {
  if (/\b(phd|degree|bsc|msc|bachelor|master)\b/i.test(text)) return 'education';
  if (/\bcertifi/i.test(text)) return 'certification';
  if (/\b\d+\+?\s*years?\b/i.test(text)) return 'experience';
  return 'skill';
};

export function fakeStructureJob(text: string): JobExtraction {
  const sections = detectSections(text, 'job');
  const lines = text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  const requirements: JobExtraction['requirements'] = [];
  for (const s of sections) {
    if (s.section !== 'requirements' && s.section !== 'nice_to_have') continue;
    for (const item of bullets(s.lines)) {
      requirements.push({
        text: item,
        importance: s.section === 'requirements' ? 'must_have' : 'nice_to_have',
        category: categoryOf(item),
      });
    }
  }
  // Unstructured posting: fall back to an inline "Requirements: a, b, c." list.
  if (requirements.length === 0) {
    const inline = /requirements?:\s*([^\n]+?)(?:\.\s|\.$|$)/i.exec(text)?.[1];
    for (const item of inline?.split(',') ?? []) {
      if (item.trim())
        requirements.push({ text: item.trim(), importance: 'must_have', category: 'skill' });
    }
    const years = /\b\d+\+?\s*years?[^.]*/i.exec(text)?.[0];
    if (years && requirements.length)
      requirements.push({ text: years.trim(), importance: 'must_have', category: 'experience' });
  }
  const first = lines[0] ?? '';
  const [title, inlineCompany] = first.split(/\s+at\s+|,\s+/);
  const second = lines[1] ?? '';
  return {
    title: (title ?? first).slice(0, 90) || null,
    company:
      inlineCompany?.replace(/\..*$/, '').slice(0, 60) ??
      (second.length < 50 && !/[.:]$/.test(second) ? second : null),
    location: null,
    seniority: /\b(senior|staff|principal|lead)\b/i.test(first)
      ? 'senior'
      : /\bjunior\b/i.test(first)
        ? 'junior'
        : null,
    requirements,
    responsibilities: sections
      .filter((s) => s.section === 'responsibilities')
      .flatMap((s) => bullets(s.lines)),
  };
}

export function fakeStructureResume(text: string): ResumeProfile {
  const sections = detectSections(text, 'resume');
  const lines = text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  const skills = sections
    .filter((s) => s.section === 'skills')
    .flatMap((s) => s.lines)
    .flatMap((l) => {
      const [category, list] = l.text.includes(':') ? l.text.split(':') : ['general', l.text];
      return (list ?? '').split(/[,;]/).map((name) => ({
        name: name.trim(),
        category: (category ?? 'general').trim().toLowerCase(),
      }));
    })
    .filter((s) => s.name);
  const years = text.match(/\b(19|20)\d{2}\b/g)?.map(Number) ?? [];
  const experienceYears = sections
    .filter((s) => s.section === 'experience')
    .flatMap((s) => s.lines.flatMap((l) => l.text.match(/\b(19|20)\d{2}\b/g) ?? []))
    .map(Number);
  const roles = sections
    .filter((s) => s.section === 'experience')
    .flatMap((s) => s.lines)
    .filter((l) => /,/.test(l.text) && !BULLET.test(l.text.trim()) && !/\d{4}/.test(l.text))
    .map((l) => {
      const [title, company] = l.text.split(',');
      return {
        title: (title ?? '').trim(),
        company: company?.trim() ?? null,
        start: null,
        end: null,
        highlights: [],
      };
    });
  return {
    name: lines[0] ?? null,
    headline: lines[1] ?? null,
    total_years_experience:
      experienceYears.length > 0
        ? new Date().getFullYear() - Math.min(...experienceYears)
        : years.length
          ? null
          : null,
    skills,
    roles,
    education: sections
      .filter((s) => s.section === 'education')
      .flatMap((s) => s.lines.map((l) => l.text.trim()).filter(Boolean)),
    certifications: sections
      .filter((s) => s.section === 'certifications')
      .flatMap((s) => s.lines.map((l) => l.text.trim()).filter(Boolean)),
  };
}

const OFF_TOPIC =
  /\b(weather|poem|joke|recipe|capital of|football|lottery|stock price|translate|horoscope|write (me )?(a |an )?(song|story|essay))\b/i;
const ORDINALS: Record<string, number> = { first: 1, second: 2, third: 3, fourth: 4, fifth: 5 };

export interface QueryAnalysisInput {
  question: string;
  history: { role: string; content: string }[];
  documents: { label: string; title: string; kind: string }[];
  selectedJobLabel: string | null;
}

export function fakeQueryAnalysis(input: QueryAnalysisInput): QueryAnalysis {
  const q = input.question;
  const jobs = input.documents.filter((d) => d.kind === 'job');
  const targets = new Set<string>();
  for (const m of q.matchAll(/\bjob\s*#?\s*(\d+)\b/gi)) targets.add(`Job #${m[1]}`);
  for (const [word, n] of Object.entries(ORDINALS)) {
    if (new RegExp(`\\b${word}\\s+(job|role|one|posting|position)\\b`, 'i').test(q))
      targets.add(`Job #${n}`);
  }
  for (const job of jobs) {
    const distinctive = keywords(job.title).filter((w) => w.length > 4);
    if (distinctive.some((w) => new RegExp(`\\b${w.replace(/[.+#]/g, '\\$&')}\\b`, 'i').test(q)))
      targets.add(job.label);
  }
  if (
    targets.size === 0 &&
    input.selectedJobLabel &&
    /\b(this|the) (role|job|position|posting)\b/i.test(q)
  ) {
    targets.add(input.selectedJobLabel);
  }

  let intent: Intent = 'other';
  if (/\b(interview|prepare|questions? (might|will|could))\b/i.test(q)) intent = 'interview_prep';
  else if (/\b(compare|which (job|role)|best fit|better fit|rank)\b/i.test(q)) intent = 'compare';
  else if (/\b(missing|gaps?|lack|don'?t have|need to learn)\b/i.test(q)) intent = 'gap';
  else if (/\b(align|alignment|match|relevant experience)\b/i.test(q))
    intent = 'experience_alignment';
  else if (/\b(fit|qualified|chances|suitable)\b/i.test(q)) intent = 'fit';
  else if (/\b(salary|location|remote|benefits|what does|where|when|who)\b/i.test(q))
    intent = 'document_lookup';
  else if (/^(hi|hello|hey|thanks|thank you)\b/i.test(q.trim())) intent = 'smalltalk';

  return {
    in_scope: !OFF_TOPIC.test(q),
    intent,
    standalone_query: q,
    target_job_labels: [...targets],
    needs_resume: intent !== 'document_lookup' || /\b(my|resume|cv|i )\b/i.test(q),
    search_queries: [q],
  };
}

export interface FitInput {
  requirements: { id: string; text: string; evidence: { chunk_id: string; text: string }[] }[];
}

export function fakeFitVerdicts(input: FitInput): FitVerdicts {
  return {
    verdicts: input.requirements.map((req) => {
      const terms = [...new Set(keywords(req.text))];
      const scored = req.evidence
        .map((e) => {
          const have = new Set(keywords(e.text));
          return { id: e.chunk_id, hits: terms.filter((t) => have.has(t)).length };
        })
        .sort((a, b) => b.hits - a.hits);
      const best = scored[0];
      const ratio = best && terms.length ? best.hits / terms.length : 0;
      const verdict = ratio >= 0.5 ? 'met' : ratio >= 0.2 ? 'partial' : 'missing';
      return {
        requirement_id: req.id,
        verdict,
        evidence_chunk_ids: verdict === 'missing' || !best ? [] : [best.id],
        rationale:
          verdict === 'missing'
            ? 'No matching evidence found in the resume.'
            : `Keyword overlap with the resume (${Math.round(ratio * 100)}% of key terms).`,
      };
    }),
  };
}
