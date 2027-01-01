// The existing large-diff regression exercises the standalone repair hook and its ENOBUFS cut.
import { simWorldScenarios as largeDiff } from './goal-fu-recovery-c1b98e826bbbefead8c1-21620-proof.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-5768E02B6D931C3D6725-22069-PROOF',
  title: 'Large repair diffs do not overflow',
  run: (ctx) => largeDiff[0]!.run(ctx),
}];
