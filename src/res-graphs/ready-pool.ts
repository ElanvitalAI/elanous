/**
 * RES-READY-POOL — ready-state resource pool (Pod / VM / host) with demand forecasting,
 * rail build-SHA recheck/rebake, Pod draining->ready recycling, VM role lint, protected VM guard,
 * virtual-clock <=10m boot-to-ready SLA (pregate host + 2 hand tabs), cost cap, and 30m idle stop.
 *
 * Boundary: image build & pinning belong to CLOUD-VM-IMAGE; this module consumes `desiredBuildSha`
 * and verifies readiness without ever emitting credential secret values.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { withOpsValuesText } from '../kit/ops-values/reader.js';

export type PoolUnitKind = 'pod' | 'vm' | 'host';
export type PoolUnitState = 'cold' | 'warming' | 'ready' | 'leased' | 'draining';

export interface ReadyPoolPolicy {
  readonly schema: 1;
  readonly pool: {
    readonly minReady: number;
    readonly maxReady: number;
    readonly targetBurstReady: number;
    readonly idleStopMin: number;
    readonly noWorkWarnMin: number;
    readonly bootReadySlaMin: number;
    readonly requiredHandTabs: number;
    readonly maxHourlyCostUsd: number;
  };
  readonly demandWeights: {
    readonly readyPrPerUnit: number;
    readonly idleHandDeficitPerUnit: number;
    readonly reviewWaitingPerUnit: number;
    readonly preCutBonusUnits: number;
  };
  readonly readiness: {
    readonly requireBuildShaMatch: boolean;
    readonly requireFreshCredentials: boolean;
    readonly requireWarmCache: boolean;
    readonly requireApprovalForVm: boolean;
  };
  readonly vmRoles: {
    readonly allowedRoles: readonly string[];
    readonly requireOwner: boolean;
    readonly requireWakeSleep: boolean;
    readonly protectFromUnauthorizedStop: boolean;
  };
}

export interface VmRoleSpec {
  readonly id: string;
  readonly kind: PoolUnitKind;
  readonly role?: string;
  readonly owner?: string;
  readonly wake?: string;
  readonly sleep?: string;
  readonly protected?: boolean;
  readonly hourlyCostUsd: number;
}

export interface CredentialCheck {
  readonly fresh: boolean;
  readonly provider?: string;
  /** Optional raw token/secret fields accepted by caller input are NEVER persisted or printed. */
  readonly token?: string;
  readonly secret?: string;
  readonly apiKey?: string;
}

export interface ReadinessProbe {
  readonly buildSha: string | null;
  readonly credentials: CredentialCheck;
  readonly cacheWarm: boolean;
  readonly approved: boolean;
  readonly pregateReady: boolean;
  readonly handTabsReady: number;
  readonly bootElapsedMin: number;
}

export interface PoolUnit {
  readonly id: string;
  readonly kind: PoolUnitKind;
  readonly role: string;
  readonly owner: string;
  readonly wake: string;
  readonly sleep: string;
  readonly protected: boolean;
  readonly hourlyCostUsd: number;
  readonly state: PoolUnitState;
  readonly buildSha: string | null;
  readonly credFresh: boolean;
  readonly cacheWarm: boolean;
  readonly approved: boolean;
  readonly pregateReady: boolean;
  readonly handTabsReady: number;
  readonly bootStartedAtMs: number | null;
  readonly readyAtMs: number | null;
  readonly leasedAtMs: number | null;
  readonly leaseOwner: string | null;
  readonly idleSinceMs: number | null;
  readonly lastWorkAtMs: number | null;
  readonly blockedReason: string | null;
  readonly recycleCount: number;
}

export interface DemandSignals {
  readonly readyPrs: number;
  readonly idleHands: number;
  readonly reviewWaiting: number;
  readonly preCutOrPublish: boolean;
}

export interface VmRoleLintFinding {
  readonly unitId: string;
  readonly severity: 'error' | 'warn';
  readonly code: 'role-missing' | 'role-unknown' | 'owner-missing' | 'wake-missing' | 'sleep-missing' | 'idle-no-work';
  readonly message: string;
}

export interface ReadyPoolState {
  readonly schema: 'ready-pool/v1';
  readonly seq: number;
  readonly desiredBuildSha: string;
  readonly updatedAt: string;
  readonly units: readonly PoolUnit[];
}

