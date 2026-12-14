// CHILD-HARNESS-PARALLEL-BATCH — unit tests. Expected values are independent literals (rule 11), not product constants.
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { simWorldScenarios as claimScenes } from '../ux-sim/sim-world/fleet/fleet-batch-cell-claim-dedupe.js';
import { simWorldScenarios as remoteScenes } from '../ux-sim/sim-world/fleet/child-harness-batch-remote-spawn.js';
import { replaySlotWait } from '../ux-sim/sim-world/fleet/fleet-batch-slot-wait-remeasure.js';
import type { SimWorldScenarioContext } from '../ux-sim/sim-world/types.js';
import { join } from 'node:path';
import {
  accountGateSlots, batchBrainPayer, batchSlots, batchSummaryLine, hotFileLanes, parseFleetBatchPolicy, placeBatch, planFleetBatch, runFleetBatch,
  type BatchHost, type FleetBatchPolicy, type RunFleetBatchInput,
} from './fleet-batch.js';

// 출처: 내부 문서 `WORKER-UNIFY` §19-1 (child harness 450MB measured 12-02) · test peak / reserve ported from #42118
const POLICY: FleetBatchPolicy = { capsuleRssMb: 450, testPeakMb: 3100, osReserveMb: 4096, cpuPerCapsule: 1, pollMs: 1, goalTimeoutMin: 90, refuseLocalOnHq: true };
const host = (gib: number, over: Partial<BatchHost> = {}): BatchHost => ({ hostname: 'laptop', totalRamMb: gib * 1024, freeRamMb: gib * 1024, cpus: 16, load1: 0, ...over });
// 출처: #42726 fixture capsule — 1 GiB peak RSS × 60 min = exactly 1 GB·h (sample numbers, not policy)
const ONE_GB_HOUR = { rss_mb: 1024, minutes: 60 };

test('the repo policy file carries the batch block with the measured numbers', () => {
  const { policy, errors } = parseFleetBatchPolicy(readFileSync(join(import.meta.dir, '../../graphs/policies/worker-fleet.yaml'), 'utf8'));
  expect(errors).toEqual([]);
  // 출처: 내부 문서 `WORKER-UNIFY` §19-1 (child harness 450MB measured 12-02) · test peak / reserve ported from #42118
  expect(policy).toMatchObject({ capsuleRssMb: 450, testPeakMb: 3100, osReserveMb: 4096, gateReserve: { minCpus: 16, cpus: 4 }, refuseLocalOnHq: true });
});

test('uncapped policy parses without max_parallel and slots are min(ram, cpu, llm)', () => {
  const text = readFileSync(join(import.meta.dir, '../../graphs/policies/worker-fleet.yaml'), 'utf8');
  expect(text).not.toMatch(/^\s+max_parallel:/m);
  const { policy, errors } = parseFleetBatchPolicy(text);
  expect(errors).toEqual([]);
  expect(policy).not.toHaveProperty('maxParallel');
  expect(batchSlots(host(128, { cpus: 32, load1: 10 }), policy!)).toMatchObject({ slots: 18, limitedBy: 'cpu' });
  expect(batchSlots(host(128, { cpus: 32, load1: 10 }), policy!, 11)).toMatchObject({ slots: 11, limitedBy: 'llm' });
  expect(batchSlots(host(16, { cpus: 32, load1: 10 }), policy!, 11)).toMatchObject({ slots: 3, limitedBy: 'ram' });
});

test('legacy max_parallel is rejected with migration guidance', () => {
  const text = readFileSync(join(import.meta.dir, '../../graphs/policies/worker-fleet.yaml'), 'utf8');
  const result = parseFleetBatchPolicy(text.replace(/^batch:/m, 'batch:\n  max_parallel: 8'));
  expect(result.policy).toBeNull();
  expect(result.errors).toContain('batch.max_parallel: unsupported; remove this setting and use RAM, CPU and LLM capacity');
});

