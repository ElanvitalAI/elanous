// GUARDIAN-ALLOC-PUBLISH-LIVE scene (대표 12-17 «중앙 브레인 공급과 맞아야» · #47055 FU④): no snapshot → the Guardian publishes →
// the review decision consumes it (independence kept) · a stale snapshot is «missing» (computed live) · terra rides the pace-picked
// codex account.
import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadClaudeHandsPolicy, type ClaudeHandsPolicy, type FuelSample } from '../../kit/claude-hands/index.js';
import { llmAllocationPaths, loadRepoLlmAccountPack, readLlmAllocationLedger } from '../../kit/llm-allocation/index.js';
import { decideLlmAccounts } from '../../kit/resource-facts/llm-decide.js';
import { loadReviewMixPolicy, type ClaudeAccountState } from '../../kit/review-mix/index.js';
import { liveReviewDecision, resetReviewSignalsMemo } from '../../kit/review-mix/live.js';
import { publishGuardianLlmAllocation } from './guardian-alloc-kind.js';

const NOW = new Date('2026-12-16T18:00:00.000Z');
const H = 3_600_000;
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); resetReviewSignalsMemo(); });

describe('GUARDIAN-ALLOC-PUBLISH-LIVE · snapshot missing → publish → consume', () => {
  test('the Guardian writes the adaptive split · the review decision reads it · stale = missing', () => {
    const root = mkdtempSync(join(tmpdir(), 'alloc-publish-')); dirs.push(root);
    expect(existsSync(llmAllocationPaths(root).snapshotPath)).toBe(false);
    const base = loadClaudeHandsPolicy();
    const claudeHands: ClaudeHandsPolicy = { ...base, accounts: { default: { hands: false, review: true, resetHint: null } } };
    const sample: FuelSample = { account: 'default', at: NOW.getTime() - 60_000, overage: false, status: 'allowed', windows: { seven_day: { used: 0.25, resetsAt: NOW.getTime() + 100 * H, status: 'allowed' } } };
    const claudeAccounts: ClaudeAccountState[] = [{ account: 'default', home: join(root, '.claude'), loggedIn: true, resetHint: null, sample }];
    const loaded = loadRepoLlmAccountPack();
    const paceRows = [
      { id: 'openai-codex:default', usedPercent: 60, capPercent: 100, endMs: NOW.getTime() + 100 * H }, // 출처: #47055 review.yaml adaptive / scene value
      { id: 'openai-codex:team', usedPercent: 10, capPercent: 100, endMs: NOW.getTime() + 100 * H }, // 출처: #47055 review.yaml adaptive / scene value
      { id: 'agy:Gemini Models', usedPercent: 5, capPercent: 95, endMs: NOW.getTime() + 80 * H }, // 출처: #47055 review.yaml adaptive / scene value
      { id: 'grok:default', usedPercent: 20, capPercent: 80, endMs: NOW.getTime() + 40 * H }, // 출처: #47055 review.yaml adaptive / scene value
    ];
    const pub = publishGuardianLlmAllocation(root, { llmDecision: decideLlmAccounts({ loaded, state: null, events: [], now: NOW }), llmPack: loaded.pack,
      reviewMix: loadReviewMixPolicy(), claudeHands, claudeAccounts, grokUsable: true, weeklyUsableAt: () => true, geminiBlocked: null, paceRows, now: NOW, defaultClaudeHome: join(root, '.claude') });
    expect(pub.ok).toBe(true);
    const fresh = readLlmAllocationLedger(root, { now: new Date(NOW.getTime() + 5 * 60_000), maxAgeMin: 20 }); // 출처: #47055 review.yaml snapshot_max_age_min
    expect(fresh.ok).toBe(true);
    if (!fresh.ok) throw new Error(fresh.error);
    const rr = fresh.snapshot.reviewRouting;
    expect(rr.supply?.length).toBeGreaterThan(0); // 출처: #47055 the basis rows ride the snapshot
    expect(rr.activeClaudeAccount).toBe('default');
    const stale = readLlmAllocationLedger(root, { now: new Date(NOW.getTime() + 30 * 60_000), maxAgeMin: 20 }); // 출처: #47055 review.yaml snapshot_max_age_min
    expect(stale.ok).toBe(false);
    if (!stale.ok) expect(stale.missing).toBe(true);
    // consume: the snapshot's split decides (no recomputation) · the Claude account comes from the snapshot · independence still applies
    const d = liveReviewDecision(47200, { stateRoot: root, now: NOW.getTime(), loggedIn: () => true, codexLevel: () => 'L0', grokUsable: () => true, geminiBlocked: () => null, failing: () => ({}),
      probe: () => null, allocation: { mix: rr.mix, ...(rr.supply ? { supply: rr.supply } : {}), claudeAccount: rr.activeClaudeAccount, claudeHome: rr.activeClaudeHome } });
    expect(d.supply).toEqual(rr.supply);
    expect(d.reviewer).not.toBeNull();
    const ind = liveReviewDecision(47200, { stateRoot: root, now: NOW.getTime(), loggedIn: () => true, codexLevel: () => 'L0', grokUsable: () => true, geminiBlocked: () => null, failing: () => ({}),
      probe: () => null, authorFamilies: ['codex'], allocation: { mix: rr.mix, ...(rr.supply ? { supply: rr.supply } : {}), claudeAccount: rr.activeClaudeAccount, claudeHome: rr.activeClaudeHome } });
    expect(ind.reviewer).not.toBe('terra');
    // terra's codex account = the pace pick (team: 90 % left vs default 40 %) — the phase column may not carry terra, so the env rule is
    // checked on a crafted split (terra 100 · its row picked team)
    const terraRow = rr.supply?.find((r) => r.member === 'terra');
    if (terraRow) expect(terraRow.account).toBe('team');
    const crafted = { member: 'terra' as const, base: 1, pace: 1, percent: 100, account: 'team', accounts: [], why: 'scene' };
    const t = liveReviewDecision(47201, { stateRoot: root, now: NOW.getTime(), loggedIn: () => true, codexLevel: () => 'L0', grokUsable: () => true, geminiBlocked: () => null,
      failing: () => ({}), probe: () => null, allocation: { mix: { terra: 100, 'claude-acp': 0, 'gemini-acp': 0 }, supply: [crafted], claudeAccount: null, claudeHome: null } });
    expect(t.reviewer).toBe('terra');
    expect(t.env.ELANOUS_CODEX_ACCOUNT).toBe('team');
    expect(t.line).toContain('terra account team');
  }, 30_000); // 출처: #47081 the first scene pays the cold module load (5.6 s measured on an offloaded test host)
});

