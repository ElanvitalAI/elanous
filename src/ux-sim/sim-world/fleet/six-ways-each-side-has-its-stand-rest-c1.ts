import assert from 'node:assert/strict';
import { parseUnionSpec } from '../../../kit/union-spec/schema.js';
import { runPattern } from '../../../kit/union-spec/run.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SIX-WAYS-EACH-SIDE-HAS-ITS-STAND-REST-C1',
  title: 'Both sides reach the chair before a decision',
  async run(ctx) {
    try {
      const spec = parseUnionSpec(JSON.stringify({ apiVersion: 'elanous/v1', kind: 'Union', metadata: { name: 'opposing-stands' }, spec: {
        goal: 'Choose between a fast release and a cautious release',
        bodies: { fast: { needs: { verbs: ['make'] } }, cautious: { needs: { verbs: ['verify'] } } },
        topology: { pattern: 'group-chat', members: [{ name: 'Release now', body: 'fast' }, { name: 'Wait for testing', body: 'cautious' }], chair: 'Release now', maxTurns: 3, decide: 'evidence' },
      } }));
      assert.ok(!Array.isArray(spec));
      const prompts: string[] = [];
      const result = await runPattern(spec, { now: () => 0, record() {}, async launch({ task }) {
        prompts.push(task.prompt);
        if (prompts.length === 1) return { ok: true, output: JSON.stringify({ answer: 'Release now: customers get the security fix sooner', newFacts: ['unpatched customers face risk'], decision: { choice: 'premature', evidence: 'risk', openDoubt: 'delay' } }) };
        if (prompts.length === 2) return { ok: true, output: JSON.stringify({ answer: 'Wait: testing avoids a widespread outage', newFacts: ['a regression could affect all customers'] }) };
        return { ok: true, output: JSON.stringify({ answer: 'Choose cautious release', newFacts: [], decision: { choice: 'Test before release', evidence: 'avoid outage', openDoubt: 'unpatched customers remain at risk' } }) };
      } });
      assert.equal(prompts.length, 3, 'premature chair decision must not stop the other member');
      assert.ok(prompts[0]!.includes('distinct position of member "Release now"'), 'first member receives its position');
      assert.ok(prompts[1]!.includes('distinct position of member "Wait for testing"'), 'second member receives its position');
      assert.ok(prompts[0]!.includes('Present the strongest argument for your own position, supported by the best available evidence.'), 'first member is asked for its strongest argument');
      assert.ok(prompts[1]!.includes('Present the strongest argument for your own position, supported by the best available evidence.'), 'second member is asked for its strongest argument');
      assert.ok(prompts[2]!.includes('Release now: customers get the security fix sooner'), 'chair sees the first side');
      assert.ok(prompts[2]!.includes('Wait: testing avoids a widespread outage'), 'chair sees the other side');
      assert.deepEqual(result.debate, { reason: 'decision', turns: 3, decision: { choice: 'Test before release', evidence: 'avoid outage', openDoubt: 'unpatched customers remain at risk' } });
      let emptyTurns = 0;
      const empty = await runPattern(spec, { now: () => 0, record() {}, async launch() {
        emptyTurns++;
        return { ok: true, output: JSON.stringify({ answer: emptyTurns === 1 ? 'Release now' : '  ', newFacts: ['fact'] }) };
      } });
      assert.equal(emptyTurns, 2, 'an empty second argument stops the debate');
      assert.equal(empty.endReason, 'failed');
      assert.equal(empty.debate?.stopReason, 'member gave an empty opening argument');
      assert.equal(empty.debate?.decision, undefined);
      ctx.recorder.event('both-sides-before-decision', { turns: prompts.length });
      return { ok: true };
    } catch (error) { return simWorldFailure(String(error), 'both sides must reach the chair before a decision'); }
  },
}];
