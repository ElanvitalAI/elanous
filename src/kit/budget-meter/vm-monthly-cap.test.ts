// VM-BUDGET-MONTHLY-CAP (0.4.3 P0 · GUARDIAN):
// Verifies monthly VM budget policy YAML (3,000,000 KRW) and Guardian's within-budget judge:
//   - 2,000,000 + 50,000 = 2,050,000 -> allow (0 cards)
//   - 2,400,000 + 100,000 = 2,500,000 (>80%) -> allow + OP warn card
//   - 2,900,000 + 200,000 = 3,100,000 (>100%) -> deny + OP / CEO card
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import {
  appendVmSpendRow,
  judgeVmStartBudget,
  loadVmBudgetPolicy,
  readMonthlyVmSpendKrw,
} from './vm-monthly-cap.js';

const REPO_ROOT = resolve(import.meta.dir, '../../..');
const temps: string[] = [];
afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

describe('VM-BUDGET-MONTHLY-CAP (3,000,000 KRW policy YAML + Guardian budget judge)', () => {
  const policy = loadVmBudgetPolicy();

  test('graphs/policies/vm-budget.yaml declares 3,000,000 KRW monthly cap and guardian rights.yaml links it', () => {
    expect(policy.monthlyCapKrw).toBe(3_000_000);
    expect(policy.warnRatio).toBe(0.8);
    expect(policy.crownRatio).toBe(1.0);
    expect(policy.warnCardTo).toBe('OP');
    expect(policy.overCapCardTo).toBe('OP');
    expect(policy.overCapCrownTo).toBe('CEO');

    const rightsDoc = parseYaml(
      readFileSync(join(REPO_ROOT, 'graphs/loop-agents/guardian/rights.yaml'), 'utf8'),
    ) as { vm_budget?: string };
    expect(rightsDoc.vm_budget).toBe('graphs/policies/vm-budget.yaml');
  });

  test('200만 + 5만 -> allow (0 cards); >80% -> allow + OP card; 290만 + 20만 -> deny + OP/CEO card', () => {
    // 1. 2,000,000 + 50,000 (10,000/h * 5h) = 2,050,000 <= 3,000,000 (68.3%) -> allow, 0 cards
    const ok = judgeVmStartBudget({
      policy,
      monthlyAccumulatedKrw: 2_000_000,
      request: { vm: 'burst-vm-1', hourlyRateKrw: 10_000, plannedHours: 5 },
    });
    expect(ok.allow).toBe(true);
    expect(ok.level).toBe('within-budget');
    expect(ok.projectedKrw).toBe(2_050_000);
    expect(ok.card).toBeNull();

    // 2. 2,350,000 + 150,000 = 2,500,000 (83.3% > 80%) -> allow + OP warning card
    const warn = judgeVmStartBudget({
      policy,
      monthlyAccumulatedKrw: 2_350_000,
      request: { vm: 'burst-vm-2', hourlyRateKrw: 50_000, plannedHours: 3 },
    });
    expect(warn.allow).toBe(true);
    expect(warn.level).toBe('warn-80pct');
    expect(warn.card).not.toBeNull();
    expect(warn.card?.to).toBe('OP');
    expect(warn.card?.crown).toBe(false);

    // 3. 2,900,000 + 200,000 (40,000/h * 5h) = 3,100,000 (>100%) -> deny + OP/CEO card
    const denied = judgeVmStartBudget({
      policy,
      monthlyAccumulatedKrw: 2_900_000,
      request: { vm: 'burst-vm-3', hourlyRateKrw: 40_000, plannedHours: 5 },
    });
    expect(denied.allow).toBe(false);
    expect(denied.level).toBe('over-cap-100pct');
    expect(denied.projectedKrw).toBe(3_100_000);
    expect(denied.card).not.toBeNull();
    expect(denied.card?.to).toBe('OP');
    expect(denied.card?.crown).toBe(true);
    expect(denied.card?.recipients).toContain('CEO');
  });

  test('alloc ledger sums only current calendar month spend and handles USD hourly rates', () => {
    const root = mkdtempSync(join(tmpdir(), 'vm-budget-monthly-'));
    temps.push(root);
    const now = new Date(Date.UTC(2026, 11, 10, 12, 0, 0));

    // Prior month spend (November) MUST NOT count toward December cap.
    appendVmSpendRow(root, { at: new Date(Date.UTC(2026, 10, 28, 10, 0, 0)).toISOString(), vm: 'old-vm', costKrw: 2_800_000 });
    // Current month spend (December): 2,000,000 KRW
    appendVmSpendRow(root, { at: new Date(Date.UTC(2026, 11, 2, 10, 0, 0)).toISOString(), vm: 'dec-vm-1', costKrw: 1_500_000 });
    appendVmSpendRow(root, { at: new Date(Date.UTC(2026, 11, 5, 10, 0, 0)).toISOString(), vm: 'dec-vm-2', costKrw: 500_000 });

    const acc = readMonthlyVmSpendKrw(root, now, policy);
    expect(acc).toBe(2_000_000);

    // USD rate: $10/h * 2h * 1400 KRW/USD = 28,000 KRW -> 2,028,000 <= 3,000,000 -> allowed
    const usdVerdict = judgeVmStartBudget({
      policy,
      monthlyAccumulatedKrw: acc,
      request: { vm: 'burst-usd', hourlyRateUsd: 10, plannedHours: 2 },
    });
    expect(usdVerdict.allow).toBe(true);
    expect(usdVerdict.plannedCostKrw).toBe(28_000);
  });
});
