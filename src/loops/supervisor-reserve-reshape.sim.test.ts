// SUPERVISOR-RESERVE-RESHAPE (OP 12-11 · 대표 16:5x «감독 예약 몫 구성 — 알아서 정리» · seat-state/OP/COORDINATOR-ELAN-RCA-1211.md S1).
// The reserve's hand list grew 10 times in 3 days; with 29 members on 8 carve slots the reserve took every slot and every start of the
// pass, the ordinary floor hit 0 (12-10 07:50Z → 12-11 07:50Z: 41,036 «reached for ordinary runs» ⊕ 15,317 «max − supervisor_max»
// defers) and fleet-conductor was shed 23× for res-burst-lease. One rule now: member = a supervisor's own tick ∪ the inputs of its
// primary KPI ∪ the pack's exceptions, minus reflex lane and batch (run cap > batch_over_sec); its other KPI inputs go first in line
// in the ordinary share; two fixed shares (partition) for open runs and for starts.
//
// Scene = REPLAY of the ledger (fixtures/supervisor-reserve-reshape-1211.json — graph-trigger-registry.db on the HQ host): the due windows
// and run lengths of 12-11 02:54–03:38Z (11:54–12:38 KST · gate-desk 0 passes · fleet-conductor coalesced) and 04:00–05:00Z
// (13:00–14:00 KST), admitted by the real code (admitLaneLaunch · startRateGate · classifyReserve) on a full pass every 120 s.
// Done-when: supervisor ticks ≥ 90 % run · gate-desk ⊕ fleet-conductor never pushed · the ordinary floor never 0 · the old pack fails.
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  admitLaneLaunch, classifyReserve, loadRunTimeoutPolicy, loopAgentReserveGraphs, parseRunTimeoutPolicy, startRateGate,
  type RunTimeoutPolicy, type SlotHolder,
} from './trigger-launch.js';
import { loadSweepBudgetMs } from '../land-graph/auto-cell.js';

interface FixGraph { w: number[]; d: number[]; open?: number; reflex?: boolean; dl?: number }
interface Scene { from: string; to: string; graphs: Record<string, FixGraph> }
const FIX = JSON.parse(readFileSync(join(import.meta.dir, 'fixtures', 'supervisor-reserve-reshape-1211.json'), 'utf8')) as { scenes: Record<string, Scene>; oldReserve: string[] };
const TICK_SEC = 120; // 출처: 12-11 02:54–03:38Z the ledger has launches in 24 of 44 minutes — one full pass about every 2 min
const TICKS = loopAgentReserveGraphs(join(import.meta.dir, '../..', 'graphs', 'loop-agents'), ['super', 'supervisor']);
const SHIPPED = loadRunTimeoutPolicy();

/** The pack before this change (origin/main 12-11 16:4x): carve 8 of 12 · start 12 with 4 carved · reflex 7 exempt · 29 members. */
const OLD: RunTimeoutPolicy = { ...SHIPPED, hqMax: 12,
  reserve: { slots: 8, graphs: FIX.oldReserve, lagMin: 20, shedMax: 2, cardTo: 'GUARDIAN', mode: 'carve' },
  // 출처: docs/goals/SUPERVISOR-RESERVE-RESHAPE.contract.yaml (the pre-change pack · counters start at zero · scene literals)
  startRate: { windowSec: 60, max: 12, supervisorMax: 4, shed: { load1PerCore: 3, max: 6 } },
  // 출처: docs/goals/SUPERVISOR-RESERVE-RESHAPE.contract.yaml (the pre-change pack · counters start at zero · scene literals)
  reflex: { max: 7, runTimeoutSec: 240, startRateExempt: true } };

// LAND-TICK-CELL-LINK-SWEEP-BUDGET (#45363 · 12-15): the 12-11 land-graph runs (590–1407 s) were tickLand ⊕ an unbounded post-merge
// cell-link sweep. The sweep now runs in a worker killed at sweep.budget_sec, so a land-graph run is at most tickLand ⊕ that budget —
// the new pack replays land-graph with that bound (the old pack keeps the recorded lengths).
// 출처: graph-trigger-registry.db land-graph launches 12-13 21:08Z → 12-14 00:58Z (tick ⊕ a still-fast sweep, before the judge context grew): 154–314 s
const LAND_TICK_BODY_MAX_SEC = 314;
const LAND_TICK_BOUND_SEC = LAND_TICK_BODY_MAX_SEC + (loadSweepBudgetMs() ?? 0) / 1000; // not-policy: ms to s
const bounded = (sc: Scene): Scene => {
  const lg = sc.graphs['land-graph'];
  return lg ? { ...sc, graphs: { ...sc.graphs, 'land-graph': { ...lg, d: lg.d.map(x => Math.min(x, LAND_TICK_BOUND_SEC)) } } } : sc;
};

