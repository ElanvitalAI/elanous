import { strict as assert } from 'node:assert';
import { join } from 'node:path';
import { matrixRows, promotionBlocked, promotionProof, runMatrixRow } from '../fleet/subagent-verb-ladder-matrix.js';
import { ladderScene } from '../fleet/capsule-isolation-ladder.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

// Rebuild PR #49913 on the current capsule fixture. The unbound production
// promotion receipt remains explicitly blocked, not a synthetic success.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REBUILD-PR-49913-PROOF', title: 'Verb ladder matrix through pool and capsule boundaries',
  async run(ctx) {
    for (const row of matrixRows) {
      const result: SimWorldScenarioOutcome & { readonly reason?: string } = await runMatrixRow(ctx, row);
      assert.equal(result.ok, !row.red, `${row.id}: ${JSON.stringify(result)}`);
      if (row.red) assert.equal(result.reason, 'verb isolation mismatch');
    }
    for (const name of ['mixed', 'concurrent', 'missing-values', 'unknown', 'verb-risk'] as const) {
      const result = await ladderScene(join(ctx.universeRoot, `boundary-${name}`), name);
      assert.equal(result.ok, true, `${name}: ${JSON.stringify(result)}`);
    }
    const blocked = await promotionProof();
    assert.equal(blocked.ok, false);
    assert.equal(blocked.reason, promotionBlocked);
    ctx.recorder.event('promotion-receipt-blocked', { reason: promotionBlocked });
    return { ok: true };
  },
}];
