// TRIGGER-ORDINARY-SHARE-STARVATION (OP P0 · 12-12 05:0x KST · cell 0.4.13). mshq 12-11 02:38Z → 12-12 05:0x KST: the start gate (#45212 ·
// start_rate max 14 · supervisor_max 8 · partition #45324) left the ordinary share 6 a minute, and a pass put the supervisors' KPI inputs
// (~55 graphs, many on 1–2 min cadences) first in it — they took the whole share every pass. A cap-deferred window spends no attempt and
// coalesces into the next, so nothing aged: 55 ordinary triggers (survival backup daily · t1 · t2 · prune · rail-regular-2h · pr-triage ·
// op-hourly-retro · autopsy-agent …) and brd-agent (authority coordinator — outside derive_authority) had no start for 15–17 h.
// Own literals · fake launcher (no real processes) · shipped start_rate numbers:
//   · scene (172 triggers: 8 reserve · 20 high-frequency inputs · 55 low-frequency ordinary · survival daily ⊕ t1 · 87 quiet) 60 min:
//     old pack → the 55 low-frequency and the survival backup start 0 times · new pack → every one of them ≥ 1 · t1 keeps its cadence
//   · C3: the share filled before the full pass (own-process `--only` passes) → the old pack never starts the starved trigger · the new
//     pack force-starts it once after starved_after coalesced windows (≤ force_max a pass) and logs `starved-force-start`
//   · E2: shed (load1/core > 3 → max 6 · ordinary 1) → the one ordinary start goes to the oldest-starved, not to an input
//   · C1: the shipped pack's reserve holds brd-agent (authority coordinator)
import { afterEach, expect, setDefaultTimeout, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { claimLaunch, finishLaunch, loadRunTimeoutPolicy, parseRunTimeoutPolicy, type OrdinaryAging, type RunTimeoutPolicy } from './trigger-launch.js';
import { openTriggerRegistry, registerTrigger, tickTriggers, triggerCadenceMs, type TickEvent, type TriggerDecl, type TriggerTickDeps } from './trigger-registry.js';

setDefaultTimeout(240_000); // 출처: #45212 sims — 30 passes × 172 rows on SQLite — measured ~20 s locally, headroom for a loaded host
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

const MIN = 60_000; // 출처: #45212 — one minute in ms (scenario clock unit, not a bound)
const T0 = Date.parse('2026-12-11T19:30:00Z'); // 04:30 KST 12-12 — the survival backup daily window is 04:40 KST (19:40Z)
const TICKS = 30; // 60 min at the 2-min tick cadence (triggerTickSchedule.periodMin)
const SUPS = Array.from({ length: 8 }, (_, i) => `sim-sup-${i}`);
const INPUTS = Array.from({ length: 20 }, (_, i) => `sim-input-${String(i).padStart(2, '0')}`);
const LOW = Array.from({ length: 55 }, (_, i) => `sim-low-${String(i).padStart(2, '0')}`);
const QUIET = Array.from({ length: 87 }, (_, i) => `sim-quiet-${String(i).padStart(2, '0')}`);
const DAILY = 'sim-survival-backup-daily';
const T1 = 'sim-survival-backup-t1';
const AGING: OrdinaryAging = { cadenceFactor: 3, waitMaxMin: 10, conditionCadenceMin: 30, starvedAfter: 3, forceMax: 2 }; // 출처: #45493 — the shipped ordinary_aging values

/** Test-owned copy of the shipped numbers (start_rate 14 · supervisor_max 8 · partition); hq_max is not the binding limit (200). */
function policy(aging: boolean, shed = false): RunTimeoutPolicy {
  return { defaultSec: 3600, perGraph: {}, lagWarnSec: 120, deferSec: 30, hqMax: 200,
    reserve: { slots: 10, graphs: SUPS, inputs: INPUTS, lagMin: 600, shedMax: 2, cardTo: 'SIM-GUARDIAN', mode: 'partition' },
    startRate: { windowSec: 60, max: 14, supervisorMax: 8, partition: true, ...(shed ? { shed: { load1PerCore: 3, max: 6 } } : {}), ...(aging ? { aging: AGING } : {}) } };
}

type Spec = { id: string; cron: string };
function specs(): Spec[] {
  return [
    ...SUPS.map(id => ({ id, cron: '*/2 * * * *' })),
    ...INPUTS.map(id => ({ id, cron: '*/2 * * * *' })), // guardian-spot-* · landing-heal · codex-mirror · vm-roster … — due every pass
    ...LOW.map((id, i) => ({ id, cron: `${i % 60} * * * *` })), // hourly — op-hourly-retro · pr-triage · signal-judge …
    { id: DAILY, cron: '40 19 * * *' }, { id: T1, cron: '*/5 * * * *' },
    ...QUIET.map(id => ({ id, cron: '0 6 * * 1' })), // weekly · not due in the hour (its old window is past stale_after)
  ];
}

function decl(s: Spec): TriggerDecl {
  return { graphId: s.id, file: `graphs/triggers/${s.id}.yaml`, owner: 'SIM-OWNER', cron: s.cron, timeZone: 'UTC',
    goal: { kind: 'file-mtime', path: `{stateRoot}/goals/${s.id}.json` }, goalDeadlineMin: 60, maxAttempts: 3, backoffSec: [30],
    cutoverAfter: 0, staleAfterMin: 90 };
}

function world(p: RunTimeoutPolicy, all: Spec[], keepRunning = false) {
  const base = mkdtempSync(join(tmpdir(), 'ordinary-starve-')); dirs.push(base);
  const root = join(base, 'versions', 'sim', 'graphs', 'triggers');
  mkdirSync(root, { recursive: true });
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
      ledgerStatus: () => keepRunning ? null : 'done', // keepRunning: runs stay open (slots held) until the scene ends
      load: () => ({ load1: 1, ncpu: 18 }),
    },
  };
  // #48804: a supervisor list must fit its admission cap. Spread this full-fleet workload
  // across valid lists; the scenario's global start-rate/aging policy remains unchanged.
  const groupSize = loadRunTimeoutPolicy().startRate?.groups?.sizeWarn;
  if (!groupSize || groupSize < 1) throw new Error('missing trigger group admission cap');
  for (const [index, s] of all.entries()) registerTrigger(db,
    { ...decl(s), group: `SIM-OWNER-${Math.floor(index / groupSize)}` },
    { now: new Date(T0 - 18 * 60 * MIN) });
  /** History before the scene: the reserve and the inputs started a minute ago · everything else last started 17 h ago (12-11 02:38Z). */
  const seed = (id: string, at: number) => {
    const runId = `seed-${id}`; const graphPath = join(root, `${id}.yaml`);
    claimLaunch(db, { runId, graphId: id, window: new Date(at).toISOString(), attempt: 1, launchKey: `seed:${id}`, graphPath,
      startedAt: new Date(at).toISOString(), timeoutSec: 600, inputJson: '{}' });
    finishLaunch(db, runId, 'done', new Date(at + 1000).toISOString());
  };
  for (const s of all) seed(s.id, [...SUPS, ...INPUTS].includes(s.id) ? T0 - 3 * MIN : T0 - 17 * 60 * MIN);
  const goals = join(stateRoot, 'goals'); mkdirSync(goals, { recursive: true });
  /** Every run of the previous tick finished and met its goal (the scene is about starts, not slots). */
  const finishAll = () => {
    alive.clear();
    for (const { id } of all) { const f = join(goals, `${id}.json`); writeFileSync(f, '{}'); utimesSync(f, new Date(clock + 1000), new Date(clock + 1000)); }
  };
  return { db, deps, stateRoot, finishAll, now: () => clock, advance: (ms: number) => { clock += ms; } };
}

