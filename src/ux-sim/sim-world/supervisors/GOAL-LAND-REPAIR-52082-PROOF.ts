import { simWorldScenarios as milestoneScenarios } from './FLEET-MILESTONE-JUDGED-BY-CONDUCTOR.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: SimWorldScenario[] = [{
  ...milestoneScenarios[0]!,
  id: 'GOAL-LAND-REPAIR-52082-PROOF',
  title: 'A corrupt conductor ledger cannot turn yield into zero',
}];
