// CLAUDE-STOP-80 (대표 12-13 14:2x «그냥 심플하게 80% 까지만 쓰게»): the ACP payers (claude · agy) have no accounts.yaml row — their
// mix-pacing cap is the provider stop line (hands.yaml claude_code.fuel.stop_at · accounts.yaml agy stop_at, composed into
// acp_windows), never a silent 100. Shipped pack → packPacingCaps → paceRowsWithBudgets on synthetic usage rows.
import { afterAll, beforeAll, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RelayAdmission } from '../../llm/brain-relay/admission.js';
import { liveRelayPolicy } from '../../llm/brain-relay/policy.js';
import { llmUsageCachePath, writeLlmUsageSnapshot } from '../../statusline/sources/llm-usage.js';
import { resetLlmAccountPackCache } from './llm-accounts.js';
import { effectiveMix, liveKindFactor, livePacing, loadMix, packPacingCaps, paceRowsWithBudgets, payerFactors, resetLivePacing } from './llm-mix.js';

// The shipped repo pack, read the same way on any runner (a Pod-substrate runner otherwise reads its spawn snapshot · no pack).
const prevPack = process.env.LLM_ACCOUNT_POLICY_PACK;
beforeAll(() => { process.env.LLM_ACCOUNT_POLICY_PACK = join(import.meta.dir, '../../../graphs/policies/llm'); resetLlmAccountPackCache(); resetLivePacing(); });
afterAll(() => { if (prevPack === undefined) delete process.env.LLM_ACCOUNT_POLICY_PACK; else process.env.LLM_ACCOUNT_POLICY_PACK = prevPack; resetLlmAccountPackCache(); resetLivePacing(); });

const NOW = Date.parse('2026-12-13T05:00:00Z');
const AFTER_RESET = Date.parse('2026-12-19T00:00:00Z'); // 출처: #45973 (dated claude payer 0 until 2026-12-18T09:00+09:00)
const WEEK_END = NOW + 3 * 24 * 3_600_000;
const row = (provider: string, account: string, usedPercent: number) => ({ provider, account, usedPercent, resetsAt: WEEK_END, status: 'ok' });

test('shipped pack: claude cap = 80 (stop_at 0.80) · agy cap = 95 · a codex account keeps its own accounts.yaml cap', () => {
  const { caps } = packPacingCaps();
  expect(caps.claude).toBe(80);
  expect(caps.agy).toBe(95);
  expect(caps['openai-codex:team']).toBe(100);
});

test('claude 79 % is open · 80 % is at_cap (factor 0) · agy 94 % open · 95 % at_cap · an account row wins over the payer cap', () => {
  const policy = loadMix().policy!;
  expect(policy).not.toBeNull();
  const { caps } = packPacingCaps();
  const state = (provider: string, account: string, used: number, c: Record<string, number | null> = caps) =>
    paceRowsWithBudgets([row(provider, account, used)], c, policy, NOW).find(r => r.id === `${provider}:${account}`)!;
  expect(state('claude', 'third', 79).state).not.toBe('at_cap');
  const at80 = state('claude', 'third', 80);
  expect([at80.state, at80.capPercent, at80.factor]).toEqual(['at_cap', 80, 0]);
  expect(state('claude', 'default', 80).state).toBe('at_cap');            // every account of the payer (one stop line)
  expect(state('agy', 'default', 94).state).not.toBe('at_cap');
  expect(state('agy', 'default', 95).state).toBe('at_cap');
  // a `<payer>:<account>` cap (accounts.yaml row) wins over the payer-wide line
  expect(state('claude', 'third', 85, { ...caps, 'claude:third': 90 }).state).not.toBe('at_cap');
  // no cap anywhere → 100 (unchanged for every other payer)
  expect(state('grok', 'default', 85, {}).capPercent).toBe(100);
});

