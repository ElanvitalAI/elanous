/**
 * ALLOCATOR-SUPERVISOR (0.4.12 P0) — Pre-TA brain & resource allocation supervisor.
 *
 * Reads policy from `graphs/policies/allocator-supervisor.yaml` and live facts from
 * `src/kit/resource-facts`, never hardcoding hosts, models, or accounts.
 */
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { resourceFacts, type HostFact, type ResourceFacts } from '../kit/resource-facts/index.js';
import type { AutoSubstrateSignals, HarnessPoolCheck, HarnessSubstrate } from './harness-substrate-default.js';
import { routeAutoSubstrate } from './harness-substrate-default.js';
import { curveFactorFor } from '../kit/resource-facts/llm-mix.js';

export type AllocatorTier = 'hard' | 'medium' | 'easy';
export type AllocatorOutcome = 'done' | 'rework' | 'needs-human' | 'failed';

export interface AllocatorSupervisorPolicy {
  readonly schema: number;
  readonly policyId: string;
  readonly requireWithinQuota: boolean;
  readonly requireRegisteredRoute: boolean;
  readonly allowCreditOverflowOnlyWhenExplicit: boolean;
  readonly useByTier: Readonly<Record<AllocatorTier, string>>;
  readonly requireSubstrateAdmitted: boolean;
  readonly preferPodWhenPoolReady: boolean;
  readonly allowLocalFallbackOnlyWhenMemoryBlockedAndSpare: boolean;
  readonly forbidHqHeavyHost: boolean;
  readonly requirePoolMemberReady: boolean;
}

const defaultAllocatorPolicy = (): AllocatorSupervisorPolicy => ({
  schema: 1,
  policyId: 'allocator-supervisor',
  requireWithinQuota: true,
  requireRegisteredRoute: true,
  allowCreditOverflowOnlyWhenExplicit: true,
  useByTier: {
    hard: 'hand-hard',
    medium: 'hand-medium',
    easy: 'hand-easy',
  },
  requireSubstrateAdmitted: true,
  preferPodWhenPoolReady: true,
  allowLocalFallbackOnlyWhenMemoryBlockedAndSpare: true,
  forbidHqHeavyHost: true,
  requirePoolMemberReady: true,
});

export const ALLOCATOR_SUPERVISOR_POLICY_PATH = resolve(
  import.meta.dir,
  '../..',
  'graphs/policies/allocator-supervisor.yaml',
);

export function loadAllocatorSupervisorPolicy(
  policyPath = ALLOCATOR_SUPERVISOR_POLICY_PATH,
): AllocatorSupervisorPolicy {
  const fb = defaultAllocatorPolicy();
  if (!existsSync(policyPath)) return fb;
  const raw = parseYaml(readFileSync(policyPath, 'utf8')) as {
    schema?: unknown;
    policy_id?: unknown;
    brain?: Record<string, unknown>;
    resource?: Record<string, unknown>;
  } | null;
  if (!raw || typeof raw !== 'object') return fb;
  const brain = raw.brain ?? {};
  const res = raw.resource ?? {};
  const bool = (obj: Record<string, unknown>, key: string, fallback: boolean): boolean =>
    typeof obj[key] === 'boolean' ? (obj[key] as boolean) : fallback;
  const useRaw = (brain.use_by_tier && typeof brain.use_by_tier === 'object'
    ? brain.use_by_tier
    : {}) as Record<string, unknown>;
  const strUse = (tier: AllocatorTier): string =>
    typeof useRaw[tier] === 'string' && (useRaw[tier] as string).trim()
      ? (useRaw[tier] as string).trim()
      : fb.useByTier[tier];

  return {
    schema: typeof raw.schema === 'number' ? raw.schema : fb.schema,
    policyId: typeof raw.policy_id === 'string' ? raw.policy_id : fb.policyId,
    requireWithinQuota: bool(brain, 'require_within_quota', fb.requireWithinQuota),
    requireRegisteredRoute: bool(brain, 'require_registered_route', fb.requireRegisteredRoute),
    allowCreditOverflowOnlyWhenExplicit: bool(
      brain,
      'allow_credit_overflow_only_when_explicit',
      fb.allowCreditOverflowOnlyWhenExplicit,
    ),
    useByTier: {
      hard: strUse('hard'),
      medium: strUse('medium'),
      easy: strUse('easy'),
    },
    requireSubstrateAdmitted: bool(res, 'require_substrate_admitted', fb.requireSubstrateAdmitted),
    preferPodWhenPoolReady: bool(res, 'prefer_pod_when_pool_ready', fb.preferPodWhenPoolReady),
    allowLocalFallbackOnlyWhenMemoryBlockedAndSpare: bool(
      res,
      'allow_local_fallback_only_when_memory_blocked_and_spare',
      fb.allowLocalFallbackOnlyWhenMemoryBlockedAndSpare,
    ),
    forbidHqHeavyHost: bool(res, 'forbid_hq_heavy_host', fb.forbidHqHeavyHost),
    requirePoolMemberReady: bool(res, 'require_pool_member_ready', fb.requirePoolMemberReady),
  };
}

