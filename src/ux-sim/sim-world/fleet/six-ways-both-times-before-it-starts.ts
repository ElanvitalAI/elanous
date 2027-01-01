import assert from 'node:assert/strict';
import { dispatchWorkTogether } from '../../../skills/tools/work-together.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SIX-WAYS-BOTH-TIMES-BEFORE-IT-STARTS', title: 'A decision shows both times before it starts',
  async run(ctx) {
    let launches = 0;
    const result = await dispatchWorkTogether({ way: 'group-chat', question: 'Move office?', sides: ['move', 'stay'], why: 'costly-decision', decision: { sides: ['move', 'stay'], undo: 'hard', harm: 'costly' } },
      { surface: 'chat', agentDepth: 0, agentCwd: ctx.universeRoot }, { async launch() { launches++; return { ok: true, output: 'Answer' }; } });
    assert.equal(launches, 0, `expected no launch before choice; observed ${launches}`);
    assert.equal('offered' in result && result.offered, true, `expected an offer; observed ${JSON.stringify(result)}`);
    assert.deepEqual('choices' in result ? result.choices : undefined, [
      { name: 'Answer alone · about 1 min', why: 'One model answers.' },
      { name: 'Debate · about 19 min', why: 'Discuss the competing sides.' },
    ], `expected timed choices 1 and 19 minutes; observed ${JSON.stringify(result)}`);
    return { ok: true };
  },
}];
