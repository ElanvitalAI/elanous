/**
 * ALLOCATOR-MIDRUN-REBIND (0.4.12 P0) — Mid-run lease TTL, heartbeat, and live rebind
 * for brain routes and compute hosts when conditions shift during a graph run.
 *
 * Reads policy from `graphs/policies/allocator-midrun-rebind.yaml` and candidate facts from
 * `src/kit/resource-facts`, never hardcoding hosts, accounts, or model names.
 */
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { resourceFacts, type HostHealth, type ResourceFacts } from '../kit/resource-facts/index.js';
import { curveFactorFor } from '../kit/resource-facts/llm-mix.js';

export type MidrunTier = 'hard' | 'medium' | 'easy';
export type MidrunRebindTrigger = 'ttl-expired' | 'heartbeat-stale' | 'host-down' | 'brain-exhausted';

export interface AllocatorMidrunRebindPolicy {
  readonly schema: number;
  readonly policyId: string;
  readonly defaultTtlMs: number;
  readonly heartbeatGraceMs: number;
  readonly maxRebindsPerRun: number;
  readonly rebindOnHostUnhealthy: boolean;
  readonly rebindOnQuotaExhausted: boolean;
  readonly rebindOnHeartbeatStale: boolean;
  readonly rebindOnTtlExpired: boolean;
  readonly forbidHqHeavyHost: boolean;
  readonly allowCreditOverflowOnlyWhenExplicit: boolean;
  readonly useByTier: Readonly<Record<MidrunTier, string>>;
}

export const ALLOCATOR_MIDRUN_REBIND_POLICY_PATH = resolve(
  import.meta.dir,
  '../..',
  'graphs/policies/allocator-midrun-rebind.yaml',
);

export function loadAllocatorMidrunRebindPolicy(
  policyPath = ALLOCATOR_MIDRUN_REBIND_POLICY_PATH,
): AllocatorMidrunRebindPolicy {
  if (!existsSync(policyPath)) {
    throw new Error(`allocator-midrun-rebind policy file missing: ${policyPath}`);
  }
  const raw = parseYaml(readFileSync(policyPath, 'utf8')) as {
    schema?: unknown;
    policy_id?: unknown;
    lease?: Record<string, unknown>;
  } | null;
  if (!raw || typeof raw !== 'object' || !raw.lease || typeof raw.lease !== 'object') {
    throw new Error(`allocator-midrun-rebind policy file invalid: ${policyPath}`);
  }
  const lease = raw.lease;
  const bool = (key: string): boolean => lease[key] === true;
  const posInt = (key: string): number => {
    const val = lease[key];
    if (typeof val !== 'number' || !Number.isSafeInteger(val) || val <= 0) {
      throw new Error(`allocator-midrun-rebind policy invalid integer field: ${key}`);
    }
    return val;
  };
  const useRaw = (lease.use_by_tier && typeof lease.use_by_tier === 'object'
    ? lease.use_by_tier
    : {}) as Record<string, unknown>;
  const strUse = (tier: MidrunTier, fallback: string): string =>
    typeof useRaw[tier] === 'string' && (useRaw[tier] as string).trim()
      ? (useRaw[tier] as string).trim()
      : fallback;

  return {
    schema: typeof raw.schema === 'number' ? raw.schema : 1,
    policyId: typeof raw.policy_id === 'string' ? raw.policy_id : 'allocator-midrun-rebind',
    defaultTtlMs: posInt('default_ttl_ms'),
    heartbeatGraceMs: posInt('heartbeat_grace_ms'),
    maxRebindsPerRun: posInt('max_rebinds_per_run'),
    rebindOnHostUnhealthy: bool('rebind_on_host_unhealthy'),
    rebindOnQuotaExhausted: bool('rebind_on_quota_exhausted'),
    rebindOnHeartbeatStale: bool('rebind_on_heartbeat_stale'),
    rebindOnTtlExpired: bool('rebind_on_ttl_expired'),
    forbidHqHeavyHost: bool('forbid_hq_heavy_host'),
    allowCreditOverflowOnlyWhenExplicit: bool('allow_credit_overflow_only_when_explicit'),
    useByTier: {
      hard: strUse('hard', 'hand-hard'),
      medium: strUse('medium', 'hand-medium'),
      easy: strUse('easy', 'hand-easy'),
    },
  };
}

export interface MidrunLease {
  readonly leaseId: string;
  readonly runId: string;
  readonly nodeId: string;
  readonly tier: MidrunTier;
  readonly brainRouteId: string;
  readonly brainProvider: string;
  readonly brainAccount: string;
  readonly brainModel: string;
  readonly brainCost: 'subscription' | 'credits' | 'paid';
  readonly resourceHost: string;
  readonly resourceSubstrate: 'pod' | 'local';
  readonly issuedAtMs: number;
  readonly expiresAtMs: number;
  readonly lastHeartbeatMs: number;
  readonly rebindCount: number;
}

