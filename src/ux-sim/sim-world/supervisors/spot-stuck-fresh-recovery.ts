// Partial proof: real recovery with synthetic relay and lease, plus the earlier relay regressions.
import { simWorldScenarios as fresh } from './spot-stuck-think-no-answer-dd0e44-rest-w2-rest-u1.js';
import { simWorldScenarios as diagnostic } from './spot-stuck-think-no-answer-dd0e44-rest-w2-rest-e1.js';
import { simWorldScenarios as original } from './goal-spot-stuck-think-no-answer-dd0e44-proof.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SPOT-STUCK-FRESH-RECOVERY',
  title: 'Fresh recovery completes without prohibited setup',
  async run(ctx) {
    ctx.readProduct('src/res-graphs/machine-recovery.ts');
    const recovery = await fresh[0]!.run(ctx);
    if (!recovery.ok) return recovery;
    const relay = await diagnostic[0]!.run(ctx);
    if (!relay.ok) return relay;
    return original[0]!.run(ctx);
  },
}];
