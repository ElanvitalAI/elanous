// RUNSHELL-SCRIPT-REMOTE-FANOUT (0.4.12):
// RunShell script remote fan-out (map) -> deterministic summary (reduce).
// SSH targets are strictly restricted (fail-closed) to hosts registered in the
// ELS host ledger (`HostRegistry` from `src/els/hosts.ts`) with tailnet/loopback
// verification and pinned SSH transport (`attach` or `update`).

import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import {
  isTailnetOrLoopback,
  loadHostRegistry,
  type FederatedHost,
  type HostRegistry,
} from '../els/hosts.js';

export interface RemoteFanoutPolicy {
  readonly schema: number;
  readonly policyId: string;
  readonly cellId: string;
  readonly maxConcurrency: number;
  readonly defaultTimeoutMs: number;
  readonly connectTimeoutSeconds: number;
  readonly maxScriptBytes: number;
  readonly maxOutputBytesPerHost: number;
  readonly requireRegisteredHost: boolean;
  readonly requirePinnedSshTransport: boolean;
  readonly rejectDirtyRegistry: boolean;
  readonly deduplicateTargets: boolean;
}

const DEFAULT_POLICY_PATH = resolve(
  import.meta.dir,
  '../../graphs/policies/runshell-script-remote-fanout.yaml',
);

export function loadRemoteFanoutPolicy(policyPath = DEFAULT_POLICY_PATH): RemoteFanoutPolicy {
  const raw = parseYaml(readFileSync(policyPath, 'utf8')) as Partial<RemoteFanoutPolicy> | null;
  if (!raw || typeof raw !== 'object') {
    throw new Error(`remote-fanout policy invalid at ${policyPath}`);
  }
  const requiredNumbers: readonly (keyof RemoteFanoutPolicy)[] = [
    'schema',
    'maxConcurrency',
    'defaultTimeoutMs',
    'connectTimeoutSeconds',
    'maxScriptBytes',
    'maxOutputBytesPerHost',
  ];
  for (const key of requiredNumbers) {
    const val = raw[key];
    if (typeof val !== 'number' || !Number.isFinite(val) || val < 1) {
      throw new Error(`remote-fanout policy ${String(key)} must be a positive number`);
    }
  }
  return {
    schema: raw.schema as number,
    policyId: typeof raw.policyId === 'string' ? raw.policyId : 'runshell-script-remote-fanout',
    cellId: typeof raw.cellId === 'string' ? raw.cellId : 'RUNSHELL-SCRIPT-REMOTE-FANOUT',
    maxConcurrency: Math.floor(raw.maxConcurrency as number),
    defaultTimeoutMs: Math.floor(raw.defaultTimeoutMs as number),
    connectTimeoutSeconds: Math.floor(raw.connectTimeoutSeconds as number),
    maxScriptBytes: Math.floor(raw.maxScriptBytes as number),
    maxOutputBytesPerHost: Math.floor(raw.maxOutputBytesPerHost as number),
    requireRegisteredHost: raw.requireRegisteredHost !== false,
    requirePinnedSshTransport: raw.requirePinnedSshTransport !== false,
    rejectDirtyRegistry: raw.rejectDirtyRegistry !== false,
    deduplicateTargets: raw.deduplicateTargets !== false,
  };
}

export type RemoteTargetRefusalReason =
  | 'registry_problem'
  | 'empty_host_name'
  | 'host_not_registered'
  | 'herdr_host_not_ssh_target'
  | 'missing_pinned_ssh_transport'
  | 'ssh_target_outside_tailnet';

export interface ResolvedRemoteTarget {
  readonly kind: 'accepted';
  readonly hostName: string;
  readonly host: FederatedHost;
  readonly sshTarget: string;
  readonly knownHostsFile?: string;
  readonly argv: readonly string[];
}

export interface RefusedRemoteTarget {
  readonly kind: 'refused';
  readonly hostName: string;
  readonly reason: RemoteTargetRefusalReason;
  readonly detail: string;
}

export type RemoteTargetResolution = ResolvedRemoteTarget | RefusedRemoteTarget;

