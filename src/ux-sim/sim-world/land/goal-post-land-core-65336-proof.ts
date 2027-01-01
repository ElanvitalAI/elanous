// Exercise the existing post-land scene in this scene's isolated synthetic universe.
import assert from 'node:assert/strict';
import { simWorldScenarios as existingScenes } from './goal-post-land-core-62173-proof.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-POST-LAND-CORE-65336-PROOF',
  title: 'Policies copy succeeds in the post-land scene',
  async run(ctx) {
    const original = existingScenes.find(scene => scene.id === 'GOAL-POST-LAND-CORE-62173-PROOF');
    assert.ok(original, 'the existing post-land scene must be registered');
    const result = await original.run(ctx);
    assert.equal(result.ok, true, 'the original post-land scene must succeed in a fresh universe');
    return { ok: true };
  },
}];
