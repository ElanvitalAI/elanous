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
