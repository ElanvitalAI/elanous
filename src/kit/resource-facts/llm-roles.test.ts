// ROLE-MODEL-TIERS-MIX ⊕ LLM-POLICY-PHASE-HAND-ORDER (0.4.3 P0 · 대표 12-01 18:0x «역할별 모델 등급 · 믹스» → «일단 시작» · 18:1x
// «최상이면 codex sol · 조율자 자리는 terra»). Literal expectations (OPS-RULES 11 — aliases, never the product's constants):
// the shipped roles.yaml places every actor · the phase judge ⊕ hold · a synthetic phase change (codex subscription back →
// coordinator · hand · review models change · one announcement) · lint refusals.
import { expect, test } from 'bun:test';
import { join, resolve } from 'node:path';
import { parseAuthoringPolicy } from '../authoring-llm/index.js';
import { lintPack, type HandModelPlan } from './llm-accounts.js';
import { composeAuthoring, composeLlmAccounts, composeLoopVoice, composeReviewMix, readLlmPackRaw, type LlmPackRaw } from './llm-pack.js';
import { lintLlmPack, llmPolicyShowLines, useSteps } from './llm-pack-lint.js';
import { derivedImplementFallback, holdPhase, judgePhase, liveRoleActors, modelForIn, phasePolicyOf, runPhase, type PhaseHeld, type PhaseSample, type SubscriptionPhase } from './llm-roles.js';
import { pickHandModel, type HandPlan } from '../../seat/model-by-difficulty.js';

const PACK = join(resolve(import.meta.dir, '../../..'), 'graphs', 'policies', 'llm');
const shipped = (): LlmPackRaw => { const r = readLlmPackRaw(PACK); expect(r.errors).toEqual([]); return r.raw!; };
const clone = (): LlmPackRaw => structuredClone(shipped()) as LlmPackRaw;
const roles = (p: LlmPackRaw) => p.roles as { tiers: Record<string, Record<string, { order: string[]; mix?: Record<string, number>; fallback?: string[] }>>; roles: { match: Record<string, unknown>; tier: string }[] };
const legacyOp = (): LlmPackRaw => {
  const p = clone();
  roles(p).roles.unshift({ match: { address: 'OP' }, tier: 'top' });
  const apex = roles(p).roles.find(row => row.tier === 'brain-apex')!;
  apex.match.address = ['COS', 'GUARDIAN'];
  return p;
};
const aliases = (p: LlmPackRaw, who: { address: string } | { use: string }, phase: SubscriptionPhase) => {
  const m = modelForIn(p, who, phase);
  return m ? [...m.order.map(x => x.alias), ...(m.fallback.length ? ['|', ...m.fallback.map(x => x.alias)] : [])] : null;
};
const T0 = Date.parse('2026-12-01T18:00:00+09:00');
const min = (n: number) => n * 60_000;
const sample = (atMs: number, levels: Record<string, string>): PhaseSample => ({ at: new Date(atMs).toISOString(), levels: Object.fromEntries(Object.entries(levels).map(([k, l]) => [k, { level: l }])) });

