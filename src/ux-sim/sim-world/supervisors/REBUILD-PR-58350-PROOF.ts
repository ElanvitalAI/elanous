import { simWorldScenarios as hands } from '../green-grid/GREEN-HANDS-WORK.js';
import type { SimWorldScenario } from '../types.js';

// Reuse the full shipped hands scene, including its rewrite and ended-PR boundaries.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REBUILD-PR-58350-PROOF',
  title: 'Cell rewrites keep their promise and ended work is not rewritten',
  run: ctx => hands[0]!.run(ctx),
}];
