/**
 * SIGNAL-ATTENTION-CHANNEL (0.4.7 · 정본 C · 내부 문서 `SEAT-TURN-AND-SIGNAL` R5) —
 * Wake = panel signal (NEVER a mail row). Unifies `idle-nudge`, `coach-card`, `steward-wake`, and `assign-wake`
 * onto one wake-only panel-signal channel backed by the shared wake ledger (`src/seat/wake-ledger.ts`).
 *
 * S: idle-nudge, coach cards, and steward wakes previously wrote wake mail rows into `msg_messages`, creating inbox
 *    floods and duplicate wakes across independent wakers.
 * C: wake-only sources must deliver via the pane attention channel (`deliverPane`) guarded by `claimSeatWake`,
 *    writing 0 rows to `msg_messages`. Unanswered wakes stop at the shared limit and emit one escalation callback.
 * Q: how does a waker nudge a seat without polluting mail, and how are duplicate or dead-hand wakes stopped?
 * A: `sendAttentionSignal(input, ports)` validates the wake source & one-line prompt, claims the shared wake window,
 *    and delivers strictly to the panel signal port (0 mail writes); `assertNotWakeMail` guards mail doors.
 */
import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { debug } from '../debug/log.js';
import { effectiveInstanceRoot } from '../instance/resolve.js';
import { claimSeatWake, defaultWakeLedgerPath, type SeatWakeRow } from './wake-ledger.js';

export const ATTENTION_SOURCES = ['idle-nudge', 'coach-card', 'steward-wake', 'assign-wake'] as const;
export type AttentionSource = typeof ATTENTION_SOURCES[number];

const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/;

export function isWakeOnlySource(raw: string | undefined | null): raw is AttentionSource {
  if (!raw) return false;
  return (ATTENTION_SOURCES as readonly string[]).includes(raw.trim().toLowerCase());
}

export function normalizeAttentionSource(raw: string): AttentionSource {
  const value = raw.trim().toLowerCase();
  if (!isWakeOnlySource(value)) {
    throw new Error(`attention channel: source must be ${ATTENTION_SOURCES.join(' | ')}: ${JSON.stringify(raw)}`);
  }
  return value;
}

export function normalizeAttentionLine(raw: string): string {
  const line = raw.trim();
  if (!line) throw new Error('attention channel: prompt line must be non-empty');
  if (CONTROL_CHAR_RE.test(line)) {
    throw new Error('attention channel: prompt line must be a single line with no control characters');
  }
  return line;
}

/**
 * Guard for mail-posting boundaries: wake-only sources (`idle-nudge`, `coach-card`, `steward-wake`, `assign-wake`)
 * belong strictly on the panel attention channel, never in `msg_messages`.
 */
export function assertNotWakeMail(envelope: { readonly source?: string | null; readonly kind?: string | null; readonly refs?: readonly string[] }): void {
  if (isWakeOnlySource(envelope.source)) {
    throw new Error(`attention channel: wake-only source «${envelope.source}» must use panel signal, not mail`);
  }
  if (envelope.kind && envelope.kind.trim().toLowerCase() === 'idle-nudge') {
    throw new Error('attention channel: kind «idle-nudge» must use panel signal, not mail');
  }
  const badRef = (envelope.refs ?? []).find((r) => {
    const low = r.trim().toLowerCase();
    return low === 'channel:attention' || low === 'wake:idle-nudge' || low === 'wake:coach-card' || low === 'wake:steward-wake';
  });
  if (badRef) {
    throw new Error(`attention channel: ref «${badRef}» must use panel signal, not mail`);
  }
}

export interface AttentionSignalInput {
  readonly seat: string;
  readonly source: AttentionSource;
  readonly line: string;
  readonly cell?: string;
  readonly atMs?: number;
  readonly windowMs?: number;
  readonly lastActivityMs?: number | null;
}

export interface AttentionPaneDelivery {
  readonly ok: boolean;
  readonly transport: 'els-pane' | 'panel-signal';
  readonly detail: string;
}

export interface AttentionChannelPorts {
  readonly wakeLedgerPath?: string;
  readonly auditPath?: string | null;
  readonly deliverPane: (payload: {
    readonly seat: string;
    readonly source: AttentionSource;
    readonly cell: string;
    readonly line: string;
  }) => AttentionPaneDelivery;
  readonly onEscalate?: (info: {
    readonly seat: string;
    readonly source: AttentionSource;
    readonly cell: string;
    readonly count: number;
    readonly line: string;
  }) => void;
}

