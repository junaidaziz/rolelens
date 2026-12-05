'use client';

import { useQuery } from '@tanstack/react-query';
import { api } from './api';
import { isProcessing } from './format';

const POLL_MS = 1500;

export const keys = {
  meta: ['meta'] as const,
  workspace: (wid: string) => ['workspace', wid] as const,
  documents: (wid: string) => ['documents', wid] as const,
  document: (wid: string, id: string) => ['document', wid, id] as const,
  fit: (wid: string) => ['fit', wid] as const,
  conversation: (wid: string, cid: string) => ['conversation', wid, cid] as const,
  trace: (wid: string, mid: string) => ['trace', wid, mid] as const,
};

export const useMeta = () =>
  useQuery({ queryKey: keys.meta, queryFn: api.meta, staleTime: Infinity });

export const useWorkspace = (wid: string) =>
  useQuery({ queryKey: keys.workspace(wid), queryFn: () => api.workspace(wid), retry: false });

/** Polls while any document is still being processed, then stops. */
export const useDocuments = (wid: string, enabled = true) =>
  useQuery({
    queryKey: keys.documents(wid),
    queryFn: () => api.documents(wid),
    enabled,
    refetchInterval: (query) =>
      query.state.data?.some((d) => isProcessing(d.status)) ? POLL_MS : false,
  });

/** Polls while reports are being (re)generated or documents are still processing. */
export const useFitReports = (wid: string, documentsBusy: boolean, enabled = true) =>
  useQuery({
    queryKey: keys.fit(wid),
    queryFn: () => api.fitReports(wid),
    enabled,
    refetchInterval: (query) =>
      documentsBusy || query.state.data?.some((r) => r.status === 'pending' || r.status === 'stale')
        ? POLL_MS
        : false,
  });

export const useDocument = (wid: string, id: string | null) =>
  useQuery({
    queryKey: keys.document(wid, id ?? ''),
    queryFn: () => api.document(wid, id as string),
    enabled: id !== null,
  });

export const useTrace = (wid: string, mid: string | null) =>
  useQuery({
    queryKey: keys.trace(wid, mid ?? ''),
    queryFn: () => api.trace(wid, mid as string),
    enabled: mid !== null,
  });
