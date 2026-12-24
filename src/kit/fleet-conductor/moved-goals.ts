// SPOT-RECLAIM-SIGNAL-MOVES-WORK-NOW — a goal of a leaving server gets its new body without the ledger's turn.
// S: one round holds the turn for minutes. On 12-23 the work of a leaving spot waited 163 s for it, and started elsewhere after more than five
//    minutes; the cloud leaves two. Q: how may the move start a body while another process holds the ledger in its memory and will write it
//    whole? A: one small file per goal and old batch. Who makes that file may give the goal its next body, nobody else; the old batch number is
//    the name, so a goal can be moved again later. When the new body is out, its row goes into the file, and every read and every write of the
//    ledger takes it in. A round that read the ledger before the move writes the moved goal, not its own old copy.
//    The row is written once more before the start, as «launching»: a run that dies between the start and its last word leaves the new body in
//    the ledger, and the harvest asks that server whether the body is there before the goal may start again.
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { linkNew } from './turn.js';
import type { BatchRow, GoalRow, Ledger } from './graph-nodes.js';

type Where = { readonly dir: string; readonly runId: string };
export interface MovedGoal { readonly goal: string; readonly from: string; readonly host: string; readonly run: string; readonly pid: number; readonly at: string; readonly batch?: BatchRow; readonly row?: GoalRow; readonly launching?: true; /** its start did not say whether it happened: nobody gives it another body until its server was asked */ readonly unsure?: true }
const CLAIM_MS = 600_000; // not-policy: a holder that hangs this long is taken for dead
const LAUNCH_MS = 120_000; // not-policy: past this a start whose run died has reached its server or never will
const KEEP_MS = 3_600_000; // not-policy: longer than any round that may still hold the old row in its memory
const folder = (dir: string): string => join(dir, 'moved');
const fileOf = (dir: string, goal: string, from: string): string => join(folder(dir), `${`${goal}@${from}`.replace(/[^\w.@-]/g, '_')}.json`);
const read = (path: string): MovedGoal | null => { try { return JSON.parse(readFileSync(path, 'utf8')) as MovedGoal; } catch { return null; } };
const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; } };
const itsOwn = (d: Where, m: MovedGoal): boolean => m.run === d.runId && m.pid === process.pid && (!m.batch || !!m.launching) && !m.unsure;
const rows = (dir: string): string[] => { try { return readdirSync(folder(dir)).filter(f => f.endsWith('.json')); } catch { return []; } };

/** May this run give the goal of `from` its next body? True once, for one run. A holder that died without a new body gives it back. */
export function claimGoal(d: Where, goal: string, from: string, host: string, now = Date.now()): boolean {
  const path = fileOf(d.dir, goal, from), mine: MovedGoal = { goal, from, host, run: d.runId, pid: process.pid, at: new Date(now).toISOString() };
  for (let i = 0; i < 2; i++) {
    if (linkNew(path, JSON.stringify(mine))) return true;
    const had = read(path);
    if (!had) continue;
    if (itsOwn(d, had)) return true;
    if (had.batch) return false;
    if (alive(had.pid) && now - Date.parse(had.at) < CLAIM_MS) return false;
    const old = `${path}.${process.pid}.old`;
    try { renameSync(path, old); rmSync(old, { force: true }); } catch { /* another one cleared it */ }
  }
  return false;
}
/** Does another run give this goal its next body now, or has it? */
export function claimedElsewhere(d: Where, goal: string, from: string | undefined, now = Date.now()): boolean {
  const had = from ? read(fileOf(d.dir, goal, from)) : null;
  return !!had && !itsOwn(d, had) && (!!had.batch || alive(had.pid) && now - Date.parse(had.at) < CLAIM_MS);
}
/** The start of its new body did not say whether it happened. No run starts another one, this one neither. After LAUNCH_MS the ledger has the new
 *  body, and the harvest asks that server: it is there, or the goal starts again. False = no body was about to start, so nothing can be unsure. */
export function noteUnsure(d: Where, goal: string, from: string): boolean {
  const path = fileOf(d.dir, goal, from), had = read(path);
  if (!had?.batch) return false;
  writeFileSync(`${path}.${process.pid}.tmp`, JSON.stringify({ ...had, launching: true, unsure: true } satisfies MovedGoal)); renameSync(`${path}.${process.pid}.tmp`, path);
  return true;
}
export const isUnsure = (d: Where, goal: string, from: string): boolean => !!read(fileOf(d.dir, goal, from))?.unsure;
export function releaseGoal(d: Where, goal: string, from: string): void {
  const path = fileOf(d.dir, goal, from), had = read(path);
  if (had && itsOwn(d, had)) rmSync(path, { force: true });
}
/** The new body is out: from now on every ledger says so. `launching` = it starts now, and the ledger says so only when this run died. */
export function noteMoved(d: Where, goal: string, from: string, row: GoalRow, batch: BatchRow, launching = false): void {
  const path = fileOf(d.dir, goal, from), had = read(path);
  mkdirSync(folder(d.dir), { recursive: true });
  writeFileSync(`${path}.${process.pid}.tmp`, JSON.stringify({ goal, from, host: had?.host ?? '', run: d.runId, pid: process.pid, at: launching || !had ? new Date().toISOString() : had.at, batch, row, ...(launching ? { launching } : {}) } satisfies MovedGoal));
  renameSync(`${path}.${process.pid}.tmp`, path);
}
/** Takes the moved goals into a ledger that still has them on their old batch. The second time changes nothing. */
export function foldMoved(dir: string, l: Ledger, now = Date.now()): Ledger {
  const all = rows(dir).flatMap(f => { const m = read(join(folder(dir), f)); return m?.batch && m.row && (!m.launching || (!!m.unsure || !alive(m.pid)) && now - Date.parse(m.at) > LAUNCH_MS) ? [{ ...m, batch: m.batch, row: m.row }] : []; });
  for (const m of all.sort((a, b) => a.at.localeCompare(b.at))) {   // a goal may have moved twice
    const g = l.goals[m.goal];
    if (!g || g.batch !== m.from) continue;
    l.goals[m.goal] = m.row; l.batches[m.batch.id] ??= m.batch;
    const old = l.batches[m.from];
    if (old?.state === 'placed' && !old.goals.some(id => l.goals[id]?.batch === m.from && l.goals[id]?.status === 'placed')) { old.state = 'lost'; old.finishedAt = old.lostAt = m.at; }
  }
  return l;
}
export function pruneMoved(dir: string, now = Date.now()): void {
  for (const f of rows(dir)) try { const p = join(folder(dir), f); if (existsSync(p) && now - statSync(p).mtimeMs > KEEP_MS) rmSync(p, { force: true }); } catch { /* gone */ }
}
