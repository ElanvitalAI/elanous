// ── ALL-ELANOUS-DIFF-SIM-1 — 시드 이벤트 → 3군 × 7측정 벤치마크 표 ────────────────
// 칸 ALL-ELANOUS-DIFF-SIM-1 (sub-cell of ALL-ELANOUS-DIFF-SIM · 0.4.9 · P0)
// done-when: "bun test src/self-implement/all-elanous-diff.test.ts passes with a test
//             showing that changing seeded events changes the corresponding table values."
//
// ⛔ **모든 측정값은 시드 이벤트에서 계산된다** — 부모 칸 ALL-ELANOUS-DIFF-SIM의 계약
//    ("passes only when every measure is computed from events (no constants)")이다.
//    팔의 이벤트가 없으면 그 값은 0이 아니라 **결측(undefined)**이다 — 0과 "잰 적 없음"을 섞지 않는다.
// 팔: all-elanous · mixed · external-only (같은 골, 같은 평문 폴더 — 부모 칸 정의)

export type Arm = 'all-elanous' | 'mixed' | 'external-only';

export type SeededEventKind =
  | 'needs-you'      // 사람이 필요한 순간 — (1) 정밀도/재현율 재료
  | 'progress-event' // 진행 가시성 이벤트 — (2) 첫 이벤트 지연 재료
  | 'brain-switch'   // 구독 만료 등에서 세션을 유지한 채 두뇌 전환 — (3) 분모
  | 'redo'           // 재시작으로 다시 한 턴 — (3) 분자(나쁨)
  | 'state-change'   // 패널→패널 인계 경계 — (4) 재료
  | 'lesson-learned' // 교훈 학습 — (5) 재사용의 원료
  | 'cost-event'     // 한 원장의 사용량/비용 — (6) 재료
  | 'ask'            // 사람에게 물었다 — (7) 재료
  | 'turn-start'     // 턴 시작 — (7) 재료
  | 'turn-end';      // 턴 끝 — (7) 완료 시점 기준

export interface SeededEvent {
  readonly t: number;             // 이벤트 시각(ms) — 측정 2·3·4·7의 기준선
  readonly arm: Arm;              // 어느 팔에서 발생했나
  readonly kind: SeededEventKind;
  readonly goal: string;          // 목표 식별자 — 팔 내 목표 단위 집계
  readonly correct?: boolean;     // (1) needs-you 판정 정답 — 없으면 결측(분모 제외)
  readonly reusedLesson?: string; // (5) 재사용된 교훈 id — 있으면 그 목표는 재사용 목표
  readonly amount?: number;       // (6) cost-event 금액(USD)
}

export interface MeasureRow {
  readonly measure: string;
  readonly byArm: Readonly<Record<Arm, number | undefined>>;
  /** 팔별 보조 표기(정밀도·재현율 같은 성분) — 값과 같은 이벤트에서 계산된다. */
  readonly byArmDetail: Readonly<Record<Arm, string | undefined>>;
  readonly unit: string;
  readonly higherIsBetter: boolean;
}

export interface DiffBenchmark {
  readonly table: readonly MeasureRow[]; // 정확히 7 행 — 부모 칸 계약
  readonly verdict: {
    readonly allElanousWins: number;
    /** all-Elanous가 진 측정 이름 — 부모 규율: 지면 결함 칸을 연다. */
    readonly allElanousLosses: readonly string[];
    readonly ties: number;
    /** 정의된 팔이 하나라도 없어 비교하지 못한 측정 수. */
    readonly unmeasured: number;
  };
  /** 구조적 증명: 7행이고 정의된 모든 값이 유한수(계산 경로는 순수 함수 하나). */
  readonly eventBacked: boolean;
}

export const DIFF_ARMS: readonly Arm[] = ['all-elanous', 'mixed', 'external-only'];

export const DIFF_MEASURES = [
  'needs-you-accuracy',
  'mid-progress-visibility-latency',
  'brain-switch-redo-rate',
  'handoff-latency',
  'cross-pane-lesson-reuse',
  'cost-per-goal',
  'time-to-done',
] as const;

const round6 = (x: number): number => Math.round(x * 1e6) / 1e6;
const mean = (xs: readonly number[]): number | undefined =>
  xs.length ? round6(xs.reduce((a, b) => a + b, 0) / xs.length) : undefined;

