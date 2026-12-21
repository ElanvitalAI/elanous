/**
 * GATE-POOL-ELASTIC (0.4.3 P0 · GUARDIAN):
 * Pressure-driven elastic gate-host pool backed by `graphs/policies/gate-pool-elastic.yaml`
 * and the `res-graphs/burst` lease ledger. Scales local/LAN idle share first, spills to cloud
 * hosts strictly within the monthly KRW budget cap, and returns leases when the queue drains to 0.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { resolveVmCap, withOpsValuesText } from '../kit/ops-values/reader.js';
import { markRequesterDone, requestLease, type Lease } from './burst.js';

const repoRoot = resolve(import.meta.dir, '../..');
export const GATE_POOL_ELASTIC_POLICY_PATH = resolve(repoRoot, 'graphs/policies/gate-pool-elastic.yaml');

const msPerMin = 60_000; // 출처: 내부 문서 `CONDUCTOR` (unit conversion: 1 min = 60_000 ms)
const minPerHour = 60; // 출처: 내부 문서 `CONDUCTOR` (unit conversion: 1 hour = 60 min)

export type GateHostTier = 'local' | 'cloud';

export interface GatePoolElasticPolicy {
  readonly owner: string;
  readonly requester: string;
  readonly reason: string;
  readonly pressure: {
    readonly queueLengthMin: number;
    readonly waitTimeMin: number;
    readonly targetQueuePerHost: number;
    readonly scaleDownIdleQueue: number;
    readonly scaleDownGraceMin: number;
  };
  readonly tiers: {
    readonly local: {
      readonly kinds: readonly ('local' | 'lan')[];
      readonly maxLoadPerCpu: number;
      readonly ttlMin: number;
    };
    readonly cloud: {
      readonly kinds: readonly 'cloud'[];
      readonly providers: readonly string[];
      readonly maxLoadPerCpu: number;
      readonly ttlMin: number;
      readonly preferReadyPool: boolean;
    };
  };
  readonly monthlyBudget: {
    readonly capKrw: number;
    readonly krwPerUsd: number;
    readonly warnRatio: number;
    readonly blockRatio: number;
  };
}

export interface GatePressureEvent {
  readonly at: string;
  readonly queueLength: number;
  readonly waitMinutes: number;
  readonly inflight: number;
  readonly activeGateHosts: readonly string[];
  readonly idleSince?: string | null;
}

export interface ElasticHostCandidate {
  readonly host: string;
  readonly kind: 'local' | 'lan' | 'cloud';
  readonly provider?: string;
  readonly cpu: number;
  readonly load1: number | null;
  readonly freeSlots: number;
  readonly ready: boolean;
  readonly ratePerHourUsd: number;
  readonly leasable?: boolean;
  readonly reserved?: boolean;
}

export interface ActiveElasticLease {
  readonly host: string;
  readonly tier: GateHostTier;
  readonly leaseId?: string;
  readonly startedAt: string;
  readonly ratePerHourUsd: number;
}

export interface MonthlyBudgetState {
  readonly monthKey: string;
  readonly spentUsd: number;
  readonly capKrw?: number;
  readonly krwPerUsd?: number;
}

export interface GatePoolAction {
  readonly kind: 'lease-and-enroll' | 'release-and-remove' | 'budget-blocked' | 'noop';
  readonly host?: string;
  readonly tier?: GateHostTier;
  readonly estUsd?: number;
  readonly ttlMin?: number;
  readonly why: string;
}

export interface GatePoolReceipt {
  readonly at: string;
  readonly decision: 'scale-up' | 'scale-down' | 'hold' | 'budget-capped';
  readonly event: GatePressureEvent;
  readonly actions: readonly GatePoolAction[];
  readonly poolBefore: readonly string[];
  readonly poolAfter: readonly string[];
  readonly monthlySpendBeforeUsd: number;
  readonly monthlySpendAfterUsd: number;
  readonly monthlyCapUsd: number;
  readonly withinBudget: boolean;
}

export interface GatePoolStateFile {
  readonly updatedAt: string;
  readonly pool: readonly string[];
  readonly activeLeases: readonly ActiveElasticLease[];
  readonly monthlySpentUsd: number;
  readonly monthKey: string;
}

function reqNum(obj: Record<string, unknown> | undefined, key: string, path: string, min: number): number {
  const v = obj?.[key];
  if (typeof v !== 'number' || !Number.isFinite(v) || v < min) {
    throw new Error(`gate-pool-elastic policy: invalid ${path}`);
  }
  return v;
}

function reqStr(obj: Record<string, unknown> | undefined, key: string, path: string): string {
  const v = obj?.[key];
  if (typeof v !== 'string' || !v.trim()) {
    throw new Error(`gate-pool-elastic policy: invalid ${path}`);
  }
  return v.trim();
}

export function parseGatePoolElasticPolicy(text: string): GatePoolElasticPolicy {
  const doc = parseYaml(text) as Record<string, unknown> | null;
  if (!doc || typeof doc !== 'object') throw new Error('gate-pool-elastic policy: empty document');
  const pressure = doc.pressure as Record<string, unknown> | undefined;
  const tiers = doc.tiers as Record<string, unknown> | undefined;
  const local = tiers?.local as Record<string, unknown> | undefined;
  const cloud = tiers?.cloud as Record<string, unknown> | undefined;
  const budget = doc.monthly_budget as Record<string, unknown> | undefined;
  const localKinds = Array.isArray(local?.kinds)
    ? local.kinds.filter((k): k is 'local' | 'lan' => k === 'local' || k === 'lan')
    : [];
  const cloudProviders = Array.isArray(cloud?.providers)
    ? cloud.providers.filter((p): p is string => typeof p === 'string' && p.trim().length > 0)
    : [];
  if (localKinds.length === 0) throw new Error('gate-pool-elastic policy: invalid tiers.local.kinds');
  if (cloudProviders.length === 0) throw new Error('gate-pool-elastic policy: invalid tiers.cloud.providers');
  return {
    owner: reqStr(doc, 'owner', 'owner'),
    requester: reqStr(doc, 'requester', 'requester'),
    reason: reqStr(doc, 'reason', 'reason'),
    pressure: {
      queueLengthMin: reqNum(pressure, 'queue_length_min', 'pressure.queue_length_min', 1),
      waitTimeMin: reqNum(pressure, 'wait_time_min', 'pressure.wait_time_min', 1),
      targetQueuePerHost: reqNum(pressure, 'target_queue_per_host', 'pressure.target_queue_per_host', 1),
      scaleDownIdleQueue: reqNum(pressure, 'scale_down_idle_queue', 'pressure.scale_down_idle_queue', 0),
      scaleDownGraceMin: reqNum(pressure, 'scale_down_grace_min', 'pressure.scale_down_grace_min', 0),
    },
    tiers: {
      local: {
        kinds: localKinds,
        maxLoadPerCpu: reqNum(local, 'max_load_per_cpu', 'tiers.local.max_load_per_cpu', 0.1),
        ttlMin: reqNum(local, 'ttl_min', 'tiers.local.ttl_min', 1),
      },
      cloud: {
        kinds: ['cloud'],
        providers: cloudProviders,
        maxLoadPerCpu: reqNum(cloud, 'max_load_per_cpu', 'tiers.cloud.max_load_per_cpu', 0.1),
        ttlMin: reqNum(cloud, 'ttl_min', 'tiers.cloud.ttl_min', 1),
        preferReadyPool: cloud?.prefer_ready_pool !== false,
      },
    },
    monthlyBudget: {
      capKrw: reqNum({ ...budget, cap_krw: resolveVmCap(budget?.cap_krw) }, 'cap_krw', 'monthly_budget.cap_krw', 1),
      krwPerUsd: reqNum(budget, 'krw_per_usd', 'monthly_budget.krw_per_usd', 1),
      warnRatio: reqNum(budget, 'warn_ratio', 'monthly_budget.warn_ratio', 0),
      blockRatio: reqNum(budget, 'block_ratio', 'monthly_budget.block_ratio', 0.1),
    },
  };
}

export function loadGatePoolElasticPolicy(path = GATE_POOL_ELASTIC_POLICY_PATH): GatePoolElasticPolicy {
  return parseGatePoolElasticPolicy(withOpsValuesText('gate-pool-elastic.yaml', readFileSync(path, 'utf8')));   // CAPACITY-OPS-VALUES overlay
}

const round2 = (n: number): number => Math.round(n * 100) / 100;

function loadPerCpuOf(c: ElasticHostCandidate): number {
  if (c.load1 === null || !Number.isFinite(c.load1) || c.cpu <= 0) return 0;
  return c.load1 / c.cpu;
}

function tierOf(c: ElasticHostCandidate, policy: GatePoolElasticPolicy): GateHostTier | null {
  if (c.kind === 'cloud') {
    if (c.provider && !policy.tiers.cloud.providers.includes(c.provider)) return null;
    return 'cloud';
  }
  return policy.tiers.local.kinds.includes(c.kind) ? 'local' : null;
}

/**
 * Pure elastic gate-pool planner:
 * - Scale-up on queue length or wait-time breach: local/LAN first -> cloud within monthly budget cap.
 * - Scale-down when queue drains to <= scaleDownIdleQueue and inflight === 0 past grace period: cloud first -> local.
 */
