/**
 * VM-BUDGET-MONTHLY-CAP (0.4.3 P0 · GUARDIAN):
 * Monthly VM budget cap policy reader (3,000,000 KRW in `graphs/policies/vm-budget.yaml`) and
 * Guardian's "within budget" (`예산 안`) VM-start judge:
 *
 *   projected = monthlyAccumulatedKrw (from alloc ledger) + hourlyRate * plannedHours
 *   - projected <= monthlyCapKrw: ALLOWED under Guardian's action rights
 *       - if projected / monthlyCapKrw > warnRatio (80%): also emits an OP warning card
 *   - projected > monthlyCapKrw (100%): DENIED under Guardian's action rights + emits OP / CEO card
 *
 * Fail-closed on unreadable policy, negative/non-finite spend, or missing hourly rate.
 */
import { withOpsValuesText } from '../ops-values/reader.js';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { foldAllocations, since, usdOf } from '../../allocation/fold.js';
import { readResourceLedger } from '../../resource-ledger/resource-ledger.js';

export interface VmBudgetPolicy {
  readonly currency: string;
  readonly monthlyCapKrw: number;
  readonly warnRatio: number;
  readonly crownRatio: number;
  readonly krwPerUsd: number;
  readonly defaultPlannedHours: number;
  readonly warnCardTo: string;
  readonly overCapCardTo: string;
  readonly overCapCrownTo: string;
}

export const VM_BUDGET_POLICY_PATH = resolve(import.meta.dir, '../../../graphs/policies/vm-budget.yaml');

export function parseVmBudgetPolicy(text: string): VmBudgetPolicy {
  const raw = parseYaml(text) as Record<string, unknown> | null;
  if (!raw || raw.schema !== 'vm-budget/1') {
    throw new Error('vm-budget policy: schema must be vm-budget/1');
  }
  const num = (key: string, min: number): number => {
    const v = raw[key];
    if (typeof v !== 'number' || !Number.isFinite(v) || v < min) {
      throw new Error(`vm-budget policy: invalid ${key}`);
    }
    return v;
  };
  const str = (key: string): string => {
    const v = raw[key];
    if (typeof v !== 'string' || !v.trim()) throw new Error(`vm-budget policy: invalid ${key}`);
    return v.trim();
  };
  const monthlyCapKrw = num('monthly_cap_krw', 1);
  const warnRatio = num('warn_ratio', 0.01);
  const crownRatio = num('crown_ratio', 0.01);
  if (warnRatio > crownRatio) {
    throw new Error('vm-budget policy: warn_ratio cannot exceed crown_ratio');
  }
  const defaultPlannedHours = raw.default_planned_hours === undefined ? 4 : num('default_planned_hours', 0.1);
  return {
    currency: str('currency'),
    monthlyCapKrw,
    warnRatio,
    crownRatio,
    krwPerUsd: num('krw_per_usd', 1),
    defaultPlannedHours,
    warnCardTo: str('warn_card_to').toUpperCase(),
    overCapCardTo: str('over_cap_card_to').toUpperCase(),
    overCapCrownTo: str('over_cap_crown_to').toUpperCase(),
  };
}

export function loadVmBudgetPolicy(path = VM_BUDGET_POLICY_PATH, stateRoot?: string): VmBudgetPolicy {
  return parseVmBudgetPolicy(withOpsValuesText('vm-budget.yaml', readFileSync(path, 'utf8'), { stateRoot }));
}

export interface VmSpendRow {
  readonly at: string;
  readonly vm: string;
  readonly costKrw?: number;
  readonly costUsd?: number;
  readonly hours?: number;
  readonly hourlyRateKrw?: number;
  readonly hourlyRateUsd?: number;
}

export const vmSpendLedgerPath = (stateRoot: string): string => join(stateRoot, 'allocation', 'vm-spend.jsonl');

export function appendVmSpendRow(stateRoot: string, row: VmSpendRow): void {
  const path = vmSpendLedgerPath(stateRoot);
  mkdirSync(dirname(path), { recursive: true });
  appendFileSync(path, `${JSON.stringify(row)}\n`, 'utf8');
}

export function vmSpendRowKrw(row: VmSpendRow, policy: VmBudgetPolicy): number {
  if (typeof row.costKrw === 'number' && Number.isFinite(row.costKrw) && row.costKrw >= 0) return row.costKrw;
  if (typeof row.costUsd === 'number' && Number.isFinite(row.costUsd) && row.costUsd >= 0) return row.costUsd * policy.krwPerUsd;
  if (typeof row.hours === 'number' && Number.isFinite(row.hours) && row.hours >= 0) {
    if (typeof row.hourlyRateKrw === 'number' && Number.isFinite(row.hourlyRateKrw) && row.hourlyRateKrw >= 0) {
      return row.hours * row.hourlyRateKrw;
    }
    if (typeof row.hourlyRateUsd === 'number' && Number.isFinite(row.hourlyRateUsd) && row.hourlyRateUsd >= 0) {
      return row.hours * row.hourlyRateUsd * policy.krwPerUsd;
    }
  }
  return 0;
}

