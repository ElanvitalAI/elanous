/**
 * SIM — MODEL-BY-DIFFICULTY (CEO 11-27 07:3x: 12 of 19 hands on the default GLM, 7 on terra, whatever the cell). Seeds 1–5 draw
 * cells from tonight's shapes (hot files · security-4 · RED/tsc ids · docs/tests · prior attempts) and a codex window
 * between 50% and 99% used. Expect: the tier follows the facts (literal table), an account over 95% steps down with a
 * note (never a stall), the directive is written on assign and the SAME session switches provider/model at its next turn
 * (no relaunch) — once per directive, and back when the next cell is easy.
 */
import { GLM_MODEL, GLM_OPENROUTER_MODEL } from '../kit/resource-facts/glm-model.js';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getSessionProvider, setSessionProvider } from '../tui-client/session-provider.js';
import type { ChecklistItem } from '../release-loop/checklist.js';
import { applySeatModelDirective, cellDifficulty, directiveFor, directiveLine, handPlan, pickHandModel as pickPolicyModel, type DifficultyTier, type HandFallbackStep, type HandPlan, readSeatModelDirective, usedShareFromSnapshot, writeSeatModelDirective } from './model-by-difficulty.js';
import { seatAssign, type SeatAssignDeps } from './seat-assign.js';

import { resetLlmAccountPackCache } from '../kit/resource-facts/llm-accounts.js';
import { resetLlmDecisionCache } from '../kit/resource-facts/llm-decide.js';
import { llmAccountsViewYaml } from '../kit/resource-facts/llm-pack.js';
import { parse } from 'yaml';

// #41450 moved live tier order into a phase-dependent policy. Exercise routing with an explicit
// plan, and check the shipped plan against its declaration separately below.
const model = (provider: string, model: string, accounts = provider) => ({
  provider, model, accounts, uses: { implementation: true, review: !model.includes('glm'), judge: true, chat: true },
});
const terra = model('openai-codex', 'gpt-6.1-terra');
const luna = model('openai-codex', 'gpt-6-luna');
const glm = model('glm', GLM_MODEL, 'zai');
const flash = model('glm', 'glm-5.3-flash', 'zai');
const orGlm = model('openrouter', `z-ai/${GLM_MODEL}`);
const orFlash = model('openrouter', 'z-ai/glm-5.3-flash');
const fixturePlan: HandPlan = {
  source: 'pack', fallback: ['subscription-headroom', 'credits-by-balance'],
  protect: { payers: ['openai-codex'], tiers: ['easy', 'medium'] },
  tiers: { hard: [terra, glm, luna, orGlm], medium: [glm, orGlm, luna, terra], easy: [flash, orFlash, glm, orGlm] },
};
const pickHandModel: typeof pickPolicyModel = (tier, share, options = {}) =>
  pickPolicyModel(tier, share, { plan: fixturePlan, ...options });

const root = mkdtempSync(join(tmpdir(), 'model-by-difficulty-'));
// Hermetic pack: the repo pack, no live overlay, an empty ledger (the host's ~/.elanous never decides a test).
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
function rng(seed: number): () => number { let a = seed; return () => { a = (a * 1103515245 + 12345) % 2147483648; return a / 2147483648; }; }

describe('difficulty from facts — literal table', () => {
  test.each([
    ['ELS-ATTACH-FIX', ['src/attach/attach-app.ts', 'src/els/server.ts'], 0, 'hard'],
    ['TUI-ENTRY-X', ['src/tui/entry.ts'], 1, 'hard'],
    ['MAIN-RED-SIM-CATALOG', ['src/sim/a.test.ts'], 0, 'medium'],
    ['AUTH-TOKEN-ROTATE', ['src/oauth/codex-account-store.ts'], 0, 'medium'],
    ['WIDE-REFACTOR', ['a.ts', 'b.ts', 'c.ts', 'd.ts', 'e.ts', 'f.ts'], 0, 'medium'],
    ['DOCS-UMBRELLA-SYNC', ['docs/handbook/OPERATIONS.md', 'docs/x.md'], 0, 'easy'],
    ['COPY-EN-SWEEP', ['src/els/copy.ts'], 0, 'easy'],
    ['TEST-ONLY', ['src/x/a.test.ts', 'src/x/b.test.ts', 'src/x/c.test.ts'], 0, 'easy'],
  ] as const)('%s → %s', (cellId, paths, prior, tier) => {
    expect(cellDifficulty({ cellId, paths: [...paths], priorAttempts: prior }).tier).toBe(tier);
  });
});