export function planGatePoolElastic(input: {
  readonly policy: GatePoolElasticPolicy;
  readonly event: GatePressureEvent;
  readonly candidates: readonly ElasticHostCandidate[];
  readonly activeLeases: readonly ActiveElasticLease[];
  readonly budget: MonthlyBudgetState;
}): GatePoolReceipt {
  const { policy, event, candidates, activeLeases, budget } = input;
  const capKrw = budget.capKrw ?? policy.monthlyBudget.capKrw;
  const krwPerUsd = budget.krwPerUsd ?? policy.monthlyBudget.krwPerUsd;
  const monthlyCapUsd = round2(capKrw / krwPerUsd);
  const hardLimitUsd = monthlyCapUsd * policy.monthlyBudget.blockRatio;
  const spendBefore = round2(Math.max(0, budget.spentUsd));
  const poolBefore = [...new Set(event.activeGateHosts)];
  const poolSet = new Set(poolBefore);

  const overQueue = event.queueLength >= policy.pressure.queueLengthMin;
  const overWait = event.waitMinutes >= policy.pressure.waitTimeMin;

  if (overQueue || overWait) {
    const desiredTotal = Math.max(
      poolBefore.length + 1,
      Math.ceil(event.queueLength / policy.pressure.targetQueuePerHost),
    );
    const needed = Math.max(1, desiredTotal - poolBefore.length);
    const leasedSet = new Set(activeLeases.map(l => l.host));

    const eligible: Array<{ c: ElasticHostCandidate; tier: GateHostTier; lpc: number }> = [];
    for (const c of candidates) {
      if (poolSet.has(c.host) || leasedSet.has(c.host)) continue;
      if (c.leasable === false || c.reserved === true || c.freeSlots <= 0) continue;
      const tier = tierOf(c, policy);
      if (!tier) continue;
      const lpc = loadPerCpuOf(c);
      const maxLpc = tier === 'local' ? policy.tiers.local.maxLoadPerCpu : policy.tiers.cloud.maxLoadPerCpu;
      if (lpc > maxLpc) continue;
      eligible.push({ c, tier, lpc });
    }

    eligible.sort((a, b) => {
      if (a.tier !== b.tier) return a.tier === 'local' ? -1 : 1;
      if (a.tier === 'cloud' && policy.tiers.cloud.preferReadyPool && a.c.ready !== b.c.ready) {
        return a.c.ready ? -1 : 1;
      }
      if (a.c.ratePerHourUsd !== b.c.ratePerHourUsd) return a.c.ratePerHourUsd - b.c.ratePerHourUsd;
      if (a.c.freeSlots !== b.c.freeSlots) return b.c.freeSlots - a.c.freeSlots;
      if (a.lpc !== b.lpc) return a.lpc - b.lpc;
      return a.c.host.localeCompare(b.c.host);
    });

    const actions: GatePoolAction[] = [];
    let projectedSpend = spendBefore;
    let added = 0;
    let budgetBlocked = false;

    for (const item of eligible) {
      if (added >= needed) break;
      if (item.tier === 'local') {
        const ttlMin = policy.tiers.local.ttlMin;
        poolSet.add(item.c.host);
        added += 1;
        actions.push({
          kind: 'lease-and-enroll',
          host: item.c.host,
          tier: 'local',
          estUsd: 0,
          ttlMin,
          why: `local surplus host (freeSlots=${item.c.freeSlots}, load/cpu=${round2(item.lpc)}) enrolled for queue=${event.queueLength} wait=${event.waitMinutes}m`,
        });
        continue;
      }

      const ttlMin = policy.tiers.cloud.ttlMin;
      const estUsd = round2(item.c.ratePerHourUsd * (ttlMin / minPerHour));
      if (projectedSpend + estUsd > hardLimitUsd) {
        budgetBlocked = true;
        actions.push({
          kind: 'budget-blocked',
          host: item.c.host,
          tier: 'cloud',
          estUsd,
          ttlMin,
          why: `monthly budget cap exceeded (${round2(projectedSpend + estUsd)} USD > ${round2(hardLimitUsd)} USD cap)`,
        });
        continue;
      }
      projectedSpend = round2(projectedSpend + estUsd);
      poolSet.add(item.c.host);
      added += 1;
      actions.push({
        kind: 'lease-and-enroll',
        host: item.c.host,
        tier: 'cloud',
        estUsd,
        ttlMin,
        why: `cloud burst host (${item.c.provider ?? 'cloud'}, est=${estUsd} USD, ready=${item.c.ready}) enrolled within monthly cap`,
      });
    }

    if (actions.length === 0) {
      actions.push({ kind: 'noop', why: 'pressure over threshold but no eligible host candidates available' });
    }

    const decision: GatePoolReceipt['decision'] =
      added > 0 ? 'scale-up' : budgetBlocked ? 'budget-capped' : 'hold';
    return {
      at: event.at,
      decision,
      event,
      actions,
      poolBefore,
      poolAfter: [...poolSet],
      monthlySpendBeforeUsd: spendBefore,
      monthlySpendAfterUsd: projectedSpend,
      monthlyCapUsd,
      withinBudget: projectedSpend <= hardLimitUsd,
    };
  }

  // Scale-down check when queue is empty and no lands/gates are in flight.
  if (event.queueLength <= policy.pressure.scaleDownIdleQueue && event.inflight === 0 && activeLeases.length > 0) {
    const nowMs = Date.parse(event.at);
    const idleSinceMs = event.idleSince ? Date.parse(event.idleSince) : nowMs;
    const idleMin = Number.isFinite(nowMs) && Number.isFinite(idleSinceMs) ? (nowMs - idleSinceMs) / msPerMin : 0;
    if (idleMin >= policy.pressure.scaleDownGraceMin) {
      // Return paid cloud leases first, then local leases.
      const ordered = [...activeLeases].sort((a, b) => {
        if (a.tier !== b.tier) return a.tier === 'cloud' ? -1 : 1;
        return a.host.localeCompare(b.host);
      });
      const actions: GatePoolAction[] = [];
      for (const lease of ordered) {
        poolSet.delete(lease.host);
        actions.push({
          kind: 'release-and-remove',
          host: lease.host,
          tier: lease.tier,
          why: `queue=${event.queueLength} idle ${Math.round(idleMin)}m >= ${policy.pressure.scaleDownGraceMin}m — lease returned and host removed from gate pool`,
        });
      }
      return {
        at: event.at,
        decision: 'scale-down',
        event,
        actions,
        poolBefore,
        poolAfter: [...poolSet],
        monthlySpendBeforeUsd: spendBefore,
        monthlySpendAfterUsd: spendBefore,
        monthlyCapUsd,
        withinBudget: spendBefore <= hardLimitUsd,
      };
    }
  }

  return {
    at: event.at,
    decision: 'hold',
    event,
    actions: [{ kind: 'noop', why: `queue=${event.queueLength} wait=${event.waitMinutes}m within policy bounds` }],
    poolBefore,
    poolAfter: poolBefore,
    monthlySpendBeforeUsd: spendBefore,
    monthlySpendAfterUsd: spendBefore,
    monthlyCapUsd,
    withinBudget: spendBefore <= hardLimitUsd,
  };
}

