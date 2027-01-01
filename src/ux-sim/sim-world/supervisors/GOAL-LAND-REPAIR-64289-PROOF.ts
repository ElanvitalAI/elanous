import assert from 'node:assert/strict';
import { resolveGraphUnit } from '../../../self-implement/graph-unit-resolver.js';
import { simWorldScenarios as weaveScenarios } from '../graph/SIX-WAYS-A-WEAVE-CAN-CALL-THEM.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-64289-PROOF',
  title: 'A weave executes a Union while the shipped unit boundary stays enforced',
  async run(ctx) {
    // Main's resolver supplies a schema-pinned unit and refuses invalid boundary versions.
    const unit = resolveGraphUnit('union:group-chat@^1', ctx.universeRoot);
    const again = resolveGraphUnit('union:group-chat@^1', ctx.universeRoot);
    assert.equal(unit.template.graphId, 'union-unit-group-chat');
    assert.equal(unit.hash, again.hash);
    assert.deepEqual(unit.template.unit?.exits, ['done', 'open', 'failed']);
    assert.throws(() => resolveGraphUnit('union:group-chat@^2', ctx.universeRoot), /union unit refused/);
    assert.throws(() => resolveGraphUnit('union:unknown@^1', ctx.universeRoot), /union unit refused/);

    // The existing scene enters through runGraph, faking the outside member dispatch only.
    const result = await weaveScenarios[0]!.run(ctx);
    assert.deepEqual(result, { ok: true });
    ctx.recorder.event('union.repair.proved', { unit: unit.template.graphId });
    return { ok: true };
  },
}];
