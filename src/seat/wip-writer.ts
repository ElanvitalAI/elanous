import { readFileSync } from 'node:fs';
import { parse } from 'yaml';

/** WORK-PULL-REACHES-ROSTER — who holds a cell: its writer (a hand claimed a coordinator-held cell · the coordinator stays
 *  owner) while the claim or the cell moved within the guard's active window, else its owner. A writer cell counts for
 *  that hand's WIP 1 and is never preempted (the veto path would move the coordinator's ownership) — refused instead. */
export function wipWriterSeat(c: { readonly updatedAt: string; readonly writer?: { readonly seat: string; readonly at: string } }, nowMs: number, windowMs: number): string | undefined {
  const seat = c.writer?.seat?.trim().toUpperCase();
  if (!seat) return undefined;
  const last = Math.max(Date.parse(c.writer!.at), Date.parse(c.updatedAt));
  return Number.isFinite(last) && nowMs - last <= windowMs ? seat : undefined;
}

/** Shared-seat capacity. Undefined keeps that seat's existing WIP contract. */
export function sharedSeatWipCapacity(seat: string): number | undefined {
  const key = seat.trim().toUpperCase();
  const { capacities } = sharedSeatPolicy ??= parse(readFileSync(
    new URL('../../graphs/policies/seat-wip-capacity.yaml', import.meta.url), 'utf8',
  ));
  const cap: unknown = capacities?.[key];
  if (cap === undefined) return undefined;
  if (typeof cap !== 'number' || !Number.isSafeInteger(cap) || cap < 1) {
    throw new Error(`seat WIP capacity for ${key} must be a positive integer`);
  }
  return cap;
}

let sharedSeatPolicy: { capacities?: Record<string, unknown> } | undefined;
