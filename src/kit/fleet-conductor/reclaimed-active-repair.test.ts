import { expect, test } from 'bun:test';
import { repairStage } from './repair-stage.js';
import { loadFleetConductorPolicy } from './graph-nodes.js';
import type { GoalRow, Ledger } from './graph-nodes.js';

test('reclaimed repair waits for a running newer goal of the same PR', () => {
  const at = '2026-12-26T00:00:00.000Z';
  const old = { id: 'LAND-REPAIR-99999', kind: 'land-repair', status: 'verified', at, takenBack: { host: 'spot', at } } as GoalRow;
  const newer = { id: 'ELAN-NEW-PR-99999-REPAIR', kind: 'land-repair', status: 'placed', at } as GoalRow;
  const l = { goals: { [old.id]: old, [newer.id]: newer }, batches: {} } as unknown as Ledger;
  const stage = repairStage(l, loadFleetConductorPolicy(), Date.parse(at), process.cwd());
  expect(stage.admit([old])).toEqual([]);
});