test('shipped roles.yaml: lint clean with every live actor · the CEO table, both phases', () => {
  const p = shipped();
  const actors = liveRoleActors();
  expect(['OP', 'TC', 'UX', 'MK', 'GUARDIAN', 'COS', 'MEMORY-STEWARD'].every(x => actors.some(a => a.address === x))).toBe(true);
  expect(lintLlmPack(p, { actors, requireRoles: true })).toEqual([]);
  // apex = one chain for OP · COS · GUARDIAN · TC (TC-APEX-TIER · CEO 12-09 17:0x «TC 에 수호자급») — the chain itself is uses.yaml
  // loop-voice grades.apex (one source · never copied here): the four actors read the same aliases in both phases.
  for (const ph of ['subscription', 'no-subscription'] as const) {
    const apex = aliases(p, { address: 'OP' }, ph);
    expect(Boolean(apex?.length)).toBe(true);
    for (const a of ['COS', 'GUARDIAN', 'TC']) expect(aliases(p, { address: a }, ph)).toEqual(apex);
  }
  // coordinator seats = terra / OpenRouter neon — UX · MK (TC moved to apex)
  for (const a of ['UX', 'MK']) {
    expect(aliases(p, { address: a }, 'subscription')).toEqual(['terra']);
    expect(aliases(p, { address: a }, 'no-subscription')).toEqual(['gemini-acp', '|', 'grok', 'or-glm', 'or-hydrogen']);   // LLM-HYDROGEN-SUB-FIRST: agy Hydrogen first
  }
  // high / base loops come from the loop-voice grades (uses.yaml — one source): every actor of a tier reads that tier's one chain.
  // (The literal chains this test pinned went stale with the voice-grade edits — the tier membership is what roles.yaml owns.)
  for (const ph of ['subscription', 'no-subscription'] as const) {
    const high = aliases(p, { address: 'TRAIN-MANAGER' }, ph);
    expect(Boolean(high?.length)).toBe(true);
    for (const a of ['DSP', 'RUN-DOCTOR', 'JUDGE-BUTLER', 'FED-AUDITOR', 'BOTTLENECK-DOCTOR']) expect(aliases(p, { address: a }, ph)).toEqual(high);
    const base = aliases(p, { address: 'ADMIN' }, ph);
    expect(Boolean(base?.length)).toBe(true);
    expect(aliases(p, { address: 'MEMORY-STEWARD' }, ph)).toEqual(base);
  }
  // hands · review · author
  expect(aliases(p, { use: 'hand-hard' }, 'subscription')).toEqual(['terra', 'agy', '|', 'luna', 'glm', 'grok', 'or-glm', 'or-luna', 'or-hydrogen'])   // CLAUDE-OFF-PAID-CREDITS 12-13;
  expect(aliases(p, { use: 'hand-medium' }, 'no-subscription')).toEqual(['glm', 'glm-flash', '|', 'grok', 'or-glm', 'or-glm-flash', 'or-luna', 'or-haiku', 'or-hydrogen']);
  expect(modelForIn(p, { use: 'hand-medium' }, 'no-subscription')!.mix).toEqual({ glm: 50, 'glm-flash': 50 });
  // LLM-HYDROGEN-SUB-FIRST (대표 12-07 13:1x «GLM·glm-flash 리뷰·저작 금지 유지»): the OpenRouter GLM stage never reaches review / author
  for (const u of ['review', 'author'] as const) for (const ph of ['subscription', 'no-subscription'] as const) {
    const m = modelForIn(p, { use: u }, ph)!;
    expect([...m.order, ...m.fallback].filter(x => /glm|zai|z-ai/iu.test(`${x.alias} ${x.provider} ${x.model}`)).map(x => x.alias)).toEqual([]);
  }
  expect(modelForIn(p, { use: 'review' }, 'no-subscription')!.mix).toEqual({ 'claude-acp': 34, 'gemini-acp': 33, 'agy-claude': 33 });   // REVIEW-MIX-DROP-GROK 12-18 지시   // CLAUDE-OFF-PAID-CREDITS 12-13: agy alone ⇢ grok
  expect(modelForIn(p, { use: 'review' }, 'subscription')!.mix).toEqual({ terra: 25, 'claude-acp': 25, 'gemini-acp': 25, 'agy-claude': 25 });   // REVIEW-MIX-DROP-GROK 12-18 지시 ·   // REVIEW-SUPPLY-ADAPTIVE 12-17 (allowed set ⊕ base) ·   // CLAUDE-OFF-PAID-CREDITS 12-13 (CEO 14:0x · claude-acp 0)
  expect(aliases(p, { use: 'review' }, 'subscription')).toEqual(['terra', 'claude-acp', 'gemini-acp', 'agy-claude']);
  // author (CEO 12-01 18:3x «저작은 codex 가 있으면 sol 로, 없으면 acp claude opus 로 · acp 채널»)
  expect(aliases(p, { use: 'author' }, 'subscription')).toEqual(['sol', '|', 'acp-claude-opus']);
  expect(aliases(p, { use: 'author' }, 'no-subscription')).toEqual(['acp-claude-opus']);
  expect(modelForIn(p, { use: 'author' }, 'no-subscription')!.order[0]).toMatchObject({ provider: 'claude', model: 'opus', channel: 'acp' });
  // COS (the steward-mail loop) · GUARDIAN · the TC super Elan ride the apex grade — keyed by address and by agent id
  const agents = composeLoopVoice(p).agents as Record<string, string>;
  expect([agents.cos, agents['steward-mail'], agents.guardian, agents['train-manager'], agents['memory-steward'], agents['run-doctor'], agents['tc-super-agent']]).toEqual(['apex', 'apex', 'apex', 'brain-high', 'brain-base', 'brain-high', 'apex']);
});

