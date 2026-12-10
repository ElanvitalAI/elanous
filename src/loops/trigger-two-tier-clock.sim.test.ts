// TWO-TIER-CLOCK-REFLEX-THINK (대표 12-09 19:2x «전달과 반응을 다르게 · 클록을 2단계로» · seat-state/OP/TWO-TIER-CLOCK-1209.md).
// HQ 12-09: stage-slots · org-change-notify · silence-watch (deterministic, LLM 0) sat in «hq_max=12 − supervisor reserve 5
// reached for ordinary runs» behind 45–600 s LLM ticks. Scenes (own literals · fake launcher · no real processes):
//   · 12 heavy think runs fill hq_max → the reflex triggers still launch in the same tick, in their own lane, capped by the lane
//   · reflex lane full → a further reflex run defers on reflex_lane.max (never on hq_max) · reflex holders never count as think
//   · a freed think slot goes to the L1 supervisor, not to the waiting ordinary run (carved reserve, derived or listed)
//   · shipped pack: reflex_lane block reads · the three sensors declare `lane: reflex` · stage-slots left the reserve list
import { afterEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { admitLaneLaunch, listLaunches, loadRunTimeoutPolicy, parseRunTimeoutPolicy, runTimeoutSec, type RunTimeoutPolicy } from './trigger-launch.js';
import { openTriggerRegistry, readTriggerDecl, registerTrigger, tickTriggers, type TriggerDecl, type TriggerTickDeps } from './trigger-registry.js';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

const MIN = 60_000; // 출처: #44733 TWO-TIER-CLOCK-REFLEX-THINK — one minute in ms (the scenario clock unit, not a bound)
const T0 = Date.parse('2026-12-09T10:00:00Z'); // virtual clock origin (19:00 KST, the incident hour)
const L1 = ['sim-train-manager', 'sim-steward-mail', 'sim-tc-super'];
const HEAVY = Array.from({ length: 11 }, (_, i) => `heavy-${i}`);
const REFLEX = ['sim-stage-slots', 'sim-org-change', 'sim-silence-watch', 'sim-fourth-sensor'];
/** Test-owned policy: hq_max 12 · carved reserve 2 for the L1 loops · reflex lane 3 runs · 240 s cap. */
const POLICY: RunTimeoutPolicy = { defaultSec: 3600, perGraph: {}, lagWarnSec: 120, deferSec: 30, hqMax: 12,
  reserve: { slots: 2, graphs: L1, lagMin: 20, shedMax: 2, cardTo: 'SIM-GUARDIAN', mode: 'carve' },
  reflex: { max: 3, runTimeoutSec: 240 } };

function decl(graphId: string, cron: string, lane?: 'reflex'): TriggerDecl {
  return { graphId, file: `graphs/triggers/${graphId}.yaml`, owner: 'SIM-OWNER', cron, timeZone: 'UTC',
    goal: { kind: 'file-mtime', path: `{stateRoot}/goals/${graphId}.json` }, goalDeadlineMin: 60, maxAttempts: 3, backoffSec: [30],
    cutoverAfter: 0, staleAfterMin: 120, ...(lane ? { lane } : {}) };
}

function world(policy: RunTimeoutPolicy) {
  const base = mkdtempSync(join(tmpdir(), 'two-tier-')); dirs.push(base);
  const root = join(base, 'versions', 'sim', 'graphs', 'triggers');
  mkdirSync(root, { recursive: true });
  for (const id of [...L1, ...HEAVY, ...REFLEX]) writeFileSync(join(root, `${id}.yaml`), `graph_id: ${id}\n`);
  const stateRoot = join(base, 'state');
  const db = openTriggerRegistry(stateRoot);
  let clock = T0; let nextPid = 7000;
  const alive = new Map<number, string>();
  const deps: TriggerTickDeps = {
    now: () => new Date(clock), vars: { stateRoot, seatState: base },
    runGraph: async () => { throw new Error('unexpected in-process run'); },
    postCard: async () => 'card', scheduleAction: async () => {},
    launcher: {
      root: join(base, 'versions', 'sim'), timeouts: policy,
      start: async l => { const pid = nextPid++; alive.set(pid, l.graphId); return { pid, pidStartedAt: new Date(clock).toISOString() }; },
      alive: pid => alive.has(pid),
      stop: pid => { alive.delete(pid); return `stopped pid ${pid}`; },
    },
  };
  const end = (graphId: string) => { for (const [pid, g] of alive) if (g === graphId) alive.delete(pid); };
  return { db, deps, alive, end, advance: (ms: number) => { clock += ms; } };
}

const running = (db: ReturnType<typeof openTriggerRegistry>) => listLaunches(db).filter(l => l.status === 'running');

test('12 heavy think runs fill hq_max → the reflex sensors still launch on time in their own lane (bounded 240 s)', async () => {
  const w = world(POLICY);
  try {
    // hq_max 12 = 10 ordinary (hq_max − carved 2) + 2 L1 — the 12-09 shape: every slot an LLM turn
    for (const id of HEAVY.slice(0, 10)) registerTrigger(w.db, decl(id, '0 * * * *'), { now: new Date(T0 - MIN) });
    for (const id of L1.slice(0, 2)) registerTrigger(w.db, decl(id, '0 * * * *'), { now: new Date(T0 - MIN) });
    await tickTriggers(w.db, w.deps);
    expect(running(w.db).length).toBe(12);
    for (const id of REFLEX.slice(0, 3)) registerTrigger(w.db, decl(id, '* * * * *', 'reflex'), { now: new Date(T0 - MIN) });
    registerTrigger(w.db, decl(HEAVY[10]!, '0 * * * *'), { now: new Date(T0 - MIN) });
    const events = await tickTriggers(w.db, w.deps);
    for (const id of REFLEX.slice(0, 3)) expect(events.find(e => e.graphId === id && e.event === 'launched')).toBeDefined();
    expect(events.find(e => e.graphId === HEAVY[10] && e.event === 'deferred')?.detail).toContain('run_concurrency.hq_max=12');
    // the reflex run carries its lane's cap, not its 60-min goal deadline
    for (const l of running(w.db).filter(l => REFLEX.includes(l.graphId))) expect(l.timeoutSec).toBe(240);
    expect(running(w.db).length).toBe(15); // 12 think + 3 reflex: the sensors took nothing from hq_max
    // next minute: the sensors finished, their next window fires again while the think cap is still full
    for (const id of REFLEX.slice(0, 3)) w.end(id);
    w.advance(MIN);
    const next = await tickTriggers(w.db, w.deps);
    for (const id of REFLEX.slice(0, 3)) expect(next.find(e => e.graphId === id && e.event === 'launched')).toBeDefined();
  } finally { w.db.close(); }
});

test('execution isolation: one sensor hangs forever → the other sensors launch with 0 delay, the driver returns at once, only the hung run is stopped at the lane cap', async () => {
  // 대표 20:0x «틱에 하나의 쓰레드 — 메인·다른 쓰레드에 영향 없게»: each run is its own detached process (TRIGGER-TICK-NONBLOCKING),
  // the in-flight hold is the per-trigger single-flight, the timeout stops that exact process group only.
  const w = world(POLICY);
  try {
    for (const id of REFLEX.slice(0, 3)) registerTrigger(w.db, decl(id, '* * * * *', 'reflex'), { now: new Date(T0 - MIN) });
    await tickTriggers(w.db, w.deps); // sim-stage-slots never ends from here on (a hung body)
    for (let m = 1; m <= 5; m++) {
      w.end(REFLEX[1]!); w.end(REFLEX[2]!);
      w.advance(MIN);
      const t = performance.now();
      const events = await tickTriggers(w.db, w.deps);
      expect(performance.now() - t).toBeLessThan(2000); // the driver dispatches and returns — it never waits for a run
      for (const id of REFLEX.slice(1, 3)) expect(events.find(e => e.graphId === id && e.event === 'launched')).toBeDefined(); // on its window
      expect(events.find(e => e.graphId === REFLEX[0] && e.event === 'launched')).toBeUndefined(); // single-flight: no second hung run
    }
    // past 240 s the hung run alone is stopped (exact pid) — the other sensors' runs stay untouched
    const hung = running(w.db).filter(l => l.graphId === REFLEX[0]);
    expect(hung.length).toBe(0);
    expect(listLaunches(w.db).some(l => l.graphId === REFLEX[0] && l.status !== 'running')).toBe(true);
  } finally { w.db.close(); }
});

test('reflex lane full → a fourth sensor defers on reflex_lane.max, never on hq_max; reflex holders never count as think', () => {
  const think = [...HEAVY.slice(0, 10), ...L1.slice(0, 2)].map(graphId => ({ graphId, live: true, lane: 'think' as const }));
  const reflex = REFLEX.slice(0, 3).map(graphId => ({ graphId, live: true, lane: 'reflex' as const }));
  const v = admitLaneLaunch(POLICY, REFLEX[3]!, 'reflex', [...think, ...reflex]);
  expect(v.ok).toBe(false);
  expect(!v.ok && v.why).toContain('run_concurrency.reflex_lane.max=3 reached');
  expect(admitLaneLaunch(POLICY, REFLEX[3]!, 'reflex', think)).toEqual({ ok: true }); // a full think cap does not block a sensor
  // 11 think holders + 3 reflex: an L1 run still fits (reflex holders are not counted against hq_max)
  expect(admitLaneLaunch(POLICY, L1[2]!, 'think', [...think.slice(1), ...reflex])).toEqual({ ok: true });
  // no reflex block = one pool as before (old packs · sims)
  const { reflex: _drop, ...onePool } = POLICY;
  expect(admitLaneLaunch(onePool, REFLEX[3]!, 'reflex', [...think, ...reflex]).ok).toBe(false);
  expect(runTimeoutSec(POLICY, REFLEX[0]!, 60, 'reflex')).toBe(240);
  expect(runTimeoutSec(POLICY, HEAVY[0]!, 60, 'think')).toBe(3600);
});

test('a freed think slot goes to the L1 supervisor first; the ordinary run keeps waiting', async () => {
  const w = world(POLICY);
  try {
    for (const id of HEAVY.slice(0, 10)) registerTrigger(w.db, decl(id, '0 * * * *'), { now: new Date(T0 - MIN) });
    for (const id of L1.slice(0, 2)) registerTrigger(w.db, decl(id, '0 * * * *'), { now: new Date(T0 - MIN) });
    await tickTriggers(w.db, w.deps); // 10 ordinary + 2 L1 = 12
    registerTrigger(w.db, decl(HEAVY[10]!, '0 * * * *'), { now: new Date(T0 - MIN) });
    registerTrigger(w.db, decl(L1[2]!, '0 * * * *'), { now: new Date(T0 - MIN) });
    w.end(L1[0]!); // one L1 tick ends → one think slot free
    w.advance(MIN);
    const events = await tickTriggers(w.db, w.deps);
    expect(events.find(e => e.graphId === L1[2] && e.event === 'launched')).toBeDefined();
    expect(events.find(e => e.graphId === HEAVY[10] && e.event === 'deferred')?.detail).toContain('reached for ordinary runs');
  } finally { w.db.close(); }
});

test('shipped pack: reflex_lane reads · the three sensors declare lane reflex · stage-slots left the reserve list · malformed refused', () => {
  const p = loadRunTimeoutPolicy();
  expect(p.reflex).toBeDefined();
  expect(p.reflex!.max).toBeGreaterThanOrEqual(1);
  const root = resolve(import.meta.dir, '../..');
  for (const id of ['stage-slots', 'org-change-notify', 'silence-watch-agent', 'gate-desk']) expect(readTriggerDecl(`graphs/triggers/${id}.yaml`, root).lane).toBe('reflex');
  expect(readTriggerDecl('graphs/triggers/land-graph.yaml', root).lane).toBeUndefined(); // think lane = no key (sha unchanged)
  expect(p.reserve!.graphs).not.toContain('stage-slots');
  expect(p.reserve!.graphs).not.toContain('gate-desk'); // GATE-DESK-UNDERFILL-1209: the desk pass is reflex now
  // RELEASE-ROCKET-TICK-REFLEX (0.4.10 · 12-10): the release countdown tick starved 121 of 131 windows as an ordinary think run —
  // it is a reflex now, and its recipe timeout stays inside the lane's run cap (a slower tick would be cut mid-pass).
  const rocket = readTriggerDecl('graphs/release-rocket/release-rocket.yaml', root);
  expect(rocket.lane).toBe('reflex');
  const recipe = readFileSync(resolve(root, 'graphs/release-rocket/recipes.yaml'), 'utf8');
  const tickTimeoutMs = Number(/timeout_ms:\s*(\d+)/u.exec(recipe)?.[1]);
  expect(tickTimeoutMs).toBeGreaterThan(0);
  expect(tickTimeoutMs / 1000).toBeLessThan(p.reflex!.runTimeoutSec);
  const base = 'version: 1\nrun_timeout: { default_sec: 300, lag_warn_sec: 120, defer_sec: 30 }\n';
  expect(parseRunTimeoutPolicy(base + 'run_concurrency: { hq_max: 4 }\n').reflex).toBeUndefined();
  expect(() => parseRunTimeoutPolicy(base + 'run_concurrency: { hq_max: 4, reflex_lane: { max: 0, run_timeout_sec: 60 } }\n'))
    .toThrow('reflex_lane.max must be a positive integer');
});
