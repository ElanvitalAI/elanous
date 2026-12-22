// GATE-DESK-DISPATCH-STARVED (OP P0 · 12-11 12:4x KST). Replay of 12-11 12:00–12:38 KST (03:00–03:38Z) on mshq: the start gate
// (#45212 · start_rate max 12 · supervisor_max 4) admitted the reflex desk pass in the ORDINARY share (12 − 4 = 8), and a pass starts
// the supervisor reserve first — 8–10 reserve starts every 2-min tick, so gate-desk sat 22 windows in a row «start_rate.max=12 −
// supervisor_max 4 reached (10 started in the window)» → coalesced, 0 desk passes 02:56Z→03:40Z, test-run queue 40 with 0 running.
// Own literals · fake launcher (no real processes):
//   · old pack (no start_rate_exempt): 20 two-minute ticks with 10 reserve starts each → the desk pass starts 0 times
//   · new pack (reflex_lane.start_rate_exempt: true): the desk pass starts on every tick (20/20) · the reserve still starts
//   · edge: a think-lane ordinary trigger in the same scene still defers on the start gate (the exemption is the reflex lane's only)
//   · edge: the reflex lane stays bounded by reflex_lane.max open runs
//   · parser: start_rate_exempt must be a boolean · the shipped pack reads it true
import { afterEach, expect, setDefaultTimeout, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { listLaunches, loadRunTimeoutPolicy, parseRunTimeoutPolicy, runTimeoutSec, type RunTimeoutPolicy } from './trigger-launch.js';
import { openTriggerRegistry, registerTrigger, tickTriggers, type TriggerDecl, type TriggerTickDeps } from './trigger-registry.js';

setDefaultTimeout(60_000); // 출처: #45212 sims — 200+ launches on a loaded host exceed bun's 5 s default
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

const MIN = 60_000; // 출처: #45212 — one minute in ms (scenario clock unit, not a bound)
const T0 = Date.parse('2026-12-11T03:00:00Z'); // 12:00 KST — the replayed window start
const TICKS = 20; // 03:00Z → 03:38Z every 2 min (the trigger tick cadence of the replay)
const DESK = 'sim-gate-desk';
const ORDINARY = 'sim-ordinary-cron';
/** 10 reserve members due every tick — 12-11 03:10–03:40Z measured 8–11 starts per 2-min tick, mostly reserve graphs. */
const SUPS = Array.from({ length: 10 }, (_, i) => `sim-sup-${String(i).padStart(2, '0')}`);

/** Test-owned copy of the shipped numbers: hq_max is not the binding limit here (100) — only the start gate is. */
function policy(exempt: boolean, reflexMax = 7): RunTimeoutPolicy {
  return { defaultSec: 3600, perGraph: {}, lagWarnSec: 120, deferSec: 30, hqMax: 100,
    reserve: { slots: 8, graphs: SUPS, lagMin: 600, shedMax: 2, cardTo: 'SIM-GUARDIAN', mode: 'carve' },
    reflex: { max: reflexMax, runTimeoutSec: 240, ...(exempt ? { startRateExempt: true } : {}) },
    startRate: { windowSec: 60, max: 12, supervisorMax: 4 } }; // 출처: #45212 — the shipped start_rate numbers (max 12 · supervisor_max 4)
}

function decl(graphId: string, lane?: 'reflex'): TriggerDecl {
  return { graphId, file: `graphs/triggers/${graphId}.yaml`, owner: 'SIM-OWNER', cron: '*/2 * * * *', timeZone: 'UTC',
    goal: { kind: 'file-mtime', path: `{stateRoot}/goals/${graphId}.json` }, goalDeadlineMin: 60, maxAttempts: 3, backoffSec: [30],
    cutoverAfter: 0, staleAfterMin: 30, ...(lane ? { lane } : {}) };
}

function world(p: RunTimeoutPolicy, extra: { id: string; lane?: 'reflex' }[] = []) {
  const base = mkdtempSync(join(tmpdir(), 'desk-starved-')); dirs.push(base);
  const root = join(base, 'versions', 'sim', 'graphs', 'triggers');
  mkdirSync(root, { recursive: true });
  const all: { id: string; lane?: 'reflex' }[] = [...SUPS.map(id => ({ id })), { id: DESK, lane: 'reflex' as const }, ...extra];
  for (const { id } of all) writeFileSync(join(root, `${id}.yaml`), `graph_id: ${id}\n`);
  const stateRoot = join(base, 'state');
  const db = openTriggerRegistry(stateRoot);
  let clock = T0; let nextPid = 5000;
  const alive = new Set<number>();
  const deps: TriggerTickDeps = {
    now: () => new Date(clock), vars: { stateRoot, seatState: base },
    runGraph: async () => { throw new Error('unexpected in-process run'); },
    postCard: async () => 'card', scheduleAction: async () => {},
    launcher: {
      root: join(base, 'versions', 'sim'), timeouts: p,
      start: async () => { const pid = nextPid++; alive.add(pid); return { pid, pidStartedAt: new Date(clock).toISOString() }; },
      alive: pid => alive.has(pid),
      stop: pid => { alive.delete(pid); return `stopped pid ${pid}`; },
      ledgerStatus: () => 'done',
      load: () => ({ load1: 1, ncpu: 18 }),
    },
  };
  for (const { id, lane } of all) registerTrigger(db, decl(id, lane), { now: new Date(T0 - MIN) });
  /** Every run of the previous tick finished and met its goal (a desk pass is seconds · the replay does not hold slots). */
  const goals = join(stateRoot, 'goals'); mkdirSync(goals, { recursive: true });
  const finishAll = () => {
    alive.clear();
    for (const { id } of all) { const f = join(goals, `${id}.json`); writeFileSync(f, '{}'); utimesSync(f, new Date(clock + 1000), new Date(clock + 1000)); }
  };
  return { db, deps, finishAll, advance: (ms: number) => { clock += ms; } };
}

/** Replays TICKS two-minute ticks; returns launched count per graph and the deferral reasons of `watch`. */
async function replay(p: RunTimeoutPolicy, extra: { id: string; lane?: 'reflex' }[] = [], watch = DESK) {
  const w = world(p, extra);
  const launched = new Map<string, number>();
  const why: string[] = [];
  try {
    for (let i = 0; i < TICKS; i++) {
      // the reserve's starts of this minute land first — on mshq they come from the own-process `--only` passes (row isolation) and
      // the serial full pass that puts reserve rows ahead; the sim takes them as `--only` passes so the order is fixed, not racy
      const events = [];
      for (const s of SUPS) events.push(...await tickTriggers(w.db, w.deps, { only: s }));
      events.push(...await tickTriggers(w.db, w.deps));
      for (const e of events) {
        if (e.event === 'launched') launched.set(e.graphId, (launched.get(e.graphId) ?? 0) + 1);
        if (e.event === 'deferred' && e.graphId === watch) why.push(String(e.detail));
      }
      w.finishAll();
      w.advance(2 * MIN);
    }
    return { launched, why, launches: listLaunches(w.db).length };
  } finally { w.db.close(); }
}

test('old pack: 10 reserve starts per tick fill the ordinary share (12 − 4) → the reflex desk pass starts 0 of 20 ticks', async () => {
  const r = await replay(policy(false));
  expect(r.launched.get(DESK) ?? 0).toBe(0);
  expect(r.why.length).toBeGreaterThanOrEqual(TICKS); // every tick defers (the fresh window ⊕ the coalescing retry)
  expect(r.why.every(d => d.includes('run_concurrency.start_rate.max=12 − supervisor_max 4 reached (10 started in the window)'))).toBe(true);
  expect(SUPS.every(s => r.launched.get(s) === TICKS)).toBe(true); // the reserve itself never waits
});

test('new pack (reflex_lane.start_rate_exempt): the desk pass starts on every tick · the reserve still starts every tick', async () => {
  const r = await replay(policy(true));
  expect(r.launched.get(DESK)).toBe(TICKS);
  expect(r.why).toEqual([]);
  expect(SUPS.every(s => r.launched.get(s) === TICKS)).toBe(true);
});

test('edge: a think-lane ordinary trigger in the same scene still defers on the start gate — the exemption is the reflex lane only', async () => {
  const r = await replay(policy(true), [{ id: ORDINARY }], ORDINARY);
  expect(r.launched.get(DESK)).toBe(TICKS);
  expect(r.launched.get(ORDINARY) ?? 0).toBe(0);
  expect(r.why.every(d => d.includes('supervisor_max 4 reached'))).toBe(true);
});

test('edge: exempt reflex runs stay bounded by reflex_lane.max open runs', async () => {
  const sensors = Array.from({ length: 3 }, (_, i) => ({ id: `sim-sensor-${i}`, lane: 'reflex' as const }));
  const w = world(policy(true, 2), sensors);
  try {
    const events = await tickTriggers(w.db, w.deps);
    const reflexStarted = events.filter(e => e.event === 'launched' && (e.graphId === DESK || e.graphId.startsWith('sim-sensor-')));
    expect(reflexStarted.length).toBe(2); // 출처: test-owned reflex max 2 — 4 reflex triggers due, 2 open at most
    const refused = events.filter(e => e.event === 'deferred' && (e.graphId === DESK || e.graphId.startsWith('sim-sensor-')));
    expect(refused.length).toBe(2); // the other two reflex triggers wait on the lane, not on the start gate
    expect(refused.every(e => String(e.detail).includes('run_concurrency.reflex_lane.max=2 reached'))).toBe(true);
  } finally { w.db.close(); }
});

test('edge: host shedding (load1/core over the shed line) → the reflex desk pass still starts · a think ordinary run stops at shed.max', async () => {
  // test-owned shed: max 12 → 2 starts a minute when load1/core > 3 (mshq 12-11 08:59 load1 52 on 18 cores = 2.9/core)
  const shed: RunTimeoutPolicy = { ...policy(true), startRate: { windowSec: 60, max: 12, supervisorMax: 4, shed: { load1PerCore: 3, max: 2 } } }; // 출처: #45212 — shipped max ⊕ a test-owned shed line
  const w = world(shed, [{ id: ORDINARY }]);
  w.deps.launcher!.load = () => ({ load1: 90, ncpu: 18 });
  try {
    const events: Awaited<ReturnType<typeof tickTriggers>> = [];
    for (const s of SUPS) events.push(...await tickTriggers(w.db, w.deps, { only: s }));
    events.push(...await tickTriggers(w.db, w.deps));
    const started = events.filter(e => e.event === 'launched').map(e => e.graphId);
    expect(started).toContain(DESK);
    expect(started).not.toContain(ORDINARY);
    expect(started.filter(g => SUPS.includes(g)).length).toBe(2); // the shed bounds the think starts (supervisors included)
  } finally { w.db.close(); }
});

test('parser: start_rate_exempt must be a boolean · absent = counted · the shipped pack reads it true', () => {
  const head = 'version: 1\nrun_timeout: { default_sec: 60, lag_warn_sec: 60, defer_sec: 30 }\n';
  expect(parseRunTimeoutPolicy(head + 'run_concurrency: { hq_max: 3, reflex_lane: { max: 2, run_timeout_sec: 60 } }\n').reflex?.startRateExempt)
    .toBeUndefined();
  expect(parseRunTimeoutPolicy(head + 'run_concurrency: { hq_max: 3, reflex_lane: { max: 2, run_timeout_sec: 60, start_rate_exempt: true } }\n').reflex?.startRateExempt)
    .toBe(true);
  expect(() => parseRunTimeoutPolicy(head + 'run_concurrency: { hq_max: 3, reflex_lane: { max: 2, run_timeout_sec: 60, start_rate_exempt: "yes" } }\n'))
    .toThrow('reflex_lane.start_rate_exempt must be a boolean');
  const shipped = parseRunTimeoutPolicy(readFileSync(join(import.meta.dir, '../..', 'graphs', 'policies', 'trigger-registry.yaml'), 'utf8'));
  expect(shipped.reflex?.startRateExempt).toBe(true);
  expect(shipped.startRate?.max).toBeGreaterThan(0); // 출처: #45212 — the start gate itself stays for the think lane
  // fleet-conductor (think · LLM authoring) is a reserve member (FLEET-CONDUCTOR-TICK-STARVED 12-12 · first in line lost to aged ordinary triggers), not the reflex lane
  expect(loadRunTimeoutPolicy().reserve?.graphs).toContain('fleet-conductor');
});

test('reflex per_graph: a measured exception outlives the lane limit · the others keep it', () => {
  const shipped = parseRunTimeoutPolicy(readFileSync(join(import.meta.dir, '../..', 'graphs', 'policies', 'trigger-registry.yaml'), 'utf8'));
  expect(['hq-backup-chain-tail', 'hq-backup-chain-status', 'gate-desk'].map(id => runTimeoutSec(shipped, id, 15, 'reflex'))).toEqual([840, 840, 240]);
  expect(() => parseRunTimeoutPolicy('version: 1\nrun_timeout: { default_sec: 60, lag_warn_sec: 60, defer_sec: 30 }\n'
    + 'run_concurrency: { hq_max: 3, reflex_lane: { max: 2, run_timeout_sec: 60, per_graph: { a: 0 } } }\n')).toThrow('per_graph must be a map');
});
