import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';

/** Explicit opt-in only. A test enters a shared Pod after its own-Pod and batch verdicts have been compared. */
export function loadGateBatchSafe(repoRoot: string): Set<string> {
  const path = join(repoRoot, 'release/gate-batch-safe.json');
  if (!existsSync(path)) return new Set();
  let data: unknown;
  try { data = JSON.parse(readFileSync(path, 'utf8')); }
  catch (error) { throw new Error(`invalid gate batch safe list: ${path}`, { cause: error }); }
  if (!data || typeof data !== 'object' || Array.isArray(data)
    || !('env' in data) || data.env !== 'linux-pod'
    || !('tests' in data) || !Array.isArray(data.tests)
    || !data.tests.every((entry: unknown) => entry && typeof entry === 'object' && !Array.isArray(entry)
      && 'file' in entry && typeof entry.file === 'string'
      && /^(?:[\w.-]+\/)+[\w.-]+\.test\.tsx?$/.test(entry.file)
      && 'evidence' in entry && typeof entry.evidence === 'string' && entry.evidence.trim().length > 0)) {
    throw new Error(`invalid gate batch safe list: ${path}`);
  }
  const files = data.tests.map((entry: { file: string }) => entry.file);
  if (new Set(files).size !== files.length) throw new Error(`invalid gate batch safe list: duplicate file in ${path}`);
  return new Set(files);
}

// ── INFRA-GATE-POOL-ZERO-PRECHECK (0.4.12) ─────────────────────────────────────────────

export interface GatePoolZeroPrecheckPolicy {
  schema: number;
  maxAllowedResidualPods: number;
  kubectlTimeoutMs: number;
  failClosedOnProbeError: boolean;
  blockingPhases: string[];
}

export interface KubectlRunResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

export type KubectlRunner = (args: readonly string[], timeoutMs: number) => KubectlRunResult;

export interface GatePoolPodSummary {
  name: string;
  namespace: string;
  phase: string;
  nodeName: string | null;
}

export type GatePoolZeroReasonCode =
  | 'gate_pool_zero_verified'
  | 'residual_pods_detected'
  | 'kubectl_probe_failed'
  | 'kubectl_invalid_json';

export interface GatePoolZeroLedgerEntry {
  schema: number;
  checkedAtMs: number;
  gateHost: string;
  declaredPodTarget: number | null;
  allowed: boolean;
  reasonCode: GatePoolZeroReasonCode;
  reason: string;
  residualPodCount: number | null;
  residualPods: GatePoolPodSummary[];
  canonicalDigest: string;
}

export interface GatePoolZeroCheckInput {
  gateHost: string;
  declaredPodTarget?: number | null;
  labelSelector?: string;
  namespaceFilter?: readonly string[];
  nowMs: number;
  ledgerPath?: string;
  kubectl?: KubectlRunner;
  policy?: GatePoolZeroPrecheckPolicy;
}

const DEFAULT_GATE_POOL_POLICY_PATH = resolve(
  import.meta.dir,
  '../../graphs/policies/infra-gate-pool-zero-precheck.yaml',
);

export function loadGatePoolZeroPrecheckPolicy(
  policyPath = DEFAULT_GATE_POOL_POLICY_PATH,
): GatePoolZeroPrecheckPolicy {
  const raw = readFileSync(policyPath, 'utf8');
  const parsed = parseYaml(raw) as Partial<GatePoolZeroPrecheckPolicy> | null;
  if (!parsed || typeof parsed !== 'object') {
    throw new Error(`Invalid infra-gate-pool-zero-precheck policy at ${policyPath}`);
  }
  if (
    typeof parsed.schema !== 'number' ||
    typeof parsed.maxAllowedResidualPods !== 'number' ||
    typeof parsed.kubectlTimeoutMs !== 'number' ||
    typeof parsed.failClosedOnProbeError !== 'boolean' ||
    !Array.isArray(parsed.blockingPhases) ||
    parsed.blockingPhases.length === 0
  ) {
    throw new Error(`Malformed infra-gate-pool-zero-precheck policy at ${policyPath}`);
  }
  return {
    schema: parsed.schema,
    maxAllowedResidualPods: parsed.maxAllowedResidualPods,
    kubectlTimeoutMs: parsed.kubectlTimeoutMs,
    failClosedOnProbeError: parsed.failClosedOnProbeError,
    blockingPhases: parsed.blockingPhases.map((p) => String(p)),
  };
}

export const defaultKubectlRunner: KubectlRunner = (args, timeoutMs) => {
  const res = spawnSync('kubectl', [...args], { maxBuffer: 16 * 1024 * 1024,
    encoding: 'utf8',
    timeout: timeoutMs,
  });
  return {
    status: res.error ? null : res.status,
    stdout: String(res.stdout ?? ''),
    stderr: String(res.stderr ?? (res.error ? res.error.message : '')),
  };
};

interface RawKubePodItem {
  metadata?: { name?: unknown; namespace?: unknown };
  spec?: { nodeName?: unknown };
  status?: { phase?: unknown };
}

