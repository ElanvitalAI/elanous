import { expect, test } from 'bun:test';
import { runUnionDocument } from './document.js';

const doc = JSON.stringify({ apiVersion: 'elanous/v1', kind: 'Union', metadata: { name: 'synthesis-test' }, spec: {
  goal: 'Compare', bodies: { a: { needs: { verbs: ['make'] } }, b: { needs: { verbs: ['verify'] } } },
  topology: { pattern: 'sequential', stages: [{ name: 'first', body: 'a' }, { name: 'second', body: 'b' }] }, failure: { retry: 0 },
} });

test('failed or empty synthesis preserves each member result', async () => {
  for (const kind of ['empty', 'throw'] as const) {
    const r = await runUnionDocument(doc, { now: Date.now, record() {}, async launch({ task, needs }) {
      if (task.taskId === 'one-answer-synthesis') { if (kind === 'throw') throw Error('unavailable'); return { ok: true, output: '' }; }
      return { ok: true, output: needs.verbs[0] === 'make' ? 'yes' : 'no' };
    } });
    expect(r.final?.answer).toBe('No synthesis occurred.\na: yes\nb: no');
    expect(r.final?.from).toEqual(['a', 'b']);
  }
});

test('blackboard synthesis receives current results instead of superseded clock findings', async () => {
  const board = JSON.stringify({ apiVersion: 'elanous/v1', kind: 'Union', metadata: { name: 'clock-correction' }, spec: {
    goal: 'Order events after aligning clocks', bodies: { a: { needs: { verbs: ['research'] } } },
    topology: { pattern: 'blackboard', tasks: ['log', { name: 'clock', waitsFor: ['log'] }], workers: [{ name: 'worker', body: 'a' }], claimFor: '1s' },
    // source: 내부 문서 `UNION-SPEC` — bounded blackboard fixture.
    budgets: { wall: '5s', members: 1, gbHours: 1, pace: { maxShare: 1 } }, failure: { retry: 0, ladderUp: 0 },
  } });
  let logCalls = 0, synthesis = '';
  const result = await runUnionDocument(board, { now: Date.now, record() {}, async launch({ task }) {
    if (task.taskId === 'one-answer-synthesis') { synthesis = task.prompt; return { ok: true, output: 'Corrected order.' }; }
    const name = JSON.parse(task.prompt.split('DATA: ')[1]!.split('\n')[0]!).task;
    if (name === 'log') return { ok: true, output: JSON.stringify({ answer: ++logCalls === 1 ? 'deployment first' : 'payments first' }) };
    return { ok: true, output: JSON.stringify({ answer: 'deployment clock is two minutes fast; database clock is one minute slow; payments clock is accurate', contradicts: [{ task: 'log', finding: 'the clocks differ' }] }) };
  } });
  expect(result.record.board?.results.log).toBe('payments first');
  expect(synthesis).toContain('payments first');
  expect(synthesis).toContain('deployment clock is two minutes fast');
  expect(synthesis).toContain('database clock is one minute slow');
  expect(synthesis).toContain('payments clock is accurate');
  expect(synthesis).toContain('include the discovered clock offsets alongside the corrected events');
  expect(synthesis).not.toContain('deployment first');
});

test('stopping during synthesis returns without a final answer', async () => {
  const controller = new AbortController();
  const r = await runUnionDocument(doc, { now: Date.now, record() {}, signal: controller.signal, async launch({ task, needs }) {
    if (task.taskId === 'one-answer-synthesis') { controller.abort(); return new Promise<{ ok: boolean; output: string }>(() => {}); }
    return { ok: true, output: needs.verbs[0] === 'make' ? 'yes' : 'no' };
  } });
  expect(r.final).toBeUndefined();
});