test('a policy without the batch block is refused with the missing key named', () => {
  expect(parseFleetBatchPolicy('version: 1\n').errors).toEqual(['batch: a mapping is required', 'batch.capsule_rss_mb: a positive integer is required',
    'batch.test_peak_mb: a number ≥ 0 is required', 'batch.os_reserve_mb: a number ≥ 0 is required', 'batch.cpu_per_capsule: a number > 0 is required',
    'batch.poll_ms: a positive integer is required', 'batch.goal_timeout_min: a positive integer is required',
    'batch.refuse_local_on_hq: true or false is required']);
});

test('RAM slots: 16 GiB → 3 · 32 GiB → 8 · low available RAM and a busy CPU narrow it', () => {
  expect(batchSlots(host(16), POLICY)).toMatchObject({ slots: 3, ramSlots: 3, limitedBy: 'ram', perCapsuleMb: 3550 });
  expect(batchSlots(host(32), POLICY)).toMatchObject({ slots: 8, ramSlots: 8 });
  expect(batchSlots(host(64), POLICY)).toMatchObject({ slots: 16, ramSlots: 17, limitedBy: 'cpu' });
  expect(batchSlots(host(32, { freeRamMb: 7200 }), POLICY)).toMatchObject({ slots: 2, limitedBy: 'ram' });
  expect(batchSlots(host(32, { cpus: 8, load1: 6.5 }), POLICY)).toMatchObject({ slots: 1, cpuSlots: 1, limitedBy: 'cpu' });
  expect(batchSlots(host(32), POLICY, 2)).toMatchObject({ slots: 2, llmSlots: 2, limitedBy: 'llm' });
  expect(batchSlots(host(4), POLICY)).toMatchObject({ slots: 0, ramSlots: 0 });
});

test('FLEET-GATE-RESERVE: a gate-class host keeps 4 cores for gates — 32 cores at load 20 → 8 · at load 28 → 0 · an 8-core machine keeps all', () => {
  // the shipped reserve (worker-fleet.yaml batch.gate_reserve) — not a literal here
  const p = { ...POLICY, gateReserve: parseFleetBatchPolicy(readFileSync(join(import.meta.dir, '../../graphs/policies/worker-fleet.yaml'), 'utf8')).policy!.gateReserve };
  expect(batchSlots(host(64, { cpus: 32, load1: 20 }), p)).toMatchObject({ cpuSlots: 8 });
  expect(batchSlots(host(64, { cpus: 32, load1: 28 }), p)).toMatchObject({ slots: 0, cpuSlots: 0, limitedBy: 'cpu' });
  expect(batchSlots(host(64, { cpus: 32, load1: 28 }), POLICY)).toMatchObject({ cpuSlots: 4 });
  expect(batchSlots(host(32, { cpus: 8, load1: 2 }), p)).toMatchObject({ cpuSlots: 6 });
  expect(parseFleetBatchPolicy(readFileSync(join(import.meta.dir, '../../graphs/policies/worker-fleet.yaml'), 'utf8').replace('gate_reserve: { min_cpus: 16, cpus: 4 }', 'gate_reserve: { min_cpus: 16, cpus: -1 }')).errors).toEqual(['batch.gate_reserve.cpus: a number ≥ 0 is required']);
});

test('ELAN-LIGHT-BODY-SLOTS: a document Elan on a loaded HQ (load 88 on 18 cores) still gets slots — RAM and LLM gate it, the load does not', () => {
  // the shipped light block (worker-fleet.yaml batch.light_bodies) — not a literal here
  const shipped = parseFleetBatchPolicy(readFileSync(join(import.meta.dir, '../../graphs/policies/worker-fleet.yaml'), 'utf8')).policy!;
  expect(shipped.lightBodies?.kinds).toEqual(['document', 'data', 'media']);
  const hq = host(64, { cpus: 18, load1: 88 }); // 출처: 12-06 17:16 mshq uptime (load 88.53 · 18 cores) — the lecture-prep refusal
  expect(batchSlots(hq, shipped)).toMatchObject({ slots: 0, limitedBy: 'cpu' });           // a code capsule: refused as before
  expect(batchSlots(hq, shipped, null, 'code')).toMatchObject({ slots: 0, limitedBy: 'cpu' });
  expect(batchSlots(hq, shipped, null, 'document')).toMatchObject({ slots: 136, limitedBy: 'ram', perCapsuleMb: shipped.lightBodies!.capsuleRssMb });
  expect(batchSlots(host(64, { cpus: 18, load1: 88, freeRamMb: 900 }), shipped, null, 'data')).toMatchObject({ slots: 2, limitedBy: 'ram' });
  expect(batchSlots(hq, POLICY, null, 'document')).toMatchObject({ slots: 0, limitedBy: 'cpu' }); // no light block = every body is a capsule
  expect(parseFleetBatchPolicy(readFileSync(join(import.meta.dir, '../../graphs/policies/worker-fleet.yaml'), 'utf8').replace('light_bodies: { kinds: [document, data, media], capsule_rss_mb: 450 }', 'light_bodies: { kinds: [], capsule_rss_mb: 0 }')).errors)
    .toEqual(['batch.light_bodies.kinds: a non-empty list of deliverable kinds is required', 'batch.light_bodies.capsule_rss_mb: a positive integer is required']);
});

