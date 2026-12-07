import type { LintFinding } from './lint.js';

export interface FlowKpiContract {
  readonly address: string;
  readonly expected: string;
  readonly declared: readonly { readonly name: string; readonly tier: string | null }[];
  readonly measure: string | null;
  /** Undefined when checking declarations alone. Null when a live tick is missing. */
  readonly tick?: { readonly kpiLine?: unknown } | null;
}

export function lintFlowKpi(contract: FlowKpiContract): LintFinding[] {
  const findings: LintFinding[] = [];
  const error = (code: string, detail: string) => findings.push({ level: 'error', code, message: `${contract.address}: ${detail}` });
  const primary = contract.declared[0];
  if (primary?.name !== contract.expected || primary.tier !== 'primary' || contract.declared.slice(1).some(kpi => kpi.tier === 'primary')) {
    error('flow-kpi-first', `declare ${contract.expected} first and as the sole primary KPI`);
  }
  if (!contract.measure) error('flow-kpi-measure', `${contract.expected} needs a situation measure`);
  if (contract.tick !== undefined) findings.push(...lintFlowTick(contract.address, contract.expected, contract.tick));
  return findings;
}

export function lintFlowTick(address: string, expected: string, tick: unknown): LintFinding[] {
  const line = tick && typeof tick === 'object' && 'kpiLine' in tick ? tick.kpiLine : undefined;
  if (typeof line === 'string' && line.startsWith(`${expected} `) && line.trim() !== expected) return [];
  return [{ level: 'error', code: 'flow-kpi-tick', message: `${address}: last-tick.json needs a kpiLine for ${expected}` }];
}
