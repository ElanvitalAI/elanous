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
