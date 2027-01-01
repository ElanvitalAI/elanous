import { simWorldScenarios as composed } from './scene-author-fe0327b493422b9e62e0050b-rest-open.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-63472-PROOF',
  title: 'Both diagnostic measurements and the existing scene remain usable',
  async run(ctx) {
    const result = await composed[0]!.run(ctx);
    if (!result.ok) return simWorldFailure('Composed scene failed', JSON.stringify(result));
    return { ok: true };
  },
}];
