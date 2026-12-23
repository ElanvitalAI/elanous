// What the fleet's hours came to: harvested → finished → PR opened → light check passed → landed (FLEET-CANDIDATES-TRUTH). «38 harvested,
// 0 PRs» and «49 passed, 1 landed» were both counted by hand on 12-22; the conductor's own ledger holds every column.
import { givesNoPr } from './no-pr-goals.js';
import type { GoalOutcome } from './execution-yield.js';
import type { BatchRow, GoalRow, Ledger } from './graph-nodes.js';

export interface FunnelRow {
  /** the UTC hour the batches were harvested in: `2026-12-22T05` */
  hour: string; harvested: number; finished: number; opened: number; checked: number; landed: number;
  /** why the others ended without finished work (the named cause: the class says what the conductor did next), most frequent first */
  unfinished: Array<{ reason: string; goals: number }>;
  prs: number[];
  /** Runs of goals no pull request can come of. Not in `harvested`. */ noPr?: number;
}
const CLOSED: ReadonlySet<string> = new Set(['closed-with-evidence', 'verified-elsewhere']);
const TOP = 3;

function prOf(b: BatchRow, o: GoalOutcome, g: GoalRow | undefined): number | null {
  const own = g?.batch === b.id ? g.pr : undefined;
  const made = own ?? /^(?:pr|head):(\d+)/.exec(b.produced?.[o.goal] ?? '')?.[1]
    ?? [...o.reason.matchAll(/^CHILD_RESULT \S+ pr=(\d+)/gm)].at(-1)?.[1];
  return made ? Number(made) : null;
}

/** One row per hour since `fromMs`, oldest first. A goal harvested twice in an hour counts once, by its last result. */
export function harvestFunnel(l: Pick<Ledger, 'batches' | 'goals' | 'pregates'>, landed: (pr: number) => boolean, fromMs: number): FunnelRow[] {
  const noPr = new Map<string, number>();
  const hours = new Map<string, Map<string, { pr: number | null; done: boolean; reason: string }>>();
  const batches = Object.values(l.batches).filter(b => b.outcomes?.length && Date.parse(b.finishedAt ?? '') >= fromMs)
    .sort((a, b) => a.finishedAt!.localeCompare(b.finishedAt!));
  for (const b of batches) for (const o of b.outcomes!) {
    const g = l.goals[o.goal], pr = prOf(b, o, g), hour = b.finishedAt!.slice(0, 13);
    if (givesNoPr(o.goal)) { noPr.set(hour, (noPr.get(hour) ?? 0) + 1); if (!hours.has(hour)) hours.set(hour, new Map()); continue; }
    // A branch that waits for HQ to open its PR is finished work.
    const waits = g?.batch === b.id && g.status === 'ship';
    if (!hours.has(hour)) hours.set(hour, new Map());
    hours.get(hour)!.set(o.goal, { pr, done: pr !== null || waits || CLOSED.has(o.class), reason: o.cause ?? o.failureClass ?? o.class });
  }
  return [...hours].map(([hour, goals]) => {
    const rows = [...goals.values()], prs = [...new Set(rows.flatMap(r => r.pr === null ? [] : [r.pr]))];
    const why = new Map<string, number>();
    for (const r of rows) if (!r.done) why.set(r.reason, (why.get(r.reason) ?? 0) + 1);
    const onMain = new Set(prs.filter(landed));
    return { hour, harvested: rows.length, finished: rows.filter(r => r.done).length, opened: prs.length,
      checked: prs.filter(p => onMain.has(p) || l.pregates[String(p)]?.why?.startsWith('LIGHT_PASS')).length, landed: onMain.size,
      unfinished: [...why].map(([reason, n]) => ({ reason, goals: n })).sort((a, b) => b.goals - a.goals || a.reason.localeCompare(b.reason)).slice(0, TOP), prs, ...(noPr.has(hour) ? { noPr: noPr.get(hour)! } : {}) };
  });
}

/** Rows read again replace their old copy (a PR lands hours after its harvest); older rows stay, newest `keep`. */
export function mergeFunnel(old: readonly FunnelRow[], fresh: readonly FunnelRow[], keep: number): FunnelRow[] {
  const rows = new Map([...old, ...fresh].map(r => [r.hour, r]));
  return [...rows.values()].sort((a, b) => a.hour.localeCompare(b.hour)).slice(-keep);
}
