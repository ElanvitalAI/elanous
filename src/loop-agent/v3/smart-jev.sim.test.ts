// JEV-SITE-LOOP-SMART-JUDGE sim — the v3 loop agent's ambiguous plan band (smart.ts judge) asks Jev
// (site loop-agent.smart-judge) instead of the budget-capped LLM router turn.
// Scenes: 채택 (p ≥ 문턱 · judgedBy jev · jev.decide 행 · cap-0 에이전트도 판단) · 미만 → 점수 1위(judgedBy fallback) ·
// 전송 실패 → 점수 1위 · 차단기 열림 → 점수 1위(호출 0) · YAML 에 없는 행동 id 응답 → jev-invalid ·
// 보안4 행동 후보는 Jev 를 타지 않고 기존 LLM 라우터 경로를 유지한다.
import { expect, test } from 'bun:test';
import { judge, SMART_JUDGE_JEV_SITE, type Choice, type Intent, type JevJudgeDeps, type SmartConfig, type SmartState } from './smart.js';
import type { JevBreaker, JevDecideDeps, JevSitesTable } from '../../kit/jev-decide/index.js';
import type { JevResponse } from '../../decide/jev.js';

const cfg = (over: Partial<SmartConfig> = {}): SmartConfig => ({
  agent: 'test-agent', reflect: true, plan: true, learn: true, retro: false, retroEveryH: Number.POSITIVE_INFINITY,
  soul: null,
  actions: [
    { id: 'mail-digest', channel: 'mail', target: 'receiver', serves: ['ack-rate'], cost: 0.1, isDefault: true },
    { id: 'fold-digest', channel: 'none', target: 'self', serves: ['ack-rate'], cost: 0.1, isDefault: false },
    { id: 'security-review', channel: 'channel', target: 'l0', serves: ['sec'], cost: 0.2, isDefault: false },
  ],
  kpis: [],
  p: { graceMin: 0, repeatMin: 2, windowMin: 60, margin: 0.05, penalty: 1, llmPerHour: 0, lessonCap: 10, promoteMin: 3, knowhowCap: 5 },
  llmPerHour: 0, ...over,
});
const choice = (a: string, b: string): Choice => ({ action: a, to: 'self', why: `score ${a}`, scores: { [a]: 0.5, [b]: 0.5 }, lesson: null, ambiguous: [a, b], judgedBy: 'score' });
const intent: Intent = { intent: 'ack-rate', to: 'SELF-01' };
const newState = (): SmartState => ({ llmTurns: [], reflections: 0 });
const transport = (probs: Record<string, number>): JevDecideDeps['transport'] => async () =>
  ({ answers: { pick: { type: 'choice', probabilities: probs } }, model: 'jev-test' }) as unknown as JevResponse;
type LogRow = { event: string; data: Record<string, unknown> };
const captureLog = (rows: LogRow[]): JevJudgeDeps['log'] => (event, data) => rows.push({ event, data });
const openBreaker = { check: () => true, trip: () => { throw new Error('unused'); }, reset: () => {} } as unknown as JevBreaker;
/** A site table that only declares the smart-judge row (sim is hermetic — no repo YAML read). */
const table = (over: Record<string, unknown> = {}): JevSitesTable => ({
  sites: { [SMART_JUDGE_JEV_SITE]: { id: SMART_JUDGE_JEV_SITE, usageSite: 'jev-loop-agent-smart-judge', audience: 'hq-seat', timeoutMs: 5_000, threshold: 0.7, questions: { pick: { type: 'choice', instructions: 'pick the best action id' } }, params: {}, declared: true } },
  defaults: { audience: 'hq-seat', timeoutMs: 5_000, threshold: 0.9 },
  breaker: { creditCooldownMs: 30 * 60_000, rateLimitCooldownMs: 60_000, cardTo: 'OP' },
  source: ['sim'], problems: [], ...over,
} as unknown as JevSitesTable);

