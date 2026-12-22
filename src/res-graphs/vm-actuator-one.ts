/**
 * VM-ACTUATOR-ONE — single VM actuation authority and unified threshold engine.
 *
 * S: guardian/lease only emits card/propose (no VM start authority), res-burst-lease had 0 live activations,
 *    and legacy vm-auto thresholds (waiters >= 3 && local_free == 0 for 15m) disagreed with burst pressure and
 *    never consumed RES/graph-state/leases.json -> repeated "+0 VM0" (11-29 night T-1h manual VM start).
 * A: One YAML policy pack (`graphs/policies/vm-actuator.yaml`), one demand evaluator covering both lease requests
 *    and burst/pre-cut pressure, and one single-actuator runner (`vm-auto`) guarded by `leases.lock` + durable
 *    inflight markers (preventing duplicate starts on concurrent requests and mid-run restarts) and fail-closed
 *    result persistence (a write failure never reports PASS).
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import {
  issuePermit,
  LeaseLockError,
  loadLeasesStrict,
  markReady,
  receipt,
  registerBurstHost,
  saveLeases,
  withLeaseLock,
  writeBoard,
  type Lease,
} from './burst.js';

export interface VmActuatorPolicy {
  readonly schema: number;
  readonly authority: {
    readonly singleActuator: 'vm-auto';
    readonly guardianLeaseActions: readonly ('card' | 'propose')[];
    readonly resBurstLeaseDirectActivations: number;
  };
  readonly thresholds: {
    readonly leaseRequestHonored: boolean;
    readonly queueWaitersMin: number;
    readonly sustainMin: number;
    readonly loadPerCpuMin: number;
    readonly burstGateWaitMin: number;
    readonly burstLandQueueMin: number;
    readonly preCutLeadMin: number;
    readonly idleStopMin: number;
    readonly lockStaleMin: number;
  };
  readonly realWork: {
    readonly required: boolean;
    readonly requireDurableReceipt: boolean;
  };
}

export const vmActuatorPolicyPath = (repoRoot = resolve(import.meta.dir, '../..')): string =>
  join(repoRoot, 'graphs', 'policies', 'vm-actuator.yaml');

function reqNumber(obj: Record<string, unknown>, key: string, path: string, min: number): number {
  const v = obj[key];
  if (typeof v !== 'number' || !Number.isFinite(v) || v < min) {
    throw new Error(`vm-actuator policy: invalid ${path}`);
  }
  return v;
}

function reqBoolean(obj: Record<string, unknown>, key: string, path: string): boolean {
  const v = obj[key];
  if (typeof v !== 'boolean') throw new Error(`vm-actuator policy: invalid ${path}`);
  return v;
}

/** Strict YAML parser for graphs/policies/vm-actuator.yaml (throws on missing/invalid fields, no silent defaults). */
export function parseVmActuatorPolicy(text: string): VmActuatorPolicy {
  const raw = parseYaml(text) as Record<string, unknown> | null;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('vm-actuator policy: root must be a mapping');
  const schema = reqNumber(raw, 'schema', 'schema', 1);
  const auth = raw.authority as Record<string, unknown> | undefined;
  const thr = raw.thresholds as Record<string, unknown> | undefined;
  const rw = raw.real_work as Record<string, unknown> | undefined;
  if (!auth || typeof auth !== 'object') throw new Error('vm-actuator policy: missing authority');
  if (!thr || typeof thr !== 'object') throw new Error('vm-actuator policy: missing thresholds');
  if (!rw || typeof rw !== 'object') throw new Error('vm-actuator policy: missing real_work');
  if (auth.single_actuator !== 'vm-auto') throw new Error('vm-actuator policy: authority.single_actuator must be vm-auto');
  const actions = Array.isArray(auth.guardian_lease_actions) ? auth.guardian_lease_actions : [];
  if (!actions.length || !actions.every((a): a is 'card' | 'propose' => a === 'card' || a === 'propose')) {
    throw new Error('vm-actuator policy: authority.guardian_lease_actions must only contain card/propose');
  }
  const direct = reqNumber(auth, 'res_burst_lease_direct_activations', 'authority.res_burst_lease_direct_activations', 0);
  if (direct !== 0) throw new Error('vm-actuator policy: authority.res_burst_lease_direct_activations must be 0');
  return {
    schema,
    authority: {
      singleActuator: 'vm-auto',
      guardianLeaseActions: actions,
      resBurstLeaseDirectActivations: direct,
    },
    thresholds: {
      leaseRequestHonored: reqBoolean(thr, 'lease_request_honored', 'thresholds.lease_request_honored'),
      queueWaitersMin: reqNumber(thr, 'queue_waiters_min', 'thresholds.queue_waiters_min', 1),
      sustainMin: reqNumber(thr, 'sustain_min', 'thresholds.sustain_min', 1),
      loadPerCpuMin: reqNumber(thr, 'load_per_cpu_min', 'thresholds.load_per_cpu_min', 0.1),
      burstGateWaitMin: reqNumber(thr, 'burst_gate_wait_min', 'thresholds.burst_gate_wait_min', 1),
      burstLandQueueMin: reqNumber(thr, 'burst_land_queue_min', 'thresholds.burst_land_queue_min', 1),
      preCutLeadMin: reqNumber(thr, 'pre_cut_lead_min', 'thresholds.pre_cut_lead_min', 1),
      idleStopMin: reqNumber(thr, 'idle_stop_min', 'thresholds.idle_stop_min', 1),
      lockStaleMin: reqNumber(thr, 'lock_stale_min', 'thresholds.lock_stale_min', 1),
    },
    realWork: {
      required: reqBoolean(rw, 'required', 'real_work.required'),
      requireDurableReceipt: reqBoolean(rw, 'require_durable_receipt', 'real_work.require_durable_receipt'),
    },
  };
}

