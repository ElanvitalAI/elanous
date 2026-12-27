import { expect, test } from 'bun:test';
import { parseUnionSpec } from './schema.js';
import { runPattern } from './run.js';

const document = (topology: unknown) => JSON.stringify({ apiVersion: 'elanous/v1', kind: 'Union', metadata: { name: 'output' }, spec: {
  goal: 'deliver', bodies: { maker: { needs: { verbs: ['make'] } } }, topology, failure: { retry: 0 },
} });

test('shared runner returns the actual sequential and worker results', async () => {
  for (const [topology, output] of [
    [{ pattern: 'sequential', stages: [{ name: 'make', body: 'maker' }] }, { make: 'a real answer' }],
    [{ pattern: 'orchestrator-workers', map: { body: 'maker', over: { items: ['a'] }, maxShards: 1 }, reduce: { strategy: 'concat' } }, null], // 출처: 내부 문서 `UNION-SPEC` — a single shard fixture
  ] as const) {
    const spec = parseUnionSpec(document(topology));
    if (Array.isArray(spec)) throw new Error(JSON.stringify(spec));
    const record = await runPattern(spec, { now: () => 0, record() {}, async launch() { return { ok: true, output: 'a real answer' }; } });
    expect(record.endReason).toBe('done');
    if (output) expect(record.output).toEqual(output);
    else expect(JSON.stringify(record.output)).toContain('a real answer');
  }
});
