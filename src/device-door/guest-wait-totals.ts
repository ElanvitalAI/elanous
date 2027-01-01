import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { withGuestDayLock } from './guest-refusals.js';

export const WINDOWS_SHORTAGE_WORK_ID = 'device-shortage-windows';
export const WINDOWS_SHORTAGE_NOTIFICATION = 'Windows computer shortage: at least two features have waited more than 24 hours, and no Windows computer is registered.';

type Wait = { start: number; end?: number };
type Ledger = Record<string, Record<string, Wait>>;
const path = (root: string) => join(root, 'device-door', 'guest-wait-totals.json');
function read(root: string): Ledger {
  let raw: string;
  try { raw = readFileSync(path(root), 'utf8'); }
  catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return {}; throw e; }
  const data: unknown = JSON.parse(raw);
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Guest waiting totals are unreadable.');
  for (const [day, rows] of Object.entries(data)) {
    if (!Number.isFinite(Date.parse(day)) || !rows || typeof rows !== 'object' || Array.isArray(rows)) throw new Error('Guest waiting totals are unreadable.');
    for (const [id, row] of Object.entries(rows)) {
      const wait = row as Wait;
      if (!/^[a-f0-9]{64}$/u.test(id) || !wait || !Number.isFinite(wait.start) || (wait.end !== undefined && (!Number.isFinite(wait.end) || wait.end < wait.start))) throw new Error('Guest waiting totals are unreadable.');
    }
  }
  return data as Ledger;
}
function write(root: string, data: Ledger): void {
  mkdirSync(join(root, 'device-door'), { recursive: true, mode: 0o700 });
  const target = path(root), temp = `${target}.${randomUUID()}.tmp`;
  try { writeFileSync(temp, JSON.stringify(data), { mode: 0o600, flag: 'wx' }); renameSync(temp, target); }
  finally { rmSync(temp, { force: true }); }
}
/** Caller holds guest-day lock; old uninstrumented days remain unknown. */
export function beginGuestWaitTotals(root: string, since: string): void {
  const data = read(root);
  if (!Object.hasOwn(data, since)) { data[since] = {}; write(root, data); }
}
/** Called when the existing wish-wait state machine detects an internet wait. */
export function guestWaitStart(root: string, id: string, createdAt: number, at: number): void {
  withGuestDayLock(root, () => {
    let raw: string;
    try { raw = readFileSync(join(root, 'device-door', 'guest-day-before.json'), 'utf8'); }
    catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return; throw e; }
    const snapshot: unknown = JSON.parse(raw);
    if (!snapshot || typeof snapshot !== 'object' || typeof (snapshot as { since?: unknown }).since !== 'string') throw new Error('Guest-day backup is unreadable.');
    const since = (snapshot as { since: string }).since, data = read(root), rows = data[since];
    if (!rows || createdAt < Date.parse(since)) return;
    const key = createHash('sha256').update(id).digest('hex');
    if (!Object.hasOwn(rows, key)) { rows[key] = { start: at }; write(root, data); }
  });
}
/** Finishing is idempotent and may happen after the guest day closes. */
export function guestWaitEnd(root: string, id: string, at: number): void {
  withGuestDayLock(root, () => {
    const data = read(root), key = createHash('sha256').update(id).digest('hex');
    for (const rows of Object.values(data)) {
      const wait = rows[key];
      if (wait && wait.end === undefined) {
        if (!Number.isFinite(at) || at < wait.start) throw new Error('Guest waiting clock moved backwards.');
        wait.end = at; write(root, data); return;
      }
    }
  });
}
/** Sum per-wish waits and union overlapping observed outage intervals, in milliseconds. */
export function guestWaitTotals(root: string, since: string): { waitingMs: number; observedOutageMs: number } | null {
  const rows = read(root)[since];
  if (!rows) return null;
  const waits = Object.values(rows);
  if (waits.some(wait => wait.end === undefined)) throw new Error('Guest internet waits are still running.');
  const sorted = waits.map(wait => ({ start: wait.start, end: wait.end! })).sort((a, b) => a.start - b.start);
  let waitingMs = 0, observedOutageMs = 0, end = -Infinity;
  for (const wait of sorted) {
    waitingMs += wait.end - wait.start;
    observedOutageMs += Math.max(0, wait.end - Math.max(wait.start, end));
    end = Math.max(end, wait.end);
  }
  return { waitingMs, observedOutageMs };
}
