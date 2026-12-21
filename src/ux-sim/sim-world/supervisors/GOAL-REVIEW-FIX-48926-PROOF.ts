import { simWorldScenarios as replay } from './pregate-same-head-reuse.js';
import { simWorldScenarios as placement } from './GOAL-PREGATE-HOSTS-LIST-TO-LEDGER-PROOF.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-REVIEW-FIX-48926-PROOF',
  title: 'Empty placement blocks fresh work while completed receipts remain available',
  async run(ctx) {
    const admission = await placement[0].run(ctx);
    if (!admission.ok) return admission;
    return replay[0].run(ctx);
  },
}];
