import { expect, test } from 'bun:test';
import { compileUnionMap, reduceUnionMap, pickUnionMapBody, loadUnionMapPolicy } from './map-reduce.js';
import { parseUnionSpec } from './schema.js';
import type { UnionSpec } from './types.js';
import { loadBodyPickPolicy, type BodyManifestRow } from '../../worker/body-picker.js';
const parse = (topology: unknown): UnionSpec => {
  const s = parseUnionSpec(JSON.stringify({ apiVersion: 'elanous/v1', kind: 'Union', metadata: { name: 'test' }, spec: {
    goal: 'Test adapters', bodies: { maker: { needs: { verbs: ['make'] } } }, topology,
  } }));
  if (Array.isArray(s)) throw new Error(JSON.stringify(s));
  return s;
};
const map = (over: unknown) => parse({ pattern: 'map-reduce', map: { body: 'maker', over }, reduce: { strategy: 'merge-patch' } });
// source: 내부 문서 `UNION-SPEC` §5 — runMapReduceMap starts each shard at attempt 1.
const row = (shard: string, output: string) => ({ shard, output, ok: true, ranOn: 'synthetic', attempts: 1 });
test('compiler resolves upstream groups, refuses empty/unresolved input, keeps command payloads', () => {
  const spec = map({ fromNode: 'previous' });
  expect(() => compileUnionMap(spec)).toThrow('Unresolved');
  expect(() => compileUnionMap(spec, { items: [] })).toThrow('non-empty');
  expect(compileUnionMap(spec, { groups: [['a'], ['b']] }).shards.map(s => s.payload)).toEqual([['a'], ['b']]);
  if (spec.spec.topology.pattern !== 'map-reduce') throw new Error('fixture');
  spec.spec.topology.map.argv = ['check', '{shard}'];
  expect(compileUnionMap(spec, { items: ['a'] }).run).toEqual({ kind: 'command', argv: ['check', '{shard}'] });
});
test('patches refuse stale bases, malformed output, missing parts and unknown checks', () => {
  const spec = map({ items: ['a', 'b'] }), plan = compileUnionMap(spec);
  const a = row('test:s1', JSON.stringify({ base: 'old', files: { 'a.ts': null } }));
  const b = row('test:s2', JSON.stringify({ base: 'new', files: { 'b.ts': 'new' } }));
  expect(reduceUnionMap(plan, [a, b]).outcome).toBe('conflict');
  expect(reduceUnionMap(plan, [a]).outcome).toBe('conflict');
  expect(reduceUnionMap(plan, [a, row('test:s2', 'invalid')]).failed).toEqual(['test:s2']);
  if (spec.spec.topology.pattern !== 'map-reduce') throw new Error('fixture');
  spec.spec.topology.reduce.checks = ['focused-tests'];
  expect(reduceUnionMap(plan, [a, a]).outcome).toBe('needs-human');
});
test('vote ignores foreign members and duplicate deliveries', () => {
  const plan = compileUnionMap(parse({ pattern: 'vote', map: { body: 'maker', replicas: 3 }, reduce: { strategy: 'k-of-n', k: 2, judge: 'maker' } }));
  expect(reduceUnionMap(plan, [row('test:s1', 'yes'), row('test:s1', 'yes'), row('foreign', 'yes')]).outcome).toBe('no-quorum');
});
test('implicit verb floor and wall units reach the picker', () => {
  const s = map({ items: ['a'] }); s.spec.budgets.wall = '1m';
  const manifest: BodyManifestRow[] = [{ body: 'subagent', rank: 0, memoryMb: null, operations: [], measured: [], capability: {
    // source: 내부 문서 `UNION-SPEC` §3 — this fixture requests 1m; exactly 60,000ms must fit (Union wall unit contract).
    verbs: ['make'], levels: [1], maxRuntimeMs: 60000, idleTimeoutMs: null, checkpoint: false, resume: false, relay: false,
    brains: ['code'], paths: [], hosts: [{ host: 'synthetic', os: 'linux', spot: false, available: true, brains: ['code'], tools: [], expiresAt: 10 }],
  } }];
  const pick = () => pickUnionMapBody(s, compileUnionMap(s), manifest, loadBodyPickPolicy(), [], 1, loadUnionMapPolicy());
  expect(pick).toThrow('No capable body');
  manifest[0]!.capability!.levels = [3];
  expect(pick().level).toBe(3);
  // source: 내부 문서 `UNION-SPEC` §3 — the same 1m request must refuse a capability one millisecond below its duration.
  manifest[0]!.capability!.maxRuntimeMs = 59999;
  expect(pick).toThrow('No capable body');
});

test('first-ok uses successful completion order across failed attempts', () => {
  const plan = compileUnionMap(parse({ pattern: 'race', map: { body: 'maker', replicas: 3 }, reduce: { strategy: 'first-ok' } }));
  const reduced = reduceUnionMap(plan, [{ ...row('test:s1', 'failed'), ok: false }, row('test:s2', 'winner'), row('test:s1', 'retry')]);
  expect(reduced.output).toBe('winner');
  expect(reduced.owners).toEqual(['test:s2']);
});
