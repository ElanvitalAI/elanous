import { observeServeFence } from '../supervisors/train-serve-fence.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TRAIN-SERVE-FENCE',
  title: 'The old HQ finishes its train and leaves the queue intact after handoff',
  async run(ctx) {
    const { started, finished, queue, events } = await observeServeFence(ctx.universeRoot);
    const denial = events.find(row =>
      row.event === 'train.serve-fenced' &&
      row.run === false &&
      row.holder === 'successor' &&
      row.generation === 2 &&
      row.reason === 'not-holder'
    );
    const observed = { started, finished, queue, denial };
    ctx.recorder.event('train.serve-fence', observed);
    return started.length === 1 && started[0] === 1 &&
      finished.length === 1 && finished[0] === 1 &&
      queue === '2|waiting\n' && denial
      ? { ok: true }
      : { ok: false, reason: 'departure-fence', diff: JSON.stringify(observed) };
  },
}];
