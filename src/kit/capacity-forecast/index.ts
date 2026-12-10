// kit/capacity-forecast — CAPACITY-FORECAST-PREWARM (0.4.x P1 · 로스터(BRD)·소화 속도로 다음 N시간 수요를 예보해
// 수호자·COS 가 청구 전에 몸·두뇌 확보).
//
// S: HAND-POOL-LEDGER-SCALE 은 반응형이다 — ready ÷ idle 이 목표를 넘긴 채 sustain_up_min(기본 10분) 지속해야 손을
//    늘린다. 그래서 청구(claim)가 도착한 뒤에야 증원이 시작되고, 데우기(prewarm) 리드타임만큼 청구가 줄을 선다.
// C: 로스터(BRD 백로그)와 소화 속도(done per hour)를 같이 읽으면 다음 N시간의 수요를 미리 계산할 수 있다 —
//    예보 수요 - 이미 데운 몸·쉬는 손 > 0 이면 청구 전에 데우고, 예보를 초과해 도착한 수요는 스팟으로 즉시 확대하며,
//    관측된 예보 오차는 다음 예보의 편향(bias)으로 보정된다.
// A: 순수 함수 — 관측 = demand 샘플(ready·idle) ⊕ 로스터(BRD 셀 수) ⊕ 소화 속도(work event 의 done 레이트),
//    판단 근거 = YAML policy 수치(발명 금지), 수복과 인계 = prewarm/spot 플랜을 수호자·COS 가 apply 한다.
// 세 얼굴: 관측 = CapacityForecast(예보·프리워밍·스팟·편향) · 판단 근거 = 샘플·로스터·소화 속도 + policy ·
//          수복과 인계 = plan.prewarmNow / plan.spot 행동.
const MIN = 60_000;
const HOUR = 60 * MIN;

export interface ForecastSample {
  readonly at: number;
  /** Ready(구현 대기) 칸 수 — DSP demand 의 ready. */
  readonly ready: number;
  /** 쉬는 손 수 — DSP demand 의 idle. */
  readonly idle: number;
}

export interface CapacityForecastPolicy {
  /** 예보 시폭(분, > 0) — 다음 N시간. */
  readonly horizonMin: number;
  /** 손 하나가 감당하는 ready 목표(> 0) — burst-actuators pressure_targets.ready_per_hand 와 동일값을 권장. */
  readonly readyPerHand: number;
  /** 데우기 리드타임(분, > 0) — 청구 도착 예상보다 이만큼 먼저 데운다. */
  readonly prewarmLeadMin: number;
  /** 스팟 안전계수(≥ 1) — 예보 초과 수요에 곱해 즉시 확대 규모를 정한다. */
  readonly spotSafety: number;
  /** 오차 보정 창(샘플 수, > 0) — 관측된 (실제 - 예보) 평균을 다음 예보 편향으로 쓴다. */
  readonly errorCorrectWindow: number;
}

/** Parse the policy object; missing/invalid values throw — no invented numbers. */
export function parseCapacityForecastPolicy(doc: unknown): CapacityForecastPolicy {
  const v = (doc && typeof doc === 'object' ? doc : {}) as Record<string, unknown>;
  const num = (key: string, min: number, max = Infinity): number => {
    const n = v[key];
    if (typeof n !== 'number' || !Number.isFinite(n) || n < min || n > max) throw new Error(`capacity-forecast policy: invalid ${key}`);
    return n;
  };
  return {
    horizonMin: num('horizonMin', 1),
    readyPerHand: num('readyPerHand', 0.01),
    prewarmLeadMin: num('prewarmLeadMin', 0),
    spotSafety: num('spotSafety', 1),
    errorCorrectWindow: Math.max(1, Math.floor(num('errorCorrectWindow', 1))),
  };
}

export interface ForecastObservation {
  /** 관측 시각(에포크 ms) — 샘플의 마지막 관측보다 같거나 나중. */
  readonly at: number;
  /** 로스터(BRD 백로그 셀 수) — 예보의 수요 원료. */
  readonly roster: number;
  /** 소화 속도(칸/시간, ≥ 0) — 단위 시간당 done. */
  readonly digestPerHour: number;
  /** 이미 데워진 몸·두뇌 수(≥ 0) — 직전 프리워밍의 잔여분. */
  readonly warm: number;
  /** 최근 관측된 (실제 수요 - 예보) 오차 목록(오래된 순). */
  readonly recentErrors?: readonly number[];
}

