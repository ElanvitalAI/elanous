import { opsNumber } from '../ops-values/reader.js';
import type { GoalRow, Ledger } from './graph-nodes.js';
import type { FleetConductorPolicy } from './index.js';
import { repairKey } from './spot-proof.js';

// The conductor lock covers selection and launch. Rebuild occupancy from its
// durable batches, including live goals replaced by a new head in the queue.
export function repairStage(l: Ledger, policy: FleetConductorPolicy, now: number, root: string) {
  const key = (g: GoalRow) => repairKey(g, policy);
  const active = new Set<string>();
  for (const b of Object.values(l.batches)) {
    if (b.state !== 'placed' || b.adopted?.endedAt) continue;
    for (const id of b.goals) {
      const pr = repairKey({ id, kind: b.goalKinds?.[id] ?? '' }, policy);
      if (pr) active.add(pr);
    }
  }
  for (const g of Object.values(l.goals)) {
    const pr = key(g);
    if (pr && (g.status === 'placed' || g.status === 'ship')) active.add(pr);
  }
  const pending = new Set<string>();
  let oldestMin = 0;
  for (const g of Object.values(l.goals)) {
    const pr = key(g);
    if (!pr || g.status !== 'verified' || active.has(pr)) continue;
    pending.add(pr);
    const age = (now - Date.parse(g.at)) / 60_000;
    if (Number.isFinite(age)) oldestMin = Math.max(oldestMin, Math.floor(age));
  }
  const depth = pending.size;
  const value = (name: string) => opsNumber('repair-stage.yaml#' + name, root);
  const kMax = value('k_max');
  const target = Math.min(kMax, depth + active.size, Math.max(value('batch_floor'),
    Math.ceil((depth + active.size) / value('prs_per_slot')) + Math.floor(oldestMin / value('age_step_min'))));
  const requested = Math.max(0, target - active.size);
  const row = { depth, oldestMin, kMax, active: active.size, requested, leased: 0 };
  // Draw again after a refusal. Only successful launches spend the tick's share.
  function admit(pool: GoalRow[]) {
    const seen = new Set<string>();
    return pool.filter(g => {
      const pr = key(g);
      if (!pr) return true;
      if (active.has(pr) || seen.has(pr) || seen.size + row.leased >= requested) return false;
      seen.add(pr);
      return true;
    });
  }
  function reserve(goals: GoalRow[]) {
    for (const g of goals) {
      const pr = key(g);
      if (pr) { active.add(pr); row.leased++; }
    }
  }
  return { row, admit, reserve, key };
}
