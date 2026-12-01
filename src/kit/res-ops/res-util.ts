// RES-OPS-SCRIPTS-ABSORB (0.4.2 P1):
// Absorbed `res-util` / `collect-util`: computes host slot/load utilization snapshots, classifies status via YAML
// policy thresholds, renders TSV rows, and writes an actor-attributed row to `actor-ledger.jsonl`.
import { appendResOpsLedger } from './actor-ledger.js';
import type { ResOpsPolicies } from './registry.js';

export interface HostUtilSample {
  readonly host: string;
  readonly activeSlots: number;
  readonly capSlots: number;
  readonly loadPerCpu: number;
}

export interface HostUtilRow {
  readonly host: string;
  readonly activeSlots: number;
  readonly capSlots: number;
  readonly freeSlots: number;
  readonly utilPct: number;
  readonly loadPerCpu: number;
  readonly status: 'ok' | 'warn' | 'critical';
}

export interface ResUtilReport {
  readonly at: string;
  readonly rows: readonly HostUtilRow[];
  readonly totalActive: number;
  readonly totalCap: number;
  readonly fleetUtilPct: number;
  readonly tsv: string;
}

export function collectResUtil(input: {
  readonly stateRoot: string;
  readonly actor: string;
  readonly samples: readonly HostUtilSample[];
  readonly policy: ResOpsPolicies['resUtil'];
  readonly nowIso?: string;
  readonly dryRun?: boolean;
}): ResUtilReport {
  const at = input.nowIso ?? new Date().toISOString();
  const rows: HostUtilRow[] = input.samples.map((s) => {
    const cap = Math.max(0, s.capSlots);
    const active = Math.max(0, s.activeSlots);
    const free = Math.max(0, cap - active);
    const utilPct = cap > 0 ? Math.min(100, Math.round((active / cap) * 100)) : 0;
    const status: HostUtilRow['status'] =
      utilPct >= input.policy.criticalUtilPct
        ? 'critical'
        : utilPct >= input.policy.warnUtilPct
          ? 'warn'
          : 'ok';
    return { host: s.host, activeSlots: active, capSlots: cap, freeSlots: free, utilPct, loadPerCpu: s.loadPerCpu, status };
  });
  const totalActive = rows.reduce((acc, r) => acc + r.activeSlots, 0);
  const totalCap = rows.reduce((acc, r) => acc + r.capSlots, 0);
  const fleetUtilPct = totalCap > 0 ? Math.min(100, Math.round((totalActive / totalCap) * 100)) : 0;
  const tsvLines = [
    'host\tactive\tcap\tfree\tutil_pct\tload_per_cpu\tstatus',
    ...rows.map((r) => `${r.host}\t${r.activeSlots}\t${r.capSlots}\t${r.freeSlots}\t${r.utilPct}\t${r.loadPerCpu.toFixed(2)}\t${r.status}`),
  ];
  const tsv = `${tsvLines.join('\n')}\n`;

  appendResOpsLedger(input.stateRoot, {
    at,
    actor: input.actor,
    scriptId: 'res-util',
    action: 'res-util.collect',
    target: 'fleet',
    status: 'ok',
    reason: `hosts=${rows.length} fleetUtilPct=${fleetUtilPct}`,
    dryRun: Boolean(input.dryRun),
    detail: { hosts: rows.length, totalActive, totalCap, fleetUtilPct },
  });

  return { at, rows, totalActive, totalCap, fleetUtilPct, tsv };
}
