// SEAT-INBOX-PLAN-ACK-B2 (0.4.12 · 내부 문서 `SEAT-INBOX-PROTOCOL` §4 B2):
// Automatic ack/accept/reject/done receipt bridge between the plan ledger (`update_plan` /
// `subscribePlanUpdate` + `DecomposedTask` from `seat-task-decompose`) and `MsgStore.recordReceipt`
// (`source: 'plan'`), plus sender-side receipt observation (`listSenderReceipts` / `onSenderReceipt`).
//
// Invariants:
// - Structural evidence only: never guesses completion from free prose. Links mail via explicit
//   `sourceRequestId` (`msg:<id>`), explicit `stepMailMap`, or an explicit `msg:<id>` tag on a plan step.
// - Forward-only & compat ack: `MsgStore.recordReceipt` writes `accepted`/`rejected` (→ acked) and
//   `done` (→ done with required evidence) strictly forward-only.
// - Fail-soft: ledger write failures never crash `update_plan` or the TUI loop.

import { subscribePlanUpdate, type PlanState, type PlanStep } from '../../code-edit/plan-tool.js';
import { debug } from '../../debug/log.js';
import type { Receipt, ReceiptRecordOutcome, ReceiptState } from '../../msg/msg-receipts.js';
import type { MsgStore } from '../../msg/msg-store.js';
import type { DecomposedTask } from './seat-task-decompose.js';

export interface PlanReceiptTransition {
  readonly messageId: number;
  readonly recipient: string;
  readonly state: Extract<ReceiptState, 'accepted' | 'rejected' | 'done'>;
  readonly planItemId: string;
  readonly recorded: boolean;
  readonly receipt?: Receipt;
  readonly reason?: string;
}

export interface SenderReceiptSummary {
  readonly messageId: number;
  readonly from: string;
  readonly recipient: string;
  readonly latestState: ReceiptState;
  readonly latestAt: string;
  readonly planItemId?: string;
  readonly evidence?: string;
  readonly reason?: string;
  readonly history: readonly Receipt[];
}

export interface PlanAckBridgeDeps {
  readonly store: MsgStore;
  /** The seat executing the plan (the mail recipient). */
  readonly recipient: string;
  /** Plan update subscription seam (defaults to `subscribePlanUpdate` from `src/code-edit/plan-tool.ts`). */
  readonly subscribe?: (listener: (state: PlanState) => void) => () => void;
  /** Optional explicit mapping from step text (or normalized key) → ledger messageId. */
  readonly stepToMessageId?: ReadonlyMap<string, number> | ((step: PlanStep) => number | null);
  /** Optional sender-side callback invoked whenever a new receipt is committed for a mail-backed step. */
  readonly onSenderReceipt?: (receipt: Receipt) => void;
}

export interface PlanAckBridge {
  /** Manually process one PlanState snapshot (also called automatically on every `update_plan`). */
  syncPlanState(state: PlanState): readonly PlanReceiptTransition[];
  /** Sync receipts from decomposed mail tasks (`wireSeatMailToPlan` / `reconcilePlan` / `markTaskDone`). */
  syncDecomposedTasks(tasks: readonly DecomposedTask[]): readonly PlanReceiptTransition[];
  /** Register an explicit link from a plan step text to a mail ledger message id. */
  linkStep(stepText: string, messageId: number): void;
  /** Unsubscribe from `update_plan`. */
  dispose(): void;
}

const MSG_TAG_RE = /\bmsg:(\d+)\b/i;

/**
 * Extract a positive integer ledger message id from a structured `sourceRequestId` (`"msg:42"` or `"42"`)
 * or an explicit `msg:<id>` tag on a plan step. Returns null when absent or non-positive.
 */
export function parseMailMessageId(raw: string | undefined | null): number | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (/^\d+$/.test(trimmed)) {
    const id = Number(trimmed);
    return Number.isSafeInteger(id) && id > 0 ? id : null;
  }
  const match = MSG_TAG_RE.exec(trimmed);
  if (!match) return null;
  const id = Number(match[1]);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

