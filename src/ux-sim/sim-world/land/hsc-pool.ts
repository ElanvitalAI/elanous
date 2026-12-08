// ELAN-HSC-POOL 조각 2 — the hematopoietic pool plan on 12-07's needs-merge cars (SMART-RECEIPT §4.7). The real planner and the real
// repair wrapper run; only the cold smart-merge child (a process on a host) is the external boundary stubbed here.
import { appendFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadStemPolicy, planHematopoiesis, runCytokineTick, stemRepair, type StemCell } from '../../../kit/elan-stem/index.js';
import type { SimWorldScenario } from '../types.js';

const NOW = Date.UTC(2026, 11, 7, 10, 30);
const cell = (id: string, lineage = 'stem', hostClass = 'fleet'): StemCell => ({ id, lineage, host: `${hostClass}-${id}`, hostClass, jobs: 0 });
// 12-07: #43325 245 behind · #43512 242 behind · one text conflict (needs-merge)
const CARS = [{ pr: 43325, head: 'a'.repeat(40) }, { pr: 43512, head: 'b'.repeat(40) }, { pr: 43690, head: 'c'.repeat(40) }];

const pool6Ids = ['ELAN-HSC-POOL-6', 'ELAN-HSC-POOL-6-EDGE', 'ELAN-HSC-POOL-6-EVENT'] as const;
const pool6Scenarios: SimWorldScenario[] = pool6Ids.map(id => ({
  id,
  title: `Cytokine supervisor: ${id}`,
  async run(ctx) {
    const expectations = JSON.parse(readFileSync(new URL('../../worlds/expect/land/hsc-pool.json', import.meta.url), 'utf8')) as { entries: Record<string, { values: Record<string, number> }> };
    const want = expectations.entries[`land/${id}`]!.values;
    let cells = [cell('0')];
    let lastDemandMs: number | null = null;
    let zeroSinceMs: number | null = null;
    let serial = 1;
    const tick = async (nowMs: number, demand: number, hostRoom = 19, budgetRoom = 19, browserDemand = 0) => {
      const eventId = `demand-${nowMs}`;
      const result = await runCytokineTick({ root: ctx.universeRoot,
        ...(id === 'ELAN-HSC-POOL-6-EVENT' ? { event: { eventId, dedupeKey: eventId, type: 'cytokine.demand', at: new Date(nowMs).toISOString(), payload: { nowMs, demand } } } : {}),
        observe: async input => {
          const event = id === 'ELAN-HSC-POOL-6-EVENT' ? input as { nowMs: number; demand: number } : { nowMs, demand };
          return { nowMs: event.nowMs, lastDemandMs, zeroSinceMs, signals: { needs_merge: event.demand, browser_requests: browserDemand }, cells: [...cells], hostRoom, budgetRoom };
        },
        apply: async (plan, last, zeroSince) => {
          lastDemandMs = last;
          zeroSinceMs = zeroSince;
          for (const item of plan.spawn) for (let n = 0; n < item.n; n++) cells.push(cell(String(serial++), item.lineage));
          cells = cells.filter(c => !plan.shrink.includes(c.id));
        },
      });
      if (result.path.join(',') !== 'observe,judge,gate,apply,done') throw new Error(`unexpected path: ${result.path.join(',')}`);
      return cells.length;
    };
    const initial = cells.length;
    let got: Record<string, number>;
    if (id === 'ELAN-HSC-POOL-6-EDGE') {
      const host_capped = await tick(0, 20, 2, 19);
      cells = [cell('0')]; lastDemandMs = null;
      const budget_capped = await tick(0, 20, 19, 3);
      cells = [cell('0')]; lastDemandMs = null;
      const shared_host_capped = await tick(0, 2, 2, 19, 2);
      const shared_host_browser = cells.filter(c => c.lineage === 'browser').length;
      cells = [cell('0')]; lastDemandMs = null;
      const shared_budget_capped = await tick(0, 2, 19, 2, 2);
      const shared_budget_browser = cells.filter(c => c.lineage === 'browser').length;
      got = { initial, host_capped, budget_capped, shared_host_capped, shared_host_browser, shared_budget_capped, shared_budget_browser };
    } else if (id === 'ELAN-HSC-POOL-6-EVENT') {
      const interval = 3 * 60_000;
      let growth = initial;
      let demand_events = 0;
      for (let n = 1; n <= 20; n++) { growth = await tick((n - 1) * interval, n); demand_events++; }
      const lastDemand = 19 * interval;
      await tick(lastDemand + 1, 0);
      const before_idle = await tick(lastDemand + 30 * 60_000, 0);
      const after_idle = await tick(lastDemand + 30 * 60_000 + 1, 0);
      got = { initial, growth, before_idle, after_idle, demand_events };
    } else {
      const growth = await tick(0, 20);
      await tick(1_740_000, 0);
      await tick(1_740_001, 20);
      await tick(1_740_002, 0);
      const before_idle = await tick(3_540_001, 0);
      const after_idle = await tick(3_540_002, 0);
      got = { initial, growth, before_idle, after_idle };
    }
    ctx.recorder.event('hsc-pool-6', { id, got, want });
    return JSON.stringify(got) === JSON.stringify(want) ? { ok: true } : { ok: false, diff: `want ${JSON.stringify(want)} got ${JSON.stringify(got)}` };
  },
}));

