import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { writeJsonAtomic } from '../../kit/homeostasis/ledger.js';
import { withFileLockSync } from '../../storage/file-lock.js';

export interface Urgent { pr: number; head: string; by: string; why: string; at: number; readyAt?: number }
export const urgentFile = (root: string): string => join(root, 'land-graph', 'urgent.json');

/** A missing or damaged file does not change the train's ordinary order. */
export function readUrgent(root: string): Urgent[] {
  try {
    const rows: unknown = JSON.parse(readFileSync(urgentFile(root), 'utf8'));
    if (!Array.isArray(rows) || !rows.every(r => Number.isSafeInteger(r.pr) && r.pr > 0 && /^[0-9a-f]{40}$/.test(r.head)
      && typeof r.by === 'string' && !!r.by.trim() && typeof r.why === 'string' && !!r.why.trim() && Number.isFinite(r.at)
      && (r.readyAt === undefined || Number.isFinite(r.readyAt)))) return [];
    return rows as Urgent[];
  } catch { return []; }
}


export const isUrgent = (rows: readonly Urgent[], pr: number, head: string): boolean => rows.some(r => r.pr === pr && r.head === head);

/** Record the first ready observation under the same lock as requests. */
export function readyUrgent(root: string, cars: readonly { pr: number; head: string }[], now: number, observed: readonly number[] = cars.map(car => car.pr)): void {
  if (!observed.length) return;
  const file = urgentFile(root); mkdirSync(dirname(file), { recursive: true });
  withFileLockSync(`${file}.lock`, () => {
    const rows = readUrgent(root), heads = new Map(cars.map(car => [car.pr, car.head])); let changed = false;
    for (const row of rows) if (observed.includes(row.pr)) {
      if (heads.get(row.pr) === row.head && row.readyAt === undefined) { row.readyAt = now; changed = true; }
      else if (heads.get(row.pr) !== row.head && row.readyAt !== undefined) { delete row.readyAt; changed = true; }
    }
    if (changed) writeJsonAtomic(file, rows);
  }, { breakDeadHolder: true });
}

/** A repeated request for the same head retains the original request and timestamp. */
export function changeUrgent(root: string, row: Urgent, drop = false, afterRead?: () => void, expectedAt?: number): Urgent[] {
  if (!Number.isSafeInteger(row.pr) || row.pr <= 0 || !/^[0-9a-f]{40}$/.test(row.head)
    || (!drop && (!row.by.trim() || !row.why.trim())) || !Number.isFinite(row.at)) throw new Error('invalid urgent request');
  const file = urgentFile(root);
  mkdirSync(dirname(file), { recursive: true });
  return withFileLockSync(`${file}.lock`, () => {
    const rows = readUrgent(root);
    afterRead?.();
    const next = drop ? rows.filter(r => !(r.pr === row.pr && r.head === row.head && (expectedAt === undefined || r.at === expectedAt)))
      : isUrgent(rows, row.pr, row.head) ? rows : [...rows.filter(r => r.pr !== row.pr), row];
    writeJsonAtomic(file, next);
    return next;
  }, { breakDeadHolder: true });
}
