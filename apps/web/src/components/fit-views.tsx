'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, ChevronDown, MessageSquareText, RotateCw } from 'lucide-react';
import { useState } from 'react';
import type { FitReportDto, FitRequirementDto } from '@rolelens/shared';
import { api } from '@/lib/api';
import { SCORE_WORD, scoreTone } from '@/lib/format';
import { keys } from '@/lib/queries';
import { Button, EmptyState, Notice, ScoreRing, Skeleton, Spinner, VerdictChip, cx } from './ui';

const count = (r: FitReportDto, verdict: FitRequirementDto['verdict']) =>
  r.requirements.filter((x) => x.verdict === verdict).length;

/** All jobs at a glance, best fit first. */
export function FitOverview({
  reports,
  onSelect,
}: {
  reports: FitReportDto[];
  onSelect: (jobId: string) => void;
}) {
  const ranked = [...reports].sort((a, b) => (b.score ?? -1) - (a.score ?? -1));
  return (
    <div className="flex flex-col gap-4">
      <header>
        <h1 className="font-display text-3xl">How you fit</h1>
        <p className="mt-1 text-sm text-muted">
          Each posting compared with your resume, requirement by requirement. Best fit first.
        </p>
      </header>
      <ul className="grid gap-3 lg:grid-cols-2">
        {ranked.map((r) => (
          <li key={r.job_document_id}>
            <button
              type="button"
              onClick={() => onSelect(r.job_document_id)}
              className="group flex w-full items-center gap-4 rounded-2xl border border-line bg-surface p-4 text-left transition-shadow hover:shadow-md"
            >
              {r.status === 'ready' ? (
                <ScoreRing score={r.score} />
              ) : (
                <Skeleton className="h-16 w-16 rounded-full" />
              )}
              <div className="min-w-0 flex-1">
                <p className="text-xs font-semibold text-muted">{r.label}</p>
                <p className="line-clamp-2 font-medium leading-snug">{r.title}</p>
                {r.status === 'ready' ? (
                  r.score === null ? (
                    <p className="mt-1 text-sm text-muted">
                      No clear requirements found in this posting.
                    </p>
                  ) : (
                    <p className="mt-1 text-sm text-muted">
                      {SCORE_WORD[scoreTone(r.score)]} · {count(r, 'met')} met,{' '}
                      {count(r, 'partial')} partial, {count(r, 'missing')} missing
                    </p>
                  )
                ) : r.status === 'failed' ? (
                  <p className="mt-1 text-sm text-missing">The analysis failed. Open to retry.</p>
                ) : (
                  <p className="mt-1 text-sm text-muted">Comparing with your resume...</p>
                )}
              </div>
              <ArrowRight
                aria-hidden
                className="h-4 w-4 shrink-0 text-muted transition-transform group-hover:translate-x-0.5"
              />
            </button>
          </li>
        ))}
      </ul>
      <ScoreExplanation />
    </div>
  );
}

export function ScoreExplanation() {
  return (
    <details className="rounded-xl border border-line bg-surface p-4 text-sm">
      <summary className="cursor-pointer font-medium">How is the score calculated?</summary>
      <div className="mt-3 flex flex-col gap-2 text-muted">
        <p>
          The AI reads each requirement and decides whether your resume shows it (
          <strong>met</strong>), partly shows it (<strong>partial</strong>) or does not (
          <strong>missing</strong>), and must point to the passage that proves it. A verdict without
          real evidence is counted as missing.
        </p>
        <p>
          The number itself is plain arithmetic, not an AI opinion: must-haves count 3,
          nice-to-haves count 1; met = 1, partial = 0.5, missing = 0. Score = points earned ÷ points
          possible.
        </p>
        <p>
          It describes how these two documents line up. It does not predict whether you will get an
          interview.
        </p>
      </div>
    </details>
  );
}

interface DetailProps {
  wid: string;
  report: FitReportDto | undefined;
  hasResume: boolean;
  onBack: () => void;
  onOpenEvidence: (documentId: string, chunkId: string) => void;
  onAsk: (question: string) => void;
}

