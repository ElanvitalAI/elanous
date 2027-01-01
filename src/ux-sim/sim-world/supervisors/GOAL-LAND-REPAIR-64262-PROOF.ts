import assert from 'node:assert/strict';
import { dispatchWorkTogether } from '../../../skills/tools/work-together.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-64262-PROOF',
  title: 'A costly decision offers the measured times before launching',
  async run(ctx) {
    let launches = 0;
    const args = { way: 'group-chat', question: 'Move office after 99 minutes?', sides: ['move', 'stay'], why: 'costly-decision', decision: { sides: ['move', 'stay'], undo: 'hard', harm: 'costly' } };
    const context = { surface: 'chat' as const, agentDepth: 0, agentCwd: ctx.universeRoot };
    const outside = { async launch() { launches++; return { ok: true, output: 'Answer' }; } };
    const results = await Promise.all([dispatchWorkTogether(args, context, outside), dispatchWorkTogether(args, context, outside)]);
    for (const result of results) {
      assert.equal(result.ok, true);
      assert.equal('started' in result && result.started, false);
      assert.equal('offered' in result && result.offered, true);
      assert.equal('way' in result && result.way, 'group-chat');
      assert.equal('question' in result && result.question, 'Move office after 99 minutes?');
      assert.deepEqual('minutes' in result && result.minutes, { alone: 1, way: 19 });
      assert.deepEqual('choices' in result && result.choices, [
        { name: 'Answer alone · about 1 min', why: 'One model answers.' },
        { name: 'Debate · about 19 min', why: 'Discuss the competing sides.' },
      ]);
    }
    assert.equal(launches, 0);
    return { ok: true };
  },
}];