test('only confirmed output PRs count, not references or repeated output mentions', () => {
  const plan = planFleetBatch({ goals: [{ goal: 'change' }, { goal: 'repeat' }], kind: 'child-harness', host: host(16), policy: POLICY });
  const measurement = { driver: 'child-harness', ...ONE_GB_HOUR, source: 'test' };
  const envelopes = [
    { id: 'g1', goal: 'change', lane: 'a', workerId: 'w1', state: 'done' as const, summary: 'output https://github.com/o/r/pull/10, reference https://github.com/o/r/pull/99', left: [], measurement, outputPr: 'o/r#10' },
    { id: 'g2', goal: 'repeat', lane: 'b', workerId: 'w2', state: 'done' as const, summary: 'https://github.com/o/r/pull/10 again', left: [], measurement, outputPr: 'o/r#10' },
  ];
  expect(batchSummaryLine(plan, envelopes, 2, 0)).toContain('GB·h/PR 2.0000');
});

test('batchSummaryLine contains literal refused and done counts', () => {
  const plan = planFleetBatch({ goals: [{ goal: 'alpha' }, { goal: 'beta' }, { goal: 'gamma' }], kind: 'child-harness', host: host(16), policy: POLICY });
  const summary = batchSummaryLine(plan, [
    { id: 'g1', goal: 'alpha', lane: 'lane:g1', workerId: null, state: 'refused', summary: '', left: [] },
    { id: 'g2', goal: 'beta', lane: 'lane:g2', workerId: null, state: 'done', summary: '', left: [] },
    { id: 'g3', goal: 'gamma', lane: 'lane:g3', workerId: null, state: 'done', summary: '', left: [] },
  ], 2, 0);
  expect(summary).toContain('refused 1');
  expect(summary).toContain('done 2');
});

test('batchSummaryLine reports one refused and two done envelopes', () => {
  const plan = planFleetBatch({ goals: [{ goal: 'red' }, { goal: 'green' }, { goal: 'blue' }], kind: 'child-harness', host: host(16), policy: POLICY });
  const line = batchSummaryLine(plan, [
    { id: 'g1', goal: 'red', lane: 'lane:g1', workerId: null, state: 'refused', summary: '', left: [] },
    { id: 'g2', goal: 'green', lane: 'lane:g2', workerId: null, state: 'done', summary: '', left: [] },
    { id: 'g3', goal: 'blue', lane: 'lane:g3', workerId: null, state: 'done', summary: '', left: [] },
  ], 2, 0);
  expect(line).toContain('refused 1');
  expect(line).toContain('done 2');
});

test('batch summary counts one refused and two done envelopes', () => {
  const goals = [{ goal: 'a' }, { goal: 'b' }, { goal: 'c' }];
  const plan = planFleetBatch({ goals, kind: 'child-harness', host: host(16), policy: POLICY });
  const line = batchSummaryLine(plan, [
    { id: 'g1', goal: 'a', lane: 'lane:g1', workerId: null, state: 'refused', summary: '', left: [] },
    { id: 'g2', goal: 'b', lane: 'lane:g2', workerId: null, state: 'done', summary: '', left: [] },
    { id: 'g3', goal: 'c', lane: 'lane:g3', workerId: null, state: 'done', summary: '', left: [] },
  ], 2, 0);
  expect(line).toContain('refused 1');
  expect(line).toContain('done 2');
});