test('채택: 애매 두 행동 → Jev choice (p ≥ 문턱 · judgedBy jev · jev.decide 행 · 상한 0 에이전트도 판단)', async () => {
  const rows: LogRow[] = []; const state = newState();
  const r = await judge({ cfg: cfg(), choice: choice('mail-digest', 'fold-digest'), intent, l0: 'OP', router: null, state, now: new Date('2026-12-08T09:00:00Z'),
    jev: { transport: transport({ 'mail-digest': 0.86, 'fold-digest': 0.14 }), table: table(), log: captureLog(rows) } });
  expect(r.judgedBy).toBe('jev');
  expect(r.action).toBe('mail-digest');
  expect(r.why).toContain('Jev');
  expect(r.model).toBe('jev-test');
  expect(r.fallback).toBeUndefined();
  // the Jev turn is budget-free: the cap-0 agent (llmPerHour 0) was judged and no LLM turn was charged
  expect(state.llmTurns).toHaveLength(0);
  const call = rows.find(x => x.data.usageSite === 'jev-loop-agent-smart-judge');
  expect(call?.data.ok).toBe(true);
});

test('미만: Jev p < 문턱 → 점수 1위 (judgedBy fallback · 사유 jev-below-threshold)', async () => {
  const r = await judge({ cfg: cfg(), choice: choice('mail-digest', 'fold-digest'), intent, l0: 'OP', router: null, state: newState(), now: new Date('2026-12-08T09:00:00Z'),
    jev: { transport: transport({ 'fold-digest': 0.55, 'mail-digest': 0.45 }), table: table() } });
  expect(r.judgedBy).toBe('fallback');
  expect(r.fallback).toBe('jev-below-threshold');
  expect(r.action).toBe('mail-digest'); // the deterministic score top stands
  expect(r.why).toContain('점수 1위');
});

test('실패: 전송 오류 → 점수 1위 (judgedBy fallback · 사유 기록)', async () => {
  const r = await judge({ cfg: cfg(), choice: choice('mail-digest', 'fold-digest'), intent, l0: 'OP', router: null, state: newState(), now: new Date('2026-12-08T09:00:00Z'),
    jev: { transport: async () => { throw new Error('boom'); }, table: table() } });
  expect(r.judgedBy).toBe('fallback');
  expect(r.fallback).toBe('jev-unavailable');
  expect(r.action).toBe('mail-digest');
  expect(r.why).toContain('request-failed');
});

test('차단기 열림 → Jev 호출 없이 점수 1위', async () => {
  let calls = 0;
  const r = await judge({ cfg: cfg(), choice: choice('mail-digest', 'fold-digest'), intent, l0: 'OP', router: null, state: newState(), now: new Date('2026-12-08T09:00:00Z'),
    jev: { transport: async () => { calls++; return { answers: {} } as unknown as JevResponse; }, breaker: openBreaker, table: table() } });
  expect(r.judgedBy).toBe('fallback');
  expect(r.fallback).toBe('jev-unavailable');
  expect(r.why).toContain('breaker-open');
  expect(calls).toBe(0);
});

test('YAML 에 없는 행동 id 응답 → jev-invalid · 점수 1위', async () => {
  const r = await judge({ cfg: cfg(), choice: choice('mail-digest', 'fold-digest'), intent, l0: 'OP', router: null, state: newState(), now: new Date('2026-12-08T09:00:00Z'),
    jev: { transport: transport({ 'undeclared-action': 1 }), table: table() } });
  expect(r.judgedBy).toBe('fallback');
  expect(r.fallback).toBe('jev-invalid');
  expect(r.action).toBe('mail-digest');
});

test('보안4 행동 후보는 Jev 를 타지 않는다 — 기존 LLM 라우터 경로 유지(여기선 라우터 부재 → router-unavailable)', async () => {
  let calls = 0;
  const r = await judge({ cfg: cfg(), choice: choice('security-review', 'mail-digest'), intent, l0: 'OP', router: null, state: newState(), now: new Date('2026-12-08T09:00:00Z'),
    jev: { transport: async () => { calls++; return { answers: {} } as unknown as JevResponse; }, table: table() } });
  expect(calls).toBe(0);
  expect(r.judgedBy).toBe('fallback');
  expect(r.fallback).toBe('router-unavailable');
});
