import assert from 'node:assert/strict';
import { takeRepair, type RepairWrite } from '../../../kit/fleet-conductor/external-goal.js';
import { pickMissionBrain, mergeCapsuleSpread } from '../../../kit/fleet-conductor/failed-goal-brain.js';
import type { SimWorldScenario } from '../types.js';
import { simWorldScenarios as boundaries } from './FAILED-GOAL-NEXT-BRAIN.js';

const id = 'REBUILD-PR-51972-PROOF';
const refusal = 'refused review: missing proof';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id, title: 'The same refusal after a completed repair goes to another brain',
  async run(ctx) {
    const row = { id: 'LAND-REPAIR-51', version: 'sim', kind: 'land-repair', world: 'ops', priority: 'P0', title: 'repair', done: '', route: 'goal' as const, why: '', status: 'routed', attempts: 0, at: '2026-12-22T00:00:00Z', triedHosts: [], ownPrRefused: refusal, repairHead: 'abcdef1' };
    const write: RepairWrite = { op: 'repair', at: '2026-12-22T01:00:00Z', id: row.id, by: 'desk', pr: 51, head: 'abcdef2', prefix: 'LAND-REPAIR-', row };
    const run = (old: Record<string, unknown>, next = write) => {
      const goals: Parameters<typeof takeRepair>[0] = { [row.id]: { ...row, status: 'done', repairBrain: 'agy', ...old } };
      assert.equal(takeRepair(goals, next).at, 'written');
      return goals[row.id]!;
    };
    const repeated = run({ triedBrains: ['codex'] });
    assert.deepEqual(repeated.triedBrains, ['codex', 'agy']);
    const ask = (avoid?: readonly string[]) => avoid?.includes('agy') ? { provider: 'claude' } : { provider: 'agy' };
    assert.deepEqual(pickMissionBrain(repeated, [], ask), { provider: 'claude' });
    assert.deepEqual(mergeCapsuleSpread(undefined, [repeated])?.busy, ['codex', 'agy']);
    assert.equal(run({ ownPrRefused: 'refused review: another finding' }).triedBrains, undefined);
    assert.equal(run({ ownPrRefused: undefined }).triedBrains, undefined);
    assert.equal(run({ repairBrain: undefined }).triedBrains, undefined);
    assert.equal(run({ status: 'failed' }).triedBrains, undefined);
    assert.deepEqual(await boundaries[0]!.run(ctx), { ok: true });
    return { ok: true };
  },
}];
