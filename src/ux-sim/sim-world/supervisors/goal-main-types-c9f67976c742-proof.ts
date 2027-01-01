import assert from 'node:assert/strict';
import { simWorldScenarios as comparisonScenarios } from '../fleet/six-ways-compared-with-one-alone.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-C9F67976C742-PROOF',
  title: 'Comparison stream parameters retain their provider types',
  async run(ctx) {
    const comparison = comparisonScenarios.find(scene => scene.id === 'SIX-WAYS-COMPARED-WITH-ONE-ALONE');
    assert.ok(comparison, 'the real comparison scene must exist');
    const result = await comparison.run(ctx);
    assert.equal(result.ok, true, 'the comparison path and both recorded TS7006 checks must pass');
    return { ok: true as const };
  },
}];
