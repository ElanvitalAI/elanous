import type { SimWorldScenario } from '../types.js';
import { simWorldScenarios as handBack } from './urgent-not-boarded.js';
import { simWorldScenarios as priority } from './urgent-rides-first.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PROMISE-KEPT-URGENT-PR-RIDES-FIRST',
  title: 'Urgent review wait returns to the hand',
  async run(ctx) {
    const hand = await handBack[0]!.run(ctx);
    if (!hand.ok) return hand;
    return priority[0]!.run(ctx);
  },
}];
