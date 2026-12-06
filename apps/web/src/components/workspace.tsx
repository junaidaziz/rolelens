'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { FlaskConical, MessageSquareText, Sparkles, Trash2 } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import type { CitationDto } from '@rolelens/shared';
import { ApiError, api } from '@/lib/api';
import { isProcessing } from '@/lib/format';
import { keys, useDocuments, useFitReports, useMeta, useWorkspace } from '@/lib/queries';
import { workspaceStore } from '@/lib/workspace-store';
import { AddDocumentDialog } from './add-document';
import { ChatPanel } from './chat-panel';
import { DocumentRail } from './document-rail';
import { DocumentViewer, TraceDrawer, type ViewerTarget } from './drawers';
import { FitOverview, JobDetail } from './fit-views';
import { Button, EmptyState, Notice, Skeleton, cx } from './ui';

type MobileTab = 'documents' | 'analysis' | 'chat';

export function Workspace({ wid }: { wid: string }) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const meta = useMeta();
  const workspace = useWorkspace(wid);
  const exists = workspace.isSuccess;
  const documents = useDocuments(wid, exists);
  const docs = documents.data ?? [];
  const busy = docs.some((d) => isProcessing(d.status));
  const reports = useFitReports(wid, busy, exists);

  const [selectedJobId, setSelectedJobId] = useState<string | null>(null);
  const [adding, setAdding] = useState<'resume' | 'job' | null>(null);
  const [viewer, setViewer] = useState<ViewerTarget | null>(null);
  const [traceId, setTraceId] = useState<string | null>(null);
  const [queued, setQueued] = useState<{ text: string; nonce: number } | null>(null);
  const [tab, setTab] = useState<MobileTab>('analysis');
  const [confirmDelete, setConfirmDelete] = useState(false);

  useEffect(() => {
    if (exists) workspaceStore.set(wid);
  }, [exists, wid]);

  // The workspace is gone (deleted, or a stale link): forget it.
  const missing = workspace.error instanceof ApiError && workspace.error.status === 404;
  useEffect(() => {
    if (missing && workspaceStore.get() === wid) workspaceStore.clear();
  }, [missing, wid]);

  // When documents finish processing, the fit reports change too.
  useEffect(() => {
    if (!busy) void queryClient.invalidateQueries({ queryKey: keys.fit(wid) });
  }, [busy, queryClient, wid]);

  const samples = useMutation({
    mutationFn: () => api.loadSamples(wid),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: keys.documents(wid) }),
  });
  const destroy = useMutation({
    mutationFn: () => api.deleteWorkspace(wid),
    onSuccess: () => {
      workspaceStore.clear();
      router.push('/');
    },
  });

  const closeAdd = useCallback(() => setAdding(null), []);
  const closeViewer = useCallback(() => setViewer(null), []);
  const closeTrace = useCallback(() => setTraceId(null), []);
  const openCitation = useCallback(
    (c: CitationDto) =>
      setViewer({ documentId: c.document_id, range: { start: c.doc_start, end: c.doc_end } }),
    [],
  );
  const ask = useCallback((text: string) => {
    setQueued({ text, nonce: Date.now() });
    setTab('chat');
  }, []);

  if (missing) {
    return (
      <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center gap-4 px-6">
        <EmptyState title="This workspace no longer exists">
          It may have been deleted. Your documents are not stored anywhere else.
        </EmptyState>
        <Link href="/" className="self-center text-sm font-medium text-accent underline">
          Start a new workspace
        </Link>
      </main>
    );
  }
  if (workspace.isError) {
    return (
      <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center gap-4 px-6">
        <Notice tone="error">
          <p>
            {workspace.error instanceof ApiError
              ? workspace.error.message
              : 'Something went wrong.'}
          </p>
          <Button size="sm" className="mt-2" onClick={() => void workspace.refetch()}>
            Try again
          </Button>
        </Notice>
      </main>
    );
  }

  const ready = docs.filter((d) => d.status === 'ready');
  const resume = docs.find((d) => d.kind === 'resume');
  const hasResume = ready.some((d) => d.kind === 'resume');
  const jobs = docs.filter((d) => d.kind === 'job');
  const selectedJob = ready.find((d) => d.id === selectedJobId && d.kind === 'job') ?? null;
  const reportList = reports.data ?? [];
  const loading = workspace.isLoading || documents.isLoading;

  return (
    <div className="flex h-dvh flex-col">
      <header className="flex items-center gap-3 border-b border-line bg-surface px-4 py-2.5">
        <Link href="/" className="font-display text-xl">
          RoleLens
        </Link>
        {meta.data?.demo_mode && (
          <span
            className="inline-flex items-center gap-1 rounded-full bg-partial-soft px-2.5 py-0.5 text-xs font-medium text-partial"
            title="No AI model is connected. Answers are assembled by simple rules so you can explore the product."
          >
            <FlaskConical aria-hidden className="h-3.5 w-3.5" /> Demo mode
          </span>
        )}
        <div className="ml-auto flex items-center gap-2">
          {confirmDelete ? (
            <>
              <span className="text-sm text-muted">Delete all your documents and chat?</span>
              <Button
                variant="danger"
                size="sm"
                busy={destroy.isPending}
                onClick={() => destroy.mutate()}
              >
                Yes, delete
              </Button>
              <Button variant="ghost" size="sm" onClick={() => setConfirmDelete(false)}>
                Cancel
              </Button>
            </>
          ) : (
            <Button variant="ghost" size="sm" onClick={() => setConfirmDelete(true)}>
              <Trash2 aria-hidden className="h-3.5 w-3.5" /> Delete my data
            </Button>
          )}
        </div>
      </header>

      {/* Small screens show one region at a time. */}
      <div
        role="tablist"
        aria-label="Sections"
        className="flex border-b border-line bg-surface lg:hidden"
      >
        {(['documents', 'analysis', 'chat'] as const).map((t) => (
          <button
            key={t}
            role="tab"
            type="button"
            aria-selected={tab === t}
            onClick={() => setTab(t)}
            className={cx(
              'flex-1 py-2.5 text-sm font-medium capitalize',
              tab === t ? 'border-b-2 border-accent text-ink' : 'text-muted',
            )}
          >
            {t}
          </button>
        ))}
      </div>

      <div className="grid min-h-0 flex-1 lg:grid-cols-[19rem_minmax(0,1fr)_26rem]">
        <aside
          className={cx(
            'min-h-0 overflow-y-auto border-line p-4 lg:block lg:border-r',
            tab !== 'documents' && 'hidden',
          )}
        >
          {loading ? (
            <div className="flex flex-col gap-3">
              <Skeleton className="h-20" />
              <Skeleton className="h-20" />
            </div>
          ) : (
            <DocumentRail
              wid={wid}
              documents={docs}
              reports={reportList}
              selectedJobId={selectedJobId}
              maxJobs={meta.data?.max_jobs ?? 10}
              onSelectJob={(id) => {
                setSelectedJobId(id);
                setTab('analysis');
              }}
              onOpenDocument={(documentId) => setViewer({ documentId })}
              onAdd={setAdding}
            />
          )}
        </aside>

        <main
          className={cx(
            'min-h-0 overflow-y-auto p-5 lg:block lg:p-8',
            tab !== 'analysis' && 'hidden',
          )}
        >
          <div className="mx-auto max-w-3xl">
            {loading ? (
              <div className="flex flex-col gap-4">
                <Skeleton className="h-10 w-64" />
                <Skeleton className="h-28" />
                <Skeleton className="h-28" />
              </div>
            ) : docs.length === 0 ? (
              <div className="flex flex-col gap-6 pt-6">
                <header>
                  <h1 className="font-display text-4xl">Start with your documents</h1>
                  <p className="mt-2 text-muted">
                    Add your resume and the job postings you are considering. RoleLens compares them
                    requirement by requirement and answers your questions with sources.
                  </p>
                </header>
                <div className="flex flex-wrap gap-3">
                  <Button variant="primary" onClick={() => setAdding('resume')}>
                    Add your resume
                  </Button>
                  <Button onClick={() => setAdding('job')}>Add a job posting</Button>
                  <Button variant="ghost" busy={samples.isPending} onClick={() => samples.mutate()}>
                    <Sparkles aria-hidden className="h-4 w-4" /> Try with sample data
                  </Button>
                </div>
                {samples.isError && (
                  <Notice tone="error">
                    The sample data could not be loaded. Please try again.
                  </Notice>
                )}
                <p className="text-xs text-muted">
                  Your documents are sent to the AI and embedding providers to be analysed. You can
                  delete everything at any time.
                </p>
              </div>
            ) : selectedJob ? (
              <JobDetail
                wid={wid}
                report={reportList.find((r) => r.job_document_id === selectedJob.id)}
                hasResume={hasResume}
                onBack={() => setSelectedJobId(null)}
                onOpenEvidence={(documentId, chunkId) => setViewer({ documentId, chunkId })}
                onAsk={ask}
              />
            ) : jobs.length === 0 ? (
              <EmptyState title="Add a job posting to compare">
                Your resume is {resume?.status === 'ready' ? 'ready' : 'being processed'}. Add one
                or more postings to see how you fit each one.
              </EmptyState>
            ) : !resume ? (
              <EmptyState title="Add your resume to see how you fit">
                {jobs.length === 1 ? 'Your posting is' : 'Your postings are'} in. You can already
                ask questions about {jobs.length === 1 ? 'it' : 'them'} in the chat.
              </EmptyState>
            ) : reportList.length === 0 ? (
              <div className="flex flex-col gap-3">
                <p role="status" className="text-sm text-muted">
                  Reading your documents and comparing them...
                </p>
                <Skeleton className="h-24" />
                <Skeleton className="h-24" />
              </div>
            ) : (
              <FitOverview reports={reportList} onSelect={setSelectedJobId} />
            )}
          </div>
        </main>

        <aside
          className={cx(
            'min-h-0 border-line bg-surface lg:block lg:border-l',
            tab !== 'chat' && 'hidden',
          )}
        >
          {workspace.data ? (
            <ChatPanel
              wid={wid}
              cid={workspace.data.conversation_id}
              documents={docs}
              selectedJob={selectedJob}
              maxChars={meta.data?.max_question_chars ?? 4000}
              queued={queued}
              onOpenCitation={openCitation}
              onOpenTrace={setTraceId}
            />
          ) : (
            <div className="p-4">
              <Skeleton className="h-40" />
            </div>
          )}
        </aside>
      </div>

      {/* A floating shortcut to the chat on small screens. */}
      {tab !== 'chat' && ready.length > 0 && (
        <Button
          variant="primary"
          className="fixed right-4 bottom-4 shadow-lg lg:hidden"
          onClick={() => setTab('chat')}
        >
          <MessageSquareText aria-hidden className="h-4 w-4" /> Ask
        </Button>
      )}

      {adding && <AddDocumentDialog wid={wid} kind={adding} onClose={closeAdd} />}
      {viewer && <DocumentViewer wid={wid} target={viewer} onClose={closeViewer} />}
      {traceId && <TraceDrawer wid={wid} messageId={traceId} onClose={closeTrace} />}
    </div>
  );
}
