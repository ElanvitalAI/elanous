// TRIGGER-LAUNCH-CAP (P0 · LAND-REPAIR-44359 · 대표 12-08 21:4x «본부 부하 외부로 추출»). hq_max bounds open runs, not the bun boots
// started: 12-11 08:59 KST mshq (18 cores · load1 52) started 30 distinct trigger children inside 60 s with ~16 open.
// Own literals · fake launcher (no real processes):
//   · 20 due triggers, room for all, start_rate.max 4 → 4 start, 16 defer (attempt kept); a minute later 4 of the waiting ones
//   · host load1 ÷ ncpu over shed.load1_per_core → shed.max starts; unknown load = no shed
//   · supervisor carve: supervisor_max of the minute only reserve graphs take — first in line, never starved, total ≤ max
//   · no start_rate block (old packs) = every due trigger starts in one tick, as before
//   · one shared count: an own-process `--only` pass in the same minute sees the full pass's starts; spawning a child is not a start
//   · a tick with room still writes one launch-cap row
//   · the parser refuses a non-integer max and a shed above max
import { Database } from 'bun:sqlite';
import { afterEach, expect, setDefaultTimeout, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { claimLaunch, ensureGroupStartTable, ensureLaunchTable, admitLaunch, dropForcedStart, listLaunches, parseRunTimeoutPolicy, recordForcedStart, recordGroupStart, startRateGate, type RunTimeoutPolicy } from './trigger-launch.js';
import { listFires, openTriggerRegistry, registerTrigger, tickTriggers, type RowIsolateDeps, type TriggerDecl, type TriggerTickDeps } from './trigger-registry.js';
import { readIsolation, recordInProcessDurations } from './trigger-row-isolate.js';

// 출처: #44359 — the original 80-launch scenes ran 9.4 s / 6.6 s on a loaded pregate host (> bun's 5 s default)
setDefaultTimeout(60_000);
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

const MIN = 60_000; // 출처: #44359 — one minute in ms (the scenario clock unit, not a bound)
const T0 = Date.parse('2026-12-11T00:00:00Z'); // virtual clock origin
const SUP = 'zz-sim-supervisor';
/** Test-owned policy: room for every run (hq_max 100) — only the per-tick budget limits. */
const BASE: RunTimeoutPolicy = { defaultSec: 3600, perGraph: {}, lagWarnSec: 120, deferSec: 30, hqMax: 100 };
const CAPPED: RunTimeoutPolicy = { ...BASE, startRate: { windowSec: 60, max: 4, shed: { load1PerCore: 3, max: 2 } } }; // 출처: #44359 — test-owned scaled cap (4 starts · shed at 3/core → 2), not the shipped pack

function decl(graphId: string): TriggerDecl {
  return { graphId, file: `graphs/triggers/${graphId}.yaml`, owner: 'SIM-OWNER', cron: '0 * * * *', timeZone: 'UTC',
    goal: { kind: 'file-mtime', path: `{stateRoot}/goals/${graphId}.json` }, goalDeadlineMin: 60, maxAttempts: 3, backoffSec: [30],
    cutoverAfter: 0, staleAfterMin: 120 };
}

function world(ids: readonly string[], policy: RunTimeoutPolicy, load: { load1: number | null; ncpu: number } = { load1: 1, ncpu: 4 }) {
  const base = mkdtempSync(join(tmpdir(), 'tlc-')); dirs.push(base);
  const root = join(base, 'versions', 'sim', 'graphs', 'triggers');
  mkdirSync(root, { recursive: true });
  for (const id of ids) writeFileSync(join(root, `${id}.yaml`), `graph_id: ${id}\n`);
  const stateRoot = join(base, 'state');
  const db = openTriggerRegistry(stateRoot);
  let clock = T0;
  let nextPid = 9000;
  const alive = new Set<number>();
  const deps: TriggerTickDeps = {
    now: () => new Date(clock), vars: { stateRoot, seatState: base },
    runGraph: async () => { throw new Error('unexpected in-process run'); },
    postCard: async () => 'card',
    scheduleAction: async () => {},
    launcher: {
      root: join(base, 'versions', 'sim'), timeouts: policy,
      start: async () => { const pid = nextPid++; alive.add(pid); return { pid, pidStartedAt: new Date(clock).toISOString() }; },
      alive: pid => alive.has(pid),
      stop: pid => { alive.delete(pid); return `stopped pid ${pid}`; },
      load: () => load,
    },
  };
  for (const id of ids) registerTrigger(db, { ...decl(id), owner: id }, { now: new Date(T0 - MIN) });
  return { db, deps, root, stateRoot, advance: (ms: number) => { clock += ms; } };
}

const ids = (n: number) => Array.from({ length: n }, (_, i) => `sim-t${String(i).padStart(2, '0')}`);
const launchedIn = (events: Awaited<ReturnType<typeof tickTriggers>>) => events.filter(e => e.event === 'launched').map(e => e.graphId);

test('20 due triggers · start_rate.max 4 → 4 start, 16 defer with the attempt kept; a minute later 4 of the waiting ones start', async () => {
  const w = world(ids(20), CAPPED);
  try {
    const first = await tickTriggers(w.db, w.deps);
    expect(launchedIn(first).length).toBe(4);
    const deferred = first.filter(e => e.event === 'deferred');
    expect(deferred.length).toBe(16);
    expect(deferred.every(e => String(e.detail).includes('run_concurrency.start_rate.max=4 reached'))).toBe(true);
    expect(first.find(e => e.event === 'launch-cap')?.detail).toContain('started 4 · window 4/4 · deferred 16');
    // attempt kept: every deferred window waits at attempt 0 (the next dispatch is attempt 1 again)
    const waiting = ids(20).flatMap(id => listFires(w.db, id, 5)).filter(f => f.status === 'retry-wait');
    expect(waiting.length).toBe(16);
    expect(waiting.every(f => f.attempt === 0)).toBe(true);
    const same = await tickTriggers(w.db, w.deps); // same minute: the shared count is still full
    expect(launchedIn(same).length).toBe(0);
    w.advance(MIN);
    const second = await tickTriggers(w.db, w.deps);
    const again = launchedIn(second);
    expect(again.length).toBe(4);
    expect(again.some(g => launchedIn(first).includes(g))).toBe(false); // the never-launched wait less than nobody: they go first
    expect(new Set(listLaunches(w.db).map(l => l.graphId)).size).toBe(8);
  } finally { w.db.close(); }
});

test('host load1 ÷ ncpu over shed.load1_per_core → shed.max starts; unknown load → no shed', async () => {
  const hot = world(ids(10), CAPPED, { load1: 52, ncpu: 4 });
  try {
    const events = await tickTriggers(hot.db, hot.deps);
    expect(launchedIn(events).length).toBe(2);
    expect(events.find(e => e.event === 'launch-cap')?.detail).toContain('shed (load1 52.0 on 4 cores)');
  } finally { hot.db.close(); }
  const unknown = world(ids(10), CAPPED, { load1: null, ncpu: 4 });
  try { expect(launchedIn(await tickTriggers(unknown.db, unknown.deps)).length).toBe(4); } finally { unknown.db.close(); }
});

test('supervisor carve: ordinary starts stop at max − supervisor_max; a supervisor still starts, and the total never passes max', async () => {
  const reserve = { slots: 8, graphs: [SUP, 'zz-sim-sup2', 'zz-sim-sup3'], lagMin: 600, shedMax: 1, cardTo: 'SIM-GUARDIAN' };
  const carved: RunTimeoutPolicy = { ...BASE, startRate: { windowSec: 60, max: 4, supervisorMax: 1 }, reserve }; // 출처: #44359 — scaled carve (4 · 1)
  const w = world([...ids(6), SUP, 'zz-sim-sup2', 'zz-sim-sup3'], carved);
  try {
    const events = await tickTriggers(w.db, w.deps);
    const started = launchedIn(events);
    // the three supervisors go first (3 starts), then ordinary rows find the minute at max − carve = 3 already: none start
    expect(started.slice(0, 3).sort()).toEqual(['zz-sim-sup2', 'zz-sim-sup3', SUP].sort());
    expect(started.length).toBe(3); // 출처: #44359 — total ≤ max · ordinary stop at max − carve
  } finally { w.db.close(); }
  // the ordinary share is filled by other processes (own-process children · emit ticks) before a supervisor's window comes due
  const late = world(ids(3), carved);
  try {
    expect(launchedIn(await tickTriggers(late.db, late.deps)).length).toBe(3);
    registerTrigger(late.db, decl('sim-t09'), { now: new Date(T0 - MIN) });
    registerTrigger(late.db, decl(SUP), { now: new Date(T0 - MIN) });
    for (const id of ['sim-t09', SUP]) writeFileSync(join(late.root, `${id}.yaml`), `graph_id: ${id}\n`);
    const events = await tickTriggers(late.db, late.deps);
    expect(launchedIn(events)).toEqual([SUP]);                           // the carve is there for it
    expect(events.find(e => e.graphId === 'sim-t09' && e.event === 'deferred')?.detail).toContain('supervisor_max 1');
    registerTrigger(late.db, decl('zz-sim-sup2'), { now: new Date(T0 - MIN) });
    writeFileSync(join(late.root, 'zz-sim-sup2.yaml'), 'graph_id: zz-sim-sup2\n');
    expect(launchedIn(await tickTriggers(late.db, late.deps))).toEqual([]); // a supervisor too stops at max
  } finally { late.db.close(); }
});

test('no start_rate block (old pack) → every due trigger starts in one tick, as before', async () => {
  const w = world(ids(20), BASE);
  try {
    const events = await tickTriggers(w.db, w.deps);
    expect(launchedIn(events).length).toBe(20);
    expect(events.some(e => e.event === 'launch-cap')).toBe(false);
  } finally { w.db.close(); }
});

test('gate and parser: pure counts · refuses a bad block · the shipped pack parses', () => {
  let n = 0;
  const g = startRateGate({ windowSec: 60, max: 2 }, { load1: 99, ncpu: 1 }, () => n);
  expect(g.shedding).toBe(false); // no shed block = never sheds
  expect(g.admit()).toBeNull(); g.take(); n++;
  expect(g.admit()).toBeNull(); g.take(); n++;
  expect(g.admit()).toContain('start_rate.max=2');
  expect(g.summary()).toMatchObject({ started: 2, deferred: 1, recent: 2 });
  const head = 'version: 1\nrun_timeout: { default_sec: 60, lag_warn_sec: 60, defer_sec: 30 }\n';
  const parsed = parseRunTimeoutPolicy(head + 'run_concurrency: { hq_max: 3, start_rate: { window_sec: 60, max: 5, shed: { load1_per_core: 2.5, max: 2 } } }\n');
  expect(parsed.startRate).toEqual({ windowSec: 60, max: 5, shed: { load1PerCore: 2.5, max: 2 } });
  expect(() => parseRunTimeoutPolicy(head + 'run_concurrency: { hq_max: 3, start_rate: { window_sec: 60, max: 1.5 } }\n')).toThrow('start_rate.max'); // 출처: #44359 — a non-integer max
  expect(() => parseRunTimeoutPolicy(head + 'run_concurrency: { hq_max: 3, start_rate: { window_sec: 60, max: 2, supervisor_max: 2 } }\n')).toThrow('supervisor_max'); // 출처: #44359 — a carve ≥ max
  expect(() => parseRunTimeoutPolicy(head + 'run_concurrency: { hq_max: 3, start_rate: { window_sec: 60, max: 2, shed: { load1_per_core: 3, max: 4 } } }\n')).toThrow('shed.max'); // 출처: #44359 — a shed above max
  const shipped = parseRunTimeoutPolicy(readFileSync(join(import.meta.dir, '../../graphs/policies/trigger-registry.yaml'), 'utf8'));
  expect(shipped.startRate?.windowSec).toBe(60); // 출처: #44359 — the shipped window is one minute
  expect(shipped.startRate?.max).toBeGreaterThan(0); // 출처: #44359 — the shipped pack declares a rate
});

test('one shared count: own-process children are not starts; an --only pass in the same minute sees the full pass\'s starts', async () => {
  const w = world(ids(8), CAPPED);
  // 출처: #44264 — scene-scaled copy of row_isolate (as trigger-row-isolate.sim.test.ts)
  const POL = { budgetMs: 600, quarantineAfter: 2, releaseAfter: 3, childTimeoutMs: 240_000 };
  const iso = ids(8).slice(0, 3);
  const slow = 99_999; // 출처: #44264 — far over the scene budget (two strikes isolate the row)
  for (const id of iso) for (let i = 0; i < 2; i++) recordInProcessDurations(w.db, new Map([[id, slow]]), POL, new Date(T0).toISOString());
  expect(iso.every(id => readIsolation(w.db).get(id)?.isolated)).toBe(true);
  const children: string[] = [];
  const isolate: RowIsolateDeps = { policy: POL, launch: async id => { children.push(id); return { pid: process.pid, pidStartedAt: new Date(T0).toISOString() }; },
    alive: () => true, stop: () => '' };
  try {
    const events = await tickTriggers(w.db, { ...w.deps, isolate });
    expect(children).toEqual(iso);                       // spawning own-process passes takes nothing from the rate
    expect(launchedIn(events).length).toBe(4);           // the 5 in-process rows: 4 start, 1 defers
    // the child's pass, same minute, through its own connection to the same registry (as the `--only` process opens it)
    const childDb = openTriggerRegistry(w.stateRoot);
    let only: Awaited<ReturnType<typeof tickTriggers>>;
    try { only = await tickTriggers(childDb, w.deps, { only: iso[0]! }); } finally { childDb.close(); }
    expect(launchedIn(only).length).toBe(0);
    expect(only.find(e => e.event === 'deferred')?.detail).toContain('4 started in the window');
    expect(listLaunches(w.db).length).toBe(4);
  } finally { w.db.close(); }
});

test('a tick with room still records one launch-cap row', async () => {
  const w = world(ids(3), CAPPED);
  try {
    const events = await tickTriggers(w.db, w.deps);
    expect(launchedIn(events).length).toBe(3);
    expect(events.filter(e => e.event === 'launch-cap').map(e => e.detail)).toEqual(['started 3 · window 3/4 · deferred 0 · top 5 starts: sim-t00×1, sim-t01×1, sim-t02×1 · ways: gate=3, reserve=0, first=0, reflex=0, slot=0, short=0, own=0, forced=0']);
  } finally { w.db.close(); }
});

test('overlapping full tick and --only tick on two independent connections to one registry stay inside the shared start rate', async () => {
  const w = world(ids(12), CAPPED);
  // the `--only` process opens its own connection to the same registry file; only process spawning is faked (deps.launcher.start)
  const other = openTriggerRegistry(w.stateRoot);
  try {
    const [full, only] = await Promise.all([
      tickTriggers(w.db, w.deps),
      tickTriggers(other, w.deps, { only: 'sim-t11' }),
    ]);
    const started = launchedIn(full).length + launchedIn(only).length;
    expect(started).toBe(4); // 출처: #44359 — CAPPED.startRate.max: 12 due rows, room for all but the shared rate
    expect(listLaunches(w.db).length).toBe(4); // 출처: #44359 — the ledger both connections claim into holds no more than max
    expect(new Set(listLaunches(other).map(l => l.graphId)).size).toBe(4); // 출처: #44359 — no trigger launched twice by the two passes
  } finally { other.close(); w.db.close(); }
});

test('capacity first attempts can start after the ordinary start share fills, up to the active cap', async () => {
  const spot = 'guardian-spot-workers';
  const reserve = { slots: 10, graphs: [SUP], mode: 'partition' as const, lagMin: 20, shedMax: 2, cardTo: 'GUARDIAN' };
  const startRate = { ...CAPPED.startRate!, supervisorMax: 2, partition: true, capacityReserve: [spot] };
  for (const { load1, ordinary, filler, total } of [
    { load1: 1, ordinary: 2, filler: [SUP], total: 4 },
    { load1: 20, ordinary: 1, filler: [], total: 2 },
  ]) {
    const w = world([...ids(4), spot, ...filler], { ...BASE, reserve, startRate }, { load1, ncpu: 4 });
    try {
      for (const id of ids(ordinary)) expect(launchedIn(await tickTriggers(w.db, w.deps, { only: id }))).toEqual([id]);
      expect(launchedIn(await tickTriggers(w.db, w.deps, { only: spot }))).toEqual([spot]);
      for (const id of filler) expect(launchedIn(await tickTriggers(w.db, w.deps, { only: id }))).toEqual([id]);
      expect(launchedIn(await tickTriggers(w.db, w.deps))).toEqual([]);
      expect(listLaunches(w.db)).toHaveLength(total);
    } finally { w.db.close(); }
  }
});

const SPOT = 'guardian-spot-workers';
const shippedPolicy = parseRunTimeoutPolicy(readFileSync(join(import.meta.dir, '../../graphs/policies/trigger-registry.yaml'), 'utf8'));

/** The shipped pack with synthetic supervisors filling the carve and `ordinary` ordinary starts on top (shed or not). */
function filledTotal(shedding: boolean, extraOrdinary = 0) {
  const rate = { ...shippedPolicy.startRate!, priorityReserve: undefined };
  const max = shedding ? rate.shed!.max : rate.max;
  const supervisors = ids(Math.min(rate.supervisorMax!, max - 1)).map(id => `supervisor-${id}`);
  const ordinaryIds = ids(max - supervisors.length + extraOrdinary);
  const reserve = shippedPolicy.reserve!;
  const policy = {
    ...shippedPolicy,
    reserve: { ...reserve, graphs: supervisors },
    startRate: rate,
    // Keep the synthetic supervisors within the shipped batch cutoff.
    perGraph: { ...shippedPolicy.perGraph, ...Object.fromEntries(supervisors.map(id => [id, reserve.batchOverSec!])) },
  };
  const w = world([...supervisors, ...ordinaryIds, SPOT], policy, { load1: shedding ? rate.shed!.load1PerCore + 1 : 0, ncpu: 1 });
  return { w, rate, max, supervisors, ordinaryIds };
}

test.each([false, true].flatMap(shedding => [false, true].map(forced => ({ shedding, forced }))))(
  'capacity first attempt after the reserve fills: shedding=$shedding forced=$forced', async ({ shedding, forced }) => {
  const { w, supervisors, ordinaryIds, max } = filledTotal(shedding);
  const before = forced ? max : max - 1;
  const ordinary = before - supervisors.length;
  const cap = `${shedding ? 'shed.' : ''}max=${max}`;
  try {
    for (const id of [...supervisors, ...ordinaryIds.slice(0, ordinary)]) {
      expect(launchedIn(await tickTriggers(w.db, w.deps, { only: id }))).toEqual([id]);
    }
    expect(listLaunches(w.db)).toHaveLength(before);
    // CAPACITY-GRAPH-SHED-STARVED: room under the total → an ordinary start · a full total (shed or not) → one forced start at once
    // (force_max bound) instead of a deferred window that the next cron window coalesces
    const events = await tickTriggers(w.db, w.deps, { only: SPOT });
    expect(launchedIn(events)).toEqual([SPOT]);
    const force = events.find(e => e.event === 'starved-force-start');
    if (forced) expect(force?.detail).toContain(`start_rate.${cap} reached`);
    else expect(force).toBeUndefined();
    expect(listLaunches(w.db)).toHaveLength(before + 1);
    expect(launchedIn(await tickTriggers(w.db, w.deps))).toEqual([]);
    expect(listLaunches(w.db)).toHaveLength(before + 1);
  } finally { w.db.close(); }
});

test('capacity force start keeps the bounds: an ordinary row still waits starved_after windows · force_max spent → the capacity graph defers', async () => {
  const { w, rate, max, supervisors, ordinaryIds } = filledTotal(true, 1);
  const aging = rate.aging!;
  try {
    for (const id of [...supervisors, ordinaryIds[0]!]) expect(launchedIn(await tickTriggers(w.db, w.deps, { only: id }))).toEqual([id]);
    expect(listLaunches(w.db)).toHaveLength(max);
    // an ordinary row refused at the same full total is not starved yet (starved_after windows are) — unchanged
    expect(aging.starvedAfter).toBeGreaterThan(0);
    const ordinaryEvents = await tickTriggers(w.db, w.deps, { only: ordinaryIds[1]! });
    expect(launchedIn(ordinaryEvents)).toEqual([]);
    expect(ordinaryEvents.find(e => e.event === 'starved-force-start')).toBeUndefined();
    // force_max forced starts already in the window → the capacity graph defers like before (the bound is shared)
    for (let i = 0; i < aging.forceMax; i++) recordForcedStart(w.db, `sim-forced-${i}`, `sim-forced-${i}`, new Date(T0).toISOString());
    const held = await tickTriggers(w.db, w.deps, { only: SPOT });
    expect(launchedIn(held)).toEqual([]);
    expect(held.find(e => e.event === 'deferred')?.detail).toContain(`start_rate.shed.max=${max} reached`);
    // the forced rows leave the window while the total stays full → the deferred capacity window takes one forced start
    for (let i = 0; i < aging.forceMax; i++) dropForcedStart(w.db, `sim-forced-${i}`);
    const forced = await tickTriggers(w.db, w.deps, { only: SPOT });
    expect(launchedIn(forced)).toEqual([SPOT]);
    expect(forced.find(e => e.event === 'starved-force-start')?.detail).toContain(`start_rate.shed.max=${max} reached`);
    expect(listLaunches(w.db)).toHaveLength(max + 1);
  } finally { w.db.close(); }
});

test('review-waiver starts while the ordinary open-run share is saturated', async () => {
  const waiver = 'review-waiver';
  const reserve = shippedPolicy.reserve!;
  const fillers = ids(shippedPolicy.hqMax - reserve.slots);
  // The boot-rate gate is tested separately. Keep the open runs alive across both passes.
  const w = world([...fillers, waiver], { ...shippedPolicy, startRate: undefined });
  try {
    for (const id of fillers) await tickTriggers(w.db, w.deps, { only: id });
    const events = await tickTriggers(w.db, w.deps, { only: waiver });
    expect(events.find(event => event.graphId === waiver && event.event === 'deferred')).toBeUndefined();
    expect(launchedIn(events)).toEqual([waiver]);
    expect(listLaunches(w.db).length).toBeLessThanOrEqual(shippedPolicy.hqMax);
  } finally { w.db.close(); }
});

test('landing critical reserve counts pending first attempts and does not admit retries into the carve', () => {
  const waiver = 'review-waiver';
  const landing = 'land-stage-organ';
  const slots = shippedPolicy.reserve!.landingCritical!.slots;
  const ordinary = ids(shippedPolicy.hqMax - shippedPolicy.reserve!.slots - slots)
    .map(graphId => ({ graphId, live: true }));
  expect(admitLaunch(shippedPolicy, waiver, ordinary, 2).ok).toBe(false);
  expect(admitLaunch(shippedPolicy, waiver, ordinary).ok).toBe(true);
  expect(admitLaunch(shippedPolicy, landing, [...ordinary, { graphId: waiver, live: false }]).ok).toBe(false);
  expect(admitLaunch(shippedPolicy, landing, [...ordinary.slice(1), { graphId: waiver, live: true, attempt: 2 }]).ok).toBe(true);
});

test('desk first attempt takes the supervisor share ahead of the other supervisors; without the key it waits', async () => {
  const desk = 'gate-desk-agent';
  const train = 'train-manager';
  const land = 'land-graph';
  const others = ids(5);
  const reserve = { slots: 8, graphs: [...others, desk, train, land], lagMin: 600, shedMax: 2, cardTo: 'SIM-GUARDIAN', mode: 'partition' as const };
  const base = { windowSec: 60, max: 8, supervisorMax: 5, partition: true };
  const without = world([...others, desk, train, land], { ...BASE, reserve, startRate: base });
  try {
    for (const id of others) expect(launchedIn(await tickTriggers(without.db, without.deps, { only: id }))).toEqual([id]);
    const held = await tickTriggers(without.db, without.deps, { only: desk });
    expect(launchedIn(held)).toEqual([]);
    expect(held.find(e => e.graphId === desk && e.event === 'deferred')?.detail).toContain('supervisor_max=5');
  } finally { without.db.close(); }
  const withKey = world([...others, desk, train, land], { ...BASE, reserve, startRate: { ...base, priorityReserve: [desk, train, land] } });
  try {
    for (const id of [desk, train, land]) expect(launchedIn(await tickTriggers(withKey.db, withKey.deps, { only: id }))).toEqual([id]);
    const rest = [];
    for (const id of others) rest.push(...launchedIn(await tickTriggers(withKey.db, withKey.deps, { only: id })));
    // Three priority starts use their own share of supervisor_max 5. The two seats left stay open.
    expect(rest).toHaveLength(2);
    expect(listLaunches(withKey.db)).toHaveLength(5);
  } finally { withKey.db.close(); }
});

test('capacity starts do not consume the supervisor share the priority graphs keep', async () => {
  const desk = 'gate-desk-agent';
  const train = 'train-manager';
  const land = 'land-graph';
  const spot = 'guardian-spot-workers';
  const others = ids(7);
  const reserve = { slots: 12, graphs: [...others, desk, train, land], lagMin: 600, shedMax: 2, cardTo: 'SIM-GUARDIAN', mode: 'partition' as const };
  const startRate = { windowSec: 60, max: 16, supervisorMax: 10, partition: true, capacityReserve: [spot], priorityReserve: [desk, train, land] };
  const w = world([...others, spot, desk, train, land], { ...BASE, reserve, startRate });
  try {
    for (const id of others) expect(launchedIn(await tickTriggers(w.db, w.deps, { only: id }))).toEqual([id]);
    expect(launchedIn(await tickTriggers(w.db, w.deps, { only: spot }))).toEqual([spot]);
    for (const id of [desk, train, land]) expect(launchedIn(await tickTriggers(w.db, w.deps, { only: id }))).toEqual([id]);
    // Seven non-priority supervisors plus one capacity start leave the three priority seats open.
    expect(listLaunches(w.db)).toHaveLength(11);
  } finally { w.db.close(); }
});

test('a second desk attempt is not priority and an ordinary trigger defers when its share is full', async () => {
  const desk = 'gate-desk-agent';
  const ordinary = ids(3);
  const reserve = { slots: 8, graphs: [desk], lagMin: 600, shedMax: 2, cardTo: 'SIM-GUARDIAN', mode: 'partition' as const };
  const startRate = { windowSec: 60, max: 6, supervisorMax: 3, partition: true, priorityReserve: [desk] };
  const w = world([desk, ...ordinary], { ...BASE, reserve, startRate });
  w.deps.launcher!.ledgerStatus = () => 'failed';
  w.deps.launcher!.alive = () => false;
  try {
    w.advance(30_000);
    expect(launchedIn(await tickTriggers(w.db, w.deps, { only: desk }))).toEqual([desk]);
    for (const id of ordinary) expect(launchedIn(await tickTriggers(w.db, w.deps, { only: id }))).toEqual([id]);
    w.advance(31_000);
    const retry = await tickTriggers(w.db, w.deps, { only: desk });
    expect(launchedIn(retry)).toEqual([]);
    expect(retry.find(e => e.graphId === desk && e.event === 'deferred')?.detail).toContain('max=6 − supervisor_max 3');
  } finally { w.db.close(); }
});

test('judge-butler starts after the supervisor start share fills, within the global cap', async () => {
  const rate = { ...shippedPolicy.startRate!, priorityReserve: undefined };
  const supervisors = ids(rate.supervisorMax!);
  const ordinary = ids(rate.max).slice(supervisors.length, -1);
  const judge = 'judge-butler';
  const policy = {
    ...shippedPolicy,
    reserve: { ...shippedPolicy.reserve!, graphs: [...shippedPolicy.reserve!.graphs, ...supervisors] },
    startRate: rate,
  };
  const w = world([...supervisors, ...ordinary, judge], policy);
  try {
    for (const id of [...supervisors, judge]) {
      registerTrigger(w.db, { ...decl(id), goalDeadlineMin: 30 }, { now: new Date(T0 - MIN), update: true });
    }
    for (const id of [...supervisors, ...ordinary]) {
      expect(launchedIn(await tickTriggers(w.db, w.deps, { only: id }))).toEqual([id]);
    }
    expect(launchedIn(await tickTriggers(w.db, w.deps, { only: judge }))).toEqual([judge]);
    expect(listLaunches(w.db)).toHaveLength(rate.max);
  } finally { w.db.close(); }
});

// reason: these seeds model starts made by other tick processes in the same window.
function seedStart(w: ReturnType<typeof world>, graphId: string, way: 'gate' | 'short' | 'slot' | 'own', index: number) {
  const runId = `seed-${way}-${index}`;
  claimLaunch(w.db, { runId, graphId, window: runId, attempt: 1, launchKey: runId, graphPath: join(w.root, `${graphId}.yaml`),
    startedAt: new Date(T0).toISOString(), timeoutSec: BASE.defaultSec, inputJson: '{}', way });
}

test('independent short and slot starts leave the shared brake open', async () => {
  const rate = shippedPolicy.startRate!;
  const own = rate.shed!.own!;
  const w = world(own.graphs, { ...BASE, startRate: rate }, { load1: rate.shed!.load1PerCore + 1, ncpu: 1 });
  try {
    ensureGroupStartTable(w.db); // a table made after these starts would count each of them against every group
    for (let i = 0; i < rate.shed!.max + own.max; i++) seedStart(w, `outside-${i}`, i % 2 ? 'short' : 'slot', i);
    expect(launchedIn(await tickTriggers(w.db, w.deps, { only: own.graphs[0] }))).toEqual([own.graphs[0]]);
    const rows = listLaunches(w.db);
    expect(rows.find(r => r.graphId === own.graphs[0])?.way).toBe('gate');
  } finally { w.db.close(); }
});

test('the own places are bounded together and per graph when the gate is full', async () => {
  const rate = shippedPolicy.startRate!;
  const own = rate.shed!.own!;
  const outsider = 'outside-ordinary';
  const w = world([...own.graphs, outsider], { ...BASE, startRate: { ...rate, supervisorMax: undefined, partition: false, groups: undefined } },
    { load1: rate.shed!.load1PerCore + 1, ncpu: 1 });
  try {
    for (let i = 0; i < rate.shed!.max; i++) seedStart(w, `filler-${i}`, 'gate', i);
    for (const id of own.graphs) expect(launchedIn(await tickTriggers(w.db, w.deps, { only: id }))).toEqual([id]);
    expect(launchedIn(await tickTriggers(w.db, w.deps, { only: outsider }))).toEqual([]);
    expect(listLaunches(w.db).filter(r => r.way === 'own').map(r => r.graphId).sort()).toEqual([...own.graphs].sort());
    expect(listLaunches(w.db).filter(r => r.way === 'own')).toHaveLength(own.max);
  } finally { w.db.close(); }
  const repeat = world([own.graphs[0]!], { ...BASE, startRate: rate }, { load1: rate.shed!.load1PerCore + 1, ncpu: 1 });
  try {
    for (let i = 0; i < rate.shed!.max; i++) seedStart(repeat, `filler-${i}`, 'gate', i);
    seedStart(repeat, own.graphs[0]!, 'own', 0);
    expect(launchedIn(await tickTriggers(repeat.db, repeat.deps))).toEqual([]);
  } finally { repeat.db.close(); }
});

test('a supervisor that goes first under the brake leaves the ordinary share open', async () => {
  const rate = shippedPolicy.startRate!;
  const supervisor = rate.shed!.first![0]!, ordinary = 'sim-ordinary';
  const policy: RunTimeoutPolicy = { ...BASE, reserve: { slots: BASE.hqMax - 1, graphs: [supervisor], lagMin: 600, shedMax: 1, cardTo: 'SIM' }, startRate: { ...rate, groups: undefined } };
  const w = world([supervisor, ordinary], policy, { load1: rate.shed!.load1PerCore + 1, ncpu: 1 });
  try {
    expect(launchedIn(await tickTriggers(w.db, w.deps, { only: supervisor }))).toEqual([supervisor]);
    expect(launchedIn(await tickTriggers(w.db, w.deps, { only: ordinary }))).toEqual([ordinary]);
    expect(listLaunches(w.db).map(r => [r.graphId, r.way]).sort()).toEqual([[supervisor, 'first'], [ordinary, 'gate']].sort());
  } finally { w.db.close(); }
});

test('an own place opens although the budget of its group is spent, and takes nothing from it', async () => {
  const rate = shippedPolicy.startRate!;
  const [mine, mate] = rate.shed!.own!.graphs.slice(-2) as [string, string];
  const groups = { ...rate.groups!, defaultBudget: 1, perGroup: {}, range: [1, 1] as [number, number] };
  const w = world([mine, mate], { ...BASE, startRate: { ...rate, supervisorMax: undefined, partition: false, priorityReserve: undefined, groups } }, { load1: rate.shed!.load1PerCore + 1, ncpu: 1 });
  try {
    recordGroupStart(w.db, 'spent', '*', new Date(T0).toISOString()); // '*' is counted against every group
    expect(launchedIn(await tickTriggers(w.db, w.deps)).sort()).toEqual([mine, mate].sort());
    expect(listLaunches(w.db).map(r => r.way)).toEqual(['own', 'own']);
    expect(w.db.query('SELECT run_id FROM graph_trigger_group_starts').all()).toEqual([{ run_id: 'spent' }]);
  } finally { w.db.close(); }
});

test.each([false, true])('the oldest refused graph takes the forced allowance first (shedding=%s)', async shedding => {
  const rate = shippedPolicy.startRate!;
  const aging = rate.aging!;
  const first = rate.shed!.first![0]!;
  const supervisor = 'sim-old-supervisor';
  const policy: RunTimeoutPolicy = { ...BASE, reserve: { slots: BASE.hqMax - rate.max - aging.forceMax, graphs: [supervisor], lagMin: 600, shedMax: 1, cardTo: 'SIM' },
    startRate: { ...rate, supervisorMax: undefined, partition: false, groups: undefined, capacityReserve: undefined, shed: { ...rate.shed!, first: [first], own: undefined } } };
  const w = world([first, supervisor], policy, { load1: shedding ? rate.shed!.load1PerCore + 1 : 0, ncpu: 1 });
  const older = shedding ? supervisor : first, younger = shedding ? first : supervisor;
  try {
    for (let i = 0; i < (shedding ? rate.shed!.max : rate.max); i++) seedStart(w, `filler-${i}`, 'gate', i);
    for (const [id, offset] of [[older, aging.starvedAfter * 2], [younger, aging.starvedAfter]] as const) {
      for (let i = 0; i < aging.starvedAfter; i++) {
        const window = new Date(T0 - (offset + i + 1) * MIN).toISOString();
        w.db.query("INSERT INTO graph_trigger_fires (graph_id, window, stage, status, attempt, error, updated_at) VALUES (?, ?, 'live', 'stale-skipped', 0, 'coalesced: cap-deferred', ?)").run(id, window, window);
      }
    }
    for (let i = 1; i < aging.forceMax; i++) recordForcedStart(w.db, `prior-${i}`, `prior-${i}`, new Date(T0).toISOString());
    expect(launchedIn(await tickTriggers(w.db, w.deps))).toEqual([older]);
    expect(listLaunches(w.db).filter(r => r.way === 'forced').map(r => r.graphId)).toEqual([older]);
  } finally { w.db.close(); }
  if (!shedding) {
    const calm = world([first, supervisor], policy, { load1: 0, ncpu: 1 });
    try {
      for (let i = 0; i < aging.starvedAfter; i++) {
        const window = new Date(T0 - (i + 1) * MIN).toISOString();
        calm.db.query("INSERT INTO graph_trigger_fires (graph_id, window, stage, status, attempt, error, updated_at) VALUES (?, ?, 'live', 'stale-skipped', 0, 'coalesced: cap-deferred', ?)").run(first, window, window);
      }
      expect(launchedIn(await tickTriggers(calm.db, calm.deps))).toEqual([supervisor, first]);
    } finally { calm.db.close(); }
  }
});

test('old launch tables gain a way and old rows count as gate', () => {
  const dir = mkdtempSync(join(tmpdir(), 'old-launch-')); dirs.push(dir);
  const db = new Database(join(dir, 'registry.db'));
  try {
    db.exec(`CREATE TABLE graph_trigger_launches (run_id TEXT PRIMARY KEY, graph_id TEXT NOT NULL, window TEXT NOT NULL, attempt INTEGER NOT NULL,
      launch_key TEXT NOT NULL, graph_path TEXT NOT NULL, pid INTEGER, pid_started_at TEXT, started_at TEXT NOT NULL, timeout_sec INTEGER NOT NULL,
      status TEXT NOT NULL, ended_at TEXT, error TEXT, input_json TEXT NOT NULL)`);
    db.query("INSERT INTO graph_trigger_launches (run_id, graph_id, window, attempt, launch_key, graph_path, started_at, timeout_sec, status, input_json) VALUES ('old', 'old', 'old', 1, 'old', 'old', ?, 1, 'done', '{}')").run(new Date(T0).toISOString());
    ensureLaunchTable(db);
    expect(listLaunches(db)[0]?.way).toBe('gate');
  } finally { db.close(); }
});


test('own policy rejects malformed limits, and every shipped member has a trigger', () => {
  const head = 'version: 1\nrun_timeout: { default_sec: 60, lag_warn_sec: 60, defer_sec: 30 }\n';
  const rate = shippedPolicy.startRate!;
  const pack = (own: string) => head + `run_concurrency: { hq_max: ${BASE.hqMax}, start_rate: { window_sec: ${rate.windowSec}, max: ${rate.max}, shed: { load1_per_core: ${rate.shed!.load1PerCore}, max: ${rate.shed!.max}, own: ${own} } } }\n`;
  expect(() => parseRunTimeoutPolicy(pack('{ graphs: [missing], max: 0 }'))).toThrow('shed.own.max');
  expect(() => parseRunTimeoutPolicy(pack('{ graphs: [missing], max: 1.5 }'))).toThrow('shed.own.max');
  expect(() => parseRunTimeoutPolicy(pack('{ graphs: [missing], max: 1, extra: 1 }'))).toThrow('shed.own');
  // A package without one of these triggers must still start the others, so the loader does not refuse it. The shipped pack is checked here.
  for (const id of shippedPolicy.startRate!.shed!.own!.graphs)
    expect(existsSync(new URL(`../../graphs/triggers/${id}.yaml`, import.meta.url))).toBe(true);
});

test('the claim stores every admission way in the launch row', () => {
  const w = world([], BASE);
  try {
    const ways = ['gate', 'reserve', 'first', 'reflex', 'slot', 'short', 'own', 'forced'] as const; // reason: complete launch vocabulary
    ways.forEach((way, index) => {
      const runId = `way-${index}`;
      claimLaunch(w.db, { runId, graphId: runId, window: runId, attempt: 1, launchKey: runId, graphPath: join(w.root, `${runId}.yaml`),
        startedAt: new Date(T0).toISOString(), timeoutSec: BASE.defaultSec, inputJson: '{}', way });
    });
    expect(listLaunches(w.db).map(r => r.way).sort()).toEqual([...ways].sort());
  } finally { w.db.close(); }
});