export interface RemoteHostScriptResult {
  readonly host: string;
  readonly sshTarget?: string;
  readonly status: 'ok' | 'failed' | 'timeout' | 'refused';
  readonly exitCode: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly durationMs: number;
  readonly truncated: boolean;
  readonly reason?: string;
}

export interface RemoteExecRequest {
  readonly host: FederatedHost;
  readonly sshTarget: string;
  readonly knownHostsFile?: string;
  readonly argv: readonly string[];
  readonly script: string;
  readonly timeoutMs: number;
  readonly maxOutputBytes: number;
}

export interface RemoteExecResponse {
  readonly exitCode: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly timedOut: boolean;
  readonly truncated: boolean;
  readonly durationMs: number;
  readonly errorMessage?: string;
}

export type RemoteScriptExecutor = (req: RemoteExecRequest) => Promise<RemoteExecResponse>;

export interface RemoteFanoutSummary {
  readonly total: number;
  readonly executed: number;
  readonly succeeded: number;
  readonly failed: number;
  readonly timedOut: number;
  readonly refused: number;
  readonly allSucceeded: boolean;
  readonly succeededHosts: readonly string[];
  readonly failedHosts: readonly string[];
  readonly timedOutHosts: readonly string[];
  readonly refusedHosts: readonly string[];
  readonly byExitCode: Readonly<Record<string, number>>;
  readonly summaryLines: readonly string[];
  readonly canonicalDigest: string;
}

export interface RemoteFanoutOutcome<TCustom = undefined> {
  readonly cellId: string;
  readonly policyId: string;
  readonly scriptSha256: string;
  readonly results: readonly RemoteHostScriptResult[];
  readonly summary: RemoteFanoutSummary;
  readonly customSummary?: TCustom;
}

export interface FanoutRunShellScriptOpts<TCustom = undefined> {
  readonly script: string;
  readonly targets: readonly string[];
  readonly registry?: HostRegistry;
  readonly hostsFilePath?: string;
  readonly policy?: RemoteFanoutPolicy;
  readonly timeoutMs?: number;
  readonly maxConcurrency?: number;
  readonly executor?: RemoteScriptExecutor;
  readonly reducer?: (results: readonly RemoteHostScriptResult[]) => TCustom;
}

const SAFE_SSH_TARGET = /^[a-z_][a-z0-9_-]*@[A-Za-z0-9._-]+$/i;

function extractPinnedTransport(
  host: FederatedHost,
): { readonly sshTarget: string; readonly knownHostsFile: string } | undefined {
  if (host.attach) {
    return { sshTarget: host.attach.sshTarget, knownHostsFile: host.attach.knownHostsFile };
  }
  if (host.update) {
    return { sshTarget: host.update.sshTarget, knownHostsFile: host.update.knownHostsFile };
  }
  return undefined;
}

function sshTargetMatchesHost(sshTarget: string, host: FederatedHost): boolean {
  if (!SAFE_SSH_TARGET.test(sshTarget)) return false;
  const sshHost = sshTarget.slice(sshTarget.indexOf('@') + 1).toLowerCase();
  try {
    const baseHost = new URL(host.baseUrl).hostname.toLowerCase();
    return sshHost === baseHost && isTailnetOrLoopback(sshHost);
  } catch {
    return false;
  }
}

export function buildRemoteSshArgv(
  sshTarget: string,
  connectTimeoutSeconds: number,
  knownHostsFile?: string,
): readonly string[] {
  const args: string[] = [
    '-o',
    'BatchMode=yes',
    '-o',
    'IdentitiesOnly=yes',
    '-o',
    `ConnectTimeout=${connectTimeoutSeconds}`,
  ];
  if (knownHostsFile) {
    args.push('-o', 'StrictHostKeyChecking=yes', '-o', `UserKnownHostsFile=${knownHostsFile}`);
  } else {
    args.push('-o', 'StrictHostKeyChecking=yes');
  }
  args.push('--', sshTarget, 'sh -s');
  return args;
}

/**
 * Resolve every requested target against the ELS host registry before any SSH command is spawned.
 * Unregistered hosts or hosts without a valid tailnet-verified SSH transport are refused fail-closed.
 */
