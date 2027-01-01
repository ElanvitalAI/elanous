import type { Job, JobKind, RoomHost } from './index.js';

/** A desk pass's immutable room snapshot and the one-pass debits made from it. */
export interface PassWorkBudget {
  readonly room: Readonly<Record<string, number>>;
  readonly laneOf?: (job: Job) => string | null;
  readonly slotsOf?: (job: Job) => number;
}

export interface PassWorkLedger {
  readonly remaining: ReadonlyMap<string, number>;
  canReserve(job: Job): boolean;
  reserve(job: Job): boolean;
}

/** Normalize a guardian room before a pass uses it: no negative, fractional, NaN, or infinite capacity crosses the door. A server measured
 *  full stays in the list with 0: dispatch waits for it before it takes a server the job avoids, and a lane that is full says so (dropped, it read as a lane
 *  whose servers nobody knows). An unread count is no room and no server here. */
export function passRoom<T extends { readonly host: string; readonly free: number }>(room: readonly T[]): T[] {
  return room.flatMap(row => Number.isFinite(row.free) ? [{ ...row, free: Math.max(0, Math.floor(row.free)) }] : []);
}

/** Create the per-lane debit ledger for one desk pass. */
export function passWorkBudget(budget: PassWorkBudget): PassWorkLedger {
  const remaining = new Map<string, number>(Object.entries(budget.room)
    .map(([lane, room]) => [lane, Number.isFinite(room) ? Math.max(0, Math.floor(room)) : 0]));
  const laneOf = budget.laneOf ?? (() => null);
  const slotsOf = budget.slotsOf ?? (() => 1);
  const demand = (job: Job): { lane: string | null; slots: number } => ({
    lane: laneOf(job), slots: Math.max(1, Math.floor(slotsOf(job)) || 1),
  });
  return {
    remaining,
    canReserve(job) {
      const { lane, slots } = demand(job);
      return !lane || slots <= (remaining.get(lane) ?? 0);
    },
    reserve(job) {
      const { lane, slots } = demand(job);
      if (!lane) return true;
      const left = remaining.get(lane) ?? 0;
      if (slots > left) return false;
      remaining.set(lane, left - slots);
      return true;
    },
  };
}

/** Adapter from the desk's declared kinds to the lane budget. */
export function deskPassWorkBudget(room: Readonly<Record<string, number>>, kinds: Pick<Map<string, JobKind>, 'get'>): PassWorkLedger {
  return passWorkBudget({
    room,
    laneOf: job => kinds.get(job.kind)?.room === 'lane' ? kinds.get(job.kind)!.lane : null,
    slotsOf: job => kinds.get(job.kind)?.slots ?? 1,
  });
}
