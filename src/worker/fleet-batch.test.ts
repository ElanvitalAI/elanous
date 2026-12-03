// CHILD-HARNESS-PARALLEL-BATCH — unit tests. Expected values are independent literals (rule 11), not product constants.
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  batchSlots, hotFileLanes, parseFleetBatchPolicy, placeBatch, runFleetBatch,
  type BatchHost, type FleetBatchPolicy, type RunFleetBatchInput,
} from './fleet-batch.js';

// 출처: 내부 문서 `WORKER-UNIFY` §19-1 (child harness 450MB measured 12-02) · test peak / reserve ported from #42118
const POLICY: FleetBatchPolicy = { capsuleRssMb: 450, testPeakMb: 3100, osReserveMb: 4096, cpuPerCapsule: 1, maxParallel: 8, pollMs: 1, goalTimeoutMin: 90, refuseLocalOnHq: true };
const host = (gib: number, over: Partial<BatchHost> = {}): BatchHost => ({ hostname: 'laptop', totalRamMb: gib * 1024, freeRamMb: gib * 1024, cpus: 16, load1: 0, ...over });

test('the repo policy file carries the batch block with the measured numbers', () => {
  const { policy, errors } = parseFleetBatchPolicy(readFileSync(join(import.meta.dir, '../../graphs/policies/worker-fleet.yaml'), 'utf8'));
  expect(errors).toEqual([]);
  // 출처: 내부 문서 `WORKER-UNIFY` §19-1 (child harness 450MB measured 12-02) · test peak / reserve ported from #42118
  expect(policy).toMatchObject({ capsuleRssMb: 450, testPeakMb: 3100, osReserveMb: 4096, maxParallel: 8, refuseLocalOnHq: true });
});

test('a policy without the batch block is refused with the missing key named', () => {
  expect(parseFleetBatchPolicy('version: 1\n').errors).toEqual(['batch: a mapping is required', 'batch.capsule_rss_mb: a positive integer is required',
    'batch.test_peak_mb: a number ≥ 0 is required', 'batch.os_reserve_mb: a number ≥ 0 is required', 'batch.cpu_per_capsule: a number > 0 is required',
    'batch.max_parallel: a positive integer is required', 'batch.poll_ms: a positive integer is required', 'batch.goal_timeout_min: a positive integer is required',
    'batch.refuse_local_on_hq: true or false is required']);
});

test('RAM slots: 16 GiB → 3 · 32 GiB → 8 · low available RAM and a busy CPU narrow it', () => {
  expect(batchSlots(host(16), POLICY)).toMatchObject({ slots: 3, ramSlots: 3, limitedBy: 'ram', perCapsuleMb: 3550 });
  expect(batchSlots(host(32), POLICY)).toMatchObject({ slots: 8, ramSlots: 8 });
  expect(batchSlots(host(64), POLICY)).toMatchObject({ slots: 8, ramSlots: 17, limitedBy: 'max_parallel' });
  expect(batchSlots(host(32, { freeRamMb: 7200 }), POLICY)).toMatchObject({ slots: 2, limitedBy: 'ram' });
  expect(batchSlots(host(32, { cpus: 8, load1: 6.5 }), POLICY)).toMatchObject({ slots: 1, cpuSlots: 1, limitedBy: 'cpu' });
  expect(batchSlots(host(32), POLICY, 2)).toMatchObject({ slots: 2, llmSlots: 2, limitedBy: 'llm' });
  expect(batchSlots(host(4), POLICY)).toMatchObject({ slots: 0, ramSlots: 0 });
});

