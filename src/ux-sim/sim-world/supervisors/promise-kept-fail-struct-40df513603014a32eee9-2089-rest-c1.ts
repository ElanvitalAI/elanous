import { simWorldScenarios as recorded } from './GOAL-FAIL-STRUCT-40DF513603014A32EEE9-2089-PROOF.js';
import { simWorldScenarios as fleet } from './GOAL-REVIEW-LEAD-ELASTIC-FLEET-PROOF.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PROMISE-KEPT-FAIL-STRUCT-40DF513603014A32EEE9-2089-REST-C1',
  title: 'Browser device evidence remains outside fleet repair',
  async run(ctx) {
    // The landed browser-device lane produces real open topics; replay two judge ticks.
    const replay = await recorded[0]!.run(ctx);
    if (!replay.ok) return simWorldFailure('recorded browser replay failed', JSON.stringify(replay));
    // Pin the existing review and judge dispatch, capacity handoff, and scale-in path too.
    const existing = await fleet[0]!.run(ctx);
    if (!existing.ok) return simWorldFailure('existing fleet behavior failed', JSON.stringify(existing));
    return { ok: true };
  },
}];
