import assert from 'node:assert/strict';
import { join } from 'node:path';
import { run } from '../fleet/GOAL-CUT-BODY-GOES-ON-PROOF.js';
import type { SimWorldScenario } from '../types.js';

const TOOLS = 'incomplete blocked · tool budget spent · turns 40';
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CASE-REPAIR-8F82DC19-5343-1-REST-W3',
  title: 'A missing or unreadable end does not invent a cut cause',
  async run(ctx) {
    for (const [name, end] of [['missing', null], ['unreadable', { unreadable: '{broken output' }]] as const) {
      const result = await run(join(ctx.universeRoot, name), [TOOLS, end, TOOLS]);
      ctx.recorder.event('repair-report', { name, why: result.goal.why, bodies: result.bodies.length, repairs: result.repairs });
      assert.equal(result.bodies.length, 3);
      assert.equal(result.repairs, 1);
      assert.match(result.goal.why, /cut 3 times, needs a repair: tool limit .* · unknown .* · tool limit/);
      assert.doesNotMatch(result.goal.why, /body died/);
    }
    return { ok: true };
  },
}];
