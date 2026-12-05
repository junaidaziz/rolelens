'use client';

import { X } from 'lucide-react';
import { type ReactNode, useEffect, useId, useRef } from 'react';
import type { RetrievedChunkTrace } from '@rolelens/shared';
import { formatMs } from '@/lib/format';
import { useDocument, useTrace } from '@/lib/queries';
import { Button, Notice, Skeleton, cx } from './ui';

/** A panel that slides over the right edge. Escape or the backdrop closes it. */
function Drawer({
  title,
  subtitle,
  onClose,
  children,
}: {
  title: string;
  subtitle?: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const titleId = useId();
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    panel.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      previous?.focus(); // give focus back to whatever opened the drawer
    };
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-30 flex justify-end bg-black/30" onMouseDown={onClose}>
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        onMouseDown={(e) => e.stopPropagation()}
        className="flex h-full w-full max-w-xl flex-col bg-surface shadow-2xl outline-none"
      >
        <header className="flex items-start justify-between gap-3 border-b border-line px-5 py-4">
          <div className="min-w-0">
            <h2 id={titleId} className="truncate font-display text-xl">
              {title}
            </h2>
            {subtitle && <p className="truncate text-xs text-muted">{subtitle}</p>}
          </div>
          <Button variant="ghost" size="sm" aria-label="Close" onClick={onClose}>
            <X aria-hidden className="h-4 w-4" />
          </Button>
        </header>
        {/* Focusable so the content can be scrolled with the keyboard. */}
        <div
          tabIndex={0}
          role="region"
          aria-labelledby={titleId}
          className="min-h-0 flex-1 overflow-y-auto px-5 py-4 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent"
        >
          {children}
        </div>
      </div>
    </div>
  );
}

export interface ViewerTarget {
  documentId: string;
  /** Highlight this character range of the document... */
  range?: { start: number; end: number };
  /** ...or the whole of this chunk. */
  chunkId?: string;
}

/** The source document, scrolled to and highlighting the cited passage. */
export function DocumentViewer({
  wid,
  target,
  onClose,
}: {
  wid: string;
  target: ViewerTarget;
  onClose: () => void;
}) {
  const { data, isLoading, error } = useDocument(wid, target.documentId);
  const mark = useRef<HTMLElement>(null);

  const chunk = target.chunkId ? data?.chunks.find((c) => c.id === target.chunkId) : undefined;
  const range =
    target.range ?? (chunk ? { start: chunk.char_start, end: chunk.char_end } : undefined);
  const text = data?.raw_text ?? '';
  const valid = range && range.start >= 0 && range.end <= text.length && range.start < range.end;

  useEffect(() => {
    mark.current?.scrollIntoView({ block: 'center' });
  }, [data, range?.start]);

  return (
    <Drawer
      title={data?.title ?? 'Document'}
      subtitle={data ? `${data.label} · the text we extracted from your file` : undefined}
      onClose={onClose}
    >
      {isLoading && <Skeleton className="h-96" />}
      {error && (
        <Notice tone="error">This document could not be loaded. It may have been removed.</Notice>
      )}
      {data && (
        <>
          {range && !valid && (
            <Notice tone="warning">
              The cited passage could not be located; showing the whole document.
            </Notice>
          )}
          <div className="whitespace-pre-wrap font-mono text-[13px] leading-relaxed">
            {valid ? (
              <>
                {text.slice(0, range.start)}
                <mark ref={mark}>{text.slice(range.start, range.end)}</mark>
                {text.slice(range.end)}
              </>
            ) : (
              text
            )}
          </div>
        </>
      )}
    </Drawer>
  );
}