const declsOf = (sc: Scene) => Object.entries(sc.graphs).map(([graphId, g]) => ({ graphId, ...(g.reflex ? { lane: 'reflex' as const } : {}), ...(g.dl ? { goalDeadlineMin: g.dl } : {}) }));

interface Stat { started: number; capCoalesced: number; deferTicks: number }
/** One scene through the real admission: windows coalesce while waiting (a window covered by the graph's own open run is not a miss). */
function replay(policy: RunTimeoutPolicy, sc: Scene): { stats: Map<string, Stat>; floorZero: number; maxOpen: number } {
  const reserved = new Set(policy.reserve?.graphs ?? []); const inputs = new Set(policy.reserve?.inputs ?? []);
  const ids = Object.keys(sc.graphs).sort();
  // 출처: docs/goals/SUPERVISOR-RESERVE-RESHAPE.contract.yaml (the pre-change pack · counters start at zero · scene literals)
  const stats = new Map<string, Stat>(ids.map(g => [g, { started: 0, capCoalesced: 0, deferTicks: 0 }]));
  const next = new Map<string, number>(); const pending = new Map<string, number>(); const open = new Map<string, number>();
  const lastEnd = new Map<string, number>(); const last = new Map<string, number>(); const used = new Map<string, number>();
  const starts: { t: number; reserved: boolean }[] = [];
  const isReflex = (g: string) => !!sc.graphs[g]!.reflex && !!policy.reflex;
  for (const g of ids) { const o = sc.graphs[g]!.open; if (o !== undefined) { open.set(g, o); lastEnd.set(g, o); last.set(g, -1); } }
  // 출처: docs/goals/SUPERVISOR-RESERVE-RESHAPE.contract.yaml (the pre-change pack · counters start at zero · scene literals)
  let floorZero = 0; let maxOpen = 0;
  for (let t = 0; t < (Date.parse(sc.to) - Date.parse(sc.from)) / 1000; t += TICK_SEC) {
    for (const [g, end] of open) if (end <= t) open.delete(g);
    for (const g of ids) {
      const ws = sc.graphs[g]!.w; let i = next.get(g) ?? 0;
      for (; i < ws.length && ws[i]! <= t; i++) {
        const prev = pending.get(g);
        if (prev !== undefined && !open.has(g) && (lastEnd.get(g) ?? -Infinity) <= prev) stats.get(g)!.capCoalesced++;
        pending.set(g, ws[i]!);
      }
      next.set(g, i);
    }
    const order = ids.filter(g => pending.has(g) && !open.has(g)).sort((a, b) => Number(reserved.has(b)) - Number(reserved.has(a))
      || Number(inputs.has(b)) - Number(inputs.has(a)) || (last.get(a) ?? -Infinity) - (last.get(b) ?? -Infinity) || a.localeCompare(b));
    const gate = startRateGate(policy.startRate!, { load1: null, ncpu: 18 }, () => starts.filter(s => s.t > t - 60).length,
      () => starts.filter(s => s.t > t - 60 && s.reserved).length);
    let ordinaryStarted = 0;
    for (const g of order) {
      const holders: SlotHolder[] = [...open.keys()].map(h => ({ graphId: h, live: true, lane: isReflex(h) ? 'reflex' : 'think' }));
      const sup = reserved.has(g) && !isReflex(g);
      const ok = isReflex(g)
        ? admitLaneLaunch(policy, g, 'reflex', holders, 1).ok && (!!policy.reflex!.startRateExempt || gate.admit(false) === null)
        : gate.admit(sup) === null && admitLaneLaunch(policy, g, 'think', holders, 1).ok;
      if (!ok) { stats.get(g)!.deferTicks++; continue; }
      const k = used.get(g) ?? 0; const d = sc.graphs[g]!.d[k % sc.graphs[g]!.d.length]!; used.set(g, k + 1);
      open.set(g, t + d); lastEnd.set(g, t + d); last.set(g, t); pending.delete(g); stats.get(g)!.started++;
      starts.push({ t, reserved: sup }); gate.take();
      if (!sup && !isReflex(g)) ordinaryStarted++;
    }
    const think = [...open.keys()].filter(h => !isReflex(h));
    maxOpen = Math.max(maxOpen, think.length);
    const ordinaryWaiting = order.some(g => pending.has(g) && !open.has(g) && !reserved.has(g) && !isReflex(g));
    if (ordinaryWaiting && ordinaryStarted === 0 && !think.some(h => !reserved.has(h))) floorZero++;
  }
  return { stats, floorZero, maxOpen };
}
const runRate = (stats: Map<string, Stat>, graphs: readonly string[]): number => {
  let s = 0; let m = 0;
  for (const g of graphs) { const x = stats.get(g); if (x) { s += x.started; m += x.capCoalesced; } }
  return s + m ? s / (s + m) : 1;
};

