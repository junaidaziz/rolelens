'use client';

import { useEffect, useState } from 'react';
import { API_URL } from '@/lib/config';

type Status = 'checking' | 'ok' | 'down';

const LABEL: Record<Status, string> = {
  checking: 'Checking API…',
  ok: 'API connected',
  down: 'API unreachable',
};

const DOT: Record<Status, string> = {
  checking: 'bg-neutral-400',
  ok: 'bg-emerald-500',
  down: 'bg-red-500',
};

export function ApiStatus() {
  const [status, setStatus] = useState<Status>('checking');

  useEffect(() => {
    const controller = new AbortController();
    fetch(`${API_URL}/health/ready`, { signal: controller.signal })
      .then((res) => setStatus(res.ok ? 'ok' : 'down'))
      .catch((err: unknown) => {
        if ((err as Error).name !== 'AbortError') setStatus('down');
      });
    return () => controller.abort();
  }, []);

  return (
    <p
      role="status"
      className="inline-flex items-center gap-2 text-sm text-neutral-600 dark:text-neutral-400"
    >
      <span aria-hidden className={`h-2 w-2 rounded-full ${DOT[status]}`} />
      {LABEL[status]}
    </p>
  );
}
