import { runChain } from '../fleet/capsule-e2e-chain.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FLEET-E2E-INTEGRATION-SCENE-PROOF', title: 'Fleet capsules reach harvest or stop at the first failed boundary',
  async run(ctx) {
    await runChain(ctx.universeRoot, (name, reason) => ctx.recorder.event(name, { reason }));
    return { ok: true };
  },
}];
