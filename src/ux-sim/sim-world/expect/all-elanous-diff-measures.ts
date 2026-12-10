import {
  computeDiffBenchmark,
  DIFF_ARMS,
  DIFF_MEASURES,
  type Arm,
  type SeededEvent,
} from '../../../self-implement/all-elanous-diff.js';
import type { SimWorldScenario } from '../types.js';

function seededEvents(offsetMs: number): SeededEvent[] {
  const events: SeededEvent[] = [];
  const arms: readonly {
    arm: Arm;
    correct: boolean;
    progressDelay: number;
    handoffDelay: number;
    redo: boolean;
    reused: boolean;
    cost: number;
    done: number;
  }[] = [
    { arm: 'all-elanous', correct: true, progressDelay: 900 + offsetMs, handoffDelay: 400 + offsetMs, redo: false, reused: true, cost: 2.0, done: 120_000 + offsetMs },
    { arm: 'mixed', correct: true, progressDelay: 2_000 + offsetMs, handoffDelay: 1_500 + offsetMs, redo: false, reused: false, cost: 3.0, done: 180_000 + offsetMs },
    { arm: 'external-only', correct: false, progressDelay: 4_500 + offsetMs, handoffDelay: 3_000 + offsetMs, redo: true, reused: false, cost: 5.0, done: 300_000 + offsetMs },
  ];
  for (const spec of arms) {
    for (const goal of ['g1', 'g2']) {
      const g = `${spec.arm}:${goal}`;
      events.push(
        { t: 0, arm: spec.arm, kind: 'turn-start', goal: g },
        { t: spec.progressDelay, arm: spec.arm, kind: 'progress-event', goal: g },
        { t: spec.progressDelay + 1_000, arm: spec.arm, kind: 'needs-you', goal: g, correct: spec.correct },
        { t: spec.progressDelay + 2_000, arm: spec.arm, kind: 'turn-end', goal: g },
        { t: spec.progressDelay + 2_000 + spec.handoffDelay, arm: spec.arm, kind: 'state-change', goal: g },
        { t: spec.progressDelay + 2_000 + spec.handoffDelay + 1_000, arm: spec.arm, kind: 'turn-start', goal: g },
        { t: spec.done, arm: spec.arm, kind: 'turn-end', goal: g },
        { t: spec.done + 500, arm: spec.arm, kind: 'cost-event', goal: g, amount: spec.cost },
        ...(spec.reused ? [{ t: spec.done + 600, arm: spec.arm, kind: 'lesson-learned' as const, goal: g, reusedLesson: 'l-1' }] : []),
      );
      if (spec.redo) {
        events.push(
          { t: spec.done + 700, arm: spec.arm, kind: 'redo', goal: g },
          { t: spec.done + 800, arm: spec.arm, kind: 'brain-switch', goal: g },
        );
      }
    }
    events.push({ t: spec.done + 900, arm: spec.arm, kind: 'brain-switch', goal: `${spec.arm}:g1` });
  }
  return events;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ALL-ELANOUS-DIFF-MEASURES',
  title: 'Seeded events determine the three-arm, seven-measure table',
  async run(ctx) {
    const offset = (Math.abs(Math.floor(ctx.seed)) % 5) * 100;
    const base = seededEvents(offset);
    const benchmark = computeDiffBenchmark(base);

    if (!benchmark.eventBacked || benchmark.table.length !== DIFF_MEASURES.length) {
      return { ok: false, reason: 'benchmark missing required 7 rows or event backing', diff: JSON.stringify(benchmark) };
    }

    const rowOf = (name: string) => benchmark.table.find((r) => r.measure === name);
    const s1 = seededEvents(offset); s1[2] = { ...s1[2]!, correct: false };
    const s2 = seededEvents(offset); s2[1] = { ...s2[1]!, t: s2[1]!.t + 5_000 };
    const s3 = seededEvents(offset); s3.push({ t: 400_000 + offset, arm: 'mixed', kind: 'redo', goal: 'mixed:g1' });
    const s4 = seededEvents(offset); s4[4] = { ...s4[4]!, t: s4[4]!.t + 7_000 };
    const s5 = seededEvents(offset); s5.push({ t: 400_001 + offset, arm: 'external-only', kind: 'lesson-learned', goal: 'external-only:g1', reusedLesson: 'l-2' });
    const s6 = seededEvents(offset); s6[7] = { ...s6[7]!, amount: 50 };
    const s7 = seededEvents(offset); s7[6] = { ...s7[6]!, t: s7[6]!.t + 60_000 };

    const mutations: readonly [string, SeededEvent[]][] = [
      [DIFF_MEASURES[0], s1],
      [DIFF_MEASURES[1], s2],
      [DIFF_MEASURES[2], s3],
      [DIFF_MEASURES[3], s4],
      [DIFF_MEASURES[4], s5],
      [DIFF_MEASURES[5], s6],
      [DIFF_MEASURES[6], s7],
    ];

    const unchanged: string[] = [];
    for (const [measure, mutated] of mutations) {
      const before = rowOf(measure)?.byArm;
      const after = computeDiffBenchmark(mutated).table.find((r) => r.measure === measure)?.byArm;
      const changed = DIFF_ARMS.some((arm) => before?.[arm] !== after?.[arm]);
      if (!changed) unchanged.push(measure);
    }

    const singleArm = computeDiffBenchmark(base.filter((e) => e.arm === 'all-elanous'));
    const missingKeptUndefined =
      singleArm.table.find((r) => r.measure === 'cost-per-goal')?.byArm['external-only'] === undefined &&
      singleArm.verdict.unmeasured > 0;

    // Edge: empty seeded event injection leaves all 7 measures undefined (never 0) and eventBacked=true
    const empty = computeDiffBenchmark([]);
    const emptyOk =
      empty.eventBacked &&
      empty.table.length === DIFF_MEASURES.length &&
      empty.verdict.unmeasured === DIFF_MEASURES.length &&
      empty.table.every((r) => DIFF_ARMS.every((arm) => r.byArm[arm] === undefined));

    // Edge: large seeded event injection across many goals scales cleanly without stack/quadratic failure
    const largeEvents: SeededEvent[] = [];
    for (let i = 0; i < 400; i++) {
      for (const e of base) largeEvents.push({ ...e, goal: `${e.goal}#${i}`, t: e.t + i * 10 });
    }
    const large = computeDiffBenchmark(largeEvents);
    const largeOk =
      large.eventBacked &&
      large.table.length === DIFF_MEASURES.length &&
      large.verdict.unmeasured === 0 &&
      large.table.every((r) => DIFF_ARMS.every((arm) => typeof r.byArm[arm] === 'number' && Number.isFinite(r.byArm[arm])));

    ctx.recorder.event('benchmark.measures', {
      seed: ctx.seed,
      rows: benchmark.table.length,
      wins: benchmark.verdict.allElanousWins,
      unchanged,
      missingKeptUndefined,
      emptyOk,
      largeEvents: largeEvents.length,
      largeOk,
    });

    if (unchanged.length > 0 || !missingKeptUndefined || !emptyOk || !largeOk) {
      return {
        ok: false,
        reason: 'measure sensitivity or edge check (empty/large/missing-arm) failed',
        diff: JSON.stringify({ unchanged, missingKeptUndefined, emptyOk, largeOk }),
      };
    }
    return { ok: true };
  },
}];
