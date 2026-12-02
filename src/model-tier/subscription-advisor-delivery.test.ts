// SUBSCRIPTION-ADVISOR-SAVINGS-FU — grounded monthly savings (cited pricing + #39502 cost ledger) + weekly delivery cadence.
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LogStoreRow } from '../mss/logging/log-store.js';
import {
  adviseSubscriptions,
  computeGroundedMonthlySavings,
  type SubscriptionPlanPricing,
  type SubscriptionUsage,
  type SubscriptionWindow,
} from './subscription-advisor.js';
import {
  WEEK_WINDOW_MS,
  subscriptionAdvisorLedgerInput,
  summarizeCostLedgerForProvider,
} from './subscription-advisor-ledger.js';
import {
  defaultWeeklyAdvisorLedgerPath,
  deliverWeeklySubscriptionAdvice,
} from './subscription-advisor-delivery.js';

const roots: string[] = [];
afterEach(() => { for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true }); });

const FIXED_NOW = Date.parse('2026-11-22T06:00:00Z');
const HOUR_MS = 3_600_000; // 출처: #39501 1h epoch offset

function makeRow(data: unknown, ageMs = HOUR_MS, id = 1): LogStoreRow {
  const tsMs = FIXED_NOW - ageMs;
  return {
    id,
    ts: new Date(tsMs).toISOString(),
    ts_ms: tsMs,
    level: 'info',
    instance: 'test',
    surface: 'tui',
    category: 'llm.usage',
    event: 'llm-usage',
    session_id: null,
    trace_id: null,
    data: JSON.stringify(data),
  };
}

