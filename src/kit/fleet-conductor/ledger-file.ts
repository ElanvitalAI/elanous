// A conductor turn must not replace an unreadable ledger with an empty one.
//
// LEDGER-READ-ONCE — S: a step asks whether the ledger can be read, reads it, and at each save reads it once more for the rows that an intake put there meanwhile.
// C (12-28): the file is 117 MB; each of these three was the whole file, some 0.7 GB and half a second, in every step of every turn, and headquarters swapped.
// Q: which of them may be left out without a different answer? A: the file is only ever replaced by a new one (written beside, renamed). While it is the very file that this process
// read or wrote last, what it holds is known: that it can be read, and when each accepted row last moved. The object of the first look goes to the read that follows it at once.
import { renameSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { letGo, readLargeJson } from '../large-json.js';
import type { Ledger } from './graph-nodes.js';

type Row = { askRunId?: unknown; at?: unknown; progressAt?: unknown };
const stamp = (row: Row): number => {
  const value = typeof row.progressAt === 'string' ? row.progressAt : typeof row.at === 'string' ? row.at : '';
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : 0;
};
const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** Which file it is: a replaced one has another inode and another time. null = none. */
const fileKey = (path: string): string | null => { try { const s = statSync(path, { bigint: true }); return `${s.ino}:${s.mtimeNs}:${s.size}`; } catch { return null; } };
/** Which file each ledger object was read from or written to. Its name alone, not its time: a save that changes nothing renews only the time. */
const readOf = new WeakMap<object, string>();
export const ledgerFileNow = (path: string): string | null => { const k = fileKey(path)?.split(':'); return k ? `${k[0]}:${k[2]}` : null; };
export function readFrom(path: string, ledger: object, file = ledgerFileNow(path)): void { if (file) readOf.set(ledger, `${path}|${file}`); else readOf.delete(ledger); }
/** The file is not the one this ledger was read from: somebody wrote meanwhile. null = it is, or nobody knows. */
export function newerOnDisk(path: string, ledger: object): { read: string; found: string } | null {
  const read = readOf.get(ledger), now = ledgerFileNow(path), found = now && `${path}|${now}`;
  return read && found && read.startsWith(`${path}|`) && read !== found ? { read: read.slice(path.length + 1), found: now! } : null;
}
/** What this process knows of the file it read or wrote last. */
const known = new Map<string, { key: string; text: string; goals: boolean; accepted: Map<string, number> }>();
/** A name for a text of 100 MB, so that the text itself need not stay. */
const nameOf = (text: string): string => `${text.length}:${Bun.hash(text)}`;
const remember = (path: string, key: string, text: string, goals: unknown): void => {
  const accepted = new Map<string, number>();
  if (isObject(goals)) for (const [id, row] of Object.entries(goals)) if (typeof (row as Row | null)?.askRunId === 'string') accepted.set(id, stamp(row as Row));
  known.set(path, { key, text, goals: isObject(goals), accepted });
};
const knownNow = (path: string) => { const k = known.get(path); return k && k.key === fileKey(path) ? k : null; };

function parse(path: string): { value: unknown; key: string | null } {
  let text = '';
  const before = fileKey(path), value: unknown = readLargeJson(path, t => { text = nameOf(t); }), key = before && before === fileKey(path) ? before : null;
  if (key && isObject(value)) remember(path, key, text, value.goals); else known.delete(path);
  return { value, key };
}

/** The object of a look, for the read that follows in the same breath. It is given away once, so nobody shares it. */
let looked: { path: string; key: string; value: unknown } | null = null;

/** Whether the file holds a ledger. The rest of the work is kept for the read that usually follows. */
export function conductorLedgerIsWhole(path: string): boolean {
  const k = knownNow(path);
  if (k) return k.goals;
  const { value, key } = parse(path);
  if (key) { const mine = looked = { path, key, value }; queueMicrotask(() => { if (looked === mine) looked = null; }); }
  return isObject(value) && isObject(value.goals);
}

/** A save took place although nothing changed: the file's time says so, as before (fleet-spot-kpi reads from it that the conductor works). */
function stillHere(path: string): void {
  const k = known.get(path), inode = (key: string | null) => key?.split(':')[0], now = new Date();
  utimesSync(path, now, now);
  const key = fileKey(path);
  if (k && key && inode(key) === inode(k.key)) known.set(path, { ...k, key }); else known.delete(path);   // replaced in this moment: nothing is known of the new one
}

/** Replaces the file as a whole, unless it holds this very text already: half of a round's saves changed nothing (12-29: 7 of 13 in 85 s, 104 MB each). */
export function writeConductorLedger(path: string, ledger: { goals?: unknown }): void {
  const tmp = `${path}.${process.pid}.tmp`;
  let name = '', same = false;
  letGo(((text: string) => { name = nameOf(text); same = knownNow(path)?.text === name; if (!same) writeFileSync(tmp, text); return text.length; })(`${JSON.stringify(ledger)}\n`));
  if (same) return stillHere(path);
  const key = fileKey(tmp);
  renameSync(tmp, path);
  if (key) remember(path, key, name, ledger.goals);
}

/** Preserve accepted ask rows when a writer saves a snapshot read before another intake.
 * Accepted rows are the durable hand-off from the fleet door; a whole-ledger stale save
 * must not make that hand-off disappear. Rows with a later progress timestamp are newer
 * and win; on equal timestamps retain the writer's transition (turns serialize writers). */
export function mergeAcceptedGoalRows<T extends Row>(path: string, goals: Record<string, T>): Record<string, T> {
  const k = knownNow(path);
  if (k && [...k.accepted].every(([id, at]) => goals[id] !== undefined && stamp(goals[id]!) >= at)) return goals;
  const current = readConductorLedger(path).goals;
  if (!current || typeof current !== 'object' || Array.isArray(current)) return goals;
  const merged = { ...goals };
  for (const [id, raw] of Object.entries(current)) {
    const row = raw as unknown as T;
    if (typeof row?.askRunId !== 'string') continue;
    const incoming = merged[id];
    if (!incoming || stamp(incoming) < stamp(row)) merged[id] = row;
  }
  return merged;
}

export function readConductorLedger(path: string): Partial<Ledger> {
  try {
    const had = looked?.path === path ? looked : null;
    if (had) looked = null;
    const value = had && had.key === fileKey(path) ? had.value : parse(path).value;
    if (!isObject(value)) throw new Error('not an object');
    return value as Partial<Ledger>;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {};
    throw new Error(`Unreadable conductor ledger ${path}`, { cause: error });
  }
}
