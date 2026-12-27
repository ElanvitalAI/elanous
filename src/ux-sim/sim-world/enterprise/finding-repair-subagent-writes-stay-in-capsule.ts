import { simWorldScenarios as original } from './subagent-writes-stay-in-capsule.js';
import type { SimWorldScenario } from '../types.js';

// Run the same batch and driver, including the worktree and setup-error probes.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  ...original[0]!,
  id: 'FINDING-REPAIR-SUBAGENT-WRITES-STAY-IN-CAPSULE',
}];