/** Sum VM spend rows belonging to the calendar month of `now` (YYYY-MM). */
export function sumMonthlyVmSpendKrw(rows: readonly VmSpendRow[], now: Date, policy: VmBudgetPolicy): number {
  const ym = now.toISOString().slice(0, 7);
  let total = 0;
  for (const row of rows) {
    if (typeof row.at === 'string' && row.at.slice(0, 7) === ym) {
      total += vmSpendRowKrw(row, policy);
    }
  }
  return total;
}

/**
 * Read current-month accumulated VM spend from the allocation ledger (`<stateRoot>/allocation/vm-spend.jsonl`
 * plus any metered USD host/VM rows folded from the shared resource ledger when present).
 */
export function readMonthlyVmSpendKrw(stateRoot: string, now: Date, policy: VmBudgetPolicy): number {
  let total = 0;
  const path = vmSpendLedgerPath(stateRoot);
  if (existsSync(path)) {
    const rows: VmSpendRow[] = readFileSync(path, 'utf8')
      .split('\n')
      .filter(Boolean)
      .flatMap((line) => {
        try {
          return [JSON.parse(line) as VmSpendRow];
        } catch {
          return [];
        }
      });
    total += sumMonthlyVmSpendKrw(rows, now, policy);
  }
  try {
    const monthStart = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1);
    const events = readResourceLedger(stateRoot);
    const rows = since(foldAllocations(events, now), monthStart);
    for (const row of rows) {
      if (row.resource.type === 'host') {
        const costUsd = usdOf(row);
        if (Number.isFinite(costUsd) && costUsd > 0) {
          total += costUsd * policy.krwPerUsd;
        }
      }
    }
  } catch {
    // Resource ledger absent in isolated test roots -> rely on vm-spend.jsonl
  }
  return total;
}

export interface VmStartBudgetRequest {
  readonly vm: string;
  readonly hourlyRateKrw?: number;
  readonly hourlyRateUsd?: number;
  readonly plannedHours: number;
}

export interface VmBudgetCard {
  readonly kind: 'op-warn-80pct' | 'over-cap-100pct';
  readonly to: string;
  readonly crown: boolean;
  readonly recipients: readonly string[];
  readonly title: string;
  readonly detail: string;
}

export interface VmBudgetJudgment {
  readonly allow: boolean;
  readonly level: 'within-budget' | 'warn-80pct' | 'over-cap-100pct' | 'invalid';
  readonly monthlyAccumulatedKrw: number;
  readonly plannedCostKrw: number;
  readonly projectedKrw: number;
  readonly monthlyCapKrw: number;
  readonly projectedRatio: number;
  readonly reason: string;
  readonly card: VmBudgetCard | null;
}

/**
 * Guardian's deterministic VM-start budget judge:
 *   monthlyAccumulatedKrw + hourlyRate * plannedHours <= monthlyCapKrw -> allow=true
 *   projected / cap > 80% -> OP warning card
 *   projected / cap > 100% -> allow=false + OP / CEO decision card
 */
