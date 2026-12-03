// HAND-BRAIN-KEEP-SUB (대표 12-03 17:5x CROWN-20261203-1750-HAND-MIX «agy 손을 좀 줄이고 codex 손을 더 이용 · codex 사용량을 거의 안 썼다»).
// 12-03 incident: after `els update-seat --in-place`, 15 hands on mbp ⊕ minih came back on paid openrouter/z-ai/glm-5.3 — the
// restart overwrote the session brain with the supply plan, and the remote supply walk had no guardian sample (→ «no-subscription»)
// and an unknown codex pace (→ codex «protected» behind OpenRouter credits). A mixed-host sim: HQ (guardian sample, pace known) ⊕
// a remote host (no sample, 3 mirrored codex accounts, codex usage read failing) ⊕ a bare host (no codex account at all).
// Expectations are independent literals (never derived from the product's constants).
import { describe, expect, test } from 'bun:test';
import { judgePhase, type PhasePolicy, type PhaseSample } from '../kit/resource-facts/llm-roles.js';
import { pickHandModel, type HandPlan, type HandPlanModel } from './model-by-difficulty.js';
import { enforceHandModelPolicy, handModelTabRowFromPane, restartHandBrain, subscriptionBrainOf } from './hand-model-enforce.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const T0 = Date.parse('2026-12-03T09:00:00.000Z');
const POL: PhasePolicy = { provider: 'openai-codex', fullAt: 'L3', sampleMaxAgeMin: 30, minHoldMin: 30, default: 'no-subscription' }; // 출처: #42236 fixture literal (roles.yaml phase · accounts cap 95 %)
const ALL = { implementation: true, review: true, judge: true, chat: true } as const;
const NO_REVIEW = { ...ALL, review: false } as const;
const m = (id: string, provider: string, model: string, accounts: string, uses: HandPlanModel['uses'] = ALL): HandPlanModel => ({ id, provider, model, accounts, uses });

// The two phase columns of a medium hand row, as literals (roles.yaml shape): subscription = codex first · none = GLM first.
const SUB_MEDIUM = [m('terra', 'openai-codex', 'gpt-6.1-terra', 'openai-codex'), m('luna', 'openai-codex', 'gpt-6-luna', 'openai-codex'),
  m('glm', 'glm', 'glm-5.3', 'zai', NO_REVIEW), m('grok', 'grok', 'grok-4.7', 'grok'), m('or-glm', 'openrouter', 'z-ai/glm-5.3', 'openrouter', NO_REVIEW)];
const NOSUB_MEDIUM = [m('glm', 'glm', 'glm-5.3', 'zai', NO_REVIEW), m('grok', 'grok', 'grok-4.7', 'grok'), m('or-glm', 'openrouter', 'z-ai/glm-5.3', 'openrouter', NO_REVIEW)];
const plan = (phase: 'subscription' | 'no-subscription'): HandPlan => ({
  tiers: { hard: [], easy: [], medium: phase === 'subscription' ? SUB_MEDIUM : NOSUB_MEDIUM },
  fallback: phase === 'subscription' ? ['subscription-headroom', 'credits-by-balance'] : ['credits-by-balance', 'subscription-headroom'],
  source: 'pack',
  protect: { payers: ['openai-codex'], tiers: ['medium'], unlessPaceBelow: 1 },
});
const paysSub = (payer: string) => payer !== 'openrouter';
const creditsOk = (payer: string) => payer === 'openrouter';

interface Host { name: string; sample: PhaseSample | null; localCodexAccounts: number | null; used: Record<string, number | null>; codexPace: number | null }
const HQ: Host = { name: 'gcp1', sample: { at: new Date(T0 - 5 * 60_000).toISOString(), levels: { 'openai-codex:team': { level: 'L0' }, 'openai-codex:third': { level: 'L0' } } },
  localCodexAccounts: 3, used: { 'openai-codex': 0.03, glm: 1.001, grok: 0.15, openrouter: 0 }, codexPace: 0.06 };
const REMOTE: Host = { name: 'mbp', sample: null, localCodexAccounts: 3, used: { 'openai-codex': null, glm: 1.001, grok: 0.15, openrouter: 0 }, codexPace: null };
const BARE: Host = { name: 'bare', sample: null, localCodexAccounts: 0, used: { 'openai-codex': null, glm: 1.001, grok: 0.15, openrouter: 0 }, codexPace: null };

const walk = (h: Host) => {
  const phase = judgePhase(POL, h.sample, T0, h.localCodexAccounts);
  const pick = pickHandModel('medium', p => h.used[p] ?? null, { plan: plan(phase.want), paysBySubscription: paysSub, creditsAllowed: creditsOk, paceOf: () => h.codexPace });
  return { phase, pick };
};

