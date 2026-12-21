// The guardian owns this expiring request. Only the conductor writes batches and claims real goals.
import { join } from 'node:path';
import { isRepairKind, repairPrOf, type FleetConductorPolicy } from './index.js';
import type { GoalRow, Ledger } from './graph-nodes.js';

export interface SpotProofRequest { host: string; launchedAt: string; at: string; expires: string }
export const proofRequestPath = (dir: string) => join(dir, 'spot-hand-request.json');

export function repairKey(g: Pick<GoalRow, 'id' | 'kind'>, policy: FleetConductorPolicy): string | null {
  const pr = repairPrOf(g.id, policy) ?? /^ELAN-.*-PR-(\d+)-/.exec(g.id)?.[1];
  return pr ? String(pr) : isRepairKind(g.kind, policy) ? g.id : null;
}

export function waitingCells(l: Ledger, policy: FleetConductorPolicy): number {
  return Object.values(l.goals).filter(g => g.status === 'verified' && !g.askRunId && !repairKey(g, policy)).length;
}

export function repairDepth(l: Ledger, policy: FleetConductorPolicy): number {
  const pending = new Set<string>();
  for (const g of Object.values(l.goals)) {
    if (!['routed', 'written', 'verified'].includes(g.status)) continue;
    const key = repairKey(g, policy);
    if (key) pending.add(key);
  }
  for (const r of Object.values(l.pregates)) {
    if (r.state === 'red' && !(r.repairCell && l.goals[r.repairCell])) pending.add(String(r.pr));
  }
  return pending.size;
}
