import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { conditionRest } from '../../../kit/fleet-conductor/harvest-outcomes.js';
import type { GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import type { SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const testFile = 'src/ux-sim/sim-world/supervisors/goal-capacity-refusal-escalate-proof.sim.test.ts';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-MAIN-04C10AE5A1BEBB2CC0FC-REST-REMAINING',
  title: 'Capacity refusal proof remains green and duplicate answers remain unmeasured',
  async run(ctx) {
    const goal = { contract: { core: [{ id: 'C1', claim: 'capacity refusal proof remains green' }] } } as Pick<GoalRow, 'contract'>;
    assert.equal(conditionRest(goal, 'DONE_CONDITION C1 proven observed'), null);
    assert.equal(conditionRest(goal, 'DONE_CONDITION C1 proven observed\nDONE_CONDITION C1 proven observed'),
      'REST: REMAINING — C1: capacity refusal proof remains green (not-measured: duplicate answers)');
    assert.equal(conditionRest(goal, 'DONE_CONDITION C2 proven observed'),
      'REST: REMAINING — C1: capacity refusal proof remains green (not-measured: no valid answer)');

    const child = spawnSync(process.execPath, ['test', testFile], { cwd: repo, encoding: 'utf8', timeout: 120_000 });
    const output = `${child.stdout ?? ''}\n${child.stderr ?? ''}`;
    ctx.recorder.event('capacity-refusal-regression', { status: child.status, signal: child.signal, output });
    assert.equal(child.error, undefined, child.error?.message);
    assert.equal(child.signal, null, output);
    assert.equal(child.status, 0, output);
    assert.match(output, /^\s*6 pass\s*$/m);
    assert.match(output, /^\s*0 fail\s*$/m);
    assert.doesNotMatch(output, /^\s*[1-9]\d* skip\b/m);
    return { ok: true };
  },
}];