export function loadVmActuatorPolicy(path = vmActuatorPolicyPath()): VmActuatorPolicy {
  return parseVmActuatorPolicy(readFileSync(path, 'utf8'));
}

export interface DrainStopPolicy {
  readonly maxAttempts: number;
  readonly backoffMin: number;
  readonly incident: {
    readonly owner: string;
    readonly coordinator: string;
    readonly severity: string;
  };
}

/** Strict YAML parser for `drain_stop:` in graphs/policies/vm-actuator.yaml. */
export function parseDrainStopPolicy(text: string): DrainStopPolicy {
  const raw = parseYaml(text) as Record<string, unknown> | null;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('vm-actuator policy: root must be a mapping');
  const ds = raw.drain_stop as Record<string, unknown> | undefined;
  if (!ds || typeof ds !== 'object' || Array.isArray(ds)) throw new Error('vm-actuator policy: missing drain_stop');
  const inc = ds.incident as Record<string, unknown> | undefined;
  if (!inc || typeof inc !== 'object' || Array.isArray(inc)) throw new Error('vm-actuator policy: missing drain_stop.incident');
  const reqStr = (obj: Record<string, unknown>, key: string, path: string): string => {
    const v = obj[key];
    if (typeof v !== 'string' || !v.trim()) throw new Error(`vm-actuator policy: invalid ${path}`);
    return v.trim();
  };
  return {
    maxAttempts: reqNumber(ds, 'max_attempts', 'drain_stop.max_attempts', 1),
    backoffMin: reqNumber(ds, 'backoff_min', 'drain_stop.backoff_min', 1),
    incident: {
      owner: reqStr(inc, 'owner', 'drain_stop.incident.owner'),
      coordinator: reqStr(inc, 'coordinator', 'drain_stop.incident.coordinator'),
      severity: reqStr(inc, 'severity', 'drain_stop.incident.severity'),
    },
  };
}

export function loadDrainStopPolicy(path = vmActuatorPolicyPath()): DrainStopPolicy {
  return parseDrainStopPolicy(readFileSync(path, 'utf8'));
}

export interface VmDemandSignal {
  readonly waiters: number;
  readonly localFreeSlots: number;
  readonly avgLoadPerCpu: number;
  readonly sustainMin: number;
  readonly burstActive: boolean;
  readonly burstWantsVmUp: boolean;
  readonly gateWaitMin: number;
  readonly landQueue: number;
  /** Minutes remaining until release cut (e.g. 60 for T-1h night cut). Null when no active cut window. */
  readonly minutesToCut: number | null;
}

