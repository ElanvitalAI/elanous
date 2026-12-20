// Shared action outcome for screen hands (RTCU-NATIVE-EXECUTE-THROUGH-GATE · RTCU-NATIVE-SCREEN-LEDGER).
// The fact that an action was applied is kept apart from whether the ledger recorded it. A ledger fault after the
// input happened must never read as «not applied»: the caller would retry an action that is already on the screen.
//   applied            — applied and recorded
//   applied-unrecorded — applied, the ledger row failed · never retry · later actions are refused (fail-closed)
//   applied-unknown    — input delivery started, then failed or threw · it may be partly on the screen ·
//                        never retry · later actions are refused (fail-closed)
//   not-applied        — failed before any input was delivered, recorded · the only outcome the caller may retry
//   cancelled          — aborted before anything was applied
//   failed             — nothing applied and the ledger could not record it · never retry · later actions refused

export type ActionStatus = 'applied' | 'applied-unrecorded' | 'applied-unknown' | 'not-applied' | 'cancelled' | 'failed';

export interface ActionOutcome {
  status: ActionStatus;
  /** The action took effect on the target (input delivered). 'unknown' = delivery started and did not finish
   *  cleanly, so part of it may be on the screen. Independent of `recorded`. */
  applied: boolean | 'unknown';
  /** The ledger row for this outcome was written. */
  recorded: boolean;
  /** Safe to try the same action again. Never true once anything was applied or the ledger failed. */
  retry: boolean;
  reason?: string;
}

const withReason = (outcome: ActionOutcome, reason?: string): ActionOutcome => (reason ? { ...outcome, reason } : outcome);

/**
 * Settle an action after the input layer answered. `ledgerWrite` records the outcome row; a throw (or a rejected
 * promise) is a ledger fault. An applied action stays applied whatever the ledger does.
 */
export async function afterApply(appliedOk: boolean, ledgerWrite: () => unknown, reason?: string): Promise<ActionOutcome> {
  let recorded = true;
  try {
    await ledgerWrite();
  } catch {
    recorded = false;
  }
  if (appliedOk) {
    return recorded
      ? withReason({ status: 'applied', applied: true, recorded: true, retry: false }, reason)
      : withReason({ status: 'applied-unrecorded', applied: true, recorded: false, retry: false }, reason ?? 'ledger write failed after the action');
  }
  return recorded
    ? withReason({ status: 'not-applied', applied: false, recorded: true, retry: true }, reason)
    : withReason({ status: 'failed', applied: false, recorded: false, retry: false }, reason ?? 'ledger write failed');
}

/** One attempt at the input layer: `started` = input delivery began (the backend was called). `ok` = 'unknown'
 *  when the backend threw. */
export interface ActionAttempt {
  started: boolean;
  ok: boolean | 'unknown';
}

/**
 * Settle an attempt. Clean success → afterApply(true). A failure before delivery started → afterApply(false)
 * (not-applied · retryable). A failure or throw after delivery started → applied-unknown: never retried, and the
 * session must stop, whatever the ledger does.
 */
export async function afterAttempt(attempt: ActionAttempt, ledgerWrite: () => unknown, reason?: string): Promise<ActionOutcome> {
  if (attempt.ok === true) return afterApply(true, ledgerWrite, reason);
  if (!attempt.started) return afterApply(false, ledgerWrite, reason);
  let recorded = true;
  try {
    await ledgerWrite();
  } catch {
    recorded = false;
  }
  return { status: 'applied-unknown', applied: 'unknown', recorded, retry: false,
    reason: reason ?? 'input delivery started and did not finish cleanly' };
}

/** An abort before anything was applied. Recording is best effort: an unrecorded cancel still stops the session. */
export async function cancelled(ledgerWrite: () => unknown, reason = 'aborted'): Promise<ActionOutcome> {
  let recorded = true;
  try {
    await ledgerWrite();
  } catch {
    recorded = false;
  }
  return { status: 'cancelled', applied: false, recorded, retry: false, reason };
}

/** True only when retrying cannot repeat an applied action and the ledger is healthy. */
export function isRetrySafe(outcome: ActionOutcome): boolean {
  return outcome.retry === true && outcome.applied === false && outcome.recorded && outcome.status === 'not-applied';
}

/** True when the session must refuse every later action: the ledger failed, or the screen state is unknown. */
export function mustStop(outcome: ActionOutcome): boolean {
  return !outcome.recorded || outcome.status === 'applied-unknown';
}

/** UIA must observe the expected change on the bound window. Uncertain delivery stops the host. */
export function recheckUia(invoked: boolean, observed: unknown, expected: string) {
  return invoked && observed === expected
    ? { applied: true }
    : { applied: false, started: true, reason: 'UIA did not confirm the expected window change' };
}
