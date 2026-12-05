'use client';

import { useMutation } from '@tanstack/react-query';
import { FileSearch, ListChecks, Quote } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useSyncExternalStore } from 'react';
import { ApiError, api } from '@/lib/api';
import { workspaceStore } from '@/lib/workspace-store';
import { Button, Notice } from './ui';

const POINTS = [
  {
    icon: ListChecks,
    title: 'A fit score you can check',
    text: 'Every requirement is marked met, partial or missing, with the line from your resume that proves it. The score is simple arithmetic on top.',
  },
  {
    icon: Quote,
    title: 'Answers with sources',
    text: 'Ask what you are missing or how to prepare. Each claim links to the exact passage in your resume or the posting.',
  },
  {
    icon: FileSearch,
    title: 'Nothing hidden',
    text: 'Open "How was this answered?" on any reply to see what was searched, what was used, how long it took and what it cost.',
  },
];

export function Landing() {
  const router = useRouter();
  // localStorage only exists in the browser; the server render sees null.
  const existing = useSyncExternalStore(
    () => () => undefined,
    () => workspaceStore.get(),
    () => null,
  );

  const start = useMutation({
    mutationFn: async (withSamples: boolean) => {
      const workspace = await api.createWorkspace();
      if (withSamples) await api.loadSamples(workspace.id);
      return workspace.id;
    },
    onSuccess: (id) => {
      workspaceStore.set(id);
      router.push(`/w/${id}`);
    },
  });

  return (
    <main className="mx-auto flex min-h-screen max-w-5xl flex-col justify-center gap-12 px-6 py-16">
      <header className="max-w-3xl">
        <p className="mb-4 text-sm font-semibold tracking-wider text-accent uppercase">RoleLens</p>
        <h1 className="font-display text-5xl leading-[1.05] sm:text-6xl">
          See how your resume really measures up.
        </h1>
        <p className="mt-5 max-w-2xl text-lg text-muted">
          Add your resume and the roles you are considering. Get a requirement-by-requirement
          comparison, find your gaps, and prepare for the interview, with every claim traced back to
          your own documents.
        </p>
        <div className="mt-8 flex flex-wrap items-center gap-3">
          <Button
            variant="primary"
            busy={start.isPending && start.variables === false}
            disabled={start.isPending}
            onClick={() => start.mutate(false)}
          >
            Start with my documents
          </Button>
          <Button
            busy={start.isPending && start.variables === true}
            disabled={start.isPending}
            onClick={() => start.mutate(true)}
          >
            Try with sample data
          </Button>
          {existing && (
            <Button variant="ghost" onClick={() => router.push(`/w/${existing}`)}>
              Continue where I left off →
            </Button>
          )}
        </div>
        {start.isError && (
          <div className="mt-4 max-w-md">
            <Notice tone="error">
              {start.error instanceof ApiError
                ? start.error.message
                : 'Something went wrong. Please try again.'}
            </Notice>
          </div>
        )}
      </header>

      <ul className="grid gap-4 sm:grid-cols-3">
        {POINTS.map(({ icon: Icon, title, text }) => (
          <li key={title} className="rounded-2xl border border-line bg-surface p-5">
            <Icon aria-hidden className="mb-3 h-5 w-5 text-accent" />
            <h2 className="font-medium">{title}</h2>
            <p className="mt-1 text-sm text-muted">{text}</p>
          </li>
        ))}
      </ul>

      <p className="text-xs text-muted">
        RoleLens gives guidance, not hiring decisions. AI answers can be wrong, so check the
        sources. No account is needed; your workspace lives at a private link and you can delete it
        at any time.
      </p>
    </main>
  );
}
