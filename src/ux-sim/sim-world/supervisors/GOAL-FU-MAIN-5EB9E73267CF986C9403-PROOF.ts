import { join } from 'node:path';
import { sampleTick, simWorldScenarios as original } from './GOAL-STAGE-CAPACITY-HANDS-TARGET-2259-PROOF.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-5EB9E73267CF986C9403-PROOF',
  title: 'Staffing tracks failed author reviews and measured output',
  async run(ctx) {
    // Exercise the repaired regression itself as well as independently checking its persisted outputs.
    const regression = await original[0]!.run({ ...ctx, universeRoot: join(ctx.universeRoot, 'regression') });
    const actual = [[0, 60], [2, 60], [2, 30]].map(([cards, submits], index) => {
      const table = sampleTick(join(ctx.universeRoot, `case-${index}`), cards!, submits!, false, true);
      const hands = table.stages.find(stage => stage.id === 'hands');
      const request = table.requests.find(item => item.stage === 'hands');
      return {
        target: hands?.target, demand: table.aux.hands_demand, failure: table.aux.review_failure_rate,
        rework: table.aux.review_rework_rate, output: table.aux.hand_submits_per_hour,
        below: hands?.below, request: request ? [request.to, request.kind] : null,
      };
    });
    const expected = [
      { target: 10, demand: 10, failure: 0.5, rework: 0, output: 1, below: false, request: null },
      { target: 12, demand: 14, failure: 0.5, rework: 0.25, output: 1, below: false, request: ['GUARDIAN', 'resource'] },
      { target: 12, demand: 27, failure: 0.5, rework: 0.25, output: 0.5, below: false, request: ['GUARDIAN', 'resource'] },
    ];
    ctx.recorder.event('staffing-regression', { regression, actual, expected });
    return regression.ok && JSON.stringify(actual) === JSON.stringify(expected)
      ? { ok: true }
      : { ok: false, reason: 'staffing regression or persisted output differs', diff: JSON.stringify({ regression, actual, expected }) };
  },
}];
