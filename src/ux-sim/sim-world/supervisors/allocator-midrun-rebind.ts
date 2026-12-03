/**
 * SIM-WORLD scenario: SUP-ALLOCATOR-MIDRUN-REBIND
 * Exercises mid-run lease TTL/heartbeat inspection, sudden host-down + quota-exhaustion rebind,
 * HQ host exclusion, and fail-closed escalation across deterministic seeds.
 */
import {
  loadAllocatorMidrunRebindPolicy,
  recordLeaseHeartbeat,
  type MidrunLease,
} from '../../../graph-runner/allocator-midrun-rebind.js';
import { evaluateNodeResumeRebind } from '../../../graph-runner/runner.js';
import { resourceFacts, type HostFact, type ResourceFacts } from '../../../kit/resource-facts/index.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

function makeHost(host: string, overrides: Partial<HostFact> = {}): HostFact {
  return {
    host,
    roles: ['test', 'gate', 'hand'],
    paid: false,
    paidApproved: false,
    hq: false,
    health: 'healthy',
    priority: 1,
    ncpu: 16,
    note: null,
    source: 'ledger',
    ...overrides,
  };
}

async function runAllocatorMidrunRebindSim(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const seed = ctx.seed;
  const policy = loadAllocatorMidrunRebindPolicy();
  const base = resourceFacts();
  const primaryHost = `sim-primary-s${seed}`;
  const hqHost = `sim-hq-s${seed}`;
  const backupHost = `sim-backup-s${seed}`;
  const primaryRoute = `sim-route-a-s${seed}`;
  const backupRoute = `sim-route-b-s${seed}`;
  const nowMs = Date.now();

  const facts: ResourceFacts = {
    ...base,
    caps: { ...base.caps, accountCap: 0.9 },
    hosts: [
      makeHost(primaryHost, { priority: 1 }),
      makeHost(hqHost, { hq: true, priority: 2 }),
      makeHost(backupHost, { priority: 3 }),
    ],
    accounts: [
      { id: `sim:a-${seed}`, provider: 'sim', account: `a-${seed}`, usedPercent: 95, source: 'ledger' },
      { id: `sim:b-${seed}`, provider: 'sim', account: `b-${seed}`, usedPercent: 20, source: 'ledger' },
    ],
    llm: {
      alarmTo: 'OP',
      routes: {
        [primaryRoute]: {
          provider: 'sim',
          accounts: [`a-${seed}`],
          engine: 'sim-eng',
          model: `sim-m-a-${seed}`,
          cost: 'subscription',
          owner: 'GUARDIAN',
        },
        [backupRoute]: {
          provider: 'sim',
          accounts: [`b-${seed}`],
          engine: 'sim-eng',
          model: `sim-m-b-${seed}`,
          cost: 'subscription',
          owner: 'GUARDIAN',
        },
      },
      uses: {
        ...base.llm.uses,
        'hand-hard': { order: [primaryRoute, backupRoute] },
      },
    },
  };

  const initial: MidrunLease = {
    leaseId: `lease-s${seed}`,
    runId: `run-s${seed}`,
    nodeId: `node-s${seed}`,
    tier: 'hard',
    brainRouteId: primaryRoute,
    brainProvider: 'sim',
    brainAccount: `a-${seed}`,
    brainModel: `sim-m-a-${seed}`,
    brainCost: 'subscription',
    resourceHost: primaryHost,
    resourceSubstrate: 'pod',
    issuedAtMs: nowMs - 10_000,
    expiresAtMs: nowMs + policy.defaultTtlMs,
    lastHeartbeatMs: nowMs - 5_000,
    rebindCount: 0,
  };

  const fresh = recordLeaseHeartbeat(initial, nowMs, policy.defaultTtlMs);
  const kept = evaluateNodeResumeRebind(fresh, { hostReachable: true }, { nowMs, facts, policy });
  const rebound = evaluateNodeResumeRebind(
    fresh,
    { hostReachable: false, brainExhausted: true },
    { nowMs, facts, policy },
  );
  const escalated = evaluateNodeResumeRebind(
    { ...fresh, rebindCount: policy.maxRebindsPerRun },
    { hostReachable: false },
    { nowMs, facts, policy },
  );

  const checks = {
    policyLoaded: policy.policyId === 'allocator-midrun-rebind',
    keptHealthy: kept.status === 'kept',
    reboundOnDrift:
      rebound.status === 'rebound'
      && rebound.lease.resourceHost === backupHost
      && rebound.lease.brainRouteId === backupRoute
      && rebound.lease.rebindCount === 1,
    escalatedAtCap: escalated.status === 'escalate' && escalated.reason === 'max-rebinds-exceeded',
  };

  if (!Object.values(checks).every(Boolean)) {
    return { ok: false, reason: 'allocator-midrun-rebind-sim-failed', diff: JSON.stringify(checks) };
  }

  ctx.recorder.event('sup:allocator-midrun-rebind', {
    seed,
    reboundHost: rebound.status === 'rebound' ? rebound.lease.resourceHost : null,
    reboundRoute: rebound.status === 'rebound' ? rebound.lease.brainRouteId : null,
  });
  return { ok: true };
}

export const simWorldScenarios: SimWorldScenario[] = [
  {
    id: 'SUP-ALLOCATOR-MIDRUN-REBIND',
    title: 'ALLOCATOR-MIDRUN-REBIND: live mid-run host/brain lease rebind and escalation',
    run: runAllocatorMidrunRebindSim,
  },
];
