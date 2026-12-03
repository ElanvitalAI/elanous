/**
 * CAPSULE-DONE-WAKES-HAND (0.4.4 P0 · 12-03) — a completion the chat child persisted but whose live frame never reached
 * this TUI still opens the session's next turn.
 *
 * Root cause (gcp3 08:43–09:00Z · five hand sessions): a hand ends its turn «waiting for <capsule>», the TUI's H9
 * stale-install self-restart re-execs it 90 s later, the OLD chat child finishes the capsule, enqueues the result in
 * `agent-task-notifications.json` and writes its `capsule-done` frame to a stderr nobody reads any more. The only wake
 * path was that frame (local-chat-turn → capsule-done-knock), so the hand stayed idle until a person typed.
 *
 * Three faces —
 *  · 관측: `turn-life:capsule-orphan-replayed` (one per replayed completion) · the knock's own `origin:'replay'` field.
 *  · 판단 근거: graphs/policies/capsule-wake.yaml `orphan_watch` (poll · grace · max age) — these defaults only when unreadable.
 *  · 수복과 인계: the completion goes through the SAME knock (dedupe gate · queue row · idle door) as a live frame; the new
 *    chat child's own drain (drainForParentSessionOrUnscoped) carries the result body into the turn the knock opens.
 *
 * The file is read only when its mtime moved (a stat per poll otherwise). Host-agnostic: a remote (els) hand runs this
 * same TUI code on its own host against its own data dir.
 */
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';

import type { PendingTaskNotification } from '../agent/task-notification.js';
import { emitTurnLife } from '../debug/turn-life.js';
import { capsuleDoneFromHarnessNotification } from '../turn-capsule/capsule-sources.js';
import type { CapsuleDoneEvent, CapsuleKind } from '../turn-capsule/contract.js';

export const CAPSULE_WAKE_POLICY_FILE = join(import.meta.dir, '../../graphs/policies/capsule-wake.yaml');

export interface CapsuleWakePolicy {
  readonly pollMs: number;
  readonly graceMs: number;
  readonly maxAgeMs: number;
  readonly deadWaitMs: number;
  readonly deadWaitMarker: string;
}

/** Fallback only (the YAML is the source). Same values as graphs/policies/capsule-wake.yaml. */
const FALLBACK: CapsuleWakePolicy = {
  pollMs: 15_000, graceMs: 10_000, maxAgeMs: 24 * 3_600_000, deadWaitMs: 3 * 60_000, deadWaitMarker: '⌛ waiting · no wake source',
};

export function parseCapsuleWakePolicy(text: string): CapsuleWakePolicy {
  const root = (parseYaml(text) ?? {}) as Record<string, unknown>;
  const block = (key: string): Record<string, unknown> => {
    const value = root[key];
    return value && typeof value === 'object' ? value as Record<string, unknown> : {};
  };
  const num = (value: unknown, fallback: number, unit: number): number =>
    typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value * unit : fallback;
  const watch = block('orphan_watch');
  const dead = block('dead_wait');
  return {
    pollMs: Math.max(1_000, num(watch.poll_sec, FALLBACK.pollMs, 1_000)),
    graceMs: num(watch.grace_sec, FALLBACK.graceMs, 1_000),
    maxAgeMs: num(watch.max_age_h, FALLBACK.maxAgeMs, 3_600_000),
    deadWaitMs: num(dead.after_min, FALLBACK.deadWaitMs, 60_000),
    deadWaitMarker: typeof dead.marker === 'string' && dead.marker.trim() ? dead.marker.trim() : FALLBACK.deadWaitMarker,
  };
}

export function readCapsuleWakePolicy(file: string = CAPSULE_WAKE_POLICY_FILE): CapsuleWakePolicy {
  try { return parseCapsuleWakePolicy(readFileSync(file, 'utf8')); } catch { return FALLBACK; }
}

/** The capsule kind a queued task id belongs to (the producers' id shapes — see queue-bridge.ts). */
export function capsuleKindOfTaskId(taskId: string): CapsuleKind {
  if (taskId.startsWith('shell-') || taskId.startsWith('shell:')) return 'shell';
  if (taskId.startsWith('self-implement-stop:') || taskId.startsWith('self-implement:')) return 'harness';
  if (taskId.startsWith('graph:')) return 'graph';
  return 'agent';
}

