import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { dispatchWorkTogether } from '../../../skills/tools/work-together.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SIX-WAYS-A-DECISION-NEEDS-NO-FILES', title: 'Hard decisions can be offered a second view',
  async run(ctx) {
    const empty = join(ctx.universeRoot, 'empty'); mkdirSync(empty, { recursive: true });
    let launches = 0;
    const outside = { async launch() { launches++; return { ok: true, output: 'Answer' }; } };
    const context = { surface: 'chat', agentDepth: 0, agentCwd: empty } as const;
    const hard = { sides: ['move', 'stay'], undo: 'hard', harm: 'costly' };
    for (const way of ['group-chat', 'generator-verifier']) {
      const result = await dispatchWorkTogether({ way, question: 'Move office?', sides: ['move', 'stay'], checks: ['check'], why: 'costly-decision', decision: hard }, context, outside);
      assert.equal('offered' in result && result.offered, true, `expected ${way} offered; observed ${JSON.stringify(result)}`);
      assert.equal(launches, 0, `expected no launch without consent; observed ${launches}`);
    }
    for (const [decision, missing] of [
      [{ ...hard, harm: 'low' }, 'costly'],
      [{ ...hard, undo: 'easy' }, 'hard to undo'],
      [{ ...hard, sides: ['move'] }, 'sides'],
      [{ ...hard, sides: ['move', ' MOVE '] }, 'sides'],
      [undefined, 'sides'],
    ] as const) {
      const result = await dispatchWorkTogether({ way: 'generator-verifier', question: 'Decide?', checks: ['check'], why: 'costly-decision', decision }, context, outside);
      assert.equal('alone' in result && result.alone, true, `expected alone for ${missing}; observed ${JSON.stringify(result)}`);
      assert.ok('note' in result && result.note?.includes(missing), `expected reason ${missing}; observed ${JSON.stringify(result)}`);
    }
    assert.equal(launches, 0, `expected no launches for decisions lacking facts; observed ${launches}`);
    const dir = join(ctx.universeRoot, 'files'); mkdirSync(dir, { recursive: true });
    for (let i = 0; i < 47; i++) writeFileSync(join(dir, `${i}.txt`), 'x');
    for (const why of ['too-much-for-one', 'needed-soon']) {
      const result = await dispatchWorkTogether({ way: 'orchestrator-workers', question: 'Review?', parts: ['one', 'two'], why }, { ...context, agentCwd: dir }, outside);
      assert.equal('alone' in result && result.alone, true, `expected ${why} alone at 47 files; observed ${JSON.stringify(result)}`);
    }
    assert.equal(launches, 0, `expected no launches for 47-file work; observed ${launches}`);
    return { ok: true };
  },
}];