export function resolveRegisteredRemoteTargets(
  registry: HostRegistry,
  requestedHosts: readonly string[],
  policy: RemoteFanoutPolicy = loadRemoteFanoutPolicy(),
): readonly RemoteTargetResolution[] {
  const seen = new Set<string>();
  const normalizedTargets: string[] = [];
  for (const rawName of requestedHosts) {
    const trimmed = rawName.trim();
    if (policy.deduplicateTargets) {
      if (seen.has(trimmed)) continue;
      seen.add(trimmed);
    }
    normalizedTargets.push(trimmed);
  }

  if (policy.rejectDirtyRegistry && registry.problem) {
    return normalizedTargets.map((hostName) => ({
      kind: 'refused',
      hostName,
      reason: 'registry_problem',
      detail: `els host registry invalid: ${registry.problem}`,
    }));
  }

  const byName = new Map<string, FederatedHost>();
  for (const entry of registry.hosts) {
    byName.set(entry.name, entry);
  }

  return normalizedTargets.map((hostName): RemoteTargetResolution => {
    if (!hostName) {
      return {
        kind: 'refused',
        hostName,
        reason: 'empty_host_name',
        detail: 'target host name is empty',
      };
    }
    const host = byName.get(hostName);
    if (!host) {
      return {
        kind: 'refused',
        hostName,
        reason: 'host_not_registered',
        detail: `host '${hostName}' is not registered in the els host ledger`,
      };
    }
    if (host.kind === 'herdr') {
      return {
        kind: 'refused',
        hostName,
        reason: 'herdr_host_not_ssh_target',
        detail: `host '${hostName}' is a local herdr host, not a remote SSH target`,
      };
    }

    const pinned = extractPinnedTransport(host);
    if (pinned) {
      if (!sshTargetMatchesHost(pinned.sshTarget, host)) {
        return {
          kind: 'refused',
          hostName,
          reason: 'ssh_target_outside_tailnet',
          detail: `pinned sshTarget '${pinned.sshTarget}' does not match tailnet host '${hostName}'`,
        };
      }
      return {
        kind: 'accepted',
        hostName,
        host,
        sshTarget: pinned.sshTarget,
        knownHostsFile: pinned.knownHostsFile,
        argv: buildRemoteSshArgv(
          pinned.sshTarget,
          policy.connectTimeoutSeconds,
          pinned.knownHostsFile,
        ),
      };
    }

    if (policy.requirePinnedSshTransport) {
      return {
        kind: 'refused',
        hostName,
        reason: 'missing_pinned_ssh_transport',
        detail: `registered host '${hostName}' has no pinned SSH transport (attach/update)`,
      };
    }

    let derivedHost: string;
    try {
      derivedHost = new URL(host.baseUrl).hostname;
    } catch {
      return {
        kind: 'refused',
        hostName,
        reason: 'ssh_target_outside_tailnet',
        detail: `registered host '${hostName}' has invalid baseUrl`,
      };
    }
    if (!isTailnetOrLoopback(derivedHost)) {
      return {
        kind: 'refused',
        hostName,
        reason: 'ssh_target_outside_tailnet',
        detail: `registered host '${hostName}' resolves outside tailnet/loopback`,
      };
    }
    return {
      kind: 'accepted',
      hostName,
      host,
      sshTarget: derivedHost,
      argv: buildRemoteSshArgv(derivedHost, policy.connectTimeoutSeconds),
    };
  });
}