describe('SUBSCRIPTION-ADVISOR-SAVINGS-FU: grounded monthly savings and #39502 cost ledger wiring', () => {
  test('computes grounded monthly savings USD and ratio only when cited pricing justifies savings', () => {
    const cited: SubscriptionPlanPricing = {
      currentMonthlyUsd: 60, // 출처: #39501 test fixture plan price
      lowerTierMonthlyUsd: 20, // 출처: #39501 test fixture lower tier price
      higherTierMonthlyUsd: 200, // 출처: #39501 test fixture higher tier price
      source: 'operator-pricing-table-2026-11',
    };
    expect(computeGroundedMonthlySavings('downgrade', cited)).toEqual({
      estMonthlySavingsUsd: 40, // 출처: #39501 60 - 20 grounded delta
      estMonthlySavingsRatio: 0.6667, // 출처: #39501 40 / 60 rounded 4dp
      savingsBasis: 'pricing:operator-pricing-table-2026-11',
    });
    expect(computeGroundedMonthlySavings('cancel', cited)).toEqual({
      estMonthlySavingsUsd: 60, // 출처: #39501 full plan cancellation
      estMonthlySavingsRatio: 1,
      savingsBasis: 'pricing:operator-pricing-table-2026-11',
    });
    // Adding a second $60 seat ($120) saves $80/mo vs upgrading to $200.
    expect(computeGroundedMonthlySavings('add', cited)).toEqual({
      estMonthlySavingsUsd: 80, // 출처: #39501 200 - 2*60 grounded delta
      estMonthlySavingsRatio: 0.4, // 출처: #39501 80 / 200
      savingsBasis: 'pricing:operator-pricing-table-2026-11',
    });
    // When higher tier ($100) is cheaper than 2×$60 ($120), upgrade saves $20/mo.
    expect(computeGroundedMonthlySavings('upgrade', { ...cited, higherTierMonthlyUsd: 100 })).toEqual({ // 출처: #39501 cheaper-upgrade fixture
      estMonthlySavingsUsd: 20, // 출처: #39501 2*60 - 100 grounded delta
      estMonthlySavingsRatio: 0.1667, // 출처: #39501 20 / 120 rounded 4dp
      savingsBasis: 'pricing:operator-pricing-table-2026-11',
    });
    // Missing citation source → fail closed (no fabricated savings).
    expect(computeGroundedMonthlySavings('downgrade', { ...cited, source: '   ' })).toEqual({
      estMonthlySavingsUsd: null,
      estMonthlySavingsRatio: null,
    });
  });

  test('adviseSubscriptions sums grounded monthly savings in report and markdown while keeping ungrounded mode private', () => {
    const pricing: SubscriptionPlanPricing = {
      currentMonthlyUsd: 60, // 출처: #39501 test fixture plan price
      lowerTierMonthlyUsd: 20, // 출처: #39501 test fixture lower tier price
      source: 'operator-plan-ledger',
    };
    const windows: SubscriptionWindow[] = [{ provider: 'grok', account: 'main', remaining: 0.85 }]; // 출처: #39501 idle window
    const usage: SubscriptionUsage[] = [
      { provider: 'grok', account: 'main', weeklyWindowExhaustions: 0, monthlyWindowExhaustions: 0, monthlyPriceUsd: 60, monthlyCalls: 3, pricing }, // 출처: #39501 low-usage downgrade fixture
      { provider: 'glm', account: null, weeklyWindowExhaustions: 0, monthlyWindowExhaustions: 0, monthlyPriceUsd: 15, monthlyCalls: 0, pricing: { currentMonthlyUsd: 15, source: 'operator-plan-ledger' } }, // 출처: #39501 unused cancel fixture
    ];
    const report = adviseSubscriptions({ windows, usage, now: () => FIXED_NOW });
    expect(report.groundedMonthlySavingsUsd).toBe(55); // 출처: #39501 40 downgrade + 15 cancel
    expect(report.weeklySummaryMd).toContain('55.00 USD/월');
    expect(report.weeklySummaryMd).toContain('pricing:operator-plan-ledger');
  });

  test('connects #39502 cost ledger rows: sums known/actual USD and counts unknown-cost rows separately', () => {
    const rows: LogStoreRow[] = [
      makeRow({ billingProvider: 'openai-codex', billing: 'subscription', cost: { kind: 'known', usd: 12.5 } }, HOUR_MS, 1), // 출처: #39502 known cost row
      makeRow({ billingProvider: 'openai-codex', billing: 'api', cost: { kind: 'actual', usd: 4.25 } }, HOUR_MS * 2, 2), // 출처: #39502 actual cost row
      makeRow({ billingProvider: 'openai-codex', billing: 'subscription', cost: { kind: 'unknown' } }, HOUR_MS * 3, 3), // 출처: #39502 unknown cost row
      makeRow({ billingProvider: 'openai-codex', billing: 'subscription' }, HOUR_MS * 4, 4), // missing cost → unknown
      makeRow({ billingProvider: 'anthropic', billing: 'api', cost: { kind: 'known', usd: 99 } }, HOUR_MS, 5), // 출처: #39502 other provider excluded
    ];
    const summary = summarizeCostLedgerForProvider(rows, FIXED_NOW, 'openai-codex');
    expect(summary).toEqual({ measuredMonthlyUsd: 16.75, knownCostCalls: 2, unknownCostCalls: 2 }); // 출처: #39502 12.5 + 4.25

    const ledgerInput = subscriptionAdvisorLedgerInput({
      readRunLogs: (q) => (q.exactCategories?.includes('llm.usage') ? rows : []),
      readSnapshot: (() => ({
        candidates: [{ provider: 'openai-codex', account: 'codex-1', billing: 'subscription', window: { remaining: 0.9 } }],
        active: { provider: 'openai-codex', account: 'codex-1' },
        selection: 'shadow',
        readAtMs: FIXED_NOW,
      })) as never,
      now: () => FIXED_NOW,
      planPricing: {
        'openai-codex': { currentMonthlyUsd: 60, lowerTierMonthlyUsd: 20, source: 'operator-pricing-table' }, // 출처: #39501 plan pricing fixture
      },
    });
    expect(ledgerInput.observed.costLedger).toEqual({ measuredMonthlyUsd: 16.75, knownCostCalls: 2, unknownCostCalls: 2 }); // 출처: #39502 cost ledger summary
    expect(ledgerInput.usage[0]).toMatchObject({
      measuredMonthlyApiUsd: 16.75, // 출처: #39502 cost ledger summary
      unpricedMonthlyCalls: 2,
      monthlyPriceUsd: 60, // 출처: #39501 grounded monthly price
    });
  });
});