/** "How was this answered?": the retrieval and generation record for one answer. */
export function TraceDrawer({
  wid,
  messageId,
  onClose,
}: {
  wid: string;
  messageId: string;
  onClose: () => void;
}) {
  const { data: t, isLoading, error } = useTrace(wid, messageId);
  const stages = t
    ? (['query_analysis', 'retrieval', 'time_to_first_token', 'generation'] as const).filter(
        (k) => t.timings_ms[k] !== undefined,
      )
    : [];
  const longest = t ? Math.max(1, ...stages.map((k) => t.timings_ms[k] ?? 0)) : 1;
  const tokens =
    t?.usage.reduce(
      (n, u) => n + u.input_tokens + u.output_tokens + u.cache_read_tokens + u.cache_write_tokens,
      0,
    ) ?? 0;

  return (
    <Drawer
      title="How was this answered?"
      subtitle={t ? `Request ${t.request_id}` : undefined}
      onClose={onClose}
    >
      {isLoading && <Skeleton className="h-96" />}
      {error && <Notice tone="error">No record was found for this answer.</Notice>}
      {t && (
        <div className="flex flex-col gap-6 text-sm">
          <Section title="1. Understanding the question">
            {t.query_analysis ? (
              <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5">
                <Term name="Rewritten as">{t.query_analysis.standalone_query}</Term>
                <Term name="Intent">{t.query_analysis.intent.replace(/_/g, ' ')}</Term>
                <Term name="Postings">
                  {t.query_analysis.target_job_labels.join(', ') || 'all'}
                </Term>
                <Term name="In scope">
                  {t.query_analysis.in_scope ? 'yes' : 'no (redirected, no model call)'}
                </Term>
                <Term name="Searches">{t.query_analysis.search_queries.join(' · ')}</Term>
                {t.query_analysis.fallback && (
                  <Term name="Note">The analysis model failed; rules were used instead.</Term>
                )}
              </dl>
            ) : (
              <p className="text-muted">Not recorded.</p>
            )}
          </Section>

          <Section
            title={`2. Passages retrieved (${t.retrieved.filter((r) => r.used).length} used of ${t.retrieved.length} candidates)`}
          >
            {t.retrieved.length === 0 ? (
              <p className="text-muted">Nothing was retrieved for this question.</p>
            ) : (
              <ul className="flex flex-col gap-1.5">
                {t.retrieved.map((r) => (
                  <RetrievedRow key={r.chunk_id} row={r} />
                ))}
              </ul>
            )}
            {t.signals.retrieval_failed === true && (
              <Notice tone="warning">
                Retrieval failed; the answer used the document profiles only.
              </Notice>
            )}
          </Section>

          <Section title="3. Time per stage">
            <ul className="flex flex-col gap-1.5">
              {stages.map((k) => (
                <li key={k} className="grid grid-cols-[9rem_1fr_4rem] items-center gap-2">
                  <span className="text-muted">{k.replace(/_/g, ' ')}</span>
                  <span className="h-2 overflow-hidden rounded-full bg-sunken">
                    <span
                      className="block h-full rounded-full bg-accent"
                      style={{ width: `${((t.timings_ms[k] ?? 0) / longest) * 100}%` }}
                    />
                  </span>
                  <span className="text-right tabular-nums">{formatMs(t.timings_ms[k] ?? 0)}</span>
                </li>
              ))}
            </ul>
            <p className="mt-2 text-muted">Total {formatMs(t.timings_ms.total ?? 0)}</p>
          </Section>

          <Section title="4. Model usage">
            <table className="w-full text-left">
              <thead className="text-xs text-muted">
                <tr>
                  <th className="pb-1 font-medium">Call</th>
                  <th className="pb-1 font-medium">Model</th>
                  <th className="pb-1 text-right font-medium">In</th>
                  <th className="pb-1 text-right font-medium">Cached</th>
                  <th className="pb-1 text-right font-medium">Out</th>
                </tr>
              </thead>
              <tbody className="tabular-nums">
                {t.usage.map((u, i) => (
                  <tr key={i} className="border-t border-line">
                    <td className="py-1">{u.purpose.replace(/_/g, ' ')}</td>
                    <td className="py-1 text-muted">{u.model}</td>
                    <td className="py-1 text-right">{u.input_tokens.toLocaleString('en')}</td>
                    <td className="py-1 text-right">{u.cache_read_tokens.toLocaleString('en')}</td>
                    <td className="py-1 text-right">{u.output_tokens.toLocaleString('en')}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="mt-2 text-muted">
              {tokens.toLocaleString('en')} tokens · estimated cost ${t.cost_usd.toFixed(4)} ·
              prompt {t.prompt_versions.chat}
            </p>
          </Section>

          <Section title="5. Quality signals">
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5">
              <Term name="Citations">{String(t.signals.citations ?? 0)}</Term>
              <Term name="Citations rejected">{String(t.signals.citations_dropped ?? 0)}</Term>
              <Term name="Answer without sources">
                {t.signals.uncited_answer ? 'yes — verify it' : 'no'}
              </Term>
              <Term name="Passages cut for space">
                {String(t.signals.chunks_dropped_for_budget ?? 0)}
              </Term>
            </dl>
          </Section>
        </div>
      )}
    </Drawer>
  );
}

function RetrievedRow({ row: r }: { row: RetrievedChunkTrace }) {
  return (
    <li
      className={cx(
        'rounded-lg border p-2',
        // Unused passages are told apart by border and label, not by fading the text.
        r.used ? 'border-accent bg-accent-soft' : 'border-dashed border-line',
      )}
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs">
        <span className="font-semibold">
          {r.label} · {r.section.replace(/_/g, ' ')}
        </span>
        <span className="text-muted">
          {r.used ? (r.pinned ? 'used (pinned: requirements)' : 'used') : 'not used'}
        </span>
        <span className="ml-auto flex gap-3 tabular-nums text-muted">
          <span title="Rank in vector (meaning) search">vec {r.vector_rank ?? '–'}</span>
          <span title="Rank in keyword search">kw {r.keyword_rank ?? '–'}</span>
          <span title="Cosine similarity">sim {r.similarity?.toFixed(2) ?? '–'}</span>
          <span title="Fused score (reciprocal rank fusion)">rrf {r.rrf_score.toFixed(4)}</span>
        </span>
      </div>
      <p className="mt-1 line-clamp-2 text-xs text-muted">{r.preview}</p>
    </li>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section>
      <h3 className="mb-2 font-semibold">{title}</h3>
      {children}
    </section>
  );
}

function Term({ name, children }: { name: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-muted">{name}</dt>
      <dd className="min-w-0 break-words">{children}</dd>
    </>
  );
}
