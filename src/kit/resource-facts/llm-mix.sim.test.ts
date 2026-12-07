/**
 * SIM — LLM-SUBSCRIPTION-PACING (CEO 12-02 15:5x «일주일 동안 써야 · 먼저 소진할 것 · 섞어 써서 소진 속도 조정» ⊕ 16:0x «섞어 쓰는 것을
 * yaml 파일로»). Expectations are literals (independent of the product's constants): the pace arithmetic, the declared factors,
 * a 7-day week of three codex windows ⊕ grok (ends hour 55) ⊕ the GLM week (ends hour 85) ⊕ Claude under an hourly demand
 * schedule — no codex window reaches its cap before it resets, each ends ≤ 10 % short, grok / GLM are burned before they reset —
 * and the same week WITHOUT the pace rules burns codex early and leaves grok unused. Then: editing only the YAML moves the hand
 * model pick, the DSP worker kind and the loop voice's first route.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { burnOrder, effectiveMix, lintMix, mixedOrder, paceOf, parseMix, parseResetsIn, payerFactors, paceRows, type MixPolicy } from './llm-mix.js';
import { simulateWeek, type SimWindow } from './llm-mix-sim.js';
import { pickHandModel, type HandPlan } from '../../seat/model-by-difficulty.js';
import { loadDispatchPolicy, pickWorkerByMix } from '../dispatch/index.js';
import { loadLlmAccountPack, resetLlmAccountPackCache } from './llm-accounts.js';
import { decideLlmAccounts, resetLlmDecisionCache } from './llm-decide.js';
import { llmAccountsViewYaml, readLlmPackRaw } from './llm-pack.js';
import { lintLlmPack } from './llm-pack-lint.js';

const REPO = join(import.meta.dir, '../../..');
const shippedText = readFileSync(join(REPO, 'graphs/policies/llm/mix.yaml'), 'utf8');
const policyOf = (text: string): MixPolicy => { const r = parseMix(parse(text)); expect(r.errors).toEqual([]); return r.policy!; };
const shipped = policyOf(shippedText);
// the pace mechanics without LLM-HYDROGEN-SUB-FIRST's prepaid_last (that rule has its own test below)
const classic: MixPolicy = { ...shipped, pacing: { ...shipped.pacing, prepaidLast: false } };
const H = 3_600_000;
const T0 = Date.UTC(2026, 11, 2, 0, 0, 0);

const root = mkdtempSync(join(tmpdir(), 'llm-mix-sim-'));
const PACK_ENV = ['LLM_ACCOUNT_POLICY_PACK', 'LLM_ACCOUNT_POLICY_OVERLAY', 'RESOURCE_FACTS_LEDGER', 'ELANOUS_STATE_DIR'] as const;
const savedEnv: Record<string, string | undefined> = {};
beforeAll(() => {
  for (const k of PACK_ENV) savedEnv[k] = process.env[k];
  const dir = join(root, 'policy'); mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'pack.yaml'), llmAccountsViewYaml());
  process.env.LLM_ACCOUNT_POLICY_PACK = join(dir, 'pack.yaml'); process.env.LLM_ACCOUNT_POLICY_OVERLAY = join(dir, 'no-overlay.yaml');
  process.env.RESOURCE_FACTS_LEDGER = join(dir, 'events.jsonl'); process.env.ELANOUS_STATE_DIR = join(root, 'state');
  resetLlmAccountPackCache(); resetLlmDecisionCache();
});
afterAll(() => {
  for (const k of PACK_ENV) { if (savedEnv[k] === undefined) delete process.env[k]; else process.env[k] = savedEnv[k]; }
  resetLlmAccountPackCache(); resetLlmDecisionCache();
  rmSync(root, { recursive: true, force: true });
});

describe('pace arithmetic — literals', () => {
  const pace = (used: number | null, cap: number, hoursLeft: number) =>
    paceOf({ id: 'openai-codex:team', usedPercent: used, capPercent: cap, windowMs: 168 * H, endMs: T0 + hoursLeft * H, nowMs: T0 }, shipped.pacing, shipped.adjust);
  test('half the window gone, half used → pace 1 · ahead → warm / hot · behind near the end → cold · at the cap → 0', () => {
    expect(pace(50, 100, 84)).toMatchObject({ pace: 1, state: 'warm', factor: 0.75 });
    expect(pace(45, 100, 84)).toMatchObject({ pace: 0.9, state: 'even', factor: 1 });
    expect(pace(70, 100, 84)).toMatchObject({ pace: 1.4, state: 'hot', factor: 0.5 });
    expect(pace(10, 100, 40)).toMatchObject({ pace: 0.13, state: 'cold', factor: 1.5 });
    expect(pace(10, 100, 100)).toMatchObject({ pace: 0.25, state: 'even', factor: 1 });
    expect(pace(100, 100, 30)).toMatchObject({ state: 'at_cap', factor: 0 });
    expect(pace(null, 100, 30)).toMatchObject({ state: 'unknown', factor: 1, pace: null });
  });
  test('daily target = (cap − used) ÷ days left · actual = used ÷ days elapsed · projected full at the average burn', () => {
    const r = pace(30, 100, 72); // 96 h elapsed = 4 days · 3 days left
    expect(r.dailyTargetPercent).toBe(23.3);
    expect(r.dailyActualPercent).toBe(7.5);
    expect(Math.round((r.projectedFullMs! - T0) / H)).toBe(224); // 70 points at 30 / 96 h → 224 h
  });
  test('resetsIn text → ms · a prepaid row is not paced · the burn order is «ends first» with cold windows ahead and prepaid last', () => {
    expect(parseResetsIn('6d 22h')).toBe(166 * H);
    expect(parseResetsIn('4h 4m')).toBe(4 * H + 4 * 60_000);
    expect(parseResetsIn('soon')).toBeNull();
    const rows = paceRows([
      { provider: 'codex', account: 'team', usedPercent: 0, resetsIn: '6d 23h', status: 'ok' },
      { provider: 'grok', account: 'default', usedPercent: 9, resetsIn: '2d 7h', status: 'ok' },
      { provider: 'zai', account: 'plan-week', usedPercent: 51, resetsIn: '3d 13h', status: 'ok' },
      { provider: 'openrouter', account: 'default', usedPercent: 98.9, leftUsd: 142.69, status: 'ok' },
    ], { 'grok:default': 80, 'openrouter:default': null }, shipped, T0);
    expect(rows.map(r => r.id)).toEqual(['openai-codex:team', 'grok:default', 'zai:plan-week']);
    expect(burnOrder(rows, ['openrouter:default'])).toEqual(['grok:default', 'zai:plan-week', 'openai-codex:team', 'openrouter:default']);
  });
});

describe('effective mix — declared factors', () => {
  test('a hot payer gives its lost share to the free subscriptions · all slowed → the prepaid spill · cold raises', () => {
    const base = { luna: 40, glm: 30, grok: 20, 'or-hydrogen': 10 };
    expect(effectiveMix(base, classic, { 'openai-codex': 0.5 })).toEqual({ luna: 20, glm: 42, grok: 28, 'or-hydrogen': 10 });
    expect(effectiveMix(base, classic, { 'openai-codex': 0.5, zai: 0.5, grok: 0.5 })).toEqual({ luna: 20, glm: 15, grok: 10, 'or-hydrogen': 55 });
    expect(effectiveMix(base, classic, { grok: 1.5 })).toEqual({ luna: 36.4, glm: 27.3, grok: 27.3, 'or-hydrogen': 9.1 });
    expect(effectiveMix(base, classic, { 'openai-codex': 0 })).toEqual({ luna: 0, glm: 54, grok: 36, 'or-hydrogen': 10 });
  });
  // LLM-HYDROGEN-SUB-FIRST (대표 12-07 13:0x «왜 openrouter 로 hydrogen 을 부르나 · agy 가 먼저» ⊕ 13:1x «glm 구독 먼저 그다음 openrouter»
  // ⊕ 13:2x «hydrogen 도 섞어서 · openrouter 로 luna, hydrogen, glm, glm flash»)
  test('prepaid_last: OpenRouter is 0 while a subscription can think · only the pace-blocked share spills · all at cap → the OpenRouter stage mix', () => {
    expect(shipped.pacing.prepaidLast).toBe(true);
    const base = { luna: 40, glm: 30, grok: 20, 'or-hydrogen': 10 };
    // windows open → no credits at all (the OpenRouter share goes to the subscriptions)
    expect(effectiveMix(base, shipped, {})).toEqual({ luna: 44.4, glm: 33.3, grok: 22.2, 'or-hydrogen': 0 });
    expect(effectiveMix(base, shipped, { 'openai-codex': 0 })).toEqual({ luna: 0, glm: 60, grok: 40, 'or-hydrogen': 0 });
    // every subscription slowed by pace (× 0.5) → only the share the pace took away spills to OpenRouter
    expect(effectiveMix(base, shipped, { 'openai-codex': 0.5, zai: 0.5, grok: 0.5 })).toEqual({ luna: 24.4, glm: 18.3, grok: 12.2, 'or-hydrogen': 45 });
    // every subscription at cap → the OpenRouter stage, split GLM-led by the shipped base weights
    const out = { 'openai-codex': 0, zai: 0, grok: 0, claude: 0, agy: 0 };
    expect(effectiveMix(shipped.mix['hand-hard']!.subscription!, shipped, out)).toMatchObject({ 'or-glm': 50, 'or-hydrogen': 30, 'or-luna': 20 });
    expect(effectiveMix(shipped.mix['hand-medium']!.subscription!, shipped, out)).toMatchObject({ 'or-glm': 40, 'or-glm-flash': 30, 'or-luna': 20, 'or-hydrogen': 10 });
    expect(effectiveMix(shipped.mix['hand-easy']!.subscription!, shipped, out)).toMatchObject({ 'or-glm-flash': 50, 'or-luna': 30, 'or-glm': 20 });
    expect(effectiveMix(shipped.mix['loop-voice-super']!.subscription!, shipped, out)).toMatchObject({ 'glm-openrouter': 60, 'luna-openrouter': 40 });
    // BUDGET-TIGHT (OpenRouter 0) with every subscription at cap → nothing (never a silent spend)
    expect(Object.values(effectiveMix(base, shipped, { ...out, openrouter: 0 })).every(x => x === 0)).toBe(true);
    // the draw: an OpenRouter member at 0 goes last in the reader's chain (hands · voices · capsules)
    const eff = effectiveMix(base, shipped, {});
    for (let i = 0; i < 200; i++) expect(mixedOrder(['or-hydrogen', 'luna', 'glm', 'grok'], x => x, eff, `CELL-${i}`).order.at(-1)).toBe('or-hydrogen');
  });
  test('the eln phase multiplies on top (BUDGET-TIGHT → OpenRouter 0)', () => {
    expect(payerFactors([], shipped, 'BUDGET-TIGHT').openrouter).toBe(0);
    expect(payerFactors([], shipped, 'ACCEL')['openai-codex']).toBe(1.2);
    expect(payerFactors([], shipped, 'NORMAL').grok).toBe(1);
  });
  test('the draw follows the weights (10 000 seeds, ±2 points) and puts a zero-weight member last', () => {
    const chain = ['luna', 'glm', 'grok', 'or-hydrogen'];
    const w = { luna: 40, glm: 30, grok: 20, 'or-hydrogen': 10 };
    const n: Record<string, number> = {};
    for (let i = 0; i < 10_000; i++) { const p = mixedOrder(chain, x => x, w, `CELL-${i}`).picked!; n[p] = (n[p] ?? 0) + 1; }
    expect(Math.abs(n.luna! / 100 - 40)).toBeLessThan(2);
    expect(Math.abs(n.glm! / 100 - 30)).toBeLessThan(2);
    expect(Math.abs(n.grok! / 100 - 20)).toBeLessThan(2);
    expect(Math.abs(n['or-hydrogen']! / 100 - 10)).toBeLessThan(2);
    expect(mixedOrder(chain, x => x, { luna: 0, grok: 100 }, 'X').order).toEqual(['grok', 'glm', 'or-hydrogen', 'luna']);
  });
});

describe('a 7-day week — three codex windows ⊕ grok ⊕ the GLM week ⊕ Claude', () => {
  const windows: SimWindow[] = [
    { id: 'openai-codex:team', capPercent: 100, windowHours: 168, endHour: 168, usedAtStart: 0, unitsPerPercent: 10 },
    { id: 'openai-codex:third', capPercent: 100, windowHours: 168, endHour: 168, usedAtStart: 0, unitsPerPercent: 10 },
    { id: 'openai-codex:default', capPercent: 100, windowHours: 168, endHour: 168, usedAtStart: 0, unitsPerPercent: 10 },
    { id: 'grok:default', capPercent: 80, windowHours: 168, endHour: 55, usedAtStart: 9, unitsPerPercent: 10 },
    { id: 'zai:plan-week', capPercent: 100, windowHours: 168, endHour: 85, usedAtStart: 51, unitsPerPercent: 15 },
    { id: 'claude:default', capPercent: 100, windowHours: 168, endHour: 168, usedAtStart: 4, unitsPerPercent: 15 },
  ];
  const base = { luna: 40, grok: 20, glm: 20, 'claude-hand': 15, 'or-glm': 5 };
  // KST day (09–24) 58 units/h · night 25 units/h, scaled by k (k = 1 ≈ the week's subscription capacity)
  const demand = (k: number) => (h: number) => k * (((h + 9) % 24) >= 9 ? 58 : 25);
  const CODEX = ['openai-codex:team#0', 'openai-codex:third#0', 'openai-codex:default#0'];

  test('prepaid_last at demand ×1.25 (LLM-HYDROGEN-SUB-FIRST): subscriptions run first — a codex window reaches its cap only in the last 10 % of the week', () => {
    const r = simulateWeek({ policy: shipped, base, windows, demand: demand(1.25), hours: 168 });
    for (const id of CODEX) expect(r.capHitBeforeEnd[id] ?? 168).toBeGreaterThanOrEqual(151);
  });
  for (const k of [1, 1.1, 1.25]) {
    test(`demand ×${k}: no codex window hits its cap before the reset · each ends ≤ 10 % short · grok / GLM burned before they reset`, () => {
      // over-demand (×1.25) checks the pace mechanics alone — prepaid_last keeps OpenRouter's own share on the subscriptions (next test)
      const r = simulateWeek({ policy: k > 1.2 ? classic : shipped, base, windows, demand: demand(k), hours: 168 });
      for (const id of CODEX) { expect(r.capHitBeforeEnd[id]).toBeNull(); expect(r.leftAtEnd[id]!).toBeLessThanOrEqual(10); }
      expect(r.leftAtEnd['grok:default#0']!).toBeLessThanOrEqual(80 * 0.1);
      expect(r.leftAtEnd['zai:plan-week#0']!).toBeLessThanOrEqual(10);
      expect(r.leftAtEnd['claude:default#0']!).toBeLessThanOrEqual(10);
      // every unit is served (subscriptions ⊕ the prepaid spill) — the effective % are rounded to 0.1, so ±0.2 %
      expect(Math.abs(r.servedUnits - r.demandUnits) / r.demandUnits).toBeLessThan(0.002);
    });
  }
  test('the same week with every pace factor 1 (no pacing): codex runs out before day 7 and grok resets with a fifth unused', () => {
    const flat: MixPolicy = { ...shipped, adjust: { at_cap: 0, hot: 1, warm: 1, cold: 1, even: 1, unknown: 1 } };
    const r = simulateWeek({ policy: flat, base, windows, demand: demand(1), hours: 168 });
    for (const id of CODEX) expect(r.capHitBeforeEnd[id]!).toBeLessThan(160);
    expect(r.leftAtEnd['grok:default#0']!).toBeGreaterThan(15);
  });
});

describe('editing only mix.yaml moves the hand · DSP · loop voice allocation', () => {
  const plan: HandPlan = {
    tiers: {
      hard: [], easy: [],
      medium: [
        { id: 'luna', provider: 'openai-codex', model: 'gpt-6-luna', accounts: 'openai-codex', uses: { implementation: true, review: true, judge: true, chat: true } },
        { id: 'glm', provider: 'glm', model: 'glm-5.3', accounts: 'zai', uses: { implementation: true, review: false, judge: true, chat: true } },
        { id: 'grok', provider: 'grok', model: 'grok-4.7', accounts: 'grok', uses: { implementation: true, review: true, judge: true, chat: true } },
      ],
    },
    fallback: ['subscription-headroom', 'credits-by-balance'], source: 'pack',
  };
  const picks = (w: Record<string, number>): Record<string, number> => {
    const n: Record<string, number> = {};
    for (let i = 0; i < 2000; i++) {
      const m = pickHandModel('medium', () => 0.1, { plan, seed: `CELL-${i}`, mix: w, paysBySubscription: () => true, creditsAllowed: () => false });
      if (!m.none) n[m.model] = (n[m.model] ?? 0) + 1;
    }
    return n;
  };
  test('hand-medium: shipped no-subscription row vs a row edited to codex 70 → the picks follow the YAML', () => {
    const a = picks(effectiveMix({ luna: 40, glm: 40, grok: 20 }, shipped, {}));
    const edited = policyOf(shippedText.replace('    subscription:    { terra: 36, glm: 23, glm-flash: 14, luna: 9, grok: 8, or-glm: 4, or-glm-flash: 3, or-luna: 2, or-hydrogen: 1 }', '    subscription:    { luna: 70, glm: 10, glm-flash: 10, grok: 10 }'));
    const b = picks(effectiveMix(edited.mix['hand-medium']!.subscription!, edited, {}));
    expect(a['gpt-6-luna']! / 20).toBeGreaterThan(36); expect(a['gpt-6-luna']! / 20).toBeLessThan(44);
    // glm-flash is not in this plan → its share is drawn among the others (luna 70 of 90)
    expect(b['gpt-6-luna']! / 20).toBeGreaterThan(74); expect(b['gpt-6-luna']! / 20).toBeLessThan(82);
    // codex hot in the YAML-stated sense (pace > 1.15 → × 0.5): luna's share halves and moves to glm / grok
    const hot = picks(effectiveMix({ luna: 40, glm: 40, grok: 20 }, shipped, { 'openai-codex': 0.5 }));
    expect(hot['gpt-6-luna']! / 20).toBeGreaterThan(17); expect(hot['gpt-6-luna']! / 20).toBeLessThan(23);
  });
  test('DSP: a phase row that sets agy to 0 sends a medium cell to the Claude hand instead of agy', () => {
    const { policy } = loadDispatchPolicy();
    const cell = { id: 'LOGIN-RED', paths: ['src/a.ts'] };
    const idle = [{ seat: 'HAND-AGY-1', kind: 'agy-hand' }, { seat: 'HAND-CC-1', kind: 'claude-hand' }];
    const after = Date.parse('2026-12-09T00:00:00+09:00');
    expect(pickWorkerByMix(cell, idle, policy!, ['code'], {}, after)).toMatchObject({ kind: 'agy-hand' });
    const edited = policyOf(shippedText.replace("  MAINT: { openai-codex: 0.5, claude: 0.5 }", "  MAINT: { openai-codex: 0.5, claude: 0.5, agy: 0 }"));
    const f = payerFactors([], edited, 'MAINT');
    const kindFactor = (k: string) => f[edited.payers[k] ?? ''] ?? 1;
    expect(pickWorkerByMix(cell, idle, policy!, ['code'], {}, after, kindFactor)).toMatchObject({ kind: 'claude-hand' });
  });
  test('loop voice super: the first route follows loop-voice-super (grok 35 · glm-plan 30 · gemini-acp 25 · OpenRouter 0 while open) and an edit moves it', () => {
    const steps = ['grok', 'glm-plan', 'gemini-acp', 'glm-openrouter', 'luna-openrouter'];
    const first = (w: Record<string, number>) => { const n: Record<string, number> = {}; for (let m = 0; m < 3000; m++) { const p = mixedOrder(steps, x => x, w, `GUARDIAN:${m}`).order[0]!; n[p] = (n[p] ?? 0) + 1; } return n; };
    const a = first(effectiveMix(shipped.mix['loop-voice-super']!['no-subscription']!, shipped, {}));
    expect(Math.abs(a.grok! / 30 - 38.9)).toBeLessThan(3);
    expect(Math.abs(a['gemini-acp']! / 30 - 27.8)).toBeLessThan(3);
    expect(a['luna-openrouter'] ?? 0).toBe(0);
    expect(a['glm-openrouter'] ?? 0).toBe(0);
    const edited = policyOf(shippedText.replace('    no-subscription: { grok: 35, glm-plan: 30, gemini-acp: 25, glm-openrouter: 6, luna-openrouter: 4 }', '    no-subscription: { grok: 10, glm-plan: 10, gemini-acp: 70, glm-openrouter: 6, luna-openrouter: 4 }'));
    const b = first(effectiveMix(edited.mix['loop-voice-super']!['no-subscription']!, edited, {}));
    expect(Math.abs(b['gemini-acp']! / 30 - 77.8)).toBeLessThan(3);
  });
});

describe('dated rows · protect vs pace · terra scope (12-02 17:1x · 17:2x)', () => {
  test('the GLM week is raised until 12-05 03:51 KST, then halved until the codex week ends · each row expires', () => {
    expect(payerFactors([], shipped, 'NORMAL', Date.parse('2026-12-04T12:00:00+09:00')).zai).toBe(1.25);
    expect(payerFactors([], shipped, 'NORMAL', Date.parse('2026-12-06T12:00:00+09:00')).zai).toBe(0.5);
    expect(payerFactors([], shipped, 'NORMAL', Date.parse('2026-12-10T12:00:00+09:00')).zai).toBe(1);
    expect(payerFactors([], shipped, 'NORMAL').zai).toBe(1);
    // after 12-05: medium's GLM share goes to terra · luna (codex) and grok — the free subscription members
    const eff = effectiveMix(shipped.mix['hand-medium']!.subscription!, shipped, payerFactors([], shipped, 'NORMAL', Date.parse('2026-12-06T12:00:00+09:00')));
    expect(eff).toEqual({ terra: 53.6, glm: 13.1, 'glm-flash': 8, luna: 13.4, grok: 11.9, 'or-glm': 0, 'or-glm-flash': 0, 'or-luna': 0, 'or-hydrogen': 0 });
  });
  test('terra scope is a policy value: hands_when subscription lets the pool name terra · never refuses it · the no-subscription column always refuses it', () => {
    const raw = readLlmPackRaw(join(REPO, 'graphs/policies/llm')).raw!;
    expect(lintLlmPack(raw).filter(e => /terra/u.test(e))).toEqual([]);
    const never = structuredClone(raw) as typeof raw; (never.uses.terra as Record<string, unknown>).hands_when = 'never';
    expect(lintLlmPack(never)).toContain("hands.yaml active_pool.models.terra: terra is the eln OP seat's only (uses.yaml terra.hands_when: never)");
  });
  test('protect_subscription: codex last in medium only while its pace ≥ 1.0 (no mix row)', () => {
    const plan: HandPlan = {
      tiers: { hard: [], easy: [], medium: [
        { id: 'luna', provider: 'openai-codex', model: 'gpt-6-luna', accounts: 'openai-codex', uses: { implementation: true, review: true, judge: true, chat: true } },
        { id: 'glm', provider: 'glm', model: 'glm-5.3', accounts: 'zai', uses: { implementation: true, review: false, judge: true, chat: true } },
      ] },
      fallback: ['subscription-headroom', 'credits-by-balance'], source: 'pack',
      protect: { payers: ['openai-codex'], tiers: ['medium'], unlessPaceBelow: 1 },
    };
    const o = { plan, paysBySubscription: () => true, creditsAllowed: () => false };
    expect(pickHandModel('medium', () => 0.1, { ...o, paceOf: () => 1.2 })).toMatchObject({ model: 'glm-5.3' });
    expect(pickHandModel('medium', () => 0.1, { ...o, paceOf: () => 0.4 })).toMatchObject({ model: 'gpt-6-luna' });
    // HAND-BRAIN-KEEP-SUB (대표 12-03): an unknown pace is not «burning fast» — unknown → subscription first, codex not protected
    expect(pickHandModel('medium', () => 0.1, { ...o, paceOf: () => null })).toMatchObject({ model: 'gpt-6-luna' });
  });
});

describe('llm-accounts route — accounts of one provider even out', () => {
  test('lowest pace first inside codex · a hot account demoted (layer level, says why) · no pace = the pack order', () => {
    const loaded = loadLlmAccountPack();
    const pace = { 'openai-codex:team': { pace: 1.3, state: 'hot', why: 'pace 1.3 > 1.15' }, 'openai-codex:third': { pace: 0.4, state: 'even', why: 'pace 0.4' }, 'openai-codex:default': { pace: 0.2, state: 'even', why: 'pace 0.2' } };
    const d = decideLlmAccounts({ loaded, state: null, events: [], now: new Date(T0), pace });
    expect(d.route['openai-codex']).toEqual(['default', 'third', 'team']);
    const team = d.accounts.find(a => a.id === 'openai-codex:team')!;
    expect(team.demote.value).toBe(true);
    expect(team.demote.winner!.why).toBe('mix.yaml pacing: pace 1.3 > 1.15 → demote');
    expect(decideLlmAccounts({ loaded, state: null, events: [], now: new Date(T0) }).route['openai-codex']).toEqual(['team', 'third', 'default']);
  });
});

describe('lint', () => {
  const ctx = { handModels: ['luna', 'glm', 'glm-flash', 'grok', 'or-glm', 'or-glm-flash', 'or-hydrogen', 'terra', 'or-luna', 'sol'], kinds: ['claude-hand', 'hand-tab', 'remote-hand', 'agy-hand', 'codex-hand'],
    voiceGrades: { super: ['grok', 'glm-plan', 'gemini-acp', 'glm-openrouter', 'luna-openrouter'], high: ['glm-plan', 'grok', 'gemini-acp', 'glm-openrouter', 'luna-openrouter'], base: ['luna-default', 'glm-plan', 'gemini-acp', 'glm-openrouter', 'luna-openrouter'] },
    payers: ['openai-codex', 'grok', 'zai', 'openrouter', 'claude', 'agy'], opPhases: ['NORMAL', 'ACCEL', 'SURGE', 'MAINT', 'BUDGET-TIGHT', 'RECOVERY'] };
  test('the shipped file is clean', () => { expect(lintMix(shipped, ctx)).toEqual([]); });
  test('a sum off 100 · terra in a mix · an unknown member · an unknown payer · an unknown phase', () => {
    const bad = policyOf(shippedText
      .replace('    no-subscription: { glm: 55, grok: 35, or-glm: 5, or-hydrogen: 3, or-luna: 2 }', '    no-subscription: { glm: 55, grok: 35, or-glm: 5, or-hydrogen: 3, or-luna: 2, terra: 5 }')
      .replace('    subscription:    { luna: 36, glm-flash: 36, grok: 18,', '    subscription:    { luna: 36, glm-flash: 36, sol: 18,')
      .replace('  grok: grok\n', '  grok: grokk\n')
      .replace('    no-subscription: { luna-default: 40, glm-plan: 35, gemini-acp: 15, glm-openrouter: 6, luna-openrouter: 4 }', '    no-subscription: { luna-default: 40, glm-plan: 25, gemini-acp: 15, glm-openrouter: 6, luna-openrouter: 4, nope: 10 }')
      .replace('  NORMAL: {}', '  NORMAL: {}\n  TURBO: {}'));
    const out = lintMix(bad, ctx, 'mix.yaml');
    expect(out).toContain('mix.yaml mix.hand-hard.no-subscription: weights must sum to 100 (got 105)');
    expect(out).toContain('mix.yaml mix.hand-hard.no-subscription.terra: forbidden in the no-subscription column (forbid_members.no-subscription)');
    expect(out).toContain('mix.yaml mix.hand-easy.subscription.sol: forbidden member (forbid_members.always)');
    expect(out).toContain('mix.yaml payers.grok: grokk is not a payer (openai-codex · grok · zai · openrouter · claude · agy · mixed)');
    expect(out).toContain('mix.yaml mix.loop-voice-base.no-subscription.nope: not a member of loop-voice-base (luna-default · glm-plan · gemini-acp · glm-openrouter · luna-openrouter)');
    expect(out).toContain('mix.yaml phases.TURBO: not an eln phase (NORMAL · ACCEL · SURGE · MAINT · BUDGET-TIGHT · RECOVERY)');
  });
});
