import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WorkerRegistryStore } from '../nexus/worker-registry/store.js';
import type { WorkerOwnEvent } from './contract.js';
import { createWorkerFleet, loadWorkerFleetPolicy, parseWorkerFleetPolicy, pickByCost, type FleetDriver } from './fleet.js';
import { screenTail } from './fleet-hand.js';
import { loadFleetBatchPolicy, runFleetBatch } from './fleet-batch.js';
import { createSubagentFleetDriver } from './fleet-subagent.js';

const dirs: string[] = [];
const stores: WorkerRegistryStore[] = [];
afterEach(() => {
  for (const s of stores.splice(0)) s.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
function freshStore(): WorkerRegistryStore {
  const dir = mkdtempSync(join(tmpdir(), 'fleet-unit-'));
  dirs.push(dir);
  const store = new WorkerRegistryStore(join(dir, 'reg.sqlite'), () => new Date('2026-12-02T12:00:00.000Z'));
  stores.push(store);
  return store;
}

test('wallclock cap reserves cleanup time and emits capsule progress', async () => {
  const policy = { ...loadFleetBatchPolicy(), goalTimeoutMin: 1, wallclockFinalizeReserveMs: 1_000 };
  const stops: { at: number; reason: string }[] = [];
  const progress: string[] = [];
  let clock = 0;
  let stopped = false;
  const result = await runFleetBatch({
    goals: [{ id: 'cap', goal: 'work' }], kind: 'child-harness',
    host: { hostname: 'local', cpus: 8, load1: 0, totalRamMb: 32768, freeRamMb: 32768 },
    policy, now: () => clock, sleep: async () => { clock += 59_000; },
    onProgress: (line) => progress.push(line),
    fleet: {
      spawn: async () => ({ ok: true, workerId: 'capsule:cap', driver: 'child-harness', selection: null }),
      collect: async (workerId) => ({
        workerId, final: stopped, state: stopped ? 'failed' : 'working',
        result: stopped ? { ok: false, summary: 'stopped' } : null, tail: null, cleanup: null,
      }),
      stop: async (_id, reason) => {
        stops.push({ at: clock, reason });
        stopped = true;
        return { ok: true, detail: 'stopped' };
      },
    },
  });
  expect(stops).toEqual([{ at: 59_000, reason: 'goal timeout: wallclock-cap: 1 min' }]);
  expect(progress.some((line) => line.includes('cap') && line.includes('started'))).toBe(true);
  expect(progress.some((line) => line.includes('cap') && line.includes('timeout'))).toBe(true);
  expect(result.envelopes[0]?.state).toBe('timeout');
});

test('the repo policy declares hand and TA with these operations, bindings and refusals', () => {
  const p = loadWorkerFleetPolicy();
  expect(Object.keys(p.drivers).sort()).toEqual(['child-harness', 'elan', 'hand', 'mission', 'subagent', 'ta']);
  expect(p.ladder).toEqual(['subagent', 'hand', 'child-harness', 'ta', 'elan', 'mission']);
  expect(p.drivers.elan!.operations).toEqual(['spawn', 'observe', 'send', 'steer', 'collect', 'stop']);
  expect(p.drivers.elan!.contractKind).toBe('elan');
  expect(p.drivers.subagent!.operations).toEqual(['spawn', 'observe', 'steer', 'collect', 'stop']);
  expect(p.drivers['child-harness']!.operations).toEqual(['spawn', 'observe', 'collect', 'stop']);
  expect(p.drivers['child-harness']!.runtimes.eln).toEqual(['eln', 'agent', '--json', '{goal}']);
  expect(p.drivers['child-harness']!.workspaceDir).toBe('.worktrees/capsule');
  expect(p.drivers['child-harness']!.salvageDir).toBe('.worktrees/capsule-salvage');
  expect([p.drivers.subagent!.cost.rssMb, p.drivers.hand!.cost.rssMb, p.drivers['child-harness']!.cost.rssMb, p.drivers.ta!.cost.rssMb]).toEqual([0, 350, null, 32768]);
  expect(p.drivers.hand!.operations).toEqual(['spawn', 'observe', 'send', 'steer', 'collect', 'stop']);
  expect(p.drivers.ta!.operations).toEqual(['spawn', 'observe', 'collect', 'stop']);
  expect(p.drivers.hand!.receives).toEqual(['els-control', 'msg-store', 'pty']);
  expect(p.drivers.ta!.receives).toEqual(['msg-store']);
  expect(p.drivers.hand!.contractKind).toBe('pane-agent');
  expect(p.drivers.hand!.defaultRuntime).toBe('eln');
  expect(p.drivers.hand!.runtimes.codex).toEqual(['codex', '-p', 'seat']);
  expect(p.refusals['ta-steer']).toBe('a TA graph run takes no mid-run input — stop it and spawn again with the corrected goal');
});

test('an invalid policy names every problem and yields no policy', () => {
  const r = parseWorkerFleetPolicy([
    'drivers:',
    '  x: { contract_kind: robot, receives: [fax], operations: [spawn, dance], collect_tail_lines: 0, default_runtime: zsh }',
    'refusals: {}',
  ].join('\n'));
  expect(r.policy).toBeNull();
  expect(r.errors).toEqual([
    'drivers.x.contract_kind: robot is not a registry kind',
    'drivers.x.receives: unknown binding fax',
    'drivers.x.operations: unknown operation dance',
    'drivers.x.operations: spawn and stop are required',
    'drivers.x.collect_tail_lines: a positive integer is required',
    'drivers.x.default_runtime: zsh is not in runtimes',
    'drivers.x.cost.rss_mb: a number ≥ 0 or null is required',
    'drivers.x.cost.minutes: a number ≥ 0 or null is required',
    'drivers.x.cost.source: required (where the number came from)',
    'ladder: a list of driver ids is required',
    'ladder: driver x is missing',
    'refusals.unsupported: required',
    'refusals.auto-without-selector: required',
    'refusals.unknown-driver: required',
    'refusals.unknown-worker: required',
    'refusals.terminal: required',
    'refusals.no-candidate: required',
    'observe.max_events: a positive integer is required',
    'brief.verify_how: a non-empty string is required',
  ]);
});

test('fleet passes its selected policy to the driver', async () => {
  const selected = { ...loadWorkerFleetPolicy(), brief: { verifyHow: 'selected fleet verification' } };
  let received = '';
  const driver: FleetDriver = {
    id: 'ta',
    async spawn(_input, _driverPolicy, _emit, policy) { received = policy?.brief?.verifyHow ?? ''; return { ref: 'policy', registryId: 'ta:policy', adopt: false }; },
    async collect() { return {}; }, async stop() { return 'stopped'; },
  };
  const fleet = createWorkerFleet({ store: freshStore(), policy: selected, drivers: [driver] });
  expect((await fleet.spawn({ target: 'ta', owner: 'test' })).ok).toBe(true);
  expect(received).toBe('selected fleet verification');
});

function fakeTa(log: string[]): FleetDriver & { finish(ok: boolean): void } {
  let emit: ((e: WorkerOwnEvent) => void) | null = null;
  return {
    id: 'ta',
    async spawn(_input, _policy, e) { emit = e; e({ kind: 'tool', name: 'n1', phase: 'start' }); return { ref: 'r1', registryId: 'ta:r1', adopt: false }; },
    async collect() { return {}; },
    async stop(ref, reason) { log.push(`stop ${ref} ${reason}`); return 'aborted'; },
    finish(ok) { emit!({ kind: 'result', ok, summary: ok ? 'green' : 'red' }); },
  };
}

test('a driver without steer is refused with the policy line; a result moves the owned row to done', async () => {
  const store = freshStore();
  const log: string[] = [];
  const ta = fakeTa(log);
  const fleet = createWorkerFleet({ store, drivers: [ta] });
  const s = await fleet.spawn({ target: 'ta', owner: 'OP', cellId: 'C1', params: {} });
  expect(s).toEqual({ ok: true, workerId: 'ta:r1', driver: 'ta', selection: null });
  expect(store.getWorker('ta:r1')?.owner).toBe('OP');
  const steer = await fleet.steer('ta:r1', 'x');
  expect(steer).toEqual({ ok: false, refused: 'ta worker does not take steer — declared operations: spawn · observe · collect · stop (a TA graph run takes no mid-run input — stop it and spawn again with the corrected goal)' });
  ta.finish(true);
  const o = fleet.observe('ta:r1');
  expect('events' in o && o.events.map((r) => r.event.kind)).toEqual(['state', 'tool', 'result', 'state']);
  expect(store.getWorker('ta:r1')?.actualState).toBe('done');
  expect(await fleet.stop('ta:r1', 'late')).toEqual({ ok: false, refused: 'worker ta:r1 already ended (done) — stop refused' });
  expect(log).toEqual([]);
});

test('a worker the registry refuses is stopped, not left running unseen', async () => {
  const store = freshStore();
  store.registerWorker({ id: 'ta:r1', kind: 'cli', owner: 'SOMEONE-ELSE' });
  const log: string[] = [];
  const fleet = createWorkerFleet({ store, drivers: [fakeTa(log)] });
  const s = await fleet.spawn({ target: 'ta', owner: 'OP', params: {} });
  expect(s.ok).toBe(false);
  expect(!s.ok && s.refused.startsWith('ta spawn: registry refused ta:r1: worker ta:r1 already registered by SOMEONE-ELSE')).toBe(true);
  expect(log).toEqual(['stop r1 registry refused the worker']);
});

test('auto without a selector, an unknown driver and an unknown worker are refused by line', async () => {
  const store = freshStore();
  const fleet = createWorkerFleet({ store, drivers: [] });
  expect(await fleet.spawn({ target: 'auto', owner: 'OP' })).toEqual({ ok: false, refused: 'kind:auto needs the worker selector (WORKER-SELECTOR-TA-VS-HAND) — none is bound to this fleet', selection: null });
  expect(await fleet.spawn({ target: 'grid', owner: 'OP' })).toEqual({ ok: false, refused: 'no driver grid in graphs/policies/worker-fleet.yaml', selection: null });
  expect(fleet.observe('nope')).toEqual({ refused: 'worker nope was not spawned or adopted by this fleet' });
});

test('screenTail keeps the last non-empty lines', () => {
  expect(screenTail('a\nb\nc\n\n\n', 2)).toBe('b\nc');
});

test('pickByCost: first allowed on the ladder unless a later one is measured cheaper; unmeasured never counts as cheap', () => {
  const p = loadWorkerFleetPolicy();
  expect(pickByCost(p, ['ta', 'hand'])).toEqual({ target: 'hand', reason: 'ladder pick hand of [hand · ta] (rss 350MB)' });
  expect(pickByCost(p, ['ta', 'child-harness'])).toEqual({ target: 'child-harness', reason: 'ladder pick child-harness of [child-harness · ta] (rss unmeasured)' });
  expect(pickByCost(p, ['subagent', 'hand', 'child-harness', 'ta'])?.target).toBe('subagent');
  expect(pickByCost(p, ['grid'])).toBeNull();
  const cheaperLater = { ...p, drivers: { ...p.drivers, ta: { ...p.drivers.ta!, cost: { rssMb: 100, minutes: null, source: 'literal' } } } };
  expect(pickByCost(cheaperLater, ['hand', 'ta'])?.target).toBe('ta');
});

test('a selector answering with candidates goes through the ladder; an empty offer is refused by line', async () => {
  const store = freshStore();
  const log: string[] = [];
  const fleet = createWorkerFleet({ store, drivers: [fakeTa(log)], select: (r) => ({ candidates: r.cellId === 'none' ? [] : ['ta'], reason: 'isolated' }) });
  const s = await fleet.spawn({ target: 'auto', owner: 'OP', cellId: 'C9', params: {} });
  expect(s.ok && s.selection).toEqual({ target: 'ta', reason: 'isolated · ladder pick ta of [ta] (rss 32768MB)' });
  expect(await fleet.spawn({ target: 'auto', owner: 'OP', cellId: 'none', params: {} })).toEqual({ ok: false, refused: 'the selector offered no driver on the ladder ((none))', selection: null });
});

test('kpi: GB·hours from sampled peak rss × lifetime, worktrees left from cleanup, unmeasured counted not guessed', async () => {
  const store = freshStore();
  let t = Date.parse('2026-12-02T12:00:00.000Z');
  let emit: ((e: WorkerOwnEvent) => void) | null = null;
  const capsule: FleetDriver = {
    id: 'ta',
    async spawn(_i, _p, e) { emit = e; return { ref: 'k1', registryId: 'ta:k1', adopt: false }; },
    async collect() { return {}; },
    async stop() { return 'x'; },
    async rss() { return 2 * 1024 ** 3; },
    async cleanup() { return { salvaged: ['p.patch'], removed: [], left: [{ path: '/w/k1', reason: 'locked' }] }; },
  };
  const fleet = createWorkerFleet({ store, drivers: [capsule], now: () => new Date(t) });
  await fleet.spawn({ target: 'ta', owner: 'OP', params: {} });
  await fleet.collect('ta:k1');
  t += 30 * 60_000;
  emit!({ kind: 'result', ok: true, summary: 'ok' });
  const out = await fleet.collect('ta:k1');
  expect('cleanup' in out && out.cleanup).toEqual({ salvaged: ['p.patch'], removed: [], left: [{ path: '/w/k1', reason: 'locked' }] });
  expect(fleet.kpi({ landings: 2 })).toEqual({ capsulesEnded: 1, worktreesLeft: 1, idleRssBytes: 0, gbHours: 1, gbHoursPerLanding: 0.5, unmeasured: 0 });
});

test('CODE receipt and pid survive driver -> WorkerFleet -> batch JSON harvest', async () => {
  const code = { kind: 'CODE' as const, branch: 'member/fixture', base: 'a'.repeat(40), head: 'b'.repeat(40), files: ['fixture.ts'],
    tests: { head: 'b'.repeat(40), command: 'bun test fixture.test.ts', exitCode: 0, receipt: 'PASS' } };
  const driver: FleetDriver = {
    id: 'child-harness',
    async spawn() { return { ref: 'code', registryId: 'capsule:code', adopt: false }; },
    async collect() { return { result: { ok: true, summary: 'CODE done', code, pid: 123 } }; },
    async stop() { return 'stopped'; },
  };
  const fleet = createWorkerFleet({ store: freshStore(), drivers: [driver] });
  const batch = await runFleetBatch({ goals: [{ goal: 'make fixture' }], kind: 'child-harness', fleet, policy: loadFleetBatchPolicy(),
    host: { hostname: 'synthetic', cpus: 8, load1: 0, freeRamMb: 32768, totalRamMb: 32768 }, spotHost: () => false });
  const received = JSON.parse(JSON.stringify(batch.envelopes[0]));
  expect(received.state).toBe('done'); expect(received.code).toEqual(code); expect(received.pid).toBe(123);
});

test('a finished subagent goal reports the shared batch process peak RSS', async () => {
  const samples = [64 * 1024 * 1024, 128 * 1024 * 1024, 96 * 1024 * 1024];
  const original = process.memoryUsage;
  let i = 0;
  process.memoryUsage = (() => ({ rss: samples[Math.min(i++, samples.length - 1)]!, heapTotal: 0, heapUsed: 0, external: 0, arrayBuffers: 0 })) as typeof process.memoryUsage;
  try {
    let release: () => void = () => {};
    const hold = new Promise<void>((resolve) => { release = resolve; });
    const driver = createSubagentFleetDriver({
      spawn: () => ({
        id: 'shared-1',
        done: hold.then(() => ({ ok: true, text: 'finished the goal' })),
      }),
      steer: () => '',
      abort: () => true,
    });
    setTimeout(release, 30);
    const fleet = createWorkerFleet({ store: freshStore(), drivers: [driver], now: () => new Date('2026-12-22T00:00:00.000Z') });
    const batch = await runFleetBatch({
      goals: [{ id: 'mem', goal: 'measure the shared process' }],
      kind: 'subagent',
      fleet,
      policy: { ...loadFleetBatchPolicy(), pollMs: 1 },
      host: { hostname: 'synthetic', cpus: 4, load1: 0, freeRamMb: 8192, totalRamMb: 16384 },
      spotHost: () => false,
    });
    const measurement = batch.envelopes[0]?.measurement;
    expect(batch.envelopes[0]?.state).toBe('done');
    expect(measurement?.rss_mb).toBe(128);
    expect(measurement?.source).toBe('shared process');
    expect(Number.isFinite(measurement?.minutes)).toBe(true);
  } finally {
    process.memoryUsage = original;
  }
});