export function judgeVmStartBudget(input: {
  readonly policy: VmBudgetPolicy;
  readonly monthlyAccumulatedKrw: number;
  readonly request: VmStartBudgetRequest;
}): VmBudgetJudgment {
  const { policy, monthlyAccumulatedKrw, request } = input;
  if (!Number.isFinite(monthlyAccumulatedKrw) || monthlyAccumulatedKrw < 0) {
    return {
      allow: false,
      level: 'invalid',
      monthlyAccumulatedKrw: 0,
      plannedCostKrw: 0,
      projectedKrw: 0,
      monthlyCapKrw: policy.monthlyCapKrw,
      projectedRatio: 0,
      reason: 'monthly accumulated spend is invalid (fail-closed)',
      card: {
        kind: 'over-cap-100pct',
        to: policy.overCapCardTo,
        crown: false,
        recipients: [policy.overCapCardTo],
        title: `[VM 예산 판단 불가] ${request.vm}`,
        detail: '월 누적 VM 비용을 읽지 못해 안전 차단(fail-closed)',
      },
    };
  }
  if (!Number.isFinite(request.plannedHours) || request.plannedHours <= 0) {
    return {
      allow: false,
      level: 'invalid',
      monthlyAccumulatedKrw,
      plannedCostKrw: 0,
      projectedKrw: monthlyAccumulatedKrw,
      monthlyCapKrw: policy.monthlyCapKrw,
      projectedRatio: monthlyAccumulatedKrw / policy.monthlyCapKrw,
      reason: 'plannedHours must be a positive finite number (fail-closed)',
      card: null,
    };
  }

  let hourlyKrw: number | null = null;
  if (typeof request.hourlyRateKrw === 'number' && Number.isFinite(request.hourlyRateKrw) && request.hourlyRateKrw >= 0) {
    hourlyKrw = request.hourlyRateKrw;
  } else if (typeof request.hourlyRateUsd === 'number' && Number.isFinite(request.hourlyRateUsd) && request.hourlyRateUsd >= 0) {
    hourlyKrw = request.hourlyRateUsd * policy.krwPerUsd;
  }
  if (hourlyKrw === null) {
    return {
      allow: false,
      level: 'invalid',
      monthlyAccumulatedKrw,
      plannedCostKrw: 0,
      projectedKrw: monthlyAccumulatedKrw,
      monthlyCapKrw: policy.monthlyCapKrw,
      projectedRatio: monthlyAccumulatedKrw / policy.monthlyCapKrw,
      reason: 'hourlyRateKrw or hourlyRateUsd is required (fail-closed)',
      card: null,
    };
  }

  const plannedCostKrw = Math.round(hourlyKrw * request.plannedHours);
  const projectedKrw = Math.round(monthlyAccumulatedKrw + plannedCostKrw);
  const projectedRatio = projectedKrw / policy.monthlyCapKrw;
  const pct = (projectedRatio * 100).toFixed(1);

  if (projectedRatio > policy.crownRatio || projectedKrw > policy.monthlyCapKrw) {
    const recipients = [...new Set([policy.overCapCardTo, policy.overCapCrownTo])];
    return {
      allow: false,
      level: 'over-cap-100pct',
      monthlyAccumulatedKrw,
      plannedCostKrw,
      projectedKrw,
      monthlyCapKrw: policy.monthlyCapKrw,
      projectedRatio,
      reason: `VM ${request.vm} denied: projected ${projectedKrw.toLocaleString('en-US')} KRW (${pct}%) exceeds monthly cap ${policy.monthlyCapKrw.toLocaleString('en-US')} KRW`,
      card: {
        kind: 'over-cap-100pct',
        to: policy.overCapCardTo,
        crown: true,
        recipients,
        title: `[VM 월 예산 상한 초과 · CEO 결정 필요] ${request.vm} (${pct}%)`,
        detail: `월 누적 ${monthlyAccumulatedKrw.toLocaleString('en-US')}원 + 예정 ${plannedCostKrw.toLocaleString('en-US')}원 = ${projectedKrw.toLocaleString('en-US')}원 > 상한 ${policy.monthlyCapKrw.toLocaleString('en-US')}원 (100% 초과 → 수호자 자동 기동 거부, OP·CEO 승인 필요)`,
      },
    };
  }

  if (projectedRatio > policy.warnRatio) {
    return {
      allow: true,
      level: 'warn-80pct',
      monthlyAccumulatedKrw,
      plannedCostKrw,
      projectedKrw,
      monthlyCapKrw: policy.monthlyCapKrw,
      projectedRatio,
      reason: `VM ${request.vm} allowed within monthly cap (${pct}% > 80% warn threshold -> OP card)`,
      card: {
        kind: 'op-warn-80pct',
        to: policy.warnCardTo,
        crown: false,
        recipients: [policy.warnCardTo],
        title: `[VM 월 예산 80% 초과 경보] ${request.vm} (${pct}%)`,
        detail: `월 누적 ${monthlyAccumulatedKrw.toLocaleString('en-US')}원 + 예정 ${plannedCostKrw.toLocaleString('en-US')}원 = ${projectedKrw.toLocaleString('en-US')}원 / 상한 ${policy.monthlyCapKrw.toLocaleString('en-US')}원 (예산 안 허용 · 80% 초과 OP 알림)`,
      },
    };
  }

  return {
    allow: true,
    level: 'within-budget',
    monthlyAccumulatedKrw,
    plannedCostKrw,
    projectedKrw,
    monthlyCapKrw: policy.monthlyCapKrw,
    projectedRatio,
    reason: `VM ${request.vm} allowed within monthly cap (${projectedKrw.toLocaleString('en-US')} / ${policy.monthlyCapKrw.toLocaleString('en-US')} KRW, ${pct}%)`,
    card: null,
  };
}
