import { expect, test } from 'bun:test';
import { samePoint } from './same-point.js';

const equivalent: [string, string][] = [
  ['월세가 부담', '임대료가 너무 높음'],
  ['주거비 상승', '집값 상승'],
  ['월세가 상승한다', '월세가 올라간다'],
  ['인구가 감소한다', '인구가 줄어든다'],
  ['고용이 증가한다', '고용이 늘어난다'],
  ['대중교통 개선', '공공교통 개선'],
  ['일자리 증가', '고용 증가'],
  ['rent is high', 'rental costs is too expensive'],
  ['house prices rises', 'housing costs increases'],
  ['population falls', 'population declines'],
  ['employment grows fast', 'jobs increases quickly'],
  ['public transit improves', 'public transport improves'],
  ['cars grows', 'vehicles climbs'],
  ['demand decreases rapidly', 'demand drops quickly'],
  ['rent climbs quickly', 'rent increases rapidly'],
];
const distinct: [string, string][] = [
  ['월세가 10 부담', '임대료가 20 너무 높음'],
  ['인구가 2024 감소한다', '인구가 2025 줄어든다'],
  ['서울 고용이 증가한다', '부산 고용이 늘어난다'],
  ['월세가 오른다', '월세가 내린다'],
  ['대중교통 개선', '공공교통 악화'],
  ['일자리가 증가한다', '일자리가 증가하지 않는다'],
  ['홍길동 월세가 부담', '김민수 임대료가 너무 높음'],
  ['rent 10 is high', 'rental costs 20 is too expensive'],
  ['Alice rent is high', 'Bob rental costs is too expensive'],
  ['population 2025 falls', 'population 2026 declines'],
  ['jobs increases', 'jobs decreases'],
  ['public transit improves', 'public transport worsens'],
  ['cars grows', 'cars never grows'],
  ['demand increases rapidly', 'supply increases quickly'],
  ['rent 2024-01-01 rises', 'rent 2024-01-02 increases'],
];
test('thirty Korean and English pairs preserve distinct facts', () => {
  expect(equivalent).toHaveLength(15); expect(distinct).toHaveLength(15);
  for (const [a, b] of equivalent) { expect(samePoint(a, b)).toBe(true); expect(samePoint(b, a)).toBe(true); }
  for (const [a, b] of distinct) { expect(samePoint(a, b)).toBe(false); expect(samePoint(b, a)).toBe(false); }
  expect(samePoint('월세가 부담', '임대료가 너무 높음')).toBe(true);
});
