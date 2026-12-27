// CLASH-HOUR-LINE (CEO 12-25). S: clashes are solved all day. C: the numbers were counted by hand, and a refusal was kept as «merge-conflict», which
// names no cause. Q: how many clashes came in this hour, how many were solved, by whom, and why not the rest? A: one line for every full hour,
// written by the short clock. Observation: clash-hours.jsonl, `eln land graph clash-hours`. Decision: the three causes named most. Recovery: an
// hour of ten tries and no success is told to the landing owner by the check that already watches this ledger (system-job-zero-success).
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export interface HeadMoveRow { readonly at: number; readonly observed: number; readonly pr: number; readonly head: string; readonly event: string; readonly how?: 'alone' | 'brain'; readonly why?: string; readonly said?: string }
export interface ClashHour { readonly from: string; readonly came: number; readonly alone: number; readonly brain: number; readonly unsolved: number; readonly reasons: readonly (readonly [string, number])[]; readonly line: string }
export const HOUR = 3_600_000; // not-policy: one hour
const file = (root: string): string => join(root, 'land-graph', 'clash-hours.jsonl');

/** A refusal in a few words, without the names in it, so equal causes count together. The last brain's word is the one that ended it. */
const CAUSES: readonly (readonly [RegExp, string])[] = [
  [/changes lines that main removed/iu, 'the branch changes lines main removed'], [/red at its own head/iu, 'its own tests were red before the merge'], [/type error/iu, 'new type errors'], [/tests or scenes are not green/iu, 'its own tests are not green'],
  [/503|429|unavailable\b|relay|quota/iu, 'no brain answered'], [/revert-suspect/iu, 'the answer loses a line or brings an old one back'],
  [/not-kept/iu, 'the second reader said a meaning is lost'], [/one-side/iu, 'the answer is a copy of one side'], [/=invalid/iu, 'the answer is not usable text'],
  [/^head moved|^PR gone|^vetoed|^ineligible/iu, 'the pull request changed meanwhile'],
  [/^Error|worker|remote job|reservation lost/iu, 'the machine failed'],
];
export function causeOf(said: string): string {
  // of one file the brains are named in turn: «path (a=… · b=… )»; a brain that was not asked again says nothing
  const words = said.startsWith('LLM could not resolve') ? said.split(/ · (?=\w+=)/u).filter(p => !/=(?:not asked again|unavailable[^·]*)\)?$/u.test(p)).at(-1) ?? said : said;
  return CAUSES.find(([test]) => test.test(words))?.[1] ?? words.replace(/#?\d+|[\w./-]+\.\w+/gu, '…').slice(0, 80); // not-policy: length of a cause
}

/** What the ledger says about the hour that began at `from`. A head asked twice in it counts once, with its last answer. */
export function clashHour(rows: readonly HeadMoveRow[], from: number): ClashHour {
  const inHour = rows.filter(r => r.at >= from && r.at < from + HOUR), key = (r: HeadMoveRow): string => `${r.pr}@${r.head}`;
  // a clash comes in with its first row, not each time it waits again for a new main
  const first = new Map<string, number>(); for (const r of rows) if (!first.has(key(r))) first.set(key(r), r.at);
  const came = [...first.values()].filter(at => at >= from && at < from + HOUR).length;
  const ends = [...new Map(inHour.filter(r => ['success', 'retry', 'clash', 'skip'].includes(r.event)).map(r => [key(r), r])).values()];
  const solved = ends.filter(r => r.event === 'success'), brain = solved.filter(r => r.how === 'brain').length, alone = solved.length - brain;
  const count = new Map<string, number>(); for (const r of ends) if (r.event !== 'success') { const c = causeOf(r.said ?? r.why ?? 'no word'); count.set(c, (count.get(c) ?? 0) + 1); }
  const reasons = [...count].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 3), unsolved = ends.length - solved.length; // not-policy: the three causes the CEO asked for
  return { from: new Date(from).toISOString(), came, alone, brain, unsolved, reasons,
    line: `clashes that came ${came} · solved alone ${alone} · solved by a brain ${brain} · not solved ${unsolved}${reasons.length ? ` (${reasons.map(([c, n]) => `${c} ${n}`).join(', ')})` : ''}` };
}

export const clashHours = (root: string): ClashHour[] => { try { return readFileSync(file(root), 'utf8').split('\n').filter(Boolean).flatMap(l => { try { return [JSON.parse(l) as ClashHour]; } catch { return []; } }); } catch { return []; } };
const DAY = 24; // not-policy: hours filled in after a stop
/** Writes the line of each full hour once, also of those the clock stood still in (a day back at most). Called by every turn of the short clock. */
export function noteClashHour(root: string, rows: () => readonly HeadMoveRow[], now: number): ClashHour | null {
  const last = Math.floor(now / HOUR) * HOUR - HOUR, written = Date.parse(clashHours(root).at(-1)?.from ?? '');
  if (written >= last) return null;
  const all = rows(), hours: ClashHour[] = [];
  for (let from = Number.isFinite(written) ? Math.max(written + HOUR, last - DAY * HOUR) : last; from <= last; from += HOUR) hours.push(clashHour(all, from));
  mkdirSync(join(root, 'land-graph'), { recursive: true });
  appendFileSync(file(root), hours.map(h => JSON.stringify(h) + '\n').join(''));
  return hours.at(-1)!;
}
