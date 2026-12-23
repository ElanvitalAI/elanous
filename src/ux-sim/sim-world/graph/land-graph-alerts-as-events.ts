import { alertProof } from '../supervisors/GOAL-LAND-GRAPH-ALERTS-AS-EVENTS-PROOF.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { ...alertProof, id: 'LAND-GRAPH-ALERTS-AS-EVENTS' },
];
