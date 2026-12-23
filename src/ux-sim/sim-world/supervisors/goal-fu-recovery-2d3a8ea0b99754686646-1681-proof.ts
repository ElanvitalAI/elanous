// Exercise the real repair launch and push guard, including a moving main and stale head.
import { simWorldScenarios as repair } from './GOAL-FLEET-PROPOSAL-WRONG-BASE-PROOF.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  ...repair[0]!,
  id: 'GOAL-FU-RECOVERY-2D3A8EA0B99754686646-1681-PROOF',
  title: 'Repair diff remains valid when main advances',
}];
