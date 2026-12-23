// The guardian owns this expiring request. Only the conductor writes batches and claims real goals.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isRepairKind, repairPrOf, type FleetConductorPolicy } from './index.js';
import type { GoalRow, Ledger } from './graph-nodes.js';

export interface SpotProofRequest { host: string; launchedAt: string; at: string; expires: string }
export const proofRequestPath = (dir: string) => join(dir, 'spot-hand-request.json');

export function repairKey(g: Pick<GoalRow, 'id' | 'kind'>, policy: FleetConductorPolicy): string | null {
  const pr = repairPrOf(g.id, policy) ?? /^ELAN-.*-PR-(\d+)-/.exec(g.id)?.[1];
  return pr ? String(pr) : isRepairKind(g.kind, policy) ? g.id : null;
}

/** A first proof shows that an image can deliver, not that a hard goal can be done (12-23 19:36: the goal it was given asked to be split in four,
 *  so 18 spots stayed out of implementing). It takes an untried goal, the one that has the least to prove; with none untried, any goal as before. */
export function proofGoals(pool: readonly GoalRow[]): GoalRow[] {
  const asks = (g: GoalRow): number => g.contract?.core?.length ?? Infinity;
  const untried = pool.filter(g => !g.attempts && !g.cls && !g.failureHistory?.length && !g.resumedFrom && !g.splitTried && !g.childNext && !g.replacement && !g.promotion && !g.cuts?.length);
  const least = Math.min(...untried.map(asks));
  return untried.length ? untried.filter(g => asks(g) === least) : [...pool];
}

export function waitingCells(l: Ledger, policy: FleetConductorPolicy): number {
  return Object.values(l.goals).filter(g => g.status === 'verified' && !g.askRunId && !repairKey(g, policy)).length;
}

/** The conductor's own count from its last place tick: goals only a machine would free (`placeable`), and the repairs among them.
 *  null = no fresh count, so the caller counts the ledger. */
export function placeableGoals(dir: string, now: Date, maxAgeMin: number): { waiting: number; repairs: number } | null {
  try {
    const row = JSON.parse(readFileSync(join(dir, 'place-stuck.json'), 'utf8')) as { at?: string; placeable?: number; placeableRepairs?: number };
    const age = (+now - Date.parse(row.at ?? '')) / 60_000;
    if (!(age >= 0 && age <= maxAgeMin) || !Number.isSafeInteger(row.placeable) || row.placeable! < 0) return null;
    const repairs = Number.isSafeInteger(row.placeableRepairs) ? Math.min(row.placeable!, Math.max(0, row.placeableRepairs!)) : 0;
    return { waiting: row.placeable! - repairs, repairs };
  } catch { return null; }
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
