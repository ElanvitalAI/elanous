import type { SimWorldScenario } from '../types.js';
import { simWorldScenarios as receiptScenarios } from './EVERY-LAUNCH-HAS-A-SUPPLY-RECEIPT.js';

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-64727-PROOF',
  title: 'Fleet launches preserve supply receipts',
  run: ctx => receiptScenarios[0]!.run(ctx),
}];
