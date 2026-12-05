import { ApiStatus } from '@/components/api-status';

export default function Home() {
  return (
    <main className="mx-auto flex min-h-screen max-w-2xl flex-col justify-center gap-6 px-6">
      <h1 className="text-4xl font-semibold tracking-tight">RoleLens</h1>
      <p className="text-lg text-neutral-600 dark:text-neutral-400">
        See how your resume measures up against the roles you want, with every claim traced back to
        your own documents.
      </p>
      <ApiStatus />
    </main>
  );
}
