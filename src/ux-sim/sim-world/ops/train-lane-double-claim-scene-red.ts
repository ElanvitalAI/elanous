// Re-run the original regression in this cell's isolated universe. The original scene
// uses a single clock for the in-flight claim and orphan reconciliation, and checks
// both the held claim and independent unclaimed work through the real entrypoints.
import { simWorldScenarios as original } from '../supervisors/train-lane-double-claim.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TRAIN-LANE-DOUBLE-CLAIM-SCENE-RED',
  title: 'Train lane skips graph-claimed work',
  async run(ctx) {
    return original[0]!.run(ctx);
  },
}];
