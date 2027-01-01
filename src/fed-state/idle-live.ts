// Strict live idle classification. Null inputs mean unmeasured, never an empty population.
import { isSeatId } from '../msg/msg-address.js';
import { activeLease, foldLeases, type CellWriterLease } from '../nexus/cell-writer-lease.js';

export interface IdlePane { seat: string; state: string; sinceMs: number }
export interface IdleCell { owner?: string | null; writer?: string | null; status: string }
export interface IdleLiveInput {
  panes: readonly IdlePane[] | null;
  cells: readonly IdleCell[] | null;
  leases: readonly CellWriterLease[] | null;
  nowMs: number;
  isHand: (seat: string) => boolean;
  hasWork: (seat: string) => boolean | null;
  canon?: (seat: string) => string;
  leaseSilenceMin?: number;
}
export interface IdleLiveResult {
  idleWithWork: Array<{ seat: string; sinceMs: number }>;
  stalledHolders: Array<{ seat: string; sinceMs: number }>;
  /** Work availability could not be measured for these seats; counts are lower bounds. */
  unmeasuredSeats?: string[];
}
/** One canonical hand per live seat; a non-IDLE pane beats an IDLE pane. */
export function classifyIdleLive(input: IdleLiveInput): IdleLiveResult | null {
  if (!input.panes || !input.cells || !input.leases || !Number.isFinite(input.nowMs)) return null;
  // A cell's owner may be a seat's helper («OP/a52b»): the seat owns it. A name that can be no seat is nobody's, and is not asked of the
  // name rule, which throws: 12-29 a few such owners among 35,728 cells made the whole reading «not measured».
  const canon = (name: string) => {
    const seat = name.split('/')[0]!.trim().toUpperCase();
    return isSeatId(seat) ? (input.canon?.(seat) ?? seat).trim().toUpperCase() : seat;
  };
  const panes = new Map<string, IdlePane>();
  for (const pane of input.panes) {
    const seat = canon(pane.seat);
    if (!seat || !input.isHand(seat) || pane.state === 'EXITED') continue;
    const previous = panes.get(seat);
    if (!previous || (previous.state === 'IDLE' && pane.state !== 'IDLE')) panes.set(seat, pane);
  }
  const owned = new Set<string>();
  for (const cell of input.cells) {
    if (cell.status !== 'yellow' && cell.status !== 'red') continue;
    if (cell.owner) owned.add(canon(cell.owner));
    if (cell.writer) owned.add(canon(cell.writer));
  }
  const holders = new Set<string>();
  // The fold already selected the latest row per cell. Rechecking the full ledger here is quadratic.
  for (const row of foldLeases(input.leases).values()) {
    if (activeLease([row], row.version, row.cell, input.nowMs, input.leaseSilenceMin)) holders.add(canon(row.seat));
  }
  const result: IdleLiveResult = { idleWithWork: [], stalledHolders: [] };
  for (const [seat, pane] of panes) {
    if (pane.state !== 'IDLE') continue;
    if (holders.has(seat) || owned.has(seat)) result.stalledHolders.push({ seat, sinceMs: pane.sinceMs });
    else {
      let hasWork: boolean | null;
      try { hasWork = input.hasWork(seat); } catch { return null; }
      if (hasWork === null) return null;
      if (hasWork) result.idleWithWork.push({ seat, sinceMs: pane.sinceMs });
    }
  }
  result.idleWithWork.sort((a, b) => a.seat.localeCompare(b.seat));
  result.stalledHolders.sort((a, b) => a.seat.localeCompare(b.seat));
  return result;
}