test('batch summary includes refused and done counts for three envelopes', () => {
  const plan = planFleetBatch({ goals: [{ goal: 'first' }, { goal: 'second' }, { goal: 'third' }], kind: 'child-harness', host: host(16), policy: POLICY });
  const summary = batchSummaryLine(plan, [
    { id: 'g1', goal: 'first', lane: 'lane:g1', workerId: null, state: 'refused', summary: '', left: [] },
    { id: 'g2', goal: 'second', lane: 'lane:g2', workerId: null, state: 'done', summary: '', left: [] },
    { id: 'g3', goal: 'third', lane: 'lane:g3', workerId: null, state: 'done', summary: '', left: [] },
  ], 2, 0);
  expect(summary).toContain('refused 1');
  expect(summary).toContain('done 2');
});

test('batchSummaryLine reports refused 1 and done 2 for three envelopes', () => {
  const plan = planFleetBatch({ goals: [{ goal: 'one' }, { goal: 'two' }, { goal: 'three' }], kind: 'child-harness', host: host(16), policy: POLICY });
  const line = batchSummaryLine(plan, [
    { id: 'g1', goal: 'one', lane: 'lane:g1', workerId: null, state: 'refused', summary: '', left: [] },
    { id: 'g2', goal: 'two', lane: 'lane:g2', workerId: null, state: 'done', summary: '', left: [] },
    { id: 'g3', goal: 'three', lane: 'lane:g3', workerId: null, state: 'done', summary: '', left: [] },
  ], 2, 0);
  expect(line).toContain('refused 1');
  expect(line).toContain('done 2');
});

test('batchSummaryLine includes literal counts for one refusal and two completions', () => {
  const plan = planFleetBatch({ goals: [{ goal: 'alpha' }, { goal: 'beta' }, { goal: 'gamma' }], kind: 'child-harness', host: host(16), policy: POLICY });
  const line = batchSummaryLine(plan, [
    { id: 'g1', goal: 'alpha', lane: 'lane:g1', workerId: null, state: 'refused', summary: '', left: [] },
    { id: 'g2', goal: 'beta', lane: 'lane:g2', workerId: null, state: 'done', summary: '', left: [] },
    { id: 'g3', goal: 'gamma', lane: 'lane:g3', workerId: null, state: 'done', summary: '', left: [] },
  ], 2, 0);
  expect(line).toContain('refused 1');
  expect(line).toContain('done 2');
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
        cleanup: { salvaged: [], removed: leave ? [] : [id], left: leave ? [{ path: `/wt/${id}`, reason: 'worktree remove failed: busy' }] : [] },
        measurement: { driver: 'child-harness', ...ONE_GB_HOUR, source: 'fake rss' } };
    },
    async stop(id) { live.get(id)!.stopped = true; return { ok: true, detail: 'stopped' }; },
  };
  return { fleet, worktrees, order, peak: () => peak };
}

const run = (goals: RunFleetBatchInput['goals'], f: ReturnType<typeof fakeFleet>, over: Partial<RunFleetBatchInput> = {}) =>
  runFleetBatch({ goals, kind: 'child-harness', fleet: f.fleet, host: host(16), policy: POLICY, sleep: async () => {}, ...over });

test('three capsules record measured cost and report cleanup leak red', async () => {
  const f = fakeFleet({ leave: ['b'] });
  const r = await run([{ goal: 'a' }, { goal: 'b' }, { goal: 'c' }], f);
  expect(r.summary).toContain('GB·h/PR');
  expect(r.summary).toContain('idle RSS');
  expect(r.summary).toContain('worktrees left 1');
  expect(r.summary).toContain('RED');
  expect(r.summary).toContain('GB·h/PR unmeasured');
  expect(r.envelopes.map((e) => e.measurement)).toEqual(Array(3).fill({ driver: 'child-harness', ...ONE_GB_HOUR, source: 'fake rss' }));
  const clean = await run([{ goal: 'a' }, { goal: 'b' }, { goal: 'c' }], fakeFleet());
  expect(clean.summary).toContain('worktrees left 0');
  expect(clean.summary).not.toContain('RED');
});

