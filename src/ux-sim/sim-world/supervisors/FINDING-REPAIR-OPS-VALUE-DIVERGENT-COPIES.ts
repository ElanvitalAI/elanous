import { spawnSync } from 'node:child_process';
import type { SimWorldScenario } from '../types.js';

// The historical fallback column is installed in a scratch pack: today's policy has no Grok reviewer.
// Quota rows and the other reviewers' availability are the only simulated signals.
const program = `
try {
  const { pinFixedReviewColumn } = await import('./src/kit/review-mix/fixed-column.fixture.ts');
  const restore = pinFixedReviewColumn();
  const { setOpsValue } = await import('./src/kit/ops-values/live.ts');
  const { liveReviewDecision, resetReviewSignalsMemo } = await import('./src/kit/review-mix/live.ts');
  const { readLlmPackRaw } = await import('./src/kit/resource-facts/llm-pack.ts');
  const stateRoot = process.env.ELANOUS_STATE_DIR;
  const account = 'llm/accounts.yaml#providers.grok.weekly_cap_percent';
  const review = 'llm/review.yaml#review.blocked.grok.weekly_cap_percent';
  const set = async (key, value) => {
    const result = await setOpsValue({key, value, by:'GUARDIAN', why:'Synthetic cap'}, {stateRoot});
    if (!result.ok) throw Error('write refused: ' + JSON.stringify(result));
  };
  const shipped = readLlmPackRaw().raw.uses.uses.review.blocked.grok.weekly_cap_percent;
  if (shipped !== 70) throw Error('expected shipped review cap 70, observed ' + shipped);
  for (const [accountCap, reviewCap, used, expected] of [
    [80, 70, 69, 'grok'], [80, 70, 70, null], [80, 70, 75, null],
    [60, 70, 60, null], [80, 65, 65, null], [90, 85, 84, 'grok'], [90, 85, 85, null],
  ]) {
    await set(account, accountCap); await set(review, reviewCap);
    resetReviewSignalsMemo();
    const d = liveReviewDecision(46006, { stateRoot, codexLevel: () => 'L3', geminiBlocked: () => 'out',
      loggedIn: () => false, probe: () => null,
      grokQuota: { cached: () => 'usable', accountCapPercent: () => accountCap,
        rows: () => [{provider:'grok', usedPercent:used, status:'ok'}] } });
    if (d.reviewer !== expected) throw Error('account=' + accountCap + ' review=' + reviewCap + ' usage=' + used + ': expected reviewer ' + expected + ', observed ' + d.reviewer);
  }
  restore();
  console.log('review cap cases passed');
} catch (error) { console.error(error.stack); process.exitCode = 1; }
`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FINDING-REPAIR-OPS-VALUE-DIVERGENT-COPIES',
  title: 'Grok review obeys both ledger ceilings',
  async run(ctx) {
    const child = spawnSync(process.execPath, ['-e', program], {
      cwd: process.cwd(), timeout: 30000, encoding: 'utf8',
      env: { ...process.env, ELANOUS_STATE_DIR: ctx.universeRoot, ELANOUS_STATE_DIR_SOURCE: 'explicit', ELANOUS_CONFIG_DIR: ctx.universeRoot },
    });
    if (child.status !== 0) return { ok: false, reason: 'Grok review cap', diff: JSON.stringify({ stdout: child.stdout, stderr: child.stderr, status: child.status }) };
    ctx.recorder.event('grok.review-cap', { result: child.stdout.trim() });
    return { ok: true };
  },
}];
