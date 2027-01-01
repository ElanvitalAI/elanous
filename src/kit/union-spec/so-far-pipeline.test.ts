import { expect, test } from 'bun:test';
import { parseUnionSpec } from './schema.js';
import { runPattern } from './run.js';

test('sequential stop returns without waiting for an unresponsive body', async () => {
  const spec = parseUnionSpec(JSON.stringify({ apiVersion: 'elanous/v1', kind: 'Union', metadata: { name: 'stop' }, spec: { goal: 'Do both', bodies: { a: { needs: { verbs: ['make'] } } }, topology: { pattern: 'sequential', stages: [{ name: 'first', body: 'a' }, { name: 'second', body: 'a' }] }, failure: { retry: 0 } } }));
  if (Array.isArray(spec)) throw new Error(JSON.stringify(spec));
  const ctrl = new AbortController(); let count = 0;
  const running = runPattern(spec, { now: Date.now, signal: ctrl.signal, record() {}, async launch() {
    if (++count === 1) return { ok: true, output: 'kept' };
    ctrl.abort(); return new Promise(() => {});
  } });
  const result = await Promise.race([running, new Promise<null>(resolve => setTimeout(() => resolve(null), 250))]);
  expect(result?.endReason).toBe('cancelled');
  expect(result?.soFar).toEqual([{ member: 'first', text: 'kept' }]);
  expect(count).toBe(2);
});

test('credit exhaustion keeps completed stage words and the stop reason', async () => {
  const spec = parseUnionSpec(JSON.stringify({ apiVersion: 'elanous/v1', kind: 'Union', metadata: { name: 'credit-stop' }, spec: { goal: 'Do both', bodies: { a: { needs: { verbs: ['make'] } } }, topology: { pattern: 'sequential', stages: [{ name: 'first', body: 'a' }, { name: 'second', body: 'a' }] }, failure: { retry: 0 } } }));
  if (Array.isArray(spec)) throw new Error(JSON.stringify(spec));
  let calls = 0;
  const progress: unknown[] = [];
  const record = await runPattern(spec, { now: Date.now, record() {}, creditNotice: async () => 'No credit remains.', onSoFar(words) { progress.push(words); }, async launch() {
    if (++calls === 1) return { ok: true, output: 'First answer' };
    throw new Error('insufficient credits');
  } });
  expect(record.endReason).toBe('cancelled');
  expect(record.stoppedBy).toBe('road-ended');
  expect(record.creditNotice).toBe('No credit remains.');
  expect(record.soFar).toEqual([{ member: 'first', text: 'First answer' }]);
  expect(progress).toEqual([[{ member: 'first', text: 'First answer' }]]);
  expect(calls).toBe(2);
});
