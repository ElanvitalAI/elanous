// ACP-PARITY-FUEL-LEDGER (ACP-PARITY matrix rows 35 · 36) — the ACP-brained subscriptions (claude · agy) feed the guardian fuel
// ledger next to codex and grok, and the subscription advisor takes their windows as inputs. Both read the #42189 usage
// snapshot rows (one reader — acpWindowRows), never a second `/usage` parse. Expectations are literals, not product constants.
import { beforeEach, describe, expect, test } from 'bun:test';
import { join, resolve } from 'node:path';
import { collectUnifiedUsage, resetAcpUsageCacheForTest, type UnifiedUsageDeps } from '../src/budget/unified-usage';
import { planFuelPhase } from '../src/guardian-agent/fuel-phase';
import { lintPack, subscriptionWindowOrder, type LlmAccountPack } from '../src/kit/resource-facts/llm-accounts';
import { composeLlmAccounts, readLlmPackRaw } from '../src/kit/resource-facts/llm-pack';
import { acpSubscriptionWindows, subscriptionAdvisorLedgerInput } from '../src/model-tier/subscription-advisor-ledger';
import type { LogStoreRow } from '../src/mss/logging/log-store';
import type { LlmStateEvent } from '../src/resource-ledger/llm-policy-events';
import { acpAccountKey, acpWindowRows, llmUsageSnapshotFromReport, type LlmUsageSnapshot } from '../src/statusline/sources/llm-usage';

const NOW = Date.parse('2026-12-03T03:00:00Z');
const at = new Date(NOW);

const pack = (): LlmAccountPack => {
  const r = lintPack({
    version: 1,
    providers: {
      'openai-codex': { accounts: { team: { subscription_cap_percent: 100, credits: false } } },
      grok: { accounts: { default: { subscription_cap_percent: 80, credits: false } } },
      openrouter: { accounts: { default: { subscription_cap_percent: null, credits: true, daily_credit_budget: 300, credit_floor: 5 } } },
    },
    acp_windows: { claude: { subscription_cap_percent: 95 }, agy: { subscription_cap_percent: 95 } },
  });
  expect(r.errors).toEqual([]);
  return r.pack!;
};

const usageRows = [
  { provider: 'codex', account: 'team', usedPercent: 50, status: 'ok' as const },
  { provider: 'grok', account: 'default', usedPercent: 70, status: 'ok' as const },
  { provider: 'claude', account: 'all models', usedPercent: 20, status: 'ok' as const },
  { provider: 'agy', account: 'Gemini Models', usedPercent: 90, status: 'ok' as const },
  { provider: 'agy', account: 'Claude and GPT models', usedPercent: null, status: 'error' as const },
];

beforeEach(() => { resetAcpUsageCacheForTest(); });

describe('one reader of the snapshot rows', () => {
  test('pool names become ledger keys · a failed read is no number', () => {
    expect(acpAccountKey('Gemini Models')).toBe('gemini-models');
    expect(acpAccountKey('Claude and GPT models')).toBe('claude-and-gpt-models');
    expect(acpAccountKey('  ')).toBe('default');
    expect(acpWindowRows(usageRows).map(r => [r.brain, r.key, r.usedPercent])).toEqual([
      ['claude', 'all-models', 20], ['agy', 'gemini-models', 90], ['agy', 'claude-and-gpt-models', null],
    ]);
  });
});

describe('the pack states the ACP caps from the stop lines it already has', () => {
  test('shipped pack: claude = claude_code.fuel.stop_at (0.80 → 80) · agy = strictest group stop_at (0.95 → 95)', () => {
    const raw = readLlmPackRaw(join(resolve(import.meta.dir, '..'), 'graphs', 'policies', 'llm'));
    expect(raw.errors).toEqual([]);
    const view = composeLlmAccounts(raw.raw!);
    expect(view.acp_windows).toEqual({ claude: { subscription_cap_percent: 80 }, agy: { subscription_cap_percent: 95 } });
    const r = lintPack(view);
    expect(r.errors).toEqual([]);
    // 출처: graphs/policies/llm/hands.yaml (Claude 0.80, #45970) and accounts.yaml (AGY 0.95), as used percentages.
    expect(r.pack!.acpWindows).toEqual({ claude: { capPercent: 80 }, agy: { capPercent: 95 } }); // 출처: #45970 and graphs/policies/llm/accounts.yaml
  });
  test('lint refuses a brain that is also a provider and a cap out of range', () => {
    const bad = lintPack({ version: 1, providers: { grok: { accounts: { default: { subscription_cap_percent: 80 } } } },
      acp_windows: { grok: { subscription_cap_percent: 90 }, agy: { subscription_cap_percent: 120 } } });
    expect(bad.pack).toBeNull();
    expect(bad.errors).toContain('acp_windows.grok is also a providers.grok section (one window table per payer)');
    expect(bad.errors).toContain('acp_windows.agy.subscription_cap_percent must be 0..100');
  });
});

