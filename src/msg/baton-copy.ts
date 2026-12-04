// ELS-HQ-ACTING-BATON ③ (seat-state/OP/orders/OP-ACTING-BATON-1123.md):
// While OP's acting baton is active in `<stateRoot>/els/baton.json`, mail, approval requests, and alerts
// addressed to OP are also copied to the acting seat (e.g. TC) while the original stays untouched in OP's inbox.
// Boundary-clean: reads baton.json directly via node:fs with zero src/els/ imports (respects src/els/boundary.test.ts).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { MessageEnvelope } from './msg-envelope.js';

export const BATON_COPY_REF_PREFIX = 'baton-copy-of:';
const SEAT_RE = /^[A-Z][A-Z0-9_-]{0,63}$/;
const ISO_TS_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/;

export interface ActiveBatonLease {
  readonly owner: string;
  readonly acting: string;
  readonly expiresAt: string;
  readonly reason: string;
}

/** Read and validate `<batonDir>/baton.json` against `nowMs`. Missing, invalid, or expired → null (fail-soft). */
export function readActiveBatonFile(batonDir: string, nowMs: number): ActiveBatonLease | null {
  if (!Number.isFinite(nowMs)) return null;
  try {
    const raw: unknown = JSON.parse(readFileSync(join(batonDir, 'baton.json'), 'utf8'));
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const row = raw as Record<string, unknown>;
    if (
      row.owner !== 'OP'
      || typeof row.acting !== 'string'
      || !SEAT_RE.test(row.acting)
      || row.acting === row.owner
      || typeof row.reason !== 'string'
      || !row.reason.trim()
      || /[\r\n]/.test(row.reason)
      || typeof row.expiresAt !== 'string'
      || !ISO_TS_RE.test(row.expiresAt)
    ) {
      return null;
    }
    const expiresMs = Date.parse(row.expiresAt);
    if (!Number.isFinite(expiresMs) || expiresMs <= nowMs) return null;
    return {
      owner: row.owner,
      acting: row.acting,
      expiresAt: row.expiresAt,
      reason: row.reason,
    };
  } catch {
    return null;
  }
}

/**
 * Build the acting-seat copy envelope for a newly posted OP message.
 * Returns null if the message is not addressed to the baton owner, came from the acting seat itself (anti-echo),
 * or is already a baton copy (anti-loop).
 */
export function buildBatonCopyEnvelope(
  original: {
    readonly id: number;
    readonly from: string;
    readonly to: string;
    readonly body: string;
    readonly kind?: string;
    readonly intent?: MessageEnvelope['intent'];
    readonly refs?: readonly string[];
    readonly needsAck?: boolean;
    readonly priority?: number;
    readonly deadlineAt?: string;
    readonly doneWhen?: string;
    readonly correlationId?: string;
  },
  baton: ActiveBatonLease,
): MessageEnvelope | null {
  if (original.to !== baton.owner) return null;
  if (original.from === baton.acting) return null;
  const refs = original.refs ?? [];
  if (refs.some((ref) => ref.startsWith(BATON_COPY_REF_PREFIX))) return null;
  return {
    from: original.from,
    to: baton.acting,
    body: `[OP 대행 사본 · 원문 #${original.id} → ${baton.owner}] ${original.body}`,
    kind: original.kind ?? 'notice',
    replyTo: original.id,
    refs: [...refs, `${BATON_COPY_REF_PREFIX}${original.id}`, `baton-owner:${baton.owner}`, `baton-acting:${baton.acting}`],
    ...(original.intent ? { intent: original.intent } : {}),
    ...(original.needsAck !== undefined ? { needsAck: original.needsAck } : {}),
    ...(original.priority !== undefined ? { priority: original.priority } : {}),
    ...(original.deadlineAt ? { deadlineAt: original.deadlineAt } : {}),
    ...(original.doneWhen ? { doneWhen: original.doneWhen } : {}),
    ...(original.correlationId ? { correlationId: original.correlationId } : {}),
  };
}