async function replay(p: RunTimeoutPolicy, opts: { before?: (w: ReturnType<typeof world>) => Promise<TickEvent[]>; ticks?: number; all?: Spec[]; keepRunning?: boolean; failSpawn?: string } = {}) {
  const all = opts.all ?? specs();
  const w = world(p, all, !!opts.keepRunning);
  if (opts.failSpawn) {
    const start = w.deps.launcher!.start; const bad = opts.failSpawn;
    w.deps.launcher!.start = async (l) => { if (l.graphId === bad) throw new Error('sim spawn failure'); return start(l); };
  }
  const starts = new Map<string, number[]>();
  const events: TickEvent[] = [];
  const ticks: TickEvent[][] = [];
  try {
    for (let i = 0; i < (opts.ticks ?? TICKS); i++) {
      const tick: TickEvent[] = [];
      if (opts.before) tick.push(...await opts.before(w));
      tick.push(...await tickTriggers(w.db, w.deps));
      for (const e of tick) if (e.event === 'launched') starts.set(e.graphId, [...(starts.get(e.graphId) ?? []), w.now()]);
      ticks.push(tick);
      events.push(...tick);
      if (!opts.keepRunning) w.finishAll();
      w.advance(2 * MIN);
    }
    return { starts, events, ticks };
  } finally { w.db.close(); }
}

