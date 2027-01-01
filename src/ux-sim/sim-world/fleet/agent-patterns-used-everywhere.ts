// Shared contract evidence: the same document door is used by the CLI/chat-shaped caller and weave.
import assert from 'node:assert/strict';
import { parseUnionSpec } from '../../../kit/union-spec/schema.js';
import { runPattern, type PatternRecord } from '../../../kit/union-spec/run.js';
import { runUnionDocument } from '../../../kit/union-spec/document.js';
import type { SimWorldScenario } from '../types.js';
import { startShippedUnion } from '../../../kit/union-spec/weave.js';
import { loadBodyPickPolicy } from '../../../worker/body-picker.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'AGENT-PATTERNS-USED-EVERYWHERE', title: 'Cancelled pattern members stop and are recorded',
  async run(ctx) {
    const sharedDocument = `apiVersion: elanous/v1\nkind: Union\nmetadata: { name: shared-door }\nspec:\n  goal: deliver\n  bodies: { maker: { needs: { verbs: [make] } } }\n  topology: { pattern: sequential, stages: [{ name: make, body: maker }] }\n  budgets: { wall: 1m, gbHours: 1, members: 1, pace: { maxShare: 1 } }\n  failure: { retry: 0, ladderUp: 0 }`;
    const starts: string[] = [];
    const shared = await runUnionDocument(sharedDocument, { now: () => 0, record() {}, async launch({ task }) { starts.push(task.taskId); return { ok: true, output: 'same result' }; } });
    assert.equal(JSON.stringify(shared.record.output), JSON.stringify({ make: 'same result' }));
    assert.deepEqual(shared.plan, { pattern: 'sequential', reason: 'The steps have a fixed order.' });
    for (const topology of [
      { pattern: 'handoff', agents: [{ name: 'a', body: 'maker', scope: 'work' }], first: 'a', maxHandoffs: 1 },
      { pattern: 'generator-verifier', make: { body: 'maker' }, verify: { body: 'checker', checks: ['tests'] }, maxRounds: 1 },
    ]) {
      const spec = parseUnionSpec(JSON.stringify({ apiVersion: 'elanous/v1', kind: 'Union', metadata: { name: 'cancel' }, spec: {
        goal: 'deliver', bodies: { maker: { needs: { verbs: ['make'] } }, checker: { needs: { verbs: ['verify'] } } }, topology,
      } }));
      assert.ok(!Array.isArray(spec));
      const controller = new AbortController();
      let stopped = false, calls = 0;
      const records: PatternRecord[] = [];
      const result = await runPattern(spec, { now: () => 0, signal: controller.signal, record: r => { records.push(r); },
        async launch(_request, signal) {
          calls++;
          signal?.addEventListener('abort', () => { stopped = true; }, { once: true });
          controller.abort();
          return new Promise(() => {});
        },
      });
      assert.equal(calls, 1);
      assert.equal(stopped, true);
      assert.equal(result.endReason, 'cancelled');
      assert.equal(result.attempts[0]?.result, 'cancelled');
      assert.equal(records.length, 1);
      assert.equal(records[0]?.endReason, 'cancelled');
    }
    const topologies = [
      { pattern: 'sequential', stages: [{ name: 'make', body: 'maker' }] },
      { pattern: 'orchestrator-workers', map: { body: 'maker', over: { items: ['a'] }, maxShards: 1 }, reduce: { strategy: 'concat' } },
      { pattern: 'handoff', agents: [{ name: 'a', body: 'maker', scope: 'work' }], first: 'a', maxHandoffs: 1 },
      { pattern: 'generator-verifier', make: { body: 'maker' }, verify: { body: 'checker', checks: ['tests'] }, maxRounds: 1 },
      { pattern: 'group-chat', members: [{ name: 'a', body: 'maker' }, { name: 'b', body: 'checker' }], chair: 'a', maxTurns: 3, decide: 'consensus' },
      { pattern: 'blackboard', tasks: ['a'], workers: [{ name: 'a', body: 'maker' }], claimFor: '1m' },
    ];
    for (const topology of topologies) {
      const spec = parseUnionSpec(JSON.stringify({ apiVersion: 'elanous/v1', kind: 'Union', metadata: { name: 'weave-test' }, spec: {
        goal: 'deliver', bodies: { maker: { needs: { verbs: ['make'] } }, checker: { needs: { verbs: ['verify'] } } }, topology, failure: { retry: 0 },
      } }));
      assert.ok(!Array.isArray(spec));
      const launches: string[] = [];
      const state = await startShippedUnion(spec, `${ctx.universeRoot}/${topology.pattern}`, {
        manifest: () => [], policy: loadBodyPickPolicy(), ledger: () => [], now: () => 0, picked() {}, async release() {},
        async launch() { throw new Error('Unexpected picker'); },
        async launchPool(_pool, task) {
          launches.push(task.taskId);
          if (topology.pattern === 'handoff') return { ok: true, output: '{"done":"ok","open":"","result":"finished"}' };
          if (topology.pattern === 'generator-verifier') return { ok: true, output: launches.length === 1 ? 'finished' : '{"pass":true}' };
          if (topology.pattern === 'group-chat') return { ok: true, output: '{"answer":"finished","newFacts":["decision evidence"],"decision":{"choice":"finished","evidence":"decision evidence","openDoubt":"none"}}' };
          if (topology.pattern === 'blackboard') return { ok: true, output: '{"answer":"finished","shared":[]}' };
          return { ok: true, output: 'finished' };
        },
      }, { check: async () => ({ status: 'passed', evidence: 'exit 0' }) });
      assert.deepEqual(state.path, ['run', 'done'], topology.pattern);
      assert.ok(launches.length > 0, topology.pattern);
      if (topology.pattern === 'sequential') {
        assert.ok(JSON.stringify(state.nodes).includes('finished'), 'weave must retain the member result');
      }
    }
    ctx.recorder.event('member-cancellation', { seed: ctx.seed });
    return { ok: true };
  },
}];