describe('SIM model routing — seeds 1–5', () => {
  for (const seed of [1, 2, 3, 4, 5]) {
    test(`seed ${seed}: tier by facts · budget step-down with a note · the same session switches at its next turn`, async () => {
      const r = rng(seed);
      const used = 0.5 + r() * 0.49;
      const share = (p: string) => (p === 'openai-codex' ? used : null);
      // HAND-MODEL-MIX (대표 11-30): easy = glm flash · medium = glm (codex never first) · hard = terra, over 95% → glm with a note.
      // The tier stays the cell's difficulty whatever model the budget picks.
      for (const tier of ['hard', 'medium', 'easy'] as const) {
        const m = pickHandModel(tier, share);
        expect(m.tier).toBe(tier);
        if (tier === 'easy') expect([m.provider, m.model, m.note]).toEqual(['glm', 'glm-5.3-flash', 'budget: glm/glm-5.3-flash (subscription — usage unknown)']);
        if (tier === 'medium') expect([m.provider, m.model, m.note]).toEqual(['glm', GLM_MODEL, `budget: glm/${GLM_MODEL} (subscription — usage unknown)`]);
        if (tier === 'hard' && used >= 0.95) { expect(m.model).toBe(GLM_MODEL); expect(m.note).toContain('budget: openai-codex at'); }
        if (tier === 'hard' && used < 0.95) expect(m.model).toBe('gpt-6.1-terra');
      }
      // seatAssign writes the directive and puts the tier in the mail
      const seat = `TC-H-CX-${seed}`;
      const hard: ChecklistItem = { id: `ELS-ATTACH-${seed}`, title: `대상 경로: src/attach/attach-app.ts · src/els/server.ts`, status: 'yellow', priority: 'P0', updatedAt: '2026-11-26T10:00:00.000Z', updatedBy: 'OP' } as ChecklistItem;
      const easy: ChecklistItem = { id: `DOCS-${seed}`, title: `대상 경로: docs/handbook/OPERATIONS.md`, status: 'yellow', priority: 'P1', updatedAt: '2026-11-26T10:00:00.000Z', updatedBy: 'OP' } as ChecklistItem;
      const items = new Map([[hard.id, hard], [easy.id, easy]]);
      let now = Date.parse('2026-11-27T07:40:00.000Z');
      const posted: string[] = [];
      const deps: SeatAssignDeps = {
        now: () => new Date(now), coordinators: () => ({ hq: 'OP', spaces: ['TC'] }), federationSeats: () => new Set(['OP', 'TC', seat]),
        findCell: (id) => (items.has(id) ? { version: '0.3.38', item: items.get(id)! } : undefined), writers: () => [],
        assign: () => ({ from: null, outcome: 'assigned' }), post: (mail) => { posted.push(mail.body); return { id: posted.length }; },
        wake: async () => ({ result: 'injected' }), pool: () => ({ hosts: ['minim5'], scope: 'x', source: 'code-default' }),
        modelFor: (s, item, paths) => { const d = directiveFor({ seat: s, cell: item.id, facts: { cellId: item.id, paths }, usedShare: share, pick: { plan: fixturePlan }, by: 'seat-assign', now: new Date(now) }); writeSeatModelDirective(root, d!); return { line: directiveLine(d!), tier: d!.tier }; },
      };
      const sessionId = `sess-${seed}`;
      const sel = (id: string, x: { provider: string; model: string }) => setSessionProvider(id, x as Parameters<typeof setSessionProvider>[1]);
      setSessionProvider(sessionId, { provider: 'glm', model: GLM_MODEL }); // the hand started on glm
      expect((await seatAssign({ seat, cellId: hard.id, actor: 'OP' }, deps)).ok).toBe(true);
      const want = used >= 0.95 ? GLM_MODEL : 'gpt-6.1-terra';
      expect(posted[0]).toContain(`→ ${used >= 0.95 ? `glm/${GLM_MODEL}` : 'openai-codex/gpt-6.1-terra'}`);
      expect(readSeatModelDirective(root, seat)?.cell).toBe(hard.id);
      // the hand's next turn: the same session switches (no relaunch), once
      const first = applySeatModelDirective({ root, seat, sessionId, lastAppliedAt: null, select: sel });
      expect(first?.model).toBe(want);
      expect(getSessionProvider(sessionId)?.model).toBe(want);
      expect(applySeatModelDirective({ root, seat, sessionId, lastAppliedAt: first!.at, select: sel })).toBe(null);
      // next cell is docs → glm flash on the same session
      now += 60_000;
      expect((await seatAssign({ seat, cellId: easy.id, actor: 'OP' }, deps)).ok).toBe(true);
      const second = applySeatModelDirective({ root, seat, sessionId, lastAppliedAt: first!.at, select: sel });
      expect(second?.tier).toBe('easy');
      expect(getSessionProvider(sessionId)).toEqual({ provider: 'glm', model: 'glm-5.3-flash' });
    });
  }
});

