// Reuse the real repair-hook regression, including its ENOBUFS cut and fail-closed checks.
import { simWorldScenarios as repairProof } from './goal-fu-recovery-c1b98e826bbbefead8c1-21620-proof.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  ...repairProof[0]!,
  id: 'GOAL-FU-RECOVERY-748AC6A7A252EB8624DE-21909-PROOF',
  title: 'A repair survives an oversized Git diff',
}];