export interface ReadyPoolEvent {
  readonly at: string;
  readonly seq: number;
  readonly kind:
    | 'warm-start'
    | 'ready'
    | 'ready-refused'
    | 'leased'
    | 'lease-miss'
    | 'draining'
    | 'recycled'
    | 'sha-invalidate'
    | 'idle-stop'
    | 'stop-refused'
    | 'cost-cap-hold';
  readonly unitId: string;
  readonly detail: string;
}

export const readyPoolPolicyPath = (repoRoot = resolve(import.meta.dir, '../..')): string =>
  join(repoRoot, 'graphs', 'policies', 'ready-pool.yaml');

function requirePosInt(obj: Record<string, unknown>, key: string, path: string, allowZero = false): number {
  const v = obj[key];
  const min = allowZero ? 0 : 1;
  if (typeof v !== 'number' || !Number.isInteger(v) || v < min) {
    throw new Error(`ready-pool policy: invalid ${path}.${key}`);
  }
  return v;
}

function requireBool(obj: Record<string, unknown>, key: string, path: string): boolean {
  const v = obj[key];
  if (typeof v !== 'boolean') throw new Error(`ready-pool policy: invalid ${path}.${key}`);
  return v;
}

/** Strict parser for graphs/policies/ready-pool.yaml (fail-closed on missing or invalid fields). */
export function parseReadyPoolPolicy(text: string): ReadyPoolPolicy {
  const raw = parseYaml(text) as Record<string, unknown> | null;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('ready-pool policy: root must be a mapping');
  if (raw.schema !== 1) throw new Error('ready-pool policy: schema must be 1');
  const pool = raw.pool as Record<string, unknown> | undefined;
  const dw = raw.demand_weights as Record<string, unknown> | undefined;
  const rd = raw.readiness as Record<string, unknown> | undefined;
  const vr = raw.vm_roles as Record<string, unknown> | undefined;
  if (!pool || typeof pool !== 'object') throw new Error('ready-pool policy: missing pool');
  if (!dw || typeof dw !== 'object') throw new Error('ready-pool policy: missing demand_weights');
  if (!rd || typeof rd !== 'object') throw new Error('ready-pool policy: missing readiness');
  if (!vr || typeof vr !== 'object') throw new Error('ready-pool policy: missing vm_roles');
  const allowedRoles = vr.allowed_roles;
  if (!Array.isArray(allowedRoles) || allowedRoles.length === 0 || !allowedRoles.every((r) => typeof r === 'string' && r.trim())) {
    throw new Error('ready-pool policy: invalid vm_roles.allowed_roles');
  }
  const minReady = requirePosInt(pool, 'min_ready', 'pool', true);
  const maxReady = requirePosInt(pool, 'max_ready', 'pool');
  if (minReady > maxReady) throw new Error('ready-pool policy: pool.min_ready > pool.max_ready');
  return {
    schema: 1,
    pool: {
      minReady,
      maxReady,
      targetBurstReady: requirePosInt(pool, 'target_burst_ready', 'pool'),
      idleStopMin: requirePosInt(pool, 'idle_stop_min', 'pool'),
      noWorkWarnMin: requirePosInt(pool, 'no_work_warn_min', 'pool'),
      bootReadySlaMin: requirePosInt(pool, 'boot_ready_sla_min', 'pool'),
      requiredHandTabs: requirePosInt(pool, 'required_hand_tabs', 'pool'),
      maxHourlyCostUsd: requirePosInt(pool, 'max_hourly_cost_usd', 'pool'),
    },
    demandWeights: {
      readyPrPerUnit: requirePosInt(dw, 'ready_pr_per_unit', 'demand_weights'),
      idleHandDeficitPerUnit: requirePosInt(dw, 'idle_hand_deficit_per_unit', 'demand_weights'),
      reviewWaitingPerUnit: requirePosInt(dw, 'review_waiting_per_unit', 'demand_weights'),
      preCutBonusUnits: requirePosInt(dw, 'pre_cut_bonus_units', 'demand_weights', true),
    },
    readiness: {
      requireBuildShaMatch: requireBool(rd, 'require_build_sha_match', 'readiness'),
      requireFreshCredentials: requireBool(rd, 'require_fresh_credentials', 'readiness'),
      requireWarmCache: requireBool(rd, 'require_warm_cache', 'readiness'),
      requireApprovalForVm: requireBool(rd, 'require_approval_for_vm', 'readiness'),
    },
    vmRoles: {
      allowedRoles: allowedRoles.map((r) => String(r).trim()),
      requireOwner: requireBool(vr, 'require_owner', 'vm_roles'),
      requireWakeSleep: requireBool(vr, 'require_wake_sleep', 'vm_roles'),
      protectFromUnauthorizedStop: requireBool(vr, 'protect_from_unauthorized_stop', 'vm_roles'),
    },
  };
}

