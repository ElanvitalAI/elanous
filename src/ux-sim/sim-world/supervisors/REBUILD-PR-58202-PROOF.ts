import { simWorldScenarios as landScenarios } from '../land/light-check-counts-main-copies-once.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REBUILD-PR-58202-PROOF',
  title: 'Light checks count main copies once, including cache recovery boundaries',
  async run(ctx) {
    const scenario = landScenarios.find(({ id }) => id === 'LIGHT-CHECK-COUNTS-MAIN-COPIES-ONCE');
    if (!scenario) return { ok: false, diff: 'Original light-check scenario is missing' };
    return scenario.run(ctx);
  },
}];