// GLM-QUOTA (11-27 · status line «glm 5h 0% · week 100% ⚠») ⊕ FALLBACK-SUBSCRIPTION-FIRST (대표 11-28 12:3x) ⊕ HAND-MODEL-MIX
// #43699 subscriptions are tried before paid credits, including protected codex.
// The controlled medium plan tries GLM, then codex subscription, then OpenRouter credits.
// The easy plan has no codex route; an exhausted GLM subscription moves to OpenRouter.
describe('easy tier under the Z.ai glm quota', () => {
  const snap = (zaiWeek: number, orLeft: number | null, orStatus = 'ok', codex: [number, number] = [76, 57]) => ({ ts: 1, accounts: [
    { provider: 'codex', account: 'team', usedPercent: codex[0], status: 'ok' }, { provider: 'codex', account: 'third', usedPercent: codex[1], status: 'ok' },
    { provider: 'codex', account: 'default', usedPercent: null, status: 'error' },
    ...(orLeft === null ? [] : [{ provider: 'openrouter', account: 'credits', usedPercent: null, leftUsd: orLeft, status: orStatus }]),
    { provider: 'zai', account: '5h', usedPercent: 0, status: 'ok' }, { provider: 'zai', account: 'week', usedPercent: zaiWeek, status: 'ok' },
  ] });
  test('snapshot reads: codex = best account · glm = fullest window · openrouter = balance gone → 1', () => {
    expect(usedShareFromSnapshot(snap(100, 895), 'openai-codex')).toBe(0.57);
    expect(usedShareFromSnapshot(snap(100, 895), 'glm')).toBe(1);
    expect(usedShareFromSnapshot(snap(100, 895), 'openrouter')).toBe(0);
    expect(usedShareFromSnapshot(snap(100, 0), 'openrouter')).toBe(1);
    expect(usedShareFromSnapshot(snap(100, 5, 'error'), 'openrouter')).toBe(1);
    expect(usedShareFromSnapshot(null, 'glm')).toBe(null);
  });
  const noCodexCredits = { creditsAllowed: (payer: string) => payer === 'openrouter' };
  test.each([
    ['medium', 40, 895, [76, 57], 'glm', GLM_MODEL, undefined],
    ['medium', 100, 895, [76, 57], 'openai-codex', 'gpt-6-luna', 'budget: glm at 100% (cap 95%) → openai-codex/gpt-6-luna (subscription headroom)'],
    ['medium', 100, 0, [76, 57], 'openai-codex', 'gpt-6-luna', 'budget: glm at 100% (cap 95%) → openai-codex/gpt-6-luna (subscription headroom)'],
    ['medium', 100, 895, [99, 98], 'openrouter', `z-ai/${GLM_MODEL}`, `budget: glm at 100% (cap 95%) · openai-codex at 98% (cap 95%) → ${GLM_OPENROUTER_MODEL} (paid credits — openai-codex protected)`],
    ['hard', 100, 895, [76, 57], 'openai-codex', 'gpt-6.1-terra', undefined],
    ['easy', 40, 895, [76, 57], 'glm', 'glm-5.3-flash', undefined],
    ['easy', 100, 895, [76, 57], 'openrouter', 'z-ai/glm-5.3-flash', 'budget: glm at 100% (cap 95%) → openrouter/z-ai/glm-5.3-flash (paid credits — no subscription headroom)'],
  ] as const)('%s · glm week %d%% · OR $%d · codex %j → %s/%s', (tier, week, left, codex, provider, model, note) => {
    const s = snap(week, left, 'ok', [...codex]);
    const m = pickHandModel(tier, (p) => usedShareFromSnapshot(s, p), noCodexCredits);
    expect([m.provider, m.model]).toEqual([provider, model]);
    expect(m.note).toBe(note);
    if (m.none) throw new Error('expected a model');
    expect(directiveLine({ ...m, reasons: ['docs/tests only'] })).toBe(`model: ${m.tier} → ${provider}/${model} (docs/tests only)${note ? ` · ${note}` : ''} — your tab switches at its next turn`);
  });
  // Terra #40656 r1 ④: every candidate refused → an explicit «none» (no directive) — never the list's last paid model as a bypass
  test('every account over cap and OpenRouter balance gone → none · no paid bypass · no directive', () => {
    const m = pickHandModel('easy', () => 1, noCodexCredits);
    expect([m.none, m.provider, m.model]).toEqual([true, undefined, undefined]);
    expect(m.note).toBe('budget: no candidate (glm at 100% (cap 95%) · openrouter at 100% (cap 95%)) — no paid bypass · no directive');
    for (const tier of ['hard', 'medium'] as const) expect(pickHandModel(tier, () => 1, noCodexCredits).none).toBe(true);
    expect(directiveFor({ seat: 'S', cell: 'C', facts: { cellId: 'C', paths: ['docs/a.md'] }, usedShare: () => 1, by: 't', now: new Date(0), pick: { plan: fixturePlan, ...noCodexCredits } })).toBe(null);
  });
  // Terra #40656 r1 ⑤: a tier whose every model is forbidden for the use → none — never the forbidden first model
  test('only GLM in the plan · review → none (GLM never returned)', () => {
    const glmOnly = { ...fixturePlan, tiers: { hard: [flash, orFlash], medium: [flash, orFlash], easy: [flash, orFlash] } };
    const m = pickHandModel('easy', () => 0, { use: 'review', plan: glmOnly, ...noCodexCredits });
    expect([m.none, m.model]).toEqual([true, undefined]);
    expect(m.note).toBe('budget: no model of easy may serve review (glm/glm-5.3-flash never for review · openrouter/z-ai/glm-5.3-flash never for review) — no directive');
  });
  test('unknown usage is said as unknown, never as headroom', () => {
    const m = pickHandModel('medium', () => null, noCodexCredits);
    expect([m.provider, m.model, m.via, m.note]).toEqual(['glm', GLM_MODEL, 'subscription-headroom', `budget: glm/${GLM_MODEL} (subscription — usage unknown)`]);
    const n = pickHandModel('hard', (p) => (p === 'openai-codex' ? 1 : null), noCodexCredits);
    expect(n.note).toBe(`budget: openai-codex at 100% (cap 95%) → glm/${GLM_MODEL} (subscription — usage unknown)`);
    const o = pickHandModel('medium', (p) => (p === 'glm' ? 1 : null), noCodexCredits);
    expect([o.provider, o.model, o.note]).toEqual(['openai-codex', 'gpt-6-luna', 'budget: glm at 100% (cap 95%) → openai-codex/gpt-6-luna (subscription — usage unknown)']);
  });
  test('the plan comes from the pack (hand_models) — tiers and fallback steps are YAML', () => {
    const declared = parse(readFileSync(process.env.LLM_ACCOUNT_POLICY_PACK!, 'utf8')) as {
      hand_models: { tiers: Record<string, string[]>; models: Record<string, { provider: string; model: string; accounts?: string; uses?: { review?: boolean } }>;
        fallback: HandFallbackStep[]; protect_subscription: { payers: string[]; tiers: DifficultyTier[]; unless_pace_below?: number } };
    };
    const plan = handPlan();
    expect(plan.source).toBe('pack');
    expect(plan.fallback).toEqual(declared.hand_models.fallback);
    expect(plan.protect).toEqual({ payers: declared.hand_models.protect_subscription.payers,
      tiers: declared.hand_models.protect_subscription.tiers, unlessPaceBelow: declared.hand_models.protect_subscription.unless_pace_below });
    for (const tier of ['hard', 'medium', 'easy'] as const) {
      expect(plan.tiers[tier].map(row => row.id)).toEqual(declared.hand_models.tiers[tier]);
      for (const row of plan.tiers[tier]) {
        const source = declared.hand_models.models[row.id!];
        expect([row.provider, row.model, row.accounts, row.uses.review]).toEqual(
          [source.provider, source.model, source.accounts ?? source.provider, source.uses?.review ?? true]);
      }
    }
  });
  test('review never runs GLM (zai or OpenRouter) — whatever the budget', () => {
    for (const tier of ['hard', 'medium', 'easy'] as const) {
      const m = pickHandModel(tier, (p) => (p === 'openai-codex' ? 1 : 0), { use: 'review', ...noCodexCredits });
      expect((m.model ?? '').includes('glm')).toBe(false);
    }
  });
  // HAND-MODEL-MIX ⑤ (대표 «GLM 리뷰 금지»): every GLM row of the shipped pack (flash included) says review false, and with every
  // budget open the controlled plan picks codex or nothing — never GLM on either payer.
  test('shipped GLM rows forbid review · the controlled plan picks codex or none', () => {
    const rows = (['hard', 'medium', 'easy'] as const).flatMap(t => handPlan().tiers[t]).filter(m => m.model.includes('glm'));
    expect([...new Set(rows.map(m => `${m.provider}/${m.model} review=${m.uses.review}`))].sort()).toEqual([
      `glm/${GLM_MODEL} review=false`, 'glm/glm-5.3-flash review=false', `${GLM_OPENROUTER_MODEL} review=false`, 'openrouter/z-ai/glm-5.3-flash review=false'].sort());
    const picks = (['hard', 'medium', 'easy'] as const).map(t => pickHandModel(t, () => 0, { use: 'review', creditsAllowed: () => true }));
    expect(picks.map(m => (m.none ? 'none' : `${m.provider}/${m.model}`))).toEqual(['openai-codex/gpt-6.1-terra', 'openai-codex/gpt-6-luna', 'none']);
  });
  test('shipped handPlan never gives a review to GLM — open budget and codex-only subscription', () => {
    const shipped = handPlan();
    expect(shipped.source).toBe('pack');
    const assertNonGlmOrNone = (m: ReturnType<typeof pickPolicyModel>) => {
      if (m.none) {
        expect(m.note.trim().length).toBeGreaterThan(0);
      } else {
        expect(m.model.toLowerCase().includes('glm')).toBe(false);
      }
    };
    for (const tier of ['hard', 'medium', 'easy'] as const) {
      const open = pickPolicyModel(tier, () => 0, { use: 'review', plan: shipped });
      assertNonGlmOrNone(open);
      if (tier === 'hard') {
        expect(open.none).toBeUndefined();
        expect(Boolean(open.model)).toBe(true);
      }
      const codexOnly = pickPolicyModel(tier, (p) => (p === 'openai-codex' ? 0 : 1), { use: 'review', plan: shipped });
      assertNonGlmOrNone(codexOnly);
    }
  });
  test('shipped handPlan() never picks GLM for review · hard gets a model when budget is open', () => {
    const plan = handPlan();
    expect(plan.source).toBe('pack');
    const assertNonGlmOrReasonedNone = (m: ReturnType<typeof pickPolicyModel>) => {
      if (m.none) {
        expect(m.note.trim().length).toBeGreaterThan(0);
      } else {
        expect(m.provider).not.toBe('glm');
        expect(m.model.toLowerCase()).not.toContain('glm');
      }
    };
    for (const tier of ['hard', 'medium', 'easy'] as const) {
      const open = pickPolicyModel(tier, () => 0, { plan, use: 'review', creditsAllowed: () => true });
      assertNonGlmOrReasonedNone(open);
      if (tier === 'hard') {
        expect(open.none).toBeUndefined();
        expect(open.model).toBeTruthy();
      }
      const nonCodexFullOpenCredits = pickPolicyModel(tier, (p) => (p === 'openai-codex' ? 0 : 1), { plan, use: 'review', creditsAllowed: () => true });
      assertNonGlmOrReasonedNone(nonCodexFullOpenCredits);
      const nonCodexFullNoCredits = pickPolicyModel(tier, (p) => (p === 'openai-codex' ? 0 : 1), { plan, use: 'review', creditsAllowed: () => false });
      assertNonGlmOrReasonedNone(nonCodexFullNoCredits);
    }
  });
});
