'use client';

import { useQuery } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { CitationDto, MessageDto, MessageStatus } from '@rolelens/shared';
import { ApiError, api, streamChat } from './api';
import { keys } from './queries';

export interface ChatMessage extends Omit<MessageDto, 'status'> {
  status: MessageStatus | 'streaming';
  /** What the assistant is doing before text arrives. */
  stage?: 'analyzing' | 'retrieving' | 'generating';
  /** A failure the user can act on. */
  error?: { message: string; retryable: boolean };
  /** The last rating could not be saved; the one shown is what the server holds. */
  feedbackError?: boolean;
  /** False until the server has stored the message (no trace or feedback yet). */
  persisted: boolean;
}

/** Rating saves for one message: what the server holds and the saves in progress. */
interface Rating {
  saved: ChatMessage['feedback'];
  calls: number;
  queue: Promise<void>;
}

const fromServer = (m: MessageDto): ChatMessage => ({ ...m, persisted: true });
let localId = 0;
const tempId = () => `local-${++localId}`;

/**
 * Conversation state for one workspace. Server history is loaded once; after
 * that the hook owns the list and applies stream events to it as they arrive.
 */
export function useChat(wid: string, cid: string) {
  const history = useQuery({
    queryKey: keys.conversation(wid, cid),
    queryFn: () => api.conversation(wid, cid),
  });
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [busy, setBusy] = useState(false);
  const loaded = useRef(false);
  const abort = useRef<AbortController | null>(null);
  const current = useRef<ChatMessage[]>([]);
  const ratings = useRef(new Map<string, Rating>());

  useEffect(() => {
    current.current = messages;
  }, [messages]);

  useEffect(() => {
    if (history.data && !loaded.current) {
      loaded.current = true;
      setMessages(history.data.messages.map(fromServer));
    }
  }, [history.data]);

  // Leaving the page stops the answer, which also stops the model call.
  useEffect(() => () => abort.current?.abort(), []);

  const patch = (id: string, change: (m: ChatMessage) => ChatMessage) =>
    setMessages((all) => all.map((m) => (m.id === id ? change(m) : m)));

  const send = useCallback(
    async (content: string, selectedJobId: string | null) => {
      const question = content.trim();
      if (!question || busy) return;
      const userId = tempId();
      const answerId = tempId();
      const now = new Date().toISOString();
      const base = {
        citations: [] as CitationDto[],
        feedback: null,
        created_at: now,
        persisted: false,
      };
      setMessages((all) => [
        ...all,
        { ...base, id: userId, role: 'user', content: question, status: 'complete' },
        {
          ...base,
          id: answerId,
          role: 'assistant',
          content: '',
          status: 'streaming',
          stage: 'analyzing',
        },
      ]);
      setBusy(true);
      const controller = new AbortController();
      abort.current = controller;
      let finished = false;

      try {
        for await (const event of streamChat(
          wid,
          cid,
          { content: question, selected_job_id: selectedJobId },
          controller.signal,
        )) {
          if (event.type === 'status') patch(answerId, (m) => ({ ...m, stage: event.stage }));
          else if (event.type === 'delta')
            patch(answerId, (m) => ({ ...m, content: m.content + event.text, stage: undefined }));
          else if (event.type === 'citation')
            patch(answerId, (m) => ({ ...m, citations: [...m.citations, event.citation] }));
          else if (event.type === 'error')
            patch(answerId, (m) => ({
              ...m,
              error: { message: event.message, retryable: event.retryable },
            }));
          else if (event.type === 'done') {
            finished = true;
            patch(userId, (m) => ({ ...m, id: event.user_message_id, persisted: true }));
            patch(answerId, (m) => ({
              ...m,
              id: event.message_id,
              status: event.status,
              stage: undefined,
              persisted: true,
            }));
          }
        }
        // The stream ended without a `done` event: stopped by the user, or cut off.
        if (!finished) {
          patch(answerId, (m) => ({
            ...m,
            status: 'partial',
            stage: undefined,
            error: controller.signal.aborted
              ? undefined
              : { message: 'The answer was cut off. Please try again.', retryable: true },
          }));
        }
      } catch (err) {
        const apiError =
          err instanceof ApiError
            ? err
            : new ApiError('INTERNAL', 'Something went wrong. Please try again.', true, 0);
        patch(answerId, (m) => ({
          ...m,
          status: 'error',
          stage: undefined,
          error: { message: apiError.message, retryable: apiError.retryable },
        }));
      } finally {
        abort.current = null;
        setBusy(false);
      }
    },
    [busy, cid, wid],
  );

  const stop = useCallback(() => abort.current?.abort(), []);

  const setFeedback = useCallback(
    async (id: string, value: 'up' | 'down' | null) => {
      // Saves for one message run one at a time, in click order, so the
      // server ends on the last click and "saved" is always what it holds.
      let rating = ratings.current.get(id);
      if (!rating) {
        const shown = current.current.find((m) => m.id === id)?.feedback ?? null;
        rating = { saved: shown, calls: 0, queue: Promise.resolve() };
        ratings.current.set(id, rating);
      }
      const state = rating;
      const call = ++state.calls;
      patch(id, (m) => ({ ...m, feedback: value, feedbackError: false }));
      state.queue = state.queue.then(async () => {
        try {
          await api.feedback(wid, id, value);
          state.saved = value;
        } catch {
          // A newer click is still on its way and will settle what is shown.
          if (call !== state.calls) return;
          patch(id, (m) => ({ ...m, feedback: state.saved, feedbackError: true }));
        }
      });
      await state.queue;
    },
    [wid],
  );

  return {
    messages,
    busy,
    loading: history.isLoading,
    loadError: history.error,
    send,
    stop,
    setFeedback,
  };
}
