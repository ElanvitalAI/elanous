import type { PodPoolMember, PoolKubectl } from './pod-pool.js';
import { debug } from '../../debug/log.js';
import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { closeSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { dlopen } from 'bun:ffi';
import { hostLeaseBaseDir, type PendingJobIdentity } from '../../pod-lease/host-lease.js';

/** The harness Pod's container requests (self-implement-pod Job manifest). Lives here so admission reuses the real request. */
// POD-CPU-REQUEST-RIGHTSIZE(10-09 · OP 실측): 하니스 Pod 실사용은 대부분 100m 미만(LLM 응답 대기)인데 요청 1 CPU 를
//   잡아 msb1 32코어가 «요청 31/32»로 막혔다(실사용 4.6코어 · 14%). 요청은 실사용 근처로, 한도(4)는 그대로 — 몰릴 때는 한도까지 쓴다.
//   게이트·pod-command 기본은 pod-command-job.ts 의 POD_COMMAND_CPU_REQUEST_DEFAULT(1)로 따로 둔다(테스트 조각은 CPU 를 실제로 쓴다).
// SI-TASK-ADMIT-RIGHTSIZE: one host env restores the previous 6Gi request and uncapped p95 admission.
// An invalid override fails conservative at 6Gi rather than silently under-reserving a Pod.
export function resolveSiTaskMemoryPolicy(override: string | undefined): { requestMemory: string; admissionCapBytes: number | null; source: string } {
  if (override === undefined) return { requestMemory: '3Gi', admissionCapBytes: 3 * 1024 ** 3, source: 'default' };
  if (override === '6Gi') return { requestMemory: '6Gi', admissionCapBytes: null, source: 'override' };
  return { requestMemory: '6Gi', admissionCapBytes: null, source: 'invalid-override-fallback' };
}
const siMemoryPolicy = resolveSiTaskMemoryPolicy(process.env.ELANOUS_POD_SI_REQUEST_MEMORY);
export const POD_CHILD_REQUESTS = { cpu: '250m', memory: siMemoryPolicy.requestMemory } as const;
/** Finished harness and command Jobs release their Pod slots after 30 minutes. */
export const POD_JOB_TTL_AFTER_FINISHED_SECONDS = 1800;
/** 게이트가 돌 때 하니스 «한 자리»로 셈하는 CPU — 요청(250m)보다 보수적으로 1 코어를 잡아 게이트 조각의 CPU 를 지킨다(GATE-RESERVE-AUTO 셈은 그대로). */
export const HARNESS_SLOT_CPU_BESIDE_GATE = '1';
/** POD-ADMIT-BY-USAGE — observed usage is scaled by this before it reserves memory. */
const POD_USAGE_HEADROOM = 1.5;
/** New standard si-task admission only. Existing Running Pods keep their observed/requested reservation. */
export const POD_SI_ADMISSION_CAP_BYTES = siMemoryPolicy.admissionCapBytes;
/** POD-ADMIT-BY-USAGE — a node keeps at least this share of allocatable memory free (real usage and bookkeeping). */
const POD_NODE_FREE_FLOOR_RATIO = 0.1;

/** Persisted on a Job admitted through the host lease; the file lease remains until its Pod is observed Running or terminal. */
export const POD_HOST_LEASE_ANNOTATION = 'elanous.dev/host-lease-admitted';

// `get pods --all-namespaces -o json` on a busy cluster is several MB — the default spawnSync
// buffer fails with ENOBUFS (10-03 msb1 measured). Same proxy stripping as the Pod launch kubectl.
export const LEASE_KUBECTL_MAX_BUFFER = 256 * 1024 * 1024;
export function leaseKubectl(args: readonly string[], input?: string): { status: number | null; stdout: string; stderr: string } {
  const env = { ...process.env };
  for (const k of ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy', 'ALL_PROXY', 'all_proxy']) delete env[k];
  const r = spawnSync('kubectl', [...args], { encoding: 'utf8', input, env, timeout: 120_000, maxBuffer: LEASE_KUBECTL_MAX_BUFFER });
  const error = (r.error as NodeJS.ErrnoException | undefined)?.code === 'ENOBUFS'
    ? `kubectl 출력 너무 큼 (ENOBUFS; maxBuffer=${LEASE_KUBECTL_MAX_BUFFER} bytes)`
    : r.error ? String(r.error) : '';
  return { status: r.status, stdout: r.stdout ?? '', stderr: (r.stderr ?? '') + error };
}

export interface PodLeaseMember {
  context: string;
  capacity: number;
  /** POD-POOL-UNCAPPED-SPEC — `capacity` came from the spec default (`:N` absent), not from the operator. */
  capacityDefaulted?: boolean;
  running: number | null;
  pending: number | null;
  /** Job names of Pending harness Pods already included in pending (used to avoid counting the same Job's host lease twice). */
  pendingJobs?: PendingJobIdentity[];
  /** Running harness Pods whose Jobs predate host lease admission. */
  unleasedRunning: number | null;
  memoryLimitBytes: number | null;
  /** All-node allocatable memory, before existing reservations. */
  allocatableMemoryBytes: number | null;
  allocatableCpuMillicores: number | null;
  /** Node-by-node memory left after all assigned Pod requests and harness Running limits. */
  availableMemoryByNodeBytes: number[] | null;
  reason: string | null;
  /**
   * POD-ADMIT-BY-USAGE (only when measured with `measureUsage`): observed memory of Running harness Pods
   * (`kubectl top pods`). null = metrics unreadable (see usageReason) — every Pod is then reserved at its limit, as before.
   */
  harnessUsageBytes?: number[] | null;
  usageReason?: string | null;
  /** GATE-RESERVE-AUTO — non-terminal release-gate shard Jobs (`gate-<uuid>`, kind=command). */
  gateJobs?: number | null;
  /** GATE-RESERVE-AUTO — of those, Jobs whose Pod is not bound to a node yet (not created, or Pending unscheduled). */
  gateUnboundJobs?: number | null;
  /** GATE-RESERVE-AUTO — CPU requested by the non-terminal gate Jobs' Pod templates (observability; Infinity: unreadable). */
  gateCpuMillicores?: number | null;
  /** GATE-RESERVE-AUTO — allocatable CPU of the schedulable (Ready, untainted, cordon-free) nodes. */
  schedulableCpuMillicores?: number | null;
  /** GATE-RESERVE-AUTO — per schedulable node: allocatable CPU − requests of every non-terminal Pod bound to it (gate Pods too). */
  cpuFreeByNodeMillicores?: number[] | null;
  /** GATE-RESERVE-AUTO — CPU requested by harness Pods still waiting for a node (they take CPU somewhere once bound). */
  pendingHarnessCpuMillicores?: number | null;
  /** Pool-wide harness reservation: Σ min(limit, max(request, usage×1.5)), or max(request, limit) when the Pod's usage is unmeasured. */
  memoryReservedBytes?: number | null;
  /** Parallel to availableMemoryByNodeBytes: each schedulable node's allocatable memory. */
  allocatableMemoryByNodeBytes?: number[] | null;
  /** Parallel to availableMemoryByNodeBytes: each node's real memory use (`kubectl top nodes`), null when unmeasured. */
  usedMemoryByNodeBytes?: Array<number | null> | null;
}

/** POD-ADMIT-BY-USAGE — how much memory one new goal is counted at, and why. */
export interface PodAdmissionByUsage {
  samples: number;
  p95Bytes: number | null;
  admitBytes: number;
  /** Why admission stayed on the conservative per-goal size; null when usage drove it. */
  fallback: string | null;
}

export interface PoolLeaseMeasure {
  members: PodLeaseMember[];
}

export interface PoolLeaseRecommendation {
  recommended: number | null;
  /**
   * What stopped admission: `memory` = node memory headroom · `capacity` = the pool slot budget ·
   * `pool-cap` = POD-POOL-UNCAPPED-SPEC — a member whose cap came from the spec default (`:N` absent → 2) is
   * already at/over that cap, so the pool spec itself (not memory, not a configured budget) is the bound.
   */
  limitedBy: 'capacity' | 'memory' | 'pool-cap' | null;
  reason: string | null;
  capacitySlots: number | null;
  memorySlots: number | null;
  /** POD7 — the same memory headroom counted in lite goals (2Gi) · observation only: `recommended` stays on the standard size. */
  liteMemorySlots?: number | null;
  placeableSlots: number | null;
  accountSlots: number | null;
  running: number | null;
  pending: number | null;
  /** Names of Pending Jobs already counted in pending. */
  pendingJobs?: PendingJobIdentity[];
  /** Absent only for injected legacy status fixtures; real measurements always report a number or null. */
  unleasedRunning?: number | null;
  /** POD-ADMIT-BY-USAGE — the per-goal size this recommendation used. */
  admission?: PodAdmissionByUsage;
}

/** `kubectl top … --no-headers` → name → memory bytes; null when any line cannot be read (fail conservative). */
function topMemory(stdout: string, column: number): Map<string, number> | null {
  const out = new Map<string, number>();
  for (const line of stdout.split('\n')) {
    if (!line.trim()) continue;
    const cols = line.trim().split(/\s+/u);
    const bytes = cols.length > column ? quantity(cols[column]!, 'memory') : null;
    if (bytes === null || out.has(cols[0]!)) return null;
    out.set(cols[0]!, bytes);
  }
  return out;
}

/** Nearest-rank p95. */
function p95(values: readonly number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(sorted.length * 0.95) - 1)]!;
}