test('phase judge: no sample → no-subscription · stale sample = unknown → subscription first · one codex account under L3 → subscription · all at L3 → no-subscription', () => {
  const pol = phasePolicyOf(shipped());
  expect([pol.provider, pol.fullAt, pol.default]).toEqual(['openai-codex', 'L3', 'no-subscription']);
  expect(judgePhase(pol, null, T0).want).toBe('no-subscription');
  // GUARDIAN-STATE-STALE-CREDITS (12-02): a frozen «all L3» sample is not a confirmed exhaustion — subscription first
  expect(judgePhase(pol, sample(T0 - min(31), { 'openai-codex:acct-a': 'L0' }), T0)).toMatchObject({ want: 'subscription', why: 'guardian sample 31 min old (> 30) — unknown: subscription first (credits only on a confirmed exhaustion)' });
  expect(judgePhase(pol, sample(T0 - min(300), { 'openai-codex:acct-a': 'L3', 'openai-codex:acct-b': 'L3' }), T0).want).toBe('subscription');
  // the credit pace trend rows (`:credits:pace`) are credit rows — never an open subscription window
  expect(judgePhase(pol, sample(T0 - min(5), { 'openai-codex:acct-a': 'L3', 'openai-codex:acct-b': 'L3', 'openai-codex:acct-a:credits:pace': 'L0', 'openai-codex:acct-b:credits': 'L0' }), T0)).toMatchObject({ want: 'no-subscription', why: 'every openai-codex account at/above L3 (acct-a L3 · acct-b L3)' });
  expect(judgePhase(pol, sample(T0 - min(5), { 'openai-codex:acct-a': 'L3', 'openai-codex:acct-b': 'L2', 'openai-codex:acct-b:credits': 'L0' }), T0).want).toBe('subscription');
  expect(judgePhase(pol, sample(T0 - min(5), { 'openai-codex:acct-a': 'L3', 'openai-codex:acct-b': 'L3', 'openai-codex:acct-a:credits': 'L0' }), T0).want).toBe('no-subscription');
  expect(judgePhase(pol, sample(T0 - min(5), { 'openrouter:default': 'L0' }), T0)).toMatchObject({ want: 'no-subscription', why: 'no openai-codex account in the sample' });
});

test('phase hold: a flip inside min_hold_min is held · after it the phase changes', () => {
  const pol = phasePolicyOf(shipped());
  const prev: PhaseHeld = { phase: 'no-subscription', since: new Date(T0 - min(10)).toISOString(), why: 'x' };
  const held = holdPhase(prev, { want: 'subscription', why: 'acct-a L0' }, T0, pol);
  expect([held.phase, held.changed, held.held]).toEqual(['no-subscription', false, true]);
  const moved = holdPhase({ ...prev, since: new Date(T0 - min(30)).toISOString() }, { want: 'subscription', why: 'acct-a L0' }, T0, pol);
  expect([moved.phase, moved.changed, moved.since]).toEqual(['subscription', true, new Date(T0).toISOString()]);
});

