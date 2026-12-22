// CHILD-HARNESS-PARALLEL-BATCH — sim scene through the REAL fleet door (createWorkerFleet ⊕ the registry) with a simulated
// child-harness driver whose capsules are in-memory worktrees. Scene: 5 goals, 2 write the same file, a 16 GiB host.
// Expect: at most 3 capsules at once · the two hot goals run one after another in input order · 5 envelopes · 0 residue.
import { runSimWorlds } from '../ux-sim/sim-world/kernel.js';
import { expect, test } from 'bun:test';
import { EventEmitter } from 'node:events';
import type { ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { driveSiPipeline } from '../self-implement/stages/si-engine.js';
import { graphRunEventLedgerPath, readGraphRunEvents } from '../graph-runner/graph-run-event-ledger.js';
import { createChildHarnessFleetDriver, type ChildHarnessHost } from './fleet-child-harness.js';
import { buildWorkerBrief, resolveBriefPolicy } from './worker-brief.js';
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

// The child process boundary is simulated, but the production child-harness driver and SI graph driver are real.
// The child executes actual runGraph with deterministic step closures; no git, LLM, network or PR is created.
test('sim: fleet child-harness goal persists a real si-pipeline graph run and node lifecycle', async () => {
  const root = mkdtempSync(join(tmpdir(), 'fleet-graph-sim-'));
  const repo = join(root, 'repo'); mkdirSync(repo);
  const store = new WorkerRegistryStore(':memory:');
  let graphRoot = ''; let calls = 0;
  const host: ChildHarnessHost = {
    git: (_cwd, args) => {
      if (args[0] === 'worktree' && args[1] === 'add') mkdirSync(args[4]!, { recursive: true });
      if (args[0] === 'worktree' && args[1] === 'remove') rmSync(args.at(-1)!, { recursive: true, force: true });
      return args[0] === 'rev-parse' ? 'base0\n' : '';
    },
    start(argv, _cwd, env) {
      calls++;
      expect(argv.slice(argv.indexOf('self'), argv.indexOf('self') + 2)).toEqual(['self', 'implement']);
      // a code child receives the goal plus the policy verify_how block — the same brief the driver writes
      expect(readFileSync(argv[argv.indexOf('--feature-file') + 1]!, 'utf8').trim()).toBe(
        buildWorkerBrief({ goal: 'one graph goal', owner: 'sim' }, resolveBriefPolicy()).trim());
      graphRoot = env.ELANOUS_STATE_DIR!;
      const child = new EventEmitter() as EventEmitter & { stdout: EventEmitter; stderr: EventEmitter; kill: () => boolean };
      child.stdout = new EventEmitter(); child.stderr = new EventEmitter(); child.kill = () => true;
      void driveSiPipeline({
        runId: 'fleet-sim', graphStateRoot: graphRoot, hasMainSync: () => false,
        reworkStep: async () => 'implement', implementStep: async () => 'gate',
        gateStep: async () => 'review', reviewStep: async () => 'land',
        enterLandPhase: () => ({ mainSyncStep: async () => 'open-pr', regateStep: async () => 'open-pr',
          openPrStep: async () => 'pr-opened', mergeStep: async () => 'merged',
          getLandResult: () => ({ stage: 'pr-opened', outcome: 'completed', node: 'open-pr', ok: true, prUrl: 'https://github.com/o/r/pull/42', prNumber: 42 }) }),
        getIterationResult: () => undefined,
      }).then(result => {
        child.stdout.emit('data', Buffer.from(JSON.stringify({ ...result, runId: 'fleet-sim' }) + '\n'));
        child.emit('close', 0);
      }, error => { child.stderr.emit('data', Buffer.from(String(error))); child.emit('close', 1); });
      return child as unknown as ChildProcess;
    },
    rssBytes: () => null,
  };
  try {
    const fleet = createWorkerFleet({ store, drivers: [createChildHarnessFleetDriver(host)] });
    const result = await runFleetBatch({ goals: [{ goal: 'one graph goal' }], kind: 'child-harness', params: { repo },
      owner: 'sim', fleet, host: { hostname: 'sim', totalRamMb: 16384, freeRamMb: 16384, cpus: 8, load1: 0 },
      policy: loadFleetBatchPolicy(), sleep: () => new Promise(resolve => setTimeout(resolve, 2)) });
    expect(calls).toBe(1);
    expect(result.envelopes[0]!.state).toBe('done');
    expect(result.envelopes[0]!.summary).toContain('engine graph');
    expect(result.envelopes[0]!.summary).toContain('graph-run si-fleet-sim');
    const state = JSON.parse(readFileSync(join(graphRoot, 'graph-runs', 'si-pipeline', 'si-fleet-sim.json'), 'utf8'));
    expect(state).toMatchObject({ graphId: 'si-pipeline', runId: 'si-fleet-sim', status: 'done' });
    expect(state.path).toEqual(['implement', 'gate', 'review', 'open-pr', 'pr-opened']);
    const events = readGraphRunEvents(graphRunEventLedgerPath(graphRoot, 'si-pipeline', 'si-fleet-sim'));
    for (const node of ['implement', 'gate', 'review', 'open-pr']) {
      expect(events.some(e => e.type === 'node-arrival' && e.source.nodeId === node)).toBe(true);
      expect(events.some(e => e.type === 'node-leave' && e.source.nodeId === node)).toBe(true);
    }
  } finally { store.close(); rmSync(root, { recursive: true, force: true }); }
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
