// kit/host-exec — KIT-HOST-EXEC (0.4.3 P2 · remote host execution & probe with ssh, timeout cap, and structured receipt).
// Replaces hardcoded host-name literals in ops/probe scripts by pairing with `kit/resource-facts` (`pickHost` · `hostsFor` · `hostAllowed`).
//
// 세 얼굴:
//   관측 = typed HostExecReceipt (status: ok | timeout | connect-failed | command-failed | host-refused · durationMs · sha256 · truncated flags)
//   판단 근거 = deterministic outcome classification + hostAllowed / alias validation (fail-closed before spawning ssh)
//   수복과 인계 = append-only JSONL receipt ledger (`writeHostExecReceipt` / `readHostExecReceipts`) + routed batch probing (`probeRoutedHosts`)
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import {
  hostAllowed,
  hostsFor,
  pickHost,
  type PickOptions,
  type ResourceFacts,
  type RoutePurpose,
} from '../resource-facts/index.js';

export type HostExecKind = 'exec' | 'probe';

export type HostExecStatus =
  | 'ok'
  | 'timeout'
  | 'connect-failed'
  | 'command-failed'
  | 'host-refused';

export interface HostExecRawResult {
  readonly exitCode: number | null;
  readonly signal: string | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly timedOut?: boolean;
  readonly errorCode?: string | null;
  readonly errorMessage?: string | null;
}

export type HostExecTransport = (input: {
  readonly host: string;
  readonly command: string;
  /** Bytes delivered to the remote command's standard input; kept out of argv. */
  readonly stdin?: string | Uint8Array;
  readonly timeoutMs: number;
  readonly connectTimeoutSec: number;
  readonly sshArgs: readonly string[];
}) => HostExecRawResult;

export interface HostExecDeps {
  readonly transport?: HostExecTransport;
  readonly now?: () => number;
  readonly facts?: ResourceFacts;
  readonly receiptLedgerPath?: string;
}

export interface HostExecRequest {
  readonly host: string;
  readonly command: string;
  /** Optional standard input for the host command. Large payloads must use this, never command text. */
  readonly stdin?: string | Uint8Array;
  readonly kind?: HostExecKind;
  readonly purpose?: RoutePurpose;
  readonly timeoutMs?: number;
  readonly connectTimeoutSec?: number;
  readonly maxOutputBytes?: number;
  readonly allowUnroutedHost?: boolean;
}

export interface RoutedHostExecRequest {
  readonly purpose: RoutePurpose;
  readonly command: string;
  readonly kind?: HostExecKind;
  readonly pick?: PickOptions;
  readonly timeoutMs?: number;
  readonly connectTimeoutSec?: number;
  readonly maxOutputBytes?: number;
}

export interface HostProbeRequest {
  readonly host: string;
  readonly command?: string;
  readonly purpose?: RoutePurpose;
  readonly timeoutMs?: number;
  readonly connectTimeoutSec?: number;
  readonly maxOutputBytes?: number;
  readonly allowUnroutedHost?: boolean;
}

export interface HostExecReceipt {
  readonly kind: HostExecKind;
  readonly host: string;
  readonly purpose?: RoutePurpose;
  readonly command: string;
  readonly timeoutMs: number;
  readonly status: HostExecStatus;
  readonly exitCode: number | null;
  readonly signal: string | null;
  readonly durationMs: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly stdoutSha256: string;
  readonly stderrSha256: string;
  readonly stdoutTruncated: boolean;
  readonly stderrTruncated: boolean;
  readonly at: string;
  readonly reason?: string;
}

interface HostExecPolicy {
  readonly execTimeoutMs: number;
  readonly probeTimeoutMs: number;
  readonly connectTimeoutSec: number;
  readonly maxOutputBytes: number;
  readonly minTimeoutMs: number;
  readonly minOutputBytes: number;
  readonly reasonSnippetMaxChars: number;
  readonly timeoutExitCode: number;
  readonly sshTransportFailExitCode: number;
  readonly serverAliveIntervalSec: number;
  readonly serverAliveCountMax: number;
}

const POLICY_PATH = resolve(import.meta.dir, '../../../graphs/policies/kit-host-exec.yaml');
let cachedHostExecPolicy: HostExecPolicy | undefined;

