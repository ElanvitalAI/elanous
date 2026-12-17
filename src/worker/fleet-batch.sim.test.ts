// CHILD-HARNESS-PARALLEL-BATCH — sim scene through the REAL fleet door (createWorkerFleet ⊕ the registry) with a simulated
// child-harness driver whose capsules are in-memory worktrees. Scene: 5 goals, 2 write the same file, a 16 GiB host.
// Expect: at most 3 capsules at once · the two hot goals run one after another in input order · 5 envelopes · 0 residue.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../ux-sim/sim-world/kernel.js';
import { expect, test } from 'bun:test';
import { WorkerRegistryStore } from '../nexus/worker-registry/store.js';
import { createWorkerFleet, type FleetDriver } from './fleet.js';
import { loadFleetBatchPolicy, runFleetBatch } from './fleet-batch.js';

test('sim: 5 goals · 2 share a file · 16 GiB → 3 at once · hot lane in order · all envelopes · 0 worktrees left', async () => {
  const worktrees = new Set<string>();
  const timeline: string[] = [];
  let live = 0; let peak = 0; let seq = 0;
  const capsules = new Map<string, { goal: string; ticks: number }>();
  const driver: FleetDriver = {
    id: 'child-harness',
    async spawn(input) {
      const ref = `c${++seq}`;
      // goals take different lengths so lanes interleave: «long» goals need more collects
      capsules.set(ref, { goal: input.goal!, ticks: input.goal!.includes('long') ? 6 : 2 });
      worktrees.add(`.worktrees/capsule/${ref}`);
      live += 1; peak = Math.max(peak, live);
      timeline.push(`start ${input.goal}`);
      return { ref, registryId: `capsule:${ref}`, adopt: false };
    },
    async collect(ref) {
      const c = capsules.get(ref)!;
      c.ticks -= 1;
      return c.ticks > 0 ? { tail: 'working' } : { tail: 'done', result: { ok: true, summary: `did ${c.goal}` } };
    },
    async stop() { return 'stopped'; },
    async cleanup(ref) {
      const path = `.worktrees/capsule/${ref}`;
      worktrees.delete(path); live -= 1;
      timeline.push(`end ${capsules.get(ref)!.goal}`);
      return { salvaged: [], removed: [path], left: [] };
    },
  };
  const store = new WorkerRegistryStore(':memory:', () => new Date('2026-12-03T00:00:00.000Z'));
  const fleet = createWorkerFleet({ store, drivers: [driver] });
  const r = await runFleetBatch({
    goals: [
      { id: 'edit-a-first', goal: 'edit shared A (long)', files: ['src/shared.ts'] },
      { id: 'other-1', goal: 'other 1 (long)', files: ['src/one.ts'] },
      { id: 'other-2', goal: 'other 2 (long)', files: ['src/two.ts'] },
      { id: 'edit-a-second', goal: 'edit shared A again', files: ['src/shared.ts'] },
      { id: 'other-3', goal: 'other 3', files: ['src/three.ts'] },
    ],
    kind: 'child-harness', params: { repo: '/sim/repo' }, owner: 'sim', fleet,
    host: { hostname: 'one-laptop', totalRamMb: 16384, freeRamMb: 16384, cpus: 8, load1: 0 },
    policy: loadFleetBatchPolicy(), sleep: async () => { await Promise.resolve(); },
  });
  store.close();
  expect(r.plan.slots.slots).toBe(3);
  expect(r.plan.lanes.map((l) => [l.lane, l.goals])).toEqual([
    ['hot:src/shared.ts', ['edit-a-first', 'edit-a-second']], ['lane:other-1', ['other-1']], ['lane:other-2', ['other-2']], ['lane:other-3', ['other-3']],
  ]);
  expect(peak).toBe(3);
  expect(r.maxConcurrent).toBe(3);
  // the second hot goal starts only after the first one ended
  expect(timeline.indexOf('end edit shared A (long)')).toBeLessThan(timeline.indexOf('start edit shared A again'));
  expect(r.envelopes.map((e) => [e.id, e.state, e.summary])).toEqual([
    ['edit-a-first', 'done', 'did edit shared A (long)'], ['other-1', 'done', 'did other 1 (long)'], ['other-2', 'done', 'did other 2 (long)'],
    ['edit-a-second', 'done', 'did edit shared A again'], ['other-3', 'done', 'did other 3'],
  ]);
  expect(worktrees.size).toBe(0);
  expect(r.worktreesLeft).toBe(0);
  expect(fleet.kpi({ landings: 0 })).toMatchObject({ capsulesEnded: 5, worktreesLeft: 0 });
  expect(r.summary).toBe('batch child-harness · goals 5 · slots 3 (ram) · lanes 4 (serial 1) · max concurrent 3 · done 5 · GB·h/PR unmeasured · idle RSS 0.0 MiB · worktrees left 0 · local one-laptop · cost table unmeasured');
});

test('fleet/FLEET-BATCH-REMOTE-CONCURRENCY', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'fleet-batch-remote-concurrency-'));
  try {
    const only = 'FLEET-BATCH-REMOTE-CONCURRENCY';
    const result = await runSimWorlds({
      worldId: 'fleet', seed: 1, engine: 'both', only, stateRoot: universeRoot,
      runId: only, expectBaseFile: null, isolate: 'inline',
    });
    expect(result.scenarios.map(row => [row.engine, row.scenario, row.verdict, row.observedReason]))
      .toEqual([['legacy', only, 'pass', null], ['graph', only, 'pass', null]]);
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
