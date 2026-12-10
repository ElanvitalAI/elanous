// ELAN-HSC-POOL-7 — pool and repair edge scenes: three needs-merge cars, two returning cells, idle shrinkage,
// apoptosis replacement, HQ refusal, and repeated-input suppression. Pure planHematopoiesis probes verified these
// behaviors 12-08 (HAND-100); this scene pins them as one green sim-world expectation.
import { readFileSync } from 'node:fs';
import { loadStemPolicy, planHematopoiesis, type StemCell } from '../../../kit/elan-stem/index.js';
import type { SimWorldScenario } from '../types.js';

const NOW = Date.UTC(2026, 12, 8, 12, 0);
const cell = (id: string, lineage = 'stem', hostClass = 'fleet'): StemCell => ({ id, lineage, host: `${hostClass}-${id}`, hostClass, jobs: 0 });

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'ELAN-HSC-POOL-7',
    title: 'Pool and repair edge scenes: three needs-merge cars, two returning cells, idle shrinkage, apoptosis replacement, HQ refusal, repeated-input suppression',
    async run(ctx) {
      const policy = loadStemPolicy();
      // 12-07's needs-merge cars (#43325 245 behind · #43512 242 behind · #43690 text conflict)
      const CARS = [43325, 43512, 43690];
      const jobs = CARS.map((pr) => ({ recipe: 'smart-merge', input: String(pr) }));

      // 1) three needs-merge cars → stem target 3, one idle cell per job, none refused
      const cars = [cell('w1'), cell('w2'), cell('w3')];
      const carsPlan = planHematopoiesis({ policy, signals: { needs_merge: CARS.length }, cells: cars, jobs, history: [], nowMs: NOW, lastDemandMs: NOW });
      const needs_merge_cars = { target: carsPlan.targets.stem ?? 0, differentiated: carsPlan.differentiate.length, refused: carsPlan.refuse.length };

      // 2) two returning cells — busy 2/5 then both return (jobs 0) → target stays at demand, no spawn needed
      let pool = [cell('r0'), cell('r1'), cell('r2'), cell('r3'), cell('r4')];
      pool[3] = { ...pool[3]!, jobs: 1 };
      pool[4] = { ...pool[4]!, jobs: 1 };
      const busyPlan = planHematopoiesis({ policy, signals: { needs_merge: 5 }, cells: pool, jobs: [], history: [], nowMs: NOW, lastDemandMs: NOW });
      const busy_target = busyPlan.targets.stem ?? 0;
      pool = pool.map((c) => ({ ...c, jobs: 0 }));
      const returnedPlan = planHematopoiesis({ policy, signals: { needs_merge: 5 }, cells: pool, jobs: [], history: [], nowMs: NOW + 60_000, lastDemandMs: NOW + 60_000 });
      const returning_cells = { returned_target: returnedPlan.targets.stem ?? 0, spawn: returnedPlan.spawn.reduce((sum, item) => sum + item.n, 0), shrink: returnedPlan.shrink.length };

      // 3) idle shrinkage — thirty minutes past the last demand → back to min (busy cells stay)
      const idle = Array.from({ length: 20 }, (_, i) => cell(`i${i}`));
      const idlePlan = planHematopoiesis({ policy, signals: {}, cells: idle, jobs: [], history: [], nowMs: NOW + policy.idleZeroMinutes * 60_000 + 1, lastDemandMs: NOW });
      const idle_shrinkage = { target: idlePlan.targets.stem ?? 0, shrunk: idlePlan.shrink.length };

      // 4) apoptosis replacement — the only cell dies; demand is recent → the min is re-spawned
      const apoptosisPlan = planHematopoiesis({ policy, signals: {}, cells: [], jobs: [], history: [], nowMs: NOW + 1_000, lastDemandMs: NOW });
      const apoptosis_replacement = { target: apoptosisPlan.targets.stem ?? 0, spawned: apoptosisPlan.spawn.reduce((sum, item) => sum + item.n, 0) };

      // 5) HQ refusal — an hq-class cell is refused outright (refuse_hosts)
      const hqPlan = planHematopoiesis({ policy, signals: { needs_merge: 2 }, cells: [cell('w1'), cell('hq1', 'stem', 'hq')], jobs: [], history: [], nowMs: NOW, lastDemandMs: NOW });
      const hq_refusal = { refusedIds: hqPlan.refuse.map((r) => r.cellId) };

      // 6) repeated-input suppression — the same recipe ⊕ input past runaway_max in the window is refused
      const history = Array.from({ length: policy.runawayMax }, () => ({ at: NOW, recipe: 'smart-merge', input: String(CARS[0]) }));
      const runawayPlan = planHematopoiesis({ policy, signals: { needs_merge: 1 }, cells: [cell('w1')], jobs: [{ recipe: 'smart-merge', input: String(CARS[0]) }], history, nowMs: NOW, lastDemandMs: NOW });
      const repeated_input_suppression = { refused: runawayPlan.refuse.length, differentiated: runawayPlan.differentiate.length };

      const got = { needs_merge_cars, returning_cells, idle_shrinkage, apoptosis_replacement, hq_refusal, repeated_input_suppression };
      ctx.recorder.event('hsc-pool-7', got);
      const want = {
        needs_merge_cars: { target: 3, differentiated: 3, refused: 0 },
        returning_cells: { returned_target: 5, spawn: 0, shrink: 0 },
        idle_shrinkage: { target: 1, shrunk: 19 },
        apoptosis_replacement: { target: 1, spawned: 1 },
        hq_refusal: { refusedIds: ['hq1'] },
        repeated_input_suppression: { refused: 1, differentiated: 0 },
      };
      return JSON.stringify(got) === JSON.stringify(want) ? { ok: true } : { ok: false, diff: `want ${JSON.stringify(want)} got ${JSON.stringify(got)}` };
    },
  },
];

// keep the shape identical to pool-6's scenario file: nothing else exported.
void readFileSync;