export interface SplitActuatorDrift {
  readonly legacyVmAutoWouldStart: boolean;
  readonly burstOrLeaseWantsVm: boolean;
  readonly thresholdMismatch: boolean;
  readonly repeatCause: string | null;
  readonly factors: readonly string[];
}

export interface VmDemandDecision {
  readonly shouldStart: boolean;
  readonly trigger: 'lease-request' | 'burst-pressure' | 'pre-cut-window' | 'queue-load' | 'none';
  readonly reasons: readonly string[];
  readonly leaseId: string | null;
  readonly targetHost: string | null;
  readonly legacyDrift: SplitActuatorDrift;
}

/** Observe why the split legacy stack produced repeated "+0 VM0" (e.g. 11-29 night T-1h). */
export function diagnoseSplitActuatorDrift(
  requestedLeases: readonly Lease[],
  signal: VmDemandSignal,
  policy: VmActuatorPolicy,
): SplitActuatorDrift {
  const t = policy.thresholds;
  const legacyQueue = signal.waiters >= t.queueWaitersMin && signal.localFreeSlots === 0 && signal.sustainMin >= t.sustainMin;
  const legacyLoad = signal.avgLoadPerCpu > t.loadPerCpuMin && signal.waiters >= 1 && signal.localFreeSlots === 0 && signal.sustainMin >= t.sustainMin;
  const legacyVmAutoWouldStart = legacyQueue || legacyLoad;
  const hasLease = requestedLeases.length > 0;
  const preCutPressure = signal.minutesToCut !== null && signal.minutesToCut <= t.preCutLeadMin && (signal.burstActive || hasLease);
  const burstPressure = signal.burstActive && signal.burstWantsVmUp && (signal.gateWaitMin >= t.burstGateWaitMin || signal.landQueue >= t.burstLandQueueMin);
  const burstOrLeaseWantsVm = hasLease || preCutPressure || burstPressure;

  const factors: string[] = [];
  if (burstOrLeaseWantsVm && !legacyVmAutoWouldStart) {
    factors.push('guardian/lease:card-propose-only');
    factors.push('res-burst-lease:activations-0');
    if (hasLease) factors.push('legacy-vm-auto:ignored-leases-json');
    if (signal.localFreeSlots > 0) factors.push(`legacy-vm-auto:blocked-by-local-free=${signal.localFreeSlots}`);
    if (signal.waiters < t.queueWaitersMin) factors.push(`legacy-vm-auto:waiters=${signal.waiters}<${t.queueWaitersMin}`);
    if (signal.sustainMin < t.sustainMin) factors.push(`legacy-vm-auto:sustain=${signal.sustainMin}m<${t.sustainMin}m`);
    if (preCutPressure) factors.push(`burst-t-minus-${signal.minutesToCut}m:threshold-mismatch`);
  }
  const thresholdMismatch = burstOrLeaseWantsVm && !legacyVmAutoWouldStart;
  return {
    legacyVmAutoWouldStart,
    burstOrLeaseWantsVm,
    thresholdMismatch,
    repeatCause: thresholdMismatch ? '+0 VM0: split authority (guardian card/propose only, res-burst-lease 0) + burst/lease vs legacy vm-auto threshold mismatch' : null,
    factors,
  };
}

