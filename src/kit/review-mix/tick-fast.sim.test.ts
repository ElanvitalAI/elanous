// REVIEW-LOOP-TICK-FAST (12-07 01:0x P0) — literal scene: REVIEW-LOOP's live tick ran 6–16 min on HQ (load 95) while a hand-run tick
// of the same state took 68 s. Profile of the hand run: per waiting PR the review decision re-read every PR-independent signal (review
// ledger under its lock · guardian ledger · the Claude pool), and the Claude pool probe (`claude -p`, 90 s timeout) left no trace when
// it saw no rate_limit_event — so a failed probe was repeated for EVERY PR of the tick (8 PRs × 90 s = 12 min).
// Now: a probe is recorded whatever it returned (one per account per probe_max_age_min) and the PR-independent signals are read once
// per process window (SIGNALS_TTL_MS). Injected deps (sims) never touch the memo. No shadow mode.
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadClaudeHandsPolicy } from '../claude-hands/index.js';
import { loadReviewMixPolicy } from './index.js';
import { claudeProbePath, liveClaudeAccounts, resetReviewSignalsMemo } from './live.js';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); resetReviewSignalsMemo(); });
const root = () => { const d = mkdtempSync(join(tmpdir(), 'rl-fast-')); dirs.push(d); return d; };

describe('Claude pool probe — a failed probe is not repeated per PR', () => {
  const policy = loadReviewMixPolicy();
  const hands = loadClaudeHandsPolicy();
  const T0 = Date.parse('2026-12-06T15:45:51Z');
  test('8 decisions in one tick, the probe sees no rate_limit_event → ONE probe per account, recorded in the probe file', () => {
    const stateRoot = root(); let probes = 0;
    const deps = { stateRoot, loggedIn: () => true, identity: (home: string) => ({ email: 'fixture@example.test', orgId: home }), probe: () => { probes++; return null; } };
    for (let i = 0; i < 8; i++) liveClaudeAccounts(deps, policy, hands, T0 + i * 60_000);
    const accounts = Object.keys(hands.accounts).filter((a) => hands.accounts[a]!.review);
    expect(probes).toBe(accounts.length);
    const rec = JSON.parse(readFileSync(claudeProbePath(stateRoot), 'utf8')) as Record<string, number>;
    expect(Object.keys(rec).map(key => key.split(':')[0]).sort()).toEqual([...accounts].sort());
  });
  test('after probe_max_age_min the account is probed again (still bounded)', () => {
    const stateRoot = root(); let probes = 0;
    const deps = { stateRoot, loggedIn: () => true, identity: (home: string) => ({ email: 'fixture@example.test', orgId: home }), probe: () => { probes++; return null; } };
    const accounts = Object.keys(hands.accounts).filter((a) => hands.accounts[a]!.review).length;
    liveClaudeAccounts(deps, policy, hands, T0);
    liveClaudeAccounts(deps, policy, hands, T0 + policy.claudePool.probeMaxAgeMin * 60_000 + 1);
    expect(probes).toBe(2 * accounts);
  });
  test('another process already claimed the probe (written before it runs) → this one does not probe', () => {
    const stateRoot = root(); let probes = 0;
    liveClaudeAccounts({ stateRoot, loggedIn: () => true, identity: home => ({ email: 'fixture@example.test', orgId: home }),
      probe: () => null }, policy, hands, T0 - 1_000);
    liveClaudeAccounts({ stateRoot, loggedIn: () => true, identity: (home: string) => ({ email: 'fixture@example.test', orgId: home }), probe: () => { probes++; return null; } }, policy, hands, T0);
    expect(probes).toBe(0);
  });
  test('a logged-out account is never probed', () => {
    const stateRoot = root(); let probes = 0;
    liveClaudeAccounts({ stateRoot, loggedIn: () => false, probe: () => { probes++; return null; } }, policy, hands, T0);
    expect(probes).toBe(0);
  });
});