export async function defaultRemoteSshExecutor(
  req: RemoteExecRequest,
): Promise<RemoteExecResponse> {
  const startedAt = Date.now();
  return new Promise<RemoteExecResponse>((resolvePromise) => {
    const child = spawn('ssh', [...req.argv], { stdio: ['pipe', 'pipe', 'pipe'] });
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let truncated = false;
    let timedOut = false;
    let settled = false;

    const finish = (exitCode: number | null, errorMessage?: string): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolvePromise({
        exitCode,
        stdout: Buffer.concat(stdoutChunks).toString('utf8'),
        stderr: Buffer.concat(stderrChunks).toString('utf8'),
        timedOut,
        truncated,
        durationMs: Math.max(0, Date.now() - startedAt),
        ...(errorMessage !== undefined ? { errorMessage } : {}),
      });
    };

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
      finish(null, `remote script timed out after ${req.timeoutMs}ms`);
    }, req.timeoutMs);

    child.stdout.on('data', (chunk: Buffer) => {
      if (stdoutBytes + chunk.length <= req.maxOutputBytes) {
        stdoutChunks.push(chunk);
        stdoutBytes += chunk.length;
      } else {
        const remaining = req.maxOutputBytes - stdoutBytes;
        if (remaining > 0) {
          stdoutChunks.push(chunk.subarray(0, remaining));
          stdoutBytes += remaining;
        }
        truncated = true;
      }
    });

    child.stderr.on('data', (chunk: Buffer) => {
      if (stderrBytes + chunk.length <= req.maxOutputBytes) {
        stderrChunks.push(chunk);
        stderrBytes += chunk.length;
      } else {
        const remaining = req.maxOutputBytes - stderrBytes;
        if (remaining > 0) {
          stderrChunks.push(chunk.subarray(0, remaining));
          stderrBytes += remaining;
        }
        truncated = true;
      }
    });

    child.on('error', (err) => {
      finish(null, err.message);
    });

    child.on('close', (code) => {
      finish(code);
    });

    child.stdin.on('error', () => {
      // Handled via close/error events on child process.
    });
    child.stdin.write(req.script);
    child.stdin.end();
  });
}

function firstLineSnippet(text: string): string {
  const first = text.split(/\r?\n/, 1)[0]?.trim() ?? '';
  return first;
}

/**
 * Deterministic reduce step across per-host map results.
 */
export function reduceRemoteFanoutResults(
  results: readonly RemoteHostScriptResult[],
): RemoteFanoutSummary {
  const succeededHosts: string[] = [];
  const failedHosts: string[] = [];
  const timedOutHosts: string[] = [];
  const refusedHosts: string[] = [];
  const byExitCode: Record<string, number> = {};
  const summaryLines: string[] = [];

  for (const r of results) {
    if (r.status === 'ok') succeededHosts.push(r.host);
    else if (r.status === 'failed') failedHosts.push(r.host);
    else if (r.status === 'timeout') timedOutHosts.push(r.host);
    else refusedHosts.push(r.host);

    if (r.status !== 'refused') {
      const key = r.exitCode === null ? 'null' : String(r.exitCode);
      byExitCode[key] = (byExitCode[key] ?? 0) + 1;
    }

    const detail =
      r.status === 'refused'
        ? r.reason ?? 'refused'
        : r.status === 'ok'
          ? firstLineSnippet(r.stdout) || 'ok'
          : firstLineSnippet(r.stderr) || r.reason || `exit=${String(r.exitCode)}`;
    summaryLines.push(`[${r.host}] ${r.status}${r.exitCode !== null ? ` (rc=${r.exitCode})` : ''}: ${detail}`);
  }

  const total = results.length;
  const succeeded = succeededHosts.length;
  const failed = failedHosts.length;
  const timedOut = timedOutHosts.length;
  const refused = refusedHosts.length;
  const executed = total - refused;

  const header = `fanout reduce: total=${total} ok=${succeeded} failed=${failed} timeout=${timedOut} refused=${refused}`;
  const canonicalPayload = results.map((r) => ({
    host: r.host,
    status: r.status,
    exitCode: r.exitCode,
    stdout: r.stdout,
    stderr: r.stderr,
    truncated: r.truncated,
    reason: r.reason ?? null,
  }));
  const canonicalDigest = createHash('sha256')
    .update(JSON.stringify(canonicalPayload))
    .digest('hex');

  return {
    total,
    executed,
    succeeded,
    failed,
    timedOut,
    refused,
    allSucceeded: total > 0 && succeeded === total,
    succeededHosts,
    failedHosts,
    timedOutHosts,
    refusedHosts,
    byExitCode,
    summaryLines: [header, ...summaryLines],
    canonicalDigest,
  };
}

/**
 * Execute a RunShell script across registered remote ELS hosts (map) and produce a deterministic summary (reduce).
 */
