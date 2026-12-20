import { heteroScenarioMatrix } from '../ops/hetero-scenarios-sa-sk.js';
import type { SimWorldScenario } from '../types.js';
import { runRegistryRestart } from './worker-registry.js';

export { simWorldDevices } from '../ops/hetero-scenarios-sa-sk.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-HOT-FILE-SPLIT-WORKER-UNIFY-768D93-PROOF',
  title: 'Read the separate §5-U matrix and replay worker supervision across child exit and restart',
  devices: heteroScenarioMatrix.devices,
  async run(ctx) {
    const matrix = await heteroScenarioMatrix.run(ctx);
    if (!matrix.ok) return matrix;
    return runRegistryRestart(ctx);
  },
}];
