import { readFileSync } from 'node:fs';
import { loadClaudeHandsPolicy } from '../../../kit/claude-hands/index.js';
import { loadReviewMixPolicy } from '../../../kit/review-mix/index.js';
import { liveAdaptivePolicy, reviewSupplyLedgerPath } from '../../../kit/review-mix/live.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CLAUDE-ACCOUNT-SWITCH-LEDGER-SYNC',
  title: 'A lost login during a probe leaves no measured review supply',
  async run(ctx) {
    const root = ctx.universeRoot;
    const hands = loadClaudeHandsPolicy();
    const policy = loadReviewMixPolicy();
    const now = Date.now();
    let readable = true;
    let loseLoginDuringProbe = false;
    const tick = (at: number) => {
      liveAdaptivePolicy(policy, root, at, {
        hands, door: null, loggedIn: () => true, loginBan: () => null, codexLevel: () => 'L0', grokUsable: () => true,
        failing: () => ({}), geminiBlocked: () => null, paceRows: () => [],
        identity: () => readable ? { email: 'fixture@example.test', orgId: String(ctx.seed) } : null,
        probe: account => {
          if (loseLoginDuringProbe) readable = false;
          return { account, at, overage: false, status: 'allowed',
            windows: { seven_day: { used: 0, status: 'allowed', resetsAt: at + 86_400_000 } } };
        },
      });
      const line = readFileSync(reviewSupplyLedgerPath(root), 'utf8').trim().split('\n').at(-1)!;
      return JSON.parse(line).rows.find((r: { reviewer: string }) => r.reviewer === 'claude-acp');
    };
    const before = tick(now);
    loseLoginDuringProbe = true;
    const after = tick(now + policy.claudePool.probeMaxAgeMin * 60_000 + 1);
    const reason = after.why;
    ctx.recorder.event('lost-login', { before: before.pace, after: after.pace, reason });
    return before.pace > 0 && after.pace === 0 && reason?.includes('identity unavailable — unmeasured')
      ? { ok: true } : { ok: false, diff: JSON.stringify({ before, after }) };
  },
}];
