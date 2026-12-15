import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { collectUnifiedUsage, type AcpUsagePools } from '../../../budget/unified-usage.js';
import { subscriptionAdvisorLedgerInput } from '../../../model-tier/subscription-advisor-ledger.js';
import { LogStore } from '../../../mss/logging/log-store.js';
import { llmUsageCachePath, llmUsageSnapshotFromReport, readLlmUsageSnapshot, writeLlmUsageSnapshot } from '../../../statusline/sources/llm-usage.js';
import type { SimWorldScenario } from '../types.js';

const { fixture } = parse(readFileSync(new URL('../../worlds/packs/ops/sub-quota-ledger.yaml', import.meta.url), 'utf8')) as {
  fixture: {
    observedAt: string;
    account: string;
    pool: string;
    windows: AcpUsagePools['pools'];
    inputTokens: number;
    outputTokens: number;
    legacyCalls: number;
    logs: string;
  };
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SUB-QUOTA-LEDGER',
  title: 'Quota observations and query failures remain distinguishable in the ledger',
  async run(ctx) {
    const now = Date.parse(fixture.observedAt);
    const report = await collectUnifiedUsage({
      now: () => now,
      listCodexAccounts: () => [],
      resolveClaudeToken: () => null,
      resolveGrokCredential: () => null,
      openRouterKey: () => undefined,
      zaiKey: () => undefined,
      readAcpUsage: async (backend) => {
        if (backend === 'claude') throw new Error('injected quota query failure');
        return { pools: fixture.windows };
      },
    });
    const snapshotPath = llmUsageCachePath(ctx.universeRoot);
    writeLlmUsageSnapshot(snapshotPath, llmUsageSnapshotFromReport(report, now));
    const store = new LogStore(join(ctx.universeRoot, fixture.logs), { instance: ctx.scenarioId });
    try {
      store.insertBatch([
        { billingProvider: 'acp:agy', account: fixture.account, pool: fixture.pool, window: 'five_hour',
          inputTokens: fixture.inputTokens, outputTokens: fixture.outputTokens },
        { billingProvider: 'openai-codex' },
      ].map((data) => ({
        surface: 'sim',
        rec: { category: 'llm.usage', event: 'llm-usage', ts: fixture.observedAt, data: { ...data, billing: 'subscription' } },
      })));
      const result = subscriptionAdvisorLedgerInput({
        now: () => now, readSnapshot: () => undefined, readUsageSnapshot: () => readLlmUsageSnapshot(snapshotPath),
        readRunLogs: (query) => store.query(query),
      });
      const rows = result.observed.quotaLedger ?? [];
      const windowsMatch = fixture.windows.every((expected) => rows.some((row) =>
        row.provider === 'acp:agy' && row.account === fixture.account && row.pool === expected.pool
        && row.window === expected.window && row.status === 'ok' && row.observedAtMs === now
        && row.remainingPercent === expected.remainingPct && row.resetsAtMs === Date.parse(expected.resetAt!)
        && (expected.window === 'five_hour'
          ? row.inputTokens === fixture.inputTokens && row.outputTokens === fixture.outputTokens
          : row.inputTokens === undefined && row.outputTokens === undefined)));
      const failure = rows.find((row) => row.provider === 'acp:claude');
      const failureMatches = failure?.status === 'error' && failure.account === fixture.account
        && failure.pool === null && failure.window === null && failure.observedAtMs === now
        && !Object.hasOwn(failure, 'remainingPercent') && !Object.hasOwn(failure, 'resetsAtMs');
      const legacy = result.usage.find((row) => row.provider === 'openai-codex');
      const legacyMatches = legacy?.monthlyCalls === fixture.legacyCalls
        && legacy.account === null && legacy.weeklyWindowExhaustions === null;
      ctx.recorder.event('quota-ledger', { rows, legacy, windowsMatch, failureMatches, legacyMatches });
      if (!windowsMatch || !failureMatches || !legacyMatches) {
        return { ok: false, diff: JSON.stringify({ windowsMatch, failureMatches, legacyMatches }) };
      }
      return { ok: true };
    } finally {
      store.close();
    }
  },
}];
