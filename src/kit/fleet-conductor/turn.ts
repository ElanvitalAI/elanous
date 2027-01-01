// FLEET-PLACE-IN-TWO-MINUTES — whose turn it is to write the conductor's ledger.
// S: one conductor run holds conductor.lock for all its thirteen nodes, 3 to 11 minutes on 12-22.
// Q: how may a freed seat be filled during that run, without two writers of ledger.json?
// A: each ledger node of a run takes `conductor.turn` for itself, and the refill takes it between two nodes. A writer that holds
//    conductor.lock but does not take turns (checkpoint, a revive, an older build) still shuts the refill out.
// Both sides write their own file first and then look at the other's, so at most one of them goes on.
import { existsSync, linkSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export interface Turn { readonly run: string; readonly pid: number; readonly at: string }
type Where = { readonly dir: string };
type Mine = Where & { readonly runId: string; readonly waitTurn?: (ms: number) => Promise<void>; readonly policy?: { readonly lock?: { /** false = whoever looks first when the turn is free */ readonly turnInOrder?: boolean } } };
export const turnPath = (d: Where): string => join(d.dir, 'conductor.turn');

const read = <T>(path: string): T | null => { try { return JSON.parse(readFileSync(path, 'utf8')) as T; } catch { return null; } };
const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; } };
/** Create `path` with its content at once, or false when it exists. */
export function linkNew(path: string, payload: string): boolean {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  writeFileSync(tmp, payload);
  try { linkSync(tmp, path); return true; }
  catch (e) { if ((e as NodeJS.ErrnoException).code === 'EEXIST') return false; throw e; }
  finally { rmSync(tmp, { force: true }); }
}

/** The live holder of the turn. A holder whose process is gone holds nothing. */
export function turnHolder(d: Where): Turn | null {
  const t = read<Turn>(turnPath(d));
  return t && typeof t.pid === 'number' && alive(t.pid) ? t : null;
}

/** SPOT-RECLAIM-SIGNAL-MOVES-WORK-NOW: the work of a leaving server waits for the turn. Nobody else takes it, and a long node stops at its next batch. */
const urgentPath = (d: Where): string => join(d.dir, 'conductor.urgent');
const URGENT_MS = 180_000; // not-policy: a move that dies without a word holds nobody longer than one notice
export function askUrgent(d: Mine): void {
  const tmp = `${urgentPath(d)}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify({ run: d.runId, pid: process.pid, at: new Date().toISOString() } satisfies Turn)); renameSync(tmp, urgentPath(d));
}
export function endUrgent(d: Mine): void { if (read<Turn>(urgentPath(d))?.run === d.runId) rmSync(urgentPath(d), { force: true }); }
export function urgentWaits(d: Mine): boolean {
  const u = read<Turn>(urgentPath(d));
  return !!u && u.run !== d.runId && alive(u.pid) && Date.now() - Date.parse(u.at) < URGENT_MS;
}

/** Take the turn now, or learn that somebody has it. Never re-entrant: two saves of one process also wait for each other. */
export function tryTurn(d: Mine, now = new Date()): boolean {
  const path = turnPath(d), payload = JSON.stringify({ run: d.runId, pid: process.pid, at: now.toISOString() } satisfies Turn);
  if (urgentWaits(d)) return false;
  if (linkNew(path, payload)) return true;
  if (!existsSync(path) || turnHolder(d)) return false;
  // Its process is gone. One taker clears it; `clearing` left by a taker that died too is dropped after a minute.
  const clearing = `${path}.clearing`;
  if (!linkNew(clearing, payload)) {
    try { if (Date.now() - statSync(clearing).mtimeMs > 60_000) rmSync(clearing, { force: true }); } catch { /* cleared meanwhile */ }
    return false;
  }
  try {
    if (turnHolder(d)) return false;
    rmSync(path, { force: true });
    return linkNew(path, payload);
  } finally { rmSync(clearing, { force: true }); }
}
export function endTurn(d: Mine): void {
  const t = read<Turn>(turnPath(d));
  if (t?.run === d.runId && t.pid === process.pid) rmSync(turnPath(d), { force: true });
}

/** THE-TURN-GOES-IN-ORDER (12-29: everybody looked five times a second and whoever looked first had it, so with the turn in use 55% of the time a short step
 *  waited up to 111 s while later ones went past it). Who waits puts a paper with its time into the line; the oldest paper goes next. A paper counts only
 *  while its owner still looks: one that died, was stopped or is busy with something else holds nobody, and keeps its place for when it looks again. */
const lineDir = (d: Where): string => join(d.dir, 'turn.line');
const LOOKS_MS = 2_000; // not-policy: ten looks missed
const LEFT_MS = 600_000; // not-policy: longer than any wait for the turn; a paper that old was left behind
let papers = 0;
export function standInLine(d: Mine, now = Date.now()): { readonly next: () => boolean; readonly leave: () => void } {
  if (d.policy?.lock?.turnInOrder === false) return { next: () => true, leave: () => {} };
  const mine = `${String(now).padStart(14, '0')}-${process.pid}-${++papers}`, path = join(lineDir(d), mine);
  linkNew(path, JSON.stringify({ run: d.runId, pid: process.pid, at: new Date(now).toISOString() } satisfies Turn));
  return {
    next: () => {
      const at = new Date();
      try { utimesSync(path, at, at); } catch { linkNew(path, JSON.stringify({ run: d.runId, pid: process.pid, at: at.toISOString() } satisfies Turn)); }   // taken for left behind while it was busy
      if (read<Turn>(urgentPath(d))?.run === d.runId) return true;   // the work of a leaving server stands in front of everybody
      for (const name of readdirSync(lineDir(d)).filter(f => !f.endsWith('.tmp')).sort()) {
        if (name === mine) return true;
        const other = join(lineDir(d), name);
        let age: number; try { age = +at - statSync(other).mtimeMs; } catch { continue; /* it left */ }
        if (!alive(Number(name.split('-')[1])) || age > LEFT_MS) rmSync(other, { force: true });
        else if (age < LOOKS_MS) return false;
      }
      return true;
    },
    leave: () => rmSync(path, { force: true }),
  };
}

/** Run `fn` with the turn, waiting at most `waitMs` for it · `late` = it stayed taken, and `fn` did not run. */
export async function withTurn<T>(d: Mine, waitMs: number, fn: () => T | Promise<T>): Promise<{ ok: true; value: T } | { ok: false; late: string }> {
  const until = Date.now() + waitMs, line = standInLine(d);
  try {
    while (!line.next() || !tryTurn(d)) {
      if (Date.now() >= until) return { ok: false, late: turnHolder(d)?.run ?? 'unknown' };
      await (d.waitTurn ? d.waitTurn(200) : new Promise(r => setTimeout(r, 200)));   // the wait: another process holds the turn for less than a second
    }
  } finally { line.leave(); }
  try { return { ok: true, value: await fn() }; } finally { endTurn(d); }
}
