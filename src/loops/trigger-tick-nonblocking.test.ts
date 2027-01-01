// TRIGGER-TICK-NONBLOCKING (0.4.3 · 대표 12-01 «손이 온통 스턱 · 착지 대기 234»). 12-01 20:4x: one registry tick ran the land
// graph in-process for 9 min+ → 5 stacked ticks, trigger-tick DEAD, every other trigger stopped; a rail swap made the graph
// file under `current/` vanish for a moment → 2 ENOENT failures. These scenes prove the fix with independent literals:
//   · a real child (sleep) outlives the tick — the tick returns at once; past its timeout the exact pid is stopped → exception
//   · sim world seeds 1–5: a synthetic «land triage» that holds 10 min ⊕ three fast triggers ⊕ a rail swap at a seeded minute
//     → fast trigger launch delay ≤ 120 s · at most one open launch per trigger · 0 ENOENT failures · swap = deferred, not failed
//   · watchers roll-up shows per-trigger lag
import { afterEach, expect, test } from 'bun:test';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Database } from 'bun:sqlite';
import { psProcessStartMs } from '../harness/harness-stop.js';
import { createBody, type WatchersCheckDeps } from '../loop-agent/bodies/watchers-check.js';
import { withPolicies } from '../loop-agent/policy-context.js';
import { readGraphFile } from '../graph-v2/graph-document.js';
import { finishLaunch, launchAlive, listLaunches, loadRunTimeoutPolicy, parseRunTimeoutPolicy, pinRoot, runLaunchChild, runTimeoutSec, stopLaunch, triggerLagRows,
  type LaunchRow, type RunTimeoutPolicy } from './trigger-launch.js';
import { listFires, openTriggerRegistry, registerTrigger, tickTriggers, type TickEvent, type TriggerDecl, type TriggerLauncher,
  type TriggerTickDeps } from './trigger-registry.js';