describe('mixed hosts — the medium hand walk (HAND-BRAIN-KEEP-SUB)', () => {
  test('HQ (guardian sample · codex pace 0.06) → codex terra on the subscription', () => {
    const { phase, pick } = walk(HQ);
    expect(phase.want).toBe('subscription');
    expect([pick.provider, pick.model, pick.via]).toEqual(['openai-codex', 'gpt-6.1-terra', 'subscription-headroom']);
  });
  test('remote with 3 mirrored codex accounts and no guardian sample → subscription phase → codex terra (never paid GLM)', () => {
    const { phase, pick } = walk(REMOTE);
    expect(phase).toEqual({ want: 'subscription', why: 'no guardian level sample — 3 local openai-codex account(s) usable (mirror counts) — subscription first' });
    expect([pick.provider, pick.model, pick.via]).toEqual(['openai-codex', 'gpt-6.1-terra', 'subscription-headroom']);
    expect(pick.note).toBe('budget: openai-codex pace unknown — not protected → openai-codex/gpt-6.1-terra (subscription — usage unknown)');
  });
  test('bare host (no codex account) keeps «no subscription» — the paid pick names the subscription the order skipped', () => {
    const { phase, pick } = walk(BARE);
    expect(phase).toEqual({ want: 'no-subscription', why: 'no guardian level sample' });
    expect([pick.provider, pick.model, pick.via]).toEqual(['openrouter', 'z-ai/glm-5.3', 'credits-by-balance']);
    expect(pick.note).toBe('budget:  → openrouter/z-ai/glm-5.3 (paid credits — grok/grok-4.7 has subscription room but the fallback order (credits-by-balance → subscription-headroom) puts credits first)');
  });
  test('a sample naming no codex account falls back to the host accounts the same way', () => {
    const s: PhaseSample = { at: new Date(T0).toISOString(), levels: { 'grok:default': { level: 'L0' } } };
    expect(judgePhase(POL, s, T0, 2)).toEqual({ want: 'subscription', why: 'no openai-codex account in the sample — 2 local openai-codex account(s) usable (mirror counts) — subscription first' });
    expect(judgePhase(POL, s, T0, 0).want).toBe('no-subscription');
    expect(judgePhase(POL, s, T0, null).want).toBe('no-subscription');
  });
  test('a fresh sample with every codex account full stays no-subscription even with local accounts (confirmed exhaustion)', () => {
    const s: PhaseSample = { at: new Date(T0).toISOString(), levels: { 'openai-codex:team': { level: 'L3' }, 'openai-codex:third': { level: 'L3' } } };
    expect(judgePhase(POL, s, T0, 3).want).toBe('no-subscription');
  });
});

describe('protection never puts a subscription behind paid credits (d)', () => {
  const p: HandPlan = {
    tiers: { hard: [], easy: [], medium: [m('glm', 'glm', 'glm-5.3', 'zai', NO_REVIEW), m('or-glm', 'openrouter', 'z-ai/glm-5.3', 'openrouter', NO_REVIEW), m('luna', 'openai-codex', 'gpt-6-luna', 'openai-codex')] },
    fallback: ['subscription-headroom', 'credits-by-balance'], source: 'pack',
    protect: { payers: ['openai-codex'], tiers: ['medium'], unlessPaceBelow: 1 },
  };
  test('codex protected (pace 1.4) and GLM full → codex luna on its subscription before OpenRouter credits', () => {
    const got = pickHandModel('medium', q => ({ glm: 1, openrouter: 0, 'openai-codex': 0.2 } as Record<string, number>)[q] ?? null, { plan: p, paysBySubscription: paysSub, creditsAllowed: creditsOk, paceOf: () => 1.4 });
    expect([got.provider, got.model, got.via]).toEqual(['openai-codex', 'gpt-6-luna', 'subscription-headroom']);
  });
  test('codex itself full → OpenRouter credits, said as «no subscription headroom»', () => {
    const got = pickHandModel('medium', q => ({ glm: 1, openrouter: 0, 'openai-codex': 0.99 } as Record<string, number>)[q] ?? null, { plan: p, paysBySubscription: paysSub, creditsAllowed: creditsOk, paceOf: () => 1.4 });
    expect([got.provider, got.model, got.via]).toEqual(['openrouter', 'z-ai/glm-5.3', 'credits-by-balance']);
    expect(got.note).toBe('budget: glm at 100% (cap 95%) · openai-codex at 99% (cap 95%) → openrouter/z-ai/glm-5.3 (paid credits — openai-codex protected)');
  });
});