export const gatePoolStatePath = (root: string): string => join(root, 'gate-pool-elastic.json');
export const gatePoolReceiptsPath = (root: string): string => join(root, 'gate-pool-elastic-receipts.jsonl');

export function readGatePoolState(root: string, monthKey: string): GatePoolStateFile {
  const p = gatePoolStatePath(root);
  if (!existsSync(p)) {
    return { updatedAt: '', pool: [], activeLeases: [], monthlySpentUsd: 0, monthKey };
  }
  try {
    const parsed = JSON.parse(readFileSync(p, 'utf8')) as GatePoolStateFile;
    if (parsed.monthKey !== monthKey) {
      return { updatedAt: parsed.updatedAt, pool: parsed.pool ?? [], activeLeases: parsed.activeLeases ?? [], monthlySpentUsd: 0, monthKey };
    }
    return parsed;
  } catch {
    return { updatedAt: '', pool: [], activeLeases: [], monthlySpentUsd: 0, monthKey };
  }
}

export function readGatePoolReceipts(root: string): GatePoolReceipt[] {
  const p = gatePoolReceiptsPath(root);
  if (!existsSync(p)) return [];
  return readFileSync(p, 'utf8')
    .split('\n')
    .filter(Boolean)
    .flatMap(l => { try { return [JSON.parse(l) as GatePoolReceipt]; } catch { return []; } });
}