test('hot-file lanes: goals sharing a file (also transitively) are one serial lane', () => {
  const lanes = hotFileLanes([
    { goal: 'a', files: ['src/x.ts'] },
    { goal: 'b', files: ['src/y.ts'] },
    { goal: 'c', files: ['src/x.ts', 'src/z.ts'] },
    { goal: 'd' },
    { goal: 'e', files: ['src/z.ts'] },
  ]);
  expect(lanes).toEqual([
    { lane: 'hot:src/x.ts', serial: true, goals: ['g1', 'g3', 'g5'], sharedFiles: ['src/x.ts', 'src/z.ts'] },
    { lane: 'lane:g2', serial: false, goals: ['g2'], sharedFiles: [] },
    { lane: 'lane:g4', serial: false, goals: ['g4'], sharedFiles: [] },
  ]);
});

test('HQ host: placed on the census host with the most idle workers · refused when the census names none · local elsewhere', () => {
  const hq = host(32, { hostname: 'hq-box.tail.ts.net' });
  expect(placeBatch({ host: hq, hqHost: 'hq-box', byHost: { 'hq-box': { idle: 9, working: 0 }, 'side-a': { idle: 1, working: 3 }, 'side-b': { idle: 2, working: 0 } }, policy: POLICY }))
    .toEqual({ mode: 'placed', host: 'side-b', reason: 'hq-box is the HQ host — placed on side-b (census idle 2 · working 0)' });
  expect(placeBatch({ host: hq, hqHost: 'hq-box', byHost: {}, policy: POLICY }))
    .toEqual({ mode: 'refused', reason: 'hq-box is the HQ host — heavy child harnesses do not run here and the worker census names no other host' });
  expect(placeBatch({ host: host(16), hqHost: 'hq-box', byHost: {}, policy: POLICY })).toEqual({ mode: 'local', host: 'laptop' });
  expect(placeBatch({ host: hq, hqHost: 'hq-box', byHost: {}, policy: { ...POLICY, refuseLocalOnHq: false } })).toEqual({ mode: 'local', host: 'hq-box' });
});

/** A fake fleet: each spawn becomes a capsule that ends after `ticks` collects; `fail` goals end not-ok; `throws` goals throw on spawn. */
function fakeFleet(opts: { fail?: string[]; throws?: string[]; refuse?: string[]; leave?: string[]; ticks?: number } = {}) {
  const live = new Map<string, { goal: string; left: number; stopped: boolean }>();
  const worktrees = new Set<string>();
  const order: string[] = [];
  let n = 0; let running = 0; let peak = 0;
  const fleet: RunFleetBatchInput['fleet'] = {
    async spawn(req) {
      if (opts.throws?.includes(req.goal!)) throw new Error('fork failed');
      if (opts.refuse?.includes(req.goal!)) return { ok: false, refused: 'child-harness spawn: no repo', selection: null };
      const id = `capsule:${++n}`;
      live.set(id, { goal: req.goal!, left: opts.ticks ?? 2, stopped: false });
      worktrees.add(id); order.push(req.goal!); running += 1; peak = Math.max(peak, running);
      return { ok: true, workerId: id, driver: 'child-harness', selection: null };
    },
    async collect(id) {
      const c = live.get(id)!;
      if (!c.stopped && --c.left > 0) return { workerId: id, state: 'working', final: false, result: null, tail: null, cleanup: null };
      running -= 1;
      const leave = opts.leave?.includes(c.goal);
      if (!leave) worktrees.delete(id);
      const ok = !c.stopped && !opts.fail?.includes(c.goal);
      return { workerId: id, state: ok ? 'done' : 'failed', final: true, result: { ok, summary: ok ? `did ${c.goal}` : `exit 137 · ${c.goal} killed` }, tail: null,
        cleanup: { salvaged: [], removed: leave ? [] : [id], left: leave ? [{ path: `/wt/${id}`, reason: 'worktree remove failed: busy' }] : [] } };
    },
    async stop(id) { live.get(id)!.stopped = true; return { ok: true, detail: 'stopped' }; },
  };
  return { fleet, worktrees, order, peak: () => peak };
}

