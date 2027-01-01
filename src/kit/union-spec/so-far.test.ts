import { expect, test } from 'bun:test';
import { parseUnionSpec } from './schema.js';
import { runPattern } from './run.js';

test('cancelled handoff records completed words and ignores a late response', async () => {
  const spec = parseUnionSpec(JSON.stringify({ apiVersion: 'elanous/v1', kind: 'Union', metadata: { name: 'stop' }, spec: {
    goal: 'Do both parts', bodies: { a: { needs: { verbs: ['make'] } }, b: { needs: { verbs: ['verify'] } } },
    topology: { pattern: 'handoff', agents: [{ name: 'alice', body: 'a', scope: 'first' }, { name: 'bob', body: 'b', scope: 'second' }], first: 'alice', maxHandoffs: 3 }, failure: { retry: 0 }, // 출처: #64313 handoff stop fixture
  } }));
  if (Array.isArray(spec)) throw new Error(JSON.stringify(spec));
  const controller = new AbortController();
  let resolveLate!: (value: { ok: boolean; output: string }) => void;
  let started!: () => void;
  const waiting = new Promise<void>(resolve => { started = resolve; });
  let calls = 0;
  const running = runPattern(spec, { now: Date.now, signal: controller.signal, record() {}, async launch() {
    if (++calls === 1) return { ok: true, output: JSON.stringify({ done: 'first words', open: 'second', to: 'bob', refusal: 'not my scope' }) };
    started(); return new Promise(resolve => { resolveLate = resolve; });
  } });
  await waiting;
  controller.abort(); controller.abort();
  const record = await running;
  expect(record.endReason).toBe('cancelled');
  expect(record.soFar).toEqual([{ member: 'alice', text: JSON.stringify({ done: 'first words', open: 'second', to: 'bob', refusal: 'not my scope' }) }]);
  resolveLate({ ok: true, output: 'late words' });
  await Promise.resolve(); await Promise.resolve();
  expect(record.soFar).toHaveLength(1);
  expect(calls).toBe(2);
});
