import { expect, test } from 'bun:test';
import { liveClaudeAccounts } from './claude-fuel.js';
import { loadClaudeHandsPolicy } from '../claude-hands/index.js';
import { adaptiveReviewPolicy, loadReviewMixPolicy, pickClaudeAccount, type ReviewSignals } from './index.js';
import { NOW, H } from '../../../test/fixtures/review-mix-supply-sim-fixtures.js';

test('same logged-in identity across homes contributes one Claude pace', async () => {
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const root = mkdtempSync(join(tmpdir(), 'supply-identity-'));
  try {
    const policy = loadReviewMixPolicy();
    const hands = { ...loadClaudeHandsPolicy(), accounts: { default: { hands: false, review: true, resetHint: null }, other: { hands: false, review: true, resetHint: null } } };
    const accounts = liveClaudeAccounts({ stateRoot: root, loggedIn: () => true, identity: () => ({ email: 'same@example.test', orgId: 'org' }), door: null,
      probe: (account) => ({ account, at: NOW, overage: false, status: 'allowed', windows: { seven_day: { used: 0.3, resetsAt: NOW + 10 * H, status: 'allowed' } } }) }, policy, hands, NOW);
    // source: #48103 — moved verbatim from supply.sim.test.ts (fixture freshness window of the identity scene)
    const picked = pickClaudeAccount({ accounts, fuel: hands.fuel, maxAgeMin: 60, now: NOW });
    expect(picked.looked.find(x => x.account === 'other')?.verdict).toBe('same account as default');
    const signals: ReviewSignals = { codexLevel: 'L0', grokUsable: true, weeklyUsableAt: () => true, geminiBlocked: null, claude: picked };
    const supply = adaptiveReviewPolicy({ policy, signals, claudeAccounts: accounts, stopAt: 0.8, paceRows: [], now: NOW }).supply!;
    const row = supply.rows.find(x => x.member === 'claude-acp')!;
    // one account's 0.05/h × 100 × the member's base weight (the shipped column moves — REVIEW-MIX-DROP-GROK 12-18 지시 · #47894) · two homes counted = 10 × base
    expect(row.base).toBe(policy.mix['claude-acp']);
    expect(row.pace).toBe(5 * row.base);
    expect(row.accounts.find(x => x.account === "default")?.pace).toBeCloseTo(0.05);
    expect(row.accounts.find(x => x.account === 'other')?.why).toContain('same account as default');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
