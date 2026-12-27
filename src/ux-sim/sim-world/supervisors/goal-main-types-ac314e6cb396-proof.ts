import { simWorldDevices, simWorldScenarios as existing } from './goal-main-types-ef9cd61fd5bb-proof.js';
import type { SimWorldScenario } from '../types.js';

export { simWorldDevices };

const proof = existing[0];
if (!proof) throw new Error('The five-fixture compiler proof is missing');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  ...proof,
  id: 'GOAL-MAIN-TYPES-AC314E6CB396-PROOF',
  title: 'Five scenario contexts retain required product reader',
  async run(ctx) {
    const result = await proof.run(ctx);
    if (result.ok !== true) return result;
    return { ok: true };
  },
}];
