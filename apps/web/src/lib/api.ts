import type {
  ChatEvent,
  ConversationDto,
  DocumentDetailDto,
  DocumentDto,
  DocumentKind,
  ErrorCode,
  ErrorEnvelope,
  FitReportDto,
  MetaDto,
  TraceDto,
  WorkspaceDto,
} from '@rolelens/shared';
import { API_URL } from './config';

/** An error the API explained. `message` is safe to show to the user. */
export class ApiError extends Error {
  constructor(
    readonly code: ErrorCode | 'NETWORK',
    message: string,
    readonly retryable: boolean,
    readonly status: number,
    readonly requestId?: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

const NETWORK_MESSAGE = "Can't reach the server. Check your connection and try again.";

async function toApiError(res: Response): Promise<ApiError> {
  try {
    const body = (await res.json()) as ErrorEnvelope;
    const e = body.error;
    return new ApiError(e.code, e.message, e.retryable, res.status, e.request_id);
  } catch {
    return new ApiError('INTERNAL', 'Something went wrong. Please try again.', false, res.status);
  }
}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${API_URL}${path}`, init);
  } catch {
    throw new ApiError('NETWORK', NETWORK_MESSAGE, true, 0);
  }
  if (!res.ok) throw await toApiError(res);
  return res.status === 204 ? (undefined as T) : ((await res.json()) as T);
}

const json = (method: string, body?: unknown): RequestInit => ({
  method,
  headers: { 'content-type': 'application/json' },
  body: body === undefined ? undefined : JSON.stringify(body),
});

export const api = {
  meta: () => call<MetaDto>('/meta'),
  createWorkspace: () => call<WorkspaceDto>('/workspaces', { method: 'POST' }),
  workspace: (wid: string) => call<WorkspaceDto>(`/workspaces/${wid}`),
  deleteWorkspace: (wid: string) => call<void>(`/workspaces/${wid}`, { method: 'DELETE' }),

  documents: (wid: string) => call<DocumentDto[]>(`/workspaces/${wid}/documents`),
  document: (wid: string, id: string) =>
    call<DocumentDetailDto>(`/workspaces/${wid}/documents/${id}`),
  uploadFile: (wid: string, kind: DocumentKind, file: File) => {
    const form = new FormData();
    form.append('kind', kind);
    form.append('file', file);
    return call<DocumentDto>(`/workspaces/${wid}/documents`, { method: 'POST', body: form });
  },
  pasteText: (wid: string, kind: DocumentKind, text: string) =>
    call<DocumentDto>(`/workspaces/${wid}/documents`, json('POST', { kind, text })),
  loadSamples: (wid: string) =>
    call<DocumentDto[]>(`/workspaces/${wid}/documents/samples`, { method: 'POST' }),
  retryDocument: (wid: string, id: string) =>
    call<DocumentDto>(`/workspaces/${wid}/documents/${id}/retry`, { method: 'POST' }),
  deleteDocument: (wid: string, id: string) =>
    call<void>(`/workspaces/${wid}/documents/${id}`, { method: 'DELETE' }),

  fitReports: (wid: string) => call<FitReportDto[]>(`/workspaces/${wid}/fit-reports`),
  regenerateFit: (wid: string, jobId: string) =>
    call<{ status: string }>(`/workspaces/${wid}/fit-reports/${jobId}/regenerate`, {
      method: 'POST',
    }),

  conversation: (wid: string, cid: string) =>
    call<ConversationDto>(`/workspaces/${wid}/conversations/${cid}`),
  feedback: (wid: string, mid: string, value: 'up' | 'down' | null) =>
    call<void>(`/workspaces/${wid}/messages/${mid}/feedback`, json('POST', { value })),
  trace: (wid: string, mid: string) => call<TraceDto>(`/workspaces/${wid}/messages/${mid}/trace`),
};

/** If the stream goes quiet for this long, assume the connection is dead. */
const STREAM_IDLE_MS = 45_000;

/**
 * Ask a question and yield the server-sent events of the answer.
 * Errors before the stream starts are thrown as ApiError; errors during it
 * arrive as an `error` event (the partial answer is kept).
 */
export async function* streamChat(
  wid: string,
  cid: string,
  body: { content: string; selected_job_id?: string | null },
  signal: AbortSignal,
): AsyncGenerator<ChatEvent> {
  let res: Response;
  try {
    res = await fetch(`${API_URL}/workspaces/${wid}/conversations/${cid}/messages`, {
      ...json('POST', body),
      signal,
    });
  } catch (err) {
    if ((err as Error).name === 'AbortError') return;
    throw new ApiError('NETWORK', NETWORK_MESSAGE, true, 0);
  }
  if (!res.ok || !res.body) throw await toApiError(res);

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    for (;;) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const idle = new Promise<never>((_, reject) => {
        timer = setTimeout(
          () =>
            reject(
              new ApiError(
                'LLM_TIMEOUT',
                'The answer stopped arriving. Please try again.',
                true,
                0,
              ),
            ),
          STREAM_IDLE_MS,
        );
      });
      let chunk: ReadableStreamReadResult<Uint8Array>;
      try {
        chunk = await Promise.race([reader.read(), idle]);
      } finally {
        clearTimeout(timer);
      }
      if (chunk.done) return;
      buffer += decoder.decode(chunk.value, { stream: true });
      // Events are separated by a blank line; a chunk may hold several or half of one.
      let end: number;
      while ((end = buffer.indexOf('\n\n')) >= 0) {
        const block = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        const event = parseSseBlock(block);
        if (event) yield event;
      }
    }
  } catch (err) {
    if (signal.aborted) return; // the user pressed Stop
    if (err instanceof ApiError) throw err;
    throw new ApiError(
      'NETWORK',
      'The connection dropped while the answer was being written.',
      true,
      0,
    );
  } finally {
    reader.cancel().catch(() => undefined);
  }
}

/** Parse one SSE block. Comment lines (heartbeats) and malformed data are ignored. */
export function parseSseBlock(block: string): ChatEvent | null {
  const data = block
    .split('\n')
    .filter((line) => line.startsWith('data:'))
    .map((line) => line.slice(5).trimStart())
    .join('\n');
  if (!data) return null;
  try {
    return JSON.parse(data) as ChatEvent;
  } catch {
    return null;
  }
}