test('synthetic phase change: the codex subscription comes back → coordinator · hand · review models change · one announcement', () => {
  const p = legacyOp();
  const pol = phasePolicyOf(p);
  let stored: PhaseHeld | null = { phase: 'no-subscription', since: new Date(T0 - min(120)).toISOString(), why: 'every openai-codex account at/above L3' };
  const said: string[] = [];
  const ports = (nowMs: number, s: PhaseSample | null) => ({
    now: () => nowMs, sample: () => s, readPrev: () => stored,
    writeNow: (h: PhaseHeld) => { stored = h; }, announce: (from: SubscriptionPhase | null, to: PhaseHeld) => { said.push(`${from} → ${to.phase}`); },
  });
  // still out → nothing changes, nothing said
  expect(runPhase(pol, ports(T0, sample(T0 - min(1), { 'openai-codex:acct-a': 'L3', 'openai-codex:acct-b': 'L3' }))).phase).toBe('no-subscription');
  expect(said).toEqual([]);
  // codex team resets (L0) → subscription · announced once
  const now = runPhase(pol, ports(T0 + min(5), sample(T0 + min(4), { 'openai-codex:acct-a': 'L0', 'openai-codex:acct-b': 'L3' })));
  expect([now.phase, now.changed, now.from]).toEqual(['subscription', true, 'no-subscription']);
  expect(said).toEqual(['no-subscription → subscription']);
  expect(runPhase(pol, ports(T0 + min(6), sample(T0 + min(6), { 'openai-codex:acct-a': 'L1' }))).changed).toBe(false);
  expect(said.length).toBe(1);
  // the views follow the phase
  const tiers = (ph: SubscriptionPhase) => (composeLlmAccounts(p, ph).hand_models as { tiers: Record<string, string[]> }).tiers;
  expect(tiers('no-subscription')).toEqual({ hard: ['glm', 'grok', 'or-glm', 'or-luna', 'or-hydrogen'], medium: ['glm', 'glm-flash', 'grok', 'or-glm', 'or-glm-flash', 'or-luna', 'or-haiku', 'or-hydrogen'], easy: ['glm-flash', 'glm', 'grok', 'or-glm-flash', 'or-glm', 'or-luna', 'or-haiku'] });
  expect(tiers(now.phase)).toEqual({ hard: ['terra', 'luna', 'glm', 'grok', 'or-glm', 'or-luna', 'or-hydrogen'], medium: ['terra', 'luna', 'glm', 'glm-flash', 'grok', 'or-glm', 'or-glm-flash', 'or-luna', 'or-haiku', 'or-hydrogen'], easy: ['luna', 'glm-flash', 'grok', 'or-glm-flash', 'or-glm', 'or-luna', 'or-haiku'] });
  expect(composeReviewMix(p, 'no-subscription').review_mix).toEqual({ 'claude-acp': 34, 'gemini-acp': 33, 'agy-claude': 33 });
  expect(composeReviewMix(p, now.phase).review_mix).toEqual({ terra: 25, 'claude-acp': 25, 'gemini-acp': 25, 'agy-claude': 25 });   // CLAUDE-OFF-PAID-CREDITS 12-13
  expect(aliases(p, { address: 'UX' }, now.phase)).toEqual(['terra']);
  // OP-SEAT-BRAIN-CHAIN: the legacy top tier is the seat brain (claude opus → agy neon → sol), not sol alone.
  expect(aliases(p, { address: 'OP' }, now.phase)).toEqual(['claude-acp', 'agy-neon', 'sol']);
  // authoring: codex back → the role path pinned to sol (then the ACP chain) · codex out → ACP Claude opus only
  const sol = modelForIn(p, { use: 'author' }, 'subscription')!.order[0]!.model;
  const authSub = parseAuthoringPolicy(composeAuthoring(p, now.phase));
  expect([authSub.primary, authSub.codexModel === sol, authSub.fallback[0]]).toEqual(['codex', true, { acpBackend: 'claude', model: 'opus' }]);
  const authNo = parseAuthoringPolicy(composeAuthoring(p, 'no-subscription'));
  expect([authNo.primary, authNo.codexModel, authNo.fallback[0]]).toEqual(['acp', undefined, { acpBackend: 'claude', model: 'opus' }]);
  // codex out again 10 min later → held (min hold 30) · 31 min later → back to no-subscription
  expect(runPhase(pol, ports(T0 + min(15), sample(T0 + min(15), { 'openai-codex:acct-a': 'L3' }))).held).toBe(true);
  expect(runPhase(pol, ports(T0 + min(36), sample(T0 + min(36), { 'openai-codex:acct-a': 'L3' }))).phase).toBe('no-subscription');
  expect(said).toEqual(['no-subscription → subscription', 'subscription → no-subscription']);
});

