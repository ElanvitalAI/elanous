import { simWorldScenarios as incidentScenarios } from './incident-text-follows-reading.js';
import type { SimWorldScenario } from '../types.js';

// The existing scenario drives the resident through tickAgent and checks the same-tick reminder.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  ...incidentScenarios[0]!,
  id: 'GOAL-LAND-REPAIR-55317-PROOF',
  title: 'A reminder follows the current incident reading',
}];
