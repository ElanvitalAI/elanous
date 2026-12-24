// AUTHORING-PAYS-CREDITS sim (seeds 1–5) — 대표 12-01 07:5x «저작에 쓰이는 codex 는 credit 을 쓰는 것으로».
// The repo pack ⊕ guardian levels/credit samples as ledger facts → how an authoring call pays, and that hands do not change.
// Expectations are literals (rule 11): account names, routes and reasons are spelled here, not imported from the product.
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { lintPack, resetLlmAccountPackCache } from '../resource-facts/llm-accounts.js';
import { decideUsePayment, llmAccountDecision, resetAppliedBeats, resetLlmDecisionCache } from '../resource-facts/llm-decide.js';
import { setOverride } from '../resource-facts/llm-override.js';
import { recordLlmPolicyEvent } from '../../resource-ledger/resource-ledger.js';
import { currentCodexAccountOverride } from '../../oauth/codex-account-override.js';
import { authoringPayFromRoute, authoringPayment, streamAuthoringLlm, type AuthoringPay } from './index.js';
import { formatAuthoringPayDay, readAuthoringPayDay, recordAuthoringPay, type AuthoringPayRow } from './pay-ledger.js';
import { llmAccountsViewYaml } from '../resource-facts/llm-pack.js';

// LLM-ROUTING-POLICY-PACK: the repo pack = graphs/policies/llm/ — its llm-accounts view as one scratch file
const REPO_PACK_TEXT = (): string => llmAccountsViewYaml();
const ENV = ['LLM_ACCOUNT_POLICY_PACK', 'LLM_ACCOUNT_POLICY_OVERLAY', 'RESOURCE_FACTS_LEDGER', 'ELANOUS_STATE_DIR'] as const;
const saved: Record<string, string | undefined> = {};
let dir = '';

