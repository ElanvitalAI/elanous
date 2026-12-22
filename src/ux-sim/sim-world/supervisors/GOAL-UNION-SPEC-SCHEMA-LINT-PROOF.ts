import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stringify } from 'yaml';
import { lintUnionSpec, loadUnionPolicy, parseUnionSpec, pickerLevel, type UnionSpec, type UnionRow } from '../../../kit/union-spec/schema.js';
import type { SimWorldScenario } from '../types.js';
const source = () => readFileSync(new URL('../../../../graphs/unions/schema-smoke.yaml', import.meta.url), 'utf8');
export function unionScene(event: 'valid' | 'oversized' | 'invalid', lint = lintUnionSpec) {
  const rows: UnionRow[] = [], parsed = parseUnionSpec(source(), r => rows.push(r));
  assert.ok(!Array.isArray(parsed), JSON.stringify(parsed));
  const s = parsed as UnionSpec, policy = loadUnionPolicy();
  assert.equal(s.spec.budgets.members, policy.limits.members!.default);
  assert.equal(pickerLevel('L2a'), policy.levels.L2a);
  assert.deepEqual(parseUnionSpec('\uFEFF' + source().replace(/\n/g, '\r\n')), s);
  const reject = (edit: (v: UnionSpec) => void, path: string) => {
    const copy = structuredClone(s); edit(copy);
    const result = parseUnionSpec(stringify(copy));
    assert.ok(Array.isArray(result) && result.some(r => r.path.includes(path)), JSON.stringify(result));
  };
  if (event === 'oversized') {
    s.spec.budgets.members = 10000;
    assert.equal(s.spec.topology.pattern, 'map-reduce');
    if (s.spec.topology.pattern !== 'map-reduce') throw new Error('Wrong fixture');
    s.spec.topology.map.maxShards = 1e6;
    const result = parseUnionSpec(stringify(s), r => rows.push(r));
    assert.ok(!Array.isArray(result));
    assert.equal(result.spec.budgets.members, policy.limits.members!.cap);
    assert.equal(result.spec.topology.pattern === 'map-reduce' && result.spec.topology.map.maxShards, policy.limits.maxShards!.cap);
    assert.deepEqual(rows.map(r => r.path).sort(), ['/spec/budgets/members', '/spec/topology/map/maxShards']);
  } else if (event === 'invalid') {
    reject(v => { v.spec.bodies = {}; }, '/spec/bodies');
    reject(v => { delete (v.spec.topology as Partial<typeof v.spec.topology>).pattern; }, '/spec/topology/pattern');
    reject(v => { v.spec.bodies.editor!.only = ['made-up-body']; }, '/spec/bodies/editor/only');
    reject(v => { v.spec.scope!.paths = ['../escape']; }, '/spec/scope/paths');
    reject(v => { if (v.spec.topology.pattern === 'map-reduce') v.spec.topology.map.over.glob = 'src/worker/**'; }, '/spec/topology/map/over/glob');
    reject(v => { Object.assign(v.spec.bodies.editor!.needs, { host: 'synthetic-host' }); }, '/host');
    reject(v => { v.spec.bodies.editor!.needs.verbs = ['invented']; }, '/verbs');
    reject(v => { v.spec.topology = { pattern: 'vote', map: { body: 'editor', replicas: 2 }, reduce: { strategy: 'k-of-n', k: 3, judge: 'editor' } }; }, '/k');
    // Synthetic model literal is injected at the real lint entry point after parsing.
    Object.assign(s.spec.bodies.editor!.needs, { brain: 'synthetic-model-id' });
    assert.ok(lint(s).some(r => r.path.includes('/brain')), 'Literal model must be RED; disabling lint breaks this proof');
    assert.ok(Array.isArray(parseUnionSpec(stringify(s))), 'The YAML entry point also refuses model literals');
  }
  return { ok: true as const };
}
// Pure parse/lint: setsid, reaper and inherited descriptors are not applicable; no child processes.
export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'GOAL-UNION-SPEC-SCHEMA-LINT-PROOF', title: 'Union schema, clamped policy and semantic refusals', run: async () => { unionScene('valid'); unionScene('oversized'); return unionScene('invalid'); } },
  { id: 'UNION-SPEC-OVERSIZED', title: 'L2 oversized declaration emits bounded clamp rows', run: async () => unionScene('oversized') },
  { id: 'UNION-SPEC-INVALID', title: 'L2 malformed input, literal model and scope escape fail closed', run: async () => unionScene('invalid') },
];
