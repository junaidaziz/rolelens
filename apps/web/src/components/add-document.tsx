'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { FileUp, X } from 'lucide-react';
import { type DragEvent, useEffect, useId, useRef, useState } from 'react';
import type { DocumentKind } from '@rolelens/shared';
import { ApiError, api } from '@/lib/api';
import { keys, useMeta } from '@/lib/queries';
import { Button, Notice, cx } from './ui';

const ACCEPT = '.pdf,.docx,.txt,.md';
const EXTENSIONS = ['pdf', 'docx', 'txt', 'md'];
const MIN_PASTE = 100;

/** Checks we can make before uploading, so obvious mistakes fail instantly. */
export function validateFile(file: File, maxMb: number): string | null {
  const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
  if (!EXTENSIONS.includes(ext)) return 'Unsupported file. Upload a PDF, DOCX, TXT or MD file.';
  if (file.size === 0) return 'That file is empty.';
  if (file.size > maxMb * 1024 * 1024) return `That file is too large. The limit is ${maxMb} MB.`;
  return null;
}

interface Props {
  wid: string;
  kind: DocumentKind;
  onClose: () => void;
}

/** Dialog for adding a resume or a job posting, by file or by pasted text. */
export function AddDocumentDialog({ wid, kind, onClose }: Props) {
  const queryClient = useQueryClient();
  const meta = useMeta();
  const [mode, setMode] = useState<'file' | 'paste'>(kind === 'job' ? 'paste' : 'file');
  const [text, setText] = useState('');
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const dialog = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const noun = kind === 'resume' ? 'resume' : 'job posting';
  const maxMb = meta.data?.max_upload_mb ?? 5;

  const mutation = useMutation({
    mutationFn: (input: File | string) =>
      typeof input === 'string'
        ? api.pasteText(wid, kind, input)
        : api.uploadFile(wid, kind, input),
    onSuccess: (doc) => {
      void queryClient.invalidateQueries({ queryKey: keys.documents(wid) });
      void queryClient.invalidateQueries({ queryKey: keys.fit(wid) });
      if (doc.duplicate) {
        setNotice(`You already added this ${noun} (${doc.label}).`);
        return;
      }
      onClose();
    },
    onError: (err) =>
      setError(err instanceof ApiError ? err.message : 'Something went wrong. Please try again.'),
  });

  useEffect(() => {
    dialog.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const submitFile = (file: File | undefined) => {
    setNotice(null);
    if (!file) return;
    const problem = validateFile(file, maxMb);
    setError(problem);
    if (!problem) mutation.mutate(file);
  };

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragging(false);
    submitFile(e.dataTransfer.files[0]);
  };

  const trimmed = text.trim();
  const submitText = () => {
    setNotice(null);
    if (trimmed.length < MIN_PASTE) {
      setError(`Paste at least ${MIN_PASTE} characters so there is something to analyse.`);
      return;
    }
    setError(null);
    mutation.mutate(trimmed);
  };

  return (
    <div
      className="fixed inset-0 z-40 flex items-end justify-center bg-black/40 p-0 sm:items-center sm:p-6"
      onMouseDown={onClose}
    >
      <div
        ref={dialog}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        onMouseDown={(e) => e.stopPropagation()}
        className="w-full max-w-xl rounded-t-2xl bg-surface p-6 shadow-xl outline-none sm:rounded-2xl"
      >
        <div className="mb-4 flex items-center justify-between">
          <h2 id={titleId} className="font-display text-2xl">
            {kind === 'resume' ? 'Add your resume' : 'Add a job posting'}
          </h2>
          <Button variant="ghost" size="sm" aria-label="Close" onClick={onClose}>
            <X aria-hidden className="h-4 w-4" />
          </Button>
        </div>

        <div
          role="tablist"
          aria-label="How to add it"
          className="mb-4 inline-flex rounded-lg bg-sunken p-1 text-sm"
        >
          {(['file', 'paste'] as const).map((m) => (
            <button
              key={m}
              role="tab"
              type="button"
              aria-selected={mode === m}
              onClick={() => {
                setMode(m);
                setError(null);
              }}
              className={cx(
                'rounded-md px-3 py-1.5 font-medium',
                mode === m ? 'bg-surface shadow-sm' : 'text-muted',
              )}
            >
              {m === 'file' ? 'Upload a file' : 'Paste text'}
            </button>
          ))}
        </div>

        {mode === 'file' ? (
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={onDrop}
            className={cx(
              'flex flex-col items-center gap-3 rounded-xl border-2 border-dashed px-6 py-10 text-center transition-colors',
              dragging ? 'border-accent bg-accent-soft' : 'border-line',
            )}
          >
            <FileUp aria-hidden className="h-8 w-8 text-muted" />
            <p className="text-sm text-muted">Drag a file here, or</p>
            <Button
              variant="primary"
              busy={mutation.isPending}
              onClick={() => fileInput.current?.click()}
            >
              Choose a file
            </Button>
            <input
              ref={fileInput}
              type="file"
              accept={ACCEPT}
              className="sr-only"
              aria-label={`Choose a ${noun} file`}
              onChange={(e) => {
                submitFile(e.target.files?.[0]);
                e.target.value = '';
              }}
            />
            <p className="text-xs text-muted">PDF, DOCX, TXT or MD, up to {maxMb} MB</p>
          </div>
        ) : (
          <div className="flex flex-col gap-3">
            <label className="text-sm font-medium" htmlFor={`${titleId}-text`}>
              {kind === 'resume' ? 'Resume text' : 'Job posting text'}
            </label>
            <textarea
              id={`${titleId}-text`}
              value={text}
              onChange={(e) => setText(e.target.value)}
              rows={10}
              placeholder={
                kind === 'job'
                  ? 'Paste the full posting: title, company, responsibilities, requirements...'
                  : 'Paste the text of your resume...'
              }
              className="w-full resize-y rounded-lg border border-line bg-paper p-3 text-sm"
            />
            <div className="flex items-center justify-between">
              <span className="text-xs text-muted">
                {trimmed.length.toLocaleString('en')} characters
              </span>
              <Button variant="primary" busy={mutation.isPending} onClick={submitText}>
                Add {noun}
              </Button>
            </div>
          </div>
        )}

        <div className="mt-4 flex flex-col gap-2" aria-live="polite">
          {error && <Notice tone="error">{error}</Notice>}
          {notice && <Notice>{notice}</Notice>}
        </div>
      </div>
    </div>
  );
}