export interface MidrunHealthSignals {
  readonly hostReachable?: boolean;
  readonly hostHealth?: HostHealth;
  readonly brainExhausted?: boolean;
  readonly accountUsedPercent?: number;
  readonly accountCapPercent?: number;
  readonly downHosts?: readonly string[];
  readonly exhaustedRoutes?: readonly string[];
  readonly explicitCreditAllowed?: boolean;
}

export interface MidrunHealthReport {
  readonly healthy: boolean;
  readonly triggers: readonly MidrunRebindTrigger[];
  readonly action: 'keep' | 'rebind';
}

/** Refresh heartbeat on a live lease without mutating the prior snapshot. */
export function recordLeaseHeartbeat(
  lease: MidrunLease,
  nowMs: number,
  extendTtlMs?: number,
): MidrunLease {
  const nextExpiry = extendTtlMs !== undefined && Number.isFinite(extendTtlMs) && extendTtlMs > 0
    ? Math.max(lease.expiresAtMs, nowMs + extendTtlMs)
    : lease.expiresAtMs;
  return {
    ...lease,
    lastHeartbeatMs: nowMs,
    expiresAtMs: nextExpiry,
  };
}

/** Evaluate whether a running node's brain/resource lease is healthy or needs a mid-run rebind. */
export function inspectMidrunLeaseHealth(
  lease: MidrunLease,
  signals: MidrunHealthSignals,
  nowMs: number,
  policy: AllocatorMidrunRebindPolicy = loadAllocatorMidrunRebindPolicy(),
): MidrunHealthReport {
  const triggers: MidrunRebindTrigger[] = [];
  if (policy.rebindOnTtlExpired && nowMs >= lease.expiresAtMs) {
    triggers.push('ttl-expired');
  }
  if (policy.rebindOnHeartbeatStale && nowMs - lease.lastHeartbeatMs > policy.heartbeatGraceMs) {
    triggers.push('heartbeat-stale');
  }
  const downHostSet = new Set((signals.downHosts ?? []).map((h) => h.toLowerCase()));
  const hostDown = signals.hostReachable === false
    || signals.hostHealth === 'unhealthy'
    || signals.hostHealth === 'reserved'
    || downHostSet.has(lease.resourceHost.toLowerCase());
  if (policy.rebindOnHostUnhealthy && hostDown) {
    triggers.push('host-down');
  }
  const exhaustedRouteSet = new Set((signals.exhaustedRoutes ?? []).map((r) => r.toLowerCase()));
  const overCap = signals.accountUsedPercent !== undefined
    && signals.accountCapPercent !== undefined
    && Number.isFinite(signals.accountUsedPercent)
    && Number.isFinite(signals.accountCapPercent)
    && signals.accountUsedPercent >= signals.accountCapPercent;
  const brainExhausted = signals.brainExhausted === true
    || overCap
    || exhaustedRouteSet.has(lease.brainRouteId.toLowerCase());
  if (policy.rebindOnQuotaExhausted && brainExhausted) {
    triggers.push('brain-exhausted');
  }
  return {
    healthy: triggers.length === 0,
    triggers,
    action: triggers.length === 0 ? 'keep' : 'rebind',
  };
}

export interface MidrunRebindRecord {
  readonly runId: string;
  readonly nodeId: string;
  readonly fromLeaseId: string;
  readonly toLeaseId: string;
  readonly fromBrainRouteId: string;
  readonly toBrainRouteId: string;
  readonly fromHost: string;
  readonly toHost: string;
  readonly triggers: readonly MidrunRebindTrigger[];
  readonly atMs: number;
}

export type MidrunRebindDecision =
  | {
      readonly status: 'kept';
      readonly lease: MidrunLease;
      readonly triggers: readonly MidrunRebindTrigger[];
      readonly policyId: string;
    }
  | {
      readonly status: 'rebound';
      readonly lease: MidrunLease;
      readonly record: MidrunRebindRecord;
      readonly triggers: readonly MidrunRebindTrigger[];
      readonly policyId: string;
    }
  | {
      readonly status: 'escalate';
      readonly reason: string;
      readonly lease: MidrunLease;
      readonly triggers: readonly MidrunRebindTrigger[];
      readonly policyId: string;
    };

export interface MidrunRebindOptions {
  readonly nowMs?: number;
  readonly facts?: ResourceFacts;
  readonly policy?: AllocatorMidrunRebindPolicy;
  readonly nextLeaseId?: () => string;
}

/**
 * Evaluate a running node's lease and, if degraded (host down, quota exhausted, stale heartbeat,
 * or TTL expired), rebind cleanly to healthy replacement brain/host facts for node resume.
 */
