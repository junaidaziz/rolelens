'use client';

import { Activity, ArrowUp, Copy, RotateCw, Square, ThumbsDown, ThumbsUp } from 'lucide-react';
import { type FormEvent, type KeyboardEvent, useEffect, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import type { CitationDto, DocumentDto } from '@rolelens/shared';
import { linkCitations } from '@/lib/format';
import { type ChatMessage, useChat } from '@/lib/use-chat';
import { Button, Notice, Spinner, cx } from './ui';

const STAGE_LABEL = {
  analyzing: 'Understanding your question...',
  retrieving: 'Searching your documents...',
  generating: 'Writing the answer...',
};

interface Props {
  wid: string;
  cid: string;
  documents: DocumentDto[];
  selectedJob: DocumentDto | null;
  maxChars: number;
  /** A question pushed in from elsewhere ("Ask about this"). */
  queued: { text: string; nonce: number } | null;
  onOpenCitation: (citation: CitationDto) => void;
  onOpenTrace: (messageId: string) => void;
}

export function suggestionsFor(
  documents: DocumentDto[],
  selectedJob: DocumentDto | null,
): string[] {
  const ready = documents.filter((d) => d.status === 'ready');
  const jobs = ready.filter((d) => d.kind === 'job');
  const hasResume = ready.some((d) => d.kind === 'resume');
  const target = selectedJob?.label ?? jobs[0]?.label;
  if (!hasResume && target)
    return [
      `What are the key requirements for ${target}?`,
      `What does ${target} say about the team and the role?`,
    ];
  if (hasResume && !target)
    return ['Summarise my strongest skills', 'Which roles would my experience suit?'];
  if (!target) return [];
  const out = [
    `What skills am I missing for ${target}?`,
    `How does my experience align with ${target}?`,
    `Help me prepare for an interview for ${target}`,
  ];
  if (jobs.length > 1) out.push('Which posting is the best fit for me, and why?');
  return out;
}

export function ChatPanel({
  wid,
  cid,
  documents,
  selectedJob,
  maxChars,
  queued,
  onOpenCitation,
  onOpenTrace,
}: Props) {
  const chat = useChat(wid, cid);
  const [draft, setDraft] = useState('');
  const scroller = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const ready = documents.filter((d) => d.status === 'ready');
  const processing = documents.some((d) => d.status !== 'ready' && d.status !== 'failed');
  const canAsk = ready.length > 0;
  const tooLong = draft.length > maxChars;

  // Keep the newest text in view while it streams.
  const last = chat.messages.at(-1);
  useEffect(() => {
    scroller.current?.scrollTo({ top: scroller.current.scrollHeight });
  }, [chat.messages.length, last?.content, last?.stage]);

  const { send } = chat;
  const selectedId = selectedJob?.id ?? null;
  const handled = useRef(0);
  useEffect(() => {
    if (queued && queued.nonce !== handled.current && canAsk && !chat.busy) {
      handled.current = queued.nonce;
      void send(queued.text, selectedId);
    }
  }, [queued, canAsk, chat.busy, send, selectedId]);

  const submit = (e?: FormEvent) => {
    e?.preventDefault();
    if (!draft.trim() || tooLong || chat.busy || !canAsk) return;
    void send(draft, selectedId);
    setDraft('');
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    // Enter sends; Shift+Enter adds a line. Ignore Enter while an IME is composing.
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      submit();
    }
  };

  const retry = (index: number) => {
    const question = chat.messages[index - 1];
    if (question?.role === 'user') void send(question.content, selectedId);
  };

  const suggestions = suggestionsFor(documents, selectedJob);

  return (
    <section aria-label="Chat" className="flex h-full min-h-0 flex-col">
      <header className="border-b border-line px-4 py-3">
        <h2 className="font-display text-xl">Ask RoleLens</h2>
        <p className="text-xs text-muted">
          {selectedJob
            ? `Focused on ${selectedJob.label}: ${selectedJob.title}`
            : 'Answers come from your documents. Open a citation to see its source.'}
        </p>
      </header>

      <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
        {chat.loading ? (
          <Spinner label="Loading the conversation..." />
        ) : chat.loadError ? (
          <Notice tone="error">
            The conversation could not be loaded. Reload the page to try again.
          </Notice>
        ) : chat.messages.length === 0 ? (
          <div className="flex h-full flex-col justify-end gap-3">
            {!canAsk ? (
              <p className="text-sm text-muted">
                {processing
                  ? 'Your documents are being processed. You can ask questions when processing finishes.'
                  : 'Add a resume or a job posting to start asking questions.'}
              </p>
            ) : (
              <>
                <p className="text-sm text-muted">Try one of these:</p>
                <ul className="flex flex-col gap-2">
                  {suggestions.map((s) => (
                    <li key={s}>
                      <button
                        type="button"
                        onClick={() => void send(s, selectedId)}
                        className="w-full rounded-xl border border-line bg-surface px-3 py-2 text-left text-sm hover:border-accent"
                      >
                        {s}
                      </button>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </div>
        ) : (
          <ol className="flex flex-col gap-4">
            {chat.messages.map((m, i) => (
              <li key={m.id}>
                {m.role === 'user' ? (
                  <div className="ml-8 rounded-2xl rounded-br-md bg-accent-soft px-4 py-2.5 text-sm whitespace-pre-wrap">
                    {m.content}
                  </div>
                ) : (
                  <AssistantMessage
                    message={m}
                    canRetry={!chat.busy && i === chat.messages.length - 1}
                    onRetry={() => retry(i)}
                    onOpenCitation={onOpenCitation}
                    onOpenTrace={onOpenTrace}
                    onFeedback={(v) => void chat.setFeedback(m.id, v)}
                  />
                )}
              </li>
            ))}
          </ol>
        )}
      </div>

      <form onSubmit={submit} className="border-t border-line p-3">
        <div
          className={cx(
            'flex items-end gap-2 rounded-2xl border bg-surface p-2',
            tooLong ? 'border-missing' : 'border-line focus-within:border-accent',
          )}
        >
          <label htmlFor="chat-input" className="sr-only">
            Your question
          </label>
          <textarea
            id="chat-input"
            ref={input}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={onKeyDown}
            rows={Math.min(6, Math.max(1, draft.split('\n').length))}
            disabled={!canAsk}
            placeholder={
              canAsk ? 'Ask about fit, gaps or interview prep...' : 'Add a document first'
            }
            className="max-h-40 flex-1 resize-none bg-transparent px-2 py-1.5 text-sm outline-none placeholder:text-muted disabled:cursor-not-allowed"
          />
          {chat.busy ? (
            <Button variant="secondary" size="sm" aria-label="Stop the answer" onClick={chat.stop}>
              <Square aria-hidden className="h-4 w-4" />
            </Button>
          ) : (
            <Button
              variant="primary"
              size="sm"
              type="submit"
              aria-label="Send"
              disabled={!draft.trim() || tooLong || !canAsk}
            >
              <ArrowUp aria-hidden className="h-4 w-4" />
            </Button>
          )}
        </div>
        <p
          className={cx('mt-1 px-2 text-xs', tooLong ? 'text-missing' : 'text-muted')}
          aria-live="polite"
        >
          {tooLong
            ? `Too long by ${(draft.length - maxChars).toLocaleString('en')} characters.`
            : 'Enter to send, Shift+Enter for a new line. AI answers can be wrong; check the sources.'}
        </p>
      </form>
    </section>
  );
}

function AssistantMessage({
  message: m,
  canRetry,
  onRetry,
  onOpenCitation,
  onOpenTrace,
  onFeedback,
}: {
  message: ChatMessage;
  canRetry: boolean;
  onRetry: () => void;
  onOpenCitation: (c: CitationDto) => void;
  onOpenTrace: (id: string) => void;
  onFeedback: (value: 'up' | 'down' | null) => void;
}) {
  const [copied, setCopied] = useState(false);
  const streaming = m.status === 'streaming';
  const byIndex = new Map(m.citations.map((c) => [c.index, c]));
  const text = linkCitations(m.content, new Set(byIndex.keys()));

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(m.content.replace(/\s?\[\d{1,2}\]/g, ''));
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* clipboard can be blocked; nothing to do */
    }
  };

  return (
    <article className="mr-4" aria-busy={streaming}>
      {m.stage && !m.content && <Spinner label={STAGE_LABEL[m.stage]} />}
      {/* aria-live lets screen readers hear the answer as it arrives. */}
      <div
        aria-live="polite"
        className={cx('prose-answer text-sm', streaming && m.content && 'streaming-caret')}
      >
        <ReactMarkdown
          components={{
            a: ({ href, children }) => {
              const cited = href?.startsWith('#cite-')
                ? byIndex.get(Number(href.slice(6)))
                : undefined;
              if (cited) {
                return (
                  <button
                    type="button"
                    onClick={() => onOpenCitation(cited)}
                    title={`${cited.label}: "${cited.quote}"`}
                    aria-label={`Source ${cited.index}: ${cited.label}, ${cited.section.replace(/_/g, ' ')}. Open in the document.`}
                    className="mx-0.5 inline-flex h-5 min-w-5 items-center justify-center rounded-md bg-accent-soft px-1 align-text-top text-[11px] font-semibold text-accent hover:bg-accent hover:text-accent-ink"
                  >
                    {cited.index}
                  </button>
                );
              }
              return (
                <a href={href} target="_blank" rel="noreferrer noopener" className="underline">
                  {children}
                </a>
              );
            },
          }}
        >
          {text}
        </ReactMarkdown>
      </div>

      {m.citations.length > 0 && !streaming && (
        <ul aria-label="Sources" className="mt-3 flex flex-wrap gap-1.5">
          {m.citations.map((c) => (
            <li key={c.index}>
              <button
                type="button"
                onClick={() => onOpenCitation(c)}
                className="inline-flex max-w-64 items-center gap-1.5 rounded-full border border-line bg-surface px-2.5 py-1 text-xs hover:border-accent"
              >
                <span className="font-semibold text-accent">{c.index}</span>
                <span className="truncate text-muted">
                  {c.label} · {c.section.replace(/_/g, ' ')}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}

      {m.status === 'partial' && !m.error && (
        <p className="mt-2 text-xs text-muted">Stopped before the answer was finished.</p>
      )}
      {m.error && (
        <div className="mt-2">
          <Notice tone="error">
            <p>{m.error.message}</p>
            {m.error.retryable && canRetry && (
              <Button size="sm" className="mt-2" onClick={onRetry}>
                <RotateCw aria-hidden className="h-3.5 w-3.5" /> Try again
              </Button>
            )}
          </Notice>
        </div>
      )}

      {m.persisted && !streaming && (
        <div className="mt-2 flex items-center gap-0.5 text-muted">
          <Button
            variant="ghost"
            size="sm"
            aria-label={copied ? 'Copied' : 'Copy answer'}
            onClick={() => void copy()}
          >
            <Copy aria-hidden className="h-3.5 w-3.5" />
            {copied && <span className="text-xs">Copied</span>}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            aria-label="Good answer"
            aria-pressed={m.feedback === 'up'}
            className={cx(m.feedback === 'up' && 'text-met')}
            onClick={() => onFeedback(m.feedback === 'up' ? null : 'up')}
          >
            <ThumbsUp aria-hidden className="h-3.5 w-3.5" />
          </Button>
          <Button
            variant="ghost"
            size="sm"
            aria-label="Bad answer"
            aria-pressed={m.feedback === 'down'}
            className={cx(m.feedback === 'down' && 'text-missing')}
            onClick={() => onFeedback(m.feedback === 'down' ? null : 'down')}
          >
            <ThumbsDown aria-hidden className="h-3.5 w-3.5" />
          </Button>
          <Button variant="ghost" size="sm" onClick={() => onOpenTrace(m.id)}>
            <Activity aria-hidden className="h-3.5 w-3.5" />
            <span className="text-xs">How was this answered?</span>
          </Button>
          {m.feedbackError && (
            <span role="alert" className="text-xs text-missing">
              Your rating was not saved. Try again.
            </span>
          )}
        </div>
      )}
    </article>
  );
}
