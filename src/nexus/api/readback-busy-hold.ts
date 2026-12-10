/**
 * Readback busy-hold rule (`READBACK-BUSY-HAND-FALSE-INCIDENT-1`):
 *   - A hand holding WIP (`wipCount > 0` or `hasWip`) while mid-turn with held mail
 *     defers readback failure judgment until the turn boundary (`defer-until-turn-boundary`, `incident: false`).
 *   - A coordinator at or under `unreadLimit` (`unreadCount <= unreadLimit`) with held mail
 *     also waits for the turn boundary (`defer-until-turn-boundary`, `incident: false`).
 *   - Same `(action, target)` repeats within the batch fold into a single record (`foldReadbackRepeats`).
 *   - Outside hold conditions, baseline normal readback evaluation runs unchanged.
 */

export type ReadbackHoldDecisionKind = 'defer-until-turn-boundary' | 'evaluate-normally';

export interface ReadbackBusyHoldInput {
  readonly action: string;
  readonly target: string;
  readonly role: 'hand' | 'coordinator' | 'other';
  /** Number of claimed/active WIP cells for this seat (or boolean via `hasWip`). */
  readonly wipCount?: number;
  readonly hasWip?: boolean;
  /** True while the seat is actively mid-turn (has not reached a turn boundary yet). */
  readonly midTurn: boolean;
  /** True when mail delivery was held/queued until the next turn boundary. */
  readonly mailHeld: boolean;
  /** Coordinator unread message count when `role === 'coordinator'`. */
  readonly unreadCount?: number;
  /** Policy threshold N for coordinator unread hold (`unreadCount <= unreadLimit`). */
  readonly unreadLimit?: number;
}

export interface ReadbackBusyHoldDecision {
  readonly decision: ReadbackHoldDecisionKind;
  readonly incident: boolean;
  readonly closeWithoutIncident: boolean;
  readonly reason: 'hand-wip-mid-turn' | 'coordinator-unread-at-or-under-limit' | 'outside-hold-condition';
}

export interface FoldedReadbackRepeat {
  readonly key: string;
  readonly action: string;
  readonly target: string;
  readonly count: number;
  readonly decision: ReadbackHoldDecisionKind;
  readonly incident: boolean;
  readonly closeWithoutIncident: boolean;
  readonly crownEscalations: number;
}

export function evaluateReadbackBusyHold(input: ReadbackBusyHoldInput): ReadbackBusyHoldDecision {
  const target = input.target.trim();
  const action = input.action.trim();
  if (!target || !action || !input.mailHeld) {
    return {
      decision: 'evaluate-normally',
      incident: true,
      closeWithoutIncident: false,
      reason: 'outside-hold-condition',
    };
  }

  const holdsWip = input.hasWip === true || (typeof input.wipCount === 'number' && Number.isFinite(input.wipCount) && input.wipCount > 0);
  if (input.role === 'hand' && holdsWip && input.midTurn) {
    return {
      decision: 'defer-until-turn-boundary',
      incident: false,
      closeWithoutIncident: true,
      reason: 'hand-wip-mid-turn',
    };
  }

  if (
    input.role === 'coordinator' &&
    typeof input.unreadCount === 'number' &&
    Number.isFinite(input.unreadCount) &&
    input.unreadCount >= 0 &&
    typeof input.unreadLimit === 'number' &&
    Number.isFinite(input.unreadLimit) &&
    input.unreadCount <= input.unreadLimit
  ) {
    return {
      decision: 'defer-until-turn-boundary',
      incident: false,
      closeWithoutIncident: true,
      reason: 'coordinator-unread-at-or-under-limit',
    };
  }

  return {
    decision: 'evaluate-normally',
    incident: true,
    closeWithoutIncident: false,
    reason: 'outside-hold-condition',
  };
}

/**
 * Predicate helper compatible with `checkReadbacks(..., { where })`:
 * returns `false` (skip/hold failure check) when deferred until turn boundary,
 * and `true` (run normal main check) outside hold conditions.
 */
export function shouldCheckReadbackNow(input: ReadbackBusyHoldInput): boolean {
  return evaluateReadbackBusyHold(input).decision === 'evaluate-normally';
}

/**
 * Fold repeated readback items on the same `(action, target)` into one entry so
 * repeated busy/held evaluations never multiply into multiple incidents or CROWN escalations.
 */
export function foldReadbackRepeats(items: readonly ReadbackBusyHoldInput[]): FoldedReadbackRepeat[] {
  const byKey = new Map<string, { first: ReadbackBusyHoldInput; verdict: ReadbackBusyHoldDecision; count: number }>();
  for (const item of items) {
    const verdict = evaluateReadbackBusyHold(item);
    const key = `${item.action}:${item.target.toUpperCase()}`;
    const prev = byKey.get(key);
    if (!prev) {
      byKey.set(key, { first: item, verdict, count: 1 });
    } else {
      prev.count += 1;
      if (verdict.decision === 'evaluate-normally') {
        prev.verdict = verdict;
      }
    }
  }
  return [...byKey.entries()].map(([key, entry]) => ({
    key,
    action: entry.first.action,
    target: entry.first.target,
    count: entry.count,
    decision: entry.verdict.decision,
    incident: entry.verdict.incident,
    closeWithoutIncident: entry.verdict.closeWithoutIncident,
    crownEscalations: 0,
  }));
}