export interface BrainAllocationInput {
  readonly tier: AllocatorTier;
  readonly explicitCreditAllowed?: boolean;
  readonly unhealthyRoutes?: readonly string[];
  readonly accountUsagePercent?: Readonly<Record<string, number>>;
}

export interface BrainLease {
  readonly routeId: string;
  readonly useKey: string;
  readonly provider: string;
  readonly model: string;
  readonly engine: string;
  readonly account: string;
  readonly cost: 'subscription' | 'credits' | 'paid';
}

export interface BrainAllocationResult {
  readonly outcome: AllocatorOutcome;
  readonly lease?: BrainLease;
  readonly reason: string;
  readonly skipped: ReadonlyArray<{ readonly routeId: string; readonly reason: string }>;
  readonly policyId: string;
}

export interface AllocatorDeps {
  readonly facts?: ResourceFacts;
  readonly policy?: AllocatorSupervisorPolicy;
}

/** Pre-TA `allocate-brain` decision backed by resource-facts LLM routes and account quota caps. */
export function allocateBrain(
  input: BrainAllocationInput,
  deps: AllocatorDeps = {},
): BrainAllocationResult {
  const policy = deps.policy ?? loadAllocatorSupervisorPolicy();
  const facts = deps.facts ?? resourceFacts();
  const useKey = policy.useByTier[input.tier];
  const useSpec = facts.llm.uses[useKey];
  const unhealthy = new Set((input.unhealthyRoutes ?? []).map((r) => r.toLowerCase()));
  const skipped: Array<{ routeId: string; reason: string }> = [];

  if (!useSpec || !useSpec.order.length) {
    return {
      outcome: 'failed',
      reason: `no-routes-for-use:${useKey}`,
      skipped,
      policyId: policy.policyId,
    };
  }

  const capPct = facts.caps.accountCap * 100;
  const usageLookup = new Map<string, number>();
  for (const acct of facts.accounts) {
    if (acct.usedPercent !== null && Number.isFinite(acct.usedPercent)) {
      usageLookup.set(acct.id.toLowerCase(), acct.usedPercent);
      usageLookup.set(acct.account.toLowerCase(), acct.usedPercent);
    }
  }
  if (input.accountUsagePercent) {
    for (const [key, pct] of Object.entries(input.accountUsagePercent)) {
      if (Number.isFinite(pct)) usageLookup.set(key.toLowerCase(), pct);
    }
  }

  for (const routeId of useSpec.order) {
    const route = facts.llm.routes[routeId];
    if (!route) {
      if (policy.requireRegisteredRoute) {
        skipped.push({ routeId, reason: 'unregistered-route' });
        continue;
      }
      continue;
    }
    if (unhealthy.has(routeId.toLowerCase())) {
      skipped.push({ routeId, reason: 'route-unhealthy' });
      continue;
    }
    if ((route.cost === 'credits' || route.cost === 'paid') && policy.allowCreditOverflowOnlyWhenExplicit && !input.explicitCreditAllowed) {
      skipped.push({ routeId, reason: 'credits-not-explicitly-allowed' });
      continue;
    }
    let worstUsage: number | null = null;
    for (const acctName of route.accounts) {
      const composite = `${route.provider}:${acctName}`.toLowerCase();
      const val = usageLookup.get(composite) ?? usageLookup.get(acctName.toLowerCase());
      if (val !== undefined && (worstUsage === null || val > worstUsage)) worstUsage = val;
    }
    if (policy.requireWithinQuota && route.cost === 'subscription' && worstUsage !== null && worstUsage >= capPct) {
      skipped.push({ routeId, reason: `quota-at-cap:${worstUsage}` });
      continue;
    }
    // LLM-CURVE-BYPASS-PATHS: a subscription payer the usage curve turned off (below accountCap) is not leased either.
    if (route.cost === 'subscription' && curveFactorFor(route.provider, worstUsage) <= 0) {
      skipped.push({ routeId, reason: `usage-curve-zero:${worstUsage}` });
      continue;
    }
    return {
      outcome: 'done',
      lease: {
        routeId,
        useKey,
        provider: route.provider,
        model: route.model,
        engine: route.engine,
        account: route.accounts[0] ?? 'default',
        cost: route.cost,
      },
      reason: 'brain-route-admitted',
      skipped,
      policyId: policy.policyId,
    };
  }

  return {
    outcome: 'rework',
    reason: 'all-brain-routes-exhausted',
    skipped,
    policyId: policy.policyId,
  };
}

