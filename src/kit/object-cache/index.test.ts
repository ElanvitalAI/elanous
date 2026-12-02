import { describe, expect, test } from 'bun:test';
import { resolve } from 'node:path';
import {
  createBusInvalidatedObjectCache,
  defaultObjectCachePolicyPath,
  loadObjectCachePolicy,
  objectCacheKey,
} from './index.js';

const REPO = resolve(import.meta.dir, '../../..');
const POLICY_PATH = defaultObjectCachePolicyPath(REPO);

describe('OBJECT-CACHE-BUS-INVALIDATED', () => {
  test('loads bus invalidation policy YAML with all shared object kinds', () => {
    const policy = loadObjectCachePolicy(POLICY_PATH);
    expect(policy.version).toBe(1);
    expect(Number.isFinite(policy.defaultTtlMs) && policy.defaultTtlMs > 0).toBe(true); // 출처: graphs/policies/object-cache-invalidation.yaml
    expect(policy.objectKinds).toEqual([
      'board',
      'cell',
      'pr-list',
      'pr',
      'fed-snapshot',
      'kpi',
      'resource-ledger',
    ]);
    expect(policy.invalidationRules['cell.updated']).toEqual([{ kind: 'cell', id: '$objectId' }]);
    expect(policy.invalidationRules['pr.merged']).toEqual([
      { kind: 'pr', id: '$objectId' },
      { kind: 'pr-list', id: 'open' },
    ]);
  });

  test('bus event invalidates only the exact target object and preserves sibling entries', async () => {
    const policy = loadObjectCachePolicy(POLICY_PATH);
    let clock = 1_000;
    const cache = createBusInvalidatedObjectCache({ policy, now: () => clock });

    let loadsA = 0;
    let loadsB = 0;
    expect(await cache.getOrLoad('cell', 'CELL-A', async () => ({ v: ++loadsA }))).toEqual({ v: 1 });
    expect(await cache.getOrLoad('cell', 'CELL-B', async () => ({ v: ++loadsB }))).toEqual({ v: 1 });

    // Cached reads do not hit upstream loader
    expect(await cache.getOrLoad('cell', 'CELL-A', async () => ({ v: ++loadsA }))).toEqual({ v: 1 });
    expect(await cache.getOrLoad('cell', 'CELL-B', async () => ({ v: ++loadsB }))).toEqual({ v: 1 });
    expect(loadsA).toBe(1);
    expect(loadsB).toBe(1);

    // Update CELL-A -> only cell:CELL-A is invalidated; cell:CELL-B stays cached
    const removed = cache.onBusEvent({ kind: 'cell.updated', objectId: 'CELL-A' });
    expect(removed).toEqual([objectCacheKey('cell', 'CELL-A')]);
    expect(cache.peek('cell', 'CELL-A')).toBeUndefined();
    expect(cache.peek<{ v: number }>('cell', 'CELL-B')).toEqual({ v: 1 });

    expect(await cache.getOrLoad('cell', 'CELL-B', async () => ({ v: ++loadsB }))).toEqual({ v: 1 });
    expect(await cache.getOrLoad('cell', 'CELL-A', async () => ({ v: ++loadsA }))).toEqual({ v: 2 });
    expect(loadsA).toBe(2);
    expect(loadsB).toBe(1);
  });

  test('composite bus events invalidate mapped object and container (cell+board, pr+pr-list)', async () => {
    const policy = loadObjectCachePolicy(POLICY_PATH);
    const cache = createBusInvalidatedObjectCache({ policy, now: () => 5_000 });

    await cache.getOrLoad('cell', 'C1', async () => 'c1');
    await cache.getOrLoad('board', '0.4.7', async () => 'b47');
    await cache.getOrLoad('board', '0.4.6', async () => 'b46');
    await cache.getOrLoad('pr', '41436', async () => 'pr1');
    await cache.getOrLoad('pr-list', 'open', async () => ['41436']);

    const cellRemoved = cache.onBusEvent({ kind: 'cell.claimed', objectId: 'C1', scopeId: '0.4.7' });
    expect(cellRemoved).toEqual(['cell:C1', 'board:0.4.7']);
    expect(cache.peek<string>('board', '0.4.6')).toBe('b46');

    const prRemoved = cache.onBusEvent({ kind: 'pr.merged', objectId: '41436' });
    expect(prRemoved).toEqual(['pr:41436', 'pr-list:open']);
    expect(cache.peek('pr', '41436')).toBeUndefined();
    expect(cache.peek('pr-list', 'open')).toBeUndefined();
  });

  test('single-flight coalescing collapses 20 concurrent readers to 1 upstream load', async () => {
    const policy = loadObjectCachePolicy(POLICY_PATH);
    const cache = createBusInvalidatedObjectCache({ policy, now: () => 10_000 });

    let sourceCalls = 0;
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });

    const readers = Array.from({ length: 20 }, () =>
      cache.getOrLoad('fed-snapshot', 'global', async () => {
        sourceCalls += 1;
        await gate;
        return { rev: sourceCalls };
      }),
    );

    release();
    const results = await Promise.all(readers);
    expect(sourceCalls).toBe(1);
    expect(results.every((r) => r.rev === 1)).toBe(true);

    const stats = cache.kpi();
    expect(stats.totalReads).toBe(20);
    expect(stats.sourceLoads).toBe(1);
    expect(stats.coalesced).toBe(19);
    expect(stats.hitRate).toBeCloseTo(19 / 20, 5);
  });

  test('mid-flight bus invalidation prevents stale value from poisoning cache', async () => {
    const policy = loadObjectCachePolicy(POLICY_PATH);
    const cache = createBusInvalidatedObjectCache({ policy, now: () => 20_000 });

    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    let loads = 0;

    const first = cache.getOrLoad('kpi', 'daily', async () => {
      loads += 1;
      await gate;
      return { stale: true };
    });

    // Event arrives while first load is in flight
    cache.onBusEvent({ kind: 'kpi.recorded', objectId: 'daily' });
    release();

    expect(await first).toEqual({ stale: true });
    // Stale result must NOT have populated the cache
    expect(cache.peek('kpi', 'daily')).toBeUndefined();

    const second = await cache.getOrLoad('kpi', 'daily', async () => {
      loads += 1;
      return { stale: false };
    });
    expect(second).toEqual({ stale: false });
    expect(loads).toBe(2);
    expect(cache.peek<{ stale: boolean }>('kpi', 'daily')).toEqual({ stale: false });
  });

  test('auxiliary TTL safety bound expires entries when clock reaches default_ttl_ms', async () => {
    const policy = loadObjectCachePolicy(POLICY_PATH);
    let clock = 100_000;
    const cache = createBusInvalidatedObjectCache({ policy, now: () => clock });

    let loads = 0;
    expect(await cache.getOrLoad('resource-ledger', 'fleet', async () => ({ n: ++loads }))).toEqual({ n: 1 });

    clock += policy.defaultTtlMs - 1;
    expect(await cache.getOrLoad('resource-ledger', 'fleet', async () => ({ n: ++loads }))).toEqual({ n: 1 });
    expect(loads).toBe(1);

    clock += 1;
    expect(cache.peek('resource-ledger', 'fleet')).toBeUndefined();
    expect(await cache.getOrLoad('resource-ledger', 'fleet', async () => ({ n: ++loads }))).toEqual({ n: 2 });
    expect(loads).toBe(2);
  });

  test('upstream read failure increments sourceLoadErrors without poisoning cache and recovers on next read', async () => {
    const policy = loadObjectCachePolicy(POLICY_PATH);
    const cache = createBusInvalidatedObjectCache({ policy, now: () => 200_000 });

    let readCalls = 0;
    await expect(Promise.all([
      cache.getOrLoad('board', '0.4.7', async () => {
        readCalls += 1;
        throw new Error('upstream-read-failed');
      }),
      cache.getOrLoad('board', '0.4.7', async () => {
        readCalls += 1;
        return { recovered: true };
      }),
    ])).rejects.toThrow('upstream-read-failed');

    expect(readCalls).toBe(1);
    expect(cache.peek('board', '0.4.7')).toBeUndefined();
    expect(cache.kpi().sourceLoadErrors).toBe(1);

    const recovered = await cache.getOrLoad('board', '0.4.7', async () => {
      readCalls += 1;
      return { recovered: true };
    });
    expect(recovered).toEqual({ recovered: true });
    expect(readCalls).toBe(2);
  });

  test('write failure that emits no bus event keeps cached value intact and records zero invalidations', async () => {
    const policy = loadObjectCachePolicy(POLICY_PATH);
    const cache = createBusInvalidatedObjectCache({ policy, now: () => 300_000 });

    await cache.getOrLoad('cell', 'CELL-W', async () => ({ status: 'yellow' }));
    let invalidationEmitted = false;
    const writeWithBus = async (failWrite: boolean) => {
      if (failWrite) throw new Error('write-failed');
      cache.onBusEvent({ kind: 'cell.updated', objectId: 'CELL-W' });
      invalidationEmitted = true;
    };

    await expect(writeWithBus(true)).rejects.toThrow('write-failed');
    expect(invalidationEmitted).toBe(false);
    expect(cache.kpi().invalidations).toBe(0);
    expect(cache.peek<{ status: string }>('cell', 'CELL-W')).toEqual({ status: 'yellow' });
  });

  test('restart reset clears entries and invalidates wildcard prefix cleanly', async () => {
    const policy = loadObjectCachePolicy(POLICY_PATH);
    const cache = createBusInvalidatedObjectCache({ policy, now: () => 400_000 });

    let loads = 0;
    await cache.getOrLoad('board', '2026-12-01', async () => ({ v: ++loads }));
    await cache.getOrLoad('board', '2026-12-02', async () => ({ v: ++loads }));
    expect(cache.onBusEvent({ kind: 'board.updated', objectId: '*' })).toEqual(['board:*']);
    expect(cache.kpi().invalidations).toBe(2);

    await cache.getOrLoad('board', '2026-12-02', async () => ({ v: ++loads }));
    expect(cache.peek<{ v: number }>('board', '2026-12-02')).toEqual({ v: 3 });

    cache.reset();
    expect(cache.peek('board', '2026-12-02')).toBeUndefined();
    expect(await cache.getOrLoad('board', '2026-12-02', async () => ({ v: ++loads }))).toEqual({ v: 4 });
    expect(cache.onBusEvent({ kind: 'board.updated', objectId: '2026-12-02' })).toEqual(['board:2026-12-02']);
  });
});