/** One job: the score and the evidence behind every requirement. */
export function JobDetail({ wid, report, hasResume, onBack, onOpenEvidence, onAsk }: DetailProps) {
  const queryClient = useQueryClient();
  const regenerate = useMutation({
    mutationFn: () => api.regenerateFit(wid, report?.job_document_id as string),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: keys.fit(wid) }),
  });

  if (!hasResume) {
    return (
      <EmptyState title="Add your resume to see how you fit">
        The posting is ready. It will be compared with your resume as soon as you add one.
      </EmptyState>
    );
  }
  if (!report || report.status === 'pending' || report.status === 'stale') {
    return (
      <div className="flex flex-col gap-4">
        <Spinner label="Comparing this posting with your resume..." />
        <Skeleton className="h-24" />
        <Skeleton className="h-40" />
      </div>
    );
  }

  const groups = [
    { title: 'Must-haves', items: report.requirements.filter((r) => r.importance === 'must_have') },
    {
      title: 'Nice-to-haves',
      items: report.requirements.filter((r) => r.importance === 'nice_to_have'),
    },
  ].filter((g) => g.items.length);

  return (
    <div className="flex flex-col gap-5">
      <button
        type="button"
        onClick={onBack}
        className="self-start text-sm text-muted hover:text-ink"
      >
        Back to all postings
      </button>
      <header className="flex items-center gap-5">
        <ScoreRing score={report.score} size={96} />
        <div className="min-w-0">
          <p className="text-xs font-semibold text-muted">{report.label}</p>
          <h1 className="font-display text-2xl leading-tight sm:text-3xl">{report.title}</h1>
          {report.score !== null && (
            <p className="mt-1 text-sm text-muted">
              {SCORE_WORD[scoreTone(report.score)]}
              {report.must_have_coverage !== null &&
                ` · must-haves covered: ${report.must_have_coverage}%`}
            </p>
          )}
        </div>
      </header>

      {report.status === 'failed' && (
        <Notice tone="error">
          <p>The analysis could not be completed.</p>
          <Button
            size="sm"
            className="mt-2"
            busy={regenerate.isPending}
            onClick={() => regenerate.mutate()}
          >
            <RotateCw aria-hidden className="h-3.5 w-3.5" /> Try again
          </Button>
        </Notice>
      )}

      {report.status === 'ready' && report.requirements.length === 0 && (
        <EmptyState title="No clear requirements in this posting">
          This posting does not list specific requirements, so there is nothing to score. You can
          still ask questions about it in the chat.
        </EmptyState>
      )}

      {groups.map((group) => (
        <section key={group.title} aria-label={group.title}>
          <h2 className="mb-2 text-xs font-semibold uppercase tracking-wider text-muted">
            {group.title} <span className="font-normal">({group.items.length})</span>
          </h2>
          <ul className="flex flex-col gap-2">
            {group.items.map((r) => (
              <RequirementRow
                key={r.id}
                requirement={r}
                label={report.label}
                onOpenEvidence={onOpenEvidence}
                onAsk={onAsk}
              />
            ))}
          </ul>
        </section>
      ))}

      {report.requirements.length > 0 && <ScoreExplanation />}
    </div>
  );
}

function RequirementRow({
  requirement: r,
  label,
  onOpenEvidence,
  onAsk,
}: {
  requirement: FitRequirementDto;
  label: string;
  onOpenEvidence: (documentId: string, chunkId: string) => void;
  onAsk: (question: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const question =
    r.verdict === 'met'
      ? `How should I talk about "${r.text}" in an interview for ${label}?`
      : `How can I close the gap on "${r.text}" for ${label}?`;
  return (
    <li className="rounded-xl border border-line bg-surface">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-start gap-3 p-3 text-left"
      >
        <span className="mt-0.5 shrink-0">
          <VerdictChip verdict={r.verdict} />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-medium">{r.text}</span>
          <span className="mt-0.5 block text-sm text-muted">{r.rationale}</span>
        </span>
        <ChevronDown
          aria-hidden
          className={cx(
            'mt-1 h-4 w-4 shrink-0 text-muted transition-transform',
            open && 'rotate-180',
          )}
        />
      </button>
      {open && (
        <div className="flex flex-col gap-2 border-t border-line p-3">
          {r.evidence.length ? (
            r.evidence.map((e) => (
              <button
                key={e.chunk_id}
                type="button"
                onClick={() => onOpenEvidence(e.document_id, e.chunk_id)}
                className="rounded-lg bg-sunken p-3 text-left text-sm hover:ring-1 hover:ring-accent"
              >
                <span className="mb-1 block text-xs font-semibold text-muted">
                  From your resume · open in context
                </span>
                <span className="line-clamp-4 whitespace-pre-line">{e.quote}</span>
              </button>
            ))
          ) : (
            <p className="text-sm text-muted">Nothing in your resume was found to support this.</p>
          )}
          <Button variant="ghost" size="sm" className="self-start" onClick={() => onAsk(question)}>
            <MessageSquareText aria-hidden className="h-3.5 w-3.5" /> Ask about this
          </Button>
        </div>
      )}
    </li>
  );
}
