import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-65570-PROOF',
  title: 'Nexus reconnect and app rollback coexist',
  async run(ctx) {
    for (const id of ['STOP-ENDS-THE-ANSWER-AT-THE-SERVICE', 'GOAL-STOP-ENDS-THE-ANSWER-AT-THE-SERVICE-PROOF', 'GOAL-APP-PAGE-GOES-BACK-AND-SAYS-WHAT-RUNS-PROOF', 'NEXUS-GROW-PRESERVES-EXISTING-FOLDERS']) {
      const result = await runSimWorlds({
        stateRoot: join(ctx.universeRoot, id), runId: 'nexus-proof', worldId: 'nexus',
        only: id, seed: 1, engine: 'legacy', isolate: 'inline', expectBaseFile: null,
      });
      if (!result.ok || result.scenarios.length !== 1 || result.scenarios[0]?.scenario !== id || result.scenarios[0]?.actual !== 'pass') {
        return simWorldFailure(`${id} did not pass: ${JSON.stringify(result.scenarios)}`);
      }
      ctx.recorder.event('nexus.repair.scenario', { id, actual: result.scenarios[0].actual });
    }
    return { ok: true };
  },
}];
