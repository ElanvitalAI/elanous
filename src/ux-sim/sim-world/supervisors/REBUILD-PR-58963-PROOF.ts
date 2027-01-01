import assert from 'node:assert/strict';
import { simWorldScenarios as remainingScenarios } from './scene-looks-rail-asks-after-rollback-rest-remaining.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REBUILD-PR-58963-PROOF',
  title: 'Rail asks after rollback and delivered canary order',
  async run(ctx) {
    // Run the existing synthetic proof itself: it pins both rollback paths,
    // their error boundaries, and the delivered spot harvest order.
    const original = remainingScenarios.find(s => s.id === 'SCENE-LOOKS-RAIL-ASKS-AFTER-ROLLBACK-REST-REMAINING');
    assert.ok(original, 'remaining rollback scene must remain registered');
    assert.deepEqual(await original.run(ctx), { ok: true });
    return { ok: true };
  },
}];
