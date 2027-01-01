import { runMacrophageBreach } from '../../elan-sim/scenes/macrophage/breach-no-action.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-SWEEP-MACROPHAGE-BREACH-NO-ACTION',
  title: 'MACROPHAGE explains repeated breached ticks',
  async run(ctx) {
    const error = await runMacrophageBreach(ctx.universeRoot);
    return error ? simWorldFailure(error) : { ok: true };
  },
}];
