import { expect, test } from 'bun:test';
import { parseUnionSpec } from './schema.js';
import { runPattern, type PatternRecord } from './run.js';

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