function loadHostExecPolicy(): HostExecPolicy {
  if (cachedHostExecPolicy) return cachedHostExecPolicy;
  const raw = parseYaml(readFileSync(POLICY_PATH, 'utf8')) as Record<string, unknown>;
  const num = (key: string): number => {
    const val = raw[key];
    if (typeof val !== 'number' || !Number.isInteger(val) || val <= 0) {
      throw new Error(`kit-host-exec policy invalid ${key}`);
    }
    return val;
  };
  cachedHostExecPolicy = Object.freeze({
    execTimeoutMs: num('exec_timeout_ms'),
    probeTimeoutMs: num('probe_timeout_ms'),
    connectTimeoutSec: num('connect_timeout_sec'),
    maxOutputBytes: num('max_output_bytes'),
    minTimeoutMs: num('min_timeout_ms'),
    minOutputBytes: num('min_output_bytes'),
    reasonSnippetMaxChars: num('reason_snippet_max_chars'),
    timeoutExitCode: num('timeout_exit_code'),
    sshTransportFailExitCode: num('ssh_transport_fail_exit_code'),
    serverAliveIntervalSec: num('server_alive_interval_sec'),
    serverAliveCountMax: num('server_alive_count_max'),
  });
  return cachedHostExecPolicy;
}

const hostAliasPattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u;

const connectFailurePattern = new RegExp(
  [
    'connection refused',
    'connection timed out',
    'operation timed out',
    'could not resolve hostname',
    'no route to host',
    'network is unreachable',
    'connection closed by remote host',
    'connection reset by peer',
    'permission denied \\(publickey',
    'host key verification failed',
    'kex_exchange_identification',
    'banner exchange',
  ].join('|'),
  'iu',
);

function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

function clampOutput(text: string, maxBytes: number): { text: string; truncated: boolean } {
  const buf = Buffer.from(text, 'utf8');
  if (buf.byteLength <= maxBytes) return { text, truncated: false };
  return { text: buf.subarray(0, maxBytes).toString('utf8'), truncated: true };
}

/** Build deterministic, non-interactive OpenSSH argument vector for a remote command. */
export function buildSshArgs(host: string, command: string, connectTimeoutSec?: number): string[] {
  const policy = loadHostExecPolicy();
  const connectSec = Math.max(1, Math.floor(connectTimeoutSec ?? policy.connectTimeoutSec));
  return [
    '-o', 'BatchMode=yes',
    '-o', `ConnectTimeout=${connectSec}`,
    '-o', 'StrictHostKeyChecking=accept-new',
    '-o', `ServerAliveInterval=${policy.serverAliveIntervalSec}`,
    '-o', `ServerAliveCountMax=${policy.serverAliveCountMax}`,
    host,
    command,
  ];
}

/** Default synchronous OpenSSH transport (injectable in tests and sim-world). */
export const defaultSshTransport: HostExecTransport = ({ timeoutMs, sshArgs, stdin }) => {
  const out = spawnSync('ssh', [...sshArgs], {
    encoding: 'utf8',
    input: stdin,
    timeout: timeoutMs,
    killSignal: 'SIGTERM',
  });
  const errObj = out.error as NodeJS.ErrnoException | undefined;
  const timedOut = errObj?.code === 'ETIMEDOUT' || out.signal === 'SIGTERM' || out.signal === 'SIGKILL';
  return {
    exitCode: typeof out.status === 'number' ? out.status : null,
    signal: out.signal ?? null,
    stdout: typeof out.stdout === 'string' ? out.stdout : '',
    stderr: typeof out.stderr === 'string' ? out.stderr : '',
    timedOut,
    errorCode: errObj?.code ?? null,
    errorMessage: errObj?.message ?? null,
  };
};

/** Classify raw transport output into a deterministic HostExecStatus (ok | timeout | connect-failed | command-failed). */
export function classifyHostExecOutcome(
  raw: HostExecRawResult,
  timeoutMs: number,
): { readonly status: Exclude<HostExecStatus, 'host-refused'>; readonly reason?: string } {
  const policy = loadHostExecPolicy();
  if (
    raw.timedOut === true
    || raw.errorCode === 'ETIMEDOUT'
    || raw.exitCode === policy.timeoutExitCode
    || raw.signal === 'SIGTERM'
    || raw.signal === 'SIGKILL'
  ) {
    return {
      status: 'timeout',
      reason: `timeout after ${timeoutMs}ms${raw.signal ? ` (${raw.signal})` : raw.exitCode === policy.timeoutExitCode ? ` (exit ${policy.timeoutExitCode})` : ''}`,
    };
  }
  const combinedErr = `${raw.stderr}\n${raw.errorMessage ?? ''}`.trim();
  if (
    raw.exitCode === policy.sshTransportFailExitCode
    || raw.errorCode === 'ECONNREFUSED'
    || raw.errorCode === 'EHOSTUNREACH'
    || raw.errorCode === 'ENOTFOUND'
    || raw.errorCode === 'ENOENT'
    || (raw.exitCode !== 0 && connectFailurePattern.test(combinedErr))
  ) {
    const snippet = combinedErr.split('\n')[0]?.slice(0, policy.reasonSnippetMaxChars) || `ssh exit ${String(raw.exitCode ?? raw.errorCode ?? 'error')}`;
    return { status: 'connect-failed', reason: snippet };
  }
  if (raw.exitCode === 0 && !raw.errorCode) {
    return { status: 'ok' };
  }
  const reason = combinedErr.split('\n')[0]?.slice(0, policy.reasonSnippetMaxChars) || `exit ${String(raw.exitCode ?? 'null')}`;
  return { status: 'command-failed', reason };
}