// #47081 r1 must ⊕ should ①: the review loop's child env per reviewer · a snapshot with no writtenAt is corrupt (fail-closed).
describe('GUARDIAN-ALLOC-PUBLISH-LIVE · child env and corrupt snapshot', () => {
  test('terra gets only ELANOUS_CODEX_ACCOUNT · claude-acp gets its home with the codex pin masked', () => {
    const { reviewerChildEnv } = require('./review-loop-kind.js') as typeof import('./review-loop-kind.js');
    const decision = { env: { CLAUDE_CONFIG_DIR: '/h/.claude-third', ELANOUS_CODEX_ACCOUNT: 'team' }, blocked: {} };
    expect(reviewerChildEnv('terra', decision)).toEqual({ ELANOUS_CODEX_ACCOUNT: 'team' });
    expect(reviewerChildEnv('claude-acp', decision)).toEqual({ CLAUDE_CONFIG_DIR: '/h/.claude-third', ELANOUS_CODEX_ACCOUNT: '', ELANOUS_REVIEW_TERRA_ALLOWED: '1' });
    expect(reviewerChildEnv('gemini-acp', decision)).toEqual({});
    expect(reviewerChildEnv('terra', { env: {}, blocked: {} })).toEqual({});
  });
  test('writtenAt missing → corrupt (not stale)', () => {
    const root = mkdtempSync(join(tmpdir(), 'alloc-corrupt-')); dirs.push(root);
    const { writeFileSync, mkdirSync } = require('node:fs') as typeof import('node:fs');
    const p = llmAllocationPaths(root).snapshotPath;
    mkdirSync(join(p, '..'), { recursive: true });
    writeFileSync(p, JSON.stringify({ schema: 'llm-allocation/v1', writtenBy: 'GUARDIAN', reviewRouting: { forbid: ['glm'], whenBlocked: [], blocked: {}, activeClaudeAccount: null, mix: { terra: 100, 'claude-acp': 0, 'gemini-acp': 0 } } }));
    const r = readLlmAllocationLedger(root, { now: NOW, maxAgeMin: 20 }); // 출처: #47055 review.yaml snapshot_max_age_min
    expect(r.ok).toBe(false);
    if (!r.ok) { expect(r.missing).toBe(false); expect(r.error).toContain('corrupt'); }
  });
  test('the snapshot path never probes the local Claude pool and keeps the snapshot\'s pick whole', () => {
    const root = mkdtempSync(join(tmpdir(), 'alloc-noprobe-')); dirs.push(root);
    let probes = 0;
    const d = liveReviewDecision(47300, { stateRoot: root, now: NOW.getTime(), loggedIn: () => true, codexLevel: () => 'L0', grokUsable: () => true, geminiBlocked: () => null,
      failing: () => ({}), probe: () => { probes++; return null; }, allocation: { mix: { terra: 0, 'claude-acp': 100, 'gemini-acp': 0 }, claudeAccount: 'default', claudeHome: '/h/.claude' } });
    expect(probes).toBe(0);
    expect(d.reviewer).toBe('claude-acp');
    expect(d.claudeAccount).toBe('default');
  });
});
