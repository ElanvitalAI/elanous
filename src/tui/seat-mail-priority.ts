import { firstClassReason, type FirstClassInput, type FirstClassReason } from '../kit/first-class-lane/index.js';

/**
 * SEAT-STEER-PREEMPT JUD security HOLD (b5c5c3b3): `msg post --from` is not bound to an authenticated seat, so a sender
 * name (OP · 대표) and the ledger origin derived from it grant NO priority and NO preemption. A decision is recognised by
 * its structured intent alone (`--intent decision`, or legacy `--kind decision`, normalised by the ledger read), and that
 * only guarantees delivery — it is never folded into the cap summary. Order stays FIFO by msgId.
 */
export function isDecisionMail(message: { intent?: string | null }): boolean {
  return message.intent === 'decision';
}

/**
 * OP-FIRST-CLASS-DECISION-LANE (대표 12-02) — the first-class reason of a ledger mail (crown · incident · card · deadline) from its
 * structured fields only (graphs/policies/first-class-decision-lane.yaml). Delivery like a decision (never collapsed by the cap)
 * ⊕ the head of the TUI queue ⊕ never given up on a failed turn.
 */
export function firstClassOfMail(message: FirstClassInput & { readonly origin?: { readonly kind?: string | null; readonly delegatedByCrown?: boolean | null } | null }): FirstClassReason | null {
  return firstClassReason(message);
}

/** An urgent mail is marked at the start of its kind or body, after whitespace. */
export function isUrgentSeatMail(message: { kind?: string | null; body: string }): boolean {
  return [message.kind, message.body].some(value => typeof value === 'string' && /^[🔴⚡]/u.test(value.trimStart()));
}

/** Urgent mail keeps arrival order, as does every other item. No queued work is discarded. */
export function prioritizeSeatMail<T>(items: readonly T[], isUrgent: (item: T) => boolean): T[] {
  const urgent: T[] = [];
  const ordinary: T[] = [];
  for (const item of items) (isUrgent(item) ? urgent : ordinary).push(item);
  return [...urgent, ...ordinary];
}
