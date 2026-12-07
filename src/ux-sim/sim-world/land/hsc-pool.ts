// ELAN-HSC-POOL 조각 2 — the hematopoietic pool plan on 12-07's needs-merge cars (SMART-RECEIPT §4.7). The real planner and the real
// repair wrapper run; only the cold smart-merge child (a process on a host) is the external boundary stubbed here.
import { appendFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadStemPolicy, planHematopoiesis, stemRepair, type StemCell } from '../../../kit/elan-stem/index.js';
import type { SimWorldScenario } from '../types.js';

const NOW = Date.UTC(2026, 11, 7, 10, 30);
const cell = (id: string, lineage = 'stem', hostClass = 'fleet'): StemCell => ({ id, lineage, host: `${hostClass}-${id}`, hostClass, jobs: 0 });
// 12-07: #43325 245 behind · #43512 242 behind · one text conflict (needs-merge)
const CARS = [{ pr: 43325, head: 'a'.repeat(40) }, { pr: 43512, head: 'b'.repeat(40) }, { pr: 43690, head: 'c'.repeat(40) }];

export const simWorldScenarios: readonly SimWorldScenario[] = [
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