export function loadReadyPoolPolicy(path = readyPoolPolicyPath()): ReadyPoolPolicy {
  return parseReadyPoolPolicy(withOpsValuesText('ready-pool.yaml', readFileSync(path, 'utf8')));   // CAPACITY-OPS-VALUES overlay
}

/** Scrub any accidental secret-looking token patterns from reason/event strings. */
export function sanitizePoolText(input: string): string {
  return input
    .replace(/\b(sk-[A-Za-z0-9_-]{8,}|ghp_[A-Za-z0-9]{8,}|Bearer\s+[A-Za-z0-9._-]{8,}|token=[A-Za-z0-9._-]{4,}|secret=[A-Za-z0-9._-]{4,})\b/giu, '[REDACTED]');
}

/** Create a cold PoolUnit from a declarative VmRoleSpec. */
export function createPoolUnit(spec: VmRoleSpec): PoolUnit {
  return {
    id: spec.id,
    kind: spec.kind,
    role: (spec.role ?? '').trim(),
    owner: (spec.owner ?? '').trim(),
    wake: (spec.wake ?? '').trim(),
    sleep: (spec.sleep ?? '').trim(),
    protected: spec.protected === true,
    hourlyCostUsd: spec.hourlyCostUsd,
    state: 'cold',
    buildSha: null,
    credFresh: false,
    cacheWarm: false,
    approved: false,
    pregateReady: false,
    handTabsReady: 0,
    bootStartedAtMs: null,
    readyAtMs: null,
    leasedAtMs: null,
    leaseOwner: null,
    idleSinceMs: null,
    lastWorkAtMs: null,
    blockedReason: null,
    recycleCount: 0,
  };
}

/** Lint VM/host/pod role declarations (role · owner · wake · sleep) and flag N-minute no-work idle VMs. */
export function lintVmRoles(
  specs: readonly VmRoleSpec[],
  units: readonly PoolUnit[],
  nowMs: number,
  policy: ReadyPoolPolicy,
): VmRoleLintFinding[] {
  const findings: VmRoleLintFinding[] = [];
  const byId = new Map(units.map((u) => [u.id, u]));
  for (const s of specs) {
    const role = (s.role ?? '').trim();
    if (!role) {
      findings.push({ unitId: s.id, severity: 'error', code: 'role-missing', message: `${s.id}: missing role declaration` });
    } else if (!policy.vmRoles.allowedRoles.includes(role)) {
      findings.push({ unitId: s.id, severity: 'error', code: 'role-unknown', message: `${s.id}: unknown role ${role}` });
    }
    if (policy.vmRoles.requireOwner && !(s.owner ?? '').trim()) {
      findings.push({ unitId: s.id, severity: 'error', code: 'owner-missing', message: `${s.id}: missing owner declaration` });
    }
    if (policy.vmRoles.requireWakeSleep) {
      if (!(s.wake ?? '').trim()) {
        findings.push({ unitId: s.id, severity: 'error', code: 'wake-missing', message: `${s.id}: missing wake declaration` });
      }
      if (!(s.sleep ?? '').trim()) {
        findings.push({ unitId: s.id, severity: 'error', code: 'sleep-missing', message: `${s.id}: missing sleep declaration` });
      }
    }
    const u = byId.get(s.id);
    if (u && (u.state === 'ready' || u.state === 'warming')) {
      const idleBase = u.lastWorkAtMs ?? u.idleSinceMs ?? u.readyAtMs ?? u.bootStartedAtMs;
      if (idleBase !== null) {
        const idleMin = (nowMs - idleBase) / 60_000;
        if (idleMin >= policy.pool.noWorkWarnMin) {
          findings.push({
            unitId: s.id,
            severity: 'warn',
            code: 'idle-no-work',
            message: `${s.id}: no work for ${Math.floor(idleMin)}m (>= ${policy.pool.noWorkWarnMin}m)`,
          });
        }
      }
    }
  }
  return findings;
}

