// Kit host-liveness · HOST-LIVENESS-ONE-PROBE (0.4.5 P1 · OCCAM-OPS-REVIEW §1 & §8).
// Consolidates 13+3 legacy host-ready / convergence / readiness / heartbeat probes into:
//   (1) guardian world-sweep (single sweep source),
//   (2) one pure host/service liveness reader kit (this module),
//   (3) declarative `absent` trigger (`graphs/triggers/host-liveness-absent.yaml`).
// Core invariants:
//   - Stopped / off / deallocated VMs are NEVER red (`grade: 'off'`, `red: false`).
//   - Slow responses are `yellow` (`red: false`) and probe timeouts are `unknown` (`red: false`).
//   - ONLY confirmed live-host/service down emits `red: true`; recovery clears `red` cleanly.
//   - Legacy host/service liveness cron & launchd entries must audit to 0 after retirement.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';

export type HostTargetKind = 'host' | 'vm' | 'service';
export type HostPowerState = 'on' | 'stopped' | 'deallocated' | 'terminated' | 'unknown';
export type HostDeclaredState = 'live' | 'shadow' | 'off';
export type HostLivenessGrade = 'green' | 'yellow' | 'red' | 'off' | 'unknown';
export type HostLivenessState = 'up' | 'slow' | 'probe-timeout' | 'stopped-vm' | 'recovered' | 'down';

export interface HostLivenessPolicy {
  readonly version: number;
  readonly sweepFreshWithinMin: number;
  readonly slowLatencyMs: number;
  readonly probeTimeoutMs: number;
  readonly downConsecutiveMisses: number;
  readonly stoppedVmStates: readonly string[];
  readonly legacyProbeTokens: readonly string[];
}

export interface WorldSweepHostSample {
  readonly hostId: string;
  readonly kind: HostTargetKind;
  readonly declaredState?: HostDeclaredState;
  readonly powerState?: HostPowerState;
  readonly reachable: boolean;
  readonly latencyMs?: number | null;
  readonly timedOut?: boolean;
  readonly observedAt: string;
  readonly error?: string | null;
}

export interface HostLivenessHistory {
  readonly previousState: HostLivenessState | null;
  readonly previousRed: boolean;
  readonly consecutiveDowns: number;
  readonly consecutiveTimeouts: number;
  readonly lastObservedAt: string | null;
  readonly lastRedAt: string | null;
  readonly lastRecoveredAt: string | null;
}

export interface HostLivenessVerdict {
  readonly hostId: string;
  readonly kind: HostTargetKind;
  readonly grade: HostLivenessGrade;
  readonly state: HostLivenessState;
  readonly red: boolean;
  readonly reason: string;
  readonly consecutiveDowns: number;
  readonly consecutiveTimeouts: number;
  readonly observedAt: string;
}

export interface WorldSweepLivenessSummary {
  readonly evaluatedAt: string;
  readonly verdicts: readonly HostLivenessVerdict[];
  readonly redHostIds: readonly string[];
  readonly recoveredHostIds: readonly string[];
  readonly stoppedVmIds: readonly string[];
  readonly timeoutHostIds: readonly string[];
  readonly slowHostIds: readonly string[];
  readonly nextHistory: ReadonlyMap<string, HostLivenessHistory>;
}

export interface LegacyScheduleEntry {
  readonly id: string;
  readonly surface: 'cron' | 'launchd';
  readonly command: string;
  readonly active: boolean;
}

export interface LegacyProbeAuditReport {
  readonly totalChecked: number;
  readonly activeLegacyCount: number;
  readonly activeLegacyIds: readonly string[];
  readonly retiredClean: boolean;
}

const DEFAULT_POLICY_PATH = resolve(import.meta.dir, '../../../graphs/policies/host-liveness.yaml');

interface RawHostLivenessPolicy {
  version?: unknown;
  sweep_fresh_within_min?: unknown;
  slow_latency_ms?: unknown;
  probe_timeout_ms?: unknown;
  down_consecutive_misses?: unknown;
  stopped_vm_states?: unknown;
  legacy_probe_tokens?: unknown;
}

function positiveNum(value: unknown, field: string, policyPath: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new Error(`Invalid host-liveness policy field "${field}" in ${policyPath}`);
  }
  return value;
}

function stringList(value: unknown, field: string, policyPath: string): string[] {
  if (!Array.isArray(value) || value.length === 0 || !value.every((v) => typeof v === 'string' && v.trim().length > 0)) {
    throw new Error(`Invalid host-liveness policy list "${field}" in ${policyPath}`);
  }
  return value.map((v) => v.trim().toLowerCase());
}