/** Kubernetes quantity to bytes (memory) or millicores (CPU). */
/** Kubernetes memory quantity (`16Gi`, `2Gi`, `512Mi`) → bytes; null when unparseable. */
export function memoryQuantityBytes(raw: string): number | null { return quantity(raw, 'memory'); }

function quantity(raw: string, unit: 'memory' | 'cpu'): number | null {
  const m = /^(\d+(?:\.\d+)?)(n|u|m|k|M|G|T|P|E|Ki|Mi|Gi|Ti|Pi|Ei)?$/.exec(raw);
  if (!m) return null;
  const scale: Record<string, number> = { n: 1e-9, u: 1e-6, m: 1e-3, k: 1e3, M: 1e6, G: 1e9, T: 1e12, P: 1e15, E: 1e18, Ki: 1024, Mi: 1024 ** 2, Gi: 1024 ** 3, Ti: 1024 ** 4, Pi: 1024 ** 5, Ei: 1024 ** 6 };
  const suffix = m[2] ?? '';
  if (unit === 'memory' && ['n', 'u', 'm'].includes(suffix)) return null;
  if (unit === 'cpu' && suffix.endsWith('i')) return null;
  const result = Number(m[1]) * (scale[suffix] ?? 1) * (unit === 'cpu' ? 1000 : 1);
  return Number.isFinite(result) && result >= 0 ? result : null;
}

function items(value: unknown): Record<string, unknown>[] | null {
  if (!value || typeof value !== 'object' || !Array.isArray((value as { items?: unknown }).items)) return null;
  const list = (value as { items: unknown[] }).items;
  return list.every((v) => v !== null && typeof v === 'object' && !Array.isArray(v)) ? list as Record<string, unknown>[] : null;
}

