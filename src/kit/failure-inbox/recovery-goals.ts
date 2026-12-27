import type { Failure } from './index.js';
import { ledgerReadState, loadFleetConductorPolicy, readLedger } from '../fleet-conductor/graph-nodes.js';
import { withConductorLock } from '../fleet-conductor/external-goal.js';
import { loadPipelineCheckPolicy } from '../pipeline-check/index.js';

const dirOf = (root: string) => loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', root);
export function fleetGoals(root: string) {
  const dir = dirOf(root);
  if (ledgerReadState({ dir }) === 'corrupt') throw Error('Unreadable fleet ledger');
  return Object.values(readLedger({ dir }).goals);
}
type Goal = { id: string; status: string; why: string; summary?: string; host?: string; pr?: number | null };
function orphans<T extends Goal>(goals: T[], rows: Failure[]) {
  const sources = new Map<string, Failure>();
  const links = new Map<string, Failure>();
  for (const row of rows) {
    sources.set(row.id, row);
    for (const id of [row.goalId, row.cell, 'FU-RECOVERY-' + row.id]) if (id) links.set(id, row);
  }
  return goals.flatMap(goal => {
    // Automatic reconciliation must not retire work that may still be running.
    if (!goal.id.startsWith('FU-RECOVERY-') || !['verified', 'failed', 'carded'].includes(goal.status) || goal.host || goal.pr) return [];
    // Explicit provenance wins over legacy id/cell links. Never infer a closed source from absence.
    const row = goal.why?.startsWith('failure-inbox ')
      ? sources.get(goal.why.slice('failure-inbox '.length)) : links.get(goal.id);
    return row?.closed !== undefined && row.proof ? [{ goal, failure: row.id, reason: row.proof }] : [];
  });
}
export function orphanRecoveryGoals(root: string, rows: Failure[]) {
  return orphans(fleetGoals(root), rows);
}
export class LedgerBusyError extends Error {}

export function reapRecoveryGoals(root: string, rows: Failure[]) {
  if (!rows.some(row => row.closed !== undefined)) return [];
  if (!orphanRecoveryGoals(root, rows).length) return [];
  const dir = dirOf(root);
  const result = withConductorLock(dir, 'failure-reap-' + process.pid, new Date(), loadFleetConductorPolicy().lock.staleMin, ledger => {
    if (ledgerReadState({ dir }) === 'corrupt') throw Error('Unreadable fleet ledger');
    const stale = orphans(Object.values(ledger.goals), rows);
    for (const { goal, reason } of stale) {
      goal.status = 'done';
      goal.summary = reason;
    }
    return stale.map(({ goal, failure, reason }) => ({ id: goal.id, failure, reason }));
  });
  if (!result.ok) throw new LedgerBusyError(result.busy);
  return result.value;
}