function groupByGoal(events: readonly SeededEvent[]): Map<string, SeededEvent[]> {
  const byGoal = new Map<string, SeededEvent[]>();
  for (const e of events) {
    let list = byGoal.get(e.goal);
    if (!list) {
      list = [];
      byGoal.set(e.goal, list);
    }
    list.push(e);
  }
  return byGoal;
}

function minFinite(xs: readonly number[]): number | undefined {
  let out: number | undefined;
  for (const x of xs) if (Number.isFinite(x) && (out === undefined || x < out)) out = x;
  return out;
}

function maxFinite(xs: readonly number[]): number | undefined {
  let out: number | undefined;
  for (const x of xs) if (Number.isFinite(x) && (out === undefined || x > out)) out = x;
  return out;
}

/** (1) needs-you 정밀도/재현율의 F1 — 판정된 이벤트가 없으면 결측. */
function needsYouAccuracy(events: readonly SeededEvent[]): { value: number | undefined; detail: string | undefined } {
  const judged = events.filter((e) => e.kind === 'needs-you' && e.correct !== undefined);
  if (!judged.length) return { value: undefined, detail: undefined };
  const tp = judged.filter((e) => e.correct === true).length;
  const fp = judged.filter((e) => e.correct === false).length;
  const relevant = judged.length; // 정답이 붙은 needs-you 전부가 관련 집합
  const fn = relevant - tp;
  const precision = tp / (tp + fp);
  const recall = tp / (tp + fn);
  const f1 = precision + recall === 0 ? 0 : (2 * precision * recall) / (precision + recall);
  return { value: round6(f1), detail: `p=${round6(precision)} r=${round6(recall)}` };
}

/** (2) 목표 시작 → 첫 progress-event 평균 지연(ms). */
function visibilityLatency(events: readonly SeededEvent[]): number | undefined {
  const latencies: number[] = [];
  for (const inGoal of groupByGoal(events).values()) {
    const start = minFinite(inGoal.map((e) => e.t));
    const firstProgress = minFinite(inGoal.filter((e) => e.kind === 'progress-event').map((e) => e.t));
    if (start !== undefined && firstProgress !== undefined) latencies.push(firstProgress - start);
  }
  return mean(latencies);
}

/** (3) 두뇌 전환 대비 재시작 비율 — 전환 이벤트가 없으면 결측. */
function brainSwitchRedoRate(events: readonly SeededEvent[]): number | undefined {
  const switches = events.filter((e) => e.kind === 'brain-switch').length;
  if (!switches) return undefined;
  const redos = events.filter((e) => e.kind === 'redo').length;
  return round6(redos / switches);
}

/** (4) 인계 지연 — 직전 turn-end 대비 state-change 지연의 평균(ms). */
function handoffLatency(events: readonly SeededEvent[]): number | undefined {
  const sorted = [...events].sort((a, b) => a.t - b.t);
  let lastTurnEnd: number | undefined;
  const latencies: number[] = [];
  for (const e of sorted) {
    if (!Number.isFinite(e.t)) continue;
    if (e.kind === 'turn-end') lastTurnEnd = e.t;
    else if (e.kind === 'state-change' && lastTurnEnd !== undefined) latencies.push(e.t - lastTurnEnd);
  }
  return mean(latencies);
}

/** (5) 교훈 재사용 목표 비율 — 목표가 없으면 결측. */
function lessonReuseShare(events: readonly SeededEvent[]): number | undefined {
  const byGoal = groupByGoal(events);
  if (!byGoal.size) return undefined;
  const reused = new Set(events.filter((e) => e.reusedLesson !== undefined).map((e) => e.goal));
  return round6(reused.size / byGoal.size);
}

/** (6) 목표당 비용 — cost-event가 없으면 결측(한 원장 합계 ÷ 목표 수). */
function costPerGoal(events: readonly SeededEvent[]): number | undefined {
  const costs = events.filter((e) => e.kind === 'cost-event' && e.amount !== undefined && Number.isFinite(e.amount));
  if (!costs.length) return undefined;
  const byGoal = groupByGoal(events);
  if (!byGoal.size) return undefined;
  return round6(costs.reduce((a, e) => a + (e.amount ?? 0), 0) / byGoal.size);
}