test('lint refusals: eln OP not sol · an actor with no tier / two tiers · a missing phase column · GLM review / author · codex subscription without codex · a row twice', () => {
  const actors = [{ address: 'OP', kind: 'seat' }, { address: 'TC', kind: 'seat' }, { address: 'NEW-LOOP', kind: 'loop' }, { address: 'CROWN', kind: 'person' }];
  let p = legacyOp(); roles(p).tiers.top!['no-subscription'] = { order: ['terra-credits'] };
  expect(lintLlmPack(p).some(e => e.startsWith('roles.yaml roles (OP).no-subscription: eln OP is fixed to codex sol (CEO 12-01 18:1x) — got terra-credits='))).toBe(true);
  p = clone();
  expect(lintLlmPack(p, { actors })).toEqual(['roles.yaml roles: actor NEW-LOOP has no tier — exactly one']);
  roles(p).roles.push({ match: { address: 'TC' }, tier: 'loop-base' });
  expect(lintLlmPack(p, { actors })).toContain('roles.yaml roles: actor TC in 2 tiers (brain-apex · loop-base) — exactly one');
  p = clone(); delete roles(p).tiers.seat!['no-subscription'];
  expect(lintLlmPack(p)).toContain('roles.yaml tiers.seat.no-subscription: missing — every tier defines both phases (order · mix · fallback)');
  p = clone(); roles(p).tiers.author!.subscription = { order: ['or-glm'] };
  expect(lintLlmPack(p)).toContain('roles.yaml tiers.author.subscription: GLM is never an author (CEO 11-01) — or-glm');
  expect(lintLlmPack(p).some(e => e.startsWith('roles.yaml tiers (author).subscription: the author runs codex sol while codex is there (CEO 12-01 18:3x) — got or-glm='))).toBe(true);
  p = clone(); roles(p).tiers.author!['no-subscription'] = { order: ['or-hydrogen'] };
  expect(lintLlmPack(p).some(e => e.startsWith('roles.yaml tiers (author).no-subscription: the author runs Claude opus over ACP without codex (CEO 12-01 18:3x) — got or-hydrogen=openrouter/'))).toBe(true);
  p = clone(); roles(p).tiers.review!.subscription!.fallback = ['glm'];
  expect(lintLlmPack(p)).toContain('roles.yaml tiers.review.subscription: GLM is never a reviewer (CEO 11-01) — glm');
  p = clone(); roles(p).tiers.seat!['no-subscription'] = { order: ['terra'] };
  expect(lintLlmPack(p)).toContain('roles.yaml tiers.seat.no-subscription: step terra runs on the codex subscription — the no-subscription column names codex only on credits');
  p = clone(); (p.hands as Record<string, unknown>).tiers = { hard: ['grok'], medium: ['grok'], easy: ['grok'] };
  expect(lintLlmPack(p)).toContain('hands.yaml tiers: derived from roles.yaml (hand-hard · hand-medium · hand-easy) — delete it here');
  p = clone(); delete (p as { roles?: unknown }).roles;
  expect(lintLlmPack(p, { requireRoles: true })).toContain('roles.yaml: missing — the role → grade → model table (ROLE-MODEL-TIERS-MIX)');
});

function toHandPlan(hm: HandModelPlan): HandPlan {
  const list = (t: 'hard' | 'medium' | 'easy') => hm.tiers[t].map(id => hm.models[id]!).map(m => ({ provider: m.provider, model: m.model, accounts: m.accounts, uses: m.uses }));
  return { tiers: { hard: list('hard'), medium: list('medium'), easy: list('easy') }, fallback: hm.fallback, source: 'pack', protect: hm.protectSubscription };
}

