import { simWorldScenarios as hostEnv } from './GOAL-HOST-ENV-RETRY-OTHER-HOST-PROOF.js';
import type { SimWorldScenario } from '../types.js';

// The repair landed as #49492 (HOST-ENV-RETRY-OTHER-HOST): a host-specific
// pregate RED (PR #49885, green on minih, focused exit 1 on
// spot-aws-12220129-1ec494fc) is remeasured on another eligible host and
// never relaunched on the broken one. This cell contract re-exports that
// landed scene under the recovery id.
export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    ...hostEnv[0]!,
    id: 'GOAL-FU-RECOVERY-680D86E8EFA1CA9D71DC-341-PROOF',
    title: 'Prove a host-specific pregate RED is remeasured on another host',
  },
];
