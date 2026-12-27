import { expect, test } from 'bun:test';
import { parseUnionSpec } from './schema.js';
import { choosePattern } from './choose.js';

const topologies = [
  { pattern: 'sequential', stages: [{ name: 'one', body: 'maker' }] },
  // 출처: 내부 문서 `UNION-SPEC` — valid bounded worker fixture.
  { pattern: 'orchestrator-workers', map: { body: 'maker', over: { items: ['a'] }, maxShards: 2 }, reduce: { strategy: 'concat' } },
  // 출처: 내부 문서 `UNION-SPEC` — valid bounded handoff fixture.
  { pattern: 'handoff', agents: [{ name: 'one', body: 'maker', scope: 'triage' }], first: 'one', maxHandoffs: 2 },
  // 출처: 내부 문서 `UNION-SPEC` — valid bounded verification fixture.
  { pattern: 'generator-verifier', make: { body: 'maker' }, verify: { body: 'checker', checks: ['tests'] }, maxRounds: 2 },
  // 출처: 내부 문서 `UNION-SPEC` — valid bounded discussion fixture.
  { pattern: 'group-chat', members: [{ name: 'a', body: 'maker' }, { name: 'b', body: 'checker' }], chair: 'a', maxTurns: 3, decide: 'consensus' },
  { pattern: 'blackboard', tasks: ['a'], workers: [{ name: 'a', body: 'maker' }], claimFor: '1m' },
];
const parse = (topology: unknown) => parseUnionSpec(JSON.stringify({ apiVersion: 'elanous/v1', kind: 'Union', metadata: { name: 'test' }, spec: {
  goal: 'test', bodies: { maker: { needs: { verbs: ['make'] } }, checker: { needs: { verbs: ['verify'] } } }, topology,
} }, null, 2));
test('six contract declarations and invalid additions', () => {
  for (const t of topologies) {
    expect(Array.isArray(parse(t))).toBe(false);
    const errors = parse({ ...t, model: 'named-model' });
    expect(Array.isArray(errors)).toBe(true);
    // 출처: 내부 문서 `UNION-SPEC` — parser diagnostic line numbers are one-based.
    if (Array.isArray(errors)) expect(errors[0]?.line).toBeGreaterThan(0);
  }
  expect(Array.isArray(parse({ ...topologies[2], maxHandoffs: undefined }))).toBe(true);
  expect(Array.isArray(parse({ ...topologies[3], verify: { body: 'maker', checks: ['tests'] } }))).toBe(true);
  expect(Array.isArray(parse({ ...topologies[4], members: Array.from({length: 4}, (_, i) => ({ name: String(i), body: 'maker' })) }))).toBe(true);
});
test('selection is deterministic and explains its choice', () => {
  const facts = [{fixedOrder:true}, {independentParts:true}, {needsExpert:true}, {clearPassTest:true}, {competingExplanations:true}, {sharedBoard:true}];
  expect(facts.map(f => choosePattern(f).pattern)).toEqual(topologies.map(t => t.pattern));
  expect(choosePattern({}).pattern).toBe('orchestrator-workers');
  expect(facts.every(f => choosePattern(f).reason.length > 0)).toBe(true);
});

test('blackboard dependencies reject cycles, missing tasks and duplicate names', () => {
  const board = topologies[5]!;
  expect(Array.isArray(parse({ ...board, tasks: [{ name: 'a' }, { name: 'b', waitsFor: ['a'] }] }))).toBe(false);
  for (const tasks of [
    [{ name: 'a', waitsFor: ['b'] }, { name: 'b', waitsFor: ['a'] }],
    [{ name: 'a', waitsFor: ['missing'] }],
    ['a', { name: 'a' }],
  ]) expect(Array.isArray(parse({ ...board, tasks }))).toBe(true);
});
