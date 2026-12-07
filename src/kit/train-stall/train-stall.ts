/** HOMEOSTASIS-MEASURE-TO-ACTION-1 — shared stall check for a landing train.
 *  Queue lock, then the latest serve event, then one silent restart. The window comes from the caller. */

export interface StallProgress {
  at: string;
  event: 'landing' | 'landed';
}

export interface QueueLockCheck {
  path: string;
  held: boolean;
  /** A lock held with no owner is unreadable — restart stays closed. */
  owner: string | null;
}

export interface ServeEventCheck {
  at: string;
  event: string;
  /** The serve loop is still moving (a train is in flight or a car just moved). */
  inFlight: boolean;
}

export interface StallReceipt {
  kind: 'queue-lock' | 'serve-event' | 'restart';
  at: string;
  line: string;
}

export interface StallInput {
  now: Date;
  /** Minutes without landing/landed progress before a queued train is stalled. From agent.yaml. */
  stallMin: number;
  lastProgress: StallProgress | null;
  /** Cars still waiting. An empty queue is not a stall. */
  queued: number;
  queueLock: QueueLockCheck | null;
  serve: ServeEventCheck | null;
  /** Called only after both checks are recorded. Must not send mail. null = the restart was requested (a ledger row) but no
   *  progress is known yet — the receipt says so instead of claiming progress. */
  restart(): StallProgress | null;
}

export interface StallResult {
  stalled: boolean;
  restarted: boolean;
  receipts: StallReceipt[];
  /** Why a stalled train was left alone. */
  held?: string;
}

/** Minutes since `at` · null = unreadable (or in the future) — never «old enough». */
const ageMin = (at: string, now: Date): number | null => {
  const t = Date.parse(at);
  if (!Number.isFinite(t)) return null;
  const m = (now.getTime() - t) / 60_000;
  return m >= 0 ? m : null;
};

/** Queue lock, then serve event, then one silent restart. A moving serve loop or an unreadable check does not restart. */
export function recoverStalledTrain(input: StallInput): StallResult {
  if (input.queued < 1) return { stalled: false, restarted: false, receipts: [] };
  // No landing/landed row is no evidence that stallMin has passed — hold, never restart on absence.
  if (!input.lastProgress) return { stalled: false, restarted: false, receipts: [], held: 'no progress row to measure the stall from' };
  const progressAge = ageMin(input.lastProgress.at, input.now);
  if (progressAge === null) return { stalled: false, restarted: false, receipts: [], held: 'progress time unreadable' };
  if (progressAge < input.stallMin) return { stalled: false, restarted: false, receipts: [] };

  const at = input.now.toISOString();
  const receipts: StallReceipt[] = [];
  if (!input.queueLock) return { stalled: true, restarted: false, receipts, held: 'queue lock unreadable' };
  receipts.push({
    kind: 'queue-lock',
    at,
    line: `queue-lock ${input.queueLock.path} ${input.queueLock.held ? `held by ${input.queueLock.owner ?? 'unknown'}` : 'free'}`,
  });
  if (input.queueLock.held && !input.queueLock.owner) {
    return { stalled: true, restarted: false, receipts, held: 'queue lock held without an owner' };
  }
  if (!input.serve) return { stalled: true, restarted: false, receipts, held: 'serve event unreadable' };
  receipts.push({
    kind: 'serve-event',
    at,
    line: `serve-event ${input.serve.event} @ ${input.serve.at}${input.serve.inFlight ? ' · in flight' : ''}`,
  });
  // Any serve event inside the window is movement (a car moved · a train finished), in flight or not. An unreadable time holds.
  const serveAge = ageMin(input.serve.at, input.now);
  if (serveAge === null) return { stalled: true, restarted: false, receipts, held: 'serve event time unreadable' };
  if (serveAge < input.stallMin) return { stalled: true, restarted: false, receipts, held: 'serve loop still moving' };

  const next = input.restart();
  receipts.push({ kind: 'restart', at, line: next ? `restart silent · progress ${next.event} @ ${next.at}` : 'restart silent · requested (ledger row) · no progress yet' });
  return { stalled: true, restarted: next !== null, receipts, ...(next ? {} : { held: 'restart requested · waiting for the serve loop' }) };
}
