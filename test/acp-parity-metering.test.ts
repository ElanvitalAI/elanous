// ACP-PARITY-METERING (내부 문서 `ACP-PARITY` §2c) — an ACP turn is metered like a native subscription
// turn, and the vendor CLI's own `/usage` windows (agy · claude) show in the same usage report and status row.
// Expectations are literals, not product constants.
import { beforeEach, describe, expect, test } from 'bun:test';
import { collectUnifiedUsage, resetAcpUsageCacheForTest, type UnifiedUsageDeps } from '../src/budget/unified-usage';
import { billingRouteForProvider } from '../src/llm';
import { recordTurn, resetSessionMetrics } from '../src/status/metrics';
import { llmUsageSnapshotFromReport } from '../src/statusline/sources/llm-usage';
import { accountsRowLine } from '../src/tui/chat/status-rows';

const NOW = Date.parse('2026-12-03T03:00:00Z');
// Shapes captured 12-03: `agy -p /usage` (two pools × 5h/week) and `claude -p /usage` (week + session).
const AGY = { pools: [
  { pool: 'Gemini Models', window: 'five_hour' as const, remainingPct: 95, resetAt: '2026-12-03T05:00:00.000Z' },
  { pool: 'Gemini Models', window: 'week' as const, remainingPct: 60, resetAt: '2026-12-08T00:00:00.000Z' },
  { pool: 'Claude and GPT models', window: 'five_hour' as const, remainingPct: 100 },
] };
const CLAUDE = { pools: [
  { pool: 'all models', window: 'week' as const, remainingPct: 62, resetAt: '2026-12-09T02:00:00.000Z' },
  { pool: 'all models', window: 'five_hour' as const, remainingPct: 88, resetAt: '2026-12-03T06:00:00.000Z' },
] };

const quiet: UnifiedUsageDeps = {
  now: () => NOW,
  listCodexAccounts: () => [],
  resolveGrokCredential: () => null,
  openRouterKey: () => undefined,
  zaiKey: () => undefined,
  resolveClaudeToken: () => null,
};

beforeEach(() => { resetAcpUsageCacheForTest(); resetSessionMetrics(); });

describe('billing kind', () => {
  test('an ACP route is a subscription call (was «unknown»)', () => {
    expect(billingRouteForProvider('acp:agy', 'agy:gemini-4-hydrogen-high')).toBe('subscription');
    expect(billingRouteForProvider('acp:claude', 'claude:claude-sonnet-5-5')).toBe('subscription');
  });
});

describe('subscription windows from the vendor CLI', () => {
  test('agy pools become usage rows; claude without a readable OAuth token reads `claude -p /usage`', async () => {
    const asked: string[] = [];
    const report = await collectUnifiedUsage({ ...quiet, readAcpUsage: async (b) => { asked.push(b); return b === 'agy' ? AGY : CLAUDE; } });
    expect(asked.sort()).toEqual(['agy', 'claude']);
    const view = report.rows.filter((r) => r.provider === 'agy' || r.provider === 'claude').map((r) => ({
      provider: r.provider, account: r.accountName,
      used: r.credits.status === 'ok' ? r.credits.usedPercent : null,
      weekLeft: r.subscription.status === 'available' ? r.subscription.remainingPercent : null,
    }));
    expect(view).toEqual([
      // the Claude row means its week (its caps and curve are weekly) · the session stays in the observations
      { provider: 'claude', account: 'all models', used: 38, weekLeft: 62 },
      { provider: 'agy', account: 'Gemini Models', used: 40, weekLeft: 60 },
      { provider: 'agy', account: 'Claude and GPT models', used: 0, weekLeft: null },
    ]);
    expect(report.accountCounts.agy).toBe(2);
    expect(JSON.stringify(report.rows.find((r) => r.provider === 'claude')!.quotaObservations)).toContain('five_hour');
  });

  test('no CLI → no rows (0 rows ≠ 0% used); a failing CLI → one error row', async () => {
    const none = await collectUnifiedUsage({ ...quiet, readAcpUsage: async () => null });
    expect(none.rows.filter((r) => r.provider === 'agy' || r.provider === 'claude')).toEqual([]);
    const failing = await collectUnifiedUsage({ ...quiet, readAcpUsage: async () => { throw new Error('agy: not signed in'); } });
    expect(failing.rows.filter((r) => r.provider === 'agy').map((r) => r.credits)).toEqual([{ status: 'error', detail: 'agy: not signed in' }]);
  });

  test('the status row shows agy next to claude', async () => {
    const report = await collectUnifiedUsage({ ...quiet, readAcpUsage: async (b) => (b === 'agy' ? AGY : null) });
    const line = accountsRowLine({ snapshot: llmUsageSnapshotFromReport(report, NOW), nowMs: NOW }, 200);
    expect(line?.startsWith('agy ')).toBe(true);
    expect(line).toContain('Gemini Models 40%');
  });
});

describe('session cost', () => {
  test('an ACP turn is a known $0 turn, not an unpriced one', () => {
    const m = recordTurn({ model: 'agy:gemini-4-hydrogen-high', usage: { inputTokens: 1000, outputTokens: 20 }, seconds: 2 });
    expect([m.totalCostUsd, m.unpricedTurns, m.totalInputTokens]).toEqual([0, 0, 1000]);
  });
});
