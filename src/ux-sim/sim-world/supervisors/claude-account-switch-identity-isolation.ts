import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fuelSampleFromEvent, loadClaudeHandsPolicy } from '../../../kit/claude-hands/index.js';
import { claudeFuelPath, liveClaudeAccounts } from '../../../kit/review-mix/claude-fuel.js';
import { adaptiveReviewPolicy, loadReviewMixPolicy, pickClaudeAccount } from '../../../kit/review-mix/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CLAUDE-ACCOUNT-SWITCH-IDENTITY-ISOLATION', title: 'Claude account switch isolates fuel and supply',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'fuel');
    const now = 1_800_000_000_000;
    const hands = { ...loadClaudeHandsPolicy(), accounts: { default: { hands: false, review: true, resetHint: null }, other: { hands: false, review: true, resetHint: null } } };
    const policy = { ...loadReviewMixPolicy(), mix: { terra: 25, 'claude-acp': 25, 'gemini-acp': 25, 'agy-claude': 25 } };
    let email: string | null = 'old@example.test';
    let old = true;
    const deps = { stateRoot: root, loggedIn: () => true, identity: () => email ? { email, orgId: 'fixture-org' } : null, door: null,
      probe: (account: string, _home: string, _default: boolean, _model: string, at = now) => fuelSampleFromEvent({ type: 'rate_limit_event', rate_limit_info: { isUsingOverage: old, status: old ? 'rejected' : 'allowed', unifiedWindows: { seven_day: { utilization: old ? 0.99 : 0.3, resetsAt: (now + 36_000_000) / 1000, status: old ? 'rejected' : 'allowed' } } } }, account, at) };
    const first = liveClaudeAccounts(deps, policy, hands, now);
    email = 'new@example.test'; old = false;
    const switched = liveClaudeAccounts(deps, policy, hands, now + 1);
    const pick = pickClaudeAccount({ accounts: switched, fuel: hands.fuel, maxAgeMin: 60, now });
    const signals = { claude: pick, codexLevel: 'L0' as const, grokUsable: true, weeklyUsableAt: () => true, geminiBlocked: null };
    const row = adaptiveReviewPolicy({ policy, signals, claudeAccounts: switched, stopAt: 0.8, paceRows: [], now }).supply?.rows.find(r => r.member === 'claude-acp');
    const stored = JSON.parse(readFileSync(claudeFuelPath(root), 'utf8'));
    email = null;
    const unknown = liveClaudeAccounts(deps, policy, hands, now + 2);
    const checks = [first[0]?.sample?.overage === true, switched[0]?.sample?.overage === false,
      switched[0]?.sample?.windows.seven_day?.used === 0.3, stored.default.identity.email === 'new@example.test',
      pick.looked.some(x => x.verdict === 'same account as default'), row?.pace === 125,
      unknown[0]?.sample === null, unknown[0]?.unavailableReason === 'account identity unavailable — unmeasured'];
    ctx.recorder.event('identity-checks', { checks });
    return checks.every(Boolean) ? { ok: true } : simWorldFailure('identity isolation failed', `checks: ${checks.join(',')}`);
  },
}];
