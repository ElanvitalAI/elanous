import { expect, test } from 'bun:test';
import { loadSimWorldPack, SIM_WORLD_PACK_ROOT } from '../kernel.js';

test('supervisors registers the dispatch split without its one-off landing repair', () => {
  const { scenarios } = loadSimWorldPack('supervisors', SIM_WORLD_PACK_ROOT);
  const ids = scenarios.map(scene => scene.id);
  expect(ids).toContain('HOT-FILE-SPLIT-SCALE-DISPATCH-3147D3');
  expect(ids).not.toContain('GOAL-LAND-REPAIR-46324-PROOF');
});