/** Forecast target ready count from ready PRs, idle hands, review queue, and cut/publish window. */
export function forecastReadyTarget(signals: DemandSignals, policy: ReadyPoolPolicy): number {
  const prUnits = Math.ceil(Math.max(0, signals.readyPrs) / policy.demandWeights.readyPrPerUnit);
  const reviewUnits = Math.ceil(Math.max(0, signals.reviewWaiting) / policy.demandWeights.reviewWaitingPerUnit);
  const handOffset = Math.floor(Math.max(0, signals.idleHands) / policy.demandWeights.idleHandDeficitPerUnit);
  const cutBonus = signals.preCutOrPublish ? policy.demandWeights.preCutBonusUnits : 0;
  const raw = Math.max(0, prUnits + reviewUnits + cutBonus - handOffset);
  return Math.max(policy.pool.minReady, Math.min(policy.pool.maxReady, raw));
}

/** Evaluate whether a warming/draining unit may enter `ready` (fail-closed, zero secret values recorded). */
export function evaluateUnitReadiness(
  unit: PoolUnit,
  probe: ReadinessProbe,
  desiredBuildSha: string,
  policy: ReadyPoolPolicy,
): { readonly ok: true } | { readonly ok: false; readonly reasons: readonly string[] } {
  const reasons: string[] = [];
  if (!unit.role || !policy.vmRoles.allowedRoles.includes(unit.role)) reasons.push('role-invalid');
  if (policy.vmRoles.requireOwner && !unit.owner) reasons.push('owner-missing');
  if (policy.vmRoles.requireWakeSleep && (!unit.wake || !unit.sleep)) reasons.push('wake-sleep-missing');
  if (unit.kind === 'vm' && policy.readiness.requireApprovalForVm && !probe.approved) reasons.push('unapproved');
  if (policy.readiness.requireBuildShaMatch && probe.buildSha !== desiredBuildSha) {
    reasons.push(`build-sha-mismatch:${probe.buildSha ?? 'none'}!=${desiredBuildSha}`);
  }
  if (policy.readiness.requireFreshCredentials && !probe.credentials.fresh) reasons.push('cred-stale');
  if (policy.readiness.requireWarmCache && !probe.cacheWarm) reasons.push('cache-cold');
  if (unit.kind === 'vm') {
    if (probe.bootElapsedMin > policy.pool.bootReadySlaMin) {
      reasons.push(`boot-sla-exceeded:${probe.bootElapsedMin}m>${policy.pool.bootReadySlaMin}m`);
    }
    if (!probe.pregateReady) reasons.push('pregate-not-ready');
    if (probe.handTabsReady < policy.pool.requiredHandTabs) {
      reasons.push(`hand-tabs-short:${probe.handTabsReady}<${policy.pool.requiredHandTabs}`);
    }
  }
  if (reasons.length > 0) return { ok: false, reasons };
  return { ok: true };
}

/** Active hourly cost across non-cold units. */
export function activeHourlyCostUsd(units: readonly PoolUnit[]): number {
  return units.reduce((sum, u) => (u.state === 'cold' ? sum : sum + u.hourlyCostUsd), 0);
}

/** Invalidate any ready unit whose buildSha no longer matches the new rail desiredBuildSha. */
export function invalidateOnRailShaChange(
  state: ReadyPoolState,
  newDesiredSha: string,
  now: Date,
): { readonly state: ReadyPoolState; readonly invalidated: readonly string[]; readonly events: readonly ReadyPoolEvent[] } {
  const invalidated: string[] = [];
  const events: ReadyPoolEvent[] = [];
  const nextSeq = state.seq + 1;
  const units = state.units.map((u) => {
    if ((u.state === 'ready' || u.state === 'warming') && u.buildSha !== newDesiredSha) {
      invalidated.push(u.id);
      events.push({
        at: now.toISOString(),
        seq: nextSeq,
        kind: 'sha-invalidate',
        unitId: u.id,
        detail: `rail sha changed ${u.buildSha ?? 'none'} -> ${newDesiredSha}; re-warming`,
      });
      return {
        ...u,
        state: 'warming' as const,
        bootStartedAtMs: now.getTime(),
        readyAtMs: null,
        blockedReason: 'sha-rebake-required',
      };
    }
    return u;
  });
  return {
    state: { ...state, seq: nextSeq, desiredBuildSha: newDesiredSha, updatedAt: now.toISOString(), units },
    invalidated,
    events,
  };
}

