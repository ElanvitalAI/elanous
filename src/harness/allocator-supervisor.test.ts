import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { resourceFacts, type HostFact, type ResourceFacts } from '../kit/resource-facts/index.js';
import { parseGraphTemplateYaml } from '../self-implement/graph-yaml.js';
import { evaluatePoolAdmitForAllocator } from '../task-orchestrator/surfaces/self-implement-pod.js';
import {
  allocateBrain,
  allocateResource,
  loadAllocatorSupervisorPolicy,
  runAllocatorSupervisor,
} from './allocator-supervisor.js';
import { AUTO_LOCAL_MIN_AVAILABLE_MEMORY_BYTES, planPreTaAllocation } from './harness-substrate-default.js';

const REPO = resolve(import.meta.dir, '../..');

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
      makeHost('sim-worker-a', { priority: 1 }),
      makeHost('sim-hq-node', { hq: true, priority: 2 }),
      makeHost('sim-worker-b', { priority: 3 }),
    ],
    accounts: [
      { id: 'sim-sub:acct-1', provider: 'sim-sub', account: 'acct-1', usedPercent: 40, source: 'ledger' },
      { id: 'sim-sub:acct-2', provider: 'sim-sub', account: 'acct-2', usedPercent: 95, source: 'ledger' },
    ],
    llm: {
      alarmTo: 'OP',
      routes: {
        'route-full': {
          provider: 'sim-sub',
          accounts: ['acct-2'],
          engine: 'sim-engine',
          model: 'sim-model-a',
          cost: 'subscription',
          owner: 'GUARDIAN',
        },
        'route-healthy': {
          provider: 'sim-sub',
          accounts: ['acct-1'],
          engine: 'sim-engine',
          model: 'sim-model-b',
          cost: 'subscription',
          owner: 'GUARDIAN',
        },
        'route-credits': {
          provider: 'sim-credits',
          accounts: ['acct-c'],
          engine: 'sim-engine',
          model: 'sim-model-c',
          cost: 'credits',
          owner: 'GUARDIAN',
        },
      },
      uses: {
        ...base.llm.uses,
        'hand-hard': { order: ['route-full', 'route-healthy', 'route-credits'] },
        'hand-medium': { order: ['route-full', 'route-credits'] },
        'hand-easy': { order: ['route-healthy'] },
      },
    },
  };
}

describe('ALLOCATOR-SUPERVISOR — graphs, brain/resource allocation & pool-admit', () => {
  test('unit and supervisor YAML graphs parse cleanly with expected unit contracts', () => {
    for (const rel of [
      'graphs/units/allocate-brain/allocate-brain.yaml',
      'graphs/units/allocate-resource/allocate-resource.yaml',
      'graphs/supervisors/allocator.yaml',
    ]) {
      const fullPath = resolve(REPO, rel);
      const parsed = parseGraphTemplateYaml(readFileSync(fullPath, 'utf8'), rel);
      expect(parsed.errors).toEqual([]);
      expect(parsed.template).toBeDefined();
    }
    const policy = loadAllocatorSupervisorPolicy();
    expect(policy.policyId).toBe('allocator-supervisor');
    expect(policy.forbidHqHeavyHost).toBe(true);
    expect(policy.requireWithinQuota).toBe(true);
  });

  test('allocateBrain skips capped routes, admits healthy subscription route, and gates credit overflow', () => {
    const facts = syntheticFacts();
    const hard = allocateBrain({ tier: 'hard' }, { facts });
    expect(hard.outcome).toBe('done');
    expect(hard.lease?.routeId).toBe('route-healthy');
    expect(hard.skipped).toEqual([{ routeId: 'route-full', reason: 'quota-at-cap:95' }]);

    const mediumNoCredits = allocateBrain({ tier: 'medium', explicitCreditAllowed: false }, { facts });
    expect(mediumNoCredits.outcome).toBe('rework');
    expect(mediumNoCredits.reason).toBe('all-brain-routes-exhausted');
    expect(mediumNoCredits.skipped.map((s) => s.reason)).toEqual([
      'quota-at-cap:95',
      'credits-not-explicitly-allowed',
    ]);

    const mediumWithCredits = allocateBrain({ tier: 'medium', explicitCreditAllowed: true }, { facts });
    expect(mediumWithCredits.outcome).toBe('done');
    expect(mediumWithCredits.lease?.routeId).toBe('route-credits');
    expect(mediumWithCredits.lease?.cost).toBe('credits');
  });

  test('allocateResource and pool-admit enforce HQ exclusion, pod readiness, and spare local fallback', () => {
    const facts = syntheticFacts();

    const hqBlocked = allocateResource({
      requestedSubstrate: 'pod',
      poolSpec: 'pool-sim-hq@sim-hq-node:4',
      targetHost: 'sim-hq-node',
    }, { facts });
    expect(hqBlocked.outcome).toBe('rework');
    expect(hqBlocked.reason).toContain('hq-host-forbidden');

    const podAdmitted = evaluatePoolAdmitForAllocator({
      requestedSubstrate: 'pod',
      poolSpec: 'pool-sim-a@sim-worker-a:8',
      poolCheck: { ok: true, ready: ['pool-sim-a'], dropped: [] },
      targetHost: 'sim-worker-a',
    }, { facts });
    expect(podAdmitted.outcome).toBe('done');
    expect(podAdmitted.lease).toMatchObject({
      substrate: 'pod',
      host: 'sim-worker-a',
      poolMember: 'pool-sim-a',
    });

    const localFallback = allocateResource({
      requestedSubstrate: 'auto',
      poolCheck: { ok: false, ready: [], dropped: [{ context: 'pool-sim-a', reason: 'oom' }] },
      autoSignals: {
        podAdmission: { recommended: 0, limitedBy: 'memory' },
        load1: 2,
        cores: 16,
        availableMemoryBytes: AUTO_LOCAL_MIN_AVAILABLE_MEMORY_BYTES + 1024,
        localLaneOpen: true,
      },
      targetHost: 'sim-worker-a',
    }, { facts });
    expect(localFallback.outcome).toBe('done');
    expect(localFallback.lease?.substrate).toBe('local');
  });

  test('runAllocatorSupervisor and planPreTaAllocation compose brain → resource → emit-lease and short-circuit on brain failure', () => {
    const facts = syntheticFacts();
    const okDecision = planPreTaAllocation({
      ask: 'implement pre-TA allocator',
      brain: { tier: 'hard' },
      resource: {
        requestedSubstrate: 'pod',
        poolSpec: 'pool-sim-a@sim-worker-a:8',
        poolCheck: { ok: true, ready: ['pool-sim-a'], dropped: [] },
      },
    }, { facts });
    expect(okDecision.outcome).toBe('done');
    expect(okDecision.stageTrace).toEqual(['allocate-brain', 'allocate-resource', 'emit-lease']);
    expect(okDecision.brain.lease?.routeId).toBe('route-healthy');
    expect(okDecision.resource?.lease?.host).toBe('sim-worker-a');

    const blockedBrain = runAllocatorSupervisor({
      ask: 'exhausted brain',
      brain: { tier: 'medium', explicitCreditAllowed: false },
      resource: {
        requestedSubstrate: 'pod',
        poolSpec: 'pool-sim-a@sim-worker-a:8',
        poolCheck: { ok: true, ready: ['pool-sim-a'], dropped: [] },
      },
    }, { facts });
    expect(blockedBrain.outcome).toBe('rework');
    expect(blockedBrain.stageTrace).toEqual(['allocate-brain']);
    expect(blockedBrain.resource).toBeUndefined();
  });
});
