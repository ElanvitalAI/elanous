import { opsNumber } from '../ops-values/reader.js';
import type { GoalRow, Ledger } from './graph-nodes.js';
import type { FleetConductorPolicy } from './index.js';
import { repairKey } from './spot-proof.js';

export const reclaimedWork = (g: Pick<GoalRow, 'takenBack'>): boolean => !!g.takenBack;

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
  const row: { depth: number; oldestMin: number; kMax: number; active: number; requested: number; leased: number; lent?: number } = { depth, oldestMin, kMax, active: active.size, requested, leased: 0 };
  const lendMax = value('lend_max');
  let lent = false;
  // Draw again after a refusal. Only successful launches spend the tick's share.
  function admit(pool: GoalRow[]) {
    const seen = new Set<string>();
    let share = 0;
    return pool.filter(g => {
      const pr = key(g);
      if (!pr) return true;
      if (active.has(pr) || seen.has(pr)) return false;
      if (reclaimedWork(g)) { seen.add(pr); return true; }
      if (share + row.leased >= requested + (lent ? lendMax : 0)) return false;
      seen.add(pr); share++;
      return true;
    });
  }
  function reserve(goals: GoalRow[]) {
    for (const g of goals) {
      const pr = key(g);
      if (pr && reclaimedWork(g)) { active.add(pr); continue; }
      if (pr) { active.add(pr); row.leased++; if (row.leased > requested) row.lent = (row.lent ?? 0) + 1; }
    }
  }
  /** A share is for sharing (12-23 07:57Z: 214 repairs stood behind it while hosts had seats). A host that found nothing to do in the queue
   *  opens the rest of the tick to repairs; they stay at the end of the queue, so other work still goes first wherever it fits. The next
   *  tick counts what runs, so the share is back as soon as there is something to share with. False = it is open already. */
  function lend(open = true): boolean { const was = lent; lent = open && lendMax > 0; return was !== lent; }
  /** The tick's repairs, spread through the queue at `share` (the part a batch leaves them, 1 − mix.feature_share). `requested` was only
   *  a ceiling: a repair is large and off the roster, so 184 of them stood behind every small cell and 18 ticks leased one (12-22). */
  function spread(queue: GoalRow[], share: number, urgent: (g: GoalRow) => boolean): GoalRow[] {
    const later = queue.filter(g => !urgent(g)), rest = later.filter(g => !key(g));
    const wait = admit(later.filter(g => key(g))), mine = new Set(wait);
    const out = queue.filter(urgent);
    for (let credit = 0; wait.length || rest.length;) {
      credit += share;
      if (wait.length && (credit >= 1 || !rest.length)) { out.push(wait.shift()!); credit -= 1; }
      else out.push(rest.shift()!);
    }
    return [...out, ...later.filter(g => key(g) && !mine.has(g))];   // over the tick's share: not placed now
  }
  const activeReclaimed = (g: GoalRow): boolean => reclaimedWork(g) && !!key(g) && active.has(key(g)!);
  return { row, admit, reserve, key, spread, lend, activeReclaimed };
}
