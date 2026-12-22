import { expect, test } from 'bun:test';
import { parseUnionSpec, type UnionRow } from '../src/kit/union-spec/schema.js';
import { rejected, sample, simWorldScenarios } from '../src/ux-sim/sim-world/supervisors/GOAL-UNION-LINT-LINE-FIX-PROOF.js';

for (const scene of simWorldScenarios) test(scene.title, async () => {
  expect(await scene.run()).toEqual({ ok: true });
});

test('the named shape and policy supply choices, including on CRLF input', () => {
  for (const [from, to, first] of [
    ['      needs:', '      only: [misson]\n      needs:', 'mission'],
    ['        verbs:', '        level: L2bb\n        verbs:', 'L2b'],
    ['        verbs:', '        os: windos\n        verbs:', 'windows'],
    ['map-reduce', 'pipelin', 'pipeline'],
    ['concat', 'aggregat', 'aggregate'],
  ] as const) {
    const yaml = sample.replace(from, to).replaceAll('\n', '\r\n');
    expect(rejected('\uFEFF' + yaml).map(r => r.fix?.[0])).toEqual([first]);
  }
  const [missing] = rejected(sample.replace('pattern: map-reduce', ''));
  expect(missing?.fix).toEqual(['map-reduce', 'race', 'vote', 'teammates', 'pipeline']);
  expect(missing?.line).toBe(13);
});

test('syntax, wall and clamp rows have source lines', () => {
  expect(rejected('a: 1\na: 2')[0]?.line).toBe(2);
  expect(rejected(sample + '\n  budgets: { wall: 0s }')[0]?.line).toBe(17);
  const rows: UnionRow[] = [];
  parseUnionSpec(sample + '\n  budgets: { members: 99999 }', row => rows.push(row));
  expect(rows.map(r => [r.code, r.line])).toEqual([['clamp', 17]]);
});

test('multiline key and missing pool point to the field to edit', () => {
  const typo = rejected(sample.replace('reduce: {', 'reduse:\n      {'));
  expect(typo.map(r => [r.line, r.fix?.[0]])).toEqual([[16, 'reduce']]);
  const missing = rejected(sample.replace('body: makers, ', ''));
  expect(missing.map(r => [r.path, r.line, r.fix])).toEqual([
    ['/spec/topology/map/body', 15, ['readers', 'makers']],
  ]);
});