export interface CapacityForecast {
  readonly at: number;
  readonly horizonMin: number;
  /** 시폭 뒤 예비 ready(칸) = max(0, roster - 소화) + 추세. */
  readonly forecastReady: number;
  /** 예보 시점 필요 손 수 = ceil((forecastReady + 편향) / readyPerHand). */
  readonly needHands: number;
  /** 청구 전에 지금 데워야 할 몸·두뇌 수(0 = 불필요). */
  readonly prewarmNow: number;
  /** 예보 초과 도착 수요 대비 즉시 스팟 확대 손 수. */
  readonly spot: number;
  /** 다음 예보에 더할 편향(칸) — 최근 오차의 평균. */
  readonly bias: number;
  /** 사람 판독용 한 줄. */
  readonly line: string;
}

/** 필요 손 = ceil(수요 / 손당 목표) — 단, 수요 0 이면 0. */
function handsFor(demand: number, per: number): number {
  return demand <= 0 ? 0 : Math.ceil(demand / per);
}

/**
 * 예보·프리워밍 플랜 — 순수 계산.
 * - 예보 ready = max(0, 로스터 - 소화×시폭) — 로스터가 다 소화되면 남는 수요는 0.
 * - 편향 = 최근 오차 평균(보정 창) — 예보가 계속 낮게 잡히면 다음 예보가 올라간다.
 * - prewarmNow = max(0, needHands - idle - warm) — 쉬는 손·데운 몸으로 못 메우는 만큼 지금 데운다.
 * - spot = 예보를 초과해 도착한 수요(오차 양수 초과분) × 안전계수를 손 수로 환산 — 청구가 이미 도착했을 때.
 */
export function forecastCapacity(input: { policy: CapacityForecastPolicy; samples: readonly ForecastSample[]; observe: ForecastObservation }): CapacityForecast {
  const p = input.policy;
  const now = input.observe.at;
  if (now < 0) throw new Error('capacity-forecast: observe.at must be >= 0');
  if (input.observe.roster < 0 || input.observe.digestPerHour < 0 || input.observe.warm < 0) throw new Error('capacity-forecast: negative observation');
  const latest = input.samples.at(-1);
  const horizonH = p.horizonMin / 60;
  // 예비 수요: 로스터가 시폭 동안 소화되고 남는 칸.
  const digest = Math.min(input.observe.roster, input.observe.digestPerHour * horizonH);
  const baseForecast = Math.max(0, input.observe.roster - digest);
  // 추세: 샘플 ready 의 선형 기울기(칸/시간)를 시폭에 곱해 더한다 — 수요가 자라는 보드를 반영.
  const trend = latest && input.samples.length >= 2
    ? ((latest.ready - input.samples[0].ready) / Math.max(1e-9, (latest.at - input.samples[0].at) / HOUR)) * horizonH
    : 0;
  const bias = average(input.observe.recentErrors, p.errorCorrectWindow);
  const forecastReady = Math.max(0, Math.round(baseForecast + trend + bias));
  const needHands = handsFor(forecastReady + Math.max(0, bias), p.readyPerHand);
  const idle = Math.max(0, latest?.idle ?? 0);
  const prewarmNow = Math.max(0, needHands - idle - input.observe.warm);
  // 스팟: 편향이 양수면 예보 초과 수요가 이미 도착한 것 — 안전계수를 곱해 즉시 확대.
  const overshoot = Math.max(0, bias);
  const spot = overshoot > 0 ? handsFor(overshoot * p.spotSafety, p.readyPerHand) : 0;
  const line = `예비 ready ${forecastReady}(${p.horizonMin}분) · 필요 손 ${needHands} · 쉬는 ${idle} · 데움 ${input.observe.warm} → 프리워밍 ${prewarmNow}${spot ? ` · 스팟 +${spot}` : ''}${bias ? ` · 편향 ${round1(bias)}` : ''}`;
  return { at: now, horizonMin: p.horizonMin, forecastReady, needHands, prewarmNow, spot, bias, line };
}

function average(values: readonly number[] | undefined, window: number): number {
  if (!values || values.length === 0) return 0;
  const recent = values.slice(-window);
  return recent.reduce((sum, v) => sum + v, 0) / recent.length;
}

const round1 = (n: number): number => Math.round(n * 10) / 10;
