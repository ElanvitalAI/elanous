import { expect, test } from 'bun:test';
import { parseUnionSpec } from './schema.js';
import { runPattern } from './run.js';

test('handoff records the active document agent even when agents share a body', async () => {
  const spec = parseUnionSpec(JSON.stringify({ apiVersion: 'elanous/v1', kind: 'Union', metadata: { name: 'names' }, spec: {
    goal: 'deliver', bodies: { shared: { needs: { verbs: ['make'] } } },
    topology: { pattern: 'handoff', agents: [{ name: '분석', body: 'shared', scope: 'analysis' }, { name: '검토', body: 'shared', scope: 'review' }], first: '분석', maxHandoffs: 2 }, // 출처: 내부 문서 `UNION-SPEC` — bounded handoff fixture
  } }));
  if (Array.isArray(spec)) throw new Error(JSON.stringify(spec));
  let n = 0;
  const result = await runPattern(spec, { now: () => 0, record() {}, async launch() {
    return { ok: true, output: JSON.stringify(n++ === 0 ? { done: 'analysis', open: 'review', to: '검토', refusal: 'outside scope' } : { done: 'all', open: '', result: 'complete' }) };
  } });
  expect(result.attempts.map(a => [a.name, a.who, a.task])).toEqual([['분석', 'pool-1', 'pattern-1'], ['검토', 'pool-1', 'pattern-2']]);
  expect(result.endReason).toBe('done');
});