/** Complete warming (or draining Pod recycle) using a probe; fails closed if any readiness gate fails. */
export function applyReadinessProbe(
  state: ReadyPoolState,
  unitId: string,
  probe: ReadinessProbe,
  policy: ReadyPoolPolicy,
  now: Date,
): { readonly state: ReadyPoolState; readonly becameReady: boolean; readonly blockedReason: string | null; readonly event: ReadyPoolEvent } {
  const nextSeq = state.seq + 1;
  let becameReady = false;
  let blockedReason: string | null = null;
  let event: ReadyPoolEvent = {
    at: now.toISOString(),
    seq: nextSeq,
    kind: 'ready-refused',
    unitId,
    detail: 'unit-not-found',
  };

  const units = state.units.map((u) => {
    if (u.id !== unitId) return u;
    const verdict = evaluateUnitReadiness(u, probe, state.desiredBuildSha, policy);
    if (!verdict.ok) {
      blockedReason = sanitizePoolText(verdict.reasons.join(', '));
      event = {
        at: now.toISOString(),
        seq: nextSeq,
        kind: 'ready-refused',
        unitId,
        detail: blockedReason,
      };
      return {
        ...u,
        state: u.state === 'draining' ? ('cold' as const) : ('warming' as const),
        buildSha: probe.buildSha,
        credFresh: probe.credentials.fresh,
        cacheWarm: probe.cacheWarm,
        approved: probe.approved,
        pregateReady: probe.pregateReady,
        handTabsReady: probe.handTabsReady,
        readyAtMs: null,
        blockedReason,
      };
    }
    becameReady = true;
    const wasDraining = u.state === 'draining';
    event = {
      at: now.toISOString(),
      seq: nextSeq,
      kind: wasDraining ? 'recycled' : 'ready',
      unitId,
      detail: `build=${probe.buildSha} credFresh=true cacheWarm=true tabs=${probe.handTabsReady} pregate=${probe.pregateReady}`,
    };
    return {
      ...u,
      state: 'ready' as const,
      buildSha: probe.buildSha,
      credFresh: true,
      cacheWarm: true,
      approved: probe.approved,
      pregateReady: probe.pregateReady,
      handTabsReady: probe.handTabsReady,
      readyAtMs: now.getTime(),
      idleSinceMs: now.getTime(),
      blockedReason: null,
      recycleCount: wasDraining ? u.recycleCount + 1 : u.recycleCount,
    };
  });

  return {
    state: { ...state, seq: nextSeq, updatedAt: now.toISOString(), units },
    becameReady,
    blockedReason,
    event,
  };
}

/** Instantly lease a `ready` unit matching `desiredBuildSha` (0ms prep wait). */
export function leaseReadyUnit(
  state: ReadyPoolState,
  leaseOwner: string,
  now: Date,
  opts: { readonly kind?: PoolUnitKind; readonly role?: string } = {},
): {
  readonly state: ReadyPoolState;
  readonly leased: PoolUnit | null;
  readonly prepWaitMs: number | null;
  readonly event: ReadyPoolEvent;
} {
  const nextSeq = state.seq + 1;
  const candidate = state.units.find(
    (u) =>
      u.state === 'ready' &&
      u.buildSha === state.desiredBuildSha &&
      u.credFresh &&
      (!opts.kind || u.kind === opts.kind) &&
      (!opts.role || u.role === opts.role),
  );
  if (!candidate) {
    return {
      state,
      leased: null,
      prepWaitMs: null,
      event: { at: now.toISOString(), seq: nextSeq, kind: 'lease-miss', unitId: '-', detail: `no ready unit for ${leaseOwner}` },
    };
  }
  const updatedUnit: PoolUnit = {
    ...candidate,
    state: 'leased',
    leasedAtMs: now.getTime(),
    leaseOwner,
    lastWorkAtMs: now.getTime(),
    idleSinceMs: null,
  };
  const units = state.units.map((u) => (u.id === candidate.id ? updatedUnit : u));
  return {
    state: { ...state, seq: nextSeq, updatedAt: now.toISOString(), units },
    leased: updatedUnit,
    prepWaitMs: 0,
    event: { at: now.toISOString(), seq: nextSeq, kind: 'leased', unitId: candidate.id, detail: `leased to ${leaseOwner} (prepWaitMs=0)` },
  };
}

