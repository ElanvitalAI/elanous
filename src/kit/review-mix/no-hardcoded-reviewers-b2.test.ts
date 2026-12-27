// REVIEW-NO-HARDCODED-REVIEWERS B2 (대표 12-17 07:5x «이런 로직 다 없애주세요») — which reviewer a provider fact blocks, which env its account
// rides on and which fallback a placed brain keeps are read from the review.yaml rows, never a reviewer name in code.
//   PARITY      the shipped policy blocks the same reviewers with the same reasons as the name branches did
//   RENAME-FREE moving a rule / an account pool to another row moves the block / env with no code change
//   USAGE       only a reviewer whose row carries the usage rule is blocked by its agy failure
//   PLACED      a placed brain of any policy reviewer is accepted (before: agy-claude threw «invalid placed review brain»)
import { afterEach, describe, expect, test } from 'bun:test';
import { fileReviewLedgerStore } from '../stage-ledger/review.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { decideReviewer, loadReviewMixPolicy, parseReviewMixPolicy, reviewInputCapBytes, signalBlocks, type ReviewSignals } from './index.js';
import { recordReviewerFailure } from './gemini-availability.js';
import { liveWeeklyUsableAt, snapshotGrokQuotaIo, type GrokQuotaIo } from './live.js';
import { livePlacementDeps, loadReviewPlacementPolicy, placeSelfReview, type PlacementRunDeps } from '../../agent-substrate/review-placement.js';
import { gatePlacement } from '../gate-desk/placement.js';
import { llmPackView } from '../resource-facts/llm-pack.js';
import { placedReviewBrain, REVIEW_BRAIN_ENV } from '../../agent-substrate/review-brain-placement.js';

const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });
const base = (): Record<string, unknown> => JSON.parse(JSON.stringify(llmPackView('review-mix'))) as Record<string, unknown>;
const claude = (account: string | null, home: string | null = null) => ({ account, home, looked: account ? [] : [{ account: 'a1', resetAt: null, resetFrom: 'none' as const, verdict: 'spent' }], unmeasured: false });
// source: a measured grok account row under the account cap ceiling (100 = no account-level cap · the review cap decides)
const quota = (used: number): GrokQuotaIo => snapshotGrokQuotaIo({ cached: () => 'unknown', rows: () => [{ provider: 'grok', usedPercent: used, status: 'ok' }], accountCapPercent: () => 100 }); // 출처: #47147 r1b — 100 = 계정 상한 없음(리뷰 상한이 판정)
const allBlocked: ReviewSignals = { codexLevel: 'L3', claude: claude(null), grokUsable: false, weeklyUsableAt: () => false, geminiBlocked: 'agy usage limit until x' };

