import { runNextSoak } from '../../next-context-soak.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-ELN-OP-CONTEXT-LIFETIME-SOAK-PROOF',
  title: 'Four synthetic hours in one Next TUI session through Codex HTTP serialization',
  async run(ctx) {
    const { report, diff } = await runNextSoak(ctx.universeRoot, process.env.ELANOUS_SOAK_MUTATION === '1', ctx.seed);
    ctx.recorder.event('soak.requests', report);
    return diff ? simWorldFailure(diff) : { ok: true };
  },
}];