test('GB-hours per PR uses measured capsules and distinct PR links, never missing samples', () => {
  const plan = planFleetBatch({ goals: [{ goal: 'a' }], kind: 'child-harness', host: host(16), policy: POLICY });
  const e = { id: 'g1', goal: 'a', lane: 'lane:g1', workerId: 'w', state: 'done' as const, outputPr: 'o/r#42', summary: 'https://github.com/o/r/pull/42', left: [], measurement: { driver: 'child-harness', ...ONE_GB_HOUR, source: 'sample' } };
  expect(batchSummaryLine(plan, [e], 1, 0, 1048576)).toContain('GB·h/PR 1.0000 · idle RSS 1.0 MiB · worktrees left 0');
  expect(batchSummaryLine(plan, [{ ...e, measurement: { ...e.measurement, rss_mb: null } }], 1, 0)).toContain('GB·h/PR unmeasured');
  expect(batchSummaryLine(plan, [{ ...e, state: 'failed' }], 1, 0)).toContain('GB·h/PR unmeasured');
  expect(batchSummaryLine(plan, [{ ...e, measurement: { ...e.measurement, minutes: NaN } }], 1, 0)).toContain('GB·h/PR unmeasured');
});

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

test('a placed child-harness batch uses the selected host for spawn, completion and stop', async () => {
  const local = fakeFleet();
  const remote = fakeFleet({ ticks: 5 });
  const abort = new AbortController();
  const selected: string[] = [];
  const result = await run([{ goal: 'remote goal' }], local, {
    host: host(32, { hostname: 'hq-box' }), hqHost: 'hq-box',
    byHost: { 'side-a': { idle: 1, working: 0 }, 'side-b': { idle: 2, working: 0 } },
    remoteFleet: (name) => { selected.push(name); return remote.fleet; },
    signal: abort.signal, sleep: async () => { abort.abort(); },
  });
  expect(selected).toEqual(['side-b']);
  expect(local.order).toEqual([]);
  expect(remote.order).toEqual(['remote goal']);
  expect(result.envelopes[0]?.state).toBe('stopped');
  expect(remote.worktrees.size).toBe(0);
});

test('uncapped batch preserves the remote-spawn and cell-claim scenes', async () => {
  for (const scenario of [remoteScenes[0]!, claimScenes[0]!]) {
    const root = mkdtempSync(join(tmpdir(), 'fleet-batch-scene-'));
    try {
      const context = { universeRoot: root, recorder: { event: () => undefined, step: () => undefined } } as unknown as SimWorldScenarioContext;
      expect(await scenario.run(context)).toEqual({ ok: true });
    } finally { rmSync(root, { recursive: true, force: true }); }
  }
});

// FLEET-BATCH-SLOT-WAIT-REMEASURE (0.4.12 P0 · 12-11 07:59 minim5 · 09:23 msb1: 12 goals refused at once on a single measure)
test('FLEET-BATCH-SLOT-WAIT-REMEASURE: the repo policy carries slot_wait · a bad block is named', () => {
  const text = readFileSync(join(import.meta.dir, '../../graphs/policies/worker-fleet.yaml'), 'utf8');
  expect(parseFleetBatchPolicy(text).policy?.slotWait).toEqual({ maxMin: 20, remeasureSec: 60 });
  const bad = parseFleetBatchPolicy(text.replace(/slot_wait: \{[^}]*\}/, 'slot_wait: { max_min: -1, remeasure_sec: 0 }'));
  expect(bad.errors).toEqual(['batch.slot_wait.max_min: a number ≥ 0 is required', 'batch.slot_wait.remeasure_sec: a positive integer is required']);
});

