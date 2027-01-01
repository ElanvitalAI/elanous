import { simWorldScenarios as original } from './case-repair-8f82dc19-5343-1-rest-w1.js';
import type { SimWorldScenario } from '../types.js';

// Run the existing W1 scene in full: it checks reason/checkpoint pairing,
// continuation limits, and compatibility with cuts recorded before reasons.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REBUILD-PR-61553-PROOF',
  title: 'Saved cut reasons and continuation boundaries',
  async run(ctx) {
    const scene = original.find(s => s.id === 'CASE-REPAIR-8F82DC19-5343-1-REST-W1');
    if (!scene) throw new Error('W1 boundary scene is missing');
    return scene.run(ctx);
  },
}];
