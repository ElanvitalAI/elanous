import { strict as assert } from 'node:assert';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { loadClaudeHandsPolicy, reviewAccounts } from '../../../kit/claude-hands/index.js';
import { llmAllocationPaths } from '../../../kit/llm-allocation/index.js';
import { claudeFuelPath, liveClaudeAccounts } from '../../../kit/review-mix/claude-fuel.js';
import { loadReviewMixPolicy, pickClaudeAccount } from '../../../kit/review-mix/index.js';
import { liveWeeklyUsableAt, weeklyPlacementBlock } from '../../../kit/review-mix/live.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'OPEN-FINDINGS-CLOSED-CLAUDE-ACCOUNT-SWITCH-LEDGER-SYNC',
  title: 'A switched or logged-out home cannot revive identity-free quota',
  async run(ctx) {
    const now = 1_800_000_000_000;
    const hands = loadClaudeHandsPolicy();
    const policy = loadReviewMixPolicy();
    const [primary, alias] = reviewAccounts(hands);
    assert.ok(primary && alias);
    const identity = { email: 'fixture@example.test', orgId: 'fixture-org' };
    const root = join(ctx.universeRoot, 'alias');
    let firstProbe = true;
    const calls: string[] = [];
    const out = liveClaudeAccounts({ stateRoot: root, loggedIn: () => true, loginBan: () => null, door: null,
      identity: (_home, isDefault) => isDefault && !firstProbe ? null : identity,
      probe: account => {
        calls.push(account);
        if (account === primary) firstProbe = false;
        return { account, at: now, status: 'allowed', overage: false,
          windows: { seven_day: { used: 0.2, resetsAt: now + 3_600_000, status: 'allowed' } } };
      },
    }, policy, hands, now);
    assert.deepEqual(calls, [primary, alias]);
    assert.equal(out.find(a => a.account === primary)?.sample, null);
    assert.equal(out.find(a => a.account === alias)?.sample?.windows.seven_day?.used, 0.2);
    assert.equal(pickClaudeAccount({ accounts: out, fuel: hands.fuel, maxAgeMin: hands.fuel.sampleMaxAgeMin, now }).account, alias);

    // Both readers operate on the same universe. The sample is measured by the
    // real account reader; the Guardian and usage devices are deliberately stale.
    for (const lost of [false, true]) for (const weeklyFirst of [false, true]) for (const usageOnly of [false, true]) {
      const dir = join(ctx.universeRoot, `weekly-${lost}-${weeklyFirst}-${usageOnly}`);
      let login: typeof identity | null = identity;
      let signedIn = true;
      const deps = { stateRoot: dir, loggedIn: () => signedIn, loginBan: () => null, door: null,
        identity: () => login, probe: (account: string) => ({ account, at: now, status: 'allowed', overage: false,
          windows: { seven_day: { used: 0.2, resetsAt: now + 3_600_000, status: 'allowed' } } }) };
      liveClaudeAccounts(deps, policy, hands, now);
      assert.equal(JSON.parse(readFileSync(claudeFuelPath(dir), 'utf8'))[primary].windows.seven_day.used, 0.2);
      if (!usageOnly) {
        const path = llmAllocationPaths(dir).snapshotPath;
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, JSON.stringify({ schema: 'llm-allocation/v1', writtenBy: 'GUARDIAN', writtenAt: new Date(now).toISOString(),
          reviewRouting: { forbid: ['glm'], mix: {}, whenBlocked: [] },
          claudeRotation: [{ account: primary, reviewEligible: true, resetAt: now + 3_600_000, sevenDayUsed: 0.2 }] }));
      }
      const initialIo = { stateRoot: dir, claudeIdentity: () => login, cached: () => 'unknown' as const,
        accountCapPercent: () => 100, rows: () => [{ provider: 'claude', usedPercent: 0, status: 'ok' }] };
      assert.equal(liveWeeklyUsableAt(initialIo, now, primary)(50, 'claude'), true, 'verified measurement admits placement');
      login = lost ? null : { email: 'new@example.test', orgId: 'new-org' };
      signedIn = !lost;
      const io = { stateRoot: dir, claudeIdentity: () => login, cached: () => 'unknown' as const,
        accountCapPercent: () => 100, rows: () => [{ provider: 'claude', usedPercent: 0, status: 'ok' }] };
      const weekly = () => liveWeeklyUsableAt(io, now + 1, primary)(50, 'claude');
      let probes = 0;
      const refresh = () => liveClaudeAccounts({ ...deps, probe: () => { probes++; return null; } }, policy, hands, now + 1);
      if (weeklyFirst) assert.equal(weekly(), false, 'weekly first rejects the previous login');
      refresh();
      if (!lost) {
        assert.equal(probes, 1, 'replacement login was probed and failed');
        assert.equal(JSON.parse(readFileSync(claudeFuelPath(dir), 'utf8'))[primary], undefined, 'failed switch probe removed old sample');
      } else {
        assert.equal(probes, 0, 'a logged-out home is not probed');
      }
      assert.equal(weekly(), false, 'weekly after account refresh rejects identity-free fallback');
      assert.ok(weeklyPlacementBlock('claude-acp', { weeklyCapPercent: 50, weeklyUsageProvider: 'claude' }, io)?.includes('unmeasured'),
        'placement refuses the stale quota');
    }
    // Missing or damaged fuel cannot be replaced by identity-free usage. Reading does not repair it.
    for (const damaged of [false, true]) {
      const dir = join(ctx.universeRoot, `damaged-${damaged}`);
      const path = claudeFuelPath(dir);
      if (damaged) { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, '{broken'); }
      const io = { stateRoot: dir, claudeIdentity: () => identity, cached: () => 'unknown' as const,
        accountCapPercent: () => 100, rows: () => [{ provider: 'claude', usedPercent: 0, status: 'ok' }] };
      assert.ok(weeklyPlacementBlock('claude-acp', { weeklyCapPercent: 50, weeklyUsageProvider: 'claude' }, io)?.includes('unmeasured'));
      if (damaged) assert.equal(readFileSync(path, 'utf8'), '{broken');
    }
    ctx.recorder.event('identity-checks', { alias: 'measured and selected', staleFallback: 'refused in both reader orders' });
    return { ok: true };
  },
}];