export interface ResourceAllocationInput {
  readonly requestedSubstrate?: HarnessSubstrate | 'auto';
  readonly poolSpec?: string | null;
  readonly poolCheck?: HarnessPoolCheck | null;
  readonly autoSignals?: AutoSubstrateSignals;
  readonly targetHost?: string;
}

export interface ResourceLease {
  readonly substrate: HarnessSubstrate;
  readonly host: string | null;
  readonly poolMember: string | null;
  readonly reason: string;
}

export interface ResourceAllocationResult {
  readonly outcome: AllocatorOutcome;
  readonly lease?: ResourceLease;
  readonly reason: string;
  readonly policyId: string;
}

function selectEligibleHost(
  hosts: readonly HostFact[],
  targetHost: string | undefined,
  forbidHq: boolean,
): { ok: boolean; host: string | null; reason?: string } {
  if (targetHost) {
    const match = hosts.find((h) => h.host.toLowerCase() === targetHost.toLowerCase());
    if (!match) return { ok: false, host: null, reason: `unregistered-host:${targetHost}` };
    if (forbidHq && match.hq) return { ok: false, host: null, reason: `hq-host-forbidden:${match.host}` };
    if (match.health === 'unhealthy' || match.health === 'reserved') {
      return { ok: false, host: null, reason: `host-${match.health}:${match.host}` };
    }
    return { ok: true, host: match.host };
  }
  const candidate = [...hosts]
    .filter((h) => (!forbidHq || !h.hq) && h.health !== 'unhealthy' && h.health !== 'reserved' && (!h.paid || h.paidApproved))
    .sort((a, b) => a.priority - b.priority || a.host.localeCompare(b.host))[0];
  return candidate ? { ok: true, host: candidate.host } : { ok: false, host: null, reason: 'no-eligible-host' };
}