/** Single unified threshold evaluator: honors lease requests, burst pressure, T-1h pre-cut window, and queue/load triggers. */
export function evaluateVmDemand(
  leases: readonly Lease[],
  signal: VmDemandSignal,
  policy: VmActuatorPolicy,
  fallbackHost: string | null = null,
): VmDemandDecision {
  const requested = leases.filter((l) => l.state === 'requested');
  const legacyDrift = diagnoseSplitActuatorDrift(requested, signal, policy);
  const t = policy.thresholds;

  if (t.leaseRequestHonored && requested.length > 0) {
    const first = requested[0]!;
    return {
      shouldStart: true,
      trigger: 'lease-request',
      reasons: [`requested lease ${first.id} (${first.host})`, ...(legacyDrift.thresholdMismatch ? ['unified-policy-resolved-legacy-mismatch'] : [])],
      leaseId: first.id,
      targetHost: first.host,
      legacyDrift,
    };
  }
  if (signal.minutesToCut !== null && signal.minutesToCut <= t.preCutLeadMin && signal.burstActive && signal.burstWantsVmUp) {
    return {
      shouldStart: true,
      trigger: 'pre-cut-window',
      reasons: [`pre-cut T-${signal.minutesToCut}m <= ${t.preCutLeadMin}m with active burst`],
      leaseId: null,
      targetHost: fallbackHost,
      legacyDrift,
    };
  }
  if (signal.burstActive && signal.burstWantsVmUp && (signal.gateWaitMin >= t.burstGateWaitMin || signal.landQueue >= t.burstLandQueueMin)) {
    return {
      shouldStart: true,
      trigger: 'burst-pressure',
      reasons: [`burst gateWait=${signal.gateWaitMin}m landQueue=${signal.landQueue}`],
      leaseId: null,
      targetHost: fallbackHost,
      legacyDrift,
    };
  }
  if (legacyDrift.legacyVmAutoWouldStart) {
    return {
      shouldStart: true,
      trigger: 'queue-load',
      reasons: [`waiters=${signal.waiters} load=${signal.avgLoadPerCpu.toFixed(2)} sustain=${signal.sustainMin}m`],
      leaseId: null,
      targetHost: fallbackHost,
      legacyDrift,
    };
  }
  return { shouldStart: false, trigger: 'none', reasons: ['no unified VM threshold crossed'], leaseId: null, targetHost: null, legacyDrift };
}

export interface VmActuatorBoundary {
  status(host: string): Promise<'running' | 'stopped' | 'starting' | 'unknown'> | ('running' | 'stopped' | 'starting' | 'unknown');
  start(host: string, leaseId: string, reason: string): Promise<{ ok: boolean; detail: string }> | { ok: boolean; detail: string };
  realWork(host: string, leaseId: string): Promise<{ passed: boolean; exit: number; summary: string }> | { passed: boolean; exit: number; summary: string };
}

export interface VmInflightMarker {
  readonly runId: string;
  readonly host: string;
  readonly leaseId: string;
  readonly state: 'starting' | 'running' | 'verifying';
  readonly startedAt: string;
}

export interface VmExecutionRecord {
  readonly runId: string;
  readonly at: string;
  readonly host: string | null;
  readonly leaseId: string | null;
  readonly authority: {
    readonly singleActuator: 'vm-auto';
    readonly guardianLeaseActions: readonly ('card' | 'propose')[];
    readonly guardianVmStarts: number;
    readonly resBurstLeaseActivations: number;
    readonly vmAutoStarts: number;
  };
  readonly thresholds: {
    readonly trigger: VmDemandDecision['trigger'];
    readonly queueWaitersMin: number;
    readonly sustainMin: number;
    readonly burstGateWaitMin: number;
    readonly burstLandQueueMin: number;
    readonly preCutLeadMin: number;
    readonly leaseRequestHonored: boolean;
  };
  readonly repeatCauseObserved: string | null;
  readonly driftFactors: readonly string[];
  readonly vmState: 'running' | 'stopped' | 'starting' | 'unknown' | 'none';
  readonly realWork: { readonly ran: boolean; readonly passed: boolean; readonly exit: number | null; readonly summary: string };
  readonly resumedAfterRestart: boolean;
  readonly duplicateStartPrevented: boolean;
  readonly skippedReason: string | null;
  readonly resultWritten: boolean;
  readonly writeFailed: boolean;
  readonly error: string | null;
  readonly verdict: 'PASS' | 'FAIL' | 'SKIP';
}

export const inflightMarkerPath = (root: string, host: string): string =>
  join(root, 'vm-actuator-inflight', `${host.replace(/[^\w.-]/g, '_')}.json`);

export const actuatorResultsPath = (root: string): string => join(root, 'vm-actuator-results.jsonl');

/** Live in-process executions keyed by `${resolve(root)}::${host}` so concurrent calls skip while crashed runs recover from the durable marker. */
const activeHostRuns = new Map<string, string>();
const hostRunKey = (root: string, host: string): string => `${resolve(root)}::${host}`;

function readInflightMarker(root: string, host: string): VmInflightMarker | null {
  const p = inflightMarkerPath(root, host);
  if (!existsSync(p)) return null;
  try { return JSON.parse(readFileSync(p, 'utf8')) as VmInflightMarker; } catch { return null; }
}

