// The supervisor proof exercises the real capsule launch and arrival elaboration.
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { simWorldScenarios as repairScenes } from '../supervisors/GOAL-GOAL-ELAB-REPAIR-FIXED-LAYER-PROOF.js';
import { bootProof } from '../supervisors/GOAL-FLEET-REPAIR-NO-COMMIT-PROOF.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-ELAB-REPAIR-FIXED-LAYER',
  title: 'Repair capsule guidance and proof obligations stay in the fixed layer',
  async run(ctx) {
    const result = await repairScenes[0]!.run(ctx);
    assert.deepEqual(result, { ok: true });
    const routes = bootProof(mkdtempSync(join(ctx.universeRoot, 'routes-')));
    for (const route of [routes.test, routes.testDir, routes.sim, routes.uxSim, routes.explicit, routes.forced]) {
      assert.equal(route.provider, 'test-fake-llm');
      assert.equal(route.requests, 0);
    }
    assert.equal(routes.agy.provider, 'acp:agy');
    assert.equal(routes.agy.asked, true);
    ctx.recorder.event('repair-provider-pinning', { isolated: 'fake', agy: 'acp:agy' });
    return { ok: true };
  },
}];