function object(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

/**
 * Effective scheduling reservation: max(sum of app requests, largest init request, Pod-level request) + overhead.
 * A container without a request reserves its limit (Kubernetes defaults the request to the limit), or 0 with neither.
 */
function requestedResource(spec: Record<string, unknown>, unit: 'memory' | 'cpu'): number | null {
  const request = (resources: unknown): number | null => {
    const r = object(resources);
    if (resources !== undefined && !r) return null;
    const requests = object(r?.requests);
    const limits = object(r?.limits);
    if ((r?.requests !== undefined && !requests) || (r?.limits !== undefined && !limits)) return null;
    const raw = requests?.[unit] ?? limits?.[unit];
    return raw === undefined ? 0 : typeof raw === 'string' ? quantity(raw, unit) : null;
  };
  const containers = spec.containers;
  if (!Array.isArray(containers) || !containers.length) return null;
  let app = 0;
  for (const c of containers) {
    if (!object(c)) return null;
    const v = request(object(c)?.resources);
    if (v === null) return null;
    app += v;
  }
  let init = 0;
  if (spec.initContainers !== undefined && !Array.isArray(spec.initContainers)) return null;
  for (const c of (spec.initContainers ?? []) as unknown[]) {
    if (!object(c)) return null;
    const v = request(object(c)?.resources);
    if (v === null) return null;
    init = Math.max(init, v);
  }
  const pod = spec.resources === undefined ? 0 : request(spec.resources);
  const overheadRaw = object(spec.overhead)?.[unit];
  const overhead = spec.overhead !== undefined && !object(spec.overhead) ? null
    : overheadRaw === undefined ? 0 : typeof overheadRaw === 'string' ? quantity(overheadRaw, unit) : null;
  return pod === null || overhead === null ? null : Math.max(app, init, pod) + overhead;
}

const requestedMemory = (spec: Record<string, unknown>): number | null => requestedResource(spec, 'memory');
/** GATE-RESERVE-AUTO — the CPU the scheduler reserves for a Pod (same rule as memory). */
const requestedCpu = (spec: Record<string, unknown>): number | null => requestedResource(spec, 'cpu');

function runningLimit(spec: Record<string, unknown>): number | null {
  if (!Array.isArray(spec.containers) || !spec.containers.length) return null;
  let total = 0;
  for (const c of spec.containers) {
    const raw = object(object(object(c)?.resources)?.limits)?.memory;
    const value = typeof raw === 'string' ? quantity(raw, 'memory') : null;
    if (value === null) return null;
    total += value;
  }
  return total;
}

/** A short-lived Pod proves cluster DNS from inside the same namespace as harness Jobs. Image pull failures are not DNS failures. */
export type PoolDnsProbe = 'ready' | 'dns' | 'image' | 'unknown';
/** Separate, opt-in observation. null means the probe could not measure that step. */
export interface ExternalGitHubProbe {
  externalDns: boolean | null;
  githubHttps: boolean | null;
  measuredAt: string | null;
  reason: string | null;
  /** Name of the disposable Pod for matching this reading with its Kubernetes logs. */
  podName?: string;
  /** Unmodified stdout from `kubectl logs` for this Pod (only present when readable). */
  podLog?: string;
}
const DNS_CACHE_MS = 10 * 60_000;
const DNS_STALE_OK_MS = 30 * 60_000;
const DNS_LOCK_WAIT_MS = 6 * 60_000;
// flock is released by the kernel on process exit, including a crash before any cache write.
// The lock file is never unlinked: unlinking it would let waiters lock different inodes.
let dnsFlock: ((fd: number, operation: number) => number) | null | undefined;
function getDnsFlock(): ((fd: number, operation: number) => number) | null {
  if (dnsFlock !== undefined) return dnsFlock;
  if (process.platform !== 'linux' && process.platform !== 'darwin') return dnsFlock = null;
  try {
    return dnsFlock = dlopen(process.platform === 'linux' ? 'libc.so.6' : 'libSystem.B.dylib', {
      flock: { args: ['int', 'int'], returns: 'int' },
    }).symbols.flock;
  } catch {
    return dnsFlock = null;
  }
}

/** A disposable Pod in the Job namespace measures GitHub reachability without changing admission. */
export function probePoolGitHub(context: string, kubectl: PoolKubectl = leaseKubectl, options: { dir?: string; now?: () => number } = {}): ExternalGitHubProbe {
  const unknown = (reason: string): ExternalGitHubProbe => ({ externalDns: null, githubHttps: null, measuredAt: null, reason });
  const now = options.now ?? Date.now;
  const dir = options.dir ?? hostLeaseBaseDir();
  const key = createHash('sha256').update(context).digest('hex');
  const cache = join(dir, `github-egress-${key}.cache`);
  const lock = join(dir, `github-egress-${key}.flock`);
  const cached = (): ExternalGitHubProbe | null => {
    try {
      const record = object(JSON.parse(readFileSync(cache, 'utf8')));
      if (typeof record?.at !== 'number' || now() < record.at || now() - record.at >= 60_000) return null;
      if (typeof record.measuredAt !== 'string' || ![true, false].includes(record.externalDns as boolean) ||
          ![true, false, null].includes(record.githubHttps as boolean | null) ||
          !(record.reason === null || typeof record.reason === 'string') ||
          typeof record.podName !== 'string' || typeof record.podLog !== 'string') return null;
      return { externalDns: record.externalDns as boolean, githubHttps: record.githubHttps as boolean | null,
        measuredAt: record.measuredAt, reason: record.reason as string | null,
        podName: record.podName, podLog: record.podLog };
    } catch { return null; }
  };
  const fresh = cached();
  if (fresh) return fresh;
  try { mkdirSync(dir, { recursive: true, mode: 0o700 }); } catch { return unknown('probe cache unavailable'); }
  const dnsFlock = getDnsFlock();
  if (!dnsFlock) return unknown('probe lock unavailable');
  let fd: number;
  try { fd = openSync(lock, 'a', 0o600); } catch { return unknown('probe lock unavailable'); }
  let held = false;
  try {
    const deadline = Date.now() + 2_000;
    while (!held) {
      const shared = cached();
      if (shared) return shared;
      if (dnsFlock(fd, 2 | 4) === 0) { held = true; break; }
      if (Date.now() >= deadline) return unknown('probe busy');
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
    }
    const shared = cached();
    if (shared) return shared;
    const result = runPoolGitHubProbe(context, kubectl, new Date(now()).toISOString());
    debug.log('pod.lease', 'github-egress-probe', { context, ...result });
    if (result.measuredAt !== null) {
      const temp = `${cache}.${randomUUID()}.tmp`;
      try { writeFileSync(temp, JSON.stringify({ ...result, at: now() }), { mode: 0o600 }); renameSync(temp, cache); }
      catch { try { rmSync(temp, { force: true }); } catch { /* observation remains valid without cache */ } }
    }
    return result;
  } finally {
    if (held) dnsFlock(fd, 8);
    closeSync(fd);
  }
}

function runPoolGitHubProbe(context: string, kubectl: PoolKubectl, measuredAt: string): ExternalGitHubProbe {
  const name = `elanous-egress-${randomUUID().slice(0, 12)}`;
  const base = ['--context', context, '--request-timeout=15s'];
  let created = false;
  const unknown = (reason: string): ExternalGitHubProbe => ({ externalDns: null, githubHttps: null, measuredAt: null, reason,
    ...(created ? { podName: name } : {}) });
  try {
    const manifest = JSON.stringify({ apiVersion: 'v1', kind: 'Pod', metadata: { name, namespace: 'elanous-test', labels: { 'elanous.probe': 'github-egress' } }, spec: {
      restartPolicy: 'Never', activeDeadlineSeconds: 35, automountServiceAccountToken: false,
      containers: [{ name: 'probe', image: 'busybox:1.36', command: ['sh', '-c',
        'if nslookup github.com 2>&1; then echo EXTERNAL_DNS_OK; if wget -T 8 -O /dev/null https://github.com/ 2>&1; then echo GITHUB_HTTPS_OK; else echo GITHUB_HTTPS_FAILED; fi; else echo EXTERNAL_DNS_FAILED; fi'],
      resources: { requests: { cpu: '0', memory: '16Mi' }, limits: { cpu: '100m', memory: '64Mi' } } }],
    } });
    const createdPod = kubectl([...base, 'create', '-f', '-'], manifest);
    if (createdPod.status !== 0) return unknown(`probe create failed${createdPod.stderr.trim() ? `: ${createdPod.stderr.trim().split('\n').pop()!.slice(0, 160)}` : ''}`);
    created = true;
    const waited = kubectl([...base, '-n', 'elanous-test', 'wait', '--for=jsonpath={.status.phase}=Succeeded', `pod/${name}`, '--timeout=25s']);
    const podResult = kubectl([...base, '-n', 'elanous-test', 'get', `pod/${name}`, '-o', 'json']);
    if (podResult.status !== 0) return unknown('probe status unavailable');
    const pod = object(JSON.parse(podResult.stdout));
    const statuses = object(pod?.status)?.containerStatuses;
    if (Array.isArray(statuses) && statuses.some((c) =>
          ['ErrImagePull', 'ImagePullBackOff', 'InvalidImageName'].includes(String(object(object(object(c)?.state)?.waiting)?.reason))))
      return unknown('probe image unavailable');
    const logs = kubectl([...base, '-n', 'elanous-test', 'logs', `pod/${name}`]);
    if (logs.status !== 0) return unknown(waited.status === 0 ? 'probe output unavailable' : 'probe timeout');
    const markers = logs.stdout.trim().split(/\r?\n/u);
    const dnsOk = markers.includes('EXTERNAL_DNS_OK');
    const dnsFail = markers.includes('EXTERNAL_DNS_FAILED');
    const httpsOk = markers.includes('GITHUB_HTTPS_OK');
    const httpsFail = markers.includes('GITHUB_HTTPS_FAILED');
    if (dnsFail && !dnsOk && !httpsOk && !httpsFail)
      return { externalDns: false, githubHttps: null, measuredAt, reason: 'external DNS failed', podName: name, podLog: logs.stdout };
    if (dnsOk && !dnsFail && httpsOk !== httpsFail)
      return { externalDns: true, githubHttps: httpsOk, measuredAt, reason: httpsFail ? 'GitHub HTTPS failed' : null, podName: name, podLog: logs.stdout };
    return { ...unknown(waited.status === 0 ? 'probe output unavailable' : 'probe timeout'), podLog: logs.stdout };
  } catch { return unknown('probe failed'); }
  finally {
    if (created) try { kubectl([...base, '-n', 'elanous-test', 'delete', `pod/${name}`, '--ignore-not-found=true', '--wait=false']); }
    catch { /* best effort; Kubernetes activeDeadlineSeconds also bounds the Pod */ }
  }
}

/** The cache and lock are shared by CLI processes, keyed by context rather than pool composition. */
export function probePoolDns(context: string, kubectl: PoolKubectl = leaseKubectl, options: { dir?: string; now?: () => number } = {}): PoolDnsProbe {
  const dir = options.dir ?? hostLeaseBaseDir();
  const now = options.now ?? Date.now;
  const key = createHash('sha256').update(context).digest('hex');
  const cache = join(dir, `dns-${key}.cache`);
  const outcome = join(dir, `dns-${key}.outcome`);
  const lock = join(dir, `dns-${key}.flock`);
  const readRecord = (path: string): Record<string, unknown> | null => {
    try { return object(JSON.parse(readFileSync(path, 'utf8'))); }
    catch { return null; }
  };
  const cached = (): boolean => {
    const record = readRecord(cache);
    return record?.result === 'ready' && typeof record.at === 'number' &&
      now() >= record.at && now() - record.at < DNS_CACHE_MS;
  };
  const withStaleReady = (result: PoolDnsProbe): PoolDnsProbe => {
    if (result !== 'unknown') return result;
    const record = readRecord(cache);
    const readyAgeMs = typeof record?.at === 'number' ? now() - record.at : NaN;
    if (record?.result === 'ready' &&
        Number.isFinite(readyAgeMs) && readyAgeMs >= 0 && readyAgeMs < DNS_STALE_OK_MS) {
      debug.log('pod.lease', 'dns-probe-stale-ready', { context, readyAgeMs });
      return 'ready';
    }
    return result;
  };
  if (cached()) return 'ready';
  const previous = readRecord(outcome);
  try { mkdirSync(dir, { recursive: true, mode: 0o700 }); } catch { return 'unknown'; }
  const dnsFlock = getDnsFlock();
  if (!dnsFlock) return 'unknown';
  let fd: number;
  try { fd = openSync(lock, 'a', 0o600); } catch { return 'unknown'; }
  const deadline = Date.now() + DNS_LOCK_WAIT_MS;
  let held = false;
  try {
    const sharedFailure = (): PoolDnsProbe | null => {
      const record = readRecord(outcome);
      // Only a caller that started before this generation was written can reuse it.
      if (record?.generation !== undefined && record.generation !== previous?.generation &&
          ['dns', 'image', 'unknown'].includes(String(record.result))) return record.result as PoolDnsProbe;
      return null;
    };
    while (!held) {
      if (cached()) return 'ready';
      const shared = sharedFailure();
      if (shared) return withStaleReady(shared);
      if (dnsFlock(fd, 2 | 4) === 0) { held = true; break; } // LOCK_EX | LOCK_NB
      if (Date.now() >= deadline) return 'unknown';
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
    }
    if (cached()) return 'ready';
    const shared = sharedFailure();
    if (shared) return withStaleReady(shared);
    const result = runPoolDnsProbe(context, kubectl, now);
    const destination = result === 'ready' ? cache : outcome;
    const temp = `${destination}.${randomUUID()}.tmp`;
    try {
      writeFileSync(temp, JSON.stringify({ result, at: now(), generation: randomUUID() }), { mode: 0o600 });
      renameSync(temp, destination);
    } catch { try { rmSync(temp, { force: true }); } catch { /* best-effort cleanup */ } }
    return withStaleReady(result);
  } finally {
    if (held) dnsFlock(fd, 8); // LOCK_UN
    closeSync(fd);
  }
}

const DNS_PROBE_READY = /\bName:\s*kubernetes\.default\.svc\.cluster\.local\b/u;

function runPoolDnsProbe(context: string, kubectl: PoolKubectl, now: () => number): PoolDnsProbe {
  const name = `elanous-dns-${randomUUID().slice(0, 12)}`;
  const base = ['--context', context, '--request-timeout=10s'];
  let cleanup = false;
  try {
    const core = kubectl([...base, '-n', 'kube-system', 'get', 'deployment', 'coredns', '-o', 'json']);
    if (core.status !== 0) return 'unknown';
    const deployment = object(JSON.parse(core.stdout));
    const spec = object(deployment?.spec);
    const status = object(deployment?.status);
    if (typeof spec?.replicas !== 'number' || spec.replicas < 1 || status?.readyReplicas !== spec.replicas) return 'dns';
    const listed = kubectl([...base, '-n', 'elanous-test', 'get', 'pods', '-l', 'elanous.probe=dns', '-o', 'json']);
    if (listed.status !== 0) return 'unknown';
    const listedPods = items(JSON.parse(listed.stdout));
    if (!listedPods) return 'unknown';
    const probes = listedPods.filter((pod) => {
      const metadata = object(pod.metadata);
      return object(metadata?.labels)?.['elanous.probe'] === 'dns' &&
        (metadata?.namespace === undefined || metadata.namespace === 'elanous-test');
    });
    let reaped = 0;
    for (const probe of probes) {
      const metadata = object(probe.metadata);
      const name = metadata?.name;
      const deletedAt = metadata?.deletionTimestamp;
      if (typeof name !== 'string' || !/^[a-z0-9]([-a-z0-9]*[a-z0-9])?$/.test(name) ||
          typeof deletedAt !== 'string' || !Number.isFinite(Date.parse(deletedAt)) ||
          now() - Date.parse(deletedAt) <= 60_000) continue;
      try {
        if (kubectl([...base, '-n', 'elanous-test', 'delete', 'pods', '-l', 'elanous.probe=dns', `--field-selector=metadata.name=${name}`, '--grace-period=0', '--force', '--ignore-not-found=true', '--wait=false']).status === 0) reaped++;
      } catch { /* Reaping is best-effort; the crowded reading still prevents a new probe. */ }
    }
    if (reaped) debug.log('pod.lease', 'dns-probe-stale-reaped', { context, count: reaped });
    // 🩸 10-09 22:1x: msb1 had 20 Completed probes left over from older releases (and 7 Terminating). Counting every
    //   labelled Pod would make the node «crowded» forever and admission would stay 0 — only live probes are crowding.
    //   Finished probes are removed here so older leftovers drain too.
    let finished = 0;
    const live = probes.filter((probe) => {
      const metadata = object(probe.metadata);
      if (metadata?.deletionTimestamp !== undefined) return false;
      const phase = object(probe.status)?.phase;
      if (phase !== 'Succeeded' && phase !== 'Failed') return true;
      const name = metadata?.name;
      if (typeof name === 'string' && /^[a-z0-9]([-a-z0-9]*[a-z0-9])?$/.test(name)) {
        try {
          if (kubectl([...base, '-n', 'elanous-test', 'delete', 'pods', '-l', 'elanous.probe=dns', `--field-selector=metadata.name=${name}`, '--ignore-not-found=true', '--wait=false']).status === 0) finished++;
        } catch { /* best-effort: a finished probe never crowds */ }
      }
      return false;
    });
    if (finished) debug.log('pod.lease', 'dns-probe-finished-reaped', { context, count: finished });
    if (live.length >= 3) {
      debug.log('pod.lease', 'dns-probe-skipped-crowded', { context, existing: live.length });
      return 'unknown';
    }
    cleanup = true;
    const manifest = JSON.stringify({ apiVersion: 'v1', kind: 'Pod', metadata: { name, namespace: 'elanous-test', labels: { 'elanous.probe': 'dns' } }, spec: {
      restartPolicy: 'Never', activeDeadlineSeconds: 120, automountServiceAccountToken: false,
      // 🩸 10-09 18:2x: 노드 CPU «요청» 100%(32/32) 이면 10m 탐침도 못 떠 측정이 «dns probe unknown» → 승인 추천 null → 전 발사 정지(교착).
      //   탐침은 CPU 요청 0(명시 · 안 쓰면 k8s 가 한도 100m 를 요청으로 복사)으로 «꽉 찬 노드에도 뜨게» 한다.
      containers: [{ name: 'dns', image: 'busybox:1.36', command: ['nslookup', 'kubernetes.default.svc.cluster.local'], resources: { requests: { cpu: '0', memory: '16Mi' }, limits: { cpu: '100m', memory: '64Mi' } } }],
    } });
    if (kubectl([...base, 'create', '-f', '-'], manifest).status !== 0) return 'unknown';
    // 🩸 10-09 19:3x: 부하 104 노드에선 «배치됨»(PodScheduled=True) 뒤 컨테이너 생성만 30초를 넘겼다 → 30초 wait 가 Pending 을 보고 unknown.
    //   기다림 90초 · Pod 기한 120초. 성공은 DNS_CACHE_MS 동안 공유 캐시라 매 측정이 이 시간을 물지 않는다.
    const waited = kubectl([...base, '-n', 'elanous-test', 'wait', '--for=jsonpath={.status.phase}=Succeeded', `pod/${name}`, '--timeout=90s']);
    const pod = kubectl([...base, '-n', 'elanous-test', 'get', `pod/${name}`, '-o', 'json']);
    if (pod.status !== 0) return 'unknown';
    const state = object(JSON.parse(pod.stdout));
    const phase = object(state?.status)?.phase;
    const statuses = object(state?.status)?.containerStatuses;
    if (Array.isArray(statuses) && statuses.some((c) =>
      ['ErrImagePull', 'ImagePullBackOff', 'InvalidImageName'].includes(String(object(object(object(c)?.state)?.waiting)?.reason)))) return 'image';
    // 🩸 10-09 18:5x: 부하 걸린 노드(load 78)에선 kubelet 이 «끝난» 탐침의 phase 를 30초 넘게 Running 으로 둔다
    //   (nslookup 이 답을 찍은 뒤에도 · `timeout 8 nslookup` 도 46초 Running). phase 만 보면 측정이 «unknown» → 승인 0.
    //   Running 이면 로그를 읽어 해석 성공(이름·주소 줄)이 이미 찍혔는지 본다 — 찍혔으면 DNS 는 된다.
    if (phase === 'Running') {
      const early = kubectl([...base, '-n', 'elanous-test', 'logs', `pod/${name}`]);
      if (early.status === 0 && DNS_PROBE_READY.test(early.stdout) && /\bAddress(?:es)?:\s*\S+/u.test(early.stdout)) {
        debug.log('pod.lease', 'dns-probe-ready-by-log', { context, phase });
        return 'ready';
      }
    }
    if (phase !== 'Succeeded' && phase !== 'Failed') return 'unknown';
    if (waited.status !== 0 && phase !== 'Failed') return 'unknown';
    const log = kubectl([...base, '-n', 'elanous-test', 'logs', `pod/${name}`]);
    if (log.status !== 0) return 'unknown';
    if (phase === 'Failed') return /can't resolve|server can't find|connection timed out|no servers could be reached|NXDOMAIN|SERVFAIL/iu.test(log.stdout) ? 'dns' : 'unknown';
    return DNS_PROBE_READY.test(log.stdout) && /\bAddress(?:es)?:\s*\S+/u.test(log.stdout) ? 'ready' : 'dns';
  } catch { return 'unknown'; }
  finally { if (cleanup) { try { kubectl([...base, '-n', 'elanous-test', 'delete', `pod/${name}`, '--ignore-not-found=true', '--wait=false']); } catch { /* best-effort cleanup */ } } }
}

/** Each cluster reads resource reservations; DNS requires a bounded disposable Pod. */
export function measurePoolLease(members: readonly PodPoolMember[], deps: { kubectl?: PoolKubectl; dns?: (context: string) => PoolDnsProbe; /** Read-only snapshots must not create the disposable DNS Pod or update its cache. */ skipDnsProbe?: boolean; /** POD-ADMIT-BY-USAGE — also read `kubectl top` so Running harness Pods reserve by observed usage. */ measureUsage?: boolean } = {}): PoolLeaseMeasure {
  const kubectl = deps.kubectl ?? leaseKubectl;
  return { members: members.map((member) => {
    const base = ['--context', member.context, '--request-timeout=10s'];
    const result: PodLeaseMember = { context: member.context, capacity: member.capacity, ...(member.capacityDefaulted ? { capacityDefaulted: true } : {}), running: null, pending: null, unleasedRunning: null, memoryLimitBytes: null, allocatableMemoryBytes: null, allocatableCpuMillicores: null, availableMemoryByNodeBytes: null, reason: null };
    try {
      const nodes = kubectl([...base, 'get', 'nodes', '-o', 'json']);
      const jobs = kubectl([...base, '-n', 'elanous-test', 'get', 'jobs', '-l', 'elanous.substrate=pod', '-o', 'json']);
      // All namespaces are necessary: unrelated workloads also reserve memory on these nodes.
      const pods = kubectl([...base, 'get', 'pods', '--all-namespaces', '-o', 'json']);
      const reasons: string[] = [];
      // POD-ADMIT-BY-USAGE: metrics are optional — a failed `top` leaves every reservation at today's limit.
      let podUsage: Map<string, number> | null = null;
      let nodeUsage: Map<string, number> | null = null;
      if (deps.measureUsage) {
        const top = kubectl([...base, '-n', 'elanous-test', 'top', 'pods', '--no-headers']);
        podUsage = top.status === 0 ? topMemory(top.stdout, 2) : null;
        result.usageReason = podUsage ? null
          : `top pods unavailable: ${top.status === 0 ? 'unparseable output' : top.stderr.trim().split('\n').pop() || `rc=${top.status}`}`.slice(0, 160);
        if (podUsage) {
          const topNodes = kubectl([...base, 'top', 'nodes', '--no-headers']);
          nodeUsage = topNodes.status === 0 ? topMemory(topNodes.stdout, 3) : null;
          // The node real-usage floor needs node metrics: without them stay on today's limit reservations.
          if (!nodeUsage) {
            podUsage = null;
            result.usageReason = `top nodes unavailable: ${topNodes.status === 0 ? 'unparseable output' : topNodes.stderr.trim().split('\n').pop() || `rc=${topNodes.status}`}`.slice(0, 160);
          }
        }
      }
      const harnessUsage: number[] = [];
      const nodeAllocatable = new Map<string, number>();
      const parsedItems = (response: ReturnType<PoolKubectl>): Record<string, unknown>[] | null => {
        if (response.status !== 0) return null;
        try { return items(JSON.parse(response.stdout)); } catch { return null; }
      };
      const nodeItems = parsedItems(nodes);
      const nodeFree = new Map<string, number>();
      let schedulableCpu = 0;
      const nodeCpuFree = new Map<string, number>();
      const nodeNames = new Set<string>();
      if (!nodeItems?.length) reasons.push(`cluster nodes: ${nodes.status === 0 ? 'invalid/empty response' : nodes.stderr.trim().split('\n').pop() || `rc=${nodes.status}`}`);
      else {
        let memory = 0, cpu = 0, valid = true;
        for (const node of nodeItems) {
          const name = object(node.metadata)?.name;
          const status = object(node.status);
          const allocatable = object(status?.allocatable);
          const memRaw = allocatable?.memory, cpuRaw = allocatable?.cpu;
          const mem = typeof memRaw === 'string' ? quantity(memRaw, 'memory') : null;
          const cores = typeof cpuRaw === 'string' ? quantity(cpuRaw, 'cpu') : null;
          const conditions = status?.conditions;
          const ready = Array.isArray(conditions) ? conditions.filter((c) => object(c)?.type === 'Ready') : [];
          const spec = object(node.spec);
          // Harness Pod Jobs declare no tolerations, so a NoSchedule/NoExecute taint keeps them off that node.
          const taints = spec?.taints;
          const taintList = taints === undefined ? [] : Array.isArray(taints) ? taints.map(object) : null;
          if (typeof name !== 'string' || !name || nodeNames.has(name) || mem === null || cores === null ||
              ready.length !== 1 || !['True', 'False', 'Unknown'].includes(String(object(ready[0])?.status)) ||
              (node.spec !== undefined && !spec) || (spec?.unschedulable !== undefined && typeof spec.unschedulable !== 'boolean') ||
              taintList === null || taintList.some((t) => !t || typeof t.effect !== 'string')) {
            valid = false; break;
          }
          nodeNames.add(name);
          const repels = taintList.some((t) => t!.effect === 'NoSchedule' || t!.effect === 'NoExecute');
          if (spec?.unschedulable !== true && !repels && object(ready[0])?.status === 'True') { nodeFree.set(name, mem); nodeAllocatable.set(name, mem); nodeCpuFree.set(name, cores); schedulableCpu += cores; }
          memory += mem; cpu += cores;
        }
        if (valid) { result.allocatableMemoryBytes = memory; result.allocatableCpuMillicores = cpu; result.schedulableCpuMillicores = schedulableCpu; }
        else { nodeFree.clear(); nodeAllocatable.clear(); nodeCpuFree.clear(); nodeNames.clear(); reasons.push('cluster nodes: invalid name/allocatable memory/cpu/readiness'); }
      }
      // POD-ADMIT-BY-USAGE: every schedulable node needs a real-usage reading, or the member stays on limits.
      const unreadNode = podUsage && nodeUsage ? [...nodeFree.keys()].find((n) => !nodeUsage!.has(n)) : undefined;
      if (unreadNode !== undefined) { podUsage = null; result.usageReason = `top nodes: no reading for ${unreadNode}`.slice(0, 160); }
      const jobItems = parsedItems(jobs);
      const podItems = parsedItems(pods);
      if (!jobItems) reasons.push(`cluster jobs: ${jobs.status === 0 ? 'invalid response' : jobs.stderr.trim().split('\n').pop() || `rc=${jobs.status}`}`);
      if (!podItems) reasons.push(`cluster pods: ${pods.status === 0 ? 'invalid response' : pods.stderr.trim().split('\n').pop() || `rc=${pods.status}`}`);
      if (podItems && jobItems) {
        const jobNames = new Set<string>();
        const leasedJobs = new Set<string>();
        const gateJobs = new Map<string, number>();
        const boundGateJobs = new Set<string>();
        const commandJobs = new Set<string>();
        let jobsValid = true;
        for (const job of jobItems) {
          const meta = object(job.metadata);
          if (!meta || !object(meta.labels)) { jobsValid = false; continue; }
          if (object(meta.labels)?.['elanous.substrate'] !== 'pod') continue;
          if (typeof meta.name !== 'string' || !meta.name) { jobsValid = false; continue; }
          jobNames.add(meta.name);
          if (object(meta.labels)?.['elanous.kind'] === 'command') commandJobs.add(meta.name);
          // GATE-RESERVE-AUTO: a release-gate shard Job (`gate-<uuid>`, kind=command) reserves its Pod template's CPU
          // from creation until it is terminal — also while its Pod is still Pending or not created yet.
          if (meta.name.startsWith('gate-') && object(meta.labels)?.['elanous.kind'] === 'command') {
            const status = object(job.status);
            const conditions = Array.isArray(status?.conditions) ? status.conditions as unknown[] : [];
            const terminal = !!status?.completionTime || Number(status?.succeeded) > 0 ||
              conditions.some((c) => (object(c)?.type === 'Failed' || object(c)?.type === 'Complete') && object(c)?.status === 'True');
            if (!terminal) {
              const spec = object(object(object(job.spec)?.template)?.spec);
              // An unreadable request cannot be reserved as 0: it blocks harness admission until the gate ends.
              gateJobs.set(meta.name, (spec ? requestedCpu(spec) : null) ?? Number.POSITIVE_INFINITY);
            }
          }
          if (object(meta.annotations)?.[POD_HOST_LEASE_ANNOTATION] === 'true') leasedJobs.add(meta.name);
        }
        if (!jobsValid) reasons.push('cluster jobs: missing name/labels');
        let running = 0, pending = 0, unleasedRunning = 0, limits = 0, reserved = 0, limitsValid = true, reservationsValid = nodeItems !== null && nodeNames.size === nodeItems.length;
        const pendingJobs = new Map<string, PendingJobIdentity>();
        let unknownPhase = false;
        let pendingHarnessCpu = 0;
        let cpuValid = true;
        const seenPods = new Set<string>();
        for (const pod of podItems) {
          const metadata = object(pod.metadata);
          const labels = object(metadata?.labels);
          const phase = object(pod.status)?.phase;
          if (phase === 'Succeeded' || phase === 'Failed') continue;
          if (phase !== 'Running' && phase !== 'Pending') { unknownPhase = true; reservationsValid = false; continue; }
          if (typeof metadata?.namespace !== 'string') reservationsValid = false;
          const identity = typeof metadata?.namespace === 'string' && typeof metadata.name === 'string' && metadata.name
            ? `name:${metadata.namespace}/${metadata.name}` : null;
          if (identity) {
            if (seenPods.has(identity)) { reservationsValid = false; continue; }
            seenPods.add(identity);
          } else reservationsValid = false;
          const ownerJob = String(labels?.['elanous.job'] ?? labels?.['job-name'] ?? '');
          const gatePod = metadata?.namespace === 'elanous-test' && gateJobs.has(ownerJob);
          const commandPod = labels?.['elanous.kind'] === 'command' || commandJobs.has(ownerJob);
          const harness = metadata?.namespace === 'elanous-test' && labels?.['elanous.probe'] !== 'dns' && !gatePod && !commandPod &&
            (labels?.['elanous.substrate'] === 'pod' || jobNames.has(String(labels?.['elanous.job'] ?? '')));
          const spec = object(pod.spec);
          let limit: number | null = null;
          let reserve: number | null = null;
          if (harness) {
            if (phase === 'Pending') {
              pending++;
              const jobName = labels?.['elanous.job'] ?? labels?.['job-name'];
              if (typeof jobName === 'string' && jobName && typeof metadata.namespace === 'string' && metadata.namespace) {
                const identity = { context: member.context, namespace: metadata.namespace, job: jobName };
                pendingJobs.set(JSON.stringify(identity), identity);
              }
            } else {
              running++;
              const jobName = labels?.['elanous.job'] ?? labels?.['job-name'];
              if (typeof jobName !== 'string' || !leasedJobs.has(jobName)) unleasedRunning++;
              limit = spec ? runningLimit(spec) : null;
              if (limit === null) limitsValid = false;
              else {
                limits += limit;
                // Measured usage: max(request, usage×1.5) capped at the limit. Unmeasured: max(request, limit) (today's node reservation).
                const used = typeof metadata.name === 'string' ? podUsage?.get(metadata.name) : undefined;
                const request = spec ? requestedMemory(spec) : null;
                if (used !== undefined) harnessUsage.push(used);
                reserve = used !== undefined && request !== null ? Math.min(limit, Math.max(request, Math.ceil(used * POD_USAGE_HEADROOM))) : Math.max(request ?? 0, limit);
                reserved += reserve;
              }
            }
          }
          // Pending Pods with no assigned node have no node reservation yet. They already occupy a pool slot.
          const nodeName = spec?.nodeName;
          // GATE-RESERVE-AUTO: CPU is placed per node (a free core split across two nodes is not one slot). Every Pod
          // bound to a schedulable node — gate Pods too — takes its request there; harness Pods without a node yet
          // take CPU somewhere once bound. A gate Pod bound to any node marks its Job as placed.
          const boundNode = typeof nodeName === 'string' && nodeName !== '' ? nodeName : null;
          if (gatePod && boundNode !== null && nodeNames.has(boundNode)) boundGateJobs.add(ownerJob);
          if ((boundNode !== null && nodeCpuFree.has(boundNode)) || (boundNode === null && harness && phase === 'Pending')) {
            const cpu = spec ? requestedCpu(spec) : null;
            if (cpu === null) cpuValid = false;
            else if (boundNode !== null) nodeCpuFree.set(boundNode, nodeCpuFree.get(boundNode)! - cpu);
            else pendingHarnessCpu += cpu;
          }
          if ((nodeName === undefined || nodeName === '') && phase === 'Pending' && spec && typeof metadata?.namespace === 'string' &&
              requestedMemory(spec) !== null) continue;
          const requested = spec ? requestedMemory(spec) : null;
          if (typeof nodeName !== 'string' || !nodeNames.has(nodeName) || requested === null) { reservationsValid = false; continue; }
          if (nodeFree.has(nodeName)) nodeFree.set(nodeName, nodeFree.get(nodeName)! - Math.max(requested, reserve ?? limit ?? 0));
        }
        if (unknownPhase) reasons.push('cluster pods: missing/Unknown phase');
        if (jobsValid && !unknownPhase && result.schedulableCpuMillicores !== undefined) {
          result.gateJobs = gateJobs.size;
          result.gateUnboundJobs = [...gateJobs.keys()].filter((job) => !boundGateJobs.has(job)).length;
          result.gateCpuMillicores = [...gateJobs.values()].reduce((sum, cpu) => sum + cpu, 0);
        }
        if (cpuValid && !unknownPhase && result.schedulableCpuMillicores !== undefined) {
          result.cpuFreeByNodeMillicores = [...nodeCpuFree.values()];
          result.pendingHarnessCpuMillicores = pendingHarnessCpu;
        }
        if (jobsValid && !unknownPhase) { result.running = running; result.pending = pending; result.pendingJobs = [...pendingJobs.values()]; result.unleasedRunning = unleasedRunning; }
        if (limitsValid && jobsValid && !unknownPhase) {
          result.memoryLimitBytes = limits;
          if (deps.measureUsage) { result.memoryReservedBytes = reserved; result.harnessUsageBytes = podUsage ? harnessUsage : null; }
        }
        else if (!limitsValid) reasons.push('cluster pods: Running Pod memory limit missing/invalid');
        if (reservationsValid && limitsValid && jobsValid && !unknownPhase) {
          result.availableMemoryByNodeBytes = [...nodeFree.values()];
          if (deps.measureUsage) {
            result.allocatableMemoryByNodeBytes = [...nodeFree.keys()].map((n) => nodeAllocatable.get(n)!);
            result.usedMemoryByNodeBytes = [...nodeFree.keys()].map((n) => nodeUsage?.get(n) ?? null);
          }
        }
        else if (!reservationsValid && !unknownPhase) reasons.push('cluster reservations: node assignment or memory request/limit missing/invalid');
      }
      result.reason = reasons.length ? reasons.join('; ').slice(0, 240) : null;
      if (!deps.skipDnsProbe && nodeItems?.length && jobItems && podItems) {
        let dnsState: PoolDnsProbe = 'unknown';
        try { dnsState = (deps.dns ?? ((context) => probePoolDns(context, kubectl)))(member.context); } catch { /* probe could not be measured */ }
        if (dnsState === 'dns') { result.capacity = 0; result.availableMemoryByNodeBytes = []; result.reason = 'dns'; }
        else if (dnsState !== 'ready') { result.availableMemoryByNodeBytes = null; result.reason = `측정 불가: dns probe ${dnsState}`; }
      }
    } catch (error) {
      result.running = null; result.pending = null; result.unleasedRunning = null; result.memoryLimitBytes = null;
      result.allocatableMemoryBytes = null; result.allocatableCpuMillicores = null; result.availableMemoryByNodeBytes = null;
      if (deps.measureUsage) { result.memoryReservedBytes = null; result.harnessUsageBytes = null; result.allocatableMemoryByNodeBytes = null; result.usedMemoryByNodeBytes = null; }
      result.reason = `cluster: ${error instanceof Error ? error.message : String(error)}`.split('\n')[0]!.slice(0, 240);
    }
    return result;
  }) };
}

/**
 * GATE-RESERVE-AUTO — while a release-gate shard Job is not terminal, how many more harness Pods (each requesting
 * `POD_CHILD_REQUESTS.cpu`) fit beside it. The gate gets its CPU first: while any gate shard is still waiting for a
 * node, no harness Pod is admitted (the scheduler may place new harness Pods where the shard would have gone). Once
 * every shard is bound its CPU sits on its node, and the answer is Σ per-node ⌊free ÷ request⌋ minus the harness Pods
 * still waiting for a node. `undefined`: no gate Job is active (normal admission) · `null`: a gate is active but CPU
 * could not be measured — a Pod's or a gate template's request is unreadable (admit nothing more). The count comes from this one reading, never from earlier ones.
 */
export function harnessCpuSlotsBesideGate(measure: PoolLeaseMeasure): number | null | undefined {
  if (!measure.members.some((m) => (m.gateJobs ?? 0) > 0)) return undefined;
  const perPod = quantity(HARNESS_SLOT_CPU_BESIDE_GATE, 'cpu')!;
  let slots = 0;
  for (const m of measure.members) {
    if (m.gateJobs == null || m.gateUnboundJobs == null || m.cpuFreeByNodeMillicores == null || m.pendingHarnessCpuMillicores == null) return null;
    // A gate Job whose Pod template CPU cannot be read is unmeasured even when its Pod is bound (fail closed).
    if (m.gateCpuMillicores == null || !Number.isFinite(m.gateCpuMillicores)) return null;
    if (m.gateUnboundJobs > 0) return 0;
    const placeable = m.cpuFreeByNodeMillicores.reduce((sum, free) => sum + Math.max(0, Math.floor(free / perPod)), 0);
    slots += Math.max(0, placeable - Math.ceil(m.pendingHarnessCpuMillicores / perPod));
  }
  return slots;
}

/**
 * Cold Job admission: per-node memory and per-member slots cannot be exchanged across nodes/clusters.
 * A zero recommendation closes new Job slots; it does not mean a compatible warm SI Pod is unavailable.
 * Warm Pod acquire/return is owned by SiWarmPodProvider and cleanAndReturnChildPod, which gate reuse on
 * the primary-control lease and successful cleanup; a cold-slot result is not the warm-pool availability signal.
 */
export function recommendConcurrency(measure: PoolLeaseMeasure, options: { capacity: number; perGoalMemory?: string; liteGoalMemory?: string; accounts: number; perAccount: number }): PoolLeaseRecommendation {
  const empty: PoolLeaseRecommendation = { recommended: null, limitedBy: null, reason: null, capacitySlots: null, memorySlots: null, liteMemorySlots: null, placeableSlots: null, accountSlots: null, running: null, pending: null, unleasedRunning: null };
  const goalBytes = quantity(options.perGoalMemory ?? '16Gi', 'memory');
  if (goalBytes === null || goalBytes <= 0) return { ...empty, reason: '측정 불가: perGoalMemory' };
  const admission = admissionByUsage(measure, goalBytes, options.perGoalMemory !== undefined);
  if (!measure.members.length || measure.members.some((m) => m.running === null || m.pending === null || m.unleasedRunning === null || m.allocatableMemoryBytes === null || m.memoryLimitBytes === null || m.allocatableCpuMillicores === null || m.availableMemoryByNodeBytes === null)) {
    debug.log('pod-lease', 'admit-by-usage', { samples: admission.samples, p95Bytes: admission.p95Bytes, admitBytes: admission.admitBytes, fallback: admission.fallback, requestMemory: siMemoryPolicy.requestMemory, admissionCapBytes: POD_SI_ADMISSION_CAP_BYTES, policySource: siMemoryPolicy.source, recommended: null, limitedBy: null, capacity: options.capacity, capacitySlots: null, memorySlots: null, running: null, pending: null });
    return { ...empty, reason: `측정 불가: cluster${measure.members.map((m) => m.reason ? ` ${m.context}: ${m.reason}` : '').join('')}` };
  }
  if (!Number.isSafeInteger(options.capacity) || options.capacity < 0) return { ...empty, reason: '측정 불가: capacity' };
  const running = measure.members.reduce((sum, m) => sum + m.running!, 0);
  const pending = measure.members.reduce((sum, m) => sum + m.pending!, 0);
  const pendingJobs = measure.members.flatMap((m) => m.pendingJobs ?? []);
  const unleasedRunning = measure.members.reduce((sum, m) => sum + m.unleasedRunning!, 0);
  // Pool-wide free = sum of per-member free slots: a member over its cap counts as full, never negative,
  // so it cannot zero another member's free slot (and its unleased Pods only consume its own free slots).
  const memberFree = measure.members.map((m) => Math.max(0, m.capacity - m.running! - m.pending!));
  const eligibleUnleasedRunning = measure.members.reduce((sum, m, i) => sum + (m.reason === 'dns' ? 0 : Math.min(m.unleasedRunning!, memberFree[i]!)), 0);
  const eligibleOccupied = measure.members.reduce((sum, m) => sum + (m.reason === 'dns' ? 0 : Math.min(m.capacity, m.running! + m.pending!)), 0);
  const capacitySlots = Math.max(0, Math.min(options.capacity - eligibleOccupied,
    memberFree.reduce((sum, free) => sum + free, 0)));
  // The goal size may fall back to the conservative size pool-wide; the node floor is separate and follows each
  // member: once its Running Pods reserve by usage (usage read), its nodes keep 10% free in bookkeeping and real use.
  const admitBytes = admission.admitBytes;
  const usageRead = (m: PodLeaseMember) => Array.isArray(m.harnessUsageBytes);
  const memberMemorySlots = measure.members.map((m) => m.availableMemoryByNodeBytes!.reduce((sum, bytes, i) => {
    if (!usageRead(m)) return sum + Math.max(0, Math.floor(bytes / admitBytes));
    const allocatable = m.allocatableMemoryByNodeBytes?.[i];
    const used = m.usedMemoryByNodeBytes?.[i];
    // A usage-read member always carries both per-node readings; anything missing admits nothing on that node.
    if (typeof allocatable !== 'number' || typeof used !== 'number') return sum;
    const floor = allocatable * POD_NODE_FREE_FLOOR_RATIO;
    const slots = Math.min(Math.floor((bytes - floor) / admitBytes), Math.floor((allocatable - used - floor) / admitBytes));
    return sum + Math.max(0, slots);
  }, 0));
  // Preserve the requested allocatable-minus-harness-limit metric. The node-local
  // placement bound additionally accounts for every namespace's reservations.
  const memorySlots = measure.members.reduce((sum, m) => sum + (m.reason === 'dns' ? 0 : Math.max(0, usageRead(m)
    ? Math.floor((m.allocatableMemoryBytes! * (1 - POD_NODE_FREE_FLOOR_RATIO) - (m.memoryReservedBytes ?? m.memoryLimitBytes!)) / admitBytes)
    : Math.floor((m.allocatableMemoryBytes! - m.memoryLimitBytes!) / admitBytes))), 0);
  const placeableSlots = measure.members.reduce((sum, m, i) => sum + Math.min(
    Math.max(0, m.capacity - m.running! - m.pending!), memberMemorySlots[i]!,
  ), 0);
  // Account count is not a concurrency limit (same IP · own accounts, 10-03 decision) — observed only, never a bound.
  const accountSlots = [options.accounts, options.perAccount].every((n) => Number.isSafeInteger(n) && n >= 0)
    ? Math.max(0, options.accounts * options.perAccount - running) : null;
  const liteBytes = quantity(options.liteGoalMemory ?? '2Gi', 'memory');
  const liteMemorySlots = liteBytes === null || liteBytes <= 0 ? null : measure.members.reduce((sum, m) => sum + (m.reason === 'dns' ? 0 : Math.max(0,
    Math.floor((m.allocatableMemoryBytes! - m.memoryLimitBytes!) / liteBytes))), 0);
  const memoryBound = Math.min(memorySlots, placeableSlots);
  const recommended = Math.max(0, Math.min(capacitySlots, memoryBound) - eligibleUnleasedRunning);
  // POD-POOL-UNCAPPED-SPEC — `capacity ≤ occupied` on a member whose cap is the spec default (`:N` absent → 2) means
  // the «uncapped» pool spec is what admits nothing. Name it `pool-cap`, not the generic `capacity`, so a launch that
  // sits on `recommended=0` says in its first admit line that the pool spec never declared a cap of its own.
  const defaultCapFull = capacitySlots <= 0 && measure.members.some((m) => m.capacityDefaulted === true
    && m.reason !== 'dns' && m.running !== null && m.pending !== null && m.running + m.pending >= m.capacity);
  const limitedBy: PoolLeaseRecommendation['limitedBy'] = memoryBound < capacitySlots ? 'memory' : defaultCapFull ? 'pool-cap' : 'capacity';
  if (unleasedRunning > 0) debug.log('pod-lease', 'unleased', { unleasedRunning, running, recommended });
  debug.log('pod-lease', 'admit-by-usage', { samples: admission.samples, p95Bytes: admission.p95Bytes, admitBytes: admission.admitBytes, fallback: admission.fallback, requestMemory: siMemoryPolicy.requestMemory, admissionCapBytes: POD_SI_ADMISSION_CAP_BYTES, policySource: siMemoryPolicy.source, recommended, limitedBy, capacity: options.capacity, capacitySlots, memorySlots, running, pending });
  return { recommended, limitedBy, reason: measure.members.some((m) => m.reason === 'dns') ? 'dns' : null, capacitySlots, memorySlots, liteMemorySlots, placeableSlots, accountSlots, running, pending, pendingJobs, unleasedRunning, admission };
}

/**
 * POD-ADMIT-BY-USAGE — one new goal counts at max(the Pod's memory request, p95 of Running harness Pod usage × 1.5),
 * capped at the per-goal size. No samples (metrics unreadable, nothing running, or an explicit per-goal size such as an
 * OOM retry tier) keeps the conservative per-goal size.
 */
function admissionByUsage(measure: PoolLeaseMeasure, goalBytes: number, explicit: boolean): PodAdmissionByUsage {
  const live = measure.members.filter((m) => m.reason !== 'dns');
  const samples = live.flatMap((m) => m.harnessUsageBytes ?? []);
  const p95Bytes = p95(samples);
  const requestBytes = quantity(POD_CHILD_REQUESTS.memory, 'memory')!;
  // Any live member whose usage was not read keeps the whole pool on today's per-goal size (fail conservative).
  const fallback = explicit ? 'explicit perGoalMemory'
    : live.every((m) => m.harnessUsageBytes === undefined) ? 'usage not measured'
      : live.some((m) => m.harnessUsageBytes == null) ? (live.map((m) => m.harnessUsageBytes == null ? `${m.context}: ${m.usageReason ?? 'usage not measured'}` : '').filter(Boolean).join('; '))
        : p95Bytes === null ? 'no Running harness Pod usage samples'
          : null;
  const observedBytes = p95Bytes === null ? null : Math.ceil(p95Bytes * POD_USAGE_HEADROOM);
  const admitBytes = fallback !== null || observedBytes === null ? goalBytes
    : Math.min(goalBytes, Math.max(requestBytes, POD_SI_ADMISSION_CAP_BYTES === null ? observedBytes : Math.min(observedBytes, POD_SI_ADMISSION_CAP_BYTES)));
  return { samples: samples.length, p95Bytes, admitBytes, fallback };
}

export type PoolLeaseAsyncKubectl = (args: readonly string[]) => Promise<ReturnType<PoolKubectl>>;

function leaseKubectlAsync(args: readonly string[], timeoutMs: number): Promise<ReturnType<PoolKubectl>> {
  const env = { ...process.env };
  for (const key of ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy', 'ALL_PROXY', 'all_proxy']) delete env[key];
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let settled = false;
    const proc = spawn('kubectl', [...args], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    const finish = (result: ReturnType<PoolKubectl>) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    const timer = setTimeout(() => {
      proc.kill('SIGKILL');
      finish({ status: null, stdout, stderr: 'kubectl timeout' });
    }, timeoutMs);
    proc.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
      if (Buffer.byteLength(stdout) + Buffer.byteLength(stderr) > LEASE_KUBECTL_MAX_BUFFER) {
        proc.kill('SIGKILL');
        finish({ status: null, stdout: '', stderr: `kubectl output too large (maxBuffer=${LEASE_KUBECTL_MAX_BUFFER})` });
      }
    });
    proc.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
      if (Buffer.byteLength(stdout) + Buffer.byteLength(stderr) > LEASE_KUBECTL_MAX_BUFFER) {
        proc.kill('SIGKILL');
        finish({ status: null, stdout: '', stderr: `kubectl output too large (maxBuffer=${LEASE_KUBECTL_MAX_BUFFER})` });
      }
    });
    proc.once('error', (error) => finish({ status: null, stdout, stderr: String(error) }));
    proc.once('close', (status) => finish({ status, stdout, stderr }));
  });
}

