import assert from 'node:assert/strict';
import { conditionRest } from '../../../kit/fleet-conductor/harvest-outcomes.js';
import type { GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { simWorldScenarios as splitScenes } from '../desktop/terminals-split-simply-rest-u1-rest-u1.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-MAIN-2D7FBFCFCF1B7CF0A8C9-REST-REMAINING',
  title: 'Split terminals remain working and duplicate condition answers stay unmeasured',
  async run(ctx) {
    const goal = { contract: { core: [{ id: 'C1', claim: 'split terminals work' }] } } as Pick<GoalRow, 'contract'>;
    const answer = 'DONE_CONDITION C1 proven observed';
    assert.equal(conditionRest(goal, answer), null);
    assert.equal(conditionRest(goal, `${answer}\n${answer}`), 'REST: REMAINING — C1: split terminals work (not-measured: duplicate answers)');
    assert.equal(conditionRest(goal, 'DONE_CONDITION C2 proven observed'), 'REST: REMAINING — C1: split terminals work (not-measured: no valid answer)');
    assert.equal(conditionRest(goal, 'DONE_CONDITION C1 unknown observed'), 'REST: REMAINING — C1: split terminals work (not-measured: no valid answer)');

    const events: { name: string; data: unknown }[] = [];
    const result = await splitScenes[0]!.run({ ...ctx, recorder: { ...ctx.recorder, event(name, data) {
      events.push({ name, data });
      ctx.recorder.event(name, data);
    } } });
    if (!result.ok) return result;
    assert.equal(events.filter(event => event.name === 'desktop.split.u1').length, 4);
    assert.deepEqual(events.filter(event => event.name === 'desktop.split.server-shells').map(event => event.data), [
      { count: 2, output: 'SHELL_731_OK' }, { count: 2, output: 'SHELL_731_OK' },
      { count: 2, output: 'SHELL_731_OK' }, { count: 2, output: 'SHELL_731_OK' },
    ]);
    ctx.recorder.event('fu-main-2d7fb', { duplicateAnswers: 'not-measured', syntheticLayouts: 4, serverBackedShells: 4 });
    return { ok: true };
  },
}];
