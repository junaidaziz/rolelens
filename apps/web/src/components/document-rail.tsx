'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, FileText, Plus, RotateCw, Trash2 } from 'lucide-react';
import type { DocumentDto, FitReportDto } from '@rolelens/shared';
import { api } from '@/lib/api';
import { STATUS_LABEL, STATUS_PROGRESS, isProcessing, scoreTone } from '@/lib/format';
import { keys } from '@/lib/queries';
import { Button, cx } from './ui';

interface Props {
  wid: string;
  documents: DocumentDto[];
  reports: FitReportDto[];
  selectedJobId: string | null;
  maxJobs: number;
  onSelectJob: (id: string | null) => void;
  onOpenDocument: (id: string) => void;
  onAdd: (kind: 'resume' | 'job') => void;
}

const TONE_TEXT = {
  strong: 'text-met',
  medium: 'text-partial',
  weak: 'text-missing',
  none: 'text-muted',
};

/** The left rail: the resume and the numbered job postings, with their status. */
export function DocumentRail({
  wid,
  documents,
  reports,
  selectedJobId,
  maxJobs,
  onSelectJob,
  onOpenDocument,
  onAdd,
}: Props) {
  const resume = documents.find((d) => d.kind === 'resume');
  const jobs = documents.filter((d) => d.kind === 'job');
  const report = (id: string) => reports.find((r) => r.job_document_id === id);

  return (
    <nav aria-label="Your documents" className="flex flex-col gap-6">
      <section>
        <h2 className="mb-2 text-xs font-semibold uppercase tracking-wider text-muted">
          Your resume
        </h2>
        {resume ? (
          <DocumentRow wid={wid} doc={resume} onOpen={() => onOpenDocument(resume.id)}>
            <Button variant="ghost" size="sm" onClick={() => onAdd('resume')}>
              Replace
            </Button>
          </DocumentRow>
        ) : (
          <Button variant="primary" className="w-full" onClick={() => onAdd('resume')}>
            <Plus aria-hidden className="h-4 w-4" /> Add your resume
          </Button>
        )}
      </section>

      <section>
        <div className="mb-2 flex items-center justify-between">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-muted">
            Job postings{' '}
            <span className="font-normal">
              ({jobs.length}/{maxJobs})
            </span>
          </h2>
        </div>
        <ul className="flex flex-col gap-2">
          {jobs.map((job) => {
            const r = report(job.id);
            const score = r?.status === 'ready' ? r.score : null;
            return (
              <li key={job.id}>
                <DocumentRow
                  wid={wid}
                  doc={job}
                  selected={job.id === selectedJobId}
                  onSelect={job.status === 'ready' ? () => onSelectJob(job.id) : undefined}
                  onOpen={() => onOpenDocument(job.id)}
                  onDeleted={() => job.id === selectedJobId && onSelectJob(null)}
                  badge={
                    job.status === 'ready' && r ? (
                      <span
                        className={cx(
                          'text-sm font-semibold tabular-nums',
                          TONE_TEXT[scoreTone(score)],
                        )}
                      >
                        {r.status === 'ready' ? (score ?? '-') : '...'}
                      </span>
                    ) : null
                  }
                />
              </li>
            );
          })}
        </ul>
        <Button
          className="mt-2 w-full"
          disabled={jobs.length >= maxJobs}
          title={jobs.length >= maxJobs ? `You can compare up to ${maxJobs} postings` : undefined}
          onClick={() => onAdd('job')}
        >
          <Plus aria-hidden className="h-4 w-4" /> Add a job posting
        </Button>
      </section>
    </nav>
  );
}

function DocumentRow({
  wid,
  doc,
  selected,
  badge,
  children,
  onSelect,
  onOpen,
  onDeleted,
}: {
  wid: string;
  doc: DocumentDto;
  selected?: boolean;
  badge?: React.ReactNode;
  children?: React.ReactNode;
  onSelect?: () => void;
  onOpen: () => void;
  onDeleted?: () => void;
}) {
  const queryClient = useQueryClient();
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: keys.documents(wid) });
    void queryClient.invalidateQueries({ queryKey: keys.fit(wid) });
  };
  const remove = useMutation({
    mutationFn: () => api.deleteDocument(wid, doc.id),
    onSuccess: () => {
      onDeleted?.();
      refresh();
    },
  });
  const retry = useMutation({
    mutationFn: () => api.retryDocument(wid, doc.id),
    onSuccess: refresh,
  });
  const busy = isProcessing(doc.status);
  const injection = doc.warnings.find((w) => w.code === 'POSSIBLE_INJECTION');
  const otherWarnings = doc.warnings.filter((w) => w.code !== 'POSSIBLE_INJECTION');

  return (
    <div
      className={cx(
        'rounded-xl border bg-surface p-3 transition-colors',
        selected ? 'border-accent ring-1 ring-accent' : 'border-line',
      )}
    >
      <div className="flex items-start gap-2">
        <button
          type="button"
          onClick={onSelect ?? onOpen}
          aria-current={selected ? 'true' : undefined}
          className="min-w-0 flex-1 text-left"
          title={onSelect ? 'Show the fit analysis' : 'Open the document'}
        >
          <span className="block text-xs font-semibold text-muted">{doc.label}</span>
          <span className="block truncate text-sm font-medium">{doc.title}</span>
        </button>
        {badge}
      </div>

      {busy && (
        <div
          className="mt-2"
          role="status"
          aria-label={`${doc.label}: ${STATUS_LABEL[doc.status]}`}
        >
          <div className="h-1 overflow-hidden rounded-full bg-sunken">
            <div
              className="h-full rounded-full bg-accent transition-all duration-500"
              style={{ width: `${STATUS_PROGRESS[doc.status]}%` }}
            />
          </div>
          <p className="mt-1 text-xs text-muted">{STATUS_LABEL[doc.status]}</p>
        </div>
      )}

      {doc.status === 'failed' && (
        <div role="alert" className="mt-2 rounded-lg bg-missing-soft p-2 text-xs text-missing">
          <p>{doc.error_message ?? 'This document could not be processed.'}</p>
          {(doc.error_code === 'EMBEDDING_ERROR' || doc.error_code === 'INTERNAL') && (
            <Button
              size="sm"
              className="mt-2"
              busy={retry.isPending}
              onClick={() => retry.mutate()}
            >
              <RotateCw aria-hidden className="h-3.5 w-3.5" /> Retry
            </Button>
          )}
        </div>
      )}

      {injection && (
        <p className="mt-2 flex items-start gap-1.5 rounded-lg bg-partial-soft p-2 text-xs text-partial">
          <AlertTriangle aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>{injection.message}</span>
        </p>
      )}
      {otherWarnings.map((w) => (
        <p key={w.code} className="mt-2 text-xs text-muted">
          {w.message}
        </p>
      ))}

      <div className="mt-2 flex items-center gap-1">
        {doc.status === 'ready' && (
          <Button variant="ghost" size="sm" onClick={onOpen}>
            <FileText aria-hidden className="h-3.5 w-3.5" /> View
          </Button>
        )}
        {children}
        <Button
          variant="ghost"
          size="sm"
          className="ml-auto"
          aria-label={`Remove ${doc.label}`}
          busy={remove.isPending}
          onClick={() => remove.mutate()}
        >
          {!remove.isPending && <Trash2 aria-hidden className="h-3.5 w-3.5" />}
        </Button>
      </div>
    </div>
  );
}
