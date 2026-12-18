import { describe, expect, test } from 'bun:test';
import { BrainDoor, type StatusRow } from '../kit/brain-door/live.js';
import { loadReviewMixPolicy } from '../kit/review-mix/index.js';
import { withPlacedBrainAccount } from './review-brain-placement.js';
import { accountHome, loadClaudeHandsPolicy } from '../kit/claude-hands/index.js';
import { resolveTeamclaudeReviewRoute } from '../self-dev/review-provider-fallback.js';

test('the brain door rotates among accounts evidenced on the execution host', () => {
  const now = Date.parse('2026-12-07T10:00:00Z');
  const wildcard: StatusRow = {
    host: 'remote', provider: 'codex', account: '*', factAccount: '*',
    signedIn: true, signinAt: new Date(now).toISOString(), lastOkAt: null, lastFail: null,
    hold: null, usedPercent: null, capPercent: null, resetsAt: null, leftUsd: null,
    pace: null, cost: 'subscription',
  };
  const door = new BrainDoor({
    ledgerPath: '/dev/null', now: () => now, gradeSteps: () => [], append: () => {},
    buildFacts: () => ({
      usage: [], caps: {}, defaultCapPct: 100,
      pace: { 'codex:third': { state: 'cold', endMs: null } }, routerUses: {}, routerRoutes: {},
    }),
  });
  const route = loadReviewMixPolicy().reviewers.terra.engine;
  const third = { ...wildcard, account: 'third', factAccount: 'third' };
  expect(door.forHostRoute('remote', route, [wildcard, { ...third, host: 'other' }])).toMatchObject({ ok: true, account: 'default' });
  expect(door.forHostRoute('remote', route, [wildcard, third])).toMatchObject({ ok: true, account: 'third' });
});

describe('withPlacedBrainAccount — the default Claude home is never named (REVIEW-CLAUDE-DEFAULT-HOME-UNPIN)', () => {
  test('default account → CLAUDE_CONFIG_DIR unset during the run (the CLI keeps its own login) and restored after', async () => {
    const saved = process.env.CLAUDE_CONFIG_DIR;
    process.env.CLAUDE_CONFIG_DIR = '/tmp/caller-home';
    try {
      const seen = await withPlacedBrainAccount({ reviewer: 'claude-acp', account: 'default' } as never, async () => ({ dir: process.env.CLAUDE_CONFIG_DIR, route: resolveTeamclaudeReviewRoute(process.env, () => { throw new Error('teamclaude must not be asked'); }).reason }));
      expect(seen).toEqual({ dir: undefined, route: 'account-home-pinned' });
      expect(process.env.ELANOUS_REVIEW_CLAUDE_ACCOUNT).toBeUndefined();
      expect(process.env.CLAUDE_CONFIG_DIR).toBe('/tmp/caller-home');
    } finally { if (saved === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = saved; }
  });
  test('a named account → its own home', async () => {
    const seen = await withPlacedBrainAccount({ reviewer: 'claude-acp', account: 'third' } as never, async () => process.env.CLAUDE_CONFIG_DIR);
    expect(seen).toBe(accountHome('third', loadClaudeHandsPolicy()));
  });
});

describe('REVIEW-MIX-DROP-GROK ③ — an explicit reviewer outside the review allowed set is refused (12-18 지시 13:4x)', () => {
  test('a reviewer with weight 0 in both phase columns is outside · an allowed one and an unnamed flag are not', async () => {
    const { outsideReviewPolicy } = await import('./review-brain-placement.js');
    const base = loadReviewMixPolicy();
    const sub = { ...base, mix: { terra: 25, 'claude-acp': 25, 'gemini-acp': 25, 'agy-claude': 25 } as typeof base.mix };
    const noSub = { ...base, mix: { terra: 0, 'claude-acp': 34, 'gemini-acp': 33, 'agy-claude': 33 } as typeof base.mix };
    expect(outsideReviewPolicy({ model: 'grok' }, sub, noSub)).toBe('grok');
    expect(outsideReviewPolicy({ acp: true, acpBackend: 'grok' }, sub, noSub)).toBe('grok');
    expect(outsideReviewPolicy({ model: 'terra' }, sub, noSub)).toBeNull();
    expect(outsideReviewPolicy({ acp: true, acpBackend: base.reviewers['claude-acp'].acpBackend! }, sub, noSub)).toBeNull();
    expect(outsideReviewPolicy({}, sub, noSub)).toBeNull();
    expect(outsideReviewPolicy({ model: 'some-unknown-model' }, sub, noSub)).toBeNull();
    expect(outsideReviewPolicy({ model: 'grok' }, sub, { ...noSub, whenBlocked: ['grok'] as typeof base.whenBlocked })).toBeNull();   // a fallback step is allowed
  });
  test('the shipped policy: `self review --model grok` → refusal reviewer-outside-policy (no placement)', async () => {
    const { reviewBrainRequest } = await import('./review-brain-placement.js');
    const r = reviewBrainRequest(47894, { model: 'grok' }, {} as NodeJS.ProcessEnv);
    expect(r.refusal).toMatch(/^reviewer-outside-policy: grok/u);
    expect(r.brain).toBeUndefined();
  });
});