export type AttentionSignalResult =
  | {
    readonly status: 'sent';
    readonly channel: 'panel-signal';
    readonly mailWrites: 0;
    readonly seat: string;
    readonly source: AttentionSource;
    readonly cell: string;
    readonly delivery: AttentionPaneDelivery;
  }
  | {
    readonly status: 'suppressed';
    readonly reason: 'already-woken';
    readonly channel: 'panel-signal';
    readonly mailWrites: 0;
    readonly seat: string;
    readonly source: AttentionSource;
    readonly cell: string;
    readonly line: string;
    readonly prior: SeatWakeRow;
  }
  | {
    readonly status: 'escalated';
    readonly reason: 'unanswered-limit';
    readonly channel: 'panel-signal';
    readonly mailWrites: 0;
    readonly seat: string;
    readonly source: AttentionSource;
    readonly cell: string;
    readonly count: number;
    readonly raised: boolean;
    readonly line: string;
  }
  | {
    readonly status: 'failed';
    readonly reason: 'pane-delivery-failed';
    readonly channel: 'panel-signal';
    readonly mailWrites: 0;
    readonly seat: string;
    readonly source: AttentionSource;
    readonly cell: string;
    readonly delivery: AttentionPaneDelivery;
  };

export const defaultAttentionAuditPath = (): string =>
  join(effectiveInstanceRoot(), 'steward', 'attention-signals.jsonl');

function recordAudit(auditPath: string | null | undefined, row: Record<string, unknown>): void {
  if (!auditPath) return;
  try {
    mkdirSync(dirname(auditPath), { recursive: true, mode: 0o700 });
    appendFileSync(auditPath, `${JSON.stringify(row)}\n`, { mode: 0o600 });
  } catch { /* fail-open audit trail */ }
}

/**
 * Send one wake signal over the panel attention channel (0 mail writes).
 * Enforces the shared wake dedupe window and unanswered-wake escalation cap before delivering to the pane.
 */
export function sendAttentionSignal(input: AttentionSignalInput, ports: AttentionChannelPorts): AttentionSignalResult {
  const seat = input.seat.trim().toUpperCase();
  if (!seat) throw new Error('attention channel: seat is required');
  const source = normalizeAttentionSource(input.source);
  const line = normalizeAttentionLine(input.line);
  const cell = input.cell?.trim() || '-';
  const atMs = input.atMs ?? Date.now();
  const ledgerPath = ports.wakeLedgerPath ?? defaultWakeLedgerPath();

  const claim = claimSeatWake(ledgerPath, {
    seat,
    by: source,
    cell,
    atMs,
    ...(input.windowMs !== undefined ? { windowMs: input.windowMs } : {}),
    ...(input.lastActivityMs !== undefined ? { lastActivityMs: input.lastActivityMs } : {}),
  });

  if (!claim.ok) {
    if (claim.unanswered) {
      if (claim.unanswered.raise) {
        ports.onEscalate?.({ seat, source, cell, count: claim.unanswered.count, line: claim.line });
      }
      const res: AttentionSignalResult = {
        status: 'escalated',
        reason: 'unanswered-limit',
        channel: 'panel-signal',
        mailWrites: 0,
        seat,
        source,
        cell,
        count: claim.unanswered.count,
        raised: claim.unanswered.raise,
        line: claim.line,
      };
      recordAudit(ports.auditPath, { at: new Date(atMs).toISOString(), ...res });
      try { debug.log('signal', 'attention.escalated', { seat, source, cell, count: res.count, raised: res.raised }); } catch { /* fail-open */ }
      return res;
    }

    const res: AttentionSignalResult = {
      status: 'suppressed',
      reason: 'already-woken',
      channel: 'panel-signal',
      mailWrites: 0,
      seat,
      source,
      cell,
      line: claim.line,
      prior: claim.prior,
    };
    recordAudit(ports.auditPath, { at: new Date(atMs).toISOString(), ...res });
    try { debug.log('signal', 'attention.suppressed', { seat, source, cell, priorBy: claim.prior.by }); } catch { /* fail-open */ }
    return res;
  }

  const delivery = ports.deliverPane({ seat, source, cell, line });
  const res: AttentionSignalResult = delivery.ok
    ? { status: 'sent', channel: 'panel-signal', mailWrites: 0, seat, source, cell, delivery }
    : { status: 'failed', reason: 'pane-delivery-failed', channel: 'panel-signal', mailWrites: 0, seat, source, cell, delivery };

  recordAudit(ports.auditPath, { at: new Date(atMs).toISOString(), ...res });
  try { debug.log('signal', delivery.ok ? 'attention.sent' : 'attention.failed', { seat, source, cell, transport: delivery.transport }); } catch { /* fail-open */ }
  return res;
}
