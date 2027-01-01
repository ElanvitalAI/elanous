import { simWorldScenarios as laterRepair } from './JUDGE-FINDING-LATER-REPAIR.js';
import type { SimWorldScenario } from '../types.js';

// Exercise the existing live-judge scene, including recorded-maker and eligibility checks.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  ...laterRepair[0]!,
  id: 'GOAL-LAND-REPAIR-61753-PROOF',
  title: 'The judge finds a repair maker in mission records',
}];
