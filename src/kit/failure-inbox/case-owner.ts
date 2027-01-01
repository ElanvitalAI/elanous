// Who repairs an open case. The repair captain asks it, and so does the placement of the fleet (CASE-WITHOUT-OWNER-GETS-ONE-TRIAL), whose file the
// desktop app takes in: that is why it stands apart from the captain, who brings the union and the grid (scripts/ratchets/desktop-carries-no-grid.test.ts).
import { waitingGoals } from '../fleet-conductor/goal-queue.js';
import { ledgerReadState, loadFleetConductorPolicy, readLedger } from '../fleet-conductor/graph-nodes.js';
import { causeFirst } from '../fleet-conductor/index.js';
import { conductorDir } from './close-evidence.js';
import type { Failure } from './index.js';

export type FleetGoal = ReturnType<typeof readLedger>['goals'][string];
export interface Fleet { first(id: string): boolean; atWork(g: FleetGoal | undefined): boolean; goals: Record<string, FleetGoal>; waiting: ReadonlySet<string>; /** read when it is first asked for: it opens the text of every goal at work */ named(): ReadonlyMap<string, string> }
export const REPAIR = 'CASE-REPAIR-';
export const ENDED = ['done', 'failed', 'card', 'carded'];
/** The fleet as it is now. Read without the conductor's lock, by this process only. */
export function fleet(root: string, now: number, known?: Fleet['goals']): Fleet {
  const dir = conductorDir(root);
  if (!known && ledgerReadState({ dir }) === 'corrupt') throw Error('Unreadable fleet ledger');
  const goals = known ?? readLedger({ dir }).goals, p = loadFleetConductorPolicy(undefined, root), first = (id: string) => causeFirst(id, p);
  // Somebody works on it, or will without anybody's help. One that `cause-first` holds, or will hold, waits for exactly this round. A pull request
  // that left its case open for as long as one cause may hold a goal is no repair any more.
  const since = now - p.placement.sameFailureWaitHours * 3_600_000; // not-policy: hours to milliseconds
  const atWork = (g: FleetGoal | undefined): boolean => !!g && !(g.status === 'verified' && first(g.id) && !g.turn)
    && (!ENDED.includes(g.status) || (g.status === 'done' && !!g.pr && Date.parse(g.progressAt ?? g.at) > since));
  // A repair somebody sent by hand names the case in its text. The captain's own goals are on the rows.
  let names: Map<string, string> | undefined;
  const named = (): Map<string, string> => {
    if (names) return names;
    names = new Map();
    for (const g of Object.values(goals)) if (atWork(g) && !g.id.startsWith(REPAIR)) for (const id of `${g.title}\n${g.goal ?? ''}`.match(/\b[0-9A-F]{20}-\d+\b/gu) ?? []) names.set(id, g.id);
    return names;
  };
  return { first, atWork, goals, waiting: waitingGoals(dir), named };
}
/** The repair a case has already, whoever sent it. */
export function repairOf(row: Failure, f: Fleet): string | null {
  for (const id of [row.captain?.goal, row.goalId, row.cell, row.structCell]) if (id && ((f.waiting.has(id) && !f.first(id)) || f.atWork(f.goals[id]))) return id;
  return f.named().get(row.id) ?? null;
}
/** Who repairs a case: the goal, or null. The placement has the ledger in its hands and only seconds, so nothing large is read again. */
export function caseRepairs(root: string, now: number, goals: Fleet['goals']): (row: Failure) => string | null {
  const f = fleet(root, now, goals);
  return row => repairOf(row, f);
}