describe('REVIEW-NO-HARDCODED-REVIEWERS B2', () => {
  test('PARITY: the shipped rows block terra on codex · claude-acp on the pool · gemini-acp on agy · grok on its cap — nothing else', () => {
    const why = signalBlocks(loadReviewMixPolicy(), allBlocked);
    expect(why).toEqual({ terra: 'codex L3 ≥ L3', 'claude-acp': 'no Claude account (a1: spent)', 'gemini-acp': 'agy usage limit until x',
      grok: 'grok usage at/over cap or unmeasured' });
    expect(signalBlocks(loadReviewMixPolicy(), { codexLevel: 'L2', claude: claude('a1'), grokUsable: true, weeklyUsableAt: () => true, geminiBlocked: null })).toEqual({});
  });
  test('RENAME-FREE: the codex rule on the claude-acp row and the pool on the gemini-acp row move the blocks and the env — no code change', () => {
    const v = base();
    const rv = v.reviewers as Record<string, Record<string, unknown>>;
    const blocked = v.blocked as Record<string, unknown>;
    const edited = parseReviewMixPolicy({ ...v,
      blocked: { ...blocked, terra: undefined, 'claude-acp': { codex_level_at_or_above: 'L3' } },
      reviewers: { ...rv, 'claude-acp': { ...rv['claude-acp'], account_pool: undefined, account_env: undefined },
        'gemini-acp': { ...rv['gemini-acp'], account_pool: 'claude', account_env: 'CLAUDE_CONFIG_DIR' } } });
    const why = signalBlocks(edited, { codexLevel: 'L3', claude: claude(null), grokUsable: true, weeklyUsableAt: () => true, geminiBlocked: null });
    expect(why).toEqual({ 'claude-acp': 'codex L3 ≥ L3', 'gemini-acp': 'no Claude account (a1: spent)' });
    const d = decideReviewer({ pr: 7, policy: edited, signals: { codexLevel: 'L0', claude: claude('a2', '/h/a2'), grokUsable: true, weeklyUsableAt: () => true, geminiBlocked: null }, defaultHome: '/h/default' });
    expect(d.order.includes('gemini-acp')).toBe(true);
    expect(d.env).toEqual({ CLAUDE_CONFIG_DIR: '/h/a2' });
  });
  test('PER-ROW CAP (#47147 r1 m1/r1b/r1d): each capped row is judged at its own cap on ITS provider\'s usage — claude 40 % · grok 60 %, both capped 50 % → only grok', () => {
    const v = base();
    const blocked = v.blocked as Record<string, unknown>;
    // source: the synthetic caps and usages of the #47147 r1d scene (cap 50 · claude 40 · grok 60 percent)
    const cap = 50; const usage: Record<string, number> = { claude: 40, grok: 60 }; // 출처: #47147 r1d 장면(상한 50 · claude 40 · grok 60 %)
    const policy = parseReviewMixPolicy({ ...v, blocked: { ...blocked, grok: { weekly_cap_percent: cap }, 'claude-acp': { weekly_cap_percent: cap } } });
    expect([policy.blockRules['claude-acp']!.weeklyUsageProvider, policy.blockRules.grok!.weeklyUsageProvider]).toEqual(['claude', 'grok']);
    const weeklyUsableAt = (c: number, provider: string) => provider in usage && usage[provider]! < c;
    const d = decideReviewer({ pr: 7, policy: { ...policy, mix: { ...policy.mix, grok: 1 } }, defaultHome: '/h/default',
      signals: { codexLevel: 'L0', claude: claude('a1'), grokUsable: false, weeklyUsableAt, geminiBlocked: null } });
    expect(d.blocked.grok).toBe('grok usage at/over cap or unmeasured');
    expect(d.blocked['claude-acp']).toBeUndefined();
    expect(d.order.includes('claude-acp')).toBe(true);
    // the live producer: a provider with no usage reader is unmeasured → its capped row is blocked (fail-closed)
    const live = liveWeeklyUsableAt(quota(usage.grok!));
    expect([live(cap, 'grok'), live(cap, 'claude'), live(80, 'grok')]).toEqual([false, false, true]);
  });
  test('PER-ROW CAP · placement run (#47147 r1c2): the real placement entry with the two-row policy at 60 % — the 50 % row is refused, the 80 % row is placed', async () => {
    const root = mkdtempSync(join(tmpdir(), 'rnhr-b2-run-')); roots.push(root);
    const v = base();
    const blocked = v.blocked as Record<string, unknown>;
    // source: the synthetic caps and usage of the #47147 r1 m1 scene (50 · 80 · 60 percent)
    const caps = { low: 50, high: 80, used: 60 }; // 출처: #47147 r1 m1 장면(50 · 80 · 60 %)
    const policy = parseReviewMixPolicy({ ...v, blocked: { ...blocked, grok: { weekly_cap_percent: caps.high }, 'claude-acp': { weekly_cap_percent: caps.low } } });
    const live = livePlacementDeps(root, { grokQuota: quota(caps.used), mixPolicy: policy });
    const remote: string[] = []; const events: { event: string; data: Record<string, unknown> }[] = [];
    // source: one remote review host with room (the #43218 placement fixture shape)
    const host = { host: 'h1', cap: 8, load1: 1, ncpu: 10 }; // 출처: #43218 배치 호스트 fixture 꼴
    const now = Date.parse('2026-12-17T08:30:00Z');
    // #50549 routes through the guardian snapshot, not only the review-cap row.
    const place = gatePlacement(now, { event: data => events.push({ event: 'placement', data }) }, root, { slots: null, facts: [{
      ...host, roles: ['review', 'hand'], paid: false, paidApproved: true, hq: false, health: 'healthy',
      priority: 0, note: null, source: 'ledger', loadAt: new Date(now).toISOString(),
      memAvailGb: 256, diskFreeMb: 65536, // 출처: gate-desk/local-first-placement.test.ts measured-host fixture
    }] });
    const deps: PlacementRunDeps = { ...live, place,
      hosts: () => ({ localCap: 0, hosts: [host] }), isHq: () => false, sticky: undefined,
      brainChoices: () => (h, reviewer) => ({ ok: true, role: 'review', host: h, id: `${reviewer}-route`, provider: 'p', model: 'm', billing: 'subscription', account: 'default', why: 'scene', skipped: [], failoverLeft: 0 }),
      ssh: (h, command) => { if (command.includes(' self review ')) remote.push(`${h} ${/"reviewer":"([^"]+)"/u.exec(command)?.[1] ?? '?'}`); return { rc: 0, stdout: Buffer.from('outbox archive') }; },
      localFiles: () => null, takeFiles: () => {}, overCapAllow: () => null, seedOutbox: () => null,
      mergeOutbox: async () => ({ appended: {}, jud: [] }), callId: () => 'scene-47147', prHeadSpent: () => null,
      sleep: async () => false, fail: () => {}, log: (event, data) => events.push({ event, data: data as Record<string, unknown> }), now: () => now,
    };
    const decision = decideReviewer({ pr: 47147, policy: { ...policy, mix: { ...policy.mix, grok: 1 } }, signals: null });
    const rc = await placeSelfReview({ localHost: 'hq', reviewArgv: ['47147', '--json'], prArgs: ['47147'], env: {}, policy: loadReviewPlacementPolicy(),
      brain: { reviewer: 'claude-acp', decision: { ...decision, order: ['claude-acp', 'grok'], fallback: [] } } }, deps);
    expect(rc).toBe(0);
    expect(remote).toEqual(['h1 grok']);
    const fb = events.find((e) => e.event === 'fallback');
    expect(fb?.data.from).toBe('claude-acp');
    expect(fb?.data.reviewer).toBe('grok');
    const ledger = fileReviewLedgerStore(root).read();
    expect(ledger.ok).toBe(true);
    expect(ledger.rows.filter(row => row.meta?.kind === 'placement-fallback').map(row => [row.meta?.from, row.meta?.reviewer, row.meta?.state])).toEqual([['claude-acp', 'grok', 'selected']]);
    expect(String(fb?.data.fallback)).toContain('claude-acp usage at/over the review cap or unmeasured (provider claude)');
  });
  test('PER-ROW CAP · placement (#47147 r1b): the live placement port blocks grok by its own row cap (shipped 70 %) — 60 % runs · 75 % blocked', () => {
    const root = mkdtempSync(join(tmpdir(), 'rnhr-b2-pl-')); roots.push(root);
    const shippedCap = loadReviewMixPolicy().blockRules.grok!.weeklyCapPercent!;
    // source: one usage under and one over the shipped grok review cap (review.yaml blocked.grok.weekly_cap_percent)
    const under = shippedCap - 10; const over = shippedCap + 5; // 출처: #47147 r1b 장면(출하 상한 아래·위)
    expect(livePlacementDeps(root, { grokQuota: quota(under) }).reviewerBlocked?.('grok') ?? null).toBeNull();
    expect(livePlacementDeps(root, { grokQuota: quota(over) }).reviewerBlocked?.('grok')).toBe('grok usage at/over the review cap or unmeasured');
    expect(livePlacementDeps(root, { grokQuota: quota(over) }).reviewerBlocked?.('gemini-acp') ?? null).toBeNull();
  });
  test('USAGE: an agy usage failure blocks only a row with the usage rule', () => {
    const root = mkdtempSync(join(tmpdir(), 'rnhr-b2-')); roots.push(root);
    const policy = loadReviewMixPolicy();
    const msg = 'RESOURCE_EXHAUSTED: quota';
    expect(recordReviewerFailure({ stateRoot: root, reviewer: 'agy-claude', message: msg, policy })).toBeNull();
    expect(recordReviewerFailure({ stateRoot: root, reviewer: 'gemini-acp', message: msg, policy })).toMatch(/^agy usage limit until /u);
    const v = base();
    const withRule = parseReviewMixPolicy({ ...v, blocked: { ...(v.blocked as Record<string, unknown>), 'agy-claude': { usage_limit_block_min: 30 } } }); // source: synthetic rule value (any positive minutes)
    expect(recordReviewerFailure({ stateRoot: root, reviewer: 'agy-claude', message: msg, policy: withRule })).toMatch(/^agy usage limit until /u);
  });
  test('PLACED: a placed brain of every policy reviewer parses · an unknown reviewer is refused', () => {
    for (const reviewer of Object.keys(loadReviewMixPolicy().reviewers)) {
      expect(placedReviewBrain({ [REVIEW_BRAIN_ENV]: JSON.stringify({ reviewer, account: 'default' }) })?.reviewer as string | undefined).toBe(reviewer);
    }
    expect(() => placedReviewBrain({ [REVIEW_BRAIN_ENV]: JSON.stringify({ reviewer: 'glm', account: 'default' }) })).toThrow(/invalid placed review brain/);
  });
});