export interface ApplyGatePoolDeps {
  readonly root: string;
  readonly policy: GatePoolElasticPolicy;
  readonly event: GatePressureEvent;
  readonly candidates: readonly ElasticHostCandidate[];
  readonly monthKey: string;
  readonly baseSpentUsd?: number;
  readonly requestBurstLease?: (host: string, ttlMin: number, reason: string, requester: string, now: Date) => Lease;
  readonly releaseBurstLease?: (hostOrId: string, now: Date) => Lease;
}

/**
 * Plan and apply an elastic gate-pool transition, recording burst leases (via res-graphs/burst),
 * updating `<root>/gate-pool-elastic.json`, and appending a durable JSONL receipt.
 */
export function applyGatePoolElastic(deps: ApplyGatePoolDeps): {
  readonly receipt: GatePoolReceipt;
  readonly state: GatePoolStateFile;
} {
  const now = new Date(deps.event.at);
  const prev = readGatePoolState(deps.root, deps.monthKey);
  const spentUsd = Math.max(prev.monthlySpentUsd, deps.baseSpentUsd ?? 0);
  const receipt = planGatePoolElastic({
    policy: deps.policy,
    event: deps.event,
    candidates: deps.candidates,
    activeLeases: prev.activeLeases,
    budget: { monthKey: deps.monthKey, spentUsd },
  });

  const nextLeases = new Map<string, ActiveElasticLease>(prev.activeLeases.map(l => [l.host, l] as const));
  const reqLease = deps.requestBurstLease ?? ((host, ttlMin, reason, requester, d) =>
    requestLease(deps.root, { host, ttlMin, reason, requester }, d));
  const relLease = deps.releaseBurstLease ?? ((hostOrId, d) => markRequesterDone(deps.root, hostOrId, d));

  for (const act of receipt.actions) {
    if (act.kind === 'lease-and-enroll' && act.host && act.tier && act.ttlMin) {
      const lease = reqLease(act.host, act.ttlMin, deps.policy.reason, `${deps.policy.requester}:${act.host}`, now);
      const cand = deps.candidates.find(c => c.host === act.host);
      nextLeases.set(act.host, {
        host: act.host,
        tier: act.tier,
        leaseId: lease.id,
        startedAt: deps.event.at,
        ratePerHourUsd: cand?.ratePerHourUsd ?? 0,
      });
    } else if (act.kind === 'release-and-remove' && act.host) {
      const existing = nextLeases.get(act.host);
      relLease(existing?.leaseId ?? act.host, now);
      nextLeases.delete(act.host);
    }
  }

  const nextState: GatePoolStateFile = {
    updatedAt: deps.event.at,
    pool: receipt.poolAfter,
    activeLeases: [...nextLeases.values()],
    monthlySpentUsd: receipt.monthlySpendAfterUsd,
    monthKey: deps.monthKey,
  };

  mkdirSync(dirname(gatePoolStatePath(deps.root)), { recursive: true });
  writeFileSync(gatePoolStatePath(deps.root), `${JSON.stringify(nextState, null, 2)}\n`);
  appendFileSync(gatePoolReceiptsPath(deps.root), `${JSON.stringify(receipt)}\n`);
  return { receipt, state: nextState };
}
