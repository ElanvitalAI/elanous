// SIM-WORLD supervisors · HOST-COST-PER-HOUR:
// Verifies uptime * rate cost accrual, idle-cost alerting, and unknown-rate fail-closed reporting.
import { join } from 'node:path';
import {
  appendHostCostEvent,
  loadHostCostPolicy,
  readHostCostEvents,
  summarizeHostCosts,
} from '../../../resource-ledger/host-cost-per-hour.js';
import type {
  SimWorldScenario,
  SimWorldScenarioContext,
  SimWorldScenarioOutcome,
} from '../types.js';

async function runScene(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const policy = loadHostCostPolicy();
  const ledgerPath = join(ctx.universeRoot, 'host-cost.jsonl');
  const t0 = 1_790_000_000_000 + ctx.seed * 60_000;
  const HOUR = 3_600_000; // 출처: SI ms per hour

  appendHostCostEvent(ledgerPath, {
    type: 'start',
    hostId: 'vm-burst-a',
    kind: 'vm',
    rateUsdPerHour: 2,
    atMs: t0,
  });
  appendHostCostEvent(ledgerPath, {
    type: 'activity',
    hostId: 'vm-burst-a',
    busy: false,
    atMs: t0 + HOUR,
  });
  appendHostCostEvent(ledgerPath, {
    type: 'start',
    hostId: 'vm-unpriced-b',
    kind: 'vm',
    rateUsdPerHour: null,
    atMs: t0,
  });

  const summary = summarizeHostCosts(readHostCostEvents(ledgerPath), t0 + HOUR * 2, policy);
  const vmA = summary.rows.find((r) => r.hostId === 'vm-burst-a');
  const vmB = summary.rows.find((r) => r.hostId === 'vm-unpriced-b');

  const obs = {
    vmATotalUsd: vmA?.totalCostUsd ?? null,
    vmAIdleUsd: vmA?.idleCostUsd ?? null,
    vmAAlerts: vmA?.alerts.map((a) => a.code) ?? [],
    vmBRateStatus: vmB?.rateStatus ?? null,
    vmBAlerts: vmB?.alerts.map((a) => a.code) ?? [],
  };
  ctx.recorder.event('sup:host-cost-per-hour', obs);

  const want = {
    vmATotalUsd: 4,
    vmAIdleUsd: 2,
    vmAAlerts: ['idle_duration_exceeded', 'idle_cost_exceeded'],
    vmBRateStatus: 'unknown',
    vmBAlerts: ['unknown_rate_running'],
  };
  if (JSON.stringify(obs) !== JSON.stringify(want)) {
    return {
      ok: false,
      reason: 'host-cost-per-hour-mismatch',
      diff: JSON.stringify({ obs, want }),
    };
  }
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SUP-HOST-COST-PER-HOUR',
    title:
      'Host/VM hourly cost ledger computes uptime * rate, flags idle cost burn, and fails closed on running hosts with unknown rates',
    run: runScene,
  },
];