const maxGapMin = (ts: number[] | undefined, end: number): number => {
  const t = [T0, ...(ts ?? []), end];
  return Math.max(...t.slice(1).map((v, i) => v - t[i]!)) / MIN;
};

test('scene old pack: the inputs take the ordinary share every pass → the 55 low-frequency triggers and the survival backup start 0 times in 60 min', async () => {
  const r = await replay(policy(false));
  expect(LOW.filter(id => r.starts.has(id))).toEqual([]);
  expect(r.starts.get(DAILY)).toBeUndefined();
  expect(r.starts.get(T1)).toBeUndefined();
  expect(SUPS.every(s => r.starts.get(s)?.length === TICKS)).toBe(true); // the reserve itself never waits
  expect(r.events.some(e => e.event === 'stale-skipped' && String(e.detail).includes('cap-deferred'))).toBe(true); // coalesced, never aged
});

test('scene new pack (ordinary_aging): every low-frequency trigger starts within the hour · the survival backup daily runs · t1 keeps its cadence', async () => {
  const r = await replay(policy(true));
  const end = T0 + TICKS * 2 * MIN;
  expect(LOW.filter(id => !r.starts.has(id))).toEqual([]);
  // the daily window 19:40Z waits at most wait_max_min (10) + one pass
  const daily = r.starts.get(DAILY) ?? [];
  expect(daily.length).toBe(1);
  expect((daily[0]! - Date.parse('2026-12-11T19:40:00Z')) / MIN).toBeLessThanOrEqual(AGING.waitMaxMin + 2);
  // t1 */5: never more than cadence_factor × 5 min ⊕ two passes without a start
  expect(maxGapMin(r.starts.get(T1), end)).toBeLessThanOrEqual(AGING.cadenceFactor * 5 + 4);
  // the reserve still starts every pass · the inputs are not starved in turn (each starts within the hour)
  expect(SUPS.every(s => r.starts.get(s)?.length === TICKS)).toBe(true);
  expect(INPUTS.filter(id => !r.starts.has(id))).toEqual([]);
  // the quiet weekly rows stay quiet (aging orders the due, it never fires a window that is not due)
  expect(QUIET.filter(id => r.starts.has(id))).toEqual([]);
});

/** The ordinary 6 of the minute are taken before the full pass by own-process `--only` passes of the inputs (mshq: row isolation). */
const fillShare = async (w: ReturnType<typeof world>): Promise<TickEvent[]> => {
  const out: TickEvent[] = [];
  for (const id of INPUTS.slice(0, 6)) out.push(...await tickTriggers(w.db, w.deps, { only: id }));
  return out;
};

test('C3 old pack: with the share filled before the full pass, a starved trigger never starts', async () => {
  const r = await replay(policy(false), { before: fillShare, ticks: 10 });
  expect(r.starts.get(T1)).toBeUndefined();
  expect(r.events.some(e => e.event === 'starved-force-start')).toBe(false);
});

test('C3 new pack: after starved_after coalesced windows the starved trigger is force-started over the share · ≤ force_max a pass · logged', async () => {
  const r = await replay(policy(true), { before: fillShare, ticks: 10 });
  expect(r.starts.get(T1)?.length ?? 0).toBeGreaterThanOrEqual(1);
  const forced = r.events.filter(e => e.event === 'starved-force-start');
  expect(forced.length).toBeGreaterThan(0);
  expect(forced.every(e => String(e.detail).includes(`starved_after ${AGING.starvedAfter}`))).toBe(true);
  // the burst bound: per pass (one full pass a tick here) never more than force_max forced starts
  const byWindowTick = new Map<number, number>();
  let tick = 0;
  for (const e of r.events) { if (e.event === 'launch-cap') tick++; if (e.event === 'starved-force-start') byWindowTick.set(tick, (byWindowTick.get(tick) ?? 0) + 1); }
  expect(Math.max(...byWindowTick.values())).toBeLessThanOrEqual(AGING.forceMax);
});