const dirs: string[] = [];
const procs: ChildProcess[] = [];
afterEach(() => {
  for (const p of procs.splice(0)) if (p.exitCode === null && p.signalCode === null) p.kill('SIGKILL'); // exact child, never pkill
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const SEC = 1000; // 출처: #41669 — one second in ms (the scenario clock unit, not a bound)
const MIN = 60 * SEC; // 출처: #41669 — one minute in ms (the scenario clock unit, not a bound)
const T0 = Date.parse('2026-11-30T12:00:00Z'); // virtual clock origin (in the past, so real goal-file mtimes are ≥ every window)
/** Test-owned policy (not the shipped pack): land triage 15 min, everything else 5 min. */
const POLICY: RunTimeoutPolicy = { defaultSec: 300, perGraph: { 'sim-land-triage': 900 }, lagWarnSec: 120, deferSec: 30, hqMax: 12 };

function rng(seed: number): () => number { let s = seed >>> 0; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32; }; }

function decl(graphId: string, cron: string): TriggerDecl {
  return { graphId, file: `graphs/triggers/${graphId}.yaml`, owner: 'SIM-OWNER', cron, timeZone: 'UTC',
    goal: { kind: 'file-mtime', path: `{stateRoot}/goals/${graphId}.json` }, goalDeadlineMin: 5, maxAttempts: 2, backoffSec: [30],
    cutoverAfter: 0, staleAfterMin: 30 };
}

/** An install tree: <base>/versions/<sha>/graphs/triggers/<id>.yaml ⊕ <base>/current → versions/<sha>. */
function install(base: string, sha: string, ids: readonly string[]): string {
  const dir = join(base, 'versions', sha, 'graphs', 'triggers');
  mkdirSync(dir, { recursive: true });
  for (const id of ids) writeFileSync(join(dir, `${id}.yaml`), `graph_id: ${id}\n`);
  return join(base, 'versions', sha);
}

test('shipped pack: run_timeout block reads default 1200 s · land-graph 1800 s · gate-desk 300 s · lag warn 120 s · defer 30 s', () => {
  const p = loadRunTimeoutPolicy();
  expect([p.defaultSec, p.perGraph['land-graph'], p.perGraph['gate-desk'], p.lagWarnSec, p.deferSec]).toEqual([1200, 1800, 300, 120, 30]);
  expect(() => parseRunTimeoutPolicy('version: 1\nrun_timeout: { default_sec: 0, lag_warn_sec: 1, defer_sec: 1 }\n')).toThrow('run_timeout.default_sec must be a positive number');
  expect(() => parseRunTimeoutPolicy('version: 1\n')).toThrow('run_timeout block is required');
});

test('run cap follows the graph\'s own goal deadline: per_graph listed wins · unlisted deadline 70 → 4200 s · unlisted deadline 5 → default 1200 s (TRIGGER-RUN-CAP-DEADLINE)', () => {
  const p = loadRunTimeoutPolicy();
  expect(runTimeoutSec(p, 'gate-desk', 70)).toBe(300);
  expect(runTimeoutSec(p, 'land-graph', 90)).toBe(1800);
  expect(runTimeoutSec(p, 'landing-heal', 70)).toBe(4200);
  expect(runTimeoutSec(p, 'pr-triage', 5)).toBe(1200);
  expect(runTimeoutSec(p, 'pr-triage')).toBe(1200);
  expect(runTimeoutSec(p, 'pr-triage', Number.NaN)).toBe(1200);
});

test('pinRoot: a symlinked install resolves to versions/<sha>; a dangling link (rail swap mid-flight) is null, never a throw', () => {
  const base = mkdtempSync(join(tmpdir(), 'ttick-pin-')); dirs.push(base);
  const a = install(base, 'aaa111', ['x']);
  symlinkSync(a, join(base, 'current'));
  expect(pinRoot(join(base, 'current'))).toBe(pinRoot(a));
  expect(pinRoot(join(base, 'current'))!.endsWith('/versions/aaa111')).toBe(true);
  rmSync(a, { recursive: true });
  expect(pinRoot(join(base, 'current'))).toBeNull();
});

test('run-launch child body: reports done / failed on the launch row once; a missing graph file is a failed run, not a throw', async () => {
  const base = mkdtempSync(join(tmpdir(), 'ttick-child-')); dirs.push(base);
  const db = openTriggerRegistry(join(base, 'state'));
  try {
    const { claimLaunch } = await import('./trigger-launch.js');
    const g = join(base, 'g.yaml'); writeFileSync(g, 'graph_id: g\n');
    claimLaunch(db, { runId: 'run-ok', graphId: 'g', window: '2026-11-30T12:00:00.000Z', attempt: 1, launchKey: 'g@w#1', graphPath: g, startedAt: '2026-11-30T12:00:01.000Z', timeoutSec: 60, inputJson: '{"k":1}' });
    claimLaunch(db, { runId: 'run-gone', graphId: 'h', window: '2026-11-30T12:00:00.000Z', attempt: 1, launchKey: 'h@w#1', graphPath: join(base, 'missing.yaml'), startedAt: '2026-11-30T12:00:01.000Z', timeoutSec: 60, inputJson: '{}' });
    const seen: unknown[] = [];
    expect(await runLaunchChild(db, 'run-ok', base, async (_p, input) => { seen.push(input); return { status: 'done' }; })).toEqual({ status: 'done' });
    expect(seen).toEqual([{ k: 1 }]);
    const gone = await runLaunchChild(db, 'run-gone', base, async () => ({ status: 'done' }));
    expect(gone.status).toBe('failed');
    expect(gone.error).toContain('graph file missing:');
    expect(listLaunches(db).map(l => `${l.runId}:${l.status}`).sort()).toEqual(['run-gone:failed', 'run-ok:done']);
    expect(finishLaunch(db, 'run-ok', 'lost', '2026-11-30T12:05:00.000Z')).toBe(false); // closed once
  } finally { db.close(); }
});

async function sleeper(): Promise<{ child: ChildProcess; pid: number; startedAt: string }> {
  const child = spawn('sleep', ['300'], { stdio: 'ignore', detached: true });
  procs.push(child);
  const pid = child.pid!;
  let started: number | null = null;
  for (let i = 0; i < 50 && started === null; i++) { started = psProcessStartMs(pid); if (started === null) await Bun.sleep(20); }
  if (started === null) throw new Error(`cannot read start time of pid ${pid}`);
  return { child, pid, startedAt: new Date(started).toISOString() };
}

// Remote pregate hosts (aws2 · spot) ran the real-child test in 6.4 s and the 30-minute sim world in 5–33 s against bun's
// 5 s default — the work is the same, the host is slower. 출처: #43815 pregate receipts 43815-65e63a28bf62-aws2 · 43815-df298f9ef69b-spot.
const SLOW_HOST_TEST_MS = 60_000; // 출처: #43815 — the slowest observed run (33.3 s) with headroom

test('real child: the tick returns while the run lives on; the next tick holds the trigger; past its timeout the exact pid is stopped → exception card', async () => {
  const base = mkdtempSync(join(tmpdir(), 'ttick-real-')); dirs.push(base);
  const root = install(base, 'bbb222', ['sim-land-triage']);
  const db = openTriggerRegistry(join(base, 'state'));
  let clock = T0;
  const cards: string[] = [];
  const started: Array<{ pid: number; child: ChildProcess }> = [];
  const launcher: TriggerLauncher = {
    root, timeouts: POLICY,
    start: async () => { const s = await sleeper(); started.push(s); return { pid: s.pid, pidStartedAt: s.startedAt }; },
    alive: (pid, at) => launchAlive(pid, at, psProcessStartMs, 5 * SEC),
    stop: (pid, at) => stopLaunch(pid, at, psProcessStartMs, 5 * SEC),
  };
  const deps: TriggerTickDeps = { now: () => new Date(clock), vars: { seatState: join(base, 'seat'), stateRoot: join(base, 'state') },
    runGraph: async () => { throw new Error('the tick must not run the graph in-process'); },
    postCard: async (owner, body) => { cards.push(`${owner}: ${body}`); return `card-${cards.length}`; }, scheduleAction: async () => {}, launcher };
  try {
    registerTrigger(db, decl('sim-land-triage', '*/2 * * * *'), { now: new Date(T0 - MIN) });
    const wall = performance.now();
    const first = await tickTriggers(db, deps);
    expect(performance.now() - wall).toBeLessThan(3 * SEC);
    expect(first.map(e => e.event)).toEqual(['launched']);
    expect(first[0]!.detail).toContain(`pid ${started[0]!.pid} · timeout 900s`);
    expect(launchAlive(started[0]!.pid, listLaunches(db)[0]!.pidStartedAt, psProcessStartMs, 5 * SEC)).toBe(true);

    clock = T0 + 4 * MIN; // next window, run still alive → held, no second launch
    const second = await tickTriggers(db, deps);
    expect(second.map(e => e.event)).toEqual(['skipped-in-flight']);
    expect(started.length).toBe(1);

    clock = T0 + 15 * MIN + 1 * SEC; // 901 s > 900 s timeout
    const third = await tickTriggers(db, deps);
    // the new window is still held (the old runner is alive at the start of this tick), then the collect step stops it
    expect(third.map(e => e.event)).toEqual(['skipped-in-flight', 'run-timeout', 'exception']);
    expect(third[1]!.detail).toContain(`ran 901s > 900s — SIGTERM process group ${started[0]!.pid}`);
    await new Promise<void>(done => { if (started[0]!.child.exitCode !== null || started[0]!.child.signalCode !== null) done(); else started[0]!.child.once('exit', () => done()); });
    expect(started[0]!.child.signalCode).toBe('SIGTERM');
    expect(listFires(db, 'sim-land-triage').find(f => f.window === '2026-11-30T12:00:00.000Z')!.status).toBe('exception');
    expect(cards.length).toBe(1);
    expect(cards[0]).toStartWith('SIM-OWNER: [graph-trigger exception] sim-land-triage window 2026-11-30T12:00:00.000Z');
    expect(listLaunches(db)[0]!.status).toBe('killed');

    clock = T0 + 16 * MIN + 5 * SEC; // the trigger is free again: the next window launches one fresh run
    expect((await tickTriggers(db, deps)).map(e => e.event)).toEqual(['launched']);
    expect(started.length).toBe(2);
  } finally { db.close(); }
}, SLOW_HOST_TEST_MS);

/**
 * Sim world: virtual processes on a virtual clock. Each tick lands 0–20 s (seeded) after the minute. `sim-land-triage` holds
 * 10 min per run; three fast triggers run 5–40 s. The install is swapped from versions/A to versions/B at a seeded minute: the
 * `current` link dangles for one tick (unlink → tick → link). Every tick builds a fresh launcher pinned like the CLI tick.
 */
function simWorld(seed: number) {
  const r = rng(Math.imul(seed, 2654435761)); // spread small seeds (an LCG's first draw is nearly equal for 1..5)
  const base = mkdtempSync(join(tmpdir(), `ttick-sim-${seed}-`)); dirs.push(base);
  const ids = ['sim-land-triage', 'sim-judge-butler', 'sim-gate-desk', 'sim-pr-triage'];
  const a = install(base, 'aaaa0001', ids); install(base, 'bbbb0002', ids);
  const current = join(base, 'current');
  symlinkSync(a, current);
  const stateRoot = join(base, 'state');
  mkdirSync(join(stateRoot, 'goals'), { recursive: true });
  const db = openTriggerRegistry(stateRoot);
  registerTrigger(db, decl('sim-land-triage', '*/2 * * * *'), { now: new Date(T0 - MIN) });
  registerTrigger(db, decl('sim-judge-butler', '*/2 * * * *'), { now: new Date(T0 - MIN) });
  registerTrigger(db, decl('sim-gate-desk', '* * * * *'), { now: new Date(T0 - MIN) });
  registerTrigger(db, decl('sim-pr-triage', '1-59/2 * * * *'), { now: new Date(T0 - MIN) });
  let clock = T0;
  let nextPid = 40_000 + seed * 100;
  const procs = new Map<number, { runId: string; graphId: string; endAt: number; killed: boolean }>();
  const runtimeMs = (graphId: string): number => graphId === 'sim-land-triage' ? 10 * MIN : (5 + Math.floor(r() * 35)) * SEC;
  const launcherAt = (): TriggerLauncher => ({
    root: pinRoot(current), timeouts: POLICY,
    start: async (l: LaunchRow) => { const pid = nextPid++; procs.set(pid, { runId: l.runId, graphId: l.graphId, endAt: clock + runtimeMs(l.graphId), killed: false }); return { pid, pidStartedAt: new Date(clock).toISOString() }; },
    alive: pid => { const p = procs.get(pid); return !!p && !p.killed && clock < p.endAt; },
    stop: pid => { const p = procs.get(pid); if (p) p.killed = true; return `SIGTERM process group ${pid}`; },
  });
  const deps = (launcher: TriggerLauncher): TriggerTickDeps => ({ now: () => new Date(clock), vars: { seatState: join(base, 'seat'), stateRoot },
    runGraph: async () => { throw new Error('in-process run'); }, postCard: async () => 'card', scheduleAction: async () => {}, launcher });
  /** Virtual children that reached their end write their goal and report done (what `run-launch` does). */
  const settle = (): void => {
    for (const p of procs.values()) {
      if (p.killed || clock < p.endAt) continue;
      if (finishLaunch(db, p.runId, 'done', new Date(p.endAt).toISOString())) writeFileSync(join(stateRoot, 'goals', `${p.graphId}.json`), '{}');
    }
  };
  const swapAtMin = 5 + (seed * 4) % 20; // seeds 1–5 → minutes 9 · 13 · 17 · 21 · 5 (a land run is in flight at some, not others)
  const events: TickEvent[] = [];
  let maxOpen = 0;
  const run = async (minutes: number) => {
    for (let m = 0; m < minutes; m++) {
      clock = T0 + m * MIN + Math.floor(r() * 20) * SEC;
      settle();
      if (m === swapAtMin) unlinkSync(current); // rail: old link gone …
      events.push(...await tickTriggers(db, deps(launcherAt())));
      if (m === swapAtMin) { symlinkSync(join(base, 'versions', 'bbbb0002'), `${current}.new`); renameSync(`${current}.new`, current); } // … new link after the tick
      const open = db.query(`SELECT graph_id, COUNT(*) AS n FROM graph_trigger_launches WHERE status = 'running' GROUP BY graph_id`).all() as Array<{ n: number }>;
      maxOpen = Math.max(maxOpen, ...open.map(o => o.n), 0);
    }
  };
  return { db, run, events, swapAtMin, maxOpen: () => maxOpen, close: () => db.close() };
}

for (const seed of [1, 2, 3, 4, 5]) {
  test(`sim seed ${seed}: land triage holding 10 min never delays the others past 120 s · one open launch per trigger · rail swap = deferred, 0 ENOENT`, async () => {
    const w = simWorld(seed);
    try {
      await w.run(30);
      const launches = listLaunches(w.db, { limit: 500 });
      const fast = launches.filter(l => l.graphId !== 'sim-land-triage' && l.attempt === 1);
      const delays = fast.map(l => (Date.parse(l.startedAt) - Date.parse(l.window)) / SEC);
      const deferred = w.events.filter(e => e.event === 'deferred');
      const report = { seed, swapAtMin: w.swapAtMin, launches: launches.length, fastLaunches: fast.length,
        maxFastDelaySec: Math.max(...delays), maxOpenPerTrigger: w.maxOpen(), deferred: deferred.length,
        enoent: w.events.filter(e => /ENOENT/.test(e.detail ?? '')).length, exceptions: w.events.filter(e => e.event === 'exception').length,
        landRuns: launches.filter(l => l.graphId === 'sim-land-triage').length };
      console.log(`[TRIGGER-TICK-NONBLOCKING sim] ${JSON.stringify(report)}`);
      expect(fast.length).toBeGreaterThanOrEqual(40);           // ~15 + 15 + 30 windows over 30 min
      expect(report.maxFastDelaySec).toBeLessThanOrEqual(120);  // the cell's bound: other triggers late ≤ 2 min
      expect(report.maxOpenPerTrigger).toBe(1);                 // same trigger never runs twice at once
      expect(report.enoent).toBe(0);
      expect(report.exceptions).toBe(0);
      expect(report.deferred).toBeGreaterThanOrEqual(1);        // the swap tick deferred its launches instead of failing them
      expect(deferred.every(e => e.detail!.startsWith('package root does not resolve (rail swap?)'))).toBe(true);
      expect(report.landRuns).toBeGreaterThanOrEqual(2);         // 10-min runs, held in between: 30 min → 2–3 runs
      expect(report.landRuns).toBeLessThanOrEqual(3);
      const butler = listFires(w.db, 'sim-judge-butler');
      expect(butler.filter(f => f.status === 'exception')).toEqual([]);
    } finally { w.close(); }
  }, SLOW_HOST_TEST_MS);
}

test('watchers roll-up: per-trigger lag line ⊕ a late trigger (past its timeout) is a subject', async () => {
  const base = mkdtempSync(join(tmpdir(), 'ttick-watch-')); dirs.push(base);
  const db: Database = openTriggerRegistry(join(base, 'state'));
  try {
    db.exec(`INSERT INTO graph_trigger_launches (run_id, graph_id, window, attempt, launch_key, graph_path, pid, pid_started_at, started_at, timeout_sec, status, input_json) VALUES
      ('r1', 'sim-land-triage', '2026-11-30T12:00:00.000Z', 1, 'k1', '/g', 1, '2026-11-30T12:00:05.000Z', '2026-11-30T12:00:05.000Z', 900, 'running', '{}'),
      ('r2', 'sim-gate-desk', '2026-11-30T12:16:00.000Z', 1, 'k2', '/g', 2, '2026-11-30T12:16:12.000Z', '2026-11-30T12:16:12.000Z', 300, 'done', '{}')`);
    const now = new Date('2026-11-30T12:16:40.000Z');
    const rows = triggerLagRows(db, now, POLICY);
    expect(rows.map(r => [r.graphId, r.inFlightSec, r.launchDelaySec, r.late])).toEqual([['sim-gate-desk', null, 12, false], ['sim-land-triage', 995, 5, true]]);
    const deps: WatchersCheckDeps = { beats: () => [{ name: 'trigger-tick', at: now.toISOString(), saw: 1, everyMin: 2 }], sourceHead: () => null,
      cardIds: () => [], triggerIds: () => new Set(), triggerLags: () => rows };
    const policy = (readGraphFile(join(import.meta.dir, '../../graphs/triggers/watchers-check-agent.yaml')) as { body: { policies: Record<string, number> } }).body.policies;
    const obs = await withPolicies(policy, async () => createBody({ stateRoot: base } as never, deps).observe({ now } as never));
    expect(obs.facts).toContain('트리거 지연 1/2: sim-land-triage 실행 16m35s/15m00s · 발사 지연 5s');
    expect(obs.subjects.find(s => s.id === 'trigger:sim-land-triage')!.summary).toBe('owner=unassigned; action=repair trigger timeout · 지연 · sim-land-triage 실행 16m35s/15m00s · 발사 지연 5s · 레지스트리가 타임아웃에 멈추고 주인 카드');
  } finally { db.close(); }
});

test('HQ concurrency policy requires a positive integer hq_max', () => {
  const base = 'version: 1\nrun_timeout: { default_sec: 300, lag_warn_sec: 120, defer_sec: 30 }\n';
  expect(parseRunTimeoutPolicy(base + 'run_concurrency: { hq_max: 4 }\n').hqMax).toBe(4);
  for (const invalid of ['', 'run_concurrency: { hq_max: 0 }', 'run_concurrency: { hq_max: 1.5 }', 'run_concurrency: { hq_max: "4" }']) {
    expect(() => parseRunTimeoutPolicy(base + invalid)).toThrow('run_concurrency.hq_max must be a positive integer');
  }
});

test('HQ cap reserves the last slot across overlapping ticks before spawn returns a PID', async () => {
  const base = mkdtempSync(join(tmpdir(), 'ttick-hq-cap-')); dirs.push(base);
  const stateRoot = join(base, 'state');
  const root = install(base, 'cap', ['first', 'second']);
  const db = openTriggerRegistry(stateRoot);
  const other = openTriggerRegistry(stateRoot);
  const spawn = Promise.withResolvers<{ pid: number; pidStartedAt: string }>();
  const deps: TriggerTickDeps = {
    now: () => new Date(T0), vars: { stateRoot, seatState: base },
    runGraph: async () => { throw new Error('unexpected in-process run'); },
    postCard: async () => { throw new Error('unexpected failure card'); },
    scheduleAction: async () => {},
    launcher: {
      root, timeouts: { ...POLICY, hqMax: 1 },
      start: async launch => {
        if (launch.graphId !== 'first') throw new Error('second spawn exceeded cap');
        return spawn.promise;
      },
      alive: () => true, stop: () => { throw new Error('unexpected stop'); },
    },
  };
  let first: Promise<TickEvent[]> | undefined;
  try {
    for (const id of ['first', 'second']) registerTrigger(db, decl(id, '0 * * * *'), { now: new Date(T0 - MIN) });
    first = tickTriggers(db, deps, { only: 'first' });
    expect(await tickTriggers(other, deps, { only: 'second' })).toMatchObject([
      { graphId: 'second', event: 'deferred', detail: expect.stringContaining('hq_max=1 reached (live=0, pending=1)') },
    ]);
    expect(listFires(other, 'second')).toMatchObject([{ status: 'retry-wait', attempt: 0, runId: null }]);
    expect(listLaunches(other)).toMatchObject([{ graphId: 'first', pid: null }]);
  } finally {
    spawn.resolve({ pid: 4242, pidStartedAt: new Date(T0).toISOString() });
    try { expect(await first).toMatchObject([{ graphId: 'first', event: 'launched' }]); }
    finally { other.close(); db.close(); }
  }
});

test('HQ cap keeps a PID-less reservation past the PID grace while its spawn is still in flight', async () => {
  const base = mkdtempSync(join(tmpdir(), 'ttick-hq-cap-grace-')); dirs.push(base);
  const stateRoot = join(base, 'state');
  const root = install(base, 'cap', ['first', 'second']);
  const db = openTriggerRegistry(stateRoot);
  const other = openTriggerRegistry(stateRoot);
  const spawn = Promise.withResolvers<{ pid: number; pidStartedAt: string }>();
  let clock = T0;
  const deps: TriggerTickDeps = {
    now: () => new Date(clock), vars: { stateRoot, seatState: base },
    runGraph: async () => { throw new Error('unexpected in-process run'); },
    postCard: async () => { throw new Error('unexpected failure card'); },
    scheduleAction: async () => {},
    launcher: {
      root, timeouts: { ...POLICY, hqMax: 1 },
      start: async launch => {
        if (launch.graphId !== 'first') throw new Error('second spawn exceeded cap');
        return spawn.promise;
      },
      alive: () => true, stop: () => { throw new Error('unexpected stop'); },
    },
  };
  let first: Promise<TickEvent[]> | undefined;
  try {
    for (const id of ['first', 'second']) registerTrigger(db, decl(id, '0 * * * *'), { now: new Date(T0 - MIN) });
    first = tickTriggers(db, deps, { only: 'first' });
    clock = T0 + 2 * MIN; // past LAUNCH_PID_GRACE_MS (one nexus beat) — the first spawn has not returned
    expect(await tickTriggers(other, deps, { only: 'second' })).toMatchObject([
      { graphId: 'second', event: 'deferred', detail: expect.stringContaining('hq_max=1 reached (live=0, pending=1)') },
    ]);
    expect(listFires(other, 'second')).toMatchObject([{ status: 'retry-wait', attempt: 0, runId: null }]);
    expect(listLaunches(other)).toMatchObject([{ graphId: 'first', pid: null }]);
  } finally {
    spawn.resolve({ pid: 4242, pidStartedAt: new Date(T0).toISOString() });
    try { expect(await first).toMatchObject([{ graphId: 'first', event: 'launched' }]); }
    finally { other.close(); db.close(); }
  }
});