const run = (goals: RunFleetBatchInput['goals'], f: ReturnType<typeof fakeFleet>, over: Partial<RunFleetBatchInput> = {}) =>
  runFleetBatch({ goals, kind: 'child-harness', fleet: f.fleet, host: host(16), policy: POLICY, sleep: async () => {}, ...over });

test('a killed child and a thrown spawn do not stop the others · every capsule is cleaned', async () => {
  const f = fakeFleet({ fail: ['b'], throws: ['c'], refuse: ['e'] });
  const r = await run([{ goal: 'a' }, { goal: 'b' }, { goal: 'c' }, { goal: 'd' }, { goal: 'e' }], f);
  expect(r.envelopes.map((e) => [e.id, e.state, e.summary])).toEqual([
    ['g1', 'done', 'did a'], ['g2', 'failed', 'exit 137 · b killed'], ['g3', 'refused', 'spawn threw: fork failed'], ['g4', 'done', 'did d'],
    ['g5', 'refused', 'child-harness spawn: no repo'],
  ]);
  expect(f.worktrees.size).toBe(0);
  expect(r.worktreesLeft).toBe(0);
  expect(r.maxConcurrent).toBeLessThanOrEqual(3);
});

test('a cleanup that leaves a worktree is counted and named', async () => {
  const f = fakeFleet({ leave: ['a'] });
  const r = await run([{ goal: 'a' }, { goal: 'b' }], f);
  expect(r.worktreesLeft).toBe(1);
  expect(r.envelopes[0]!.left).toEqual(['/wt/capsule:1 (worktree remove failed: busy)']);
  expect(r.summary).toContain('worktrees left 1');
});

test('timeout: a capsule past goal_timeout_min is stopped and reported, the batch goes on', async () => {
  const f = fakeFleet({ ticks: 1000 });
  let t = 0;
  const r = await run([{ goal: 'slow' }], f, { now: () => (t += 60_000), policy: { ...POLICY, goalTimeoutMin: 3 } });
  expect(r.envelopes[0]).toMatchObject({ state: 'timeout', summary: 'over 3 min · exit 137 · slow killed' });
  expect(f.worktrees.size).toBe(0);
});

test('stop signal: running capsules are stopped and cleaned · goals not yet started never spawn', async () => {
  const f = fakeFleet({ ticks: 5 });
  const ac = new AbortController();
  let calls = 0;
  const r = await run([{ goal: 'a', files: ['x'] }, { goal: 'b', files: ['x'] }], f, { signal: ac.signal, sleep: async () => { if (++calls === 1) ac.abort(); } });
  expect(r.envelopes.map((e) => e.state)).toEqual(['stopped', 'stopped']);
  expect(r.envelopes[1]!.summary).toBe('batch stopped before this goal started');
  expect(f.order).toEqual(['a']);
  expect(f.worktrees.size).toBe(0);
});

test('HQ host: nothing spawns · every envelope says placed or refused', async () => {
  const f = fakeFleet();
  const hq = host(32, { hostname: 'hq-box' });
  const placed = await run([{ goal: 'a' }], f, { host: hq, hqHost: 'hq-box', byHost: { 'side-a': { idle: 1, working: 0 } } });
  expect(placed.envelopes.map((e) => e.state)).toEqual(['placed']);
  expect(placed.summary).toContain('placed:side-a');
  const refused = await run([{ goal: 'a' }], f, { host: hq, hqHost: 'hq-box' });
  expect(refused.envelopes.map((e) => e.state)).toEqual(['refused']);
  expect(f.order).toEqual([]);
});

test('no RAM slot: refused with the limiting reason, nothing spawned', async () => {
  const f = fakeFleet();
  const r = await run([{ goal: 'a' }], f, { host: host(4) });
  expect(r.envelopes[0]).toMatchObject({ state: 'refused', summary: 'no slot on laptop: limited by ram (ram 0 · cpu 16 · llm —)' });
  expect(f.order).toEqual([]);
});
