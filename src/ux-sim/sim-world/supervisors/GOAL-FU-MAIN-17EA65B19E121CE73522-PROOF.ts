import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-17EA65B19E121CE73522-PROOF',
  title: 'The recorded ledger compaction scene passes in both engines',
  async run(ctx) {
    const result = await runSimWorlds({
      worldId: 'supervisors', only: 'CORE-FINDINGS-RESOURCE-LEDGER-REST-C2',
      stateRoot: join(ctx.universeRoot, 'ledger-proof'), runId: 'ledger-proof',
      engine: 'both', seed: ctx.seed, expectBaseFile: null, isolate: 'inline',
    });
    const observed = result.scenarios.map(row => [row.engine, row.verdict, row.diffFirstLine]);
    if (JSON.stringify(observed) !== JSON.stringify([['legacy', 'pass', null], ['graph', 'pass', null]]))
      return simWorldFailure('The recorded ledger scene did not pass in both engines', JSON.stringify(observed));
    ctx.recorder.event('ledger.scene.verified', { engines: ['legacy', 'graph'] });
    return { ok: true };
  },
}];
