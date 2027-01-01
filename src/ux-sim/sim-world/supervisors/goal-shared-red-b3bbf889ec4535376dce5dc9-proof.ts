// Drive the repaired shared-red proof and the independent unrelated-PR proof in each engine.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { simWorldScenarios as shared } from '../fleet/one-failure-in-many-prs-is-repaired-once-rest-u1.js';
import { simWorldScenarios as unrelated } from '../fleet/one-failure-in-many-prs-is-repaired-once-rest-c1.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SHARED-RED-B3BBF889EC4535376DCE5DC9-PROOF',
  title: 'Shared failure rule and launch on both engines',
  async run(ctx) {
    assert.deepEqual(await shared[0]!.run({ ...ctx, universeRoot: join(ctx.universeRoot, 'shared') }), { ok: true }, 'C1/U1: shared rule and launch proof passes');
    assert.deepEqual(await unrelated[0]!.run({ ...ctx, universeRoot: join(ctx.universeRoot, 'unrelated') }), { ok: true }, 'E1: unrelated PR changes remain intact');
    return { ok: true };
  },
}];
