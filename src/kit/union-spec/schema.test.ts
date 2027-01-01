import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { stringify, parse } from 'yaml';
import { parseUnionSpec } from './schema.js';
import { loadSimWorldPack } from '../../ux-sim/sim-world/pack-loader.js';
import { DEFAULT_SIM_WORLD_PACK_ROOT } from '../../ux-sim/sim-world/world-registry.js';
import { simWorldScenarios, unionScene } from '../../ux-sim/sim-world/supervisors/GOAL-UNION-SPEC-SCHEMA-LINT-PROOF.js';
for (const event of ['valid', 'oversized', 'invalid'] as const) test(`Union synthetic ${event}`, () => expect(unionScene(event)).toEqual({ ok: true }));
test('lint-off mutation makes the invalid scene fail', () => expect(() => unionScene('invalid', () => [])).toThrow('Literal model must be RED'));
test('each scene has a pinned expect row', () => {
  const rows = JSON.parse(readFileSync(new URL('../../ux-sim/worlds/expect/supervisors/GOAL-UNION-SPEC-SCHEMA-LINT-PROOF.json', import.meta.url), 'utf8')).entries;
  for (const scene of simWorldScenarios) expect(rows[`supervisors/${scene.id}`]?.expect).toBe('green');
});
test('all five topology branches and nested unknown keys', () => {
  const base = parse(readFileSync(new URL('../../../graphs/unions/schema-smoke.yaml', import.meta.url), 'utf8'));
  const topologies = [base.spec.topology,
    { pattern: 'race', map: { body: 'editor' }, reduce: { strategy: 'first-ok' } },
    { pattern: 'vote', map: { body: 'editor' }, reduce: { strategy: 'k-of-n', k: 2, judge: 'editor' } },
    { pattern: 'teammates', captain: { body: 'editor' }, roles: [{ name: 'make', body: 'editor' }] },
    { pattern: 'pipeline', stages: [{ name: 'edit', body: 'editor' }] }];
  for (const topology of topologies) {
    const input = structuredClone(base); input.spec.topology = topology;
    expect(Array.isArray(parseUnionSpec(stringify(input)))).toBe(false);
    input.spec.topology.extra = true;
    expect(Array.isArray(parseUnionSpec(stringify(input)))).toBe(true);
  }
  for (const text of ['', '[]', 'kind: Union\nkind: Other', stringify({ ...base, account: 'synthetic-account' })]) expect(Array.isArray(parseUnionSpec(text))).toBe(true);
});
test('a document may explicitly require repository grounding, but rejects unsupported grounds', () => {
  const input = parse(readFileSync(new URL('../../../graphs/unions/schema-smoke.yaml', import.meta.url), 'utf8'));
  const jsonSchema = JSON.parse(readFileSync(new URL('../../../graphs/_schema/union.v1.json', import.meta.url), 'utf8'));
  expect(jsonSchema.$defs.output.properties.ground.enum).toEqual(['repository', 'given']);
  input.spec.output = { kind: 'report', ground: 'repository' };
  const result = parseUnionSpec(stringify(input));
  expect(Array.isArray(result)).toBe(false);
  if (!Array.isArray(result)) expect(result.spec.output?.ground).toBe('repository');
  input.spec.output.ground = 'given';
  const given = parseUnionSpec(stringify(input));
  expect(Array.isArray(given)).toBe(false);
  if (!Array.isArray(given)) expect(given.spec.output?.ground).toBe('given');
  input.spec.output.ground = 'unknown';
  expect(Array.isArray(parseUnionSpec(stringify(input)))).toBe(true);
});
test('supervisor loader discovers all three expect-backed scenes', () => {
  const ids = loadSimWorldPack('supervisors', DEFAULT_SIM_WORLD_PACK_ROOT).scenarios.map(s => s.id);
  for (const scene of simWorldScenarios) expect(ids).toContain(scene.id);
});
test('budget and replica caps clamp before semantic quorum validation', () => {
  const input = parse(readFileSync(new URL('../../../graphs/unions/schema-smoke.yaml', import.meta.url), 'utf8'));
  input.spec.budgets = { wall: '999h', gbHours: 999, pace: { maxShare: 9 }, members: 999 };
  input.spec.failure = { retry: 999, ladderUp: 999 };
  input.spec.topology = { pattern: 'vote', map: { body: 'editor', replicas: 999 }, reduce: { strategy: 'k-of-n', k: 999, judge: 'editor' } };
  const rows: string[] = [], result = parseUnionSpec(stringify(input), row => rows.push(row.path));
  expect(rows.sort()).toEqual(['/spec/budgets/gbHours', '/spec/budgets/members', '/spec/budgets/pace/maxShare', '/spec/budgets/wall', '/spec/failure/ladderUp', '/spec/failure/retry', '/spec/topology/map/replicas']);
  expect(Array.isArray(result) && result.some(r => r.path === '/spec/topology/reduce/k')).toBe(true);
});