function recordIfConfigured(ledgerPath: string | undefined, receipt: HostExecReceipt): void {
  if (!ledgerPath) return;
  writeHostExecReceipt(ledgerPath, receipt);
}

/** Execute a command on a validated remote host alias with timeout cap and structured receipt output. */
export function execOnHost(req: HostExecRequest, deps: HostExecDeps = {}): HostExecReceipt {
  const policy = loadHostExecPolicy();
  const now = deps.now ?? Date.now;
  const kind: HostExecKind = req.kind ?? 'exec';
  const defaultTimeout = kind === 'probe' ? policy.probeTimeoutMs : policy.execTimeoutMs;
  const timeoutMs = Math.max(policy.minTimeoutMs, Math.floor(req.timeoutMs ?? defaultTimeout));
  const connectTimeoutSec = Math.max(1, Math.floor(req.connectTimeoutSec ?? policy.connectTimeoutSec));
  const maxOutputBytes = Math.max(policy.minOutputBytes, Math.floor(req.maxOutputBytes ?? policy.maxOutputBytes));
  const startMs = now();

  const refused = (reason: string): HostExecReceipt => {
    const endMs = now();
    const receipt: HostExecReceipt = {
      kind,
      host: req.host,
      ...(req.purpose ? { purpose: req.purpose } : {}),
      command: req.command,
      timeoutMs,
      status: 'host-refused',
      exitCode: null,
      signal: null,
      durationMs: Math.max(0, endMs - startMs),
      stdout: '',
      stderr: '',
      stdoutSha256: sha256(''),
      stderrSha256: sha256(''),
      stdoutTruncated: false,
      stderrTruncated: false,
      at: new Date(endMs).toISOString(),
      reason,
    };
    recordIfConfigured(deps.receiptLedgerPath, receipt);
    return receipt;
  };

  if (!hostAliasPattern.test(req.host)) {
    return refused(`invalid host alias: ${req.host.slice(0, 40)}`);
  }
  if (!req.command.trim()) {
    return refused('empty remote command');
  }
  if (req.purpose && !req.allowUnroutedHost) {
    const allowed = hostAllowed(req.host, req.purpose, deps.facts);
    if (!allowed) {
      return refused(`unknown host for ${req.purpose}: ${req.host}`);
    }
    if (!allowed.ok) {
      return refused(`host not allowed for ${req.purpose}: ${allowed.why}`);
    }
  }

  const transport = deps.transport ?? defaultSshTransport;
  const sshArgs = buildSshArgs(req.host, req.command, connectTimeoutSec);
  const raw = transport({ host: req.host, command: req.command, ...(req.stdin !== undefined ? { stdin: req.stdin } : {}), timeoutMs, connectTimeoutSec, sshArgs });
  const endMs = now();
  const classified = classifyHostExecOutcome(raw, timeoutMs);
  const outClamped = clampOutput(raw.stdout, maxOutputBytes);
  const errClamped = clampOutput(raw.stderr, maxOutputBytes);

  const receipt: HostExecReceipt = {
    kind,
    host: req.host,
    ...(req.purpose ? { purpose: req.purpose } : {}),
    command: req.command,
    timeoutMs,
    status: classified.status,
    exitCode: raw.exitCode,
    signal: raw.signal,
    durationMs: Math.max(0, endMs - startMs),
    stdout: outClamped.text,
    stderr: errClamped.text,
    stdoutSha256: sha256(raw.stdout),
    stderrSha256: sha256(raw.stderr),
    stdoutTruncated: outClamped.truncated,
    stderrTruncated: errClamped.truncated,
    at: new Date(endMs).toISOString(),
    ...(classified.reason ? { reason: classified.reason } : {}),
  };
  recordIfConfigured(deps.receiptLedgerPath, receipt);
  return receipt;
}

