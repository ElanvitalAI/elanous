import { join } from 'node:path';
import { simWorldScenarios as ops } from '../ops/brd-brain.js';
import { simWorldScenarios as supervisors } from './BRD-BRAIN.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-6B81C360D19E8F397F0E-PROOF',
  title: 'BRD brain scenes honor the mandatory supply floor and retain brain checks',
  async run(ctx) {
    for (const [name, scenario] of [['ops', ops[0]!], ['supervisors', supervisors[0]!]] as const) {
      const result = await scenario.run({ ...ctx, universeRoot: join(ctx.universeRoot, name) });
      ctx.recorder.event('brd-brain-proof', { name, ok: result.ok });
      if (!result.ok) return simWorldFailure(`${name}: ${result.diff}`, 'BRD brain scene regression');
    }
    return { ok: true };
  },
}];
