import { expect, test } from 'bun:test';
import { parseUnionSpec } from './schema.js';
import { runPattern, type PatternRecord } from './run.js';
import { runUnionDocument } from './document.js';

const documentFor = (topology: unknown) => JSON.stringify({ apiVersion: 'elanous/v1', kind: 'Union', metadata: { name: 'stop' }, spec: {
  goal: 'Compare', bodies: { maker: { needs: { verbs: ['make'] } }, checker: { needs: { verbs: ['verify'] } } }, topology,
  budgets: { wall: '5s', members: 1, gbHours: 1, pace: { maxShare: 1 } }, failure: { retry: 0, ladderUp: 0 }, // 출처: 내부 문서 `UNION-SPEC` — bounded synthetic cancellation fixture
} });

test('stopping the third debate turn keeps both completed statements without another launch', async () => {
  const controller = new AbortController(); let calls = 0;
  const result = await runUnionDocument(documentFor({ pattern: 'group-chat', members: [{ name: 'a', body: 'maker' }, { name: 'b', body: 'checker' }], chair: 'a', maxTurns: 6, decide: 'evidence' }), { // 출처: 내부 문서 `UNION-SPEC` — enough turns to stop during the third
    now: Date.now, signal: controller.signal, record() {}, async launch() {
      calls++;
      if (calls === 3) { controller.abort(); return new Promise(() => {}); }
      return { ok: true, output: JSON.stringify({ answer: calls === 1 ? 'first statement' : 'second statement', newFacts: [`fact ${calls}`] }) };
    },
  });
  expect(calls).toBe(3);
  expect(result.record.endReason).toBe('cancelled');
  expect(result.final?.answer).toContain('first statement');
  expect(result.final?.answer).toContain('second statement');
});

test('a board stopped before launch reports its empty partial answer', async () => {
  const controller = new AbortController();
  controller.abort();
  let calls = 0;
  const result = await runUnionDocument(documentFor({ pattern: 'blackboard', tasks: ['one'], workers: [{ name: 'w', body: 'maker' }], claimFor: '2s' }), {
    now: Date.now, signal: controller.signal, record() {}, async launch() { calls++; return { ok: true, output: 'unexpected' }; },
  });
  expect(calls).toBe(0);
  expect(result.record.endReason).toBe('cancelled');
  expect(result.record.board).toBeUndefined();
  expect(result.final).toEqual({ answer: 'No member supplied an answer.', open: ['The run was cancelled before completion.'], from: [] });
});

test('stopping the first board task retains an empty result and pending tasks', async () => {
  const controller = new AbortController();
  let calls = 0;
  const result = await runUnionDocument(documentFor({ pattern: 'blackboard', tasks: ['one', 'two'], workers: [{ name: 'w', body: 'maker' }], claimFor: '2s' }), {
    now: Date.now, signal: controller.signal, record() {}, async launch() {
      calls++;
      controller.abort();
      return new Promise(() => {});
    },
  });
  expect(calls).toBe(1);
  expect(result.record.endReason).toBe('cancelled');
  expect(result.record.board?.tasks).toEqual([{ name: 'one', state: 'pending' }, { name: 'two', state: 'pending' }]);
  expect(result.record.board?.results).toEqual({});
});

test('stopping a board keeps all four task completion states', async () => {
  const controller = new AbortController(); let calls = 0;
  const result = await runUnionDocument(documentFor({ pattern: 'blackboard', tasks: ['one', 'two', 'three', 'four'], workers: [{ name: 'w', body: 'maker' }], claimFor: '2s' }), {
    now: Date.now, signal: controller.signal, record() {}, async launch() {
      calls++;
      if (calls === 3) { controller.abort(); return new Promise(() => {}); }
      return { ok: true, output: JSON.stringify({ answer: calls === 1 ? 'first result' : 'second result' }) };
    },
  });
  expect(calls).toBe(3);
  expect(result.record.endReason).toBe('cancelled');
  expect(result.record.board?.tasks).toEqual([{ name: 'one', state: 'done' }, { name: 'two', state: 'done' }, { name: 'three', state: 'pending' }, { name: 'four', state: 'pending' }]);
});

