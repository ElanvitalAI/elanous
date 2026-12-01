/**
 * CAPSULE-B4-HARNESS-DONE-FRAME (내부 문서 `TURN-CAPSULE-EVENTS` §3.3 ③-4) — a harness child finishing and a graph
 * run ending become the same `capsule-done` event as a background Agent (B1), instead of their own queued notices.
 *
 * Pure converters only. The TUI wiring (entry.ts harness/graph block → bus.publish · door.offer) lands after the
 * one-door wiring (C2); no switch (CAPSULE-FLAGS-REMOVE-DEFAULT).
 */
import type { PendingTaskNotification } from '../agent/task-notification.js';
import type { GraphRunIdleWake } from '../graph-runner/runner.js';
import { DEFAULT_EXPIRIES } from '../kit/resource-facts/defaults.js';
import type { CapsuleDoneEvent, CapsuleStatus } from './contract.js';

/** Terminal notification states only. `running` (a line-watch progress notice · #38537) is not a completion. */
const NOTIFICATION_STATUS: Readonly<Record<Exclude<PendingTaskNotification['state'], 'running'>, CapsuleStatus>> = {
  done: 'ok', error: 'failed', aborted: 'cancelled',
};

/** A harness child's task-notification (TUI process queue) → `capsule-done{kind:'harness'}`.
 *  Supplements never reopen a turn (same rule as today's idle wake), and a `running` progress notice is not a
 *  completion — both map to null. */
export function capsuleDoneFromHarnessNotification(
  notification: Pick<PendingTaskNotification, 'taskId' | 'agentName' | 'label' | 'state' | 'durationMs' | 'finishedAt' | 'completionDelivery'>,
  sessionId: string,
): CapsuleDoneEvent | null {
  if (notification.completionDelivery === 'supplement' || notification.state === 'running') return null;
  const status = NOTIFICATION_STATUS[notification.state];
  const endedAt = notification.finishedAt;
  const startedAt = Math.max(0, endedAt - Math.max(0, notification.durationMs));
  return {
    type: 'capsule-done', capsuleId: notification.taskId, kind: 'harness', sessionId, startedAt, endedAt, status,
    summary: `${notification.label ?? notification.agentName} · ${status} · ${Math.round((endedAt - startedAt) / 1000)}s`,
  };
}

/** A graph run that finished → `capsule-done{kind:'graph'}`. Approval waits and dry runs are not completions (null):
 *  an approval wait keeps its own path — it asks a person, it does not report a result. */
export function capsuleDoneFromGraphRun(wake: GraphRunIdleWake, sessionId: string, startedAt: number, endedAt = Date.now()): CapsuleDoneEvent | null {
  if (wake.dryRun || (wake.status !== 'done' && wake.status !== 'failed')) return null;
  const status: CapsuleStatus = wake.status === 'done' ? 'ok' : 'failed';
  return {
    type: 'capsule-done', capsuleId: `graph:${wake.graphId}/${wake.runId}`, kind: 'graph', sessionId,
    startedAt: Math.min(startedAt, endedAt), endedAt, status,
    summary: `${wake.graphId}/${wake.runId} · ${status}`,
  };
}

/**
 * HARNESS-AS-WORKER (WORKER-UNIFY §6-7) — legacy fallback expiry ledger.
 * Both legacy completion/progress relays expire on 2026-12-10 once all consumers read `capsule-done`.
 */
export const LEGACY_HARNESS_FALLBACK_EXPIRY = {
  IdleEventWake: { expiresOn: DEFAULT_EXPIRIES['harness-legacy-idle-event-wake']!, replacement: 'capsule-done', source: 'WORKER-UNIFY §6-7' },
  PROGRESS_FRAME: { expiresOn: DEFAULT_EXPIRIES['harness-legacy-progress-frame']!, replacement: 'WorkerEvent', source: 'WORKER-UNIFY §6-7' },
} as const;

export interface GoalLoopCompletionInput {
  readonly runId: string;
  readonly sessionId: string;
  readonly label?: string;
  readonly stopReason: string;
  readonly goalComplete: boolean;
  readonly startedAt: number;
  readonly endedAt?: number;
  readonly errorMessage?: string;
}

/** Signal #3 (HARNESS-AS-WORKER): `goal-loop` terminal outcome → `capsule-done{kind:'harness'}`.
 *  HITL waits (`needs_human` / `awaiting_approval`) are not terminal completions → null. */
export function capsuleDoneFromGoalLoop(input: GoalLoopCompletionInput): CapsuleDoneEvent | null {
  if (input.stopReason === 'needs_human' || input.stopReason === 'awaiting_approval') return null;
  const endedAt = input.endedAt ?? Date.now();
  const startedAt = Math.min(input.startedAt, endedAt);
  const status: CapsuleStatus = input.goalComplete || input.stopReason === 'goal_complete'
    ? 'ok'
    : input.stopReason === 'aborted' || input.stopReason === 'cancelled' || input.stopReason === 'stopped'
      ? 'cancelled'
      : 'failed';
  const name = input.label ?? `goal-loop:${input.runId}`;
  const detail = input.errorMessage ? ` · ${input.errorMessage}` : '';
  return {
    type: 'capsule-done',
    capsuleId: `goal-loop:${input.runId}`,
    kind: 'harness',
    sessionId: input.sessionId,
    startedAt,
    endedAt,
    status,
    summary: `${name} · ${status}${detail}`,
  };
}

export interface DetachedRunCompletionInput {
  readonly runId: string;
  readonly sessionId: string;
  readonly label?: string;
  readonly exitCode: number | null;
  readonly output: string;
  readonly aborted?: boolean;
  readonly startedAt: number;
  readonly endedAt?: number;
}

/** Signal #4 (HARNESS-AS-WORKER): `run-detached` subprocess exit → `capsule-done{kind:'harness'}`. */
export function capsuleDoneFromDetachedRun(input: DetachedRunCompletionInput): CapsuleDoneEvent {
  const endedAt = input.endedAt ?? Date.now();
  const startedAt = Math.min(input.startedAt, endedAt);
  const status: CapsuleStatus = input.aborted
    ? 'cancelled'
    : input.exitCode === 0
      ? 'ok'
      : 'failed';
  const name = input.label ?? `detached:${input.runId}`;
  const snippet = input.output.replace(/\s+/gu, ' ').trim().slice(0, 120);
  return {
    type: 'capsule-done',
    capsuleId: `detached:${input.runId}`,
    kind: 'harness',
    sessionId: input.sessionId,
    startedAt,
    endedAt,
    status,
    summary: snippet ? `${name} · ${status} · ${snippet}` : `${name} · ${status}`,
  };
}

/** Surface renderer for the ONE shared `CapsuleDoneEvent` (TUI & Telegram consume the same event). */
export function formatHarnessCompletionNotice(event: CapsuleDoneEvent, surface: 'tui' | 'telegram'): string {
  const tag = surface === 'telegram' ? '[harness]' : '●';
  return `${tag} ${event.capsuleId} (${event.status}): ${event.summary}`;
}