/** Load and fail-closed validate `graphs/policies/host-liveness.yaml`. */
export function loadHostLivenessPolicy(policyPath = DEFAULT_POLICY_PATH): HostLivenessPolicy {
  const raw = readFileSync(policyPath, 'utf8');
  const parsed = parseYaml(raw) as RawHostLivenessPolicy | null;
  if (!parsed || typeof parsed !== 'object') {
    throw new Error(`Invalid host-liveness policy YAML at ${policyPath}`);
  }
  return {
    version: positiveNum(parsed.version, 'version', policyPath),
    sweepFreshWithinMin: positiveNum(parsed.sweep_fresh_within_min, 'sweep_fresh_within_min', policyPath),
    slowLatencyMs: positiveNum(parsed.slow_latency_ms, 'slow_latency_ms', policyPath),
    probeTimeoutMs: positiveNum(parsed.probe_timeout_ms, 'probe_timeout_ms', policyPath),
    downConsecutiveMisses: positiveNum(parsed.down_consecutive_misses, 'down_consecutive_misses', policyPath),
    stoppedVmStates: stringList(parsed.stopped_vm_states, 'stopped_vm_states', policyPath),
    legacyProbeTokens: stringList(parsed.legacy_probe_tokens, 'legacy_probe_tokens', policyPath),
  };
}

/** True when a VM is intentionally powered off / declared off — never eligible for red alerts. */
export function isStoppedVm(sample: Pick<WorldSweepHostSample, 'kind' | 'declaredState' | 'powerState'>, policy: HostLivenessPolicy): boolean {
  if (sample.kind !== 'vm') return false;
  const declared = sample.declaredState?.toLowerCase();
  const power = sample.powerState?.toLowerCase();
  return (declared !== undefined && policy.stoppedVmStates.includes(declared))
    || (power !== undefined && policy.stoppedVmStates.includes(power));
}

function emptyHistory(): HostLivenessHistory {
  return {
    previousState: null,
    previousRed: false,
    consecutiveDowns: 0,
    consecutiveTimeouts: 0,
    lastObservedAt: null,
    lastRedAt: null,
    lastRecoveredAt: null,
  };
}

/** Pure single-target evaluator: classifies one world-sweep observation without false reds. */
export function evaluateHostLiveness(
  sample: WorldSweepHostSample,
  previous: HostLivenessHistory | undefined,
  policy: HostLivenessPolicy = loadHostLivenessPolicy(),
): { readonly verdict: HostLivenessVerdict; readonly nextHistory: HostLivenessHistory } {
  const prev = previous ?? emptyHistory();

  if (isStoppedVm(sample, policy)) {
    const verdict: HostLivenessVerdict = {
      hostId: sample.hostId,
      kind: sample.kind,
      grade: 'off',
      state: 'stopped-vm',
      red: false,
      reason: `stopped-vm:${sample.powerState ?? sample.declaredState ?? 'off'}`,
      consecutiveDowns: 0,
      consecutiveTimeouts: 0,
      observedAt: sample.observedAt,
    };
    return {
      verdict,
      nextHistory: {
        ...prev,
        previousState: 'stopped-vm',
        previousRed: false,
        consecutiveDowns: 0,
        consecutiveTimeouts: 0,
        lastObservedAt: sample.observedAt,
      },
    };
  }

  const timedOut = sample.timedOut === true
    || (!sample.reachable && typeof sample.latencyMs === 'number' && Number.isFinite(sample.latencyMs) && sample.latencyMs >= policy.probeTimeoutMs);

  if (timedOut) {
    const consecutiveTimeouts = prev.consecutiveTimeouts + 1;
    const verdict: HostLivenessVerdict = {
      hostId: sample.hostId,
      kind: sample.kind,
      grade: 'unknown',
      state: 'probe-timeout',
      red: false,
      reason: sample.error ? `probe-timeout:${sample.error}` : 'probe-timeout',
      consecutiveDowns: 0,
      consecutiveTimeouts,
      observedAt: sample.observedAt,
    };
    return {
      verdict,
      nextHistory: {
        ...prev,
        previousState: 'probe-timeout',
        previousRed: false,
        consecutiveDowns: 0,
        consecutiveTimeouts,
        lastObservedAt: sample.observedAt,
      },
    };
  }

  if (sample.reachable) {
    const isSlow = typeof sample.latencyMs === 'number' && Number.isFinite(sample.latencyMs) && sample.latencyMs >= policy.slowLatencyMs;
    if (isSlow) {
      const verdict: HostLivenessVerdict = {
        hostId: sample.hostId,
        kind: sample.kind,
        grade: 'yellow',
        state: 'slow',
        red: false,
        reason: `slow-latency:${sample.latencyMs}ms`,
        consecutiveDowns: 0,
        consecutiveTimeouts: 0,
        observedAt: sample.observedAt,
      };
      return {
        verdict,
        nextHistory: {
          ...prev,
          previousState: 'slow',
          previousRed: false,
          consecutiveDowns: 0,
          consecutiveTimeouts: 0,
          lastObservedAt: sample.observedAt,
        },
      };
    }

    const recovered = prev.previousRed || prev.previousState === 'down';
    const state: HostLivenessState = recovered ? 'recovered' : 'up';
    const verdict: HostLivenessVerdict = {
      hostId: sample.hostId,
      kind: sample.kind,
      grade: 'green',
      state,
      red: false,
      reason: recovered ? 'recovered-from-down' : 'reachable',
      consecutiveDowns: 0,
      consecutiveTimeouts: 0,
      observedAt: sample.observedAt,
    };
    return {
      verdict,
      nextHistory: {
        ...prev,
        previousState: state,
        previousRed: false,
        consecutiveDowns: 0,
        consecutiveTimeouts: 0,
        lastObservedAt: sample.observedAt,
        lastRecoveredAt: recovered ? sample.observedAt : prev.lastRecoveredAt,
      },
    };
  }

  // Unreachable, live (not stopped VM), and not a probe timeout -> confirmed down candidate.
  const consecutiveDowns = prev.consecutiveDowns + 1;
  const red = consecutiveDowns >= policy.downConsecutiveMisses;
  const verdict: HostLivenessVerdict = {
    hostId: sample.hostId,
    kind: sample.kind,
    grade: red ? 'red' : 'yellow',
    state: red ? 'down' : 'slow',
    red,
    reason: sample.error ? `host-down:${sample.error}` : 'host-down',
    consecutiveDowns,
    consecutiveTimeouts: 0,
    observedAt: sample.observedAt,
  };
  return {
    verdict,
    nextHistory: {
      ...prev,
      previousState: verdict.state,
      previousRed: red,
      consecutiveDowns,
      consecutiveTimeouts: 0,
      lastObservedAt: sample.observedAt,
      lastRedAt: red ? sample.observedAt : prev.lastRedAt,
    },
  };
}

