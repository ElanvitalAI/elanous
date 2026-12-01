// RES-OPS-SCRIPTS-ABSORB (0.4.2 P1):
// Absorbed `vm-auto.py` decision engine:
//   - Policy thresholds loaded from `graphs/policies/res-ops-scripts-map.yaml` (zero hardcoded hostnames/thresholds).
//   - Start triggers: queue waiters >= threshold (persisted) OR avg load/ncpu > threshold (persisted) OR window + waiter,
//     always gated on `localFreeSlots === 0`.
//   - Overflow trigger: fail-closed when any probe is missing or poll gap exceeds policy maximum.
//   - Stop trigger: running cloud VM with 0 active slots and load/ncpu < idle max for >= idleStopMin.
//   - Every decision records an explicit actor-attributed row in `actor-ledger.jsonl`.
import { appendResOpsLedger } from './actor-ledger.js';
import type { ResOpsPolicies } from './registry.js';

const MIN_MS = 60_000; // not-policy: one minute in ms

export interface HostProbeSample {
  readonly host: string;
  readonly role: 'local' | 'cloud-primary' | 'cloud-overflow';
  readonly loadPerCpu: number | null;
  readonly activeSlots: number | null;
  readonly capSlots: number;
  readonly running: boolean;
}

export interface VmAutoState {
  readonly since: Record<string, number>;
  readonly idleSince: Record<string, number>;
  readonly overflowSince?: number;
  readonly overflowLastMs?: number;
}

export interface VmAutoInput {
  readonly stateRoot: string;
  readonly actor: string;
  readonly nowMs: number;
  readonly inWindow: boolean;
  readonly probes: readonly HostProbeSample[];
  readonly state: VmAutoState;
  readonly policy: ResOpsPolicies['vmAuto'];
  readonly dryRun?: boolean;
}

export interface VmAutoDecision {
  readonly action: 'start' | 'stop' | 'noop';
  readonly targetVm: string | null;
  readonly reason: string;
  readonly overflowReady: boolean;
  readonly nextState: VmAutoState;
}

export function evaluateVmAuto(input: VmAutoInput): VmAutoDecision {
  const { nowMs, probes, policy } = input;
  const dryRun = Boolean(input.dryRun);
  const since: Record<string, number> = { ...input.state.since };
  const idleSince: Record<string, number> = { ...input.state.idleSince };

  let waiters = 0;
  let localFree = 0;
  const localLoads: number[] = [];

  for (const p of probes) {
    if (p.role === 'local') {
      if (p.loadPerCpu !== null) localLoads.push(p.loadPerCpu);
      if (p.activeSlots !== null) {
        waiters += Math.max(0, p.activeSlots - p.capSlots);
        localFree += Math.max(0, p.capSlots - p.activeSlots);
      }
    }
  }
  const avgLoad = localLoads.length > 0 ? localLoads.reduce((a, b) => a + b, 0) / localLoads.length : 0;

  const conds = {
    queue: waiters >= policy.queueWaitersMin && localFree === 0,
    load: avgLoad > policy.loadThreshold && waiters >= 1 && localFree === 0,
    window: input.inWindow && waiters >= 1 && localFree === 0,
  };
  for (const [k, active] of Object.entries(conds)) {
    if (active) {
      if (since[k] === undefined) since[k] = nowMs;
    } else {
      delete since[k];
    }
  }
  const persisted = (k: 'queue' | 'load' | 'window'): boolean =>
    k === 'window' ? conds.window : since[k] !== undefined && nowMs - since[k]! >= policy.persistMin * MIN_MS;

  const firedReasons = (['queue', 'load', 'window'] as const).filter((k) => conds[k] && persisted(k));

  // Overflow check (fail-closed on missing probe or missed poll gap).
  const overflowWatch = probes.filter((p) => p.role === 'local' || p.role === 'cloud-primary');
  const overflowOk =
    overflowWatch.length > 0
    && overflowWatch.every((p) => p.loadPerCpu !== null && p.loadPerCpu >= policy.overflowLoadMin);
  let overflowSince = input.state.overflowSince;
  let overflowLastMs = input.state.overflowLastMs;
  if (overflowOk) {
    if (overflowLastMs === undefined || nowMs - overflowLastMs > policy.overflowPollGapMaxMin * MIN_MS) {
      overflowSince = nowMs;
    }
    overflowLastMs = nowMs;
  } else {
    overflowSince = undefined;
    overflowLastMs = undefined;
  }
  const overflowReady = overflowSince !== undefined && nowMs - overflowSince >= policy.persistMin * MIN_MS;

  let action: 'start' | 'stop' | 'noop' = 'noop';
  let targetVm: string | null = null;
  let reason = 'no-trigger';

  const stoppedPrimary = probes.find((p) => p.role === 'cloud-primary' && !p.running);
  const stoppedOverflow = probes.find((p) => p.role === 'cloud-overflow' && !p.running);

  if (firedReasons.length > 0 && stoppedPrimary) {
    action = 'start';
    targetVm = stoppedPrimary.host;
    reason = `start(${firedReasons.join('+')})`;
  } else if (overflowReady && stoppedOverflow) {
    action = 'start';
    targetVm = stoppedOverflow.host;
    reason = 'start(overflow-sustained)';
  } else {
    // Check idle stop for running cloud VMs.
    for (const vm of probes.filter((p) => p.role !== 'local' && p.running)) {
      const idle = vm.activeSlots === 0 && vm.loadPerCpu !== null && vm.loadPerCpu < policy.idleLoadMax;
      if (idle) {
        if (idleSince[vm.host] === undefined) idleSince[vm.host] = nowMs;
        if (nowMs - idleSince[vm.host]! >= policy.idleStopMin * MIN_MS && action === 'noop') {
          action = 'stop';
          targetVm = vm.host;
          reason = `idle-stop(${policy.idleStopMin}m)`;
        }
      } else {
        delete idleSince[vm.host];
      }
    }
  }

  const nextState: VmAutoState = {
    since,
    idleSince,
    ...(overflowSince !== undefined ? { overflowSince } : {}),
    ...(overflowLastMs !== undefined ? { overflowLastMs } : {}),
  };

  appendResOpsLedger(input.stateRoot, {
    at: new Date(nowMs).toISOString(),
    actor: input.actor,
    scriptId: 'vm-auto',
    action: `vm-auto.${action}`,
    target: targetVm ?? 'fleet',
    status: 'ok',
    reason,
    dryRun,
    detail: { waiters, localFree, avgLoad: Math.round(avgLoad * 100) / 100, overflowReady },
  });

  return { action, targetVm, reason, overflowReady, nextState };
}
