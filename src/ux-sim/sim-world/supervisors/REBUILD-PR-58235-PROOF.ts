import { simWorldScenarios as lightChecks } from '../land/light-check-counts-main-copies-once.js';
import type { SimWorldScenario } from '../types.js';

// Exercise the landed implementation, including sequential and concurrent workers,
// damaged entries, and recovery after a killed cache publisher.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REBUILD-PR-58235-PROOF',
  title: 'Light checks reuse the main scan',
  async run(ctx) {
    return lightChecks[0]!.run(ctx);
  },
}];
