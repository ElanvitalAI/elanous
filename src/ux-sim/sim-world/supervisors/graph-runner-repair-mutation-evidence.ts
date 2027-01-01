// CORE-FINDINGS-GRAPH-RUNNER-2-5: run the integrated repair checks through their registered scene.
import { simWorldScenarios as integrated } from './core-findings-graph-runner-2.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GRAPH-RUNNER-REPAIR-MUTATION-EVIDENCE',
  title: 'Each integrated repair check detects its removed fix',
  async run(ctx) {
    return integrated[0]!.run({ ...ctx, scenarioId: 'CORE-FINDINGS-GRAPH-RUNNER-2' });
  },
}];
