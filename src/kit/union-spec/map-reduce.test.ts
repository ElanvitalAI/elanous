import { expect, test } from 'bun:test';
import { compileUnionMap, reduceUnionMap, pickUnionMapBody, loadUnionMapPolicy, runUnionMap, type UnionLaunchPort } from './map-reduce.js';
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
test('vote does not count empty answers from members', () => {
  const plan = compileUnionMap(parse({ pattern: 'vote', map: { body: 'maker', replicas: 3 }, reduce: { strategy: 'k-of-n', k: 2, judge: 'maker' } }));
  const reduced = reduceUnionMap(plan, [row('test:s1', ''), row('test:s2', ''), row('test:s3', 'yes')]);
  expect(reduced.outcome).toBe('no-quorum');
  expect(reduced.owners).toEqual([]);
  expect(reduced.failed).toEqual(['test:s1', 'test:s2']);
  const retried = reduceUnionMap(plan, [row('test:s1', '  '), row('test:s1', 'yes'), row('test:s2', 'yes')]);
  expect([retried.outcome, retried.output, retried.owners]).toEqual(['done', 'yes', ['test:s1', 'test:s2']]);
});

test('running a vote marks silent members failed rather than reaching quorum', async () => {
  const s = parse({ pattern: 'vote', map: { body: 'maker', replicas: 3 }, reduce: { strategy: 'k-of-n', k: 2, judge: 'maker' } });
  s.spec.failure.retry = 0;
  const picks: ReturnType<typeof pickUnionMapBody>[] = [];
  const manifest: BodyManifestRow[] = [{ body: 'subagent', rank: 0, memoryMb: null, operations: ['make'], measured: [], capability: {
    verbs: ['make'], levels: [3], maxRuntimeMs: Number.MAX_SAFE_INTEGER, idleTimeoutMs: null, checkpoint: true, resume: true, relay: true, brains: ['code'], paths: ['.'],
    hosts: [{ host: 'fake-host', os: 'linux', spot: false, available: true, brains: ['code'], tools: [], expiresAt: Number.MAX_SAFE_INTEGER }],
  } }];
  const port: UnionLaunchPort = { manifest: () => manifest, policy: loadBodyPickPolicy(), ledger: () => picks, now: () => 1,
    picked: pick => { picks.push(pick); }, launch: async (_pick, env) => ({ ok: true, output: env.taskId.includes(':s3#') ? 'yes' : '' }), release: async () => {} };
  const result = await runUnionMap(s, port);
  expect(result.reduction.outcome).toBe('no-quorum');
  expect(result.reduction.failed).toEqual(['test:s1', 'test:s2']);
  expect([result.map.ok, result.map.failed]).toEqual([1, 2]);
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

test('missing map results are named alongside failed deliveries', () => {
  const spec = parse({ pattern: 'map-reduce', map: { body: 'maker', over: { items: ['a', 'b', 'c'] }, shardSize: 1 }, reduce: { strategy: 'concat' } });
  const plan = compileUnionMap(spec);
  const result = reduceUnionMap(plan, [row('test:s1', 'ok'), { ...row('test:s2', 'failed'), ok: false }]);
  expect(result.outcome).toBe('needs-human');
  expect(result.failed).toEqual(['test:s2', 'test:s3']);
  expect(result.output).toEqual(['ok']);
});

test('common measure is prepared from all shares before launching the parts', async () => {
  const spec = parse({ pattern: 'map-reduce', map: { body: 'maker', over: { groups: [['a', 'b'], ['c', 'd'], ['e', 'f']] }, measure: true }, reduce: { strategy: 'concat' } });
  const prompts: string[] = [];
  const port: UnionLaunchPort = { manifest: () => [], policy: loadBodyPickPolicy(), ledger: () => [], now: () => 0, picked() {}, async release() {}, async launch() { throw new Error('unexpected'); },
    async launchPool(_pool, env) { prompts.push(env.prompt); return { ok: true, output: prompts.length === 1 ? '{"groups":[{"name":"G","severity":"high","rule":"late","example":"a"}]}' : '{"groups":[{"name":"G","count":2}],"other":[]}' }; } };
  const result = await runUnionMap(spec, port);
  expect(result.reduction.outcome).toBe('done');
  expect(prompts.length).toBe(4);
  expect(prompts[0]).toContain('[["a","b"],["c","d"],["e","f"]]');
  for (const prompt of prompts.slice(1)) { expect(prompt).toContain('"name":"G"'); expect(prompt).toContain('original words'); }
});

test('a broken common measure never starts the parts', async () => {
  const spec = parse({ pattern: 'map-reduce', map: { body: 'maker', over: { items: ['a', 'b'] }, measure: true }, reduce: { strategy: 'concat' } });
  let calls = 0, releases = 0;
  const port: UnionLaunchPort = { manifest: () => [], policy: loadBodyPickPolicy(), ledger: () => [], now: () => 0, picked() {}, async release() { releases++; }, async launch() { throw new Error('unexpected'); },
    async launchPool() { calls++; return { ok: true, output: 'unknown' }; } };
  await expect(runUnionMap(spec, port)).rejects.toThrow();
  expect(calls).toBe(1); expect(releases).toBe(1);
});

test('final classification moves matched other answers into group totals once', async () => {
  const spec = parse({ pattern: 'map-reduce', map: { body: 'maker', over: { groups: [['a', 'b']] }, measure: true }, reduce: { strategy: 'concat' } });
  const port: UnionLaunchPort = { manifest: () => [], policy: loadBodyPickPolicy(), ledger: () => [], now: () => 0, picked() {}, async release() {}, async launch() { throw new Error('unexpected'); },
    async launchPool(_pool, env) {
      if (env.prompt.includes('Before the parts start')) return { ok: true, output: '{"groups":[{"name":"G","severity":"high","rule":"late","example":"a"}]}' };
      if (env.prompt.includes('Classify each original answer')) return { ok: true, output: '{"classified":[{"text":"b","group":"G"}]}' };
      return { ok: true, output: '{"groups":[{"name":"G","count":1}],"other":["b"]}' };
    } };
  const result = await runUnionMap(spec, port);
  expect(result.reduction.outcome).toBe('done');
  expect(result.reduction.output).toMatchObject({ groups: [{ name: 'G', count: 2 }], counted: 2, inputCount: 2, classified: [{ text: 'b', group: 'G' }] });
});