test('LLM-POLICY-PHASE-HAND-ORDER: codex return switches hand order + implement walk to subscription-first; exhaustion switches back to OR-first', () => {
  const p = shipped();
  expect(lintLlmPack(p)).toEqual([]);

  // ① codex subscription returns → implement fallback switches to subscription-headroom first
  expect(derivedImplementFallback(p, 'subscription')).toEqual(['subscription-headroom', 'credits-by-balance']);
  expect(useSteps(p, 'implement', undefined, 'subscription').map(s => s.id)).toEqual(['hands', 'subscription-headroom', 'credits-by-balance']);
  const subAcc = lintPack(composeLlmAccounts(p, 'subscription'));
  expect(subAcc.errors).toEqual([]);
  const subHm = subAcc.pack!.handModels!;
  expect(subHm.fallback).toEqual(['subscription-headroom', 'credits-by-balance']);
  expect(subHm.tiers.hard[0]).toBe('terra');

  const paysSub = (payer: string) => payer !== 'openrouter';
  const creditsOk = (payer: string) => payer === 'openrouter';
  const healthy = () => 0.1;
  const subPlan = toHandPlan(subHm);

  const subHard = pickHandModel('hard', healthy, { plan: subPlan, paysBySubscription: paysSub, creditsAllowed: creditsOk });
  expect(subHard.via).toBe('subscription-headroom');
  expect(subHard.model).toBe(subHm.models.terra!.model);

  // the expected pick is derived from the live plan, never pinned (LLM-COST-DOWN #41681 moved medium · easy from grok to zai GLM
  // and the no-subscription walk to or-glm* — a policy edit, not a rule change): in a codex-protected tier the non-protected
  // models go first, then the step's rule — subscription-headroom = the first subscription-paid model · credits-by-balance = the
  // first credits-allowed model (in policy order).
  const expectedPick = (plan: HandPlan, t: 'hard' | 'medium' | 'easy', step: 'subscription-headroom' | 'credits-by-balance') => {
    const guarded = plan.protect?.tiers.includes(t) ? plan.protect.payers : [];
    const chain = plan.tiers[t].filter(m => m.uses.implementation !== false);
    const ordered = [...chain.filter(m => !guarded.includes(m.accounts)), ...chain.filter(m => guarded.includes(m.accounts))];
    const m = ordered.find(x => (step === 'subscription-headroom' ? paysSub(x.accounts) : creditsOk(x.accounts)));
    expect(m).toBeDefined();
    return m!.model;
  };
  for (const t of ['medium', 'easy'] as const) {
    expect(subPlan.protect?.tiers).toContain(t);
    expect(subPlan.protect?.payers).toContain('openai-codex');
    // a codex window burning at/over pace 1.0 → protected; HAND-BRAIN-KEEP-SUB (대표 12-03): an unknown pace is not protected.
    const got = pickHandModel(t, healthy, { plan: subPlan, paysBySubscription: paysSub, creditsAllowed: creditsOk, paceOf: () => 1.2 });
    expect(got.via).toBe('subscription-headroom');
    expect(got.provider).not.toBe('openai-codex');   // codex protection: the subscription pick in a protected tier is never codex
    expect(got.model).toBe(expectedPick(subPlan, t, 'subscription-headroom'));
    const unknownPace = pickHandModel(t, healthy, { plan: subPlan, paysBySubscription: paysSub, creditsAllowed: creditsOk, paceOf: () => null });
    expect(unknownPace.via).toBe('subscription-headroom');
    expect(unknownPace.provider).toBe(subPlan.tiers[t].find(x => x.uses.implementation !== false && paysSub(x.accounts))!.provider);
  }

  const subShow = llmPolicyShowLines(p, { dir: PACK, lint: [], nowMs: T0, phase: { phase: 'subscription', since: '2026-12-02T07:00:00.000Z', why: 'L0', changed: false, held: false, from: null } });
  expect(subShow.find(l => l.startsWith('implement '))).toContain('subscription-headroom → credits-by-balance');

  // ② codex exhausted → LLM-HYDROGEN-SUB-FIRST (대표 12-07 13:1x): the other subscriptions (zai GLM · grok) still go before OpenRouter credits
  expect(derivedImplementFallback(p, 'no-subscription')).toEqual(['subscription-headroom', 'credits-by-balance']);
  expect(useSteps(p, 'implement', undefined, 'no-subscription').map(s => s.id)).toEqual(['hands', 'subscription-headroom', 'credits-by-balance']);
  const noSubAcc = lintPack(composeLlmAccounts(p, 'no-subscription'));
  expect(noSubAcc.errors).toEqual([]);
  const noSubHm = noSubAcc.pack!.handModels!;
  expect(noSubHm.fallback).toEqual(['subscription-headroom', 'credits-by-balance']);
  expect(noSubHm.tiers.hard[0]).toBe(aliases(p, { use: 'hand-hard' }, 'no-subscription')![0]);   // roles.yaml hand-hard no-subscription order

  const noSubPlan = toHandPlan(noSubHm);
  const codexOut = (prov: string) => (prov === subHm.models.terra!.provider ? 1.0 : 0.1);

  for (const t of ['hard', 'medium', 'easy'] as const) {
    const got = pickHandModel(t, codexOut, { plan: noSubPlan, paysBySubscription: paysSub, creditsAllowed: creditsOk });
    expect(got.via).toBe('subscription-headroom');
    expect(got.provider).not.toBe('openai-codex');
    expect(got.provider).not.toBe('openrouter');   // a subscription with room (zai · grok) before OpenRouter credits
    expect(got.model).toBe(expectedPick(noSubPlan, t, 'subscription-headroom'));
  }

  const noSubShow = llmPolicyShowLines(p, { dir: PACK, lint: [], nowMs: T0, phase: { phase: 'no-subscription', since: '2026-12-02T08:00:00.000Z', why: 'L3', changed: false, held: false, from: null } });
  expect(noSubShow.find(l => l.startsWith('implement '))).toContain('subscription-headroom → credits-by-balance');

  // ③ live runPhase transition cycle (L3 → L0 return → L3 flap held → L3 exhausted) drives both tiers and implement fallback
  const pol = phasePolicyOf(p);
  let state: PhaseHeld | null = null;
  let now = T0;
  let curSample: PhaseSample | null = sample(now, { 'openai-codex:acct-a': 'L3' });
  const notices: string[] = [];
  const ports = {
    now: () => now,
    sample: () => curSample,
    readPrev: () => state,
    writeNow: (h: PhaseHeld) => { state = h; },
    announce: (from: SubscriptionPhase | null, to: PhaseHeld) => { notices.push(`${from ?? '-'}->${to.phase}`); },
  };

  const s1 = runPhase(pol, ports);
  expect(s1.phase).toBe('no-subscription');
  expect((composeLlmAccounts(p, s1.phase).hand_models as { fallback: string[] }).fallback[0]).toBe('subscription-headroom');

  now += min(31);
  curSample = sample(now, { 'openai-codex:acct-a': 'L0' });
  const s2 = runPhase(pol, ports);
  expect(s2.phase).toBe('subscription');
  expect(s2.changed).toBe(true);
  expect((composeLlmAccounts(p, s2.phase).hand_models as { fallback: string[] }).fallback[0]).toBe('subscription-headroom');

  // Flap within min_hold_min is held
  now += min(5);
  curSample = sample(now, { 'openai-codex:acct-a': 'L3' });
  const s3 = runPhase(pol, ports);
  expect(s3.phase).toBe('subscription');
  expect(s3.held).toBe(true);

  // Sustained exhaustion past min_hold_min switches back to the no-subscription column (still subscription-headroom first)
  now += min(30);
  curSample = sample(now, { 'openai-codex:acct-a': 'L3' });
  const s4 = runPhase(pol, ports);
  expect(s4.phase).toBe('no-subscription');
  expect(s4.changed).toBe(true);
  expect((composeLlmAccounts(p, s4.phase).hand_models as { fallback: string[] }).fallback[0]).toBe('subscription-headroom');
  expect(notices).toEqual(['no-subscription->subscription', 'subscription->no-subscription']);
});

test('lint catches malformed, missing, or duplicated uses.implement.fallback_by_phase', () => {
  let p = clone();
  ((p.uses.uses as Record<string, Record<string, unknown>>).implement!).fallback = ['credits-by-balance'];
  expect(lintLlmPack(p).some(e => e.includes('uses.implement.fallback') && e.includes('fallback_by_phase'))).toBe(true);

  p = clone();
  delete (((p.uses.uses as Record<string, Record<string, unknown>>).implement!).fallback_by_phase as Record<string, unknown>).subscription;
  expect(lintLlmPack(p).some(e => e.includes('uses.implement.fallback_by_phase.subscription'))).toBe(true);

  p = clone();
  (((p.uses.uses as Record<string, Record<string, unknown>>).implement!).fallback_by_phase as Record<string, unknown>).subscription = ['bogus-step'];
  expect(lintLlmPack(p).some(e => e.includes('unknown step bogus-step'))).toBe(true);

  p = clone();
  (((p.uses.uses as Record<string, Record<string, unknown>>).implement!).fallback_by_phase as Record<string, unknown>).subscription = ['subscription-headroom', 'subscription-headroom'];
  expect(lintLlmPack(p).some(e => e.includes('duplicate fallback step'))).toBe(true);
});
