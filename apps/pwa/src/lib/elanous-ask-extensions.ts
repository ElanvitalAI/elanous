// elanous/ask/* TypeScript schema mirror — PWA side.
// M4 of PLAN-ask-user-question-cross-surface-2026-05-13.
//
// Canonical schema lives at monad-agent's `src/acp/ask-extensions.ts`
// (server) + `src/ask-user-question/types.ts` (LLM-facing). PWA imports
// nothing from `src/` because Next.js compiles outside that path; this
// file is a manual mirror that must stay in lock-step with method names
// + payload shapes. Shape-drift = wire failure — guarded by `coerce*`
// helpers that reject malformed payloads at the boundary instead of
// propagating undefined into the React tree.

/** Method names — must match `src/acp/ask-extensions.ts` exactly. */
export const ELANOUS_ASK_REQUEST_METHOD = 'elanous/ask/request' as const;
export const ELANOUS_ASK_CANCEL_METHOD = 'elanous/ask/cancel' as const;

/** Server → client notification: this approval question has ended (answered elsewhere, stopped, or out of time) — an open card for it closes.
 *  Payload = { sessionId, toolCallId }. */
export const ELANOUS_APPROVAL_ENDED_METHOD = 'elanous/approval/ended' as const;

/** One option within a question. */
export interface AskQuestionOption {
  label: string;
  description: string;
  /** Optional preview — if present, rendered under the description. */
  preview?: string;
}

/** A table to press, drawn in place of `question`. Mirrors `QuestionRows` of src/ask-user-question/types.ts. */
export interface AskQuestionRows {
  lead: string;
  /** Told anew at each press: {count} ticked rows, {length} seconds under their spans. */
  tally: string;
  items: { id: string; text: string; ticked: boolean; span?: [number, number] }[];
  after?: string;
}

export interface AskQuestion {
  id: string;
  header: string;
  question: string;
  options: AskQuestionOption[];
  /** Zero-based recommended option, when supplied by the question. */
  recommendedIndex?: number;
  multiSelect?: boolean;
  includeOther?: boolean;
  rows?: AskQuestionRows;
  /** Render only while each referenced question has the specified selected label. */
  visibleWhen?: Record<string, string>;
}

export interface AskUserQuestionRequest {
  appInterview?: import('../../../../src/graph-runner/app-build/bounded-interview').BoundedInterviewCard;
  questions: AskQuestion[];
  /** Existing question-card deadline, carried unchanged from the ACP request. */
  expiresAt?: string;
  /** AXON F4 optional routing hint — round-tripped only. */
  delivery?: string;
}

/** Server → client extMethod params payload. */
export interface ElanousAskRequestPayload {
  id: string;
  request: AskUserQuestionRequest;
}

/** Server → client extNotification cancel payload. */
export interface ElanousAskCancelPayload {
  id: string;
  reason?: string;
}

/** Per-question answer value — string for single-select, string[] for
 *  multi-select. */
export type AnswerValue = string | string[];

/** Client → server response payload (returned as the JSON-RPC `result`
 *  of `elanous/ask/request`). */
export interface AskUserQuestionResult {
  interviewReply?: import('../../../../src/graph-runner/app-build/bounded-interview').BoundedInterviewReply;
  answers: Record<string, AnswerValue>;
  otherText?: Record<string, string>;
  /** Ids of the ticked rows by question id, as the person left them. */
  ticked?: Record<string, string[]>;
  cancelled?: boolean;
  answeredBy?: 'human' | 'agent';
}

/** Sentinel label used when the user picks the "Other" row. Matches
 *  server-side `OTHER_LABEL` so the dispatcher's parsers don't need a
 *  second special case. */
export const ASK_OTHER_LABEL = 'Other';

// ── inbound payload validators ────────────────────────────────────

export function parseElanousAskRequestPayload(raw: unknown): ElanousAskRequestPayload | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as { id?: unknown; request?: unknown };
  if (typeof o.id !== 'string' || !o.id) return null;
  if (!o.request || typeof o.request !== 'object') return null;
  const req = o.request as { questions?: unknown; expiresAt?: unknown };
  if (!Array.isArray(req.questions) || req.questions.length === 0) return null;
  if (req.expiresAt !== undefined && typeof req.expiresAt !== 'string') return null;
  // Trust the shape past the questions[] gate — server-side dispatcher
  // has already validated the inner items via `parseQuestionRequest`.
  return { id: o.id, request: o.request as AskUserQuestionRequest };
}

export function parseElanousAskCancelPayload(raw: unknown): ElanousAskCancelPayload | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as { id?: unknown; reason?: unknown };
  if (typeof o.id !== 'string' || !o.id) return null;
  return {
    id: o.id,
    ...(typeof o.reason === 'string' ? { reason: o.reason } : {}),
  };
}
