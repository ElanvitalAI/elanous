// REVIEW-SUPPLY-ADAPTIVE #47055 r1 must ⊕ should: the [floor, ceiling] bounds hold after integer rounding (m1) · an unmeasured Claude
// account (the OP seat's default included) is never revived by the allocation snapshot (m2) · an ended usage window is stale
// (fail-closed) · placement refuses when the split is all 0 · the adaptive live decision end to end (no fixed-column fixture).
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadClaudeHandsPolicy, type ClaudeHandsPolicy, type FuelSample } from '../claude-hands/index.js';
import { computeLlmAllocation, loadRepoLlmAccountPack } from '../llm-allocation/index.js';
import { splitByPace } from '../llm-supply/index.js';
import { decideLlmAccounts } from '../resource-facts/llm-decide.js';
import { reviewBrainRequest } from '../../agent-substrate/review-brain-placement.js';
import { loadReviewMixPolicy, type ClaudeAccountState } from './index.js';
import { liveReviewDecision, resetReviewSignalsMemo, reviewSupplyLedgerPath } from './live.js';
import { reviewSupplyFrom, type AdaptiveConfig } from './supply.js';

const NOW = Date.UTC(2026, 11, 16, 17, 0);
const H = 3_600_000;
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); resetReviewSignalsMemo(); });
const bounds = { floorPercent: 5, ceilingPercent: 60, minHours: 1, unknownResetHours: 168 }; // 출처: #47055 review.yaml adaptive / scene value
const acct = (account: string, used: number, hours: number) => ({ account, used, cap: 1, resetsAt: NOW + hours * H, blocked: null }); // 출처: #47055 review.yaml adaptive / scene value

describe('m1 · bounds survive rounding', () => {
  test('two live members [100 : 1] → ceiling 60 holds (was 64/36)', () => {
    const s = splitByPace({ base: { a: 1, b: 1 }, policy: bounds, now: NOW,
      supply: [{ member: 'a', accounts: [acct('x', 0, 1)], blocked: null }, { member: 'b', accounts: [acct('y', 0.99, 1)], blocked: null }] });
    expect(s.shares.a).toBe(60); expect(s.shares.b).toBe(40);
  });
  test('four live members [1000 : 1 : 1 : 1] → ceiling 60 · floor 5 · sum 100', () => {
    const s = splitByPace({ base: { a: 1, b: 1, c: 1, d: 1 }, policy: bounds, now: NOW,
      supply: [{ member: 'a', accounts: [acct('x', 0, 1)], blocked: null }, ...['b', 'c', 'd'].map((m) => ({ member: m, accounts: [acct(m, 0.999, 1)], blocked: null }))] });
    const v = Object.values(s.shares) as number[];
    expect(v.reduce((x, y) => x + y, 0)).toBe(100);
    expect(Math.max(...v)).toBeLessThanOrEqual(60); // 출처: #47055 review.yaml adaptive / scene value
    expect(Math.min(...v)).toBeGreaterThanOrEqual(5); // 출처: #47055 review.yaml adaptive / scene value
  });
  test('random splits: every live share in [5, 60] and the sum is 100', () => {
    let seed = 7;
    const rnd = () => ((seed = (seed * 48271) % 2147483647) / 2147483647);
    for (let k = 0; k < 200; k++) {
      const n = 2 + Math.floor(rnd() * 4);
      const members = Array.from({ length: n }, (_, i) => `m${i}`);
      const s = splitByPace({ base: Object.fromEntries(members.map((m) => [m, 1 + Math.floor(rnd() * 3)])), policy: bounds, now: NOW,
        supply: members.map((m) => ({ member: m, accounts: [acct(m, rnd() * 0.99, 1 + rnd() * 160)], blocked: null })) });
      const v = Object.values(s.shares) as number[];
      expect(v.reduce((x, y) => x + y, 0)).toBe(100);
      for (const x of v) { expect(x).toBeGreaterThanOrEqual(5); expect(x).toBeLessThanOrEqual(60); } // 출처: #47055 review.yaml adaptive / scene value
    }
  });
});

