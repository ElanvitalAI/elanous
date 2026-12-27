import { readFileSync } from 'node:fs';
import { strict as assert } from 'node:assert';
import { join } from 'node:path';
import { loadClaudeHandsPolicy, reviewAccounts } from '../../../kit/claude-hands/index.js';
import { loadReviewMixPolicy } from '../../../kit/review-mix/index.js';
import { claudeFuelPath, liveAdaptivePolicy, reviewSupplyLedgerPath } from '../../../kit/review-mix/live.js';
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
    // A separate universe keeps the lost-login scene above intact while watching a replacement login through the real supply tick.
    const switchRoot = join(root, 'account-switch');
    const [primary, alias] = reviewAccounts(hands);
    assert.ok(primary && alias, 'expected two configured review homes for the alias scene');
    const oldIdentity = { email: 'old@example.test', orgId: `old-${ctx.seed}` };
    const newIdentity = { email: 'new@example.test', orgId: `new-${ctx.seed}` };
    let currentIdentity: typeof oldIdentity | null = oldIdentity;
    let probeCount = 0;
    const switchTick = (at: number) => {
      liveAdaptivePolicy(policy, switchRoot, at, {
        hands, door: null, loggedIn: () => true, loginBan: () => null, codexLevel: () => 'L0', grokUsable: () => true,
        failing: () => ({}), geminiBlocked: () => null, paceRows: () => [], identity: () => currentIdentity,
        probe: account => {
          probeCount++;
          const spent = currentIdentity === oldIdentity;
          const status = spent ? 'rejected' : 'allowed';
          return { account, at, status, overage: spent,
            windows: { seven_day: { used: spent ? 1 : 0.3, status, resetsAt: at + 10 * 3_600_000 } } };
        },
      });
      const ledger = readFileSync(reviewSupplyLedgerPath(switchRoot), 'utf8');
      assert.ok(!ledger.includes('@'), 'supply ledger must not expose login identities');
      const entry = JSON.parse(ledger.trim().split('\n').at(-1)!);
      assert.equal(entry.at, new Date(at).toISOString(), `expected supply tick ${new Date(at).toISOString()}, observed ${entry.at}`);
      return entry.rows.find((row: { reviewer: string }) => row.reviewer === 'claude-acp');
    };
    const oldRow = switchTick(now);
    assert.equal(oldRow.pace, 0, 'old rejected overage has no supply');
    const oldSample = JSON.parse(readFileSync(claudeFuelPath(switchRoot), 'utf8'))[primary];
    assert.deepEqual(oldSample.identity, oldIdentity, 'old sample records its login identity');
    assert.equal(oldSample.overage, true, 'old sample records overage');
    currentIdentity = newIdentity;
    const switched = switchTick(now + 1);
    const sample = JSON.parse(readFileSync(claudeFuelPath(switchRoot), 'utf8'))[primary];
    assert.deepEqual(sample.identity, newIdentity, 'replacement sample records the current login identity');
    assert.equal(sample.overage, false, 'replacement sample does not reuse old overage');
    assert.equal(sample.status, 'allowed', 'replacement sample does not reuse old rejection');
    assert.equal(sample.windows.seven_day.used, 0.3, 'replacement sample records new usage');
    assert.equal(switched.account, primary, 'replacement login supplies the selected account');
    const expectedPace = (hands.fuel.stopAt - 0.3) / 10 * 100 * policy.mix['claude-acp']!;
    assert.ok(Math.abs(switched.pace - expectedPace) < 1e-8, `expected one replacement account pace ${expectedPace}, observed ${switched.pace}`);
    assert.equal(switched.accounts.filter((a: { why: string }) => a.why?.includes(`same account as ${primary}`)).length, 1,
      'expected one same-account observation');
    assert.ok(switched.accounts.find((a: { account: string }) => a.account === alias)?.why.includes(`same account as ${primary}`),
      'alias identifies the first home');
    assert.equal(probeCount, 2, 'one probe for each distinct login');
    currentIdentity = null;
    const unread = switchTick(now + 2);
    assert.equal(unread.pace, 0, 'unread login must not reuse the old sample');
    assert.ok(unread.why?.includes('identity unavailable — unmeasured'), `expected unmeasured reason, observed ${unread.why}`);
    return before.pace > 0 && after.pace === 0 && reason?.includes('identity unavailable — unmeasured')
      ? { ok: true } : { ok: false, diff: JSON.stringify({ before, after }) };
  },
}];
