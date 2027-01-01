// OWN-REPAIR-FIRST. S: the owner says «고쳐 줘» in the own chat and gets a number. C: to the fleet it was one more request of a seat; on 12-30 it
// stood about hundredth of 161 and nothing began for half an hour. Q: how does it go first without pushing anything out? A: the row the chat
// itself wrote is the mark, it stands right behind a broken main and work that was taken back, and at most `own_repairs_max` of them hold a place at once.
// Observation: the `own-repair` event. Decision: fleet-conductor.yaml board.own_repairs_max. Recovery: past that number they wait as any request does.
import { appFixesDir, readFixes } from '../../domains/app-fix-ledger.js';
import { debug } from '../../debug/log.js';

interface OwnGoal { readonly id: string; readonly status: string; readonly at: string; readonly askRunId?: string }

/** The runs the owner asked for in the own chat and that are not over. A file nobody can read marks nothing: the line stays as it was. */
export function ownRuns(stateRoot: string): ReadonlySet<string> {
  try { return new Set(readFixes(appFixesDir(stateRoot)).filter(fix => fix.runId && fix.told !== 'installed' && fix.told !== 'failed').map(fix => fix.runId)); }
  catch (error) { debug.log('fleet-conductor', 'own-repair-unread', { reason: String(error).slice(0, 160) }, { level: 'warn' }); return new Set(); } // not-policy: a log line
}

/** Which waiting repairs go first now, oldest first, and the place of every waiting one. `ahead` = what stands before them (a broken main, work taken back). */
export function ownRepairs<T extends OwnGoal>(runs: ReadonlySet<string>, all: readonly T[], queue: readonly T[], ahead: (g: T) => boolean, max: number): { front: T[]; places: ReadonlyMap<string, number> } {
  if (!runs.size) return { front: [], places: new Map() };
  const his = (g: T): boolean => !!g.askRunId && runs.has(g.askRunId);
  const waiting = queue.filter(g => his(g) && !ahead(g)).sort((a, b) => a.at.localeCompare(b.at)), before = queue.filter(ahead).length;
  return { front: waiting.slice(0, Math.max(0, max - all.filter(g => his(g) && g.status === 'placed').length)), places: new Map(waiting.map((g, i) => [g.id, before + i + 1])) };
}

/** The line with those repairs in front. Nothing leaves it and everybody else keeps the order. */
export function ownFirst<T>(line: readonly T[], front: readonly T[], ahead: (g: T) => boolean): T[] {
  if (!front.length) return [...line];
  const first = new Set(front), there = front.filter(g => line.includes(g));
  return [...line.filter(ahead), ...there, ...line.filter(g => !ahead(g) && !first.has(g))];
}
