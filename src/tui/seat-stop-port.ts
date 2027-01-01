/**
 * SEAT-GRACEFUL-QUIT-CONTROL — the one place a seat-stop request reaches the running TUI.
 *
 * The control channel (pty_control_requests `seat-stop{migrate|quit|force}` · CX-12) calls `requestSeatStop`; the
 * running Next TUI registers the handler (entry.ts, the hot-file lease holder) and drives `createSeatControl`:
 * quit/migrate wait for the turn end, force aborts now. With no TUI registered the request is refused, never queued.
 * Ctrl+Q stays the last rung of the ladder (command migrate/quit → command force → key) and does not pass here.
 */
import type { SeatControlMode } from '../seat/seat-control.js';
import type { SeatForceConfirmRequest, SeatStopProvenance } from './seat-stop-guard.js';

export interface SeatStopRequest {
  readonly requestId: string;
  readonly mode: SeatControlMode;
  readonly claimedSender?: string;
  readonly targetSeat?: string;
  readonly provenance?: SeatStopProvenance;
}

export type SeatStopResult = 'waiting' | 'accepted' | 'missing-session' | 'already-requested' | 'no-tui' | 'failed';
export type SeatForceConfirmResult = 'confirmed' | 'declined' | 'no-confirm-handler';

type Handler = (request: SeatStopRequest) => Promise<SeatStopResult>;
type ForceConfirmHandler = (request: SeatForceConfirmRequest) => Promise<boolean> | boolean;

let handler: Handler | null = null;
let forceConfirmHandler: ForceConfirmHandler | null = null;

/** The running TUI registers itself; the returned function unregisters (only if it is still the registered one). */
export function setSeatStopHandler(next: Handler): () => void {
  handler = next;
  return () => { if (handler === next) handler = null; };
}

/**
 * CTL-SENDER-SPOOF-SAME-UID mitigation ③: the running TUI registers its human-screen
 * confirmation prompt for force-mode seat stops. Without a registered handler, force fails closed.
 */
export function setSeatForceConfirmHandler(next: ForceConfirmHandler): () => void {
  forceConfirmHandler = next;
  return () => { if (forceConfirmHandler === next) forceConfirmHandler = null; };
}

export async function confirmSeatForceStop(request: SeatForceConfirmRequest): Promise<SeatForceConfirmResult> {
  const current = forceConfirmHandler;
  if (!current) return 'no-confirm-handler';
  try {
    return (await current(request)) ? 'confirmed' : 'declined';
  } catch {
    return 'declined';
  }
}

export async function requestSeatStop(request: SeatStopRequest): Promise<SeatStopResult> {
  const current = handler;
  if (!current) return 'no-tui';
  try { return await current(request); } catch { return 'failed'; }
}

export {
  loadSeatStopGuardPolicy,
  inferSeatFromCwd,
  isSpoofSuspected,
  isForceSenderAllowed,
  checkSeatStopRateLimit,
  recordSeatStopRateHit,
  recordSeatStopAuditAndNotify,
  readSeatStopAudits,
  seatStopAuditLogPath,
  setSeatStopNotifier,
  setSeatStopAuditSink,
  resetSeatStopGuardForTesting,
  type SeatStopGuardPolicy,
  type SeatStopProvenance,
  type SeatStopAuditRecord,
  type SeatStopNotice,
  type SeatForceConfirmRequest,
  type SeatStopNotifier,
  type SeatStopAuditSink,
} from './seat-stop-guard.js';

/** The slice of `createSeatControl` the driver needs (CX-12 #38638). */
export interface SeatControlLike {
  request(mode: SeatControlMode, busy: boolean, session?: string): Promise<'waiting' | 'accepted' | 'missing-session' | 'already-requested'>;
  turnEnded(): Promise<void>;
}

/**
 * JUD #38658 ⓑ: once a stop is decided, no turn may open while the checkpoint (async disk I/O) runs — otherwise the
 * turn-end knocks reach the loop first, a new turn starts, the seat-stop key then waits on it, and Ctrl+Q · force are
 * stuck behind it. `stopping` is set synchronously (before any await) when a stop starts: at an idle request, or at the
 * turn end of a waiting quit/migrate. A failed checkpoint lifts it again (the seat keeps working).
 */
