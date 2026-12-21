import { liveWeeklyUsableAt } from './live.js';
import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadClaudeHandsPolicy } from '../claude-hands/index.js';
import { claudeFuelPath, liveClaudeAccounts } from './claude-fuel.js';
import { loadReviewMixPolicy, pickClaudeAccount } from './index.js';

const now = 1_800_000_000_000;
const hands = { ...loadClaudeHandsPolicy(), accounts: { default: { hands: false, review: true, resetHint: null } } };
const policy = loadReviewMixPolicy();
test('switch discards old rejected overage, identity failure discards cache, and probe throttle follows identity', () => {
  const root = mkdtempSync(join(tmpdir(), 'fuel-switch-'));
  try {
    let identity: { email: string; orgId: string } | null = { email: 'old@example.test', orgId: 'old-org' };
    let bad = true; let calls = 0;
    const deps = { stateRoot: root, loggedIn: () => true, identity: () => identity, door: null, probe: (account: string) => {
      calls++; return { account, at: now, status: bad ? 'rejected' : 'allowed', overage: bad, windows: { seven_day: { used: bad ? 0.99 : 0.2, resetsAt: now + 36000000, status: bad ? 'rejected' : 'allowed' } } };
    } };
    expect(liveClaudeAccounts(deps, policy, hands, now)[0]?.sample?.overage).toBe(true);
    expect(JSON.parse(readFileSync(claudeFuelPath(root), 'utf8')).default.identity).toEqual({ email: 'old@example.test', orgId: 'old-org' });
    identity = { email: 'new@example.test', orgId: 'new-org' }; bad = false;
    const next = liveClaudeAccounts(deps, policy, hands, now + 1);
    expect(next[0]?.sample?.overage).toBe(false);
    expect(next[0]?.sample?.windows.seven_day?.used).toBe(0.2);
    expect(pickClaudeAccount({ accounts: next, fuel: hands.fuel, maxAgeMin: hands.fuel.sampleMaxAgeMin, now }).account).toBe('default');
    expect(calls).toBe(2);
    identity = null;
    const unknown = liveClaudeAccounts(deps, policy, hands, now + 2);
    expect(unknown[0]?.sample).toBeNull();
    expect(unknown[0]?.unavailableReason).toContain('identity unavailable');
    expect(JSON.parse(readFileSync(claudeFuelPath(root), 'utf8'))).toEqual({});
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('weekly placement rejects an org-only switch and missing identity even with a permissive fallback', () => {
  const root = mkdtempSync(join(tmpdir(), 'weekly-switch-'));
  try {
    const login = { email: 'fixture@example.test', orgId: 'initial' };
    const [first] = liveClaudeAccounts({ stateRoot: root, loggedIn: () => true, identity: () => login, door: null,
      probe: account => ({ account, at: now, status: 'allowed', overage: false,
        windows: { seven_day: { used: 0.2, resetsAt: now + 3600000, status: 'allowed' } } }) }, policy, loadClaudeHandsPolicy(), now);
    const usable = (identity: typeof login | null) => liveWeeklyUsableAt({
      stateRoot: root, claudeIdentity: () => identity, cached: () => 'unknown', accountCapPercent: () => 100,
      rows: () => [{ provider: 'claude', usedPercent: 0, status: 'ok' }],
    }, now, first!.account)(50, 'claude');
    expect(usable(login)).toBe(true);
    expect(usable({ ...login, orgId: 'replacement' })).toBe(false);
    expect(usable(null)).toBe(false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
