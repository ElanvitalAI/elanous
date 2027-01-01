// The repair is proved by the existing real door, runner, and refusal journey.
import { simWorldScenarios as drinkScenarios } from './helper-drink-door-projection.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-64496-PROOF',
  title: 'Open drinks through the current device door',
  run: (ctx) => drinkScenarios[0]!.run(ctx),
}];
