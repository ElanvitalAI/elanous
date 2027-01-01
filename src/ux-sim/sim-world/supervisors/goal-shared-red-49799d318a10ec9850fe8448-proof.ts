import { replayDelegateRecovery } from './goal-elan-gap-judge-butler-01a155674f8a7caa-proof.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SHARED-RED-49799D318A10EC9850FE8448-PROOF',
  title: 'Supervisor recovery preserves unrelated PR changes',
  async run(ctx) {
    try {
      // The reported regression was seed 3, independent of the outer run seed.
      await replayDelegateRecovery({ ...ctx, seed: 3 });
      return { ok: true };
    } catch (error) {
      return { ok: false, diff: error instanceof Error ? error.stack ?? error.message : String(error) };
    }
  },
}];