describe('guardian fuel ledger (row 35)', () => {
  test('claude · agy pools get levels next to codex · grok, and the four brains order by remaining window', () => {
    const plan = planFuelPhase({ pack: pack(), revision: 'r', prev: null, usage: usageRows, credits: {}, maintenance: false, ceoApproved: [], now: at, day: '2026-12-03' });
    expect(plan.state.levels['claude:all-models']).toMatchObject({ level: 'L0', remainingPercent: 75 });
    expect(plan.state.levels['agy:gemini-models']).toMatchObject({ level: 'L2', remainingPercent: 5 });
    expect(plan.state.levels['openai-codex:team']).toMatchObject({ level: 'L0', remainingPercent: 50 });
    expect(plan.state.levels['grok:default']).toMatchObject({ level: 'L1', remainingPercent: 10 });
    expect(plan.noFact).toContain('agy:claude-and-gpt-models');
    expect(plan.state.levels['agy:claude-and-gpt-models']).toMatchObject({ level: 'L0', remainingPercent: null });
    expect(plan.windowOrder).toEqual([
      { brain: 'claude', remainingPercent: 75 },
      { brain: 'openai-codex', remainingPercent: 50 },
      { brain: 'grok', remainingPercent: 10 },
      { brain: 'agy', remainingPercent: 5 },
    ]);
    expect(plan.transitions.some(t => t.target === 'agy:gemini-models' && t.to === 'L2')).toBe(true);
  });

  test('an exhausted ACP pool is L3 at the pack cap (95 % used), not at 100 %', () => {
    const plan = planFuelPhase({ pack: pack(), revision: 'r', prev: null, usage: [{ provider: 'claude', account: 'default', usedPercent: 96, status: 'ok' }], credits: {}, maintenance: false, ceoApproved: [], now: at, day: '2026-12-03' });
    expect(plan.state.levels['claude:default']!.level).toBe('L3');
  });

  test('a pool the snapshot stopped carrying (CLI gone · logged out) holds its last level and is warned', () => {
    const prev: LlmStateEvent = { event: 'llm-state', at: new Date(NOW - 60_000).toISOString(), by: 'GUARDIAN', revision: 'r', phase: 'normal', phaseSince: new Date(NOW - 3_600_000).toISOString(),
      pendingPhase: null, maintenance: false, levels: { 'claude:fable': { level: 'L1', since: new Date(NOW - 3_600_000).toISOString(), remainingPercent: 20 } } };
    const plan = planFuelPhase({ pack: pack(), revision: 'r', prev, usage: [], credits: {}, maintenance: false, ceoApproved: [], now: at, day: '2026-12-03' });
    expect(plan.state.levels['claude:fable']).toMatchObject({ level: 'L1', remainingPercent: 20 });
    expect(plan.noFact).toContain('claude:fable');
  });

  test('no acp_windows in the pack = no ACP level (a hand-built pack keeps its old ledger)', () => {
    const p = { ...pack() } as { -readonly [K in keyof LlmAccountPack]: LlmAccountPack[K] };
    delete p.acpWindows;
    const plan = planFuelPhase({ pack: p, revision: 'r', prev: null, usage: usageRows, credits: {}, maintenance: false, ceoApproved: [], now: at, day: '2026-12-03' });
    expect(Object.keys(plan.state.levels).filter(k => k.startsWith('claude:') || k.startsWith('agy:'))).toEqual([]);
    expect(subscriptionWindowOrder(p, plan.state.levels).map(w => w.brain)).toEqual(['openai-codex', 'grok']);
  });

  test('end to end: the #42189 collector rows → status snapshot → the fuel ledger', async () => {
    const deps: UnifiedUsageDeps = {
      now: () => NOW, listCodexAccounts: () => [], resolveGrokCredential: () => null, openRouterKey: () => undefined, zaiKey: () => undefined, resolveClaudeToken: () => null,
      readAcpUsage: async (backend) => backend === 'agy'
        ? { pools: [{ pool: 'Gemini Models', window: 'five_hour', remainingPct: 40, resetAt: '2026-12-03T05:00:00.000Z' }] }
        : { pools: [{ pool: 'all models', window: 'five_hour', remainingPct: 88, resetAt: '2026-12-03T06:00:00.000Z' }] },
    };
    const snap = llmUsageSnapshotFromReport(await collectUnifiedUsage(deps), NOW);
    const plan = planFuelPhase({ pack: pack(), revision: 'r', prev: null, usage: snap.accounts, credits: {}, maintenance: false, ceoApproved: [], now: at, day: '2026-12-03' });
    expect(plan.state.levels['agy:gemini-models']).toMatchObject({ remainingPercent: 35 });
    expect(plan.state.levels['claude:all-models']).toMatchObject({ remainingPercent: 83 });
  });
});