test('the shipped pack: one rule · ticks ⊕ primary-KPI inputs ⊕ exceptions are members · other KPI inputs first in line · batch and reflex out', () => {
  const p = classifyReserve(SHIPPED, declsOf(FIX.scenes['1300-1400']!));
  const r = p.reserve!;
  expect(r.mode).toBe('partition');
  for (const tick of TICKS) if (!['gate-desk'].includes(tick)) expect(r.graphs).toContain(tick); // every supervisor's own think tick
  expect(r.graphs).toContain('pipeline-check');       // train-manager · lands_per_hour (tier: primary)
  // FLEET-CONDUCTOR-TICK-STARVED (12-12): an exception member — first in line still lost to the aged ordinary triggers (1 window in 4)
  expect(r.graphs).toContain('fleet-conductor');
  expect(r.inputs ?? []).not.toContain('fleet-conductor');
  expect(r.inputs).toEqual(expect.arrayContaining(['review-waiver', 'landing-heal']));
  expect(r.graphs).toContain('supervisor-auditor-agent'); // an exception (its KPI is not declared by judge-butler yet)
  expect(r.graphs).not.toContain('res-burst-lease');  // 120 min run cap — a batch
  // LAND-TICK-CELL-LINK-SWEEP-BUDGET (12-15): the bounded land tick (1800 s cap) is a member again — as a batch it started every ~40 min
  expect(r.excluded?.['land-graph']).toBeUndefined();
  expect(r.graphs).toContain('land-graph');
  expect(r.graphs.filter(g => FIX.scenes['1300-1400']!.graphs[g]?.reflex)).toEqual([]);
  // 출처: docs/goals/SUPERVISOR-RESERVE-RESHAPE.contract.yaml — the replay: all 60 own-KPI inputs as members ran the supervisor ticks 44–64 %
  expect(r.graphs.length).toBeLessThanOrEqual(30);
});

for (const [name, sc] of Object.entries(FIX.scenes)) {
  test(`replay ${name} (12-11 ${sc.from.slice(11, 16)}–${sc.to.slice(11, 16)}Z): new pack — supervisor ticks ≥ 90 % · gate-desk ⊕ fleet-conductor never pushed · ordinary floor never 0`, () => {
    const p = classifyReserve(SHIPPED, declsOf(sc));
    const r = replay(p, bounded(sc));
    expect(runRate(r.stats, TICKS)).toBeGreaterThanOrEqual(0.9);
    for (const g of ['gate-desk', 'fleet-conductor']) {
      expect(r.stats.get(g)!.started).toBeGreaterThan(0);
      expect(r.stats.get(g)!.capCoalesced).toBe(0);
      expect(r.stats.get(g)!.deferTicks).toBe(0);
    }
    expect(r.floorZero).toBe(0);
    expect(r.maxOpen).toBeLessThanOrEqual(p.hqMax);
  });

  test(`replay ${name}: the old pack fails — the reserve empties the ordinary floor`, () => {
    const oldR = replay(OLD, sc); const newR = replay(classifyReserve(SHIPPED, declsOf(sc)), bounded(sc));
    expect(oldR.floorZero).toBeGreaterThan(0);
    const ordinary = Object.keys(sc.graphs).filter(g => !FIX.oldReserve.includes(g) && !sc.graphs[g]!.reflex);
    expect(runRate(newR.stats, ordinary)).toBeGreaterThan(runRate(oldR.stats, ordinary));
  });
}