describe('FLEET-BATCH-SLOT-WAIT-REMEASURE: 0 slots → wait and re-measure', () => {
  // 8 cores (no gate reserve) · load 8 → 0 CPU slots · load 5 → 3
  const WAIT: FleetBatchPolicy = { ...POLICY, slotWait: { maxMin: 20, remeasureSec: 60 } };
  const run = async (policy: FleetBatchPolicy, loads: (call: number) => number, collectsPerGoal = 3, measureMs = 0) => {
    let t = 0; let running = 0; let peak = 0; let spawned = 0; let calls = 0; let seq = 0;
    const order: string[] = [];
    const ticks = new Map<string, number>();
    const fleet: RunFleetBatchInput['fleet'] = {
      async spawn(req) { const id = `w${++seq}`; ticks.set(id, collectsPerGoal); spawned += 1; running += 1; peak = Math.max(peak, running); order.push(`${req.goal}@${calls}`); return { ok: true, workerId: id, driver: 'child-harness', selection: null }; },
      async collect(id) {
        const left = ticks.get(id)! - 1; ticks.set(id, left);
        if (left > 0) return { workerId: id, state: 'working', final: false, result: null, tail: 'working', cleanup: null };
        running -= 1;
        return { workerId: id, state: 'done', final: true, result: { ok: true, summary: 'ok' }, tail: null, cleanup: { salvaged: [], removed: [id], left: [] } };
      },
      async stop() { return { ok: true, detail: 'stopped' }; },
    };
    const goals = Array.from({ length: 6 }, (_, i) => ({ id: `g${i + 1}`, goal: `goal ${i + 1}` }));
    const r = await runFleetBatch({ goals, kind: 'child-harness', fleet, policy, hqHost: null,
      host: { hostname: 'm', totalRamMb: 65536, freeRamMb: 65536, cpus: 8, load1: 8 },
      remeasureHost: () => { calls += 1; t += measureMs; return { hostname: 'm', totalRamMb: 65536, freeRamMb: 65536, cpus: 8, load1: loads(calls) }; },
      now: () => t, sleep: async (ms) => { t += ms; } });
    return { r, peak, spawned, calls, order, elapsedMs: t };
  };

  test('without slot_wait (the old one-shot): every goal refused «no-slot», nothing re-measured', async () => {
    const { r, spawned, calls } = await run(POLICY, () => 5);
    expect(r.envelopes.map((e) => [e.state, e.refusal])).toEqual(Array(6).fill(['refused', 'no-slot']));
    expect(spawned).toBe(0);
    expect(calls).toBe(0);
  });

  test('0 → re-measured 3 → exactly 3 start · the other 3 wait and run on the held slots · none refused', async () => {
    const { r, peak, spawned, order } = await run(WAIT, (n) => (n === 1 ? 5 : 8));
    expect(order.slice(0, 3)).toEqual(['goal 1@1', 'goal 2@1', 'goal 3@1']);
    expect(peak).toBe(3);
    expect(spawned).toBe(6);
    expect(r.envelopes.every((e) => e.state === 'done' && e.refusal === undefined)).toBe(true);
  });

  test('the host never frees room → after max_min every goal is refused «slot-timeout» (measures at 1…19 min · none at the 20-min deadline)', async () => {
    const { r, spawned, calls, elapsedMs } = await run(WAIT, () => 8);
    expect(elapsedMs).toBe(1_200_000); // exactly the 20-min deadline
    expect(spawned).toBe(0);
    expect(calls).toBe(19);
    expect(r.envelopes.map((e) => [e.state, e.refusal])).toEqual(Array(6).fill(['refused', 'slot-timeout']));
    expect(r.envelopes[0]!.summary).toStartWith('slot-timeout: no slot on m within 20 min');
  });

  test('a max_min shorter than one tick ends at the deadline — nothing starts after it, even if room appears then', async () => {
    // 0.5 min < 60 s: one sleep of 30 s, then the deadline — a measure that would show room is never taken
    const { r, spawned, calls, elapsedMs } = await run({ ...WAIT, slotWait: { maxMin: 0.5, remeasureSec: 60 } }, () => 5);
    expect(elapsedMs).toBe(30_000); // refused at the 30 s deadline, not after a full 60 s tick
    expect(calls).toBe(0);
    expect(spawned).toBe(0);
    expect(r.envelopes.map((e) => e.refusal)).toEqual(Array(6).fill('slot-timeout'));
  });

  test('a host read that runs across the deadline starts nothing — the room it shows comes too late', async () => {
    // max 2 min · tick 60 s: the measure at 60 s takes 61 s (ends at 121 s > the 120 s deadline) and reads room 3 — nothing may start
    const { r, spawned, calls } = await run({ ...WAIT, slotWait: { maxMin: 2, remeasureSec: 60 } }, () => 5, 3, 61_000);
    expect(calls).toBe(1);
    expect(spawned).toBe(0);
    expect(r.envelopes.map((e) => e.refusal)).toEqual(Array(6).fill('slot-timeout'));
  });

  test('a lane started a tick ago is subtracted from the next measure (load1 lags) — no double start on stale room', async () => {
    // 1st measure 3 free → 3 start · 2nd still reads 3 free (lagging load) → 3 − 3 = 0 more · peak stays 3
    const { peak } = await run(WAIT, (n) => (n <= 2 ? 5 : 8), 400);
    expect(peak).toBe(3);
  });

  test('12-11 07:59 minim5 replay (repo policy): 12 done, 3 at once · old one-shot refuses 12 · starved host ends slot-timeout', async () => {
    const text = readFileSync(join(import.meta.dir, '../../graphs/policies/worker-fleet.yaml'), 'utf8');
    const policy = parseFleetBatchPolicy(text).policy!;
    const now = await replaySlotWait(policy);
    expect(now.states).toEqual(Array(12).fill('done'));
    expect(now.peak).toBe(3);
    const { slotWait: _drop, ...oneShot } = policy;
    expect((await replaySlotWait(oneShot)).refusals).toEqual(Array(12).fill('no-slot'));
    expect((await replaySlotWait(policy, { neverFrees: true })).refusals).toEqual(Array(12).fill('slot-timeout'));
  });
});