export function parseKubectlResidualPods(
  stdout: string,
  options: {
    gateHost: string;
    blockingPhases: readonly string[];
    namespaceFilter?: readonly string[];
  },
): { ok: true; pods: GatePoolPodSummary[] } | { ok: false; error: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch (err) {
    return { ok: false, error: `invalid kubectl JSON: ${err instanceof Error ? err.message : String(err)}` };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || !Array.isArray((parsed as { items?: unknown }).items)) {
    return { ok: false, error: 'kubectl JSON missing items array' };
  }
  const items = (parsed as { items: RawKubePodItem[] }).items;
  const phaseSet = new Set(options.blockingPhases);
  const nsSet = options.namespaceFilter && options.namespaceFilter.length > 0 ? new Set(options.namespaceFilter) : null;
  const pods: GatePoolPodSummary[] = [];

  for (const item of items) {
    const name = typeof item?.metadata?.name === 'string' ? item.metadata.name : 'unknown-pod';
    const namespace = typeof item?.metadata?.namespace === 'string' ? item.metadata.namespace : 'default';
    const nodeName = typeof item?.spec?.nodeName === 'string' ? item.spec.nodeName : null;
    const phase = typeof item?.status?.phase === 'string' && item.status.phase.trim() ? item.status.phase : 'Unknown';

    if (nodeName !== null && nodeName !== options.gateHost) continue;
    if (nsSet && !nsSet.has(namespace)) continue;
    if (!phaseSet.has(phase)) continue;

    pods.push({ name, namespace, phase, nodeName });
  }

  pods.sort((a, b) => a.namespace.localeCompare(b.namespace) || a.name.localeCompare(b.name));
  return { ok: true, pods };
}

function appendGatePoolLedger(ledgerPath: string, entry: GatePoolZeroLedgerEntry): void {
  mkdirSync(dirname(ledgerPath), { recursive: true });
  appendFileSync(ledgerPath, `${JSON.stringify(entry)}\n`, 'utf8');
}

export function readGatePoolZeroLedger(ledgerPath: string): GatePoolZeroLedgerEntry[] {
  if (!existsSync(ledgerPath)) return [];
  const raw = readFileSync(ledgerPath, 'utf8').trim();
  if (!raw) return [];
  return raw
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as GatePoolZeroLedgerEntry);
}

/**
 * Measures live residual Pods on `gateHost` via `kubectl` before allowing gate entry.
 * Explicitly refuses to trust `declaredPodTarget === 0`; writes every allow/deny decision to `ledgerPath`.
 */
export function checkGateHostPodPoolZero(input: GatePoolZeroCheckInput): GatePoolZeroLedgerEntry {
  const policy = input.policy ?? loadGatePoolZeroPrecheckPolicy();
  const gateHost = input.gateHost.trim();
  if (!gateHost) {
    throw new Error('gateHost must be a non-empty string');
  }
  const declaredPodTarget =
    typeof input.declaredPodTarget === 'number' && Number.isFinite(input.declaredPodTarget)
      ? input.declaredPodTarget
      : null;

  const args = [
    'get',
    'pods',
    '-A',
    '--field-selector',
    `spec.nodeName=${gateHost}`,
    '-o',
    'json',
  ];
  if (input.labelSelector && input.labelSelector.trim()) {
    args.push('-l', input.labelSelector.trim());
  }

  const runner = input.kubectl ?? defaultKubectlRunner;
  const run = runner(args, policy.kubectlTimeoutMs);

  let allowed: boolean;
  let reasonCode: GatePoolZeroReasonCode;
  let reason: string;
  let residualPodCount: number | null;
  let residualPods: GatePoolPodSummary[];

  if (run.status !== 0) {
    allowed = !policy.failClosedOnProbeError;
    reasonCode = 'kubectl_probe_failed';
    residualPodCount = null;
    residualPods = [];
    const detail = run.stderr.trim() || `exit=${String(run.status)}`;
    reason = `Gate entry refused: kubectl pod probe failed on ${gateHost} (${detail}); podTarget=${String(declaredPodTarget)} not trusted`;
  } else {
    const parsed = parseKubectlResidualPods(run.stdout, {
      gateHost,
      blockingPhases: policy.blockingPhases,
      namespaceFilter: input.namespaceFilter,
    });
    if (!parsed.ok) {
      allowed = !policy.failClosedOnProbeError;
      reasonCode = 'kubectl_invalid_json';
      residualPodCount = null;
      residualPods = [];
      reason = `Gate entry refused: ${parsed.error} on ${gateHost}; podTarget=${String(declaredPodTarget)} not trusted`;
    } else {
      residualPods = parsed.pods;
      residualPodCount = residualPods.length;
      if (residualPodCount > policy.maxAllowedResidualPods) {
        allowed = false;
        reasonCode = 'residual_pods_detected';
        const names = residualPods.map((p) => `${p.namespace}/${p.name}(${p.phase})`).join(', ');
        reason = `Gate entry refused: ${residualPodCount} residual pod(s) active on ${gateHost} [${names}] despite declared podTarget=${String(declaredPodTarget)}`;
      } else {
        allowed = true;
        reasonCode = 'gate_pool_zero_verified';
        reason = `Gate entry allowed: live kubectl verified 0 active pods on ${gateHost}`;
      }
    }
  }

  const baseRecord = {
    schema: policy.schema,
    checkedAtMs: input.nowMs,
    gateHost,
    declaredPodTarget,
    allowed,
    reasonCode,
    reason,
    residualPodCount,
    residualPods,
  };
  const canonicalDigest = createHash('sha256')
    .update(JSON.stringify(baseRecord))
    .digest('hex');

  const entry: GatePoolZeroLedgerEntry = {
    ...baseRecord,
    canonicalDigest,
  };

  if (input.ledgerPath) {
    appendGatePoolLedger(input.ledgerPath, entry);
  }
  return entry;
}

export function assertGateHostPodPoolZero(input: GatePoolZeroCheckInput): GatePoolZeroLedgerEntry {
  const entry = checkGateHostPodPoolZero(input);
  if (!entry.allowed) {
    throw new Error(`[INFRA-GATE-POOL-ZERO-PRECHECK:${entry.reasonCode}] ${entry.reason}`);
  }
  return entry;
}