/** GRID-only async snapshot. All GETs and pool members are concurrent; the sync admission API remains unchanged. */
export async function measurePoolLeaseAsync(
  members: readonly PodPoolMember[],
  deps: { kubectl?: PoolLeaseAsyncKubectl; timeoutMs?: number } = {},
): Promise<PoolLeaseMeasure> {
  const timeoutMs = deps.timeoutMs ?? 3_000;
  const kubectl = deps.kubectl ?? ((args) => leaseKubectlAsync(args, timeoutMs));
  const measured = await Promise.all(members.map(async (member): Promise<PodLeaseMember> => {
    const base = ['--context', member.context, '--request-timeout=3s'];
    const requests = [
      [...base, 'get', 'nodes', '-o', 'json'],
      [...base, '-n', 'elanous-test', 'get', 'jobs', '-l', 'elanous.substrate=pod', '-o', 'json'],
      [...base, 'get', 'pods', '--all-namespaces', '-o', 'json'],
    ];
    const results = await Promise.all(requests.map((args) => new Promise<ReturnType<PoolKubectl>>((resolve) => {
      const timer = setTimeout(() => resolve({ status: null, stdout: '', stderr: 'kubectl timeout' }), timeoutMs);
      kubectl(args).then((result) => { clearTimeout(timer); resolve(result); }, (error: unknown) => {
        clearTimeout(timer);
        resolve({ status: null, stdout: '', stderr: error instanceof Error ? error.message : String(error) });
      });
    })));
    const failed = results.find((result) => result.status !== 0);
    if (failed) return {
      context: member.context, capacity: member.capacity,
      ...(member.capacityDefaulted ? { capacityDefaulted: true } : {}),
      running: null, pending: null, unleasedRunning: null, memoryLimitBytes: null,
      allocatableMemoryBytes: null, allocatableCpuMillicores: null, availableMemoryByNodeBytes: null,
      reason: failed.stderr.trim() || `kubectl exited ${failed.status}`,
    };
    let index = 0;
    return measurePoolLease([member], {
      skipDnsProbe: true,
      kubectl: () => results[index++]!,
    }).members[0]!;
  }));
  return { members: measured };
}
