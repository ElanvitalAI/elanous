import type { SimWorldScenario } from '../types.js';
import { simWorldScenarios as doorScenarios } from './judge-door-before-fresh.js';

// Reuse the existing scene: it enters runTick, checks the held door and the
// independently signable cell, and records a real cell-specific read failure.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CAUSE-ELSEWHERE-088F96CDC4',
  title: 'Door precheck preserves signable cells and cell-specific failures',
  async run(ctx) {
    return doorScenarios[0]!.run(ctx);
  },
}];