function recordPlanReceiptSafe(
  store: MsgStore,
  input: {
    readonly messageId: number;
    readonly recipient: string;
    readonly state: Extract<ReceiptState, 'accepted' | 'rejected' | 'done'>;
    readonly planItemId: string;
    readonly evidence?: string;
    readonly reason?: string;
  },
  onSenderReceipt?: (receipt: Receipt) => void,
): PlanReceiptTransition {
  try {
    const outcome: ReceiptRecordOutcome = store.recordReceipt({
      messageId: input.messageId,
      recipient: input.recipient,
      state: input.state,
      source: 'plan',
      planItemId: input.planItemId,
      ...(input.evidence ? { evidence: input.evidence } : {}),
      ...(input.reason ? { reason: input.reason } : {}),
    });
    if (outcome.recorded) {
      if (onSenderReceipt) {
        try { onSenderReceipt(outcome.receipt); } catch { /* isolate observer error */ }
      }
      return {
        messageId: input.messageId,
        recipient: input.recipient,
        state: input.state,
        planItemId: input.planItemId,
        recorded: true,
        receipt: outcome.receipt,
      };
    }
    return {
      messageId: input.messageId,
      recipient: input.recipient,
      state: input.state,
      planItemId: input.planItemId,
      recorded: false,
      reason: outcome.reason,
    };
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    debug.log('msg', 'plan-ack.record-failed', {
      messageId: input.messageId,
      recipient: input.recipient,
      state: input.state,
      error: msg,
    });
    return {
      messageId: input.messageId,
      recipient: input.recipient,
      state: input.state,
      planItemId: input.planItemId,
      recorded: false,
      reason: msg,
    };
  }
}

/**
 * Sync receipts for `DecomposedTask[]` from `seat-task-decompose`:
 * - `queued` / `active` → `accepted` (compat auto-ack)
 * - `done` → `done` (with `doneEvidence` required by ledger; falls back to task id marker if absent)
 * - `cancelled` → `rejected` (with cancellation reason)
 * - `superseded` → `rejected` (recording `supersededBy` reason so sender knows the request was replaced)
 */
export function syncDecomposedPlanReceipts(
  store: MsgStore,
  recipient: string,
  tasks: readonly DecomposedTask[],
  onSenderReceipt?: (receipt: Receipt) => void,
): readonly PlanReceiptTransition[] {
  const transitions: PlanReceiptTransition[] = [];
  for (const task of tasks) {
    const messageId = parseMailMessageId(task.sourceRequestId);
    if (messageId === null) continue;
    if (task.status === 'queued' || task.status === 'active') {
      transitions.push(recordPlanReceiptSafe(store, {
        messageId,
        recipient,
        state: 'accepted',
        planItemId: task.id,
        evidence: `plan:${task.status}:${task.id}`,
      }, onSenderReceipt));
    } else if (task.status === 'done') {
      const evidence = task.doneEvidence?.trim() || `plan-task-done:${task.id}`;
      transitions.push(recordPlanReceiptSafe(store, {
        messageId,
        recipient,
        state: 'done',
        planItemId: task.id,
        evidence,
      }, onSenderReceipt));
    } else if (task.status === 'cancelled' || task.status === 'superseded') {
      const reason = task.status === 'superseded' && task.supersededBy
        ? `superseded-by:${task.supersededBy}`
        : `plan-task-${task.status}`;
      transitions.push(recordPlanReceiptSafe(store, {
        messageId,
        recipient,
        state: 'rejected',
        planItemId: task.id,
        reason,
      }, onSenderReceipt));
    }
  }
  return transitions;
}

/**
 * Subscribe to the session's `update_plan` tool and automatically commit `accepted` / `done` receipts
 * into `MsgStore` for mail-backed steps, notifying sender-side observers on every recorded transition.
 */
