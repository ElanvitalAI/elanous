/**
 * CAPSULE-A2-BASH-DETACH (내부 문서 `TURN-CAPSULE-EVENTS` §3.2 ③-2) — a shell call starts synchronously; past the
 * policy's `syncCapMs` (shell: 60s · RUNSHELL-BG-ENDS-TURN) the SAME process is handed to the background and the turn gets a «capsule started» result.
 *
 * - Within the cap: the call's own result, exactly as today.
 * - Past the cap: the turn's abort signal is unhooked from the process (a later Esc no longer stops it), the capsule is
 *   kept in this module's registry, one `capsule-progress` frame goes out, and the turn continues.
 * - JUD #39435 must: a seat turn cap before the confirmed start never detaches — the pending approval/work is
 *   cancelled (abort) and the cap reason re-thrown. Bash's start call is itself the start; RunShell's is `spawned()`.
 * - The detached result promises a wake (RUNSHELL-BG-ENDS-TURN): the TUI treats an A2 `capsule-done` (id `shell-…`) as
 *   actionable at once and knocks the idle door, so the seat resumes with the output instead of waiting for a person.
 * - On exit: one `capsule-done` frame (B1 wire) and one task notification (the next turn's drain carries the bounded,
 *   redacted output — the frame itself never carries raw output).
 * - No sink (JUD #38713 must: not the Next TUI chat child — classic · --json · --stdin-jsonl · --scenario · harness · ACP):
 *   nothing would carry the result back, so the call runs inline as before (no timer, no registry, no frame, no notice).
 * - `syncCapMs` = Infinity (`syncCapMs: 0` config): same — inline.
 * - A detached capsule's notification always carries its session (`parentSessionId`): it never reaches another session.
 */
import { seatFromEnv } from '../acp/turn-budget.js';
import { judgeStop } from '../agent/stop-door.js';
import { recordStop, stopTargetId } from '../agent/stop-request.js';
import type { StopOutcome } from '../agent/stop-door.js';
import { globalTaskNotificationQueue, TASK_NOTIFICATION_OUTPUT_CAP, type TaskNotificationQueue } from '../agent/task-notification.js';
import { redactSecretText } from '../debug/log.js';
import { emitTurnLife } from '../debug/turn-life.js';
import { createShellClockPolicy } from '../core-turn/capsule-policy.js';
import { isSeatTurnCapAbort } from '../core-turn/seat-turn-cap.js';
import { readUserConfigObject } from '../user-config/read.js';
import { onUrgentSteer } from '../session/urgent-steer.js';
import { onShellPreempt } from '../session/shell-preempt.js';
import { userConfigPath } from '../user-config.js';
import { SHELL_SYNC_CAP_MS, type CapsuleDoneEvent, type CapsuleEvent, type CapsulePolicy, type CapsuleStatus } from './contract.js';

export interface ShellCapsuleCall<R> {
  readonly tool: 'Bash' | 'RunShell';
  /** The command as the model wrote it; only a redacted one-line preview leaves this module. */
  readonly command: string;
  readonly turnSignal?: AbortSignal;
  /** Starts the process. The signal is the turn's until detach, the capsule's own after. With `clockFromSpawn`, the
   *  call reports `spawned()` once the process runs (an approval wait before it never counts toward the cap). */
  start(signal: AbortSignal | undefined, spawned: () => void): Promise<R>;
  /** Keep an underlying shell registry handle in sync with capsule detachment. */
  onDetach?(): void;
  readonly clockFromSpawn?: boolean;
  /** RUNSHELL-BG-ENDS-TURN ② — start in the background (explicit `run_in_background` or a known long runner). */
  readonly requestedBackground?: boolean;
  /** Final result → capsule status + the text the notification carries (bounded here). */
  describe(result: R): { readonly status: CapsuleStatus; readonly output: string };
  /** The result the turn gets at detach time. */
  started(capsuleId: string, syncCapMs: number): R;
}

export interface ShellCapsuleDeps {
  readonly policy: CapsulePolicy;
  /** Override seat detection for isolated simulations. */
  readonly seatTurn?: boolean;
  readonly queue?: TaskNotificationQueue;
  readonly now?: () => number;
  readonly setTimer?: (fn: () => void, ms: number) => unknown;
  readonly clearTimer?: (timer: unknown) => void;
  readonly log?: (event: string, data: Record<string, unknown>) => void;
  /** A turn abort with this reason detaches the capsule at once instead of stopping it (OP 19:2x: the seat turn cap
   *  detaches + [CHECKPOINT], it does not cut). Default: the seat turn cap. A person's Esc still stops the process. */
  readonly detachOnAbort?: (reason: unknown) => boolean;
  /** turn-life correlation (OBSERVE-TURN-LIFE-DIAG-COMPLETE): the turn that started the call. */
  readonly correlation?: { readonly turnId?: string };
}

