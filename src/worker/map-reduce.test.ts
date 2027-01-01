// MAP-REDUCE@1 — policy · split · decision · the unit graph through runGraph · a real command shard. Literals (규칙 11).
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { runGraph } from '../graph-runner/runner.js';
import { createMapReduceMapHandler, liveMapReducePorts, mapReduceDecideHandler, parseShardRun } from '../graph-runner/map-reduce-handlers.js';
import { decideMapReduce, loadMapReducePolicy, parseMapReducePolicy, runMapReduce, splitShards } from './map-reduce.js';
import type { ChildResult } from './subagent-scale-out.js';

const policy = loadMapReducePolicy();
const UNIT = join(import.meta.dir, '../../graphs/units/map-reduce.yaml');

describe('policy · split · decision', () => {
  test('graphs/policies/map-reduce.yaml reads as written', () => {
    // compared to an independent parse of the file (no numbers restated here — NUMGUARD)
    const raw = parseYaml(readFileSync(join(import.meta.dir, '../../graphs/policies/map-reduce.yaml'), 'utf8'));
    expect(policy).toEqual({
      split: { defaultStrategy: raw.split.default_strategy, shardSize: raw.split.shard_size, maxShards: raw.split.max_shards },
      retry: { perShard: raw.retry.per_shard, avoidFailedHost: raw.retry.avoid_failed_host },
      decision: { passAtLeast: raw.decision.pass_at_least, refuseBelow: raw.decision.refuse_below },
      reduce: { default: raw.reduce.default }, progress: { everyShards: raw.progress.every_shards },
    });
    expect(() => parseMapReducePolicy({ split: { default_strategy: 'llm' } })).toThrow('split.default_strategy: one of items | groups | given is required');
  });

  test('split: items one per shard · chunks grow past max_shards · groups as given · given shards keep their ids', () => {
    expect(splitShards({ items: ['a', 'b', 'c'] }, policy)).toEqual({ shards: [{ id: 's1', payload: 'a' }, { id: 's2', payload: 'b' }, { id: 's3', payload: 'c' }] });
    const big = splitShards({ items: Array.from({ length: 450 }, (_, i) => i) }, policy) as { shards: { id: string; payload: unknown }[] };
    expect([big.shards.length, big.shards[0]!.payload, big.shards[149]!.payload]).toEqual([150, [0, 1, 2], [447, 448, 449]]);
    expect(splitShards({ strategy: 'groups', groups: [['src/a'], ['src/b', 'src/c']] }, policy)).toEqual({ shards: [{ id: 's1', payload: ['src/a'] }, { id: 's2', payload: ['src/b', 'src/c'] }] });
    expect(splitShards({ strategy: 'given', shards: [{ id: 'core', payload: 1 }, { id: 'ui', payload: 2 }] }, policy)).toEqual({ shards: [{ id: 'core', payload: 1 }, { id: 'ui', payload: 2 }] });
    expect(splitShards({ strategy: 'given', shards: [{ id: 'x' }, { id: 'x' }] }, policy)).toEqual({ error: 'split given: shard ids must be unique' });
    expect(splitShards({ items: [] }, policy)).toEqual({ error: 'split items: input.items must be a non-empty list' });
  });

  test('decision: all ok → pass · ≥ 50% → fallback naming the failed shards · < 50% → refuse', () => {
    const rows = (ok: number, bad: number) => [...Array.from({ length: ok }, (_, i) => ({ shard: `s${i + 1}`, ok: true, output: '', ranOn: 'local', attempts: 1 })),
      ...Array.from({ length: bad }, (_, i) => ({ shard: `f${i + 1}`, ok: false, output: '', ranOn: 'local', attempts: 2 }))];
    expect(decideMapReduce({ ok: 4, failed: 0, cancelled: false, rows: rows(4, 0) }, policy).outcome).toBe('pass');
    expect(decideMapReduce({ ok: 3, failed: 1, cancelled: false, rows: rows(3, 1) }, policy)).toEqual({ outcome: 'fallback', okRatio: 0.75, reason: '3/4 shards ok — failed: f1', failedShards: ['f1'] });
    expect(decideMapReduce({ ok: 1, failed: 3, cancelled: false, rows: rows(1, 3) }, policy)).toEqual({ outcome: 'refuse', okRatio: 0.25, reason: '1/4 shards ok (< 50%)', failedShards: ['f1', 'f2', 'f3'] });
  });

  test('run block: agent or command; anything else refused with one line', () => {
    expect(parseShardRun({ kind: 'command', argv: ['bunx', 'tsc', '-p', '{shard}'] })).toEqual({ kind: 'command', argv: ['bunx', 'tsc', '-p', '{shard}'] });
    expect(parseShardRun({ kind: 'llm' })).toEqual({ error: 'map-reduce: run.kind llm is not agent | command' });
  });
});

