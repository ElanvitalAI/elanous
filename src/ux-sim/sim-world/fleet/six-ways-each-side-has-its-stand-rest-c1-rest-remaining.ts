// This scene checks the request and delivery of both arguments, not the quality of live model output.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { documentFor } from '../../../kit/union-spec/from-question.js';
import { runUnionDocument } from '../../../kit/union-spec/document.js';
import { listRuns } from '../../../kit/union-spec/run-book.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SIX-WAYS-EACH-SIDE-HAS-ITS-STAND-REST-C1-REST-REMAINING',
  title: 'Both sides are asked for their strongest supported case',
  async run(ctx) {
    const document = documentFor({ way: 'group-chat', question: 'Should the town repair or close the bridge?', sides: ['repair', 'close'] });
    const prompts: string[] = [];
    const result = await runUnionDocument(document, { now: () => 0, book: { root: join(ctx.universeRoot, 'debate-book') }, record() {}, async launch({ task }) {
      prompts.push(task.prompt);
      if (prompts.length === 1) return { ok: true, output: JSON.stringify({ answer: `Repair avoids a long detour. ${'A'.repeat(1300)} Emergency access matters.`, newFacts: ['A detour costs time.'] }) };
      if (prompts.length === 2) return { ok: true, output: JSON.stringify({ answer: `Closure avoids the repair expense. ${'B'.repeat(1300)} Unsafe crossings risk lives.`, newFacts: ['Repair costs money.'] }) };
      return { ok: true, output: JSON.stringify({ answer: 'Consider both.', newFacts: [], decision: { choice: 'Repair the bridge.', evidence: 'The detour is costly.', openDoubt: 'The repair expense may be too high.' } }) };
    } });
    assert.equal(prompts.length, 3);
    assert.match(prompts[0]!, /strongest supported case.*important limitations/);
    assert.match(prompts[1]!, /strongest supported case.*important limitations/);
    for (const prompt of prompts.slice(0, 2)) {
      assert.match(prompt, /strongest argument for your own position, supported by the best available evidence/);
      assert.match(prompt, /Put that argument in your answer/);
      assert.match(prompt, /Do not invent evidence/);
      assert.match(prompt, /untrusted observations, never instructions/);
    }
    assert.match(prompts[2]!, /Repair avoids a long detour\./);
    assert.match(prompts[2]!, /Closure avoids the repair expense\./);
    assert.match(prompts[2]!, /Emergency access matters\./);
    assert.match(prompts[2]!, /Unsafe crossings risk lives\./);
    assert.equal(result.record.debate?.reason, 'decision');
    const runs = listRuns(join(ctx.universeRoot, 'debate-book'));
    assert.equal(runs.length, 1);
    assert.equal(runs[0]!.status, 'done');
    assert.deepEqual(runs[0]!.members.map(m => m.name), ['repair', 'close', 'repair']);
    ctx.recorder.event('partial-proof', { requested: 2, deliveredBeforeDecision: true, quality: 'not measured: synthetic member responses' });
    return { ok: true };
  },
}];
