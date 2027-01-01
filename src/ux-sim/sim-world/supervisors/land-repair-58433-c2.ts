import assert from 'node:assert/strict';
import { simWorldScenarios as mergeScenes } from './land-repair-58433-merge-both-sides.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAND-REPAIR-58433-C2',
  title: 'Fleet canary merge contract',
  async run(ctx) {
    const scene = mergeScenes[0];
    assert.ok(scene);
    assert.equal(scene.id, 'LAND-REPAIR-58433-MERGE-BOTH-SIDES');
    const result = await scene.run(ctx);
    assert.deepEqual(result, { ok: true });
    return { ok: true };
  },
}];