describe('SUBSCRIPTION-ADVISOR-SAVINGS-FU: weekly delivery cadence and Pro+ gate', () => {
  test('denies free tier before reading ledger, delivers once per 7-day window for pro, and retries after delivery failure', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sub-advisor-weekly-'));
    roots.push(dir);
    const ledgerPath = defaultWeeklyAdvisorLedgerPath(dir);
    let logReads = 0;
    const rows = [
      makeRow({ billingProvider: 'openai-codex', billing: 'subscription', cost: { kind: 'known', usd: 3.5 } }, HOUR_MS, 1), // 출처: #39502 measured row
    ];
    const readRunLogs = () => { logReads += 1; return rows; };
    const readSnapshot = (() => ({
      candidates: [{ provider: 'openai-codex', account: 'codex-1', billing: 'subscription', window: { remaining: 0.9 } }],
      active: { provider: 'openai-codex', account: 'codex-1' },
      selection: 'shadow',
      readAtMs: FIXED_NOW,
    })) as never;
    const planPricing: Record<string, SubscriptionPlanPricing> = {
      'openai-codex': { currentMonthlyUsd: 60, lowerTierMonthlyUsd: 20, source: 'operator-pricing-table' }, // 출처: #39501 grounded plan pricing
    };

    // 1) Free tier refused before reading logs or delivering.
    const delivered: string[] = [];
    const denied = await deliverWeeklySubscriptionAdvice({
      ledgerPath,
      membership: () => 'free',
      readRunLogs,
      readSnapshot,
      now: () => FIXED_NOW,
      planPricing,
      deliver: (md) => { delivered.push(md); return true; },
    });
    expect(denied.delivered).toBe(false);
    if (!denied.delivered) expect(denied.reason.startsWith('denied:')).toBe(true);
    expect(logReads).toBe(0);
    expect(delivered).toEqual([]);

    // 2) Delivery failure does not advance weekly ledger (retries cleanly on next tick).
    const failed = await deliverWeeklySubscriptionAdvice({
      ledgerPath,
      membership: () => 'pro',
      readRunLogs,
      readSnapshot,
      now: () => FIXED_NOW,
      planPricing,
      deliver: () => false,
    });
    expect(failed.delivered).toBe(false);
    if (!failed.delivered) expect(failed.reason).toBe('delivery-failed');

    // 3) Retry succeeds and records weekly delivery ledger.
    const first = await deliverWeeklySubscriptionAdvice({
      ledgerPath,
      membership: () => 'pro',
      readRunLogs,
      readSnapshot,
      now: () => FIXED_NOW,
      planPricing,
      deliver: (md) => { delivered.push(md); return true; },
    });
    expect(first.delivered).toBe(true);
    if (first.delivered) {
      expect(first.report.groundedMonthlySavingsUsd).toBe(40); // 출처: #39501 60 - 20 grounded savings
      expect(first.observed.costLedger?.measuredMonthlyUsd).toBe(3.5); // 출처: #39502 cost ledger sum
    }
    expect(delivered).toHaveLength(1);
    expect(delivered[0]).toContain('40.00 USD/월');

    // 4) Second attempt 1 day later is skipped (already delivered this week).
    const skipped = await deliverWeeklySubscriptionAdvice({
      ledgerPath,
      membership: () => 'pro',
      readRunLogs,
      readSnapshot,
      now: () => FIXED_NOW + 86_400_000, // 출처: #39501 1 day < 7d cadence
      planPricing,
      deliver: (md) => { delivered.push(md); return true; },
    });
    expect(skipped).toMatchObject({
      delivered: false,
      reason: 'already-delivered-this-week',
      lastDeliveredAtMs: FIXED_NOW,
    });
    expect(delivered).toHaveLength(1);

    // 5) After 7 full days, delivers the next weekly summary.
    const nextWeek = await deliverWeeklySubscriptionAdvice({
      ledgerPath,
      membership: () => 'pro',
      readRunLogs,
      readSnapshot,
      now: () => FIXED_NOW + WEEK_WINDOW_MS,
      planPricing,
      deliver: (md) => { delivered.push(md); return true; },
    });
    expect(nextWeek.delivered).toBe(true);
    expect(delivered).toHaveLength(2);
  });
});
