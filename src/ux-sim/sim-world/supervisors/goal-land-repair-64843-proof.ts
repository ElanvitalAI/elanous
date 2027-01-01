import { simWorldScenarios as repairScenarios } from './goal-case-repair-5eba6202-18699-1-proof.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = repairScenarios.map(scenario => ({
  ...scenario,
  id: 'GOAL-LAND-REPAIR-64843-PROOF',
}));
