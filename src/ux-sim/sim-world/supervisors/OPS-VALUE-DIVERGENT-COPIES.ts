import { spawnSync } from 'node:child_process';
import type { SimWorldScenario } from '../types.js';

// Run readers in a new process: their caches and state root belong to this universe from startup.
const program = `
  try {
  const { setOpsValue } = await import('./src/kit/ops-values/live.ts');
  const stateRoot = process.env.ELANOUS_STATE_DIR;
  (await import('./src/kit/ops-values/live.ts')).syncSnapshot({stateRoot});
  const daily = 'llm/accounts.yaml#providers.openrouter.accounts.default.daily_credit_budget';
  const cap = 'llm/accounts.yaml#providers.grok.weekly_cap_percent';
  const write = (key, value, by, why) => setOpsValue({key, value, by, why}, {stateRoot});
  for (const [key, value, by, why] of [[daily, 37, 'CROWN', 'CEO «Synthetic budget»'], [cap, 61, 'GUARDIAN', 'Synthetic cap']]) {
    const result = await write(key, value, by, why);
    if (!result.ok) throw Error('write refused: ' + JSON.stringify(result));
  }
  const invalid = await write(cap, 101, 'GUARDIAN', 'Invalid synthetic cap');
  if (invalid.ok) throw Error('invalid cap accepted');
  const { readLlmPackRaw } = await import('./src/kit/resource-facts/llm-pack.ts');
  const { effectivePolicy, DEFAULT_ALLOC_POLICY } = await import('./src/allocation/policy.ts');
  const { loadReviewMixPolicy } = await import('./src/kit/review-mix/index.ts');
  const { raw, errors } = readLlmPackRaw();
  if (!raw) throw Error(JSON.stringify(errors));
  const providers = raw.accounts.providers;
  const policy = effectivePolicy([]);
  const values = {
    accountBudget: providers.openrouter.accounts.default.daily_credit_budget,
    defaultBudget: DEFAULT_ALLOC_POLICY.providers.openrouter.dailyUsd,
    defaultPaid: DEFAULT_ALLOC_POLICY.paidDailyCapUsd,
    budget: policy.providers.openrouter.dailyUsd,
    paid: policy.paidDailyCapUsd,
    accountCap: providers.grok.weekly_cap_percent,
    subscriptionCap: providers.grok.accounts.default.subscription_cap_percent,
    reviewRawCap: raw.uses.uses.review.blocked.grok.weekly_cap_percent,
    defaultCap: DEFAULT_ALLOC_POLICY.providers.grok.windowCapPct,
    allocCap: policy.providers.grok.windowCapPct,
    reviewCap: loadReviewMixPolicy().grokCapPercent,
  };
  const expected = {accountBudget:37, defaultBudget:37, defaultPaid:37, budget:37, paid:37,
    accountCap:61, subscriptionCap:61, reviewRawCap:61, defaultCap:61, allocCap:61, reviewCap:61};
  if (JSON.stringify(values) !== JSON.stringify(expected)) throw Error(JSON.stringify({expected, values}));
  const changed = await write(cap, 90, 'GUARDIAN', 'Synthetic higher account cap');
  if (!changed.ok) throw Error('write refused: ' + JSON.stringify(changed));
  const reread = readLlmPackRaw().raw;
  const observed = reread.uses.uses.review.blocked.grok.weekly_cap_percent;
  if (observed !== 70) throw Error('expected review cap 70 after account raised to 90; observed ' + observed);
  const reviewKey = 'llm/review.yaml#review.blocked.grok.weekly_cap_percent';
  const reviewChanged = await write(reviewKey, 73, 'GUARDIAN', 'Synthetic review cap');
  if (!reviewChanged.ok) throw Error('write refused: ' + JSON.stringify(reviewChanged));
  const checkReviewCaps = (expectedCap, context) => {
    const reviewRawCap = readLlmPackRaw().raw.uses.uses.review.blocked.grok.weekly_cap_percent;
    const reviewCap = loadReviewMixPolicy().grokCapPercent;
    if (reviewRawCap !== expectedCap || reviewCap !== expectedCap) {
      throw Error(context + ': expected raw and review-mix caps ' + expectedCap + '; observed raw ' + reviewRawCap + ', review-mix ' + reviewCap);
    }
  };
  checkReviewCaps(73, 'review cap changed with account cap 90');
  const lowered = await write(cap, 61, 'GUARDIAN', 'Synthetic lower account cap');
  if (!lowered.ok) throw Error('write refused: ' + JSON.stringify(lowered));
  checkReviewCaps(61, 'account cap below changed review cap 73');
  console.log(JSON.stringify(values));
  } catch (error) { console.error(error.message); process.exitCode = 1; }
`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'OPS-VALUE-DIVERGENT-COPIES',
  title: 'Ledger values reach every allocation and review reader',
  async run(ctx) {
    const child = spawnSync(process.execPath, ['-e', program], {
      cwd: process.cwd(), timeout: 30000, encoding: 'utf8',
      env: { ...process.env, ELANOUS_STATE_DIR: ctx.universeRoot, ELANOUS_STATE_DIR_SOURCE: 'explicit', ELANOUS_CONFIG_DIR: ctx.universeRoot },
    });
    if (child.status !== 0) return { ok: false, reason: 'Ledger readers diverged', diff: JSON.stringify({ status: child.status, stdout: child.stdout, stderr: child.stderr, error: child.error?.message }) };
    ctx.recorder.event('ops-values.readers', JSON.parse(child.stdout.trim()));
    return { ok: true };
  },
}];
