import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { guestBookLock } from '../exec-requests/guest-book.js';
import { withFileLockSync } from '../storage/file-lock.js';

const file = (root: string) => join(root, 'device-door', 'guest-refusals.json');
type Ledger = Record<string, string[]>;

function read(root: string): Ledger {
  let raw: string;
  try { raw = readFileSync(file(root), 'utf8'); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {}; throw error; }
  const data: unknown = JSON.parse(raw);
  if (!data || typeof data !== 'object' || Array.isArray(data) || Object.entries(data).some(([day, ids]) => !Number.isFinite(Date.parse(day)) || !Array.isArray(ids) || ids.some(id => typeof id !== 'string' || !/^[a-f0-9]{64}$/u.test(id)))) throw new Error('Guest refusal counts are unreadable.');
  return data as Ledger;
}
function write(root: string, ledger: Ledger): void {
  mkdirSync(join(root, 'device-door'), { recursive: true, mode: 0o700 });
  const path = file(root), temp = `${path}.${randomUUID()}.tmp`;
  try { writeFileSync(temp, JSON.stringify(ledger), { mode: 0o600, flag: 'wx' }); renameSync(temp, path); }
  finally { rmSync(temp, { force: true }); }
}
export function withGuestDayLock<T>(root: string, work: () => T): T {
  mkdirSync(root, { recursive: true });
  return withFileLockSync(guestBookLock(root), work, { breakDeadHolder: true, staleMs: Infinity });
}
/** Called under the guest-day lock before opening. */
export function beginRefusalCount(root: string, since: string): void {
  const ledger = read(root);
  if (!Object.hasOwn(ledger, since)) { ledger[since] = []; write(root, ledger); }
}
/** Counts only refused say messages in an active, instrumented guest day. */
export function recordGuestRefusal(root: string, device: string, id: string): void {
  withGuestDayLock(root, () => {
    let raw: string;
    try { raw = readFileSync(join(root, 'device-door', 'guest-day-before.json'), 'utf8'); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error; }
    const data: unknown = JSON.parse(raw);
    if (!data || typeof data !== 'object' || typeof (data as { since?: unknown }).since !== 'string') throw new Error('Guest-day backup is unreadable.');
    const since = (data as { since: string }).since, ledger = read(root), entries = ledger[since];
    if (!entries) return; // This evening began before refusal counting was installed.
    const key = createHash('sha256').update(JSON.stringify([device, id])).digest('hex');
    if (!entries.includes(key)) { entries.push(key); write(root, ledger); }
  });
}
/** Caller holds the guest-day lock. Null means that evening was not fully observed. */
export function refusalCount(root: string, since: string): number | null {
  const ledger = read(root);
  return Object.hasOwn(ledger, since) ? ledger[since]!.length : null;
}
