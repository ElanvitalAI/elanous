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
import { admitLaneLaunch, classifyReserve, parseRunTimeoutPolicy, startRateGate, type RunTimeoutPolicy, type SlotHolder } from './trigger-launch.js';
import { bounded, declsOf, oldPack, readLedger, replay, runRate, SHIPPED, TICKS } from './fixtures/supervisor-reserve-replay.js';

const FIX = readLedger();
const OLD = oldPack(FIX.oldReserve);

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
  // Only declarations present in this snapshot can compete for its slots. Later agents have no December 11 windows.
  // 출처: docs/goals/SUPERVISOR-RESERVE-RESHAPE.contract.yaml — the replay: all 60 own-KPI inputs as members ran the supervisor ticks 44–64 %
  expect(r.graphs.filter(id => Object.hasOwn(FIX.scenes['1300-1400']!.graphs, id)).length).toBeLessThanOrEqual(30);
});

test('a 2700 s land-graph cap moves the primary input to the front of the ordinary share', () => {
  const batch = classifyReserve({ ...SHIPPED, perGraph: { ...SHIPPED.perGraph, 'land-graph': 2700 } }, [{ graphId: 'land-graph' }]);
  expect(batch.reserve!.graphs).not.toContain('land-graph');
  expect(batch.reserve!.inputs).toContain('land-graph');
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

test('replay counts priority and capacity starts in their actual shares and excludes exempt reflex starts', () => {
  const policy: RunTimeoutPolicy = {
    ...SHIPPED, hqMax: 10,
    reserve: { slots: 6, graphs: ['a-normal', 'b-capacity', 'z-priority'], lagMin: 20, shedMax: 2, cardTo: 'SIM', mode: 'partition' },
    startRate: { windowSec: 60, max: 4, supervisorMax: 2, partition: true, capacityReserve: ['b-capacity'], priorityReserve: ['z-priority'] },
    reflex: { max: 2, runTimeoutSec: 240, startRateExempt: true },
  };
  const scene = {
    from: '2026-12-11T00:00:00Z', to: '2026-12-11T00:02:00Z',
    graphs: {
      'a-normal': { w: [0], d: [10] }, 'b-capacity': { w: [0], d: [10] },
      'z-priority': { w: [0], d: [10] }, 'c-reflex': { w: [0], d: [10], reflex: true },
      'd-ordinary': { w: [0], d: [10] },
    },
  };
  const result = replay(policy, scene);
  for (const id of ['a-normal', 'b-capacity', 'z-priority', 'c-reflex', 'd-ordinary']) {
    expect(result.stats.get(id)).toEqual({ started: 1, capCoalesced: 0, deferTicks: 0 });
  }
  expect(result.maxOpen).toBe(4);
});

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

test('replay honors the policy start window instead of a fixed 60-second window', () => {
  const policy: RunTimeoutPolicy = {
    ...SHIPPED, hqMax: 2,
    reserve: { slots: 1, graphs: ['sim-sup'], lagMin: 20, shedMax: 2, cardTo: 'SIM', mode: 'partition' },
    startRate: { windowSec: 180, max: 1, supervisorMax: 1, partition: true },
  };
  const scene = {
    from: '2026-12-11T00:00:00Z', to: '2026-12-11T00:04:00Z',
    graphs: { 'sim-sup': { w: [0, 120], d: [1] } },
  };
  const result = replay(policy, scene);
  expect(result.stats.get('sim-sup')).toEqual({ started: 1, capCoalesced: 0, deferTicks: 1 });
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
