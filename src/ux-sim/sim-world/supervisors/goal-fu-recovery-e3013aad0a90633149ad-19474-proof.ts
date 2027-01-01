import type { SimWorldScenario } from '../types.js';
import { simWorldScenarios as repairScenarios } from './GOAL-FU-RECOVERY-0B2BFE6C993AC47D3E5B-200-PROOF.js';

// Reuse the full real-hook and conductor proof, including this incident's literal diagnostic.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-E3013AAD0A90633149AD-19474-PROOF',
  title: 'Recorded repair ancestry refusal is classified for recovery',
  async run(ctx) {
    return repairScenarios[0]!.run(ctx);
  },
}];
