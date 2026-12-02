/**
 * SIM-WORLD scenario: SUP-ALLOCATOR-SUPERVISOR
 * Exercises pre-TA allocate-brain → allocate-resource → emit-lease supervisor orchestration
 * across deterministic seeds using synthetic resource-facts snapshots.
 */
import {
  allocateBrain,
  allocateResource,
  loadAllocatorSupervisorPolicy,
  runAllocatorSupervisor,
} from '../../../harness/allocator-supervisor.js';
import { AUTO_LOCAL_MIN_AVAILABLE_MEMORY_BYTES } from '../../../harness/harness-substrate-default.js';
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

async function runAllocatorSupervisorSim(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const seed = ctx.seed;
  const policy = loadAllocatorSupervisorPolicy();
  const base = resourceFacts();
  const workerHost = `sim-worker-s${seed}`;
  const hqHost = `sim-hq-s${seed}`;
  const poolCtx = `pool-${workerHost}`;
  const fullRoute = `route-full-s${seed}`;
  const readyRoute = `route-ready-s${seed}`;
  const creditRoute = `route-credit-s${seed}`;

  const facts: ResourceFacts = {
    ...base,
    caps: { ...base.caps, accountCap: 0.9 },
    hosts: [
      makeHost(workerHost, { priority: 1 }),
      makeHost(hqHost, { hq: true, priority: 2 }),
    ],
    accounts: [
      { id: `sim:full-${seed}`, provider: 'sim', account: `full-${seed}`, usedPercent: 95, source: 'ledger' },
      { id: `sim:ready-${seed}`, provider: 'sim', account: `ready-${seed}`, usedPercent: 30, source: 'ledger' },
    ],
    llm: {
      alarmTo: 'OP',
      routes: {
        [fullRoute]: {
          provider: 'sim',
          accounts: [`full-${seed}`],
          engine: 'sim-eng',
          model: `sim-m-full-${seed}`,
          cost: 'subscription',
          owner: 'GUARDIAN',
        },
        [readyRoute]: {
          provider: 'sim',
          accounts: [`ready-${seed}`],
          engine: 'sim-eng',
          model: `sim-m-ready-${seed}`,
          cost: 'subscription',
          owner: 'GUARDIAN',
        },
        [creditRoute]: {
          provider: 'sim-cr',
          accounts: [`cr-${seed}`],
          engine: 'sim-eng',
          model: `sim-m-cr-${seed}`,
          cost: 'credits',
          owner: 'GUARDIAN',
        },
      },
      uses: {
        ...base.llm.uses,
        'hand-hard': { order: [fullRoute, readyRoute, creditRoute] },
        'hand-medium': { order: [fullRoute, creditRoute] },
      },
    },
  };

  const decision = runAllocatorSupervisor({
    ask: `sim-task-${seed}`,
    brain: { tier: 'hard' },
    resource: {
      requestedSubstrate: 'pod',
      poolSpec: `${poolCtx}@${workerHost}:8`,
      poolCheck: { ok: true, ready: [poolCtx], dropped: [] },
      targetHost: workerHost,
    },
  }, { facts, policy });

  const hqRefused = allocateResource({
    requestedSubstrate: 'pod',
    poolSpec: `pool-${hqHost}@${hqHost}:4`,
    targetHost: hqHost,
  }, { facts, policy });

  const creditBlocked = allocateBrain({ tier: 'medium', explicitCreditAllowed: false }, { facts, policy });
  const localFallback = allocateResource({
    requestedSubstrate: 'auto',
    poolCheck: { ok: false, ready: [], dropped: [{ context: poolCtx, reason: 'oom' }] },
    autoSignals: {
      podAdmission: { recommended: 0, limitedBy: 'memory' },
      load1: 1,
      cores: 16,
      availableMemoryBytes: AUTO_LOCAL_MIN_AVAILABLE_MEMORY_BYTES + 1024,
      localLaneOpen: true,
    },
    targetHost: workerHost,
  }, { facts, policy });

  const checks = {
    policyLoaded: policy.policyId === 'allocator-supervisor' && policy.forbidHqHeavyHost,
    supervisorDone: decision.outcome === 'done' && decision.stageTrace.length === 3,
    brainSelectedReady: decision.brain.lease?.routeId === readyRoute,
    resourceAdmittedPod: decision.resource?.lease?.substrate === 'pod' && decision.resource?.lease?.host === workerHost,
    hqRefused: hqRefused.outcome === 'rework',
    creditOverflowGated: creditBlocked.outcome === 'rework',
    localFallbackAdmitted: localFallback.outcome === 'done' && localFallback.lease?.substrate === 'local',
  };

  if (!Object.values(checks).every(Boolean)) {
    return { ok: false, reason: 'allocator-supervisor-sim-failed', diff: JSON.stringify(checks) };
  }

  ctx.recorder.event('sup:allocator-supervisor', {
    seed,
    brainRoute: decision.brain.lease?.routeId,
    resourceHost: decision.resource?.lease?.host,
    fallbackSubstrate: localFallback.lease?.substrate,
  });
  return { ok: true };
}

export const simWorldScenarios: SimWorldScenario[] = [
  {
    id: 'SUP-ALLOCATOR-SUPERVISOR',
    title: 'ALLOCATOR-SUPERVISOR: pre-TA brain and resource allocation supervisor',
    run: runAllocatorSupervisorSim,
  },
];
