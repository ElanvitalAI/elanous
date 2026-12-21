import type { StageId, StageTable } from '../stage-capacity/index.js';

export const shareKey = 'fleet-conductor.yaml#mix.stage_share';
const stages = ['impl', 'review', 'repair', 'cheap-check', 'cleanup', 'judge-evidence'] as const;
type Stage = typeof stages[number];
export type StageShare = Record<Stage, number>;

export function readShare(raw: unknown): StageShare | undefined {
  if (!raw || typeof raw !== 'object') return;
  const share = raw as StageShare;
  if (!stages.every(k => Number.isFinite(share[k]) && share[k] >= 0 && share[k] <= 1)) return;
  if (Math.abs(stages.reduce((sum,k) => sum + share[k], 0) - 1) <= Number.EPSILON * stages.length) return share;
}

// Compare queues in units of each stage's piled line. Give the front
// additional weight proportional to demand, so a cleared queue gets none.
export function fleetShare(table: StageTable): StageShare {
  const demand = (id: StageId, amount?: number) => {
    const row = table.stages.find(r => r.id === id);
    const queue = amount ?? row?.queue ?? 0;
    const units = Math.max(0, queue) / Math.max(1, row?.queueNeed ?? 1);
    return units * (1 + Number(table.verdict.front === id) + (row?.pressureShare ?? 0));
  };
  const reds = table.aux.pregate_reds_per_hour;
  const weights: StageShare = {
    impl: demand('impl'), review: demand('review'),
    repair: demand('pregate', typeof reds === 'number' ? reds : 0),
    'cheap-check': demand('pregate'), cleanup: demand('train'),
    'judge-evidence': demand('judge'),
  };
  const total = stages.reduce((sum,k) => sum + weights[k], 0);
  if (!total) weights.impl = 1;
  else for (const k of stages) weights[k] /= total;
  return weights;
}

function stage(kind: string): Stage {
  switch (kind) {
    case 'land-repair': case 'main-red': case 'repair': return 'repair';
    case 'sim-scene': case 'judge-evidence': return 'judge-evidence';
    case 'review': case 'cheap-check': case 'cleanup': return kind;
    default: return 'impl';
  }
}

// Smooth weighted round robin within priority bands. Redistribute absent
// lanes immediately, then drain zero-weight work in original order.
export function stageOrder<T>(items: T[], share: StageShare | undefined,
  kind: (item: T) => string, band: (item: T) => string): T[] {
  if (!share) return items;
  const result: T[] = [];
  for (let start = 0; start < items.length;) {
    const key = band(items[start]!);
    let end = start;
    const lanes = new Map<Stage, { rows: T[]; next: number; credit: number }>();
    const fallback: T[] = [];
    while (end < items.length && band(items[end]!) === key) {
      const item = items[end++]!, k = stage(kind(item));
      if (!share[k]) { fallback.push(item); continue; }
      if (!lanes.has(k)) lanes.set(k, { rows: [], next: 0, credit: 0 });
      lanes.get(k)!.rows.push(item);
    }
    while (lanes.size) {
      let best: Stage | undefined, sum = 0;
      for (const [k, lane] of lanes) {
        sum += share[k];
        lane.credit += share[k];
        if (!best || lane.credit > lanes.get(best)!.credit) best = k;
      }
      const lane = lanes.get(best!)!;
      result.push(lane.rows[lane.next++]!);
      lane.credit -= sum;
      if (lane.next === lane.rows.length) lanes.delete(best!);
    }
    result.push(...fallback);
    start = end;
  }
  return result;
}