export const simWorldScenarios: readonly SimWorldScenario[] = [
  ...pool6Scenarios,
  {
    id: 'HSC-POOL-PLAN',
    title: 'Three needs-merge cars → stem target 3 · three smart-merge differentiations · no HQ cell · the repair edge records and falls back cold',
    async run(ctx) {
      const policy = loadStemPolicy();
      const jobs = CARS.map((c) => ({ recipe: 'smart-merge', input: `${c.pr}@${c.head}` }));
      const plan = planHematopoiesis({ policy, signals: { needs_merge: CARS.length }, cells: [cell('w1'), cell('w2'), cell('w3'), cell('hq1', 'stem', 'hq')], jobs, history: [], nowMs: NOW, lastDemandMs: NOW });
      // U1: the same three cars through the live repair edge (test universe ledger) — plan ⊕ cold-fallback per car, cold child still runs
      const ledgerPath = join(ctx.universeRoot, 'train.jsonl');
      const coldRan: number[] = [];
      const repair = stemRepair(async (car) => { coldRan.push(car.pr); return { outcome: 'merged' }; }, {
        body: 'stem', policy: () => policy, cells: () => [], execPath: false, now: () => NOW,
        ledger: (row) => appendFileSync(ledgerPath, JSON.stringify(row) + '\n'),
      });
      for (const car of CARS) await repair(car);
      const rows = readFileSync(ledgerPath, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { event: string });
      const got = {
        stemTarget: plan.targets.stem, cells: plan.differentiate.map((d) => d.cellId), refusedHq: plan.refuse.map((r) => r.cellId),
        plans: rows.filter((r) => r.event === 'elan.stem.plan').length, fallbacks: rows.filter((r) => r.event === 'elan.stem.cold-fallback').length, coldRan,
      };
      ctx.recorder.event('hsc-pool-plan', got);
      const want = { stemTarget: 3, cells: ['w1', 'w2', 'w3'], refusedHq: ['hq1'], plans: 3, fallbacks: 3, coldRan: CARS.map((c) => c.pr) };
      return JSON.stringify(got) === JSON.stringify(want) ? { ok: true } : { ok: false, diff: `want ${JSON.stringify(want)} got ${JSON.stringify(got)}` };
    },
  },
  {
    id: 'HSC-POOL-POLICY-BROKEN',
    title: 'A broken hematopoiesis policy never stops the repair — elan.stem.plan-error, then the cold child runs',
    async run(ctx) {
      const rows: { event: string }[] = [];
      const coldRan: number[] = [];
      const repair = stemRepair(async (car) => { coldRan.push(car.pr); return { outcome: 'merged' }; }, {
        body: 'stem', policy: () => { throw new Error('Invalid hematopoiesis pool.runaway_max: expected number >= 1'); }, cells: () => [], execPath: false,
        now: () => NOW, ledger: (r) => rows.push(r as { event: string }),
      });
      const out = await repair(CARS[0]!);
      const got = { outcome: out.outcome, coldRan, events: rows.map((r) => r.event) };
      ctx.recorder.event('hsc-pool-policy-broken', got);
      const want = { outcome: 'merged', coldRan: [CARS[0]!.pr], events: ['elan.stem.plan-error'] };
      return JSON.stringify(got) === JSON.stringify(want) ? { ok: true } : { ok: false, diff: `want ${JSON.stringify(want)} got ${JSON.stringify(got)}` };
    },
  },
  {
    id: 'HSC-POOL-IDLE-SHRINK',
    title: 'No demand for idle_zero_minutes → stem back to its min · heavy lineages 0 · busy cells kept',
    async run(ctx) {
      const policy = loadStemPolicy();
      const cells = [cell('w1'), cell('w2'), { ...cell('w3'), jobs: 1 }, cell('b1', 'browser'), cell('s1', 'sim')];
      const plan = planHematopoiesis({ policy, signals: {}, cells, jobs: [], history: [], nowMs: NOW, lastDemandMs: NOW - policy.idleZeroMinutes * 60_000 });
      const got = { targets: plan.targets, shrink: plan.shrink };
      ctx.recorder.event('hsc-pool-idle', got);
      const want = { targets: { stem: Math.max(1, policy.lineages.stem!.min), 'pwa-build': 0, browser: 0, sim: 0 }, shrink: ['w1', 'w2', 'b1', 's1'] };
      return JSON.stringify(got) === JSON.stringify(want) ? { ok: true } : { ok: false, diff: `want ${JSON.stringify(want)} got ${JSON.stringify(got)}` };
    },
  },
  {
    id: 'HSC-POOL-RUNAWAY',
    title: 'One PR sent to smart-merge with a new head each time past runaway_max in the window → refused (elan.stem.runaway) · the cold child is not run again',
    async run(ctx) {
      const policy = loadStemPolicy();
      const rows: { event: string }[] = [];
      let cold = 0;
      const repair = stemRepair(async () => { cold++; return { outcome: 'conflict' }; }, {
        body: 'stem', policy: () => policy, cells: () => [], execPath: false, now: () => NOW, ledger: (r) => rows.push(r as { event: string }),
      });
      const outcomes: string[] = [];
      // serve never re-sends one head (repairedHead) — a repair loop is one PR with a new head every time
      for (let k = 0; k < policy.runawayMax + 2; k++) outcomes.push((await repair({ pr: CARS[2]!.pr, head: String(k).repeat(40) })).outcome);
      const got = { cold, refused: outcomes.filter((o) => o === 'refused').length, runawayRows: rows.filter((r) => r.event === 'elan.stem.runaway').length };
      ctx.recorder.event('hsc-pool-runaway', got);
      const want = { cold: policy.runawayMax, refused: 2, runawayRows: 2 };
      return JSON.stringify(got) === JSON.stringify(want) ? { ok: true } : { ok: false, diff: `want ${JSON.stringify(want)} got ${JSON.stringify(got)}` };
    },
  },
];