/** Pre-TA `allocate-resource` & `pool-admit` decision backed by substrate signals and resource facts. */
export function allocateResource(
  input: ResourceAllocationInput,
  deps: AllocatorDeps = {},
): ResourceAllocationResult {
  const policy = deps.policy ?? loadAllocatorSupervisorPolicy();
  const facts = deps.facts ?? resourceFacts();

  const hostCheck = selectEligibleHost(facts.hosts, input.targetHost, policy.forbidHqHeavyHost);
  if (!hostCheck.ok) {
    return {
      outcome: 'rework',
      reason: hostCheck.reason ?? 'host-not-admitted',
      policyId: policy.policyId,
    };
  }

  let chosenSubstrate: HarnessSubstrate = 'pod';
  let routeReason = 'pod-default';

  if (input.requestedSubstrate === 'local') {
    chosenSubstrate = 'local';
    routeReason = 'explicit-local';
  } else if (input.requestedSubstrate === 'pod') {
    chosenSubstrate = 'pod';
    routeReason = 'explicit-pod';
  } else if (input.autoSignals) {
    const routed = routeAutoSubstrate(input.autoSignals);
    chosenSubstrate = routed.substrate;
    routeReason = routed.reason;
  }

  if (chosenSubstrate === 'pod') {
    const poolCheck = input.poolCheck;
    if (policy.requirePoolMemberReady && poolCheck) {
      if (!poolCheck.ok || (poolCheck.ready.length === 0 && !poolCheck.unmeasured)) {
        // Check if safe local fallback is permitted by policy and signals.
        if (policy.allowLocalFallbackOnlyWhenMemoryBlockedAndSpare && input.autoSignals) {
          const fallback = routeAutoSubstrate(input.autoSignals);
          if (fallback.substrate === 'local') {
            return {
              outcome: 'done',
              lease: {
                substrate: 'local',
                host: hostCheck.host,
                poolMember: null,
                reason: fallback.reason,
              },
              reason: fallback.reason,
              policyId: policy.policyId,
            };
          }
        }
        return {
          outcome: 'rework',
          reason: 'pod-pool-not-ready',
          policyId: policy.policyId,
        };
      }
      return {
        outcome: 'done',
        lease: {
          substrate: 'pod',
          host: hostCheck.host,
          poolMember: poolCheck.ready[0] ?? input.poolSpec ?? null,
          reason: routeReason,
        },
        reason: routeReason,
        policyId: policy.policyId,
      };
    }
    if (policy.requireSubstrateAdmitted && !input.poolSpec && !poolCheck) {
      return {
        outcome: 'rework',
        reason: 'pod-pool-unspecified',
        policyId: policy.policyId,
      };
    }
    return {
      outcome: 'done',
      lease: {
        substrate: 'pod',
        host: hostCheck.host,
        poolMember: input.poolSpec ?? null,
        reason: routeReason,
      },
      reason: routeReason,
      policyId: policy.policyId,
    };
  }

  return {
    outcome: 'done',
    lease: {
      substrate: 'local',
      host: hostCheck.host,
      poolMember: null,
      reason: routeReason,
    },
    reason: routeReason,
    policyId: policy.policyId,
  };
}

export interface AllocatorSupervisorInput {
  readonly ask: string;
  readonly brain: BrainAllocationInput;
  readonly resource: ResourceAllocationInput;
}

export interface AllocatorSupervisorDecision {
  readonly outcome: AllocatorOutcome;
  readonly brain: BrainAllocationResult;
  readonly resource?: ResourceAllocationResult;
  readonly stageTrace: readonly string[];
  readonly policyId: string;
}

/** Run the pre-TA allocator supervisor sequence: allocate-brain → allocate-resource → emit-lease. */
export function runAllocatorSupervisor(
  input: AllocatorSupervisorInput,
  deps: AllocatorDeps = {},
): AllocatorSupervisorDecision {
  const policy = deps.policy ?? loadAllocatorSupervisorPolicy();
  const stageTrace: string[] = ['allocate-brain'];
  const brain = allocateBrain(input.brain, { ...deps, policy });
  if (brain.outcome !== 'done') {
    return {
      outcome: brain.outcome,
      brain,
      stageTrace,
      policyId: policy.policyId,
    };
  }
  stageTrace.push('allocate-resource');
  const resource = allocateResource(input.resource, { ...deps, policy });
  if (resource.outcome !== 'done') {
    return {
      outcome: resource.outcome,
      brain,
      resource,
      stageTrace,
      policyId: policy.policyId,
    };
  }
  stageTrace.push('emit-lease');
  return {
    outcome: 'done',
    brain,
    resource,
    stageTrace,
    policyId: policy.policyId,
  };
}
