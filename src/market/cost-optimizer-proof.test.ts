// COST-OPTIMIZER-PROOF (0.4.9 P1): unit tests verifying 7-day matched-workload measurement,
// Markdown table + English homepage draft (no pricing disclosure, gated awaiting approval),
// and fail-closed insufficient-evidence handling.
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  buildCostOptimizerProof,
  loadFuelSpendLedger,
  type FuelSpendLedgerRow,
} from './cost-optimizer-proof.js';

const temps: string[] = [];
afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

describe('COST-OPTIMIZER-PROOF (7-day subscription-first savings proof)', () => {
  test('computes matched before/after USD savings, subscription utilization, table, and English homepage draft', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cost-opt-proof-'));
    temps.push(dir);
    const ledgerPath = join(dir, 'fuel-spend.jsonl');
    const now = new Date('2026-12-01T10:00:00.000Z');

    const rows: FuelSpendLedgerRow[] = [
      // Out of 7-day window -> excluded
      { ts: '2026-11-20T00:00:00.000Z', runId: 'old-1', workloadKey: 'w-old', routingMode: 'api-only', paidCreditUsd: 99, subscriptionUsedUnits: 0, subscriptionCapUnits: 100 },
      // Matched workload 1
      { ts: '2026-11-26T09:00:00.000Z', runId: 'b-1', workloadKey: 'code-review', routingMode: 'api-only', paidCreditUsd: 18.0, subscriptionUsedUnits: 10, subscriptionCapUnits: 100 },
      { ts: '2026-11-29T09:00:00.000Z', runId: 'a-1', workloadKey: 'code-review', routingMode: 'subscription-first', paidCreditUsd: 4.5, subscriptionUsedUnits: 85, subscriptionCapUnits: 100 },
      // Matched workload 2
      { ts: '2026-11-27T11:00:00.000Z', runId: 'b-2', workloadKey: 'pr-fix', routingMode: 'api-only', paidCreditUsd: 22.0, subscriptionUsedUnits: 15, subscriptionCapUnits: 100 },
      { ts: '2026-11-30T11:00:00.000Z', runId: 'a-2', workloadKey: 'pr-fix', routingMode: 'subscription-first', paidCreditUsd: 5.5, subscriptionUsedUnits: 80, subscriptionCapUnits: 100 },
    ];
    writeFileSync(ledgerPath, `${rows.map((r) => JSON.stringify(r)).join('\n')}\n`, 'utf8');

    const loaded = loadFuelSpendLedger(ledgerPath);
    const report = buildCostOptimizerProof({
      rows: loaded,
      windowDays: 7,
      sourceCommand: 'elanous alloc report --window 7d --matched',
      now,
    });

    expect(report.status).toBe('proven');
    expect(report.publicationStatus).toBe('draft-awaiting-approval');
    expect(report.pricingDisclosed).toBe(false);
    expect(report.matchedWorkloads).toBe(2);
    expect(report.beforePaidCreditUsd).toBe(40.0);
    expect(report.afterPaidCreditUsd).toBe(10.0);
    expect(report.savedUsd).toBe(30.0);
    expect(report.savedPct).toBe(75.0);
    expect(report.beforeSubscriptionUtilizationPct).toBe(12.5);
    expect(report.afterSubscriptionUtilizationPct).toBe(82.5);
    expect(report.receiptSha256).toHaveLength(64);
    expect(report.markdownTable).toContain('$40.00');
    expect(report.markdownTable).toContain('$10.00');
    expect(report.homepageDraftEn).toContain('75.0%');
    expect(report.homepageDraftEn).toContain('draft awaiting explicit publication approval');
    expect(/[\uAC00-\uD7A3]/.test(report.homepageDraftEn)).toBe(false);
  });

  test('fails closed with insufficient-evidence when no matched before/after workloads exist', () => {
    const report = buildCostOptimizerProof({
      rows: [],
      windowDays: 7,
      sourceCommand: 'elanous alloc report --window 7d --matched',
      now: new Date('2026-12-01T10:00:00.000Z'),
    });
    expect(report.status).toBe('insufficient-evidence');
    expect(report.matchedWorkloads).toBe(0);
    expect(report.savedUsd).toBe(0);
    expect(report.homepageDraftEn).toContain('Measurement pending');
  });
});
