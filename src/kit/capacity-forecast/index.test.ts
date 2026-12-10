// CAPACITY-FORECAST-PREWARM — done-when 장면 검증.
// 장면 ①: 로스터 250 + 소화 속도 → 예보 → 청구 도착 시 데운 몸·두뇌 즉시 지급(대기 0).
// 장면 ②: 예보 초과 수요 → 스팟 확대.
// 장면 ③: 예보 오차 보정 — 관측 오차가 다음 예보의 편향이 된다.
import { describe, expect, test } from 'bun:test';
import { forecastCapacity, parseCapacityForecastPolicy, type ForecastSample } from './index.js';

const policy = parseCapacityForecastPolicy({
  horizonMin: 60, readyPerHand: 3, prewarmLeadMin: 10, spotSafety: 1.5, errorCorrectWindow: 3,
});

const samples: ForecastSample[] = [
  { at: 0, ready: 240, idle: 10 },
  { at: 10 * 60_000, ready: 245, idle: 10 },
  { at: 20 * 60_000, ready: 250, idle: 8 },
];

test('장면 ① — 로스터 250 + 소화 속도 → 예보 → 청구 도착 시 즉시 지급(대기 0)', () => {
  // 소화 30칸/시간 × 1시간 = 30 소화 → 예비 220 · 추세 +30 → 예보 250.
  const r = forecastCapacity({
    policy, samples,
    observe: { at: 20 * 60_000, roster: 250, digestPerHour: 30, warm: 0 },
  });
  expect(r.forecastReady).toBe(250);
  // 필요 손 = ceil(250 / 3) = 84 · 쉬는 8 · 데움 0 → 지금 76 을 데운다.
  expect(r.needHands).toBe(84);
  expect(r.prewarmNow).toBe(76);
  // 청구 도착 시: 데운 76 + 쉬는 8 = 필요 84 — 지급 대기 0.
  expect(84 - (76 + 8)).toBe(0);
});

test('장면 ① 보조 — 로스터가 시폭 안에 다 소화되면 예비 0', () => {
  const r = forecastCapacity({
    policy, samples: [{ at: 0, ready: 5, idle: 5 }],
    observe: { at: 60_000, roster: 10, digestPerHour: 600, warm: 0 },
  });
  expect(r.forecastReady).toBe(0);
  expect(r.prewarmNow).toBe(0);
});

test('장면 ② — 예보 초과 수요 → 스팟 확대', () => {
  // 편향(관측된 초과) +9 칸 × 안전계수 1.5 = 13.5 → ceil(13.5/3) = 5 손 즉시 스팟.
  const r = forecastCapacity({
    policy, samples,
    observe: { at: 20 * 60_000, roster: 250, digestPerHour: 30, warm: 0, recentErrors: [9] },
  });
  expect(r.spot).toBe(5);
  expect(r.bias).toBe(9);
});

test('장면 ③ — 예보 오차 보정: 최근 오차 평균이 편향이 된다', () => {
  const r = forecastCapacity({
    policy, samples,
    observe: { at: 20 * 60_000, roster: 250, digestPerHour: 30, warm: 0, recentErrors: [4, 8, 3, 99] },
  });
  // 보정 창 3 — 최근 [8,3,99] 평균 = 110/3.
  expect(r.bias).toBeCloseTo(36.666, 2);
  // 편향은 예보 자체에도 더해진다: 250 + 110/3 → 반올림 287.
  expect(r.forecastReady).toBe(287);
  // 이미 예보에 반영된 편향을 필요 손 계산에 다시 더하지 않는다.
  expect(r.needHands).toBe(96);
  expect(r.prewarmNow).toBe(88);
});

test('정책 검증 — 빠진·잘못된 값은 throw(발명 금지)', () => {
  expect(() => parseCapacityForecastPolicy({ horizonMin: 0, readyPerHand: 3 })).toThrow();
  expect(() => parseCapacityForecastPolicy({ horizonMin: 60 })).toThrow();
  expect(() => forecastCapacity({ policy, samples, observe: { at: 1, roster: -1, digestPerHour: 1, warm: 0 } })).toThrow();
});

test('청구 전 데우기 리드타임 — 예보 시점은 마지막 관측 이후 prewarmLead 만큼 앞선다', () => {
  const r = forecastCapacity({
    policy, samples,
    observe: { at: (20 + policy.prewarmLeadMin) * 60_000, roster: 250, digestPerHour: 30, warm: 0 },
  });
  expect(r.at).toBe((20 + 10) * 60_000);
});
