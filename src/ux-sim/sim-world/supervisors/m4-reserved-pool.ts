import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { planGuardian } from '../../../guardian-agent/body.js';
import { guardianPolicyDefaults } from '../../../kit/guardian-pulse/hardening.js';
import { readRecentDispatchCounts } from '../../../kit/resource-facts/host-spread.js';
import { pickHost } from '../../../kit/resource-facts/route.js';
import type { HostFact, ResourceFacts } from '../../../kit/resource-facts/types.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const RESERVED = 'reserved-r3';
const ELIGIBLE = 'eligible-r3';
const SCALE_UP = 'scale-r3';
const NOW = Date.parse('2026-12-13T06:00:00.000Z');
const POLICY = {
  jobCpuWeight: 1,
  localHeadroomMax: 1,
  hardLoadMax: 1,
  reviewHandGatePenalty: 0,
  dispatchWindowSec: 120,
  coresPerSlot: 1,
  minDiskFreeMb: 0,
  diskFactMaxAgeMin: 0,
} as const;

function host(id: string, health: HostFact['health'], priority: number): HostFact {
  return {
    host: id,
    roles: ['test'],
    paid: false,
    paidApproved: false,
    hq: false,
    health,
    priority,
    ncpu: 8,
    diskFreeMb: 100_000,
    load1: 0,
    note: health === 'reserved' ? 'reserved pool spot' : null,
    source: 'default',
  };
}

function facts(hosts: HostFact[]): ResourceFacts {
  return { hosts } as unknown as ResourceFacts;
}

function record(ctx: SimWorldScenarioContext, id: string, observed: unknown, expected: unknown): SimWorldScenarioOutcome {
  ctx.recorder.event(id, { observed, expected });
  return JSON.stringify(observed) === JSON.stringify(expected)
    ? { ok: true }
    : { ok: false, reason: id, diff: `expected ${JSON.stringify(expected)} · observed ${JSON.stringify(observed)}` };
}

function place(hosts: HostFact[], stateRoot: string) {
  return pickHost('test-run', {
    facts: facts(hosts),
    probe: (name) => ({ host: name, reachable: true, load1: 0, ncpu: 8, diskFreeMb: 100_000 }),
    spreadPolicy: POLICY,
    inflight: {},
    capacities: {},
    leaseFull: new Set(),
    stateRoot,
    recordDispatch: true,
    nowMs: NOW,
  });
}

async function placementSkip(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const stateRoot = mkdtempSync(join(tmpdir(), 'm4-reserved-placement-'));
  try {
    const result = place([host(RESERVED, 'reserved', 0), host(ELIGIBLE, 'healthy', 1)], stateRoot);
    const dispatches = readRecentDispatchCounts({ stateRoot, windowSec: 120, nowMs: NOW, purpose: 'test-run' });
    const observed = {
      reservedHostId: RESERVED,
      selectedHostId: result.host,
      skippedHostIds: result.skipped.filter(({ host: id }) => id === RESERVED).map(({ host: id }) => id),
      placementCount: dispatches[ELIGIBLE] ?? 0,
      reservedDispatchCount: dispatches[RESERVED] ?? 0,
    };
    return record(ctx, 'sup:m4-reserved-pool-placement-skip', observed, {
      reservedHostId: 'reserved-r3',
      selectedHostId: 'eligible-r3',
      skippedHostIds: ['reserved-r3'],
      placementCount: 1,
      reservedDispatchCount: 0,
    });
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}

async function sameTickScaleUp(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const policy = guardianPolicyDefaults();
  const plan = planGuardian({
    now: new Date('2026-12-13T00:00:00Z'),
    policy,
    ready: { total: policy.scaleRatio, p0: 0 },
    hands: [],
    probes: [
      { host: RESERVED, reachable: true, ncpu: 8, load1: 0, reserved: true },
      { host: SCALE_UP, reachable: true, ncpu: 8, load1: 1 },
    ],
    procs: new Map(),
    registry: new Map(),
  });
  const stateRoot = mkdtempSync(join(tmpdir(), 'm4-reserved-scale-'));
  try {
    const result = place([host(RESERVED, 'reserved', 0), host(SCALE_UP, 'healthy', 1)], stateRoot);
    const dispatches = readRecentDispatchCounts({ stateRoot, windowSec: 120, nowMs: NOW, purpose: 'test-run' });
    const observed = {
      tick: 1,
      routeHostId: plan.route.host,
      reservedHostId: RESERVED,
      reservedStillExcluded: result.skipped.some(({ host: id, why }) => id === RESERVED && why.startsWith('reserved')),
      scaleUpCount: plan.scaleUp?.count ?? 0,
      scaleUpHostIds: plan.scaleUp?.hosts ?? [],
      placementCount: dispatches[SCALE_UP] ?? 0,
      reservedDispatchCount: dispatches[RESERVED] ?? 0,
    };
    return record(ctx, 'sup:m4-reserved-pool-same-tick-scale-up', observed, {
      tick: 1,
      routeHostId: 'scale-r3',
      reservedHostId: 'reserved-r3',
      reservedStillExcluded: true,
      scaleUpCount: 1,
      scaleUpHostIds: ['scale-r3'],
      placementCount: 1,
      reservedDispatchCount: 0,
    });
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'M4-RESERVED-POOL-PLACEMENT-SKIP', title: 'P1 reserved host is skipped and eligible host receives placement', run: placementSkip },
  { id: 'M4-RESERVED-POOL-SAME-TICK-SCALE-UP', title: 'T1 Guardian routes and proposes scale-up without using the reserved host', run: sameTickScaleUp },
];
