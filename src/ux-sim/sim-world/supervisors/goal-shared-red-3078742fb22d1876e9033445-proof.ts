import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { simWorldScenarios as landScenes } from './GOAL-LAND-REPAIR-62173-PROOF.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SHARED-RED-3078742FB22D1876E9033445-PROOF',
  title: 'Child state provenance through the real scene',
  async run(ctx) {
    const unrelated = join(ctx.universeRoot, 'unrelated-pull-request.txt');
    writeFileSync(unrelated, 'unrelated pull request change\n');
    const scene = landScenes.find(item => item.id === 'GOAL-LAND-REPAIR-62173-PROOF');
    assert.ok(scene, 'LAND-REPAIR-62173 scene exists');
    const result = await scene.run(ctx);
    assert.equal(result.ok, true, 'LAND-REPAIR-62173 real scene passes child provenance checks');
    assert.equal(readFileSync(unrelated, 'utf8'), 'unrelated pull request change\n', 'unrelated pull request change remains intact');
    return { ok: true };
  },
}];