describe('the unit graph and the TS door', () => {
  const fake = (fails: string[] = []) => ({
    localCeiling: 2,
    hosts: () => [{ name: 'worker-a', target: 'child-harness' as const, online: true, freeSlots: 2 }],
    runLocal: async (e: { taskId: string; prompt: string; argv?: readonly string[] }): Promise<ChildResult> => ({ ok: !fails.some((f) => e.taskId.startsWith(`${f}#`)), output: `L ${e.prompt}` }),
    runRemote: async (e: { taskId: string; prompt: string }): Promise<ChildResult> => ({ ok: !fails.some((f) => e.taskId.startsWith(`${f}#`)), output: `R ${e.prompt}` }),
  });

  test('graphs/units/map-reduce.yaml through runGraph: 4 shards → pass · 1 shard always failing → fallback', async () => {
    const root = mkdtempSync(join(tmpdir(), 'map-reduce-unit-'));
    try {
      const input = { split: { items: ['a', 'b', 'c', 'd'] }, run: { kind: 'agent', prompt: 'check {shard}' } };
      const ok = await runGraph(UNIT, { input, quiet: true, deps: { root, inProcessHandlers: { 'map-reduce-map': createMapReduceMapHandler(() => fake()), 'map-reduce-decide': mapReduceDecideHandler } } });
      expect(ok.path).toEqual(['map', 'decide', 'pass']);
      const bad = await runGraph(UNIT, { input, quiet: true, deps: { root, inProcessHandlers: { 'map-reduce-map': createMapReduceMapHandler(() => fake(['s3'])), 'map-reduce-decide': mapReduceDecideHandler } } });
      expect(bad.path).toEqual(['map', 'decide', 'fallback']);
      const refused = await runGraph(UNIT, { input: { split: { items: [] }, run: { kind: 'agent', prompt: 'x' } }, quiet: true, deps: { root, inProcessHandlers: { 'map-reduce-map': createMapReduceMapHandler(() => fake()), 'map-reduce-decide': mapReduceDecideHandler } } });
      expect(refused.path).toEqual(['map', 'refuse']);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test('runMapReduce with aggregate@1 reduce: all parts done → done · placement 2 local · 2 remote', async () => {
    const r = await runMapReduce({ split: { items: ['a', 'b', 'c', 'd'] }, run: { kind: 'agent', prompt: 'check {shard}' }, reduce: 'aggregate', ports: fake() });
    expect(r.outcome).toBe('pass');
    expect(r.map!.byHost).toEqual({ local: 2, 'worker-a': 2 });
    expect((r.reduce!.output as { outcome: string }).outcome).toBe('done');
  });

  test('a command shard runs for real locally (live ports, no overflow inside a subagent process)', async () => {
    process.env.ELANOUS_SUBAGENT_DEPTH = '1';
    try {
      const r = await runMapReduce({ split: { strategy: 'groups', groups: ['alpha', 'beta'] }, run: { kind: 'command', argv: ['echo', 'tsc {shard}'] }, ports: await liveMapReducePorts('ours') });
      expect(r.outcome).toBe('pass');
      expect(r.reduce!.output).toEqual(['tsc alpha', 'tsc beta']);
    } finally { delete process.env.ELANOUS_SUBAGENT_DEPTH; }
  });
});

test('remote dispatch carries the map parent universe in the shard envelope', async () => {
  const stamp = { kind: 'test', headSha: 'fixture-head', baseSha: 'fixture-base', patchHash: null,
    patchBytes: 0, configDirId: 'fixture-config', stateRootName: 'fixture-state' } as const;
  const envelopes: unknown[] = [];
  const result = await runMapReduce({
    split: { items: ['shard'] },
    run: { kind: 'agent', prompt: 'Check {shard}' },
    ports: {
      parentUniverse: async () => ({ stamp, patch: null }),
      localCeiling: 0,
      hosts: () => [{ name: 'fixture-worker', target: 'child-harness', online: true, freeSlots: 1 }],
      runLocal: async () => { throw new Error('Expected remote dispatch'); },
      runRemote: async (env) => {
        envelopes.push(env.universe);
        return { ok: true, output: 'done' };
      },
    },
  });
  expect(result.outcome).toBe('pass');
  expect(envelopes).toEqual([stamp]);
});
