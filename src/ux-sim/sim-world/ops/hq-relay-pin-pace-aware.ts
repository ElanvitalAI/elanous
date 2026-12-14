import { simWorldScenarios as livePinScenarios } from '../land/GOAL-POST-LAND-CORE-45699-PROOF.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = livePinScenarios.map(scenario => ({
  ...scenario,
  id: 'HQ-RELAY-PIN-PACE-AWARE',
}));