export interface DetachedShellCapsule {
  readonly capsuleId: string;
  readonly tool: 'Bash' | 'RunShell';
  readonly preview: string;
  readonly startedAt: number;
  readonly detachedAt: number;
}

/** Longest command preview a frame or log line carries. 출처: 접힌 한 줄(§3.3 ④) — leaves room for «· status · Ns». */
export const SHELL_CAPSULE_PREVIEW_CAP = 80;

interface Sink { readonly sessionId: string; readonly write: (event: CapsuleEvent) => void }
let sink: Sink | null = null;
let nextId = 0;
const detached = new Map<string, DetachedShellCapsule & { readonly stop: AbortController; readonly ownerSessionId: string }>();

/** The chat child's bridge installs the frame writer (it knows the session). No sink = no frame, notification only. */
export function installShellCapsuleSink(sessionId: string, write: (event: CapsuleEvent) => void): { dispose(): void } {
  const mine: Sink = { sessionId, write };
  sink = mine;
  return { dispose() { if (sink === mine) sink = null; } };
}

export function listDetachedShellCapsules(): readonly DetachedShellCapsule[] {
  return [...detached.values()].map(({ stop: _stop, ownerSessionId: _owner, ...rest }) => rest);
}

/** Stops one detached capsule (its process gets the same SIGTERM → SIGKILL path as an Esc). False when unknown. */
export function stopDetachedShellCapsule(capsuleId: string, requester?: string): boolean {
  return stopDetachedShellCapsuleOutcome(capsuleId, requester).stopped;
}

/** STOP-DOOR-ONE — same verdict shape as the other three doors; `stopDetachedShellCapsule` stays the boolean alias. */
export function stopDetachedShellCapsuleOutcome(capsuleId: string, requester = sink?.sessionId,
  opts: { readonly who?: string; readonly ledger?: boolean; readonly reason?: string } = {}): StopOutcome {
  const record = detached.get(capsuleId);
  const verdict = judgeStop({
    kind: 'capsule', id: capsuleId, exists: record !== undefined, ended: record?.stop.signal.aborted ?? false,
    owner: record?.ownerSessionId, requester,
  });
  if (verdict.stopped) record?.stop.abort();
  // ONE-STOP-DOOR — one ledger row per request (requestStop records its own when it calls this door).
  if (opts.ledger !== false) {
    recordStop({ who: opts.who ?? `capsule-door:${requester ?? 'unknown'}`, reason: opts.reason ?? 'stop capsule',
      target: { kind: 'capsule', id: capsuleId, target: capsuleId ? stopTargetId('capsule', capsuleId) : '(empty)' } }, verdict);
  }
  return verdict;
}

export function shellCapsulePreview(command: string): string {
  const flat = redactSecretText(command).replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  return flat.length > SHELL_CAPSULE_PREVIEW_CAP ? `${flat.slice(0, SHELL_CAPSULE_PREVIEW_CAP - 1)}…` : flat;
}

function bounded(output: string): { text: string; truncated: boolean } {
  const safe = redactSecretText(output);
  if (safe.length <= TASK_NOTIFICATION_OUTPUT_CAP) return { text: safe, truncated: false };
  return { text: `…${safe.slice(-(TASK_NOTIFICATION_OUTPUT_CAP - 1))}`, truncated: true };
}