// REVIEW-NO-HARDCODED-REVIEWERS B4 — input budget · placement pool read from the rows.
describe('REVIEW-NO-HARDCODED-REVIEWERS B4', () => {
  const models = (r: string) => (r === 'terra' ? ['gpt-terra-x'] : r === 'grok' ? ['grok-x'] : []);
  test('PARITY: terra lane / terra model / terra alias = its row budget · every other lane, model and legacy lane = the default', () => {
    const p = loadReviewMixPolicy();
    const big = p.reviewers.terra.inputCapBytes!;
    expect(big === p.inputCapBytes).toBe(false);
    expect(reviewInputCapBytes(p, 'terra', '', models)).toBe(big);
    expect(reviewInputCapBytes(p, undefined, 'gpt-terra-x', models)).toBe(big);
    expect(reviewInputCapBytes(p, undefined, 'terra', models)).toBe(big);
    for (const lane of ['claude-acp', 'gemini-acp', 'agy-claude', 'grok', 'sol', 'claude', 'glm']) expect(reviewInputCapBytes(p, lane, '', models)).toBe(p.inputCapBytes);
    expect(reviewInputCapBytes(p, undefined, 'codex', models)).toBe(p.inputCapBytes);
    // #47149 r1 m1: a terra-family id outside the catalog keeps the terra budget (the old /\bterra\b/ meaning, now the row's model_pattern)
    expect(reviewInputCapBytes(p, undefined, 'gpt-custom-terra', models)).toBe(big);
    expect(reviewInputCapBytes(p, undefined, 'terraform-x', models)).toBe(p.inputCapBytes);
  });
  test('RENAME-FREE: the big budget on another row moves with the row', () => {
    const v = base();
    const rv = v.reviewers as Record<string, Record<string, unknown>>;
    const own = (rv.terra as { input_cap_bytes: number }).input_cap_bytes;
    const edited = parseReviewMixPolicy({ ...v, reviewers: { ...rv, terra: { ...rv.terra, input_cap_bytes: undefined }, grok: { ...rv.grok, input_cap_bytes: own } } });
    expect(reviewInputCapBytes(edited, 'terra', '', models)).toBe(edited.inputCapBytes);
    expect(reviewInputCapBytes(edited, 'grok', '', models)).toBe(own);
    expect(reviewInputCapBytes(edited, undefined, 'grok-x', models)).toBe(own);
  });
});

