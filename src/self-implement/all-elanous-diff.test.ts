// ── ALL-ELANOUS-DIFF-SIM-1 done-when 시험 ────────────────────────────────────────
// "bun test src/self-implement/all-elanous-diff.test.ts passes with a test showing that
//  changing seeded events changes the corresponding table values."
// ⇒ 각 측정마다 **시드를 딱 하나 바꿔 해당 표 값이 바뀌는 것**을 단언한다(값 상수 금지의 증명).
import { describe, expect, test } from 'bun:test';
import { computeDiffBenchmark, DIFF_ARMS, DIFF_MEASURES, type SeededEvent, type Arm } from './all-elanous-diff.js';

/** 세 팔이 같은 골을 수행하는 기본 시드 — 팔별 값이 서로 다르게 정의된다(비교 가능). */
function baseSeed(): SeededEvent[] {
  const events: SeededEvent[] = [];
  const arms: readonly { arm: Arm; correct: boolean; progressDelay: number; handoffDelay: number; redo: boolean; reused: boolean; cost: number; done: number }[] = [
    { arm: 'all-elanous', correct: true, progressDelay: 900, handoffDelay: 400, redo: false, reused: true, cost: 2.0, done: 120_000 },
    { arm: 'mixed', correct: true, progressDelay: 2_000, handoffDelay: 1_500, redo: false, reused: false, cost: 3.0, done: 180_000 },
    { arm: 'external-only', correct: false, progressDelay: 4_500, handoffDelay: 3_000, redo: true, reused: false, cost: 5.0, done: 300_000 },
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
      if (spec.redo) events.push({ t: spec.done + 700, arm: spec.arm, kind: 'redo', goal: g }, { t: spec.done + 800, arm: spec.arm, kind: 'brain-switch', goal: g });
    }
    // (3) redo/switch의 분모 — 모든 팔에 brain-switch 를 하나씩 둔다(재시작이 있으면 redo 도).
    events.push({ t: spec.done + 900, arm: spec.arm, kind: 'brain-switch', goal: `${spec.arm}:g1` });
  }
  return events;
}

const byMeasure = (table: readonly { readonly measure: string; readonly byArm: Readonly<Record<Arm, number | undefined>> }[], measure: string) =>
  table.find((row) => row.measure === measure)!;

