import assert from 'node:assert/strict';
import { runUnionDocument } from '../../../kit/union-spec/document.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-63011-PROOF',
  title: 'Stopping a reopened board retains progress and contradiction history',
  async run(ctx) {
    const document = JSON.stringify({ apiVersion: 'elanous/v1', kind: 'Union', metadata: { name: 'stop' }, spec: {
      goal: 'Compare', bodies: { maker: { needs: { verbs: ['make'] } } },
      topology: { pattern: 'blackboard', tasks: ['one', 'two'], workers: [{ name: 'w', body: 'maker' }], claimFor: '2s' },
      budgets: { wall: '5s', members: 1, gbHours: 1, pace: { maxShare: 1 } }, failure: { retry: 0, ladderUp: 0 },
    } });
    const controller = new AbortController(); const calls: string[] = [];
    const result = await runUnionDocument(document, { now: Date.now, signal: controller.signal, record() {}, async launch({ task }) {
      const name = task.taskId.startsWith('board-1-') ? 'one' : 'two';
      calls.push(name);
      if (calls.length === 3) { controller.abort(); return new Promise(() => {}); }
      return { ok: true, output: JSON.stringify(name === 'one' ? { answer: 'old result' } : { answer: 'new evidence', contradicts: [{ task: 'one', finding: 'old result is wrong' }] }) };
    } });
    assert.deepEqual(calls, ['one', 'two', 'one']);
    assert.equal(result.record.endReason, 'cancelled');
    assert.deepEqual(result.record.board?.tasks, [{ name: 'one', state: 'pending' }, { name: 'two', state: 'done' }]);
    assert.deepEqual(result.record.board?.results, { two: 'new evidence' });
    assert.deepEqual(result.record.board?.before?.one, [{ result: 'old result', reason: 'old result is wrong' }]);
    ctx.recorder.event('board.stop-reopened', { calls });
    return { ok: true };
  },
}];