export function rebindMidrunLease(
  lease: MidrunLease,
  signals: MidrunHealthSignals,
  opts: MidrunRebindOptions = {},
): MidrunRebindDecision {
  const policy = opts.policy ?? loadAllocatorMidrunRebindPolicy();
  const facts = opts.facts ?? resourceFacts();
  const nowMs = opts.nowMs ?? Date.now();
  const health = inspectMidrunLeaseHealth(lease, signals, nowMs, policy);
  if (health.healthy) {
    return { status: 'kept', lease, triggers: [], policyId: policy.policyId };
  }
  if (lease.rebindCount >= policy.maxRebindsPerRun) {
    return {
      status: 'escalate',
      reason: 'max-rebinds-exceeded',
      lease,
      triggers: health.triggers,
      policyId: policy.policyId,
    };
  }

  const downHostSet = new Set((signals.downHosts ?? []).map((h) => h.toLowerCase()));
  if (health.triggers.includes('host-down')) downHostSet.add(lease.resourceHost.toLowerCase());

  const exhaustedRouteSet = new Set((signals.exhaustedRoutes ?? []).map((r) => r.toLowerCase()));
  if (health.triggers.includes('brain-exhausted')) exhaustedRouteSet.add(lease.brainRouteId.toLowerCase());

  // 1. Resolve brain route (keep current if healthy, else pick next eligible route from resource facts).
  let nextBrain = {
    routeId: lease.brainRouteId,
    provider: lease.brainProvider,
    account: lease.brainAccount,
    model: lease.brainModel,
    cost: lease.brainCost,
  };
  if (health.triggers.includes('brain-exhausted')) {
    const useKey = policy.useByTier[lease.tier];
    const order = facts.llm.uses[useKey]?.order ?? [];
    const capPct = facts.caps.accountCap * 100;
    const usage = new Map<string, number>();
    for (const acct of facts.accounts) {
      if (acct.usedPercent !== null && Number.isFinite(acct.usedPercent)) {
        usage.set(acct.id.toLowerCase(), acct.usedPercent);
        usage.set(acct.account.toLowerCase(), acct.usedPercent);
      }
    }
    let found: typeof nextBrain | undefined;
    for (const routeId of order) {
      if (exhaustedRouteSet.has(routeId.toLowerCase())) continue;
      const route = facts.llm.routes[routeId];
      if (!route) continue;
      if ((route.cost === 'credits' || route.cost === 'paid')
        && policy.allowCreditOverflowOnlyWhenExplicit
        && !signals.explicitCreditAllowed) {
        continue;
      }
      const acctName = route.accounts[0] ?? 'default';
      const used = usage.get(`${route.provider}:${acctName}`.toLowerCase()) ?? usage.get(acctName.toLowerCase());
      if (route.cost === 'subscription' && used !== undefined && used >= capPct) continue;
      if (route.cost === 'subscription' && curveFactorFor(route.provider, used ?? null) <= 0) continue; // LLM-CURVE-BYPASS-PATHS
      found = {
        routeId,
        provider: route.provider,
        account: acctName,
        model: route.model,
        cost: route.cost,
      };
      break;
    }
    if (!found) {
      return {
        status: 'escalate',
        reason: 'no-healthy-replacement-brain',
        lease,
        triggers: health.triggers,
        policyId: policy.policyId,
      };
    }
    nextBrain = found;
  }

  // 2. Resolve compute host (keep current if healthy, else pick next eligible non-HQ host from resource facts).
  let nextHost = lease.resourceHost;
  if (health.triggers.includes('host-down')) {
    const candidate = [...facts.hosts]
      .filter((h) => !downHostSet.has(h.host.toLowerCase())
        && (!policy.forbidHqHeavyHost || !h.hq)
        && h.health !== 'unhealthy'
        && h.health !== 'reserved'
        && (!h.paid || h.paidApproved))
      .sort((a, b) => a.priority - b.priority || a.host.localeCompare(b.host))[0];
    if (!candidate) {
      return {
        status: 'escalate',
        reason: 'no-healthy-replacement-host',
        lease,
        triggers: health.triggers,
        policyId: policy.policyId,
      };
    }
    nextHost = candidate.host;
  }

  const nextRebindCount = lease.rebindCount + 1;
  const toLeaseId = opts.nextLeaseId ? opts.nextLeaseId() : `${lease.leaseId}-r${nextRebindCount}`;
  const rebound: MidrunLease = {
    ...lease,
    leaseId: toLeaseId,
    brainRouteId: nextBrain.routeId,
    brainProvider: nextBrain.provider,
    brainAccount: nextBrain.account,
    brainModel: nextBrain.model,
    brainCost: nextBrain.cost,
    resourceHost: nextHost,
    issuedAtMs: nowMs,
    expiresAtMs: nowMs + policy.defaultTtlMs,
    lastHeartbeatMs: nowMs,
    rebindCount: nextRebindCount,
  };
  const record: MidrunRebindRecord = {
    runId: lease.runId,
    nodeId: lease.nodeId,
    fromLeaseId: lease.leaseId,
    toLeaseId,
    fromBrainRouteId: lease.brainRouteId,
    toBrainRouteId: rebound.brainRouteId,
    fromHost: lease.resourceHost,
    toHost: rebound.resourceHost,
    triggers: health.triggers,
    atMs: nowMs,
  };
  return {
    status: 'rebound',
    lease: rebound,
    record,
    triggers: health.triggers,
    policyId: policy.policyId,
  };
}