test('E2 shed (load1/core > 3 → max 6 · ordinary 1): the one ordinary start of a pass goes to the oldest-starved, not to an input', async () => {
  const p = policy(true, true);
  const all = specs();
  const w = world(p, all);
  w.deps.launcher!.load = () => ({ load1: 90, ncpu: 18 });
  try {
    w.advance(12 * MIN); // 19:42Z — the daily window waited past wait_max_min? not yet: the low hourly rows are 17 h old (aged)
    const events = await tickTriggers(w.db, w.deps);
    const ordinary = events.filter(e => e.event === 'launched' && !SUPS.includes(e.graphId)).map(e => e.graphId);
    expect(ordinary.length).toBe(1);
    expect(INPUTS).not.toContain(ordinary[0]);
  } finally { w.db.close(); }
});

test('C1 · parser: the shipped pack puts brd-agent (authority coordinator) in the reserve and reads ordinary_aging · bad values throw', () => {
  expect(loadRunTimeoutPolicy().reserve?.graphs).toContain('brd-agent');
  const shipped = parseRunTimeoutPolicy(readFileSync(join(import.meta.dir, '../..', 'graphs', 'policies', 'trigger-registry.yaml'), 'utf8'));
  expect(shipped.startRate?.aging).toEqual(AGING);
  const head = 'version: 1\nrun_timeout: { default_sec: 60, lag_warn_sec: 60, defer_sec: 30 }\n';
  expect(() => parseRunTimeoutPolicy(head + 'run_concurrency: { hq_max: 3, start_rate: { window_sec: 60, max: 4, ordinary_aging: { cadence_factor: 3, wait_max_min: 10, condition_cadence_min: 30, starved_after: 0, force_max: 2 } } }\n'))
    .toThrow('ordinary_aging.starved_after must be a positive');
  expect(parseRunTimeoutPolicy(head + 'run_concurrency: { hq_max: 3, start_rate: { window_sec: 60, max: 4 } }\n').startRate?.aging).toBeUndefined();
});

// ── review r1 (terra) scenes ─────────────────────────────────────────────────────────────────────────────────────────────────────
const STARVED = Array.from({ length: 5 }, (_, i) => `sim-starved-${i}`);
const small = (): Spec[] => [...SUPS.map(id => ({ id, cron: '*/2 * * * *' })), ...INPUTS.map(id => ({ id, cron: '*/2 * * * *' })),
  ...STARVED.map(id => ({ id, cron: '*/2 * * * *' }))];

test('C3 shared bound: own-process `--only` passes ⊕ the full pass in the same minute force at most force_max starts together', async () => {
  // every starved trigger also gets its own `--only` pass (row isolation) before the full pass — each is its own tickTriggers call
  const before = async (w: ReturnType<typeof world>): Promise<TickEvent[]> => {
    const out = await fillShare(w);
    for (const id of STARVED) out.push(...await tickTriggers(w.db, w.deps, { only: id }));
    return out;
  };
  const r = await replay(policy(true), { before, ticks: 10, all: small() });
  const perTick = r.ticks.map(t => t.filter(e => e.event === 'starved-force-start').length);
  expect(Math.max(...perTick)).toBe(AGING.forceMax); // the bound is reached and never passed across the calls of one minute
  expect(STARVED.every(id => r.starts.has(id))).toBe(true); // the bound rotates through the starved, nobody is left out
  const launched = new Set(r.events.filter(e => e.event === 'launched').map(e => `${e.graphId}|${e.window}`));
  expect(r.events.filter(e => e.event === 'starved-force-start').every(e => launched.has(`${e.graphId}|${e.window}`))).toBe(true);
});

test('C3 event = real start: with the one ordinary slot held a starved trigger is never reported forced', async () => {
  // partition: ordinary open runs ≤ hq_max − min(slots, hq_max − 1) = 1 · runs stay open → after the first input holds it, the lane
  // refuses every ordinary start, forced or not
  const p = { ...policy(true), hqMax: 10 };
  const r = await replay(p, { before: fillShare, ticks: 8, all: small(), keepRunning: true });
  expect(r.events.filter(e => e.event === 'starved-force-start')).toEqual([]);
  expect(STARVED.filter(id => r.starts.has(id))).toEqual([]);
  expect(r.events.some(e => e.event === 'deferred' && STARVED.includes(e.graphId) && String(e.detail).includes('hq_max'))).toBe(true);
  // and every forced report elsewhere is a real start: the shared-bound scene above checks the same graph·window launched
});