function writeInflightMarker(root: string, marker: VmInflightMarker): void {
  const p = inflightMarkerPath(root, marker.host);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, `${JSON.stringify(marker)}\n`, { mode: 0o600 });
}

function clearInflightMarker(root: string, host: string): void {
  rmSync(inflightMarkerPath(root, host), { force: true });
}

export interface RunVmActuatorInput {
  readonly root: string;
  readonly runId: string;
  readonly policy: VmActuatorPolicy;
  readonly signal: VmDemandSignal;
  readonly actuator: VmActuatorBoundary;
  readonly now: Date;
  readonly fallbackHost?: string | null;
  /** Optional hook to simulate a process crash/restart right after VM start (before real-work finishes). */
  readonly onAfterStart?: (marker: VmInflightMarker) => void;
  /** Optional durable result writer override (defaults to appendFileSync on vm-actuator-results.jsonl). */
  readonly writeResult?: (path: string, line: string) => void;
}

/**
 * Execute one unified vm-auto cycle:
 * - Guardian/lease actions stay ['card', 'propose'] (0 VM starts).
 * - res-burst-lease activations stay 0 (delegated to vm-auto).
 * - Atomic leases.lock + inflight marker ensure concurrent requests and mid-run restarts never double-start a VM.
 * - Real-work verification is required for PASS, and a durable result write failure fails closed (verdict: 'FAIL').
 */