describe('computeDiffBenchmark — 시드 이벤트가 3군 × 7측정 표를 결정한다', () => {
  test('표는 정확히 7 측정 × 3 팔이고 정의된 값은 전부 이벤트 유래 유한수다', () => {
    const b = computeDiffBenchmark(baseSeed());
    expect(b.table).toHaveLength(7);
    expect(b.table.map((r) => r.measure)).toEqual([...DIFF_MEASURES]);
    for (const row of b.table) expect(Object.keys(row.byArm).sort()).toEqual([...DIFF_ARMS].sort());
    expect(b.eventBacked).toBe(true);
  });

  test('⭐ done-when: 시드를 하나 바꾸면 해당 표 값이 바뀐다 — 7 측정 전수', () => {
    // (1) needs-you 정답 반전 → F1 변화
    const s1 = baseSeed(); s1[2] = { ...s1[2]!, correct: false };
    // (2) 첫 progress-event 시각 이동 → 가시성 지연 변화
    const s2 = baseSeed(); s2[1] = { ...s2[1]!, t: 99_999 };
    // (3) redo 추가 → 재시작 비율 변화
    const s3 = baseSeed(); s3.push({ t: 400_000, arm: 'mixed', kind: 'redo', goal: 'mixed:g1' });
    // (4) state-change 시각 이동 → 인계 지연 변화
    const s4 = baseSeed(); s4[4] = { ...s4[4]!, t: s4[4]!.t + 7_000 };
    // (5) 재사용 교훈 추가 → 재사용 비율 변화
    const s5 = baseSeed(); s5.push({ t: 400_001, arm: 'external-only', kind: 'lesson-learned', goal: 'external-only:g1', reusedLesson: 'l-2' });
    // (6) 비용 금액 변경 → 목표당 비용 변화
    const s6 = baseSeed(); s6[7] = { ...s6[7]!, amount: 50 };
    // (7) 마지막 turn-end 시각 이동 → 시간 완료 변화
    const s7 = baseSeed(); s7[6] = { ...s7[6]!, t: s7[6]!.t + 60_000 };

    const base = computeDiffBenchmark(baseSeed());
    const mutations: readonly { measure: string; seed: SeededEvent[] }[] = [
      { measure: 'needs-you-accuracy', seed: s1 },
      { measure: 'mid-progress-visibility-latency', seed: s2 },
      { measure: 'brain-switch-redo-rate', seed: s3 },
      { measure: 'handoff-latency', seed: s4 },
      { measure: 'cross-pane-lesson-reuse', seed: s5 },
      { measure: 'cost-per-goal', seed: s6 },
      { measure: 'time-to-done', seed: s7 },
    ];
    for (const { measure, seed } of mutations) {
      const before = byMeasure(base.table, measure).byArm;
      const after = byMeasure(computeDiffBenchmark(seed).table, measure).byArm;
      const changed = DIFF_ARMS.filter((arm) => before[arm] !== after[arm]);
      expect(changed.length, `${measure}: 시드 변경이 어느 팔 값도 바꾸지 못했다`).toBeGreaterThan(0);
    }
  });

  test('이벤트가 없는 팔의 값은 0이 아니라 결측이다', () => {
    const only = baseSeed().filter((e) => e.arm === 'all-elanous');
    const b = computeDiffBenchmark(only);
    expect(byMeasure(b.table, 'cost-per-goal').byArm['external-only']).toBeUndefined();
    expect(byMeasure(b.table, 'brain-switch-redo-rate').byArm.mixed).toBeUndefined();
    expect(b.verdict.unmeasured).toBeGreaterThan(0);
  });

  test('판정: all-elanous 우세 시승·패배 기록 — 지면 패배 이름이 남는다(결함 칸 근거)', () => {
    const b = computeDiffBenchmark(baseSeed());
    // 기본 시드는 all-elanous가 지는 측정이 없다 → 패배 0
    expect(b.verdict.allElanousLosses).toHaveLength(0);
    expect(b.verdict.allElanousWins + b.verdict.ties).toBe(7 - b.verdict.unmeasured);
    // external-only가 전부 더 나쁜 시드에서 all-elanous가 지려면 mixed도 져야 한다 — 반전 시드:
    const reversed = baseSeed();
    const flip = (e: SeededEvent): SeededEvent => {
      if (e.arm === 'mixed') return { ...e, t: -e.t };
      if (e.arm === 'external-only') return e;
      return { ...e, t: e.t > 0 ? -e.t : Math.abs(e.t) * 2 + 50_000 };
    };
    const b2 = computeDiffBenchmark(reversed.map(flip));
    expect(b2.table.every((r) => r.byArm['all-elanous'] !== undefined)).toBe(true);
    expect(b2.verdict.allElanousLosses.length + b2.verdict.ties + b2.verdict.allElanousWins).toBe(7);
  });

  test('동일 시드는 동일 표를 낸다(순수 — 캐시·랜덤 없음)', () => {
    const s = baseSeed();
    expect(computeDiffBenchmark(s)).toEqual(computeDiffBenchmark(s));
  });

  test('엣지: 빈 시드 입력은 모든 팔을 결측(undefined)으로 유지한다', () => {
    const b = computeDiffBenchmark([]);
    expect(b.eventBacked).toBe(true);
    expect(b.table).toHaveLength(DIFF_MEASURES.length);
    expect(b.verdict).toEqual({ allElanousWins: 0, allElanousLosses: [], ties: 0, unmeasured: 7 });
    for (const row of b.table) {
      for (const arm of DIFF_ARMS) expect(row.byArm[arm]).toBeUndefined();
    }
  });

  test('엣지: 대량 시드 입력(다수 목표 ⊕ 단일 목표 대량 이벤트)에서 스택 오버플로 없이 유한표를 계산한다', () => {
    const manyGoals: SeededEvent[] = [];
    for (let i = 0; i < 600; i++) {
      for (const e of baseSeed()) manyGoals.push({ ...e, goal: `${e.goal}#${i}`, t: e.t + i * 5 });
    }
    const bMany = computeDiffBenchmark(manyGoals);
    expect(bMany.eventBacked).toBe(true);
    expect(bMany.verdict.unmeasured).toBe(0);

    // Single goal with >150k events would overflow Math.min(...spread) if recursive/spread
    const hugeSingleGoal: SeededEvent[] = [{ t: 0, arm: 'all-elanous', kind: 'turn-start', goal: 'mega-goal' }];
    for (let i = 1; i <= 150_000; i++) {
      hugeSingleGoal.push({ t: i * 10, arm: 'all-elanous', kind: 'progress-event', goal: 'mega-goal' });
    }
    hugeSingleGoal.push({ t: 1_500_010, arm: 'all-elanous', kind: 'turn-end', goal: 'mega-goal' });
    const bMega = computeDiffBenchmark(hugeSingleGoal);
    expect(bMega.eventBacked).toBe(true);
    expect(byMeasure(bMega.table, 'mid-progress-visibility-latency').byArm['all-elanous']).toBe(10);
    expect(byMeasure(bMega.table, 'time-to-done').byArm['all-elanous']).toBe(1_500_010);
  });
});
