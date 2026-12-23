// LANDING-AUDIT-REPAIR-DOOR: «repair this PR» from an organ (`eln land repair one <pr> --head --branch`, without the lane's own --class and
// --hosts). The repair itself belongs to the repair lane: it runs on a room host, in parallel, and writes its row. So the request puts
// the PR@head first in the lane's line, or answers why the lane will not take it and who holds the PR instead. 12-22: the hourly audit
// asked this door 60 times and got «required option missing» 60 times.
import { excludedHeads, noteRepairWake, readRepairRows, selectTargets, type RepairPolicy } from '../kit/smart-merge/repair-lane.js';
import { readLedger } from './land-graph.js';
import { readTriageRows } from './repair-run.js';

export interface RepairAnswer { readonly pr: number; readonly head: string; readonly result: 'requested' | 'held-elsewhere' | 'cell-waiting' | 'nobody'; readonly why: string }
/** requested = 0 · held-elsewhere = 3 (someone repairs it now, or it is repaired: settled for this head) · 4 and 5 are real failures: no
 *  repair cell at all, or a cell nobody runs right now (12-23: 32 of the 33 PRs in the audit's two repairable classes). */
export const REQUEST_EXIT: Readonly<Record<RepairAnswer['result'], number>> = { requested: 0, 'held-elsewhere': 3, nobody: 4, 'cell-waiting': 5 };

export function requestRepair(o: { stateRoot: string; pr: number; head: string; branch: string; policy: RepairPolicy; now: Date;
  /** ids of the open cells on the current board */ openCells: readonly string[] }): RepairAnswer {
  const { pr, head } = o;
  const rows = readRepairRows(o.stateRoot).filter(r => !r.synthetic);
  const sel = selectTargets({ prs: [{ number: pr, head, branch: o.branch }], landRows: readLedger(o.stateRoot).filter(r => !r.synthetic), triage: readTriageRows(o.stateRoot),
    repairRows: rows, behind: () => null, policy: o.policy, nowMs: o.now.getTime(), stateRoot: o.stateRoot });
  if (sel.targets.length) {
    const fresh = noteRepairWake(o.stateRoot, { pr, head, at: o.now.toISOString() });
    return { pr, head, result: 'requested', why: `${fresh ? 'first in' : 'already in'} the repair lane · ${sel.targets[0]!.why}` };
  }
  const claim = sel.fleetClaimed[0];
  if (claim) return { pr, head, result: 'held-elsewhere', why: claim.why };
  const done = rows.filter(r => r.pr === pr && r.head === head && r.result === 'repaired').at(-1);
  if (done) return { pr, head, result: 'held-elsewhere', why: `already repaired → ${done.newHead?.slice(0, 12) ?? 'new head'}` };
  const why = excludedHeads(rows, o.policy).get(`${pr}@${head}`)?.why ?? 'the repair lane does not take this refusal';
  const id = `LAND-REPAIR-${pr}`; const cell = o.openCells.find(c => c === id || c.startsWith(`${id}-`));
  return cell ? { pr, head, result: 'cell-waiting', why: `cell-waiting: ${cell} is open and nobody runs it now · ${why}` } : { pr, head, result: 'nobody', why: `no-cell: no open repair cell · ${why}` };
}
