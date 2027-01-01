import assert from 'node:assert/strict';
import { simWorldScenarios as memberScenes } from './child-harness-union-member.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REBUILD-PR-49984-PROOF',
  title: 'Child harness union members carry slices and receipts',
  async run(ctx) {
    for (const id of [
      'GOAL-CHILD-HARNESS-UNION-MEMBER-PROOF',
      'GOAL-CHILD-HARNESS-UNION-MEMBER-HOST-LOSS',
      'GOAL-CHILD-HARNESS-UNION-MEMBER-CANCEL-LATE-RECEIPT',
      'GOAL-CHILD-HARNESS-UNION-MEMBER-INVALID-LADDER',
    ]) {
      const scene = memberScenes.find(candidate => candidate.id === id);
      assert.ok(scene, `Missing boundary scene: ${id}`);
      const result = await scene.run(ctx);
      assert.equal(result.ok, true, `${id} must pass`);
    }
    return { ok: true };
  },
}];