export async function runShellCapsule<R>(call: ShellCapsuleCall<R>, deps: ShellCapsuleDeps): Promise<R> {
  const detachOn = deps.detachOnAbort ?? isSeatTurnCapAbort;
  // JUD #39435 must: a seat turn cap that lands before the start never launches — no approval request, no
  // process, no ghost capsule. The turn's own cap reason is re-thrown as is (only a started process detaches).
  if (call.turnSignal?.aborted && detachOn(call.turnSignal.reason)) throw call.turnSignal.reason;
  const decision = deps.policy.decide({ tool: call.tool, kind: 'shell', ...(call.requestedBackground ? { requestedBackground: true } : {}) });
  const cap = decision.mode === 'detach' ? 0 : decision.syncCapMs;
  // Capability, not a switch: only a session with a sink gets the result back — anywhere else, inline.
  const at = sink;
  if (at === null) return call.start(call.turnSignal, () => {});

  const now = deps.now ?? Date.now;
  const setTimer = deps.setTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
  const clearTimer = deps.clearTimer ?? ((timer: unknown) => clearTimeout(timer as ReturnType<typeof setTimeout>));
  const log = deps.log ?? emitTurnLife;
  const turnId = deps.correlation?.turnId;
  const ids = (capsuleId: string) => (turnId ? { turnId, capsuleId, eventId: capsuleId } : { capsuleId, eventId: capsuleId });
  const startedAt = now();
  const own = new AbortController();
  let timer: unknown;
  let approvalTimer: unknown;
  let arm = (): void => {};
  let hit: (why: 'cap' | 'turn-cap' | 'urgent') => void = () => {};
  const capHit = new Promise<'cap' | 'turn-cap' | 'urgent'>((resolve) => {
    hit = resolve;
    arm = () => { arm = () => {}; if (Number.isFinite(cap)) timer = setTimer(() => resolve('cap'), cap); };
  });
  const turnSignal = call.turnSignal;
  // OP #121854 — the hit↔abort microtask race: once the seat turn cap hit, a spawned()
  // report that lands in the same flush never counts as `launched` (the abort wins the boundary).
  let capped = false;
  let urgentBeforeLaunch = false;
  // JUD #39435: `launched` is the confirmed start — Bash's start call is itself the launch, RunShell's is the
  // `spawned()` report. Only a launched call may detach; a pre-launch cap cancels below.
  let launched = !call.clockFromSpawn;
  // An approval continuation may already be queued. Abort its signal inside the urgent callback,
  // before that microtask can observe a live signal and spawn a shell.
  const offUrgent = onUrgentSteer(at.sessionId, () => {
    if (!launched) { urgentBeforeLaunch = true; own.abort('urgent decision before shell spawn'); }
    hit('urgent');
  });
  // A steer must also reach the turn while approval is pending. Before spawn withdraw the approval
  // synchronously rather than detaching unapproved work; after spawn keep the existing detach path.
  let preempted = false;
  const offPreempt = onShellPreempt(at.sessionId, () => {
    if (capped) return;
    preempted = true;
    if (!launched) { urgentBeforeLaunch = true; own.abort('steer before shell spawn'); }
    hit('urgent');
  });
  // OP #122497 — a pre-start cap cancels the child signal synchronously, inside this handler: a queued approval
  // continuation (allow resolved before the cap in the same tick) must never observe a live signal and spawn
  // past the cap. A started call keeps the detach path untouched.
  const forward = (): void => {
    if (detachOn(turnSignal?.reason)) {
      capped = true; hit('turn-cap');
      if (!launched) own.abort(turnSignal?.reason);
    } else own.abort();
  };
  if (turnSignal?.aborted) forward();
  else turnSignal?.addEventListener('abort', forward, { once: true });
  const work = call.start(own.signal, () => {
    if (capped || urgentBeforeLaunch) return; // A pre-launch cap or decision cancels this report.
    launched = true; if (approvalTimer !== undefined) clearTimer(approvalTimer); arm();
  });
  if (!call.clockFromSpawn) arm();
  else if ((deps.seatTurn ?? seatFromEnv(process.env) !== null) && !launched && !capped && !urgentBeforeLaunch) {
    approvalTimer = setTimer(() => hit('cap'), 30_000);
  }
  let raced: { value: R } | 'cap' | 'turn-cap' | 'urgent';
  try {
    raced = await Promise.race([work.then((value) => ({ value })), capHit]);
  } catch (error) {
    clearTimer(timer); clearTimer(approvalTimer);
    turnSignal?.removeEventListener('abort', forward);
    offUrgent(); offPreempt();
    throw error;
  }
  if ((raced === 'turn-cap' || raced === 'urgent' || (raced === 'cap' && capped)) && !launched) {
    // JUD #39435 must: the cap won before the process started — the pending approval/work is cancelled (no
    // capsule, no frame, no notification) and the cap reason goes back to the caller.
    clearTimer(timer); clearTimer(approvalTimer);
    turnSignal?.removeEventListener('abort', forward);
    offUrgent(); offPreempt();
    work.then(() => {}, () => {}); // the cancelled wait's own outcome never surfaces — the cap is the answer
    own.abort(raced === 'urgent' ? 'urgent decision before shell spawn' : turnSignal?.reason);
    throw raced === 'urgent' ? new Error(preempted ? 'RunShell deferred before spawn for steer' : 'RunShell deferred before spawn for urgent decision') : turnSignal?.reason;
  }
  if (raced !== 'cap' && raced !== 'turn-cap' && raced !== 'urgent') {
    clearTimer(timer); clearTimer(approvalTimer);
    turnSignal?.removeEventListener('abort', forward);
    offUrgent(); offPreempt();
    return raced.value;
  }

  // A pending approval is kept fail-closed; only its wait moves to the session capsule.
  clearTimer(timer); clearTimer(approvalTimer);
  // Past the cap: the process now belongs to the session, not the turn.
  turnSignal?.removeEventListener('abort', forward);
  offUrgent(); offPreempt();
  const capsuleId = `shell-${startedAt.toString(36)}-${++nextId}`;
  const preview = shellCapsulePreview(call.command);
  const detachedAt = now();
  detached.set(capsuleId, { capsuleId, tool: call.tool, preview, startedAt, detachedAt, stop: own, ownerSessionId: at.sessionId });
  try { call.onDetach?.(); } catch { /* an observer cannot block detachment */ }
  try {
    log('turn-life:capsule-detached', { ...ids(capsuleId), tool: call.tool, kind: 'shell', syncCapMs: cap,
      reason: raced === 'turn-cap' ? 'seat-turn-cap' : preempted ? 'steer-preempt' : raced === 'urgent' ? 'urgent-decision' : decision.reason });
  } catch { /* observability is fail-open */ }
  try {
    at?.write({ type: 'capsule-progress', capsuleId, kind: 'shell', sessionId: at.sessionId, at: detachedAt,
      line: `${call.tool} ${preview} · detached after ${Math.round((raced === 'urgent' ? detachedAt - startedAt : cap) / 1000)}s` });
  } catch { /* a frame failure never stops the capsule */ }

  const settle = (status: CapsuleStatus, output: string): void => {
    detached.delete(capsuleId);
    const endedAt = Math.max(now(), startedAt);
    const seconds = Math.round((endedAt - startedAt) / 1000);
    const { text, truncated } = bounded(output);
    try {
      (deps.queue ?? globalTaskNotificationQueue).enqueue({
        taskId: capsuleId, agentName: call.tool, label: preview,
        ...(at ? { parentSessionId: at.sessionId } : {}),
        state: status === 'ok' ? 'done' : status === 'cancelled' ? 'aborted' : 'error',
        output: text, truncated, durationMs: endedAt - startedAt, finishedAt: endedAt,
        ...(status === 'ok' ? {} : { errorMessage: `capsule ${status}` }),
      });
    } catch { /* the frame below still knocks */ }
    const event: CapsuleDoneEvent | null = at ? {
      type: 'capsule-done', capsuleId, kind: 'shell', sessionId: at.sessionId, startedAt, endedAt, status,
      summary: `${call.tool} ${preview} · ${status} · ${seconds}s`,
    } : null;
    try { if (event) at!.write(event); } catch { /* notification is already queued */ }
    try { log('turn-life:capsule-done', { ...ids(capsuleId), tool: call.tool, kind: 'shell', status, durationMs: endedAt - startedAt }); }
    catch { /* observability is fail-open */ }
  };
  work.then(
    (result) => {
      let described: { readonly status: CapsuleStatus; readonly output: string };
      try { described = call.describe(result); } catch { described = { status: 'failed', output: '' }; }
      settle(described.status, described.output);
    },
    (error: unknown) => settle('failed', error instanceof Error ? error.message : String(error)),
  );
  return call.started(capsuleId, raced === 'urgent' ? detachedAt - startedAt : cap);
}

/** The A2 policy — the A1 capsule policy over the user's `turn` config. RUNSHELL-BG-ENDS-TURN: shell calls hold the turn
 *  `turn.shellSyncCapMs` (default {@link SHELL_SYNC_CAP_MS} = 60s); `turn.syncCapMs: 0` still never detaches. No switch
 *  (CAPSULE-FLAGS-REMOVE-DEFAULT · R3): the way back is a revert PR. */
export function shellCapsulePolicy(
  correlation?: { readonly turnId?: string },
  turnConfig: () => unknown = () => readUserConfigObject(userConfigPath())?.turn,
): CapsulePolicy {
  return createShellClockPolicy(turnConfig, SHELL_SYNC_CAP_MS, correlation);
}