export async function runVmActuatorOnce(input: RunVmActuatorInput): Promise<VmExecutionRecord> {
  const { root, runId, policy, signal, actuator, now } = input;
  const writeResult = input.writeResult ?? ((p: string, line: string) => {
    mkdirSync(dirname(p), { recursive: true });
    appendFileSync(p, line);
  });

  const baseThresholds = {
    queueWaitersMin: policy.thresholds.queueWaitersMin,
    sustainMin: policy.thresholds.sustainMin,
    burstGateWaitMin: policy.thresholds.burstGateWaitMin,
    burstLandQueueMin: policy.thresholds.burstLandQueueMin,
    preCutLeadMin: policy.thresholds.preCutLeadMin,
    leaseRequestHonored: policy.thresholds.leaseRequestHonored,
  };

  let claim: {
    decision: VmDemandDecision;
    lease: Lease | null;
    host: string | null;
    resumed: boolean;
    alreadyActive: boolean;
    skippedReason: string | null;
  };

  try {
    claim = withLeaseLock(root, runId, () => {
      const leases = loadLeasesStrict(root);
      const decision = evaluateVmDemand(leases, signal, policy, input.fallbackHost ?? null);

      // Check for an inflight marker left by an interrupted run before starting anything new.
      const candidateHosts = [...new Set([
        ...(decision.targetHost ? [decision.targetHost] : []),
        ...leases.filter((l) => l.state === 'active' || l.state === 'requested').map((l) => l.host),
      ])];
      for (const h of candidateHosts) {
        const key = hostRunKey(root, h);
        const liveHolder = activeHostRuns.get(key);
        if (liveHolder) {
          return {
            decision,
            lease: leases.find((l) => l.host === h && l.state === 'active') ?? null,
            host: h,
            resumed: false,
            alreadyActive: true,
            skippedReason: `concurrent run ${liveHolder} already executing for ${h}`,
          };
        }
        const marker = readInflightMarker(root, h);
        if (marker) {
          const matchedLease = leases.find((l) => l.id === marker.leaseId) ?? null;
          activeHostRuns.set(key, runId);
          return {
            decision: decision.shouldStart
              ? decision
              : { ...decision, shouldStart: true, trigger: 'lease-request', leaseId: marker.leaseId, targetHost: h },
            lease: matchedLease,
            host: h,
            resumed: true,
            alreadyActive: false,
            skippedReason: null,
          };
        }
      }

      if (!decision.shouldStart || !decision.targetHost) {
        return { decision, lease: null, host: null, resumed: false, alreadyActive: false, skippedReason: 'no-demand' };
      }

      const host = decision.targetHost;
      const existingActive = leases.find((l) => l.host === host && l.state === 'active');
      if (existingActive) {
        return {
          decision,
          lease: existingActive,
          host,
          resumed: false,
          alreadyActive: true,
          skippedReason: `host ${host} already active under lease ${existingActive.id}`,
        };
      }

      let lease = decision.leaseId ? leases.find((l) => l.id === decision.leaseId) ?? null : null;
      if (!lease) {
        const stamp = now.toISOString().replace(/[-:]/g, '').slice(0, 13);
        lease = {
          id: `L-${host}-${stamp}`,
          host,
          ttlMin: policy.thresholds.preCutLeadMin,
          budgetUsd: null,
          reason: `vm-auto unified: ${decision.reasons.join('; ')}`,
          requester: 'vm-auto',
          state: 'active',
          requestedAt: now.toISOString(),
          startedAt: now.toISOString(),
          endsAt: new Date(now.getTime() + policy.thresholds.preCutLeadMin * 60_000).toISOString(),
        };
        saveLeases(root, [...leases, lease]);
      } else {
        lease.state = 'active';
        lease.startedAt = now.toISOString();
        lease.endsAt = new Date(now.getTime() + lease.ttlMin * 60_000).toISOString();
        saveLeases(root, leases);
      }

      activeHostRuns.set(hostRunKey(root, host), runId);
      writeInflightMarker(root, { runId, host, leaseId: lease.id, state: 'starting', startedAt: now.toISOString() });
      return { decision, lease, host, resumed: false, alreadyActive: false, skippedReason: null };
    });
  } catch (err) {
    const isContention = err instanceof LeaseLockError;
    const message = err instanceof Error ? err.message : String(err);
    return {
      runId,
      at: now.toISOString(),
      host: input.fallbackHost ?? null,
      leaseId: null,
      authority: {
        singleActuator: policy.authority.singleActuator,
        guardianLeaseActions: policy.authority.guardianLeaseActions,
        guardianVmStarts: 0,
        resBurstLeaseActivations: policy.authority.resBurstLeaseDirectActivations,
        vmAutoStarts: 0,
      },
      thresholds: { trigger: 'none', ...baseThresholds },
      repeatCauseObserved: null,
      driftFactors: [],
      vmState: 'none',
      realWork: { ran: false, passed: false, exit: null, summary: isContention ? 'lock contention skipped' : message },
      resumedAfterRestart: false,
      duplicateStartPrevented: isContention,
      skippedReason: isContention ? 'lock-contention' : null,
      resultWritten: false,
      writeFailed: false,
      error: isContention ? null : message,
      verdict: isContention ? 'SKIP' : 'FAIL',
    };
  }

  if (claim.skippedReason || !claim.host || !claim.lease) {
    return {
      runId,
      at: now.toISOString(),
      host: claim.host,
      leaseId: claim.lease?.id ?? null,
      authority: {
        singleActuator: policy.authority.singleActuator,
        guardianLeaseActions: policy.authority.guardianLeaseActions,
        guardianVmStarts: 0,
        resBurstLeaseActivations: policy.authority.resBurstLeaseDirectActivations,
        vmAutoStarts: 0,
      },
      thresholds: { trigger: claim.decision.trigger, ...baseThresholds },
      repeatCauseObserved: claim.decision.legacyDrift.repeatCause,
      driftFactors: claim.decision.legacyDrift.factors,
      vmState: claim.alreadyActive ? 'running' : 'none',
      realWork: { ran: false, passed: false, exit: null, summary: claim.skippedReason ?? 'no-demand' },
      resumedAfterRestart: false,
      duplicateStartPrevented: claim.alreadyActive,
      skippedReason: claim.skippedReason ?? 'no-demand',
      resultWritten: false,
      writeFailed: false,
      error: null,
      verdict: 'SKIP',
    };
  }

  const host = claim.host;
  const lease = claim.lease;
  const runKey = hostRunKey(root, host);
  let vmAutoStarts = 0;
  let duplicateStartPrevented = claim.resumed;
  let vmState: VmExecutionRecord['vmState'] = 'unknown';
  let error: string | null = null;
  let realWork = { ran: false, passed: false, exit: null as number | null, summary: 'skipped' };
  let corePassed = false;
  let resultWritten = false;
  let writeFailed = false;
  let provisional!: Omit<VmExecutionRecord, 'resultWritten' | 'writeFailed' | 'error' | 'verdict'>;

  try {
    vmState = await actuator.status(host);
    if (vmState === 'running' || vmState === 'starting') {
      // Already running/starting (e.g. recovered after mid-run restart) -> NEVER issue a duplicate VM start.
      duplicateStartPrevented = true;
    } else {
      const started = await actuator.start(host, lease.id, claim.decision.reasons.join('; '));
      vmAutoStarts += 1;
      if (!started.ok) {
        error = `vm start failed: ${started.detail}`;
      } else {
        vmState = await actuator.status(host);
        const runningMarker: VmInflightMarker = { runId, host, leaseId: lease.id, state: 'running', startedAt: now.toISOString() };
        writeInflightMarker(root, runningMarker);
        if (input.onAfterStart) {
          input.onAfterStart(runningMarker);
        }
      }
    }

    if (!error && vmState === 'running') {
      writeInflightMarker(root, { runId, host, leaseId: lease.id, state: 'verifying', startedAt: now.toISOString() });
      const rw = await actuator.realWork(host, lease.id);
      realWork = { ran: true, passed: rw.passed && rw.exit === 0, exit: rw.exit, summary: rw.summary };
      if (policy.realWork.required && !realWork.passed) {
        error = `real-work failed (exit=${rw.exit}): ${rw.summary}`;
      }
    } else if (!error) {
      error = `vm did not reach running state (got ${vmState})`;
    }

    corePassed = !error && vmState === 'running' && (!policy.realWork.required || realWork.passed);
    provisional = {
      runId,
      at: now.toISOString(),
      host,
      leaseId: lease.id,
      authority: {
        singleActuator: policy.authority.singleActuator,
        guardianLeaseActions: policy.authority.guardianLeaseActions,
        guardianVmStarts: 0,
        resBurstLeaseActivations: policy.authority.resBurstLeaseDirectActivations,
        vmAutoStarts,
      },
      thresholds: { trigger: claim.decision.trigger, ...baseThresholds },
      repeatCauseObserved: claim.decision.legacyDrift.repeatCause,
      driftFactors: claim.decision.legacyDrift.factors,
      vmState,
      realWork,
      resumedAfterRestart: claim.resumed,
      duplicateStartPrevented,
      skippedReason: null,
    };

    const finalRecordCandidate: VmExecutionRecord = {
      ...provisional,
      resultWritten: true,
      writeFailed: false,
      error,
      verdict: corePassed ? 'PASS' : 'FAIL',
    };

    try {
      if (corePassed) {
        registerBurstHost(root, lease);
        issuePermit(root, lease, 'vm-auto');
        markReady(root, host, 'ready', `vm-auto unified ${runId}: ${realWork.summary}`, now);
        writeBoard(root, now);
      } else {
        withLeaseLock(root, `${runId}-fail`, () => {
          const leases = loadLeasesStrict(root);
          const found = leases.find((l) => l.id === lease.id);
          if (found) {
            found.state = 'failed';
            found.note = error ?? 'vm-auto failed';
            saveLeases(root, leases);
          }
        });
      }
      receipt(root, { kind: corePassed ? 'vm-auto-pass' : 'vm-auto-fail', lease: lease.id, host, vmState, realWork, trigger: claim.decision.trigger }, now);
      writeResult(actuatorResultsPath(root), `${JSON.stringify(finalRecordCandidate)}\n`);
      resultWritten = true;
    } catch (err) {
      writeFailed = true;
      const msg = err instanceof Error ? err.message : String(err);
      error = error ? `${error}; result write failed: ${msg}` : `result write failed: ${msg}`;
    } finally {
      clearInflightMarker(root, host);
    }
  } finally {
    if (activeHostRuns.get(runKey) === runId) activeHostRuns.delete(runKey);
  }

  // Fail closed: if durable receipt write failed, NEVER return PASS.
  const verdict: 'PASS' | 'FAIL' = corePassed && (!policy.realWork.requireDurableReceipt || (resultWritten && !writeFailed)) ? 'PASS' : 'FAIL';
  return {
    ...provisional,
    resultWritten,
    writeFailed,
    error,
    verdict,
  };
}
