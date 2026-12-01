// kit/hand-ledger/events — HAND-LEDGER (0.4.2 P1 · 내부 문서 `HAND-CONTRACT` §4):
// Hand execution events & post-commit effect outbox rows ride the existing world ledger
// (resource-ledger/events.jsonl) — no new ledger location.
// Pure: types + validators only (resource-ledger.ts validates every line on read and append).
import { HAND_1D_EVENT_KINDS, type Hand1dEventKind } from '../../acp/codex-hand-event-adapter.js';

export type HandTerminalStatus = 'completed' | 'interrupted' | 'cancelled' | 'failed';
export type HandTerminalDisposition = 'reusable' | 'broken';
export type HandEffectKind = 'mail' | 'bus' | 'card' | 'pr-comment' | 'els-badge';

export interface HandExecutionEvent {
  readonly event: 'hand-event';
  readonly at: string;
  readonly seq: number;
  readonly hand: string;
  readonly sessionId: string;
  readonly turnId: string;
  readonly kind: Hand1dEventKind;
  readonly payload: Readonly<Record<string, unknown>>;
}

export interface HandEffectEnqueuedEvent {
  readonly event: 'hand-effect-enqueued';
  readonly at: string;
  readonly effectId: string;
  readonly sessionId: string;
  readonly turnId: string;
  readonly sourceSeq: number;
  readonly effectKind: HandEffectKind;
  readonly payload: Readonly<Record<string, unknown>>;
}

export interface HandEffectAppliedEvent {
  readonly event: 'hand-effect-applied';
  readonly at: string;
  readonly effectId: string;
  readonly sessionId: string;
  readonly turnId: string;
  readonly status: 'applied' | 'failed';
  readonly detail?: string;
}

export type HandLedgerEvent = HandExecutionEvent | HandEffectEnqueuedEvent | HandEffectAppliedEvent;

export const HAND_LEDGER_EVENT_TYPES = ['hand-event', 'hand-effect-enqueued', 'hand-effect-applied'] as const;

const isRec = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const nonEmpty = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0;
const validTs = (v: unknown): boolean => typeof v === 'string' && Number.isFinite(Date.parse(v));
const posInt = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 1;

function isEffectKind(v: unknown): v is HandEffectKind {
  return v === 'mail' || v === 'bus' || v === 'card' || v === 'pr-comment' || v === 'els-badge';
}

function isTerminalStatus(v: unknown): v is HandTerminalStatus {
  return v === 'completed' || v === 'interrupted' || v === 'cancelled' || v === 'failed';
}

function isTerminalDisposition(v: unknown): v is HandTerminalDisposition {
  return v === 'reusable' || v === 'broken';
}

function validTerminalPayload(payload: Record<string, unknown>): boolean {
  if (!isTerminalStatus(payload.status) || !isTerminalDisposition(payload.disposition)) return false;
  if (payload.failure !== undefined) {
    if (!isRec(payload.failure) || !nonEmpty(payload.failure.class)) return false;
    if (payload.failure.class === 'usage_limit' && !validTs(payload.failure.resetAt)) return false;
  }
  return true;
}

/** Validate one parsed world-ledger row of a hand-ledger event type. */
export function validHandLedgerEvent(row: Record<string, unknown>): boolean {
  if (!validTs(row.at)) return false;
  if (row.event === 'hand-event') {
    if (!posInt(row.seq) || !nonEmpty(row.hand) || !nonEmpty(row.sessionId) || !nonEmpty(row.turnId)) return false;
    if (typeof row.kind !== 'string' || !(HAND_1D_EVENT_KINDS as readonly string[]).includes(row.kind)) return false;
    if (!isRec(row.payload)) return false;
    if (row.kind === 'turn.terminal') return validTerminalPayload(row.payload);
    return true;
  }
  if (row.event === 'hand-effect-enqueued') {
    return nonEmpty(row.effectId) && nonEmpty(row.sessionId) && nonEmpty(row.turnId)
      && posInt(row.sourceSeq) && isEffectKind(row.effectKind) && isRec(row.payload);
  }
  if (row.event === 'hand-effect-applied') {
    return nonEmpty(row.effectId) && nonEmpty(row.sessionId) && nonEmpty(row.turnId)
      && (row.status === 'applied' || row.status === 'failed')
      && (row.detail === undefined || typeof row.detail === 'string');
  }
  return false;
}
