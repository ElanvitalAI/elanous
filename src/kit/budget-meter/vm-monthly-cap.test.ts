// VM-BUDGET-MONTHLY-CAP (0.4.3 P0 · GUARDIAN):
// Verifies the monthly VM budget policy YAML (shipped 4,200,000 KRW · CEO 12-19 10:2x) and Guardian's within-budget judge —
// the scenarios below run on a pinned 3,000,000 KRW month (the rule, not the shipped number):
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

describe('VM-BUDGET-MONTHLY-CAP (policy YAML + Guardian budget judge)', () => {
  const shipped = loadVmBudgetPolicy();
  // the judge scenarios below are written against the 3,000,000 KRW month — the rule is tested on that pinned number; the shipped
  // cap (CEO 12-19 10:2x «세 상한도 ₩420만으로») is asserted once by name
  const policy = { ...shipped, monthlyCapKrw: 3_000_000 };

  test('graphs/policies/vm-budget.yaml declares the 4,200,000 KRW monthly cap (CEO 12-19 10:2x) and guardian rights.yaml links it', () => {
    expect(shipped.monthlyCapKrw).toBe(4_200_000);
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

  test('the shipped cap\'s exact edges (strictly greater): 80% = 3,360,000 no card · +1 OP warn · 100% = 4,200,000 allowed · +1 denied with OP/CEO card', () => {
    const at = (projected: number) => judgeVmStartBudget({ policy: shipped, monthlyAccumulatedKrw: projected - 10_000, request: { vm: 'edge', hourlyRateKrw: 10_000, plannedHours: 1 } });
    const warnAt = shipped.monthlyCapKrw * shipped.warnRatio; const capAt = shipped.monthlyCapKrw * shipped.crownRatio;
    expect([warnAt, capAt]).toEqual([3_360_000, 4_200_000]);
    expect([at(warnAt).allow, at(warnAt).card]).toEqual([true, null]);
    expect([at(warnAt + 1).allow, at(warnAt + 1).level, at(warnAt + 1).card?.to]).toEqual([true, 'warn-80pct', 'OP']);
    expect(at(capAt).allow).toBe(true);
    const over = at(capAt + 1);
    expect([over.allow, over.card?.crown]).toEqual([false, true]);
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
