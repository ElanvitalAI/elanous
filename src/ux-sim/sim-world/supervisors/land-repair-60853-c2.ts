import { simWorldScenarios as mergeReceipt } from './land-repair-60853-merge-receipt.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAND-REPAIR-60853-C2',
  title: 'The repaired merge receipt retains both parents',
  async run(ctx) {
    return mergeReceipt[0]!.run(ctx); // not-policy: the pack contains the single receipt scene
  },
}];