export function createSeatStopDriver(deps: { control: SeatControlLike; busy: () => boolean; capsulesActive?: () => boolean; now?: () => number }) {
  let waiting = false;
  let stopping = false;
  let waitingSinceMs: number | null = null;
  let deadlineCardSent = false;
  let queueHeldSinceMs: number | null = null;
  // CTL requestId (JUD-B #38765 ⓜ): the requestId of the stop that owns the door. It is pinned at registration and
  // a refused request (already-requested · missing-session · a failed attempt) restores the in-flight one — a
  // rejected duplicate never rewrites the restart metadata of the request that was actually taken on. A request
  // that is accepted supersedes it, as it should. entry.ts reads this through liveRequestId() — nothing else writes it.
  let liveRequestId = '';
  return {
    async request(request: SeatStopRequest, session?: string): Promise<SeatStopResult> {
      const busy = deps.busy() || Boolean(deps.capsulesActive?.());
      const before = stopping;
      if (request.mode === 'force' || !busy) stopping = true;
      const beforeRequestId = liveRequestId;
      liveRequestId = request.requestId;
      try {
        const result = await deps.control.request(request.mode, busy, session);
        if (result === 'waiting') {
          waiting = true;
          if (waitingSinceMs === null) waitingSinceMs = deps.now?.() ?? Date.now();
        }
        if (result === 'missing-session' || result === 'already-requested') { stopping = before; liveRequestId = beforeRequestId; }
        return result;
      } catch (error) {
        stopping = before;
        liveRequestId = beforeRequestId;
        throw error;
      }
    },
    /** The requestId of the stop that owns the door ('' before the first taken-on stop) — the migrate/checkpoint metadata reads this. */
    liveRequestId: (): string => liveRequestId,
    /** Call at the turn end (busy → false), before anything can knock the door. */
    async turnEnded(): Promise<void> {
      if (!waiting || deps.busy() || deps.capsulesActive?.()) return;
      waiting = false;
      stopping = true;
      try { await deps.control.turnEnded(); } catch (error) { stopping = false; throw error; }
    },
    /**
     * Record a `turn-held` (`source=queue` or `internal`) while a boundary stop/migrate is waiting.
     * If `source === 'queue'` keeps the boundary away past `deadlineMin`, emits one deadline card
     * signal to RUN-DOCTOR and never force-aborts the working turn.
     */
    recordTurnHeld(source: 'queue' | 'internal', nowMs: number, sinceMs?: number, deadlineMin?: number): {
      readonly deadlineExceeded: boolean;
      readonly emitDeadlineCard: boolean;
      readonly forceAbort: false;
    } {
      if (source !== 'queue' || (!waiting && !stopping)) {
        return { deadlineExceeded: false, emitDeadlineCard: false, forceAbort: false };
      }
      const heldSince = sinceMs ?? waitingSinceMs ?? nowMs;
      if (waitingSinceMs === null) waitingSinceMs = heldSince;
      const validDeadline = typeof deadlineMin === 'number' && Number.isFinite(deadlineMin) && deadlineMin > 0;
      const deadlineExceeded = validDeadline && Number.isFinite(heldSince) && Number.isFinite(nowMs) && (nowMs - heldSince >= deadlineMin * 60_000);
      if (deadlineExceeded && !deadlineCardSent) {
        deadlineCardSent = true;
        return { deadlineExceeded: true, emitDeadlineCard: true, forceAbort: false };
      }
      return { deadlineExceeded, emitDeadlineCard: false, forceAbort: false };
    },
    /** Sample the actual queue while the graceful request remains blocked. */
    queueHold(nowMs: number, queued: number): { sinceMs: number; observedMs: number } | null {
      if (!waiting || !deps.busy() || queued <= 0) { queueHeldSinceMs = null; return null; }
      queueHeldSinceMs ??= nowMs;
      this.recordTurnHeld('queue', nowMs, queueHeldSinceMs);
      return { sinceMs: queueHeldSinceMs, observedMs: nowMs };
    },
    allowsNewTurn: (): boolean => !stopping,
  };
}
