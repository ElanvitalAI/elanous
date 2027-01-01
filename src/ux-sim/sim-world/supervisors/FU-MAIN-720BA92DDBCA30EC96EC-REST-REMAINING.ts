import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { conditionRest } from '../../../kit/fleet-conductor/harvest-outcomes.js';
import type { GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-MAIN-720BA92DDBCA30EC96EC-REST-REMAINING',
  title: 'An unmeasured git diff holds the rail and duplicate answers are not evidence',
  async run(ctx) {
    // Run the original real-door regression, not a reconstruction of its fixture.
    const run = spawnSync(process.execPath, ['test', 'src/ux-sim/sim-world/supervisors/GOAL-RAIL-DECIDED-MAIN-STUCK-PROOF.test.ts', '-t', 'C2 E2 dormant writer · git diff'], { encoding: 'utf8', timeout: 120_000 });
    const output = (run.stdout ?? '') + (run.stderr ?? '');
    assert.equal(run.error, undefined, String(run.error));
    assert.equal(run.status, 0, output);
    assert.match(output, /\b1 pass\b/u);
    assert.match(output, /\b0 fail\b/u);

    const goal = { contract: { core: [{ id: 'C1', claim: 'the dormant writer refuses an unmeasured git diff' }] } } as Pick<GoalRow, 'contract'>;
    const answer = 'DONE_CONDITION C1 proven observed';
    assert.equal(conditionRest(goal, answer), null);
    assert.equal(conditionRest(goal, `${answer}\n${answer}`), 'REST: REMAINING — C1: the dormant writer refuses an unmeasured git diff (not-measured: duplicate answers)');
    assert.equal(conditionRest(goal, ''), null); // Legacy summaries without condition lines are not assessed here.
    assert.equal(conditionRest(goal, 'DONE_CONDITION C2 proven observed'), 'REST: REMAINING — C1: the dormant writer refuses an unmeasured git diff (not-measured: no valid answer)');
    ctx.recorder.event('rail-diff-and-condition-evidence', { regression: 'passed', duplicateAnswers: 'not-measured' });
    return { ok: true };
  },
}];
