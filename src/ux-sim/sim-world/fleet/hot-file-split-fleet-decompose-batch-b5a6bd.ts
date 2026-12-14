import { fleetBatchCliSummary } from '../../../worker/fleet-batch-cli-summary.js';
import * as routing from '../../../worker/fleet-decompose-batch.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HOT-FILE-SPLIT-FLEET-DECOMPOSE-BATCH-B5A6BD',
  title: 'Batch routing and CLI summary keep their behavior after extraction',
  async run({ recorder }) {
    if ('fleetBatchCliSummary' in routing) return { ok: false, diff: 'Routing still exports CLI summary formatting' };

    const goals = [{ id: 'large', goal: 'Indivisible change' }, { id: 'broken', goal: 'Unavailable graph' }];
    const split = routing.decomposeBatchGoals(goals, async (goal) => {
      if (goal.id === 'broken') throw new Error('graph unavailable');
      return {
        goal: goal.id, terminal: 'indivisible', runId: '', path: [], size: null, plan: null,
        lanes: [], prs: {}, card: null, autopsy: null, summary: 'No valid split',
      };
    });
    const launch = await split.launch;
    const done = await split.done;
    const summary = fleetBatchCliSummary(goals.length, [{ workerId: 'capsule' }], 'batch complete', done.handled,
      done.outcomes.filter((outcome) => outcome.terminal === 'indivisible').map((outcome) => outcome.goal));
    const emptySummary = fleetBatchCliSummary([].length, [], null, [], []);
    const observed = {
      launchIds: launch.map((goal) => goal.id),
      handled: done.handled.map(({ id, state, summary }) => ({ id, state, summary })),
      summary,
      emptySummary,
    };
    const expected = {
      launchIds: ['large'],
      handled: [{ id: 'broken', state: 'failed', summary: 'decompose broken: walk threw — graph unavailable' }],
      summary: 'launched 1 of 2 · batch complete · indivisible → one capsule: large · decompose: broken needs-human',
      emptySummary: 'launched 0 of 0 · batch: no goal launched as is',
    };
    recorder.event('batch-decomposition', observed);
    return JSON.stringify(observed) === JSON.stringify(expected)
      ? { ok: true }
      : { ok: false, diff: JSON.stringify({ expected, observed }) };
  },
}];