/** Release a leased unit into `draining` (ready to be recycled for Pods or stopped for VMs). */
export function releaseLeasedUnit(
  state: ReadyPoolState,
  unitId: string,
  now: Date,
): { readonly state: ReadyPoolState; readonly event: ReadyPoolEvent } {
  const nextSeq = state.seq + 1;
  const units = state.units.map((u) =>
    u.id === unitId && u.state === 'leased'
      ? { ...u, state: 'draining' as const, leaseOwner: null, leasedAtMs: null, idleSinceMs: now.getTime(), lastWorkAtMs: now.getTime() }
      : u,
  );
  return {
    state: { ...state, seq: nextSeq, updatedAt: now.toISOString(), units },
    event: { at: now.toISOString(), seq: nextSeq, kind: 'draining', unitId, detail: 'released to draining' },
  };
}

/** Attempt to stop a unit; refuses unauthorized stop on `protected: true` VMs (fail-closed). */
export function stopPoolUnit(
  state: ReadyPoolState,
  unitId: string,
  now: Date,
  opts: { readonly authorizedProtectedStop?: boolean; readonly reason?: string } = {},
): { readonly state: ReadyPoolState; readonly stopped: boolean; readonly refusedReason: string | null; readonly event: ReadyPoolEvent } {
  const nextSeq = state.seq + 1;
  const target = state.units.find((u) => u.id === unitId);
  if (!target) {
    return {
      state,
      stopped: false,
      refusedReason: 'unit-not-found',
      event: { at: now.toISOString(), seq: nextSeq, kind: 'stop-refused', unitId, detail: 'unit-not-found' },
    };
  }
  if (target.protected && !opts.authorizedProtectedStop) {
    const refusedReason = 'protected-vm-stop-refused';
    return {
      state,
      stopped: false,
      refusedReason,
      event: { at: now.toISOString(), seq: nextSeq, kind: 'stop-refused', unitId, detail: refusedReason },
    };
  }
  const units = state.units.map((u) =>
    u.id === unitId
      ? {
          ...u,
          state: 'cold' as const,
          readyAtMs: null,
          leasedAtMs: null,
          leaseOwner: null,
          idleSinceMs: null,
          bootStartedAtMs: null,
          pregateReady: false,
          handTabsReady: 0,
        }
      : u,
  );
  return {
    state: { ...state, seq: nextSeq, updatedAt: now.toISOString(), units },
    stopped: true,
    refusedReason: null,
    event: { at: now.toISOString(), seq: nextSeq, kind: 'idle-stop', unitId, detail: sanitizePoolText(opts.reason ?? 'stopped') },
  };
}

/**
 * Reconcile pool size on one tick:
 *  1. Start warming cold units up to `forecastReadyTarget(signals, policy)` while respecting `maxHourlyCostUsd`.
 *  2. Recycle draining Pods (`draining -> warming`) when demand needs them; otherwise stop idle units past `idleStopMin`
 *     (never stopping `protected: true` units automatically).
 */
