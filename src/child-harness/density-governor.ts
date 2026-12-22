// CHILD-HARNESS-DENSITY-GOVERNOR — admit child-harness capsules from the guardian's measured view.
// RAM and CPU per child are samples, never a constant guessed in code. Policy YAML is the only numeric source; every value is clamped on read.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';

export const DENSITY_POLICY_REL = 'graphs/policies/child-harness-density.yaml';

export interface ClampSpec {
  readonly value: number;
  readonly min: number;
  readonly max: number;
}

export interface DensityPolicy {
  readonly osReserveMb: number;
  readonly fallbackChildRssMb: number;
  readonly fallbackCpuPerChild: number;
  readonly backpressureFreeFraction: number;
  readonly bodies: readonly ['child-harness', 'subagent', 'mission'];
  readonly procLifecycleNa: readonly string[];
}

export interface ChildSample {
  /** Measured RSS of one live child-harness process (MiB). Non-positive samples are dropped. */
  readonly rssMb: number;
  /** Measured CPU cores that child is using. Non-positive samples are dropped. */
  readonly cpu: number;
}

/** Guardian common view of one host. Totals are measured; children are measured samples. */
export interface GuardianHostView {
  readonly hostId: string;
  /** Total RAM (MiB). */
  readonly totalRamMb: number;
  /** RAM the OS reports free now (MiB). */
  readonly freeRamMb: number;
  readonly cpus: number;
  /** 1-minute load average. */
  readonly load1: number;
  /** true when the host was preempted or lost — admit nothing, queue everyone. */
  readonly preempted?: boolean;
  readonly childSamples: readonly ChildSample[];
}

export type DensityBody = 'child-harness' | 'subagent' | 'mission';

export interface BodyOutputSample {
  readonly body: DensityBody;
  /** Usable outputs finished in the window (a landed artifact, not a retry). */
  readonly usableOutputs: number;
  /** GB·h that body actually held (measured RSS × hours). */
  readonly gbHours: number;
}

export interface FedDensityKpiRow {
  readonly body: DensityBody;
  /** Usable outputs per GB·h. null when gbHours is not positive (unmeasured, never a fake 0). */
  readonly usablePerGbHour: number | null;
}

export interface AdmitDecision {
  readonly admitted: number;
  readonly waiting: number;
  /** Request indexes that run now, in request order. */
  readonly admittedIndexes: readonly number[];
  /** Request indexes held by backpressure, in request order. */
  readonly waitingIndexes: readonly number[];
  readonly perChildRssMb: number;
  readonly perChildCpu: number;
  readonly measured: boolean;
  readonly usableRamMb: number;
  readonly reason: 'ok' | 'preempted' | 'no-room' | 'backpressure' | 'empty' | 'oversize';
}

export interface DensityRequest {
  readonly id: string;
  /** Optional measured RSS for this request (MiB). Absent = the view's measured mean. */
  readonly rssMb?: number;
}

const clamp = (n: number, min: number, max: number): number => Math.min(max, Math.max(min, n));

function readClamp(raw: unknown, key: string, errors: string[]): number {
  const o = (raw ?? {}) as Record<string, unknown>;
  const value = o.value;
  const min = o.min;
  const max = o.max;
  if (typeof value !== 'number' || typeof min !== 'number' || typeof max !== 'number' || !(min <= max)) {
    errors.push(`${key}: {value,min,max} numbers with min<=max are required`);
    return 0;
  }
  return clamp(value, min, max);
}

/** Parse and clamp. Missing or bad keys are listed; the governor never runs on a guess. */
export function parseDensityPolicy(text: string): { policy: DensityPolicy | null; errors: string[] } {
  const errors: string[] = [];
  let doc: Record<string, unknown> = {};
  try {
    const parsed = parseYaml(text);
    if (!parsed || typeof parsed !== 'object') errors.push('policy: a mapping is required');
    else doc = parsed as Record<string, unknown>;
  } catch (error) {
    errors.push(`policy: ${error instanceof Error ? error.message : String(error)}`);
  }
  const bodies = doc.bodies;
  const expected = ['child-harness', 'subagent', 'mission'];
  if (!Array.isArray(bodies) || expected.some((b, i) => bodies[i] !== b)) {
    errors.push('bodies: must be [child-harness, subagent, mission]');
  }
  const na = doc.proc_lifecycle_na;
  if (!Array.isArray(na) || na.some((x) => typeof x !== 'string')) errors.push('proc_lifecycle_na: a list of strings is required');
  const policy: DensityPolicy = {
    osReserveMb: readClamp(doc.os_reserve_mb, 'os_reserve_mb', errors),
    fallbackChildRssMb: readClamp(doc.fallback_child_rss_mb, 'fallback_child_rss_mb', errors),
    fallbackCpuPerChild: readClamp(doc.fallback_cpu_per_child, 'fallback_cpu_per_child', errors),
    backpressureFreeFraction: readClamp(doc.backpressure_free_fraction, 'backpressure_free_fraction', errors),
    bodies: ['child-harness', 'subagent', 'mission'],
    procLifecycleNa: Array.isArray(na) ? na.filter((x): x is string => typeof x === 'string') : [],
  };
  return errors.length ? { policy: null, errors } : { policy, errors };
}

