import { isIrreversible } from './decision-cards.js';
import type { DecisionEntry } from './decision-ledger.js';
import { decisionSurfaces } from '../work-canvas/hitl.js';

/** How close a deadline must be for an otherwise reversible decision to ring the phone. */
export const WEB_PUSH_URGENT_WINDOW_MS = 24 * 3600_000;

export type WebPushUrgency = 'irreversible' | 'due-soon' | 'not-urgent' | 'due-unreadable' | 'tier-quiet';

/** The urgencies that ring the phone (DESKTOP-HITL-CARD: a tier without `push` — graphs/policies/desktop-hitl-card.yaml — stays quiet). */
export const webPushRings = (urgency: WebPushUrgency): boolean => urgency !== 'not-urgent' && urgency !== 'tier-quiet';

/** Web push rings only for urgent decisions; an unreadable deadline is its own value (fail open, never folded into not-urgent). */
export function webPushUrgency(entry: DecisionEntry, now: Date): WebPushUrgency {
  if (isIrreversible(entry)) return 'irreversible';
  if (!decisionSurfaces(entry).push) return 'tier-quiet';
  if (entry.dueAt !== undefined) {
    const due = Date.parse(entry.dueAt);
    if (!Number.isFinite(due)) return 'due-unreadable';
    if (due - now.getTime() <= WEB_PUSH_URGENT_WINDOW_MS) return 'due-soon';
  }
  return 'not-urgent';
}

export const DECISION_IN_CARD = /^🗳 결정 요청 (D-\d{8}-\d+)(?: ·|\n)/;
export const DECISION_IN_REMINDER = /^⏰ 기한 2시간 전 — (D-\d{8}-\d+) /;
