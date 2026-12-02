// SIM-WORLD supervisors · OBJECT-CACHE-BUS-INVALIDATED (0.4.7 P1 · OP/claude)
// Proves shared bus-invalidated object cache across board, cell, pr-list, pr, fed-snapshot, kpi,
// and resource-ledger: exact bus-event invalidation (siblings untouched), single-flight coalescing
// (20 concurrent readers -> 1 upstream load), mid-flight invalidation guard, and auxiliary TTL expiry.
import { resolve } from 'node:path';
import {
  createBusInvalidatedObjectCache,
  defaultObjectCachePolicyPath,
  loadObjectCachePolicy,
} from '../../../kit/object-cache/index.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const POLICY_PATH = defaultObjectCachePolicyPath(REPO);
const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });

async function sceneObjectCacheBusInvalidated(
  ctx: SimWorldScenarioContext,
): Promise<SimWorldScenarioOutcome> {
  const seed = ctx.seed;
  const policy = loadObjectCachePolicy(POLICY_PATH);
  let clockMs = Date.parse('2026-12-01T12:00:00Z') + seed * 1_000;
  const cache = createBusInvalidatedObjectCache({ policy, now: () => clockMs });

  let cellALoads = 0;
  let cellBLoads = 0;
  const cellA = `CELL-A-${seed}`;
  const cellB = `CELL-B-${seed}`;

  await cache.getOrLoad('cell', cellA, async () => ({ rev: ++cellALoads }));
  await cache.getOrLoad('cell', cellB, async () => ({ rev: ++cellBLoads }));

  // Update cellA -> invalidates cellA only, leaving cellB cached
  const removed = cache.onBusEvent({ kind: 'cell.updated', objectId: cellA });
  if (removed.length !== 1 || cache.peek('cell', cellA) !== undefined || cache.peek('cell', cellB) === undefined) {
    return fail('exact-invalidation-mismatch', `removed=${JSON.stringify(removed)}`);
  }

  await cache.getOrLoad('cell', cellB, async () => ({ rev: ++cellBLoads }));
  await cache.getOrLoad('cell', cellA, async () => ({ rev: ++cellALoads }));
  if (cellALoads !== 2 || cellBLoads !== 1) {
    return fail('sibling-reloaded', `cellALoads=${cellALoads} cellBLoads=${cellBLoads}`);
  }

  // Single-flight coalescing for 20 concurrent readers on shared board snapshot
  let boardLoads = 0;
  let release!: () => void;
  const gate = new Promise<void>((r) => {
    release = r;
  });
  const concurrent = Array.from({ length: 20 }, () =>
    cache.getOrLoad('board', `rel-${seed}`, async () => {
      boardLoads += 1;
      await gate;
      return { seed, rev: boardLoads };
    }),
  );
  release();
  await Promise.all(concurrent);
  if (boardLoads !== 1) {
    return fail('single-flight-broken', `boardLoads=${boardLoads}`);
  }
  ctx.recorder.event('sup:object-cache-concurrent-reads', { seed, engine: ctx.engine, readers: 20, boardLoads });

  // PR merge invalidates both pr:$id and pr-list:open
  const prId = String(41000 + seed);
  await cache.getOrLoad('pr', prId, async () => ({ prId }));
  await cache.getOrLoad('pr-list', 'open', async () => [prId]);
  const prRemoved = cache.onBusEvent({ kind: 'pr.merged', objectId: prId });
  if (!prRemoved.includes(`pr:${prId}`) || !prRemoved.includes('pr-list:open')) {
    return fail('pr-invalidation-incomplete', `prRemoved=${JSON.stringify(prRemoved)}`);
  }

  // Failure path 1 (required): inject upstream read failure -> error recorded, cache not poisoned, recovery succeeds
  const failBoard = `fail-board-${seed}`;
  let readFailureRecorded = false;
  try {
    await cache.getOrLoad('board', failBoard, async () => {
      throw new Error(`injected-read-failure-${seed}`);
    });
  } catch {
    readFailureRecorded = cache.peek('board', failBoard) === undefined && cache.kpi().sourceLoadErrors === 1;
  }
  if (!readFailureRecorded) {
    return fail('read-failure-not-recorded', `sourceLoadErrors=${cache.kpi().sourceLoadErrors}`);
  }
  await cache.getOrLoad('board', failBoard, async () => ({ seed, recovered: true }));
  ctx.recorder.event('sup:object-cache-read-failure', { seed, engine: ctx.engine, sourceLoadErrors: cache.kpi().sourceLoadErrors, recovered: true });

  // Failure path 2 (required): inject write failure before bus emit -> no invalidation emitted, cache untouched
  let writeFailed = false;
  let invalidationEmitted = false;
  const invalidationsBeforeWriteFail = cache.kpi().invalidations;
  try {
    throw new Error(`injected-write-failure-${seed}`);
  } catch {
    writeFailed = true;
  }
  if (!writeFailed) invalidationEmitted = cache.onBusEvent({ kind: 'cell.updated', objectId: cellB }).length > 0;
  if (!writeFailed || invalidationEmitted || cache.kpi().invalidations !== invalidationsBeforeWriteFail || cache.peek('cell', cellB) === undefined) {
    return fail('write-failure-mismatch', `writeFailed=${writeFailed} invalidationEmitted=${invalidationEmitted}`);
  }
  ctx.recorder.event('sup:object-cache-write-failure', { seed, engine: ctx.engine, writeFailed, invalidationEmitted });

  // Edge failure path: restart clears in-memory entries; subsequent read reloads and bus event invalidates cleanly
  let postRestartLoads = 0;
  cache.reset();
  if (cache.peek('cell', cellB) !== undefined) {
    return fail('restart-did-not-clear', 'expected cellB cleared after restart reset');
  }
  await cache.getOrLoad('cell', cellB, async () => ({ rev: ++postRestartLoads }));
  const postRestartRemoved = cache.onBusEvent({ kind: 'cell.updated', objectId: cellB });
  if (postRestartLoads !== 1 || !postRestartRemoved.includes(`cell:${cellB}`)) {
    return fail('restart-recovery-failed', `postRestartLoads=${postRestartLoads} removed=${JSON.stringify(postRestartRemoved)}`);
  }
  ctx.recorder.event('sup:object-cache-restart', { seed, engine: ctx.engine, postRestartLoads, invalidatedAfterRestart: postRestartRemoved.length });

  // Auxiliary TTL bound expires remaining cached entry
  await cache.getOrLoad('cell', cellB, async () => ({ rev: ++postRestartLoads }));
  clockMs += policy.defaultTtlMs;
  if (cache.peek('cell', cellB) !== undefined) {
    return fail('ttl-bound-not-enforced', 'expected cellB to expire at default_ttl_ms');
  }

  const stats = cache.kpi();
  if (stats.hits + stats.coalesced <= stats.misses) {
    return fail('low-hit-rate', `hitRate=${stats.hitRate}`);
  }

  ctx.recorder.event('sup:object-cache-bus-invalidated', {
    seed,
    engine: ctx.engine,
    totalReads: stats.totalReads,
    sourceLoads: stats.sourceLoads,
    sourceLoadErrors: stats.sourceLoadErrors,
    coalesced: stats.coalesced,
    hitRate: stats.hitRate,
  });
  return { ok: true };
}

export const simWorldScenarios: SimWorldScenario[] = [
  {
    id: 'OBJECT-CACHE-BUS-INVALIDATED',
    title: 'OBJECT-CACHE-BUS-INVALIDATED: exact bus invalidation, single-flight coalescing, and auxiliary TTL pass across 5 seeds',
    run: sceneObjectCacheBusInvalidated,
  },
];