/**
 * The completions of `sessionId` in the persisted queue that the live frame should have delivered by now:
 * owned by this session (unscoped legacy rows are not ours to wake for), terminal, not a supplement, past the grace and
 * inside the max age. Line-watch progress (`shell-watch:`, state running) is never a completion.
 */
export function orphanedCompletions(
  items: readonly PendingTaskNotification[], sessionId: string, nowMs: number, policy: Pick<CapsuleWakePolicy, 'graceMs' | 'maxAgeMs'>,
): CapsuleDoneEvent[] {
  const out: CapsuleDoneEvent[] = [];
  for (const item of items) {
    if (item.parentSessionId !== sessionId || item.taskId.startsWith('shell-watch:')) continue;
    const age = nowMs - item.finishedAt;
    if (!Number.isFinite(age) || age < policy.graceMs || age > policy.maxAgeMs) continue;
    const base = capsuleDoneFromHarnessNotification(item, sessionId);
    if (!base) continue;
    out.push({ ...base, kind: capsuleKindOfTaskId(item.taskId) });
  }
  return out;
}

export interface OrphanCompletionWatchDeps {
  readonly sessionId: string;
  readonly policy: Pick<CapsuleWakePolicy, 'pollMs' | 'graceMs' | 'maxAgeMs'>;
  /** The persisted queue (readPersistedTaskNotifications). */
  readonly read: () => readonly PendingTaskNotification[];
  /** The file's change stamp — null when unknown (then every poll reads). */
  readonly stamp?: () => number | null;
  /** Into the knock (knockCapsuleDone · origin 'replay'). */
  readonly deliver: (event: CapsuleDoneEvent) => void;
  readonly now?: () => number;
  readonly setInterval?: (fn: () => void, ms: number) => unknown;
  readonly clearInterval?: (handle: unknown) => void;
  readonly log?: (event: string, data: Record<string, unknown>) => void;
  /** Runs after every poll (the TUI refreshes its dead-wait marker here — one timer, not two). */
  readonly onTick?: () => void;
}

export interface OrphanCompletionWatch {
  /** One look now (boot · tests). Returns how many completions were handed to the knock. */
  check(): number;
  stop(): void;
}

/** A persisted-queue stamp: mtime ⊕ size (an atomic rename changes at least one). */
export function persistedQueueStamp(path: string): number | null {
  try { const s = statSync(path); return s.mtimeMs * 1_000 + (s.size % 1_000); } catch { return null; }
}

export function startOrphanCompletionWatch(deps: OrphanCompletionWatchDeps): OrphanCompletionWatch {
  const now = deps.now ?? Date.now;
  const log = deps.log ?? emitTurnLife;
  const handed = new Set<string>();
  let lastStamp: number | null | undefined;
  // A row still inside its grace window must be looked at again even when the file has not changed since.
  let pendingYoung = false;
  const check = (): number => {
    const stamp = deps.stamp?.() ?? null;
    if (stamp !== null && stamp === lastStamp && !pendingYoung) return 0;
    lastStamp = stamp;
    let items: readonly PendingTaskNotification[];
    try { items = deps.read(); } catch { return 0; }
    const at = now();
    pendingYoung = items.some((item) => item.parentSessionId === deps.sessionId && at - item.finishedAt < deps.policy.graceMs);
    let count = 0;
    for (const event of orphanedCompletions(items, deps.sessionId, at, deps.policy)) {
      if (handed.has(event.capsuleId)) continue;
      handed.add(event.capsuleId);
      try { log('turn-life:capsule-orphan-replayed', { sessionId: deps.sessionId, capsuleId: event.capsuleId, kind: event.kind,
        status: event.status, ageMs: at - event.endedAt }); } catch { /* observability is fail-open */ }
      try { deps.deliver(event); count++; } catch { /* the next turn's drain still carries the result */ }
    }
    return count;
  };
  const setTimer = deps.setInterval ?? ((fn: () => void, ms: number) => { const t = setInterval(fn, ms); (t as { unref?: () => void }).unref?.(); return t; });
  const clearTimer = deps.clearInterval ?? ((handle: unknown) => { clearInterval(handle as ReturnType<typeof setInterval>); });
  check();
  const handle = setTimer(() => {
    try { check(); } catch { /* a bad tick never stops the watch */ }
    try { deps.onTick?.(); } catch { /* an observer never stops the watch */ }
  }, deps.policy.pollMs);
  return { check, stop() { clearTimer(handle); } };
}
