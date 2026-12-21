import assert from 'node:assert/strict';
import { join } from 'node:path';
import { simWorldScenarios as dispatch } from '../ops/spot-batch-ready-live-dispatch-proof.js';
import type { SimWorldScenario } from '../types.js';
import { repairWorld } from './FLEET-BATCH-PR-REPAIR-NO-COMMIT.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SPOT-BATCH-READY-LIVE-DISPATCH-PROOF-PROOF',
  title: 'Prepared spot dispatch completes and agy repair launches respect PR state',
  async run(ctx) {
    // Replay #48539 including checkout preparation, CLI receipt and isolated provider boots.
    const result = await dispatch[0]!.run(ctx);
    if (!result.ok) return result;
    const world = repairWorld(join(ctx.universeRoot, 'repairs'), [1, 2], { ELANOUS_LLM_MODEL: 'agy:fixture' });
    world.states.set(1, 'CLOSED');
    await assert.rejects(world.spawn(1, 'repair'), { message: 'repair target #1 is CLOSED — nothing to repair' });
    assert.equal(world.starts, 0);
    world.states.set(2, 'OPEN');
    const open = await world.spawn(2, 'repair');
    const model = world.gateEnv().ELANOUS_LLM_MODEL;
    ctx.recorder.event('batch.repair', { starts: world.starts, model, state: open.state });
    assert.equal(world.starts, 1);
    assert.equal(model, 'agy:fixture');
    assert.equal(open.state, 'done');
    assert.match(open.last, /^CHILD_RESULT LAND-REPAIR-2 pr=2 head=/);
    assert.ok(world.has(world.remoteHead(2), 'GOAL-REPAIR-2-CORE-PROOF.ts'));
    return { ok: true };
  },
}];
