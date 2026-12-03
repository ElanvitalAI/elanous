import { describe, expect, test } from 'bun:test';
import { resourceFacts, type HostFact, type ResourceFacts } from '../kit/resource-facts/index.js';
import {
  inspectMidrunLeaseHealth,
  loadAllocatorMidrunRebindPolicy,
  rebindMidrunLease,
  recordLeaseHeartbeat,
  type MidrunLease,
} from './allocator-midrun-rebind.js';
import { evaluateNodeResumeRebind } from './runner.js';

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

function syntheticFacts(): ResourceFacts {
  const base = resourceFacts();
  return {
    ...base,
    caps: { ...base.caps, accountCap: 0.9 },
    hosts: [
      makeHost('sim-host-primary', { priority: 1 }),
      makeHost('sim-host-hq', { hq: true, priority: 2 }),
      makeHost('sim-host-backup', { priority: 3 }),
    ],
    accounts: [
      { id: 'sim-sub:acct-a', provider: 'sim-sub', account: 'acct-a', usedPercent: 95, source: 'ledger' },
      { id: 'sim-sub:acct-b', provider: 'sim-sub', account: 'acct-b', usedPercent: 25, source: 'ledger' },
    ],
    llm: {
      alarmTo: 'OP',
      routes: {
        'route-a': {
          provider: 'sim-sub',
          accounts: ['acct-a'],
          engine: 'sim-eng',
          model: 'sim-model-a',
          cost: 'subscription',
          owner: 'GUARDIAN',
        },
        'route-b': {
          provider: 'sim-sub',
          accounts: ['acct-b'],
          engine: 'sim-eng',
          model: 'sim-model-b',
          cost: 'subscription',
          owner: 'GUARDIAN',
        },
        'route-cr': {
          provider: 'sim-cr',
          accounts: ['acct-c'],
          engine: 'sim-eng',
          model: 'sim-model-c',
          cost: 'credits',
          owner: 'GUARDIAN',
        },
      },
      uses: {
        ...base.llm.uses,
        'hand-hard': { order: ['route-a', 'route-b', 'route-cr'] },
        'hand-medium': { order: ['route-a', 'route-cr'] },
      },
    },
  };
}

function baseLease(nowMs: number, overrides: Partial<MidrunLease> = {}): MidrunLease {
  const policy = loadAllocatorMidrunRebindPolicy();
  const quarterGrace = Math.floor(policy.heartbeatGraceMs / 4);
  return {
    leaseId: 'lease-1',
    runId: 'run-alpha',
    nodeId: 'step-impl',
    tier: 'hard',
    brainRouteId: 'route-a',
    brainProvider: 'sim-sub',
    brainAccount: 'acct-a',
    brainModel: 'sim-model-a',
    brainCost: 'subscription',
    resourceHost: 'sim-host-primary',
    resourceSubstrate: 'pod',
    issuedAtMs: nowMs - quarterGrace,
    expiresAtMs: nowMs + policy.defaultTtlMs,
    lastHeartbeatMs: nowMs - Math.floor(quarterGrace / 2),
    rebindCount: 0,
    ...overrides,
  };
}

describe('ALLOCATOR-MIDRUN-REBIND — TTL, heartbeat, live brain/host rebind & escalation', () => {
  test('declarative policy loads and healthy lease with fresh heartbeat stays kept', () => {
    const policy = loadAllocatorMidrunRebindPolicy();
    expect(policy.policyId).toBe('allocator-midrun-rebind');
    expect(policy.forbidHqHeavyHost).toBe(true);

    const nowMs = Date.now();
    const lease = recordLeaseHeartbeat(baseLease(nowMs), nowMs, policy.defaultTtlMs);
    expect(inspectMidrunLeaseHealth(lease, { hostReachable: true }, nowMs, policy)).toEqual({
      healthy: true,
      triggers: [],
      action: 'keep',
    });
    const decision = evaluateNodeResumeRebind(lease, { hostReachable: true }, { nowMs, facts: syntheticFacts(), policy });
    expect(decision.status).toBe('kept');
  });

  test('sudden host down and subscription exhaustion rebind cleanly to healthy non-HQ backup host and route', () => {
    const policy = loadAllocatorMidrunRebindPolicy();
    const facts = syntheticFacts();
    const nowMs = Date.now();
    const lease = baseLease(nowMs);

    const decision = evaluateNodeResumeRebind(
      lease,
      { hostReachable: false, brainExhausted: true },
      { nowMs, facts, policy },
    );
    expect(decision.status).toBe('rebound');
    if (decision.status !== 'rebound') throw new Error('expected rebound');
    expect(decision.triggers).toEqual(['host-down', 'brain-exhausted']);
    expect(decision.lease.resourceHost).toBe('sim-host-backup');
    expect(decision.lease.brainRouteId).toBe('route-b');
    expect(decision.lease.rebindCount).toBe(1);
    expect(decision.record).toMatchObject({
      fromHost: 'sim-host-primary',
      toHost: 'sim-host-backup',
      fromBrainRouteId: 'route-a',
      toBrainRouteId: 'route-b',
    });
  });

  test('stale heartbeat and expired TTL trigger lease refresh rebind and escalate at max rebinds', () => {
    const policy = loadAllocatorMidrunRebindPolicy();
    const facts = syntheticFacts();
    const nowMs = Date.now();

    const stale = baseLease(nowMs, {
      expiresAtMs: nowMs - 1000,
      lastHeartbeatMs: nowMs - policy.heartbeatGraceMs - 5000,
    });
    const refreshed = rebindMidrunLease(stale, { hostReachable: true }, { nowMs, facts, policy });
    expect(refreshed.status).toBe('rebound');
    if (refreshed.status !== 'rebound') throw new Error('expected rebound');
    expect(refreshed.triggers).toEqual(['ttl-expired', 'heartbeat-stale']);
    expect(refreshed.lease.lastHeartbeatMs).toBe(nowMs);
    expect(refreshed.lease.expiresAtMs).toBe(nowMs + policy.defaultTtlMs);

    const maxed = baseLease(nowMs, { rebindCount: policy.maxRebindsPerRun });
    const escalated = rebindMidrunLease(maxed, { hostReachable: false }, { nowMs, facts, policy });
    expect(escalated.status).toBe('escalate');
    if (escalated.status !== 'escalate') throw new Error('expected escalate');
    expect(escalated.reason).toBe('max-rebinds-exceeded');
  });

  test('escalates fail-closed when no healthy non-HQ host or non-credit brain remains', () => {
    const policy = loadAllocatorMidrunRebindPolicy();
    const facts = syntheticFacts();
    const nowMs = Date.now();

    const noBrain = rebindMidrunLease(
      baseLease(nowMs, { tier: 'medium' }),
      { brainExhausted: true, explicitCreditAllowed: false },
      { nowMs, facts, policy },
    );
    expect(noBrain.status).toBe('escalate');
    if (noBrain.status !== 'escalate') throw new Error('expected escalate');
    expect(noBrain.reason).toBe('no-healthy-replacement-brain');

    const noHost = rebindMidrunLease(
      baseLease(nowMs),
      { hostReachable: false, downHosts: ['sim-host-backup'] },
      { nowMs, facts, policy },
    );
    expect(noHost.status).toBe('escalate');
    if (noHost.status !== 'escalate') throw new Error('expected escalate');
    expect(noHost.reason).toBe('no-healthy-replacement-host');
  });
});
