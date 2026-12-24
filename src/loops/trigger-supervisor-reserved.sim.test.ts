// TRIGGER-SUPERVISOR-RESERVED-SLOTS (12-09 08:2x KST · P0). HQ measured: run_concurrency.hq_max 12 always full of ordinary runs,
// 185 windows deferred, train-manager-agent deferred every tick → no tick 06:15→08:2x, landing 7–9/h. These scenes use their own
// literals (not the shipped numbers) and a fake launcher (no real processes):
//   · cap full of low-priority runs → a supervisor window still launches (reserved slot) · an ordinary one still defers
//   · reserve full too, supervisor deferred past lag_min → the newest ordinary live runs are shed (exact pid · start) + one card
//   · shipped pack: the reserve block reads and lists the supervisor graphs
import { afterEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { admitLaunch, classifyReserve, listLaunches, loadRunTimeoutPolicy, parseRunTimeoutPolicy, type RunTimeoutPolicy } from './trigger-launch.js';
import { listFires, openTriggerRegistry, registerTrigger, tickTriggers, type TriggerDecl, type TriggerTickDeps } from './trigger-registry.js';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

const MIN = 60_000; // 출처: #44519 — one minute in ms (the scenario clock unit, not a bound)
const T0 = Date.parse('2026-12-09T00:00:00Z'); // virtual clock origin
const SUP = 'sim-train-manager';
/** Test-owned policy: shared cap 3 · one reserved supervisor slot · lag 20 min · shed 2. */
const POLICY: RunTimeoutPolicy = { defaultSec: 3600, perGraph: {}, lagWarnSec: 120, deferSec: 30, hqMax: 3,
  // the #44519 scenes measure the `additive` meaning (TRIGGER-RESERVE-CARVE keeps it as an explicit mode)
  reserve: { slots: 1, graphs: [SUP], lagMin: 20, shedMax: 2, cardTo: 'SIM-GUARDIAN', mode: 'additive' } };

function decl(graphId: string, cron: string): TriggerDecl {
  return { graphId, file: `graphs/triggers/${graphId}.yaml`, owner: 'SIM-OWNER', cron, timeZone: 'UTC',
    goal: { kind: 'file-mtime', path: `{stateRoot}/goals/${graphId}.json` }, goalDeadlineMin: 60, maxAttempts: 3, backoffSec: [30],
    cutoverAfter: 0, staleAfterMin: 120 };
}

function world(ids: readonly string[], policy: RunTimeoutPolicy) {
  const base = mkdtempSync(join(tmpdir(), 'tsup-')); dirs.push(base);
  const root = join(base, 'versions', 'sim', 'graphs', 'triggers');
  mkdirSync(root, { recursive: true });
  for (const id of ids) writeFileSync(join(root, `${id}.yaml`), `graph_id: ${id}\n`);
  const stateRoot = join(base, 'state');
  const db = openTriggerRegistry(stateRoot);
  let clock = T0;
  let nextPid = 5000;
  const alive = new Set<number>();
  const stopped: number[] = [];
  const cards: string[] = [];
  const deps: TriggerTickDeps = {
    now: () => new Date(clock), vars: { stateRoot, seatState: base },
    runGraph: async () => { throw new Error('unexpected in-process run'); },
    postCard: async (owner, body) => { cards.push(`${owner}: ${body}`); return `card-${cards.length}`; },
    scheduleAction: async () => {},
    launcher: {
      root: join(base, 'versions', 'sim'), timeouts: policy,
      start: async () => { const pid = nextPid++; alive.add(pid); return { pid, pidStartedAt: new Date(clock).toISOString() }; },
      alive: pid => alive.has(pid),
      stop: pid => { alive.delete(pid); stopped.push(pid); return `stopped pid ${pid}`; },
    },
  };
  return { db, deps, stopped, cards, alive, advance: (ms: number) => { clock += ms; } };
}

const ORDINARY = ['low-a', 'low-b', 'low-c', 'low-d'];

test('cap full of low-priority runs → the supervisor tick still launches in its reserved slot; a fourth ordinary run defers', async () => {
  const w = world([...ORDINARY, SUP], POLICY);
  try {
    for (const id of ORDINARY.slice(0, 3)) registerTrigger(w.db, decl(id, '0 * * * *'), { now: new Date(T0 - MIN) });
    await tickTriggers(w.db, w.deps); // three ordinary runs fill hq_max 3
    expect(listLaunches(w.db).filter(l => l.status === 'running').length).toBe(3);
    registerTrigger(w.db, decl('low-d', '0 * * * *'), { now: new Date(T0 - MIN) });
    registerTrigger(w.db, decl(SUP, '0 * * * *'), { now: new Date(T0 - MIN) });
    const events = await tickTriggers(w.db, w.deps);
    expect(events.find(e => e.graphId === SUP && e.event === 'launched')).toBeDefined();
    expect(events.find(e => e.graphId === 'low-d' && e.event === 'deferred')?.detail).toContain('run_concurrency.hq_max=3 reached');
    expect(listLaunches(w.db).filter(l => l.status === 'running').map(l => l.graphId).sort()).toEqual([...ORDINARY.slice(0, 3), SUP].sort());
  } finally { w.db.close(); }
});

test('admission is pure: a supervisor overflowing its reserve uses shared room and counts against hq_max', () => {
  const p = { hqMax: 2, reserve: POLICY.reserve };
  expect(admitLaunch(p, SUP, [{ graphId: SUP, live: true }])).toEqual({ ok: true }); // reserve full · shared 0/2
  expect(admitLaunch(p, 'low-a', [{ graphId: SUP, live: true }, { graphId: SUP, live: true }])).toEqual({ ok: true }); // shared 1/2
  expect(admitLaunch(p, 'low-a', [{ graphId: SUP, live: true }, { graphId: SUP, live: true }, { graphId: 'low-b', live: false }]).ok).toBe(false);
  expect(admitLaunch({ hqMax: 1 }, SUP, [{ graphId: 'low-a', live: true }]).ok).toBe(false); // no reserve block = shared cap only
});

test('reserve and cap both full, supervisor deferred past lag_min → newest ordinary runs shed (exact pid) and one card per window', async () => {
  const policy: RunTimeoutPolicy = { ...POLICY, reserve: { ...POLICY.reserve!, slots: 1 } };
  const w = world([...ORDINARY.slice(0, 3), SUP, 'sup-2'], { ...policy, reserve: { ...policy.reserve!, graphs: [SUP, 'sup-2'] } });
  try {
    registerTrigger(w.db, decl('sup-2', '0 * * * *'), { now: new Date(T0 - MIN) });
    for (const id of ORDINARY.slice(0, 3)) registerTrigger(w.db, decl(id, '0 * * * *'), { now: new Date(T0 - MIN) });
    await tickTriggers(w.db, w.deps); // sup-2 takes the one reserved slot · three ordinary runs fill the shared cap
    registerTrigger(w.db, decl(SUP, '0 * * * *'), { now: new Date(T0 - MIN) });
    w.advance(MIN);
    const first = await tickTriggers(w.db, w.deps);
    expect(first.find(e => e.graphId === SUP && e.event === 'deferred')?.detail).toContain('supervisor reserve 1/1 full');
    expect(w.stopped).toEqual([]); // lag 1 min < 20 min: no shed yet
    w.advance(25 * MIN);
    const second = await tickTriggers(w.db, w.deps);
    expect(second.filter(e => e.event === 'shed').length).toBe(2);
    expect(second.find(e => e.graphId === SUP && e.event === 'supervisor-starved')).toBeDefined();
    expect(w.stopped.length).toBe(2);
    expect(w.cards.filter(c => c.startsWith('SIM-GUARDIAN: [TRIGGER-SUPERVISOR-STARVED]')).length).toBe(1);
    expect(listFires(w.db, SUP)[0]!.card).toBe('card-1');
    // the shed runs before the rows step: the freed room admits the supervisor retry in the same tick
    expect(second.find(e => e.graphId === SUP && e.event === 'launched')).toBeDefined();
    expect(second.filter(e => e.event === 'retry-scheduled').map(e => e.graphId).sort()).toEqual(['low-a', 'low-b']); // shed = retried, not lost
    w.advance(MIN);
    await tickTriggers(w.db, w.deps);
    expect(w.cards.filter(c => c.includes('TRIGGER-SUPERVISOR-STARVED')).length).toBe(1);
  } finally { w.db.close(); }
});

test('shipped pack: supervisor_reserve lists the supervisor loops; a malformed block is refused', () => {
  const p = loadRunTimeoutPolicy();
  expect(p.reserve).toBeDefined();
  expect(p.reserve!.graphs).toEqual(expect.arrayContaining(['train-manager-agent', 'review-loop-agent', 'judge-butler', 'guardian', 'run-doctor-agent']));
  // TRIGGER-PIPELINE-BODIES-RESERVE: the desk pass and the land body are in the reserve too (12-09 10:03 · 10:11 gate-desk deferred)
  // (GATE-DESK-UNDERFILL-1209: the desk pass itself left for the reflex lane — outside hq_max altogether)
  // SUPERVISOR-RESERVE-RESHAPE: land-graph is a candidate (lands_per_hour is primary) · LAND-TICK-CELL-LINK-SWEEP-BUDGET (12-15): its run cap
  // is 1800 s (the bounded tick) — a member, no longer a batch in the ordinary share
  expect(p.reserve!.graphs).toContain('gate-desk-agent');
  expect(classifyReserve(p, [{ graphId: 'land-graph', goalDeadlineMin: 30 }]).reserve!.graphs).toContain('land-graph');
  // LEAD-CONSOLIDATE-9 retired bottleneck-doctor after its observations moved to stage-meter (#48828, #49137).
  expect(p.reserve!.graphs).not.toContain('bottleneck-doctor');
  expect(p.reserve!.graphs).toEqual(expect.arrayContaining(['op-landing-auditor', 'op-ceo-tick']));
  // TRIGGER-RESERVE-CARVE → SUPERVISOR-RESERVE-RESHAPE (12-11): two fixed shares inside hq_max (partition) — ordinary runs keep a floor
  expect(p.reserve!.mode).toBe('partition');
  expect(p.reserve!.slots).toBeLessThan(p.hqMax);
  expect(p.reserve!.slots).toBeGreaterThanOrEqual(1);
  const base = 'version: 1\nrun_timeout: { default_sec: 300, lag_warn_sec: 120, defer_sec: 30 }\n';
  expect(parseRunTimeoutPolicy(base + 'run_concurrency: { hq_max: 4 }\n').reserve).toBeUndefined();
  expect(() => parseRunTimeoutPolicy(base + 'run_concurrency: { hq_max: 4, supervisor_reserve: { slots: 0, graphs: [a], lag_min: 1, shed_max: 1, card_to: X } }\n'))
    .toThrow('supervisor_reserve.slots must be a positive integer');
  expect(() => parseRunTimeoutPolicy(base + 'run_concurrency: { hq_max: 4, supervisor_reserve: { slots: 1, graphs: [], lag_min: 1, shed_max: 1, card_to: X } }\n'))
    .toThrow('supervisor_reserve.graphs must be');
});