describe('subscription advisor (row 36 · SUB-QUOTA-SENSE)', () => {
  const fresh: LlmUsageSnapshot = { ts: NOW - 60_000, accounts: [
    { provider: 'agy', account: 'Gemini Models', usedPercent: 90, resetsAt: NOW + 3_600_000, status: 'ok' },
    { provider: 'claude', account: 'all models', usedPercent: 30, status: 'ok' },
    { provider: 'codex', account: 'team', usedPercent: 10, status: 'ok' },
  ] };
  const logRow = (billingProvider: string, id: number): LogStoreRow => ({ id, ts: new Date(NOW - 3_600_000).toISOString(), ts_ms: NOW - 3_600_000, level: 'info', instance: 't', surface: 'tui',
    category: 'llm.usage', event: 'llm-usage', session_id: null, trace_id: null, data: JSON.stringify({ billingProvider, billing: 'subscription' }) });

  test('ACP windows from the snapshot · stale snapshot = unknown remaining (never invented)', () => {
    expect(acpSubscriptionWindows(fresh, NOW)).toEqual([
      { provider: 'acp:agy', account: 'gemini-models', remaining: 0.1, resetsAtMs: NOW + 3_600_000 },
      { provider: 'acp:claude', account: 'all-models', remaining: 0.7 },
    ]);
    expect(acpSubscriptionWindows({ ...fresh, ts: NOW - 3_600_000 }, NOW)).toEqual([
      { provider: 'acp:agy', account: 'gemini-models' },
      { provider: 'acp:claude', account: 'all-models' },
    ]);
    expect(acpSubscriptionWindows(null, NOW)).toEqual([]);
  });

  test('the advisor input carries claude · agy windows and their subscription calls next to codex', () => {
    const rows = [logRow('acp:agy', 1), logRow('acp:agy', 2), logRow('acp:claude', 3), logRow('openai-codex', 4)];
    const input = subscriptionAdvisorLedgerInput({
      readRunLogs: (q) => (q.exactCategories?.includes('llm.usage') ? rows : []),
      readSnapshot: (() => ({ candidates: [], active: null, selection: 'shadow', readAtMs: NOW })) as never,
      readUsageSnapshot: () => fresh,
      now: () => NOW,
    });
    expect(input.windows.map(w => `${w.provider}|${w.account}|${w.remaining}`)).toEqual(['acp:agy|gemini-models|0.1', 'acp:claude|all-models|0.7']);
    expect(input.usage.map(u => `${u.provider}|${u.monthlyCalls}`)).toEqual(['openai-codex|1', 'acp:claude|1', 'acp:agy|2']);
  });

  test('no snapshot file = the advisor input is the codex-only one it was', () => {
    const input = subscriptionAdvisorLedgerInput({
      readRunLogs: () => [],
      readSnapshot: (() => ({ candidates: [], active: null, selection: 'shadow', readAtMs: NOW })) as never,
      readUsageSnapshot: () => null,
      now: () => NOW,
    });
    expect(input.windows).toEqual([]);
    expect(input.usage).toEqual([]);
  });
});