test('weekly usage isolates accounts, rejects stale or unreadable sources and names an unknown provider', () => {
  const now = Date.parse('2026-12-17T00:00:00Z');
  const io: GrokQuotaIo = { ...quota(60), rows: () => [
    { provider: 'codex', account: 'a', usedPercent: 70, status: 'ok' },
    { provider: 'codex', account: 'b', usedPercent: 40, status: 'ok' },
    { provider: 'agy', status: 'ok', usedPercent: 0, quotaObservations: [] },
    { provider: 'claude', status: 'error', usedPercent: 0 },
    { provider: 'zai', account: 'plan-5h', status: 'ok', usedPercent: 0 },
    { provider: 'zai', account: 'plan-week', status: 'ok', usedPercent: 50 },
  ] };
  const read = liveWeeklyUsableAt(io, now);
  expect([read(50, 'openai-codex'), read(40, 'codex'), read(50, 'agy'), read(50, 'claude')]).toEqual([true, false, false, false]);
  expect([read(50, 'glm'), read(51, 'glm'), read(50, 'constructor')]).toEqual([false, true, false]);
  expect(liveWeeklyUsableAt({ ...io, timestamp: () => 1 }, now)(50, 'codex')).toBe(false);
  expect(liveWeeklyUsableAt({ ...io, rows: () => { throw new Error('unreadable'); } }, now)(50, 'agy')).toBe(false);
  const policy = loadReviewMixPolicy();
  const reviewer = Object.keys(policy.reviewers)[0]!;
  const rules = { ...policy.blockRules, [reviewer]: { weeklyCapPercent: 50, weeklyUsageProvider: 'missing-provider' } };
  const why = signalBlocks({ ...policy, blockRules: rules }, { ...allBlocked, weeklyUsableAt: read });
  expect(Object.entries(why).find(([key]) => key === reviewer)?.[1]).toBe(`${reviewer} usage at/over cap or unmeasured (provider missing-provider)`);
});