export function reconcileReadyPoolTick(
  state: ReadyPoolState,
  signals: DemandSignals,
  policy: ReadyPoolPolicy,
  now: Date,
): {
  readonly state: ReadyPoolState;
  readonly targetReady: number;
  readonly warmingStarted: readonly string[];
  readonly stoppedIdle: readonly string[];
  readonly costCapped: boolean;
  readonly events: readonly ReadyPoolEvent[];
} {
  const targetReady = forecastReadyTarget(signals, policy);
  const events: ReadyPoolEvent[] = [];
  const warmingStarted: string[] = [];
  const stoppedIdle: string[] = [];
  let costCapped = false;
  const nextSeq = state.seq + 1;
  let units = [...state.units];

  // 1. Scale up toward targetReady within hourly cost cap
  const countSupply = () => units.filter((u) => u.state === 'ready' || u.state === 'warming').length;
  let currentCost = activeHourlyCostUsd(units);
  for (let i = 0; i < units.length && countSupply() < targetReady; i += 1) {
    const u = units[i]!;
    if (u.state !== 'cold') continue;
    if (currentCost + u.hourlyCostUsd > policy.pool.maxHourlyCostUsd) {
      costCapped = true;
      events.push({
        at: now.toISOString(),
        seq: nextSeq,
        kind: 'cost-cap-hold',
        unitId: u.id,
        detail: `hourly cost ${currentCost + u.hourlyCostUsd} > cap ${policy.pool.maxHourlyCostUsd}`,
      });
      continue;
    }
    units[i] = { ...u, state: 'warming', bootStartedAtMs: now.getTime(), blockedReason: null };
    currentCost += u.hourlyCostUsd;
    warmingStarted.push(u.id);
    events.push({ at: now.toISOString(), seq: nextSeq, kind: 'warm-start', unitId: u.id, detail: `targetReady=${targetReady}` });
  }

  // 2. Stop idle non-protected ready/draining units when surplus exceeds targetReady and idle >= idleStopMin
  const idleStopMs = policy.pool.idleStopMin * 60_000;
  for (let i = 0; i < units.length; i += 1) {
    const u = units[i]!;
    if (u.protected) continue;
    if (u.state !== 'ready' && u.state !== 'draining') continue;
    const readyCount = units.filter((x) => x.state === 'ready').length;
    if (u.state === 'ready' && readyCount <= targetReady) continue;
    const since = u.idleSinceMs ?? u.readyAtMs;
    if (since !== null && now.getTime() - since >= idleStopMs) {
      units[i] = {
        ...u,
        state: 'cold',
        readyAtMs: null,
        idleSinceMs: null,
        bootStartedAtMs: null,
        pregateReady: false,
        handTabsReady: 0,
      };
      stoppedIdle.push(u.id);
      events.push({
        at: now.toISOString(),
        seq: nextSeq,
        kind: 'idle-stop',
        unitId: u.id,
        detail: `idle >= ${policy.pool.idleStopMin}m`,
      });
    }
  }

  return {
    state: { ...state, seq: nextSeq, updatedAt: now.toISOString(), units },
    targetReady,
    warmingStarted,
    stoppedIdle,
    costCapped,
    events,
  };
}

// ── Single-door atomic persistence (§3a) ───────────────────────────────────────────────────────────────────────────

export function readyPoolPaths(stateRoot: string): {
  readonly dir: string;
  readonly statePath: string;
  readonly eventsPath: string;
} {
  const dir = join(stateRoot, 'ready-pool');
  return { dir, statePath: join(dir, 'state.json'), eventsPath: join(dir, 'events.jsonl') };
}

export function writeReadyPoolState(
  stateRoot: string,
  state: ReadyPoolState,
  events: readonly ReadyPoolEvent[] = [],
): { readonly ok: true } | { readonly ok: false; readonly error: string } {
  const paths = readyPoolPaths(stateRoot);
  try {
    mkdirSync(paths.dir, { recursive: true });
    const tmp = `${paths.statePath}.${process.pid}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
    renameSync(tmp, paths.statePath);
    if (events.length > 0) {
      const lines = events.map((e) => JSON.stringify({ ...e, detail: sanitizePoolText(e.detail) })).join('\n');
      appendFileSync(paths.eventsPath, `${lines}\n`, 'utf8');
    }
    return { ok: true };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

export function readReadyPoolState(
  stateRoot: string,
): { readonly ok: true; readonly state: ReadyPoolState } | { readonly ok: false; readonly missing: boolean; readonly error: string } {
  const paths = readyPoolPaths(stateRoot);
  if (!existsSync(paths.statePath)) return { ok: false, missing: true, error: `ready-pool state missing: ${paths.statePath}` };
  try {
    const parsed = JSON.parse(readFileSync(paths.statePath, 'utf8')) as Partial<ReadyPoolState>;
    if (!parsed || parsed.schema !== 'ready-pool/v1' || !Array.isArray(parsed.units)) {
      return { ok: false, missing: false, error: 'ready-pool state invalid schema' };
    }
    return { ok: true, state: parsed as ReadyPoolState };
  } catch (error) {
    return { ok: false, missing: false, error: `ready-pool state corrupt: ${error instanceof Error ? error.message : String(error)}` };
  }
}
