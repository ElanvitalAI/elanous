// REVIEW-AMPLE-SUBSCRIPTION-FLOOR (12-18 지시 «terra · agy neon · claude-acp 위주» · 구독은 안 쓰면 사라진다): an ample subscription with a
// far reset keeps the ample floor — %/h alone never starves it. Values mirror the 12-18 13:19 supply row (grok out).
import { expect, test } from 'bun:test';
import { splitByPace, type AdaptivePolicy, type MemberSupply } from './index.js';

const now = Date.parse('2026-12-18T04:20:00Z');
const h = (n: number) => now + n * 3_600_000;
const supply: MemberSupply<'terra' | 'claude-acp' | 'gemini-acp'>[] = [
  { member: 'terra', blocked: null, accounts: [{ account: 'default', used: 0.38, cap: 1, resetsAt: h(91), blocked: null }, { account: 'team', used: 0.39, cap: 1, resetsAt: h(89.7), blocked: null }, { account: 'third', used: 0.39, cap: 1, resetsAt: h(90.1), blocked: null }] }, // 출처: #47894 PR 본문 12-18 13:19 supply.jsonl 실측 행(terra·claude-acp·gemini-acp)
  { member: 'claude-acp', blocked: null, accounts: [{ account: 'third', used: 0.03, cap: 0.8, resetsAt: h(163.6), blocked: null }] }, // 출처: #47894 PR 본문 12-18 13:19 supply.jsonl 실측 행(terra·claude-acp·gemini-acp)
  { member: 'gemini-acp', blocked: null, accounts: [{ account: 'Gemini Models', used: 0.01, cap: 0.95, resetsAt: h(47.4), blocked: null }] }, // 출처: #47894 PR 본문 12-18 13:19 supply.jsonl 실측 행(terra·claude-acp·gemini-acp)
];
const base = { terra: 25, 'claude-acp': 25, 'gemini-acp': 25 };
const plain: AdaptivePolicy = { floorPercent: 5, ceilingPercent: 60, minHours: 1, unknownResetHours: 168 }; // 출처: #47894 graphs/policies/llm/review-adaptive.yaml adaptive 값(floor · ceiling · ample_floor)

test('without ample_floor the far-reset Claude subscription is starved by %/h', () => {
  const s = splitByPace({ base, supply, policy: plain, now });
  expect(s.shares['claude-acp']).toBeLessThan(15); // 출처: #47894 graphs/policies/llm/review-adaptive.yaml adaptive 값(floor · ceiling · ample_floor)
});

test('ample_floor 50 % / 25 %: every ample member keeps ≥ 25 · the shares still sum to 100 · the line names the floor', () => {
  const s = splitByPace({ base, supply, policy: { ...plain, ample: { minHeadroom: 0.5, floorPercent: 25 } }, now }); // 출처: #47894 graphs/policies/llm/review-adaptive.yaml adaptive 값(floor · ceiling · ample_floor)
  expect(s.shares['claude-acp']).toBeGreaterThanOrEqual(25); // 출처: #47894 graphs/policies/llm/review-adaptive.yaml adaptive 값(floor · ceiling · ample_floor)
  expect(s.shares.terra).toBeGreaterThanOrEqual(25); // 출처: #47894 graphs/policies/llm/review-adaptive.yaml adaptive 값(floor · ceiling · ample_floor)
  expect(s.shares['gemini-acp']).toBeGreaterThanOrEqual(25); // 출처: #47894 graphs/policies/llm/review-adaptive.yaml adaptive 값(floor · ceiling · ample_floor)
  expect(Object.values(s.shares).reduce((a, b) => a + b, 0)).toBe(100);
  expect(s.line).toContain('claude-acp 25 (ample floor)');
});

test('a member under the headroom bar keeps only the plain floor · a blocked member stays 0 · Σ floors > 100 scales to fit', () => {
  const tight = supply.map((m) => (m.member === 'claude-acp' ? { ...m, accounts: [{ ...m.accounts[0]!, used: 0.5 }] } : m));
  const s = splitByPace({ base, supply: tight, policy: { ...plain, ample: { minHeadroom: 0.5, floorPercent: 25 } }, now }); // 출처: #47894 graphs/policies/llm/review-adaptive.yaml adaptive 값(floor · ceiling · ample_floor)
  expect(s.shares['claude-acp']).toBeLessThan(25); // 출처: #47894 graphs/policies/llm/review-adaptive.yaml adaptive 값(floor · ceiling · ample_floor)
  const blocked = supply.map((m) => (m.member === 'claude-acp' ? { ...m, blocked: 'overage' } : m));
  expect(splitByPace({ base, supply: blocked, policy: { ...plain, ample: { minHeadroom: 0.5, floorPercent: 25 } }, now }).shares['claude-acp']).toBe(0); // 출처: #47894 graphs/policies/llm/review-adaptive.yaml adaptive 값(floor · ceiling · ample_floor)
  const big = splitByPace({ base, supply, policy: { ...plain, ceilingPercent: 60, ample: { minHeadroom: 0.5, floorPercent: 50 } }, now }); // 출처: #47894 graphs/policies/llm/review-adaptive.yaml adaptive 값(floor · ceiling · ample_floor)
  expect(Object.values(big.shares).reduce((a, b) => a + b, 0)).toBe(100);
});
