import { simWorldScenarios as subscriptionScenarios } from '../fleet/six-ways-different-subscriptions-at-one-table.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-62947-PROOF',
  title: 'Collaboration preserves distinct subscription answers through the real member path',
  run: ctx => subscriptionScenarios[0]!.run(ctx),
}];
