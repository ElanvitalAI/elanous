import assert from 'node:assert/strict';
import { runUnionDocument } from '../../../kit/union-spec/document.js';
import { parseUnionSpec } from '../../../kit/union-spec/schema.js';
import { startShippedUnion } from '../../../kit/union-spec/weave.js';
import { loadBodyPickPolicy } from '../../../worker/body-picker.js';
import type { SimWorldScenario } from '../types.js';

const documentFor = (topology: unknown) => JSON.stringify({ apiVersion: 'elanous/v1', kind: 'Union', metadata: { name: 'stop' }, spec: {
  goal: 'Compare', bodies: { maker: { needs: { verbs: ['make'] } }, checker: { needs: { verbs: ['verify'] } } }, topology,
  budgets: { wall: '5s', members: 1, gbHours: 1, pace: { maxShare: 1 } }, failure: { retry: 0, ladderUp: 0 },
} });

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SIX-WAYS-STOP-KEEPS-WHAT-WAS-SAID-REST-U1', title: 'Stopping preserves debate and board progress',
  async run(ctx) {
    const debateStop = new AbortController(); let turns = 0; let debateAborted = false;
    const debate = await runUnionDocument(documentFor({ pattern: 'group-chat', members: [{ name: 'a', body: 'maker' }, { name: 'b', body: 'checker' }], chair: 'a', maxTurns: 6, decide: 'evidence' }), {
      now: Date.now, signal: debateStop.signal, record() {}, async launch(_request, signal) {
        turns++;
        if (turns === 3) { signal?.addEventListener('abort', () => { debateAborted = true; }, { once: true }); debateStop.abort(); return new Promise(() => {}); }
        return { ok: true, output: JSON.stringify({ answer: turns === 1 ? 'first statement' : 'second statement', newFacts: [`fact ${turns}`] }) };
      },
    });
    assert.equal(turns, 3); assert.equal(debateAborted, true); assert.equal(debate.record.endReason, 'cancelled');
    assert.ok(debate.final?.answer.includes('first statement')); assert.ok(debate.final?.answer.includes('second statement'));
    const boardStop = new AbortController(); let calls = 0; let boardAborted = false;
    const board = await runUnionDocument(documentFor({ pattern: 'blackboard', tasks: ['one', 'two', 'three', 'four'], workers: [{ name: 'w', body: 'maker' }], claimFor: '2s' }), {
      now: Date.now, signal: boardStop.signal, record() {}, async launch(_request, signal) {
        calls++;
        if (calls === 3) { signal?.addEventListener('abort', () => { boardAborted = true; }, { once: true }); boardStop.abort(); return new Promise(() => {}); }
        return { ok: true, output: JSON.stringify({ answer: calls === 1 ? 'first result' : 'second result' }) };
      },
    });
    assert.equal(calls, 3); assert.equal(boardAborted, true); assert.equal(board.record.endReason, 'cancelled');
    assert.deepEqual(board.record.board?.results, { one: 'first result', two: 'second result' });
    assert.deepEqual(board.record.board?.tasks, [{ name: 'one', state: 'done' }, { name: 'two', state: 'done' }, { name: 'three', state: 'pending' }, { name: 'four', state: 'pending' }]);
    for (const [name, topology] of [
      ['debate', { pattern: 'group-chat', members: [{ name: 'a', body: 'maker' }, { name: 'b', body: 'checker' }], chair: 'a', maxTurns: 6, decide: 'evidence' }],
      ['board', { pattern: 'blackboard', tasks: ['one', 'two', 'three', 'four'], workers: [{ name: 'w', body: 'maker' }], claimFor: '2s' }],
    ] as const) {
      const spec = parseUnionSpec(documentFor(topology)); assert.ok(!Array.isArray(spec));
      const stop = new AbortController(); let launched = 0;
      const state = await startShippedUnion(spec, `${ctx.universeRoot}/${name}`, {
        manifest: () => [], policy: loadBodyPickPolicy(), ledger: () => [], now: Date.now, picked() {}, async release() {},
        async launch() { throw new Error('unexpected picker'); },
        async launchPool(_pool, _task, signal) {
          launched++;
          if (launched === 3) { stop.abort(); return new Promise(() => {}); }
          return { ok: true, output: JSON.stringify({ answer: launched === 1 ? 'first statement' : 'second statement', newFacts: [`fact ${launched}`] }) };
        },
      }, { signal: stop.signal });
      assert.equal(launched, 3); assert.deepEqual(state.path, ['run', 'cancelled']);
      const nodeOutput = state.nodes.find(node => node.nodeId === state.path[0])?.output;
      const output = typeof nodeOutput === 'string' ? JSON.parse(nodeOutput) : nodeOutput as { result: { final: { answer: string }; board: { tasks: unknown } } };
      assert.ok(output.result.final.answer.includes('first statement')); assert.ok(output.result.final.answer.includes('second statement'));
      if (name === 'board') assert.deepEqual(output.result.board.tasks, [{ name: 'one', state: 'done' }, { name: 'two', state: 'done' }, { name: 'three', state: 'pending' }, { name: 'four', state: 'pending' }]);
    }
    ctx.recorder.event('stop-keeps-progress', { turns, calls });
    return { ok: true };
  },
}];