/** (7) 목표당 시간 완료 — 첫 turn-start → 마지막 turn-end 평균(ms). */
function timeToDone(events: readonly SeededEvent[]): number | undefined {
  const durations: number[] = [];
  for (const inGoal of groupByGoal(events).values()) {
    const firstStart = minFinite(inGoal.filter((e) => e.kind === 'turn-start').map((e) => e.t));
    const lastEnd = maxFinite(inGoal.filter((e) => e.kind === 'turn-end').map((e) => e.t));
    if (firstStart !== undefined && lastEnd !== undefined) durations.push(lastEnd - firstStart);
  }
  return mean(durations);
}

/** 시드 이벤트 → 3군 × 7측정 표. **순수** — 값은 오직 인자 이벤트에서 나온다. */
export function computeDiffBenchmark(events: readonly SeededEvent[]): DiffBenchmark {
  const perArm = (arm: Arm) => events.filter((e) => e.arm === arm);
  const arms = DIFF_ARMS.map((arm) => ({ arm, events: perArm(arm) }));

  const accuracy = arms.map(({ events }) => needsYouAccuracy(events));
  const builders: readonly {
    measure: string;
    unit: string;
    higherIsBetter: boolean;
    value: (events: readonly SeededEvent[]) => number | undefined;
  }[] = [
    { measure: DIFF_MEASURES[0], unit: 'f1', higherIsBetter: true, value: () => undefined },
    { measure: DIFF_MEASURES[1], unit: 'ms', higherIsBetter: false, value: visibilityLatency },
    { measure: DIFF_MEASURES[2], unit: 'redo/switch', higherIsBetter: false, value: brainSwitchRedoRate },
    { measure: DIFF_MEASURES[3], unit: 'ms', higherIsBetter: false, value: handoffLatency },
    { measure: DIFF_MEASURES[4], unit: 'share-of-goals', higherIsBetter: true, value: lessonReuseShare },
    { measure: DIFF_MEASURES[5], unit: 'usd/goal', higherIsBetter: false, value: costPerGoal },
    { measure: DIFF_MEASURES[6], unit: 'ms', higherIsBetter: false, value: timeToDone },
  ];

  const rowValues = builders.map(({ value }) => {
    const record: Record<Arm, number | undefined> = { 'all-elanous': undefined, mixed: undefined, 'external-only': undefined };
    for (const { arm, events } of arms) record[arm] = value(events);
    return record;
  });

  const table: MeasureRow[] = builders.map(({ measure, unit, higherIsBetter }, i) => {
    if (measure === DIFF_MEASURES[0]) {
      const byArm: Record<Arm, number | undefined> = { 'all-elanous': undefined, mixed: undefined, 'external-only': undefined };
      const byArmDetail: Record<Arm, string | undefined> = { 'all-elanous': undefined, mixed: undefined, 'external-only': undefined };
      accuracy.forEach(({ value, detail }, j) => {
        byArm[arms[j]!.arm] = value;
        byArmDetail[arms[j]!.arm] = detail;
      });
      return { measure, byArm, byArmDetail, unit, higherIsBetter };
    }
    const byArmDetail: Record<Arm, string | undefined> = { 'all-elanous': undefined, mixed: undefined, 'external-only': undefined };
    return { measure, byArm: rowValues[i]!, byArmDetail, unit, higherIsBetter };
  });

  let wins = 0;
  let ties = 0;
  let unmeasured = 0;
  const losses: string[] = [];
  for (const row of table) {
    const a = row.byArm['all-elanous'];
    const b = row.byArm.mixed;
    const c = row.byArm['external-only'] as number | undefined;
    if (a === undefined || b === undefined || c === undefined) { unmeasured++; continue; }
    const better = (x: number, y: number) => (row.higherIsBetter ? x > y : x < y);
    if (better(a, b) && better(a, c)) wins++;
    else if (better(b, a) && better(c, a)) losses.push(row.measure);
    else ties++;
  }

  const eventBacked = table.length === DIFF_MEASURES.length
    && table.every((row) => Object.values(row.byArm).every((v) => v === undefined || Number.isFinite(v)));

  return { table, verdict: { allElanousWins: wins, allElanousLosses: losses, ties, unmeasured }, eventBacked };
}
