/**
 * CAPSULE-B1 TUI wiring (ENTRY-TS-LAND-ORDER row 6 · D12) — a `capsule-done` frame from the chat child becomes one
 * queued notice and one knock on the idle door, so an idle seat opens a turn when a background capsule finishes.
 * The child's `<task-notification>` drain still carries the result body into that turn; the notice is the doorbell.
 *
 * Always on (CAPSULE-FLAGS-REMOVE-DEFAULT). Same capsule twice
 * (replay · reconnect) = one notice: the notice text carries `capsule:<id>` and the producer dedupes queued text.
 *
 * OP #106762 ⓐ — a capsule that finishes during a busy turn carries its real notice text (capsuleDoneNotice —
 * 큐 노티스와 같은 문면) into the mid-turn event box; when drained, the queued notice is removed from the
 * original queue, so the same capsule surfaces exactly once per session.
 */
import type { CapsuleDoneEvent, CapsuleEvent } from '../turn-capsule/contract.js';
import { emitTurnLife } from '../debug/turn-life.js';
import { capsuleDoneNotice } from './core/notice-producers.js';
import { isPromisedWakeCapsule } from '../turn-capsule/contract.js';

export interface CapsuleDoneKnockDeps {
  readonly sessionId: string;
  readonly subscribe: (sessionId: string, listener: (event: CapsuleEvent) => void) => () => void;
  /** Queues the notice; null = already queued (duplicate). `wake` = the row is actionable at once (promised wake). */
  readonly enqueue: (event: CapsuleDoneEvent, wake?: boolean) => unknown;
  readonly knock: () => void;
  /** SEAT-TURN-MIDTURN-MAIL 어댑터 — 턴 중 완료는 이벤트함에도 한 건(모두 지정해야 켠다). */
  readonly busy?: () => boolean;
  readonly enqueueMidTurn?: (event: { kind: string; id: string; text: string }, onDrained?: () => void) => boolean;
  /** OP #106762 ⓐ — 배수된 사건의 대기 큐 노티스를 지운다(fail-open · 지운 건수를 돌려준다). */
  readonly removeQueuedNotice?: (match: { source: string; msgId?: number; text?: string; capsuleId?: string }) => number;
  /** INBOX-1D — true when the shared session gate has already claimed this completion (no surface again). */
  readonly seen?: (sessionId: string, capsuleId: string) => boolean;
  /** CAPSULE-DONE-WAKES-HAND — this TUI is a federation seat (hand · coordinator): every follow-up completion wakes it. */
  readonly seat?: boolean;
}

/**
 * CAPSULE-DONE-WAKES-HAND (P0 12-03) — does this completion open a turn on an idle TUI?
 *  - A capsule whose started result promised a wake: the A2 shell detach / `run_in_background` (`shell-<b36>-<n>`) and a
 *    RunShell `mode:'bg'` job (`shell:<handle>:<n>` — its started result says «its completion arrives as a notification»).
 *  - In a seat, every completion except a parent-chosen supplement: a hand that ended its turn «waiting for X» has no
 *    person to type the next line, so a result that only waits for «a person or another event» leaves it idle forever.
 *  - Elsewhere (a person's chat) a result-only agent/harness completion still waits for the person (token cost rule).
 */
export function capsuleDoneWakes(event: CapsuleDoneEvent, seat: boolean): boolean {
  if (isPromisedWakeCapsule(event)) return true;
  if (event.kind === 'shell' && event.capsuleId.startsWith('shell:')) return true;
  return seat && event.delivery !== 'supplement';
}

/** One completion through the knock: `frame` = the live chat-child frame · `replay` = a persisted completion whose frame
 *  never reached this TUI (orphan-completion-watch). Both share the same dedupe gate, queue row and door. */
export function knockCapsuleDone(deps: Omit<CapsuleDoneKnockDeps, 'subscribe'>, event: CapsuleDoneEvent, origin: 'frame' | 'replay' = 'frame'): void {
  // INBOX-1D — the same capsule twice (replay · reconnect · the bus lane's own event) shares one session judge:
  // an already-claimed completion enqueues nothing, boxes nothing and knocks nothing.
  if (deps.seen?.(event.sessionId, event.capsuleId)) {
    emitTurnLife('turn-life:capsule-done-knock', {
      sessionId: deps.sessionId, capsuleId: event.capsuleId, kind: event.kind, status: event.status, queued: false, duplicate: true,
    });
    return;
  }
  // RUNSHELL-BG-ENDS-TURN — an A2 shell detach told the model «will wake on completion»: that promise is kept here
  // (CAPSULE-DONE-WAKES-HAND: and every seat completion · capsuleDoneWakes).
  const promised = capsuleDoneWakes(event, deps.seat === true);
  const queued = promised ? deps.enqueue(event, true) : deps.enqueue(event);
  emitTurnLife('turn-life:capsule-done-knock', {
    sessionId: deps.sessionId, capsuleId: event.capsuleId, kind: event.kind, status: event.status, queued: Boolean(queued),
    ...(promised ? { promisedWake: true } : {}), ...(origin === 'replay' ? { origin } : {}),
  });
  if (deps.busy?.() && deps.enqueueMidTurn !== undefined) {
    // OP #106762 ⓐ — 이벤트 문면 = 큐 노티스 문면(capsuleDoneNotice). 배수 시 원본 큐에서 그 노티스를 지운다.
    const text = capsuleDoneNotice(event);
    deps.enqueueMidTurn(
      { kind: 'capsule-done', id: `capsule:${event.capsuleId}`, text },
      deps.removeQueuedNotice === undefined ? undefined : () => { deps.removeQueuedNotice?.({ source: 'capsule-done', text, capsuleId: event.capsuleId }); },
    );
  }
  // OPS-RULES token cost: result-only notifications wait for a person or another actual event turn.
  // The task notification drain carries the result into that turn; this frame never opens one —
  // except a promised wake (RUNSHELL-BG-ENDS-TURN): an idle seat resumes now with the command's output.
  // A busy turn keeps it (mid-turn box above, or the turn end's own door offer — the row is actionable).
  if (promised && queued && !deps.busy?.()) deps.knock();
}

/** Returns the unsubscribe. */
export function wireCapsuleDoneKnock(deps: CapsuleDoneKnockDeps): () => void {
  return deps.subscribe(deps.sessionId, (event) => {
    if (event.type !== 'capsule-done') return;
    knockCapsuleDone(deps, event, 'frame');
  });
}