export function loadDensityPolicy(root = process.cwd()): DensityPolicy {
  const path = join(root, DENSITY_POLICY_REL);
  if (!existsSync(path)) throw new Error(`child-harness density policy missing: ${path}`);
  const parsed = parseDensityPolicy(readFileSync(path, 'utf8'));
  if (!parsed.policy) throw new Error(parsed.errors.join('; '));
  return parsed.policy;
}

function positiveMean(values: readonly number[]): number | null {
  const ok = values.filter((n) => Number.isFinite(n) && n > 0);
  if (!ok.length) return null;
  return ok.reduce((a, b) => a + b, 0) / ok.length;
}

/** Mean measured RSS and CPU. `measured` is false when every sample was missing — the fallback is then named, not pretended. */
export function measuredChildCost(view: GuardianHostView, policy: DensityPolicy): { rssMb: number; cpu: number; measured: boolean } {
  const rss = positiveMean(view.childSamples.map((s) => s.rssMb));
  const cpu = positiveMean(view.childSamples.map((s) => s.cpu));
  return {
    rssMb: rss ?? policy.fallbackChildRssMb,
    cpu: cpu ?? policy.fallbackCpuPerChild,
    measured: rss !== null && cpu !== null,
  };
}

/**
 * Admit as many requests as measured RAM and CPU allow. The next one waits (backpressure), it is not refused away.
 * A preempted host admits none. A request whose own RSS exceeds usable RAM waits (oversize) and does not consume a slot.
 * `enabled: false` is the repair switched off: every request is admitted with no cap (the proof must go RED).
 */
export function admitChildHarness(
  view: GuardianHostView,
  requests: readonly DensityRequest[],
  policy: DensityPolicy,
  enabled = true,
): AdmitDecision {
  const cost = measuredChildCost(view, policy);
  const usableRamMb = Math.max(0, Math.min(view.totalRamMb - policy.osReserveMb, view.freeRamMb));
  const empty: AdmitDecision = {
    admitted: 0, waiting: requests.length, admittedIndexes: [], waitingIndexes: requests.map((_, i) => i),
    perChildRssMb: cost.rssMb, perChildCpu: cost.cpu, measured: cost.measured, usableRamMb,
    reason: requests.length === 0 ? 'empty' : 'no-room',
  };
  if (!enabled) {
    return {
      ...empty,
      admitted: requests.length,
      waiting: 0,
      admittedIndexes: requests.map((_, i) => i),
      waitingIndexes: [],
      reason: requests.length === 0 ? 'empty' : 'ok',
    };
  }
  if (view.preempted) return { ...empty, reason: 'preempted' };
  if (requests.length === 0) return { ...empty, reason: 'empty' };
  const cpuRoom = Math.max(0, view.cpus - Math.max(0, view.load1));
  const ramSlots = Math.floor(usableRamMb / cost.rssMb);
  const cpuSlots = Math.floor(cpuRoom / cost.cpu);
  const cap = Math.max(0, Math.min(ramSlots, cpuSlots));
  const admittedIndexes: number[] = [];
  const waitingIndexes: number[] = [];
  let usedMb = 0;
  let oversize = false;
  for (let i = 0; i < requests.length; i++) {
    const rss = requests[i]!.rssMb && requests[i]!.rssMb! > 0 ? requests[i]!.rssMb! : cost.rssMb;
    const tooBig = rss > usableRamMb;
    if (tooBig) oversize = true;
    if (!tooBig && admittedIndexes.length < cap && usedMb + rss <= usableRamMb) {
      admittedIndexes.push(i);
      usedMb += rss;
    } else waitingIndexes.push(i);
  }
  const waiting = waitingIndexes.length;
  const reserveBreached = admittedIndexes.length > 0 && usableRamMb - usedMb < usableRamMb * policy.backpressureFreeFraction;
  const reason: AdmitDecision['reason'] = oversize && admittedIndexes.length === 0 ? 'oversize'
    : admittedIndexes.length === 0 ? 'no-room'
    : waiting > 0 || reserveBreached ? 'backpressure' : 'ok';
  return {
    admitted: admittedIndexes.length,
    waiting,
    admittedIndexes,
    waitingIndexes,
    perChildRssMb: cost.rssMb,
    perChildCpu: cost.cpu,
    measured: cost.measured,
    usableRamMb,
    reason,
  };
}

/** Usable output per GB·h for each body, from the same measured samples. Unmeasured gbHours stays null. */
export function fedDensityKpi(samples: readonly BodyOutputSample[]): readonly FedDensityKpiRow[] {
  const order: DensityBody[] = ['child-harness', 'subagent', 'mission'];
  return order.map((body) => {
    const rows = samples.filter((s) => s.body === body);
    const outputs = rows.reduce((a, s) => a + Math.max(0, s.usableOutputs), 0);
    const gbHours = rows.reduce((a, s) => a + Math.max(0, s.gbHours), 0);
    return { body, usablePerGbHour: gbHours > 0 ? outputs / gbHours : null };
  });
}