export function wirePlanToolReceipts(deps: PlanAckBridgeDeps): PlanAckBridge {
  const { store, recipient, onSenderReceipt } = deps;
  const subscribe = deps.subscribe ?? subscribePlanUpdate;
  const linkedSteps = new Map<string, number>();

  const resolveStepMessageId = (step: PlanStep): number | null => {
    const explicit = linkedSteps.get(step.step);
    if (explicit !== undefined) return explicit;
    if (deps.stepToMessageId) {
      const mapped = typeof deps.stepToMessageId === 'function'
        ? deps.stepToMessageId(step)
        : deps.stepToMessageId.get(step.step) ?? null;
      if (mapped !== null && Number.isSafeInteger(mapped) && mapped > 0) return mapped;
    }
    return parseMailMessageId(step.step);
  };

  const syncPlanState = (state: PlanState): readonly PlanReceiptTransition[] => {
    // Group steps by messageId: a mail is `done` only when ALL its linked steps are `completed`;
    // while any step is `pending` | `in_progress` | `waiting` | `blocked`, the mail is `accepted`.
    const grouped = new Map<number, { steps: Array<{ index: number; step: PlanStep }> }>();
    for (let i = 0; i < state.steps.length; i += 1) {
      const step = state.steps[i]!;
      const msgId = resolveStepMessageId(step);
      if (msgId === null) continue;
      let bucket = grouped.get(msgId);
      if (!bucket) {
        bucket = { steps: [] };
        grouped.set(msgId, bucket);
      }
      bucket.steps.push({ index: i, step });
    }

    const transitions: PlanReceiptTransition[] = [];
    for (const [messageId, bucket] of grouped) {
      const planItemId = `plan:v${state.version}:step-${bucket.steps[0]!.index}`;
      const allCompleted = bucket.steps.every((s) => s.step.status === 'completed');
      if (allCompleted) {
        const artifacts = bucket.steps.flatMap((s) => s.step.artifacts ?? []);
        const evidence = artifacts.length > 0
          ? `artifacts:${artifacts.join(',')}`
          : state.lastExplanation?.trim() || `plan-v${state.version}-completed`;
        transitions.push(recordPlanReceiptSafe(store, {
          messageId,
          recipient,
          state: 'done',
          planItemId,
          evidence,
        }, onSenderReceipt));
      } else {
        transitions.push(recordPlanReceiptSafe(store, {
          messageId,
          recipient,
          state: 'accepted',
          planItemId,
          evidence: `plan-v${state.version}:${bucket.steps.map((s) => s.step.status).join(',')}`,
        }, onSenderReceipt));
      }
    }
    return transitions;
  };

  const unsubscribe = subscribe((state) => {
    syncPlanState(state);
  });

  return {
    syncPlanState,
    syncDecomposedTasks: (tasks) => syncDecomposedPlanReceipts(store, recipient, tasks, onSenderReceipt),
    linkStep(stepText, messageId) {
      if (!Number.isSafeInteger(messageId) || messageId <= 0) {
        throw new Error(`messageId must be a positive integer (got ${String(messageId)})`);
      }
      linkedSteps.set(stepText, messageId);
    },
    dispose: unsubscribe,
  };
}

/**
 * Sender-side receipt view ("보낸 쪽 영수증"): aggregates receipt history per `(messageId, recipient)`
 * for messages sent by `senderSeat` so the sender can see accepted / rejected / done status + evidence.
 */
export function listSenderReceipts(
  store: MsgStore,
  senderSeat: string,
  opts: { readonly messageId?: number } = {},
): readonly SenderReceiptSummary[] {
  const rows = store.listReceipts({
    from: senderSeat,
    ...(opts.messageId !== undefined ? { messageId: opts.messageId } : {}),
  });
  const grouped = new Map<string, Receipt[]>();
  for (const row of rows) {
    if (row.state === 'posted') continue;
    const key = `${row.messageId}:${row.recipient}`;
    let list = grouped.get(key);
    if (!list) {
      list = [];
      grouped.set(key, list);
    }
    list.push(row);
  }
  const summaries: SenderReceiptSummary[] = [];
  for (const history of grouped.values()) {
    const latest = history.at(-1)!;
    summaries.push({
      messageId: latest.messageId,
      from: latest.from,
      recipient: latest.recipient,
      latestState: latest.state,
      latestAt: latest.at,
      ...(latest.planItemId ? { planItemId: latest.planItemId } : {}),
      ...(latest.evidence ? { evidence: latest.evidence } : {}),
      ...(latest.reason ? { reason: latest.reason } : {}),
      history,
    });
  }
  return summaries;
}