test('C2 wait survives coalescing: a 2-min trigger refused > wait_max_min goes ahead of the inputs (cadence aging off)', async () => {
  const p = policy(true);
  p.startRate = { ...p.startRate!, aging: { ...AGING, cadenceFactor: 1000, starvedAfter: 1000 } }; // 출처: #45493 — test-owned, only the wait rule acts
  const r = await replay(p, { ticks: 10, all: small() });
  // inputs were started 3 min before T0, the starved 17 h before: without the wait rule the 20 inputs keep the 6 a tick (oldest-first
  // among the inputs) — with it every starved row starts once its first refused window is older than wait_max_min
  for (const id of STARVED) expect(((r.starts.get(id)?.[0] ?? Infinity) - T0) / MIN).toBeLessThanOrEqual(AGING.waitMaxMin + 4);
});

test('C3 spawn failure gives the forced place back: the next starved trigger is force-started instead', async () => {
  const [bad, ...rest] = STARVED;
  const r = await replay(policy(true), { before: fillShare, ticks: 10, all: small(), failSpawn: bad });
  expect(r.events.filter(e => e.event === 'starved-force-start' && e.graphId === bad)).toEqual([]); // never reported: it never started
  expect(rest.every(id => r.starts.has(id))).toBe(true);
  const perTick = r.ticks.map(t => t.filter(e => e.event === 'starved-force-start').length);
  expect(Math.max(...perTick)).toBe(AGING.forceMax); // the failed spawn did not eat a place of the minute
});

test('cadence = the gap ending at the current window: a monthly cron (28 vs 31 days) · a DST day (23 h) · a condition max_wait', () => {
  const H = 3_600_000; // 출처: #45493 — one hour in ms (unit)
  expect(triggerCadenceMs({ cron: '0 9 1 * *', timeZone: 'UTC' }, 30, new Date('2026-03-15T00:00:00Z'))).toBe(28 * 24 * H);
  expect(triggerCadenceMs({ cron: '0 9 1 * *', timeZone: 'UTC' }, 30, new Date('2026-04-15T00:00:00Z'))).toBe(31 * 24 * H);
  // America/New_York springs forward 2026-03-08: 12:00 EST 03-07 → 12:00 EDT 03-08 is 23 h, the next day 24 h
  expect(triggerCadenceMs({ cron: '0 12 * * *', timeZone: 'America/New_York' }, 30, new Date('2026-03-08T18:00:00Z'))).toBe(23 * H);
  expect(triggerCadenceMs({ cron: '0 12 * * *', timeZone: 'America/New_York' }, 30, new Date('2026-03-09T18:00:00Z'))).toBe(24 * H);
  expect(triggerCadenceMs({ condition: { predicate: { kind: 'file-exists', path: '/x' }, cooldownMin: 5, maxWaitMin: 30, onMaxWait: 'fire' } as never }, 45, new Date())).toBe(30 * 60_000);
  expect(triggerCadenceMs({ condition: { predicate: { kind: 'file-exists', path: '/x' }, cooldownMin: 5 } as never }, 45, new Date())).toBe(45 * 60_000);
});

test('C3 shared bound under concurrency: five `--only` passes on their own connections at once ⊕ the full pass → ≤ force_max forced a minute', async () => {
  const before = async (w: ReturnType<typeof world>): Promise<TickEvent[]> => {
    const out = await fillShare(w);
    // each own-process pass = its own SQLite connection (like separate `eln loop trigger tick --only` processes), run concurrently
    const conns = STARVED.map(() => openTriggerRegistry(w.stateRoot));
    try {
      const all = await Promise.all(STARVED.map((id, i) => tickTriggers(conns[i]!, w.deps, { only: id })));
      for (const evs of all) out.push(...evs);
    } finally { for (const c of conns) c.close(); }
    return out;
  };
  const r = await replay(policy(true), { before, ticks: 8, all: small() });
  const perTick = r.ticks.map(t => t.filter(e => e.event === 'starved-force-start').length);
  expect(Math.max(...perTick)).toBeLessThanOrEqual(AGING.forceMax);
  expect(perTick.some(n => n > 0)).toBe(true);
});