/** Pick an eligible host for `purpose` from `kit/resource-facts` (zero host literals) and execute the command. */
export function execOnRoutedHost(req: RoutedHostExecRequest, deps: HostExecDeps = {}): HostExecReceipt {
  const policy = loadHostExecPolicy();
  const now = deps.now ?? Date.now;
  const kind: HostExecKind = req.kind ?? 'exec';
  const defaultTimeout = kind === 'probe' ? policy.probeTimeoutMs : policy.execTimeoutMs;
  const timeoutMs = Math.max(policy.minTimeoutMs, Math.floor(req.timeoutMs ?? defaultTimeout));
  const picked = pickHost(req.purpose, { ...(req.pick ?? {}), ...(deps.facts ? { facts: deps.facts } : {}) });
  if (!picked.host) {
    const atMs = now();
    const receipt: HostExecReceipt = {
      kind,
      host: '',
      purpose: req.purpose,
      command: req.command,
      timeoutMs,
      status: 'host-refused',
      exitCode: null,
      signal: null,
      durationMs: 0,
      stdout: '',
      stderr: '',
      stdoutSha256: sha256(''),
      stderrSha256: sha256(''),
      stdoutTruncated: false,
      stderrTruncated: false,
      at: new Date(atMs).toISOString(),
      reason: `no routable host for ${req.purpose}: ${picked.why}`,
    };
    recordIfConfigured(deps.receiptLedgerPath, receipt);
    return receipt;
  }
  return execOnHost(
    {
      host: picked.host,
      command: req.command,
      kind,
      purpose: req.purpose,
      timeoutMs,
      ...(req.connectTimeoutSec !== undefined ? { connectTimeoutSec: req.connectTimeoutSec } : {}),
      ...(req.maxOutputBytes !== undefined ? { maxOutputBytes: req.maxOutputBytes } : {}),
      allowUnroutedHost: true, // already validated by pickHost(purpose, facts)
    },
    deps,
  );
}

/** Probe a single remote host (defaults to a lightweight echo/uptime check with bounded probe timeout). */
export function probeHost(req: HostProbeRequest, deps: HostExecDeps = {}): HostExecReceipt {
  const policy = loadHostExecPolicy();
  return execOnHost(
    {
      host: req.host,
      command: req.command ?? 'printf ok',
      kind: 'probe',
      ...(req.purpose ? { purpose: req.purpose } : {}),
      timeoutMs: req.timeoutMs ?? policy.probeTimeoutMs,
      ...(req.connectTimeoutSec !== undefined ? { connectTimeoutSec: req.connectTimeoutSec } : {}),
      ...(req.maxOutputBytes !== undefined ? { maxOutputBytes: req.maxOutputBytes } : {}),
      ...(req.allowUnroutedHost !== undefined ? { allowUnroutedHost: req.allowUnroutedHost } : {}),
    },
    deps,
  );
}

/** Probe every routable host for `purpose` resolved from `kit/resource-facts` (zero host literals). */
export function probeRoutedHosts(
  purpose: RoutePurpose,
  command = 'printf ok',
  opts: { readonly timeoutMs?: number; readonly connectTimeoutSec?: number; readonly maxOutputBytes?: number } = {},
  deps: HostExecDeps = {},
): HostExecReceipt[] {
  const hosts = hostsFor(purpose, deps.facts ? { facts: deps.facts } : {});
  return hosts.map(host => probeHost({
    host,
    command,
    purpose,
    allowUnroutedHost: true,
    ...(opts.timeoutMs !== undefined ? { timeoutMs: opts.timeoutMs } : {}),
    ...(opts.connectTimeoutSec !== undefined ? { connectTimeoutSec: opts.connectTimeoutSec } : {}),
    ...(opts.maxOutputBytes !== undefined ? { maxOutputBytes: opts.maxOutputBytes } : {}),
  }, deps));
}

/** Append one HostExecReceipt JSONL line to a durable ledger file. */
export function writeHostExecReceipt(ledgerPath: string, receipt: HostExecReceipt): void {
  mkdirSync(dirname(ledgerPath), { recursive: true });
  appendFileSync(ledgerPath, `${JSON.stringify(receipt)}\n`);
}

/** Read HostExecReceipt rows from a JSONL ledger (skips malformed lines fail-safely). */
export function readHostExecReceipts(ledgerPath: string): HostExecReceipt[] {
  if (!existsSync(ledgerPath)) return [];
  const rows: HostExecReceipt[] = [];
  for (const line of readFileSync(ledgerPath, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      const parsed = JSON.parse(line) as Partial<HostExecReceipt>;
      if (typeof parsed.status === 'string' && typeof parsed.command === 'string') {
        rows.push(parsed as HostExecReceipt);
      }
    } catch { /* skip partial line */ }
  }
  return rows;
}
