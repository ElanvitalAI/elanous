import { simWorldScenarios as proof } from './GOAL-FAIL-STRUCT-40DF513603014A32EEE9-2089-PROOF.js';
import { type SimWorldScenario } from '../types.js';

// Run the landed proof itself so every current and future check remains pinned.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PROMISE-KEPT-FAIL-STRUCT-40DF513603014A32EEE9-2089-REST-E1',
  title: 'Device shortage proof remains green',
  async run(ctx) {
    const outcome = await proof[0]!.run(ctx);
    if (outcome.ok !== true) return outcome;
    ctx.recorder.event('landed-proof', { passed: true });
    return { ok: true };
  },
}];