test('stopping a reopened board keeps the snapshot and contradiction history', async () => {
  const controller = new AbortController();
  const calls: string[] = [];
  const result = await runUnionDocument(documentFor({ pattern: 'blackboard', tasks: ['one', 'two'], workers: [{ name: 'w', body: 'maker' }], claimFor: '2s' }), {
    now: Date.now, signal: controller.signal, record() {}, async launch({ task }) {
      const name = task.taskId.startsWith('board-1-') ? 'one' : 'two';
      calls.push(name);
      if (calls.length === 3) { controller.abort(); return new Promise(() => {}); }
      return { ok: true, output: JSON.stringify(name === 'one' ? { answer: 'old result' } : { answer: 'new evidence', contradicts: [{ task: 'one', finding: 'old result is wrong' }] }) };
    },
  });
  expect(calls).toEqual(['one', 'two', 'one']);
  expect(result.record.endReason).toBe('cancelled');
  expect(result.record.board?.tasks).toEqual([{ name: 'one', state: 'pending' }, { name: 'two', state: 'done' }]);
  expect(result.record.board?.results).toEqual({ two: 'new evidence' });
  expect(result.record.board?.before?.one).toEqual([{ result: 'old result', reason: 'old result is wrong' }]);
  expect(result.record.board?.timings).toEqual({ one: { waitedSeconds: null, workedSeconds: null }, two: { waitedSeconds: null, workedSeconds: null } });
});

test('a refused AI connection keeps earlier member work instead of reporting a plain cancellation', async () => {
  let calls = 0;
  const result = await runUnionDocument(documentFor({ pattern: 'group-chat', members: [{ name: 'a', body: 'maker' }, { name: 'b', body: 'checker' }], chair: 'a', maxTurns: 6, decide: 'evidence' }), {
    now: Date.now, record() {}, creditNotice: async () => 'Connection refused.', async launch() {
      calls++;
      if (calls === 2) throw new Error('HTTP 402 credits exhausted');
      return { ok: true, output: JSON.stringify({ answer: 'first statement', newFacts: ['fact'] }) };
    },
  });
  expect(calls).toBe(2);
  expect(result.record.stoppedBy).toBe('road-ended');
  expect(result.record.endReason).toBe('cancelled');
  expect(result.final?.answer).toContain('Connection refused.');
  expect(result.final?.answer).toContain('first statement');
  expect(result.final?.answer).not.toContain('No member supplied an answer.');
});

test('handoff cancellation records a nonresponsive member as cancelled', async () => {
  const spec = parseUnionSpec(JSON.stringify({ apiVersion: 'elanous/v1', kind: 'Union', metadata: { name: 'cancel' }, spec: {
    goal: 'deliver', bodies: { maker: { needs: { verbs: ['make'] } } },
    topology: { pattern: 'handoff', agents: [{ name: 'a', body: 'maker', scope: 'work' }], first: 'a', maxHandoffs: 1 }, // 출처: 내부 문서 `UNION-SPEC` — bounded handoff
  } }));
  if (Array.isArray(spec)) throw new Error(JSON.stringify(spec));
  const controller = new AbortController();
  const records: PatternRecord[] = [];
  let stopped = false;
  const run = runPattern(spec, { now: () => 0, signal: controller.signal, record: r => { records.push(r); },
    async launch(_request, signal) {
      signal?.addEventListener('abort', () => { stopped = true; }, { once: true });
      controller.abort();
      return new Promise(() => {});
    },
  });
  const result = await Promise.race([run, new Promise<null>(resolve => setTimeout(() => resolve(null), 100))]);
  expect(result?.endReason).toBe('cancelled');
  expect(result?.attempts[0]?.result).toBe('cancelled');
  expect(stopped).toBe(true);
  expect(records).toHaveLength(1);
  expect(records[0]?.endReason).toBe('cancelled');
});
