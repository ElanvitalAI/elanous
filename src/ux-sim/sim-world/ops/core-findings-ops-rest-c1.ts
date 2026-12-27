// CORE-FINDINGS-OPS-REST-C1 — partial evidence: exercise the existing retry scene and fail closed on unknown device outcomes.
import { simWorldScenarios as rolloutScenes } from './office-rollout-retry-from-stage.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CORE-FINDINGS-OPS-REST-C1',
  title: 'Unknown office device outcomes do not create successful stage receipts',
  async run(ctx) {
    return rolloutScenes[0]!.run(ctx);
  },
}];