test('FLEET-BATCH-POOL-GATE: an agy:* batch runs at most concurrency × pace factor capsules · the rest are shown waiting', async () => {
  expect(batchBrainPayer('agy:gemini-3-pro')).toBe('agy');
  expect(batchBrainPayer('codex')).toBeNull();
  expect(accountGateSlots({ payer: 'agy', concurrency: 8, factor: 0.75 })).toBe(6);
  expect(accountGateSlots({ payer: 'agy', concurrency: null, factor: 1 })).toBe(Infinity);
  const goals = ['a', 'b', 'c', 'd', 'e'].map((g) => ({ goal: g }));
  const f = fakeFleet();
  const lines: string[] = [];
  const r = await run(goals, f, { host: host(128, { cpus: 32 }), accountGate: { payer: 'agy', concurrency: 2, factor: 1 }, onProgress: (l) => lines.push(l) });
  expect(f.peak()).toBe(2);
  expect(lines.filter((l) => l.startsWith('[waiting]'))).toEqual(['[waiting] g3 · account agy paced (2/2 live · factor 1)',
    '[waiting] g4 · account agy paced (2/2 live · factor 1)', '[waiting] g5 · account agy paced (2/2 live · factor 1)']);
  expect(r.envelopes.map((e) => e.state)).toEqual(['done', 'done', 'done', 'done', 'done']);
  const held = await run(goals, fakeFleet(), { accountGate: { payer: 'agy', concurrency: 2, factor: 0 } });
  expect(held.envelopes[0]).toMatchObject({ state: 'refused', summary: 'account agy paced (0/0 live · factor 0)' });
});

test('LAND-REPAIR-45093: a refused agy spawn frees the paced slot for queued goals', async () => {
  const goals = ['refused', 'second', 'third'].map((goal) => ({ goal, brain: 'agy:gemini-3-pro' }));
  const fleet = fakeFleet({ refuse: ['refused'] });
  const lines: string[] = [];
  const result = await run(goals, fleet, {
    host: host(128, { cpus: 32 }),
    accountGate: { payer: 'agy', concurrency: 2, factor: 0.5 },
    onProgress: (line) => lines.push(line),
  });

  expect(fleet.peak()).toBe(1);
  expect(lines.filter((line) => line.startsWith('[waiting]'))).toEqual([
    '[waiting] g2 · account agy paced (1/1 live · factor 0.5)',
    '[waiting] g3 · account agy paced (1/1 live · factor 0.5)',
  ]);
  expect(result.envelopes.map((envelope) => envelope.state)).toEqual(['refused', 'done', 'done']);
});
