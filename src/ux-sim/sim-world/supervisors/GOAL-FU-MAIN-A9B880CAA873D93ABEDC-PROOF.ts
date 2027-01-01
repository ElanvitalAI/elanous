import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fuelSampleFromEvent, loadClaudeHandsPolicy } from '../../../kit/claude-hands/index.js';
import { claudeFuelPath, liveClaudeAccounts } from '../../../kit/review-mix/claude-fuel.js';
import { adaptiveReviewPolicy, loadReviewMixPolicy, pickClaudeAccount } from '../../../kit/review-mix/index.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-A9B880CAA873D93ABEDC-PROOF',
  title: 'Synthetic account switches retain only the current identity and supply',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'account-switch');
    const now = 1_800_000_000_000;
    const hands = { ...loadClaudeHandsPolicy(), accounts: {
      default: { hands: false, review: true, resetHint: null },
      other: { hands: false, review: true, resetHint: null },
    } };
    const policy = { ...loadReviewMixPolicy(), mix: { terra: 25, 'claude-acp': 25, 'gemini-acp': 25, 'agy-claude': 25 } };
    let email: string | null = 'old@example.test';
    let old = true;
    let probes = 0;
    const deps = {
      stateRoot: root, loggedIn: () => true, loginBan: () => null, door: null,
      identity: () => email ? { email, orgId: 'fixture-org' } : null,
      probe: (account: string, _home: string, _default: boolean, _model: string, at = now) => {
        probes++;
        return fuelSampleFromEvent({ type: 'rate_limit_event', rate_limit_info: {
          isUsingOverage: old, status: old ? 'rejected' : 'allowed',
          unifiedWindows: { seven_day: { utilization: old ? 0.99 : 0.3, resetsAt: (now + 36_000_000) / 1000, status: old ? 'rejected' : 'allowed' } },
        } }, account, at);
      },
    };
    const first = liveClaudeAccounts(deps, policy, hands, now);
    assert.equal(first[0]?.sample?.overage, true);
    assert.equal(first[0]?.sample?.windows.seven_day?.used, 0.99);
    email = 'new@example.test'; old = false;
    const switched = liveClaudeAccounts(deps, policy, hands, now + 1);
    assert.equal(switched[0]?.sample?.overage, false);
    assert.equal(switched[0]?.sample?.status, 'allowed');
    assert.equal(switched[0]?.sample?.windows.seven_day?.used, 0.3);
    const stored = JSON.parse(readFileSync(claudeFuelPath(root), 'utf8'));
    assert.deepEqual(stored.default.identity, { email: 'new@example.test', orgId: 'fixture-org' });
    const pick = pickClaudeAccount({ accounts: switched, fuel: hands.fuel, maxAgeMin: 60, now });
    assert.equal(pick.looked.filter(x => x.verdict === 'same account as default').length, 1);
    const signals = { claude: pick, codexLevel: 'L0' as const, grokUsable: true, weeklyUsableAt: () => true, geminiBlocked: null };
    const supply = adaptiveReviewPolicy({ policy, signals, claudeAccounts: switched, stopAt: 0.8, paceRows: [], now }).supply?.rows.find(row => row.member === 'claude-acp');
    assert.equal(supply?.pace, 125);
    assert.equal(probes, 2);
    email = null;
    const unknown = liveClaudeAccounts(deps, policy, hands, now + 2);
    assert.equal(unknown[0]?.sample, null);
    assert.equal(unknown[0]?.unavailableReason, 'account identity unavailable — unmeasured');
    assert.equal(probes, 2);
    ctx.recorder.event('account-switch-proof', { oldOverage: true, newUsage: 0.3, sameAccountAliases: 1, supplyPace: supply?.pace, unknown: unknown[0]?.unavailableReason, probes });
    return { ok: true };
  },
}];
