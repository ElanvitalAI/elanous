import assert from 'node:assert/strict';
import { parseUnionSpec } from '../../../kit/union-spec/schema.js';
import type { SimWorldScenario } from '../types.js';

export const sample = `apiVersion: elanous/v1
kind: Union
metadata: { name: proof }
spec:
  goal: Check a declaration
  bodies:
    readers: { needs: { verbs: [watch] } }
    makers:
      needs:
        verbs:
          - watch
          - make
  topology:
    pattern: map-reduce
    map: { body: makers, over: { items: [] } }
    reduce: { strategy: concat }`;

export function rejected(text: string) {
  const result = parseUnionSpec(text);
  assert.ok(Array.isArray(result), 'Expected a refusal');
  return result;
}

export const simWorldScenarios = [
  { id: 'GOAL-UNION-LINT-LINE-FIX-PROOF', title: 'One repair for each typo or omission', async run() {
    assert.ok(!Array.isArray(parseUnionSpec(sample)));
    for (const [from, to, line, fix] of [
      ['map-reduce', 'map-reduse', 14, 'map-reduce'],
      ['- make', '- mak', 12, 'make'],
      ['body: makers', 'body: maker', 15, 'makers'],
      ['reduce:', 'reduse:', 16, 'reduce'],
      ['strategy: concat', '', 16, 'concat'],
    ] as const) {
      const rows = rejected(sample.replace(from, to));
      assert.deepEqual(rows.map(r => [r.line, r.fix?.[0]]), [[line, fix]]);
    }
    return { ok: true as const };
  } },
  { id: 'UNION-LINT-EMPTY', title: 'Empty input points to the first line', async run() {
    assert.deepEqual(rejected('').map(r => [r.path, r.line]), [['/', 1]]);
    return { ok: true as const };
  } },
  { id: 'UNION-LINT-TWO', title: 'Independent mistakes keep separate lines', async run() {
    const rows = rejected(sample.replace('- make', '- mak').replace('concat', 'concatt'));
    assert.deepEqual(rows.map(r => [r.line, r.fix?.[0]]).sort(), [[12, 'make'], [16, 'concat']]);
    return { ok: true as const };
  } },
] satisfies readonly SimWorldScenario[];
