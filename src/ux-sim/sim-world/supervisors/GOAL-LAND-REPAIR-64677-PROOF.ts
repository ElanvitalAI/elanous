import { simWorldScenarios as osLock } from '../hands/GOAL-HQ-LEASE-ASK-OSLOCK-PROOF.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-64677-PROOF',
  title: 'Remote hand lock serializes expired-cache re-asks',
  run: osLock[0]!.run,
}];
