import type { JobProfile, ResumeProfile, Verdict } from '@rolelens/shared';
import type { CitableDocument } from '../llm/llm.gateway';
import type { RetrievedChunk } from '../retrieval/retrieval.service';

export interface ContextDocument {
  label: string;
  title: string;
  kind: 'resume' | 'job';
  structured: ResumeProfile | JobProfile | null;
  /** Only for jobs that are the subject of the question. */
  detailed: boolean;
  fit: {
    score: number | null;
    mustHaveCoverage: number | null;
    requirements: { text: string; importance: string; verdict: Verdict; rationale: string }[];
  } | null;
}

/**
 * The stable part of the prompt: who the documents are and what the
 * structured analysis says. It sits right after the system prompt so that
 * follow-up questions can reuse it from the prompt cache.
 *
 * Why this exists next to retrieval: "what am I missing?" cannot be answered
 * by similarity search, because a missing skill is by definition not in the
 * resume. The requirement analysis answers it; retrieved passages supply the
 * evidence to cite.
 */
export function buildContextBlock(documents: ContextDocument[]): string {
  const parts: string[] = ['# Workspace summary', '', '## Documents'];
  for (const d of documents) parts.push(`- ${d.label}: ${d.title}`);
  if (!documents.some((d) => d.kind === 'resume'))
    parts.push('- (No resume has been uploaded yet.)');
  if (!documents.some((d) => d.kind === 'job'))
    parts.push('- (No job postings have been uploaded yet.)');

  for (const d of documents) {
    if (d.kind === 'resume') parts.push('', ...resumeBlock(d));
    else parts.push('', ...jobBlock(d));
  }
  return parts.join('\n');
}

function resumeBlock(d: ContextDocument): string[] {
  const out = [`## ${d.label}: ${d.title}`];
  const r = d.structured as ResumeProfile | null;
  if (!r) return [...out, '(No structured profile available; rely on the retrieved passages.)'];
  if (r.headline) out.push(`Headline: ${r.headline}`);
  if (r.total_years_experience !== null)
    out.push(`Professional experience: about ${r.total_years_experience} years`);
  if (r.roles.length) {
    out.push('Roles:');
    for (const role of r.roles.slice(0, 8)) {
      const dates = [role.start, role.end].filter(Boolean).join(' to ');
      out.push(
        `- ${role.title}${role.company ? `, ${role.company}` : ''}${dates ? ` (${dates})` : ''}`,
      );
    }
  }
  if (r.skills.length)
    out.push(
      `Skills listed: ${r.skills
        .slice(0, 60)
        .map((s) => s.name)
        .join(', ')}`,
    );
  if (r.education.length) out.push(`Education: ${r.education.slice(0, 4).join('; ')}`);
  if (r.certifications.length)
    out.push(`Certifications: ${r.certifications.slice(0, 6).join('; ')}`);
  return out;
}

function jobBlock(d: ContextDocument): string[] {
  const out = [`## ${d.label}: ${d.title}`];
  const j = d.structured as JobProfile | null;
  if (d.fit && d.fit.score !== null) {
    out.push(
      `Fit score: ${d.fit.score}/100 (must-have coverage ${d.fit.mustHaveCoverage ?? 'n/a'}/100). ` +
        'The score is computed from the requirement verdicts below: must-haves weigh 3, nice-to-haves 1; met = 1, partial = 0.5, missing = 0.',
    );
  }
  if (d.fit?.requirements.length) {
    // Other jobs are summarised so a cross-job question stays within budget.
    const shown = d.detailed
      ? d.fit.requirements
      : d.fit.requirements.filter((r) => r.verdict !== 'met').slice(0, 6);
    out.push(d.detailed ? 'Requirement analysis:' : 'Requirements not fully met:');
    for (const r of shown) {
      out.push(
        `- [${r.verdict}] (${r.importance.replace(/_/g, ' ')}) ${r.text}${d.detailed ? ` — ${r.rationale}` : ''}`,
      );
    }
    if (!shown.length) out.push('- (all requirements are met)');
  } else if (j?.requirements.length) {
    out.push('Requirements (not yet compared with the resume):');
    for (const r of j.requirements.slice(0, d.detailed ? 40 : 6)) {
      out.push(`- (${r.importance.replace(/_/g, ' ')}) ${r.text}`);
    }
  } else {
    out.push(
      '(No requirements could be identified in this posting; rely on the retrieved passages.)',
    );
  }
  return out;
}

/** Each retrieved passage becomes one citable document. */
export function toCitableDocuments(chunks: RetrievedChunk[]): CitableDocument[] {
  return chunks.map((c) => ({
    title: `${c.label} · ${c.section.replace(/_/g, ' ')}`,
    // Sent exactly as stored, so citation offsets map straight back to the source.
    text: c.content,
  }));
}

export interface QuestionParts {
  question: string;
  summary: string | null;
  unknownLabels: string[];
  availableJobLabels: string[];
  hasPassages: boolean;
  selectedJobLabel: string | null;
}

/** The volatile tail of the prompt. Notes are facts for the model, kept apart from the user's words. */
export function buildQuestion(p: QuestionParts): string {
  const notes: string[] = [];
  if (p.summary)
    notes.push(`<earlier_conversation_summary>\n${p.summary}\n</earlier_conversation_summary>`);
  if (p.unknownLabels.length) {
    notes.push(
      `<note>The user referred to ${p.unknownLabels.join(', ')}, which does not exist. Available postings: ${p.availableJobLabels.join(', ') || 'none'}.</note>`,
    );
  }
  if (p.selectedJobLabel)
    notes.push(
      `<note>The posting currently open in the user's view is ${p.selectedJobLabel}.</note>`,
    );
  if (!p.hasPassages) {
    notes.push(
      '<note>No passages in the documents matched this question. If the workspace summary does not answer it either, say the documents do not contain the answer.</note>',
    );
  }
  return [...notes, `<question>\n${p.question}\n</question>`].join('\n\n');
}