function rng(seed: number): () => number { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

/** One guardian sample: subscription levels and credit balances (spent today) per codex account. */
function guardian(levels: Record<string, string>, credits: Record<string, { balance: number; spent?: number }> = {}): void {
  const at = new Date().toISOString();
  recordLlmPolicyEvent({
    event: 'llm-state', at, by: 'GUARDIAN', revision: null, phase: 'normal', phaseSince: at,
    levels: Object.fromEntries(Object.entries(levels).map(([k, l]) => [`openai-codex:${k}`, { level: l as 'L0', since: at }])),
    credits: Object.fromEntries(Object.entries(credits).map(([k, c]) => [`openai-codex:${k}:credits`, { day: at.slice(0, 10), startBalance: c.balance, balance: c.balance, spent: c.spent ?? 0 }])),
  }, process.env.RESOURCE_FACTS_LEDGER!);
  resetLlmDecisionCache();
}
const route = (expiries?: Record<string, string>) => decideUsePayment(llmAccountDecision(), { provider: 'openai-codex', use: 'authoring', ...(expiries ? { expiries } : {}) });

beforeEach(() => {
  for (const k of ENV) saved[k] = process.env[k];
  dir = mkdtempSync(join(tmpdir(), 'authoring-pay-sim-'));
  writeFileSync(join(dir, 'pack.yaml'), REPO_PACK_TEXT());
  process.env.LLM_ACCOUNT_POLICY_PACK = join(dir, 'pack.yaml');
  process.env.LLM_ACCOUNT_POLICY_OVERLAY = join(dir, 'overlay.yaml');
  process.env.RESOURCE_FACTS_LEDGER = join(dir, 'events.jsonl');
  process.env.ELANOUS_STATE_DIR = join(dir, 'state');
  resetLlmAccountPackCache(); resetLlmDecisionCache(); resetAppliedBeats();
});
afterEach(() => {
  for (const k of ENV) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  resetLlmAccountPackCache(); resetLlmDecisionCache();
  rmSync(dir, { recursive: true, force: true });
});

describe('pack — uses.authoring: credits_first', () => {
  test('the repo pack states credits_first for authoring on team, third and default', () => {
    const d = llmAccountDecision();
    expect(d.warnings).toEqual([]);
    expect(d.accounts.filter(a => a.provider === 'openai-codex').map(a => [a.account, a.pay.authoring ?? null])).toEqual([
      ['team', 'credits_first'], ['third', 'credits_first'], ['fourth', null], ['default', 'credits_first'],
    ]);
  });
  test('lint: credits_first is the only payment word · hand models take booleans only', () => {
    expect(lintPack({ version: 1, providers: { x: { accounts: { a: { uses: { authoring: 'credits_first' } } } } } }).errors).toEqual([]);
    expect(lintPack({ version: 1, providers: { x: { accounts: { a: { uses: { authoring: 'subscription_last' } } } } } }).errors)
      .toEqual(['providers.x.accounts.a.uses.authoring must be true|false|credits_first']);
    const hm = lintPack({ version: 1, providers: { x: { accounts: { a: {} } } }, hand_models: { models: { m: { provider: 'x', model: 'y', uses: { authoring: 'credits_first' } } }, tiers: { hard: ['m'], medium: ['m'], easy: ['m'] } } });
    expect(hm.errors).toContain('hand_models.models.m.uses.authoring must be true|false');
  });
});

describe('authoring call → credit path (literals)', () => {
  test('today: default full (L3) with 5381 credits · team/third windows still open → authoring pays credits on default', () => {
    guardian({ team: 'L2', third: 'L2', default: 'L3' }, { default: { balance: 5381 }, team: { balance: 11319 }, third: { balance: 11332 } });
    const r = route();
    expect(r.route).toBe('credit');
    if (r.route !== 'credit') return;
    expect(r.account).toBe('default');
    expect(r.order).toEqual(['default']);
    const skippedNames = r.skipped.map(s => s.account);
    expect(skippedNames).toEqual(['team', 'third']);
    expect(r.skipped[0]!.why).toBe('subscription window not full (level L2) — a call here would spend the subscription');
  });
  test('all three full → most credit left first · an expiring grant goes before a larger balance', () => {
    guardian({ team: 'L3', third: 'L3', default: 'L3' }, { default: { balance: 6036 }, team: { balance: 11319 }, third: { balance: 11332 } });
    const r = route();
    expect(r.route === 'credit' && r.order).toEqual(['third', 'team', 'default']);
    const e = route({ default: '2026-12-03', team: '2026-12-20' });
    expect(e.route === 'credit' && e.order).toEqual(['default', 'team', 'third']);
  });
  test('team/third credits=false (the pack rule for other uses) does not stop authoring on credits', () => {
    guardian({ team: 'L3', third: 'L2', default: 'L2' }, { team: { balance: 11319 } });
    const d = llmAccountDecision();
    const teamRow = d.accounts.find(a => a.id.endsWith(':team'))!;
    expect(teamRow.credits.value).toBe(false);
    const r = route();
    const pinned = r.route === 'credit' ? r.account : null;
    expect(pinned).toBe('team');
  });
});

describe('credit floor / daily budget → ACP fallback, never the subscription', () => {
  test('default balance 1500 ≤ floor 2000 and the others open → exhausted', () => {
    guardian({ team: 'L1', third: 'L2', default: 'L3' }, { default: { balance: 1500 } });
    const r = route();
    expect(r.route).toBe('exhausted');
    expect(r.route === 'exhausted' && r.skipped.find(s => s.account === 'default')!.why).toBe('credit balance 1500 ≤ floor 2000');
    expect(authoringPayFromRoute(r, null).pay).toBe('acp');
  });
  test('spent today ≥ daily budget 30000 → exhausted', () => {
    guardian({ team: 'L2', third: 'L2', default: 'L3' }, { default: { balance: 9000, spent: 30000 } });
    expect(route().route).toBe('exhausted');
  });
  test('a CEO credits_deny override on default → exhausted', () => {
    guardian({ team: 'L2', third: 'L2', default: 'L3' }, { default: { balance: 9000 } });
    const res = setOverride({ by: 'CEO', scope: 'openai-codex:default:credits', action: 'credits_deny', why: 'no credits today', ref: 'dec-1', crownApproves: () => true });
    expect('event' in res).toBe(true);
    resetLlmDecisionCache();
    expect(route().route).toBe('exhausted');
  });
});

describe('hands and review keep today\'s rule', () => {
  test('implementation · review state no payment → policy route · credit route unchanged', () => {
    guardian({ team: 'L2', third: 'L2', default: 'L3' }, { default: { balance: 5381 } });
    const d = llmAccountDecision();
    expect(decideUsePayment(d, { provider: 'openai-codex', use: 'implementation' }).route).toBe('policy');
    expect(decideUsePayment(d, { provider: 'openai-codex', use: 'review' }).route).toBe('policy');
    expect(d.creditRoute['openai-codex']!.accounts).toEqual(['default']);
    const subscriptionOrder = d.route['openai-codex'];
    expect(subscriptionOrder).toEqual(['fourth', 'default', 'team', 'third']);   // no level yet = room
  });
});

describe('the door — streamAuthoringLlm', () => {
  const msgs = [{ role: 'user' as const, content: 'decompose' }];
  test('credit → the codex primary runs pinned to the account · one pay row', async () => {
    const rows: AuthoringPayRow[] = [];
    let seen: string | undefined = 'none';
    const text = await streamAuthoringLlm('planning', msgs, () => undefined, {}, {
      payment: (): AuthoringPay => ({ pay: 'credit', account: 'default', why: 'authoring pays credits on default' }),
      recordPay: (r) => rows.push(r),
      primary: async () => { seen = currentCodexAccountOverride(); return 'ok-codex'; },
    });
    expect(text).toBe('ok-codex');
    expect(seen).toBe('default');
    expect(rows.map(r => [r.pay, r.account, r.role])).toEqual([['credit', 'default', 'planning']]);
  });
  test('acp → the primary is never called · agy answers', async () => {
    const rows: AuthoringPayRow[] = [];
    let primaryCalls = 0;
    const backends: string[] = [];
    const text = await streamAuthoringLlm('planning', msgs, () => undefined, {}, {
      payment: (): AuthoringPay => ({ pay: 'acp', account: null, why: 'no account can pay with credits' }),
      recordPay: (r) => rows.push(r),
      primary: async () => { primaryCalls++; return 'subscription!'; },
      policy: () => ({ primary: 'codex', fallback: [{ acpBackend: 'agy', model: 'gemini-4-carbon-high' }, { acpBackend: 'claude', model: 'sonnet' }], acpTimeoutSec: 60, paySampleMaxAgeMin: 30, forbid: ['glm'] }),
      spec: async (b) => ({ name: b } as never),
      tempDir: () => mkdtempSync(join(dir, 'acp-')),
      runTurn: async (o) => { backends.push((o.spec as unknown as { name: string }).name); return { ok: true, text: 'ok-acp', pickedModel: o.model, stopReason: 'end_turn', failure: null } as never; },
    });
    expect(text).toBe('ok-acp');
    expect(primaryCalls).toBe(0);
    expect(backends).toEqual(['agy']);
    expect(rows.map(r => r.pay)).toEqual(['acp']);
  });
  test('subscription (ordinary rule) → the primary runs unpinned', async () => {
    let seen: string | undefined = 'none';
    await streamAuthoringLlm('planning', msgs, () => undefined, {}, {
      payment: (): AuthoringPay => ({ pay: 'subscription', account: null, why: 'role runs on solar — not codex' }),
      recordPay: () => undefined,
      primary: async () => { seen = currentCodexAccountOverride(); return 'ok'; },
    });
    expect(seen).toBeUndefined();
  });
  test('credit primary fails → agy answers → the one pay row says acp', async () => {
    const rows: AuthoringPayRow[] = [];
    const text = await streamAuthoringLlm('planning', msgs, () => undefined, {}, {
      payment: (): AuthoringPay => ({ pay: 'credit', account: 'default', why: 'w' }),
      recordPay: (r) => rows.push(r),
      primary: async () => { throw new Error('credits ran out'); },
      policy: () => ({ primary: 'codex', fallback: [{ acpBackend: 'agy', model: 'gemini-4-carbon-high' }], acpTimeoutSec: 60, paySampleMaxAgeMin: 30, forbid: ['glm'] }),
      spec: async (b) => ({ name: b } as never),
      tempDir: () => mkdtempSync(join(dir, 'acp-')),
      runTurn: async (o) => ({ ok: true, text: 'ok-acp', pickedModel: o.model, stopReason: 'end_turn', failure: null } as never),
    });
    expect(text).toBe('ok-acp');
    expect(rows.map(r => [r.pay, r.account])).toEqual([['acp', null]]);
  });
  test('no credit sample for a full window → not payable (floor cannot be checked)', () => {
    guardian({ team: 'L2', third: 'L2', default: 'L3' });
    const r = route();
    expect(r.route).toBe('exhausted');
    const why = r.route === 'exhausted' ? r.skipped.find(s => s.account === 'default')!.why : '';
    expect(why).toBe('no credit balance sample — floor cannot be checked');
  });
  test('an explicit ELANOUS_CODEX_ACCOUNT different from the credit pick is reported, not hidden', () => {
    const r = { route: 'credit', use: 'authoring', provider: 'openai-codex', account: 'default', order: ['default'], skipped: [], why: 'x' } as const;
    const pinnedByPerson = authoringPayFromRoute(r, null, 'team');
    expect(pinnedByPerson.pay).toBe('subscription');
    expect(pinnedByPerson.why).toBe('explicit ELANOUS_CODEX_ACCOUNT=team wins over the authoring payment rule (credit pin default)');
    const ex = { route: 'exhausted', use: 'authoring', provider: 'openai-codex', skipped: [], why: 'none' } as const;
    expect(authoringPayFromRoute(ex, null, 'team').pay).toBe('subscription');
    expect(authoringPayFromRoute(r, null, 'default').pay).toBe('credit');
  });
});

describe('authoringPayment — the live entry', () => {
  test('an explicit model pin → ordinary rule', async () => {
    const p = await authoringPayment('planning', { roleModelOverride: 'solar-pro3' });
    expect(p).toEqual({ pay: 'subscription', account: null, why: 'explicit model pin solar-pro3 — ordinary rule' });
  });
  test('a stale guardian sample → ACP (a reset window may still read L3)', async () => {
    const at = new Date(Date.now() - 90 * 60_000).toISOString();
    recordLlmPolicyEvent({ event: 'llm-state', at, by: 'GUARDIAN', revision: null, phase: 'normal', phaseSince: at,
      levels: { 'openai-codex:default': { level: 'L3', since: at } } }, process.env.RESOURCE_FACTS_LEDGER!);
    resetLlmDecisionCache();
    const p = await authoringPayment('planning', { config: { llm: { provider: 'openai-codex', model: 'm' } } as never });
    expect(p.pay).toBe('acp');
    expect(p.why).toBe('guardian level sample is 90 min old (> 45) — window fullness not trusted, no subscription');
  });
});

describe('usage line — 오늘 저작', () => {
  test('rows of today are counted per route and account', () => {
    const d = join(dir, 'pay');
    const at = '2026-12-01T00:10:00.000Z'; // 09:10 KST
    const calls = [['credit', 'default'], ['credit', 'default'], ['credit', 'third'], ['acp', null]] as const;
    for (const [pay, who] of calls) recordAuthoringPay({ at, pay, account: who, role: 'planning', phase: null }, d);
    const day = readAuthoringPayDay(Date.parse('2026-12-01T05:00:00.000Z'), d);
    expect(formatAuthoringPayDay(day)).toBe('오늘 저작(2026-12-01 KST)  크레딧 3회 (default 2 · third 1) · ACP 폴백 1회 · 구독 0회');
  });
});

describe('sim seeds 1–5 — random windows, balances and spend: authoring never lands on an open window', () => {
  for (const seed of [1, 2, 3, 4, 5]) {
    test(`seed ${seed}`, () => {
      const r = rng(seed);
      for (let i = 0; i < 12; i++) {
        const names = ['team', 'third', 'default'] as const;
        const levels = Object.fromEntries(names.map(n => [n, ['L0', 'L1', 'L2', 'L3'][Math.floor(r() * 4)]!]));
        const credits = Object.fromEntries(names.map(n => [n, { balance: Math.floor(r() * 14000), spent: Math.floor(r() * 36000) }]));
        guardian(levels, credits);
        const out = route();
        if (out.route === 'credit') {
          const a = out.account as typeof names[number];
          expect(levels[a]).toBe('L3');
          expect(credits[a]!.balance).toBeGreaterThan(2000);
          expect(credits[a]!.spent).toBeLessThan(30000);
          // the most credit left among the payable ones
          for (const n of out.order) expect(credits[n]!.balance).toBeLessThanOrEqual(credits[a]!.balance);
        } else {
          expect(out.route).toBe('exhausted');
          const payable = names.filter(n => levels[n] === 'L3' && credits[n]!.balance > 2000 && credits[n]!.spent < 30000);
          expect(payable).toEqual([]);
        }
      }
    });
  }
});
