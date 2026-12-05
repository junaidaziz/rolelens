import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render } from '@testing-library/react';
import type { ReactElement, ReactNode } from 'react';
import type { ChatEvent, DocumentDto } from '@rolelens/shared';

/** Render with a fresh query client (no retries, so failures surface at once). */
export function renderWithClient(ui: ReactElement) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  // As a wrapper, so `rerender` keeps the provider.
  return render(ui, {
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
}

export const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** A streaming response made of server-sent events, optionally split mid-event. */
export function sse(events: ChatEvent[], splitAt?: number): Response {
  const text = events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join('');
  const parts = splitAt ? [text.slice(0, splitAt), text.slice(splitAt)] : [text];
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const part of parts) controller.enqueue(new TextEncoder().encode(part));
      controller.close();
    },
  });
  return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

export const doc = (over: Partial<DocumentDto> = {}): DocumentDto => ({
  id: 'd1',
  kind: 'job',
  label: 'Job #1',
  title: 'Senior Backend Engineer',
  status: 'ready',
  error_code: null,
  error_message: null,
  warnings: [],
  original_filename: null,
  created_at: '2026-12-05T00:00:00.000Z',
  ...over,
});