test('the live usage snapshot stops Claude relay admission and zeros the hand factor at 80%', async () => {
  const now = AFTER_RESET;
  const root = mkdtempSync(join(tmpdir(), 'llm-mix-acp-cap-'));
  const previousRoot = process.env.ELANOUS_STATE_DIR;
  process.env.ELANOUS_STATE_DIR = root;
  try {
    const { policy, errors } = liveRelayPolicy();
    expect(errors).toEqual([]);
    const admission = new RelayAdmission(policy, {
      now: () => now,
      payerFactor: payer => livePacing(now)?.factors[payer] ?? null,
    });
    const writeUsage = (usedPercent: number) => {
      writeLlmUsageSnapshot(llmUsageCachePath(root), {
        ts: now,
        accounts: [{ provider: 'claude', account: 'third', usedPercent, resetsAt: now + (WEEK_END - NOW), status: 'ok' }],
      });
      resetLivePacing();
    };

    writeUsage(79);
    const under = await admission.admit('claude', 'cap-test', undefined, { queue: false });
    expect(under.ok).toBe(true);
    if (under.ok) under.release();
    expect(liveKindFactor('claude-hand', now)).toBeGreaterThan(0);

    writeUsage(80);
    expect(await admission.admit('claude', 'cap-test', undefined, { queue: false }))
      .toMatchObject({ ok: false, refusal: 'payer-at-cap' });
    expect(liveKindFactor('claude-hand', now)).toBe(0);
  } finally {
    if (previousRoot === undefined) delete process.env.ELANOUS_STATE_DIR;
    else process.env.ELANOUS_STATE_DIR = previousRoot;
    resetLivePacing();
    rmSync(root, { recursive: true, force: true });
  }
});

test('the consumption gate: claude at 80 % → payer factor 0 → claude-hand / claude-acp get 0 % of a mixed row · at 79 % they keep a share', () => {
  const policy = loadMix().policy!;
  const { caps } = packPacingCaps();
  // the dated row (mix.yaml · CLAUDE-PAYER-ZERO-UNTIL-RESET, #45973) zeroes claude until the 12-18 reset → the 79 % share is measured after it
  const gate = (used: number, now = NOW) => {
    const rows = paceRowsWithBudgets([row('claude', 'third', used), row('agy', policy.payers['agy-hand']!.split(':').slice(1).join(':'), 10)], caps, policy, now);
    const factors = payerFactors(rows, policy, null, now);
    return { factor: factors.claude, mix: effectiveMix({ 'claude-hand': 50, 'claude-acp': 20, 'agy-hand': 30 }, policy, factors) };
  };
  const at = gate(80);
  expect(at.factor).toBe(0);
  expect([at.mix['claude-hand'], at.mix['claude-acp']]).toEqual([0, 0]);
  expect(at.mix['agy-hand']).toBe(100);
  const under = gate(79, AFTER_RESET);
  expect(under.factor).toBeGreaterThan(0);
  expect(under.mix['claude-hand']!).toBeGreaterThan(0);
});

// LLM-USAGE-PARTICIPATION-CURVE (CEO 12-19 22:5x): the live path (usage snapshot → livePacing) applies the curve before the reset
// and drops the old used % after it (judged unknown → factor 1 × phase · never the stale 0).
test('livePacing: codex 95 % → curve 0 before the reset · the same snapshot after the reset is not applied · claude 72 % → 0.16 tail', () => {
  const now = AFTER_RESET;
  const root = mkdtempSync(join(tmpdir(), 'llm-mix-curve-live-'));
  const previousRoot = process.env.ELANOUS_STATE_DIR;
  process.env.ELANOUS_STATE_DIR = root;
  try {
    const write = (accounts: object[]) => { writeLlmUsageSnapshot(llmUsageCachePath(root), { ts: now, accounts } as never); resetLivePacing(); };
    write([{ provider: 'codex', account: 'team', usedPercent: 95, resetsAt: now + 3_600_000, status: 'ok' }]);
    expect(livePacing(now)?.factors['openai-codex']).toBe(0);
    write([{ provider: 'codex', account: 'team', usedPercent: 95, resetsAt: now - 1, status: 'ok' }]);
    expect(livePacing(now)?.factors['openai-codex']).toBeGreaterThan(0);
    write([{ provider: 'claude', account: 'third', usedPercent: 72, resetsAt: now + 3 * 24 * 3_600_000, status: 'ok' }]);
    const claude = livePacing(now)?.rows.find(r => r.id === 'claude:third');
    expect(claude?.curveFactor).toBeCloseTo(0.16, 6);
    expect(livePacing(now)!.factors.claude).toBeGreaterThan(0);
  } finally {
    if (previousRoot === undefined) delete process.env.ELANOUS_STATE_DIR;
    else process.env.ELANOUS_STATE_DIR = previousRoot;
    resetLivePacing();
    rmSync(root, { recursive: true, force: true });
  }
});
