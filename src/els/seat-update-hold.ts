// SEAT-UPDATE-HOLD-KNOB — a first-class hold that temporarily blocks seat/hand tab board moves
// (els update-seat · els update-all: both CLI doors, plus the graph's own migrate step so the
// tick that resumes a waiting wave cannot move anything while a broken build is out).
// Ledger: reason · until · owner. An expired hold reads as released (auto-release on read), the
// same race-free semantics as the landing freeze — the file stays for the next `on` to overwrite.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

/** A hold row on the ledger — one file, one hold: reason · until · owner · when it was set. */
export interface SeatUpdateHold {
  /** why the moves are blocked (shown by both doors and the migrate step refusal) */
  readonly reason: string;
  /** ISO instant with timezone — past this the hold reads as released */
  readonly until: string;
  /** seat that set the hold (defaults to ELANOUS_TRACK/USER at the CLI door) */
  readonly owner: string;
  /** ISO instant when the hold was set */
  readonly setAt: string;
}

/** Same standing cap as a work-cell HOLD row — a hold is a pause, not a policy: renew, don't park. */
export const SEAT_UPDATE_HOLD_MAX_MS = 24 * 60 * 60 * 1000;

const UNTIL_FORMAT = /^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d)$/;

/** Where the hold ledger lives under a state root: <stateRoot>/els/seat-update-hold.json. */
export function seatUpdateHoldPath(stateRoot: string): string {
  return join(stateRoot, 'els', 'seat-update-hold.json');
}

/** Read the hold. Absent, unreadable, malformed or expired rows all read as released (auto-release on read). */
export function readSeatUpdateHold(stateRoot: string, now = new Date()): SeatUpdateHold | null {
  let raw: string;
  try { raw = readFileSync(seatUpdateHoldPath(stateRoot), 'utf8'); }
  catch { return null; }                                     // no hold — moves allowed
  try {
    const row = JSON.parse(raw) as Partial<SeatUpdateHold>;
    if (!row || typeof row.reason !== 'string' || !row.reason.trim() || typeof row.until !== 'string' || !UNTIL_FORMAT.test(row.until)) return null;
    if (Date.parse(row.until) <= now.getTime()) return null; // deadline passed: the hold is released by time itself
    return { reason: row.reason.trim(), until: row.until, owner: typeof row.owner === 'string' && row.owner ? row.owner : 'unknown', setAt: typeof row.setAt === 'string' ? row.setAt : new Date(0).toISOString() };
  } catch { return null; }                                   // a corrupt ledger never blocks moves
}

/** Turn a hold on. Requires a reason and a future `until` (timezone explicit, ≤ 24 h out). */
export function writeSeatUpdateHold(stateRoot: string, input: { reason?: string; until: string; owner?: string }, now = new Date()): SeatUpdateHold {
  const reason = (input.reason ?? '').trim();
  if (!reason) throw new Error('seat-update-hold: --reason is required (the ledger is the reason)');
  if (typeof input.until !== 'string' || !UNTIL_FORMAT.test(input.until)) throw new Error(`seat-update-hold: --until must be an ISO instant with a timezone (e.g. 2026-12-01T18:20:00+09:00) — got ${JSON.stringify(input.until)}`);
  const untilMs = Date.parse(input.until);
  if (untilMs <= now.getTime()) throw new Error('seat-update-hold: --until must be in the future — expired holds read as released');
  if (untilMs - now.getTime() > SEAT_UPDATE_HOLD_MAX_MS) throw new Error('seat-update-hold: --until is beyond the 24 h cap — renew the hold instead of parking it');
  const hold: SeatUpdateHold = { reason, until: input.until, owner: (input.owner ?? '').trim() || 'unknown', setAt: now.toISOString() };
  const path = seatUpdateHoldPath(stateRoot);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(hold)}\n`, 'utf8');
  return hold;
}

/** Turn the hold off. Returns whether a ledger file was actually removed. */
export function clearSeatUpdateHold(stateRoot: string): boolean {
  const path = seatUpdateHoldPath(stateRoot);
  try { rmSync(path); return true; }
  catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return false; return false; }
}

/** The one refusal line both doors and the migrate step print. */
export function seatUpdateHoldLine(hold: SeatUpdateHold): string {
  return `seat-update-hold: ${hold.reason} · until ${hold.until} · owner ${hold.owner} — seat tab moves blocked`;
}
