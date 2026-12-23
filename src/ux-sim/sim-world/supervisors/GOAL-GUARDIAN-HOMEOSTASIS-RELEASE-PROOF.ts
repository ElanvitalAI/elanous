// GOAL-GUARDIAN-HOMEOSTASIS-RELEASE-PROOF — contract proof for GUARDIAN-HOMEOSTASIS-RELEASE.
import { runHomeostasisReleaseProof } from '../guardian/guardian-homeostasis-release.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-GUARDIAN-HOMEOSTASIS-RELEASE-PROOF',
    title: 'Homeostasis load, disk, and host-exclude holds auto-release on recovery with hold-release rows',
    run: runHomeostasisReleaseProof,
  },
];