/** Evaluate an entire guardian world-sweep batch in a single pass. */
export function evaluateWorldSweepLiveness(
  samples: readonly WorldSweepHostSample[],
  historyMap: ReadonlyMap<string, HostLivenessHistory>,
  evaluatedAt: string,
  policy: HostLivenessPolicy = loadHostLivenessPolicy(),
): WorldSweepLivenessSummary {
  const nextHistory = new Map(historyMap);
  const verdicts: HostLivenessVerdict[] = [];
  const redHostIds: string[] = [];
  const recoveredHostIds: string[] = [];
  const stoppedVmIds: string[] = [];
  const timeoutHostIds: string[] = [];
  const slowHostIds: string[] = [];

  for (const sample of samples) {
    const { verdict, nextHistory: updated } = evaluateHostLiveness(sample, nextHistory.get(sample.hostId), policy);
    nextHistory.set(sample.hostId, updated);
    verdicts.push(verdict);
    if (verdict.red) redHostIds.push(verdict.hostId);
    if (verdict.state === 'recovered') recoveredHostIds.push(verdict.hostId);
    if (verdict.state === 'stopped-vm') stoppedVmIds.push(verdict.hostId);
    if (verdict.state === 'probe-timeout') timeoutHostIds.push(verdict.hostId);
    if (verdict.state === 'slow') slowHostIds.push(verdict.hostId);
  }

  return {
    evaluatedAt,
    verdicts,
    redHostIds,
    recoveredHostIds,
    stoppedVmIds,
    timeoutHostIds,
    slowHostIds,
    nextHistory,
  };
}

/** Audit cron/launchd entries to enforce legacy host/service probe count = 0 after retirement. */
export function auditLegacyHostProbes(
  entries: readonly LegacyScheduleEntry[],
  policy: HostLivenessPolicy = loadHostLivenessPolicy(),
): LegacyProbeAuditReport {
  const activeLegacyIds: string[] = [];
  for (const entry of entries) {
    if (!entry.active) continue;
    const haystack = `${entry.id} ${entry.command}`.toLowerCase();
    const matched = policy.legacyProbeTokens.some((token) => haystack.includes(token));
    if (matched) activeLegacyIds.push(entry.id);
  }
  return {
    totalChecked: entries.length,
    activeLegacyCount: activeLegacyIds.length,
    activeLegacyIds,
    retiredClean: activeLegacyIds.length === 0,
  };
}