export async function fanoutRunShellScript<TCustom = undefined>(
  opts: FanoutRunShellScriptOpts<TCustom>,
): Promise<RemoteFanoutOutcome<TCustom>> {
  const policy = opts.policy ?? loadRemoteFanoutPolicy();
  const scriptBytes = Buffer.byteLength(opts.script, 'utf8');
  if (!opts.script.trim()) {
    throw new Error('remote-fanout: script must be non-empty');
  }
  if (scriptBytes > policy.maxScriptBytes) {
    throw new Error(
      `remote-fanout: script size ${scriptBytes} exceeds policy limit ${policy.maxScriptBytes} bytes`,
    );
  }

  const registry: HostRegistry = opts.registry
    ? opts.registry
    : opts.hostsFilePath
      ? loadHostRegistry(opts.hostsFilePath)
      : { hosts: [], rejected: [], problem: 'no els host registry provided' };

  const resolutions = resolveRegisteredRemoteTargets(registry, opts.targets, policy);
  const results = new Array<RemoteHostScriptResult>(resolutions.length);

  const acceptedIndices: number[] = [];
  for (let i = 0; i < resolutions.length; i += 1) {
    const res = resolutions[i]!;
    if (res.kind === 'refused') {
      results[i] = {
        host: res.hostName,
        status: 'refused',
        exitCode: null,
        stdout: '',
        stderr: '',
        durationMs: 0,
        truncated: false,
        reason: `${res.reason}: ${res.detail}`,
      };
    } else {
      acceptedIndices.push(i);
    }
  }

  const timeoutMs =
    opts.timeoutMs !== undefined && opts.timeoutMs > 0 ? opts.timeoutMs : policy.defaultTimeoutMs;
  const maxConcurrency = Math.max(
    1,
    Math.min(
      policy.maxConcurrency,
      opts.maxConcurrency !== undefined && opts.maxConcurrency > 0
        ? Math.floor(opts.maxConcurrency)
        : policy.maxConcurrency,
    ),
  );
  const executor = opts.executor ?? defaultRemoteSshExecutor;

  let cursor = 0;
  const workerCount = Math.min(maxConcurrency, acceptedIndices.length);
  const workers = Array.from({ length: workerCount }, async () => {
    while (cursor < acceptedIndices.length) {
      const slot = cursor;
      cursor += 1;
      const resultIndex = acceptedIndices[slot]!;
      const target = resolutions[resultIndex] as ResolvedRemoteTarget;
      try {
        const execOut = await executor({
          host: target.host,
          sshTarget: target.sshTarget,
          ...(target.knownHostsFile !== undefined
            ? { knownHostsFile: target.knownHostsFile }
            : {}),
          argv: target.argv,
          script: opts.script,
          timeoutMs,
          maxOutputBytes: policy.maxOutputBytesPerHost,
        });
        const status: RemoteHostScriptResult['status'] = execOut.timedOut
          ? 'timeout'
          : execOut.exitCode === 0
            ? 'ok'
            : 'failed';
        results[resultIndex] = {
          host: target.hostName,
          sshTarget: target.sshTarget,
          status,
          exitCode: execOut.exitCode,
          stdout: execOut.stdout,
          stderr: execOut.stderr,
          durationMs: execOut.durationMs,
          truncated: execOut.truncated,
          ...(execOut.errorMessage !== undefined ? { reason: execOut.errorMessage } : {}),
        };
      } catch (err) {
        results[resultIndex] = {
          host: target.hostName,
          sshTarget: target.sshTarget,
          status: 'failed',
          exitCode: null,
          stdout: '',
          stderr: '',
          durationMs: 0,
          truncated: false,
          reason: err instanceof Error ? err.message : String(err),
        };
      }
    }
  });

  await Promise.all(workers);

  const summary = reduceRemoteFanoutResults(results);
  const scriptSha256 = createHash('sha256').update(opts.script).digest('hex');
  const customSummary = opts.reducer ? opts.reducer(results) : undefined;

  return {
    cellId: policy.cellId,
    policyId: policy.policyId,
    scriptSha256,
    results,
    summary,
    ...(customSummary !== undefined ? { customSummary } : {}),
  };
}
