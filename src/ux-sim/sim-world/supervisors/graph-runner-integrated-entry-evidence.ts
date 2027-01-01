// CORE-FINDINGS-GRAPH-RUNNER-2-4: run the registered integrated parent scenario.
import { simWorldScenarios as parent } from './core-findings-graph-runner-2.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GRAPH-RUNNER-INTEGRATED-ENTRY-EVIDENCE',
  title: 'Integrated scene checks all three shipped repairs',
  async run(ctx) {
    return parent[0]!.run({ ...ctx, scenarioId: 'CORE-FINDINGS-GRAPH-RUNNER-2' });
  },
}];
