import type { DocumentErrorCode, ErrorCode } from './errors';
import type { Importance, JobProfile, QueryAnalysis, ResumeProfile, Verdict } from './schemas';

/** Wire types shared by the API and the web app. */

export type DocumentKind = 'resume' | 'job';
export type DocumentStatus =
  'queued' | 'parsing' | 'structuring' | 'chunking' | 'embedding' | 'ready' | 'failed';

export interface DocumentWarning {
  code: 'POSSIBLE_INJECTION' | 'KIND_MISMATCH' | 'STRUCTURING_DEGRADED';
  message: string;
}

export interface DocumentDto {
  id: string;
  kind: DocumentKind;
  label: string;
  title: string;
  status: DocumentStatus;
  error_code: DocumentErrorCode | null;
  error_message: string | null;
  warnings: DocumentWarning[];
  original_filename: string | null;
  created_at: string;
  duplicate?: boolean;
}

export interface ChunkDto {
  id: string;
  ordinal: number;
  section: string;
  heading: string | null;
  char_start: number;
  char_end: number;
}

export interface DocumentDetailDto extends DocumentDto {
  raw_text: string;
  structured: ResumeProfile | JobProfile | null;
  chunks: ChunkDto[];
}

export interface FitRequirementDto {
  id: string;
  text: string;
  importance: Importance;
  category: string;
  verdict: Verdict;
  rationale: string;
  evidence: { chunk_id: string; document_id: string; quote: string }[];
}

export interface FitReportDto {
  job_document_id: string;
  label: string;
  title: string;
  status: 'pending' | 'ready' | 'failed' | 'stale';
  /** 0-100, or null when no requirements could be identified. */
  score: number | null;
  must_have_coverage: number | null;
  requirements: FitRequirementDto[];
  model: string | null;
  updated_at: string;
}

export interface CitationDto {
  index: number;
  chunk_id: string;
  document_id: string;
  label: string;
  section: string;
  quote: string;
  /** Offsets into the document's raw_text, for highlighting. */
  doc_start: number;
  doc_end: number;
}

export type MessageStatus = 'complete' | 'partial' | 'error' | 'refused';

export interface MessageDto {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  citations: CitationDto[];
  status: MessageStatus;
  feedback: 'up' | 'down' | null;
  created_at: string;
}

export interface ConversationDto {
  id: string;
  messages: MessageDto[];
}

export interface LlmUsage {
  purpose: string;
  model: string;
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  cache_write_tokens: number;
  latency_ms: number;
}

export interface RetrievedChunkTrace {
  chunk_id: string;
  document_id: string;
  label: string;
  section: string;
  preview: string;
  vector_rank: number | null;
  keyword_rank: number | null;
  similarity: number | null;
  rrf_score: number;
  rerank_score: number | null;
  used: boolean;
  /** Included because of its section (a targeted job's requirements), not its score. */
  pinned?: boolean;
}

export interface TraceDto {
  request_id: string;
  query_analysis: (QueryAnalysis & { fallback: boolean }) | null;
  retrieved: RetrievedChunkTrace[];
  timings_ms: Record<string, number>;
  usage: LlmUsage[];
  cost_usd: number;
  models: Record<string, string>;
  prompt_versions: Record<string, string>;
  signals: Record<string, number | boolean | string>;
}

/** Server-sent events on POST /conversations/:id/messages. */
export type ChatEvent =
  | { type: 'status'; stage: 'analyzing' | 'retrieving' | 'generating' }
  | { type: 'delta'; text: string }
  | { type: 'citation'; citation: CitationDto }
  | { type: 'done'; message_id: string; status: MessageStatus; user_message_id: string }
  | { type: 'error'; code: ErrorCode; message: string; retryable: boolean };

export interface WorkspaceDto {
  id: string;
  documents: DocumentDto[];
  conversation_id: string;
}

export interface MetaDto {
  demo_mode: boolean;
  llm_provider: string;
  embedding_provider: string;
  answer_model: string;
  max_upload_mb: number;
  max_jobs: number;
  max_question_chars: number;
}