describe('m2 · the allocation snapshot never revives an unmeasured Claude account', () => {
  test('default (the OP seat) with no sample and third rejected → no Claude review account', () => {
    const root = mkdtempSync(join(tmpdir(), 'supply-m2-')); dirs.push(root);
    const now = new Date(NOW);
    const base = loadClaudeHandsPolicy();
    const claudeHands: ClaudeHandsPolicy = { ...base, accounts: { default: { hands: false, review: true, resetHint: null }, third: { hands: true, review: true, resetHint: null } } };
    const rejected: FuelSample = { account: 'third', at: NOW - 60_000, overage: false, status: 'rejected', windows: { seven_day: { used: 1, resetsAt: NOW + 30 * H, status: 'rejected' } } };
    const accounts: ClaudeAccountState[] = [
      { account: 'default', home: join(root, 'd'), loggedIn: true, resetHint: null, sample: null },
      { account: 'third', home: join(root, 't'), loggedIn: true, resetHint: null, sample: rejected },
    ];
    const loaded = loadRepoLlmAccountPack();
    const snap = computeLlmAllocation({ llmDecision: decideLlmAccounts({ loaded, state: null, events: [], now }), llmPack: loaded.pack, reviewMix: loadReviewMixPolicy(),
      claudeHands, claudeAccounts: accounts, grokUsable: true, weeklyUsableAt: () => true, now, defaultClaudeHome: join(root, 'd'), paceRows: [] });
    expect(snap.reviewRouting.activeClaudeAccount).toBeNull();
    expect(snap.activeClaudeReviewAccount).toBeNull();
    expect(snap.reviewRouting.mix['claude-acp']).toBe(0);
  });
});

describe('should · stale window · placement refusal · end to end', () => {
  const config: AdaptiveConfig = { ...bounds, supply: { grok: { pace: 'grok', capPercent: 70 } } }; // 출처: #47055 review.yaml adaptive / scene value
  test('a usage window whose end has passed is stale — fail-closed', () => {
    const [s] = reviewSupplyFrom({ config, reviewers: ['grok'], now: NOW, claude: { pool: [], stopAt: 0.8 }, blocked: {},
      paceRows: [{ id: 'grok:default', usedPercent: 10, capPercent: 80, endMs: NOW - 60_000 }] }); // 출처: #47055 review.yaml adaptive / scene value
    expect(s!.accounts[0]!.blocked).toContain('stale');
    expect(s!.accounts[0]!.used).toBeNull();
  });
  test('placement: every share 0 → refusal reviewer-mix-none (no sentinel primary)', () => {
    const zero = (p: ReturnType<typeof loadReviewMixPolicy>) => ({ ...p, mix: { terra: 0, 'claude-acp': 0, 'gemini-acp': 0 } });
    expect(reviewBrainRequest(47100, {}, {}, zero).refusal).toMatch(/^reviewer-mix-none/);
    expect(reviewBrainRequest(47100, {}, {}).brain).toBeDefined(); // no adapt hook = the fixed column as before
  });
  test('the adaptive live decision (shipped policy): supply line · a Claude account with room is chosen · basis row written', () => {
    const root = mkdtempSync(join(tmpdir(), 'supply-live-')); dirs.push(root);
    const sample = (account: string, used: number): FuelSample => ({ account, at: NOW, status: 'allowed', overage: false, windows: { seven_day: { used, resetsAt: NOW + 100 * H, status: 'allowed' } } });
    const deps = { stateRoot: root, now: NOW, loggedIn: () => true, identity: (home: string) => ({ email: 'fixture@example.test', orgId: home }), codexLevel: () => 'L0' as const, grokUsable: () => true, geminiBlocked: () => null, failing: () => ({}),
      probe: (account: string) => sample(account, account === 'default' ? 0.25 : 0.95),
      paceRows: () => [{ id: 'openai-codex:default', usedPercent: 20, capPercent: 100, endMs: NOW + 100 * H }, { id: 'agy:Gemini Models', usedPercent: 5, capPercent: 95, endMs: NOW + 80 * H }, // 출처: #47055 review.yaml adaptive / scene value
        { id: 'grok:default', usedPercent: 20, capPercent: 80, endMs: NOW + 40 * H }] }; // 출처: #47055 review.yaml adaptive / scene value
    const d = liveReviewDecision(47101, deps);
    expect(d.line).toContain('· supply ');
    expect(d.supply?.find((r) => r.member === 'claude-acp')?.account).toBe('default');
    expect(d.supply?.reduce((a, r) => a + r.percent, 0)).toBe(100);
    expect(d.reviewer).not.toBeNull();
    // the placement door (an injected policy · no memo) still writes the decision-basis row (aliases only)
    const root2 = mkdtempSync(join(tmpdir(), 'supply-ledger-')); dirs.push(root2);
    const { liveAdaptivePolicy } = require('./live.js') as typeof import('./live.js');
    liveAdaptivePolicy(loadReviewMixPolicy(), root2, NOW);
    const row = JSON.parse(readFileSync(reviewSupplyLedgerPath(root2), 'utf8').trim().split('\n').at(-1)!) as { kind: string; rows: unknown[] };
    expect(row.kind).toBe('review-supply-split');
    expect(JSON.stringify(row)).not.toMatch(/@/);
  });
});