describe('restart keeps a usable subscription brain (a)', () => {
  const supply = { provider: 'openrouter', model: 'z-ai/glm-5.3' };
  test('brain kinds', () => {
    expect(subscriptionBrainOf({ provider: 'openai-codex', model: 'gpt-6.1-terra' })).toBe('codex');
    expect(subscriptionBrainOf({ provider: 'auto', model: 'claude:claude-sonnet-5-5' })).toBe('acp-claude');
    expect(subscriptionBrainOf({ provider: 'auto', model: 'agy:gemini-4-carbon-high' })).toBe('acp-agy');
    expect(subscriptionBrainOf({ provider: 'openrouter', model: 'z-ai/glm-5.3' })).toBe(null);
    expect(subscriptionBrainOf({ provider: 'zhipu', model: 'glm-5.3' })).toBe(null);
    expect(subscriptionBrainOf(undefined)).toBe(null);
  });
  test('codex brain under the cap (or unknown) is kept · over the cap the supply plan fills', () => {
    const codex = { provider: 'openai-codex', model: 'gpt-6.1-terra' };
    expect(restartHandBrain({ session: codex, supply, usedShare: () => 0.1, cap: 0.95 })).toMatchObject({ provider: codex, kept: true }); // 출처: #42236 fixture literal (roles.yaml phase · accounts cap 95 %)
    expect(restartHandBrain({ session: codex, supply, usedShare: () => null, cap: 0.95 })).toMatchObject({ provider: codex, kept: true }); // 출처: #42236 fixture literal (roles.yaml phase · accounts cap 95 %)
    expect(restartHandBrain({ session: codex, supply, usedShare: () => 0.97, cap: 0.95 })).toMatchObject({ provider: supply, kept: false }); // 출처: #42236 fixture literal (roles.yaml phase · accounts cap 95 %)
  });
  test('ACP claude brain is kept · a paid brain takes the supply plan · no supply keeps the session', () => {
    const acp = { provider: 'auto', model: 'claude:claude-sonnet-5-5' };
    expect(restartHandBrain({ session: acp, supply, usedShare: () => 0.99 })).toMatchObject({ provider: acp, kept: true });
    const paid = { provider: 'openrouter', model: 'z-ai/glm-5.3' };
    const codexSupply = { provider: 'openai-codex', model: 'gpt-6-luna' };
    expect(restartHandBrain({ session: paid, supply: codexSupply })).toMatchObject({ provider: codexSupply, kept: false });
    expect(restartHandBrain({ session: paid, supply: null })).toMatchObject({ provider: paid, kept: true });
  });
});

describe('HQ sweep reads remote panes by their own report (c)', () => {
  test('remote pane without a reported model is a card — never «ok» from the HQ directive', () => {
    const root = mkdtempSync(join(tmpdir(), 'hand-brain-keep-sub-'));
    try {
      const remote = handModelTabRowFromPane({ seat: 'HAND-08', kind: 'eln', state: 'idle', host: 'mbp', reach: 'up' }, root, { readDirective: () => ({ seat: 'HAND-08', cell: 'C', tier: 'medium', provider: 'openai-codex', model: 'gpt-6.1-terra', score: 0, reasons: [], by: 't', at: '2026-12-03T00:00:00.000Z' }) });
      expect(remote).toEqual({ seat: 'HAND-08', runtime: 'eln', model: '', host: 'mbp' });
      const reported = handModelTabRowFromPane({ seat: 'HAND-09', kind: 'eln', state: 'idle', host: 'mbp', reach: 'up', model: 'z-ai/glm-5.3' }, root);
      const local = handModelTabRowFromPane({ seat: 'HAND-01', kind: 'eln', state: 'idle', model: 'gpt-6.1-terra' }, root);
      const pick = (() => ({ tier: 'medium', provider: 'openai-codex', model: 'gpt-6.1-terra', via: 'subscription-headroom' })) as unknown as typeof pickHandModel;
      const out = enforceHandModelPolicy([remote!, reported!, local!], { root, usedShare: () => null, claudeLaunchModel: 'opus', opSeat: 'OP', now: new Date(T0), dry: true, pick });
      expect(out.verdicts.map(v => [v.seat, v.kind, v.kind === 'card' ? v.why : '-'])).toEqual([
        ['HAND-08', 'card', 'remote-unobserved'],
        ['HAND-09', 'card', 'remote'],
        ['HAND-01', 'ok', '-'],
      ]);
      expect(out.receipts).toEqual([]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
