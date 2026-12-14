import { checkContractlessRefill } from '../dsp/supply-candidate-tier-widen.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SUPPLY-REFILL-ROWS-VIA-VERIFY',
  title: 'Supply refill pins a fallback contract and verifies the goal before enqueueing it',
  async run(ctx) {
    ctx.recorder.step('E1');
    const diff = await checkContractlessRefill(ctx.universeRoot);
    return diff ? { ok: false, diff } : { ok: true };
  },
}];
