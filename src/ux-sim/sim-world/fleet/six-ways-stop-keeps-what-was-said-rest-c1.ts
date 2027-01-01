// Real Union document and schedulers; member bodies and measurements are the only fakes.
import assert from 'node:assert/strict';
import { runUnionDocument } from '../../../kit/union-spec/document.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const ways = [
  { pattern: 'sequential', stages: [{ name: 'first', body: 'maker' }, { name: 'second', body: 'checker' }, { name: 'third', body: 'maker' }] },
  { pattern: 'orchestrator-workers', map: { body: 'maker', over: { items: ['a', 'b', 'c'] }, shardSize: 1, maxShards: 3 }, reduce: { strategy: 'concat' } },
  { pattern: 'handoff', agents: [{ name: 'alice', body: 'maker', scope: 'first' }, { name: 'bob', body: 'checker', scope: 'second' }, { name: 'carol', body: 'maker', scope: 'third' }], first: 'alice', maxHandoffs: 3 },
  { pattern: 'generator-verifier', make: { body: 'maker' }, verify: { body: 'checker', checks: ['tests'] }, maxRounds: 2 },
  { pattern: 'group-chat', members: [{ name: 'alice', body: 'maker' }, { name: 'bob', body: 'checker' }, { name: 'carol', body: 'maker' }], chair: 'alice', maxTurns: 4, decide: 'evidence' },
  { pattern: 'blackboard', tasks: ['first', 'second', 'third'], workers: [{ name: 'alice', body: 'maker' }, { name: 'bob', body: 'checker' }, { name: 'carol', body: 'maker' }], claimFor: '1s' },
];
export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'SIX-WAYS-STOP-KEEPS-WHAT-WAS-SAID-REST-C1', title: 'Stopped runs keep completed member words', async run(ctx) {
  try {
    for (const topology of ways) {
      const controller = new AbortController(); let launched = 0, ended = 0, stopped = 0;
      const concurrent = topology.pattern === 'orchestrator-workers' || topology.pattern === 'blackboard';
      const pending: (() => void)[] = [];
      const document = JSON.stringify({ apiVersion: 'elanous/v1', kind: 'Union', metadata: { name: 'stop' }, spec: {
        goal: 'Compare findings', bodies: { maker: { needs: { verbs: ['make'] } }, checker: { needs: { verbs: ['verify'] } } }, topology, failure: { retry: 0 },
      } });
      const words = ['first completed words', 'second completed words'];
      const output = (n: number) => topology.pattern === 'handoff'
        ? JSON.stringify({ done: words[n - 1], open: `part ${n + 1}`, to: n === 1 ? 'bob' : 'carol', refusal: 'outside scope' })
        : topology.pattern === 'group-chat' ? JSON.stringify({ answer: words[n - 1], newFacts: [`fact ${n}`] })
        : topology.pattern === 'blackboard' ? JSON.stringify({ answer: words[n - 1], shared: [] })
        : topology.pattern === 'generator-verifier' && n === 2 ? '{"pass":false,"check":"goal","evidence":"second completed words"}' : words[n - 1]!;
      const result = await runUnionDocument(document, { now: Date.now, signal: controller.signal, record() {}, async check() { return { status: 'passed', evidence: 'measured' }; }, async launch(_request, signal) {
        const n = ++launched;
        if (n <= 2) {
          // On fan-out, finish both in the same turn, before aborting the remaining body.
          if (concurrent) await new Promise<void>(resolve => { pending.push(resolve); if (pending.length === 2) for (const release of pending) release(); });
          ended++; return { ok: true, output: output(n) };
        }
        return await new Promise(resolve => {
          signal?.addEventListener('abort', () => { stopped++; ended++; resolve({ ok: true, output: 'late words must not survive' }); }, { once: true });
          setTimeout(() => controller.abort(), 30);
        });
      } });
      assert.equal(result.record.endReason, 'cancelled', topology.pattern);
      for (const n of [1, 2]) assert.ok(result.final?.answer.includes(output(n)), `${topology.pattern}: missing complete member output ${n}: ${JSON.stringify(result.final)}`);
      assert.ok(!result.final?.answer.includes('late words must not survive'), `${topology.pattern}: kept late output`);
      assert.equal(launched, 3, `${topology.pattern}: member count`);
      assert.equal(ended, 3, `${topology.pattern}: all members ended`);
      assert.equal(stopped, 1, `${topology.pattern}: active member stopped`);
      assert.deepEqual(result.final?.open, ['The run was cancelled before completion.']);
      ctx.recorder.event('stopped-way', { pattern: topology.pattern, concurrent });
    }
    return { ok: true as const };
  } catch (error) { return simWorldFailure(`Six-way stop: ${String(error)}`, 'six-way stop failed'); }
} }];