test('partition: a full reserve never borrows the ordinary share · a full ordinary share never borrows the reserve', () => {
  const p: Pick<RunTimeoutPolicy, 'hqMax' | 'reserve'> = { hqMax: 5, reserve: { slots: 2, graphs: ['sim-sup-a', 'sim-sup-b', 'sim-sup-c'], lagMin: 20, shedMax: 2, cardTo: 'SIM', mode: 'partition' } };
  const two: SlotHolder[] = [{ graphId: 'sim-sup-a', live: true }, { graphId: 'sim-sup-b', live: true }];
  const c = admitLaneLaunch(p, 'sim-sup-c', 'think', two, 1);
  expect(c.ok).toBe(false); // 3 ordinary slots free, but the reserve does not borrow them
  if (!c.ok) expect(c.why).toContain('supervisor_reserve 2/2 full (partition');
  expect(admitLaneLaunch(p, 'sim-cron', 'think', two, 1).ok).toBe(true);
  const ord: SlotHolder[] = ['x', 'y', 'z'].map(g => ({ graphId: `sim-cron-${g}`, live: true }));
  expect(admitLaneLaunch(p, 'sim-cron-w', 'think', ord, 1).ok).toBe(false);
  expect(admitLaneLaunch(p, 'sim-sup-a', 'think', ord, 1).ok).toBe(true);
  expect(admitLaneLaunch(p, 'sim-sup-a', 'think', ord, 2).ok).toBe(false); // a retry is ordinary (TRIGGER-RETRY-NO-RESLOT)
});

test('partition start gate: the reserve stops at supervisor_max · the rest at max − supervisor_max · shed shrinks both', () => {
  let n = 0; let r = 0;
  const g = startRateGate({ windowSec: 60, max: 6, supervisorMax: 4, partition: true }, { load1: null, ncpu: 4 }, () => n, () => r);
  for (let i = 0; i < 4; i++) { expect(g.admit(true)).toBeNull(); n++; r++; }
  expect(g.admit(true)).toContain('supervisor_max=4 (reserve share) reached');
  expect(g.admit(false)).toBeNull(); n++;
  expect(g.admit(false)).toBeNull(); n++;
  expect(g.admit(false)).toContain('max=6 − supervisor_max 4 reached');
  n = 2; r = 0; // two ordinary starts already: the reserve still has its 4
  expect(g.admit(true)).toBeNull();
  const shed = startRateGate({ windowSec: 60, max: 12, supervisorMax: 8, partition: true, shed: { load1PerCore: 3, max: 6 } }, { load1: 60, ncpu: 18 }, () => 5, () => 5);
  expect(shed.admit(true)).toContain('supervisor_max=5'); // carve ≤ shed max − 1
  expect(shed.admit(false)).toBeNull();                   // the ordinary 1
});

test('parser: derive_kpi_inputs is `primary` only · graphs may be empty with a derive rule · partition sets the start gate', () => {
  const head = 'version: 1\nrun_timeout: { default_sec: 300, lag_warn_sec: 120, defer_sec: 30 }\n';
  // 출처: docs/goals/SUPERVISOR-RESERVE-RESHAPE.contract.yaml (the pre-change pack · counters start at zero · scene literals)
  const pack = (extra: string, graphs = '[]') => `${head}run_concurrency: { hq_max: 6, start_rate: { window_sec: 60, max: 6, supervisor_max: 2 }, supervisor_reserve: { slots: 2, graphs: ${graphs}, lag_min: 20, shed_max: 2, card_to: X${extra} } }\n`;
  const p = parseRunTimeoutPolicy(pack(', derive_authority: [supervisor], derive_kpi_inputs: primary, batch_over_sec: 1800, mode: partition'));
  expect(p.reserve).toMatchObject({ graphs: [], deriveKpiInputs: 'primary', batchOverSec: 1800, mode: 'partition' });
  expect(p.startRate?.partition).toBe(true);
  expect(() => parseRunTimeoutPolicy(pack(', derive_authority: [supervisor], derive_kpi_inputs: true'))).toThrow('derive_kpi_inputs must be primary');
  expect(() => parseRunTimeoutPolicy(pack(''))).toThrow('graphs must be a list of graph ids (non-empty without derive_authority)');
  expect(parseRunTimeoutPolicy(pack('', '[a]')).startRate?.partition).toBeUndefined(); // carve stays as before
});
