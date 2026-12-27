import { expect, test } from 'bun:test';
import { loadFleetConductorPolicy, type GoalRow, type Ledger } from './graph-nodes.js';
import { reclaimedWork, repairStage } from './repair-stage.js';

for (const seed of [1, 2]) test(`reclaimed repairs do not spend or need the repair share (seed ${seed})`, () => {
  const at = '2026-12-25T00:00:00.000Z';
  const goal = (id: string, takenBack = false) => ({ id, kind: 'land-repair', status: 'verified', at, ...(takenBack ? { takenBack: { host: 'spot', at } } : {}) }) as GoalRow;
  const repairs = Array.from({ length: 300 }, (_, n) => goal(`LAND-REPAIR-${n + 10000}`));
  const reclaimed = Array.from({ length: 4 }, (_, n) => goal(`LAND-REPAIR-${n + 90000}`, true));
  const all = seed === 1 ? [...repairs, ...reclaimed] : [...reclaimed, ...repairs.reverse()];
  const ledger = { goals: Object.fromEntries(all.map(g => [g.id, g])), batches: {} } as Ledger;
  const stage = repairStage(ledger, loadFleetConductorPolicy(), Date.parse(at) + 60_000, process.cwd());
  const admitted = stage.admit(repairs);
  stage.reserve(admitted);
  const leased = stage.row.leased;
  expect(stage.admit(reclaimed)).toEqual(reclaimed);
  stage.reserve(reclaimed);
  expect(stage.row.leased).toBe(leased);
  expect(reclaimed.every(reclaimedWork)).toBe(true);
  expect(reclaimedWork(repairs[0]!)).toBe(false);
});
