import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { valid } from 'semver';
import feedPolicy from '../../graphs/policies/desktop-update-feed.yaml';
import rolloutPolicyConfig from '../../graphs/policies/office-elanous-rollout.yaml';
import { verifiedFeedPointer, type FeedFetch } from '../platform/desktop-update-verify.js';
import {
  computeArtifactDigests,
  parseElectronUpdaterFeed,
  verifyFeedArtifact,
  type SignatureVerificationResult,
} from '../platform/desktop-update-verify.js';
import { isWindowsFullPath, judgeInstallVerify } from '../platform/win-install-verify.js';
import { spawnWindowsPowerShell } from '../platform/win-powershell-child.cjs';

const execFileAsync = promisify(execFile);

export interface RolloutTarget {
  readonly id: string;
  readonly host: string;
}

export type RolloutTransport = 'kerberos' | 'https';
export type RolloutTargetStatus = 'succeeded' | 'unreachable' | 'failed';
export type RolloutTargetStage = 'feed' | 'verify' | 'connect' | 'stage' | 'install' | 'complete';

export interface RolloutTargetResult {
  readonly id: string;
  readonly host: string;
  readonly status: RolloutTargetStatus;
  readonly stage: RolloutTargetStage;
  readonly reason: string;
  readonly exitCode: number | null;
  readonly verifiedBeforeExecution: boolean;
  readonly version?: string;
}

export interface RolloutCounts {
  readonly total: number;
  readonly succeeded: number;
  readonly unreachable: number;
  readonly failed: number;
}

export interface RolloutReport {
  readonly runId: string;
  readonly status: 'succeeded' | 'partial' | 'failed' | 'rejected';
  readonly feedUrl: string;
  readonly signatureVerified: boolean;
  readonly version?: string;
  readonly installerName?: string;
  readonly sha256?: string;
  readonly sha512?: string;
  readonly publisher?: string;
  readonly targets: readonly RolloutTargetResult[];
  readonly counts: RolloutCounts;
  readonly reason?: string;
  readonly startedAt: string;
  readonly finishedAt: string;
}

export interface RolloutPolicy {
  readonly throttleLimitDefault: number;
  readonly throttleLimitMax: number;
  readonly maxTargets: number;
  readonly operationTimeoutMs: number;
  readonly maxInstallerBytes: number;
}

export type PowerShellExec = (file: string, args: string[], env: NodeJS.ProcessEnv) => Promise<string> | string;

export type InstallerSignatureVerifier = (
  installerPath: string,
  expectedPublisher: string,
) => Promise<SignatureVerificationResult> | SignatureVerificationResult;

export interface DeployElanousRolloutOptions {
  readonly targets: readonly (string | RolloutTarget)[];
  readonly stagingDir: string;
  readonly feedBaseUrl?: string;
  readonly expectedPublisher?: string;
  readonly trustedKeys?: Parameters<typeof verifiedFeedPointer>[1];
  readonly transport?: RolloutTransport;
  readonly configurationName?: string;
  readonly throttleLimit?: number;
  readonly port?: number;
  readonly operationTimeoutMs?: number;
  readonly keepStagedInstaller?: boolean;
  readonly signal?: AbortSignal;
  readonly now?: () => Date;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly fetch?: FeedFetch;
  readonly verifySignature?: InstallerSignatureVerifier;
  readonly runPowerShell?: PowerShellExec;
  readonly verifyScriptPath?: string;
  readonly verifyModulePath?: string;
  readonly fanoutScriptPath?: string;
}

interface FeedWin32Row {
  readonly app?: unknown;
  readonly version?: unknown;
  readonly signature?: unknown;
  readonly timestamped?: unknown;
  readonly sha256?: unknown;
  readonly publisherName?: unknown;
  readonly url?: unknown;
}

export type ResolvedInstallerResult =
  | {
      readonly ok: true;
      readonly feedUrl: string;
      readonly installerPath: string;
      readonly installerName: string;
      readonly version: string;
      readonly sha256: string;
      readonly sha512: string;
      readonly publisher: string;
    }
  | {
      readonly ok: false;
      readonly feedUrl: string;
      readonly stage: 'feed' | 'verify';
      readonly reason: string;
    };

const SAFE_ID_RE = /^[A-Za-z0-9._:-]{1,128}$/;
const SAFE_HOST_RE = /^(?:[A-Za-z0-9](?:[A-Za-z0-9.-]{0,251}[A-Za-z0-9])?|\[[0-9A-Fa-f:]+\])$/;
const SAFE_CONFIG_NAME_RE = /^[A-Za-z0-9._-]{1,128}$/;
const SHA256_RE = /^[a-f0-9]{64}$/i;
const DEFAULT_FANOUT_SCRIPT = fileURLToPath(new URL('./win-rollout-fanout.ps1', import.meta.url));
const DEFAULT_VERIFY_SCRIPT = fileURLToPath(new URL('../../apps/desktop/build/verify-windows-installer.ps1', import.meta.url));

function clampInt(value: unknown, min: number, max: number, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`Invalid rollout policy: ${label}`);
  return Math.trunc(Math.min(max, Math.max(min, value)));
}

export function loadRolloutPolicy(): RolloutPolicy {
  const raw = rolloutPolicyConfig as Record<string, unknown>;
  const throttleLimitMax = clampInt(raw.throttle_limit_max, 1, 256, 'throttle_limit_max');
  const throttleLimitDefault = clampInt(raw.throttle_limit_default, 1, throttleLimitMax, 'throttle_limit_default');
  return {
    throttleLimitDefault,
    throttleLimitMax,
    maxTargets: clampInt(raw.max_targets, 1, 10_000, 'max_targets'),
    operationTimeoutMs: clampInt(raw.operation_timeout_ms, 1000, 1_800_000, 'operation_timeout_ms'),
    maxInstallerBytes: clampInt(raw.max_installer_bytes, 1, 2_147_483_648, 'max_installer_bytes'),
  };
}

function normalizeFeedBase(feedBaseUrl?: string): URL {
  const raw = (feedBaseUrl ?? feedPolicy.public_feed_base).trim();
  const base = raw.endsWith('/') ? raw : `${raw}/`;
  const url = new URL(base);
  const loopback = url.hostname === '127.0.0.1' || url.hostname === 'localhost' || url.hostname === '[::1]';
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) {
    throw new Error('Official update feed must use https:// (or loopback http:// in test)');
  }
  return url;
}

export function normalizeRolloutTargets(rawTargets: readonly (string | RolloutTarget)[], maxTargets = loadRolloutPolicy().maxTargets): RolloutTarget[] {
  if (!Array.isArray(rawTargets) || rawTargets.length === 0) throw new Error('At least one target Windows PC is required');
  if (rawTargets.length > maxTargets) throw new Error(`Target count ${rawTargets.length} exceeds policy max_targets (${maxTargets})`);
  const ids = new Set<string>();
  const hosts = new Set<string>();
  return rawTargets.map((entry) => {
    const target = typeof entry === 'string' ? { id: entry, host: entry } : entry;
    const id = target?.id?.trim() ?? '';
    const host = target?.host?.trim() ?? '';
    if (!SAFE_ID_RE.test(id)) throw new Error(`Invalid target id: ${id || '<empty>'}`);
    if (!SAFE_HOST_RE.test(host)) throw new Error(`Invalid target host: ${host || '<empty>'}`);
    const hostKey = host.toLowerCase();
    if (ids.has(id)) throw new Error(`Duplicate target id: ${id}`);
    if (hosts.has(hostKey)) throw new Error(`Duplicate target host: ${host}`);
    ids.add(id);
    hosts.add(hostKey);
    return { id, host };
  });
}

function assertCleanPath(value: string, label: string, enforceWindowsFullPath: boolean): void {
  if (!value || /[\0\r\n]/.test(value)) throw new Error(`Invalid ${label} path`);
  if (enforceWindowsFullPath && !isWindowsFullPath(value)) throw new Error(`${label} must be a full Windows path`);
}

export interface RolloutRemoteArgsInput {
  readonly fanoutScriptPath: string;
  readonly installerPath: string;
  readonly expectedSha256: string;
  readonly expectedPublisher: string;
  readonly expectedVersion: string;
  readonly transport: RolloutTransport;
  readonly configurationName?: string;
  readonly throttleLimit: number;
  readonly port?: number;
  readonly operationTimeoutMs: number;
}

/** Build PowerShell remoting argv for the shared PowerShell child (RemoteSigned preserves signature checks). */
export function buildRolloutRemoteArgs(input: RolloutRemoteArgsInput, enforceWindowsFullPath = process.platform === 'win32'): string[] {
  assertCleanPath(input.fanoutScriptPath, 'fanoutScriptPath', enforceWindowsFullPath);
  assertCleanPath(input.installerPath, 'installerPath', enforceWindowsFullPath);
  if (!SHA256_RE.test(input.expectedSha256)) throw new Error('Invalid expectedSha256');
  if (!input.expectedPublisher.trim() || /[\0\r\n]/.test(input.expectedPublisher)) throw new Error('Invalid expectedPublisher');
  if (!valid(input.expectedVersion.trim())) throw new Error('Invalid expectedVersion');
  if (input.configurationName !== undefined && input.configurationName !== '' && !SAFE_CONFIG_NAME_RE.test(input.configurationName)) {
    throw new Error('Invalid PowerShell JEA configurationName');
  }
  const args = [
    '-NoProfile',
    '-NonInteractive',
    '-ExecutionPolicy',
    'RemoteSigned',
    '-File',
    input.fanoutScriptPath,
    '-InstallerPath',
    input.installerPath,
    '-ExpectedSha256',
    input.expectedSha256.toUpperCase(),
    '-ExpectedPublisher',
    input.expectedPublisher,
    '-ExpectedVersion',
    input.expectedVersion.trim(),
    '-Transport',
    input.transport,
    '-ThrottleLimit',
    String(Math.trunc(input.throttleLimit)),
    '-OperationTimeoutMs',
    String(Math.trunc(input.operationTimeoutMs)),
  ];
  if (input.configurationName) args.push('-ConfigurationName', input.configurationName);
  if (input.port !== undefined) {
    if (!Number.isInteger(input.port) || input.port < 1 || input.port > 65535) throw new Error('Invalid WinRM port');
    args.push('-Port', String(input.port));
  }
  return args;
}

const VALID_STAGES = new Set<RolloutTargetStage>(['feed', 'verify', 'connect', 'stage', 'install', 'complete']);

/** Parse per-target NDJSON completion lines from the sub-captain PowerShell remoting script. Fail-closed on missing/forged rows. */
export function parseRemoteTargetReports(
  rawStdout: string,
  targets: readonly RolloutTarget[],
  expectedVersion: string,
  missingFallback: { readonly stage: RolloutTargetStage; readonly reason: string } = {
    stage: 'install',
    reason: 'missing-target-report',
  },
): RolloutTargetResult[] {
  const byId = new Map<string, RolloutTargetResult>();
  const requested = new Map(targets.map((t) => [t.id, t]));
  for (const line of rawStdout.split(/\r?\n/u)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      continue;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue;
    const row = parsed as Record<string, unknown>;
    const targetId = typeof row.targetId === 'string' ? row.targetId : '';
    const expected = requested.get(targetId);
    if (!expected || byId.has(targetId)) continue;
    if (typeof row.host !== 'string' || row.host.toLowerCase() !== expected.host.toLowerCase()) continue;
    const status = row.status;
    if (status !== 'succeeded' && status !== 'unreachable' && status !== 'failed') continue;
    const verified = row.verifiedBeforeExecution === true;
    const stage: RolloutTargetStage = typeof row.stage === 'string' && VALID_STAGES.has(row.stage as RolloutTargetStage)
      ? (row.stage as RolloutTargetStage)
      : status === 'unreachable' ? 'connect' : status === 'succeeded' ? 'complete' : 'install';
    const exitCode = typeof row.exitCode === 'number' && Number.isInteger(row.exitCode) ? row.exitCode : null;
    if (status === 'succeeded' && !verified) {
      byId.set(targetId, {
        id: expected.id,
        host: expected.host,
        status: 'failed',
        stage: 'verify',
        reason: 'signature-not-verified',
        exitCode,
        verifiedBeforeExecution: false,
      });
      continue;
    }
    byId.set(targetId, {
      id: expected.id,
      host: expected.host,
      status,
      stage,
      reason: typeof row.reason === 'string' && row.reason.trim() ? row.reason.trim() : status,
      exitCode,
      verifiedBeforeExecution: verified,
      ...(status === 'succeeded' ? { version: typeof row.version === 'string' && row.version ? row.version : expectedVersion } : {}),
    });
  }

  return targets.map((t) => byId.get(t.id) ?? {
    id: t.id,
    host: t.host,
    status: 'failed',
    stage: missingFallback.stage,
    reason: missingFallback.reason,
    exitCode: null,
    verifiedBeforeExecution: false,
  });
}

async function defaultRunPowerShell(file: string, args: string[], env: NodeJS.ProcessEnv, timeoutMs: number): Promise<string> {
  const { stdout } = await execFileAsync(file, args, { env, windowsHide: true, timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024 });
  return String(stdout ?? '');
}

async function defaultVerifyInstallerSignature(
  installerPath: string,
  expectedPublisher: string,
  opts: {
    readonly env?: Readonly<Record<string, string | undefined>>;
    readonly verifyScriptPath?: string;
    readonly verifyModulePath?: string;
    readonly runPowerShell?: PowerShellExec;
    readonly timeoutMs: number;
  },
): Promise<SignatureVerificationResult> {
  if (process.platform !== 'win32' && !opts.runPowerShell) {
    return { valid: false, reason: 'authenticode-verifier-unavailable' };
  }
  const script = opts.verifyScriptPath ?? DEFAULT_VERIFY_SCRIPT;
  const run = opts.runPowerShell ?? ((file, args, env) => defaultRunPowerShell(file, args, env, opts.timeoutMs));
  const args = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'RemoteSigned', '-File', script,
    '-Installer', installerPath, '-Publisher', expectedPublisher];
  if (opts.verifyModulePath) args.push('-VerifyModule', opts.verifyModulePath);

  let raw: string;
  try {
    raw = await spawnWindowsPowerShell(run, args, opts.env ?? process.env);
  } catch {
    return { valid: false, reason: 'authenticode-check-failed' };
  }

  if (opts.verifyModulePath) {
    const verdict = judgeInstallVerify(raw, expectedPublisher, {}, { uninstall: false, manifest: false });
    return verdict.ok
      ? { valid: true, publisher: expectedPublisher, timestamped: true }
      : { valid: false, reason: verdict.reasons.join(',') || 'authenticode-invalid' };
  }

  try {
    const parsed = JSON.parse(raw.trim()) as { signature?: unknown; timestamped?: unknown };
    if (parsed.signature === 'valid' && parsed.timestamped === true) {
      return { valid: true, publisher: expectedPublisher, timestamped: true };
    }
    return { valid: false, reason: typeof parsed.signature === 'string' ? parsed.signature : 'authenticode-invalid' };
  } catch {
    return { valid: false, reason: 'authenticode-parse-failed' };
  }
}

/**
 * Fetch the signed official update feed pointer + Windows `latest.yml` + installer binary,
 * verify feed signature, SHA-512/SHA-256 digests, and Authenticode signature before execution.
 */
export async function resolveOfficialWindowsInstaller(opts: {
  readonly stagingDir: string;
  readonly feedBaseUrl?: string;
  readonly expectedPublisher?: string;
  readonly trustedKeys?: Parameters<typeof verifiedFeedPointer>[1];
  readonly signal?: AbortSignal;
  readonly fetch?: FeedFetch;
  readonly verifySignature?: InstallerSignatureVerifier;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly verifyScriptPath?: string;
  readonly verifyModulePath?: string;
  readonly runPowerShell?: PowerShellExec;
  readonly downloadTimeoutMs?: number;
}): Promise<ResolvedInstallerResult> {
  const policy = loadRolloutPolicy();
  const baseUrl = normalizeFeedBase(opts.feedBaseUrl);
  const pointerUrl = new URL('pointer.json', baseUrl).href;
  const get = opts.fetch ?? fetch;
  const metaTimeout = Math.max(1, Math.min(feedPolicy.client_check_timeout_ms, feedPolicy.verify.request_timeout_ms));
  const downloadTimeout = Math.max(1, opts.downloadTimeoutMs ?? feedPolicy.verify.timeout_ms);

  const signalFor = (ms: number) => {
    const timeoutSignal = AbortSignal.timeout(ms);
    return opts.signal ? AbortSignal.any([opts.signal, timeoutSignal]) : timeoutSignal;
  };

  let rawPointer: unknown;
  try {
    const resp = await get(pointerUrl, { redirect: 'error', signal: signalFor(metaTimeout) });
    if (!resp.ok) return { ok: false, feedUrl: pointerUrl, stage: 'feed', reason: `feed-pointer-http-${resp.status}` };
    rawPointer = await resp.json();
  } catch {
    return { ok: false, feedUrl: pointerUrl, stage: 'feed', reason: 'feed-pointer-unreachable' };
  }

  let pointer: { channels?: { stable?: { win32?: FeedWin32Row } } };
  try {
    pointer = verifiedFeedPointer(rawPointer, opts.trustedKeys) as typeof pointer;
  } catch {
    return { ok: false, feedUrl: pointerUrl, stage: 'verify', reason: 'untrusted-feed-pointer' };
  }

  const row = pointer.channels?.stable?.win32;
  const stableFolderUrl = new URL(feedPolicy.windows_stable_path, baseUrl).href;
  if (!row || (row.app !== undefined && row.app !== 'elanous') || typeof row.version !== 'string' || !valid(row.version)
    || row.signature !== 'valid' || row.timestamped !== true || typeof row.sha256 !== 'string' || !SHA256_RE.test(row.sha256)
    || typeof row.publisherName !== 'string' || !row.publisherName.trim() || typeof row.url !== 'string') {
    return { ok: false, feedUrl: pointerUrl, stage: 'feed', reason: 'windows-feed-row-invalid' };
  }
  const publisher = row.publisherName.trim();
  if (opts.expectedPublisher && publisher !== opts.expectedPublisher) {
    return { ok: false, feedUrl: pointerUrl, stage: 'verify', reason: 'publisher-mismatch' };
  }
  if (!row.url.startsWith(stableFolderUrl) || row.url.includes('..') || !row.url.toLowerCase().endsWith('.exe')) {
    return { ok: false, feedUrl: pointerUrl, stage: 'feed', reason: 'installer-url-invalid' };
  }

  const manifestUrl = new URL(feedPolicy.windows_stable_path + feedPolicy.windows_manifest, baseUrl).href;
  let feedYamlText: string;
  try {
    const resp = await get(manifestUrl, { redirect: 'error', signal: signalFor(metaTimeout) });
    if (!resp.ok) return { ok: false, feedUrl: manifestUrl, stage: 'feed', reason: `windows-manifest-http-${resp.status}` };
    feedYamlText = await resp.text();
  } catch {
    return { ok: false, feedUrl: manifestUrl, stage: 'feed', reason: 'windows-manifest-unreachable' };
  }

  const feed = parseElectronUpdaterFeed(feedYamlText);
  if (!feed || feed.version !== row.version || /[/\\]/.test(feed.path) || feed.path.includes('..') || !feed.path.toLowerCase().endsWith('.exe')) {
    return { ok: false, feedUrl: manifestUrl, stage: 'feed', reason: 'windows-manifest-invalid' };
  }
  if (new URL(feedPolicy.windows_stable_path + feed.path, baseUrl).href !== row.url) {
    return { ok: false, feedUrl: manifestUrl, stage: 'feed', reason: 'installer-url-mismatch' };
  }

  let bytes: Uint8Array;
  try {
    const resp = await get(row.url, { redirect: 'error', signal: signalFor(downloadTimeout) });
    if (!resp.ok) return { ok: false, feedUrl: row.url, stage: 'feed', reason: `installer-download-http-${resp.status}` };
    bytes = new Uint8Array(await resp.arrayBuffer());
  } catch {
    return { ok: false, feedUrl: row.url, stage: 'feed', reason: 'installer-download-failed' };
  }
  if (bytes.byteLength === 0 || bytes.byteLength > policy.maxInstallerBytes) {
    return { ok: false, feedUrl: row.url, stage: 'feed', reason: 'installer-size-invalid' };
  }

  mkdirSync(opts.stagingDir, { recursive: true });
  const runStageDir = mkdtempSync(join(opts.stagingDir, 'rollout-'));
  const installerName = basename(feed.path);
  const stagedPath = join(runStageDir, installerName);
  try {
    // ps1-encoding: not-ps1 downloaded Windows installer executable
    writeFileSync(stagedPath, bytes);

    const expectedSize = feed.files[0]?.size;
    const sha512Ok = expectedSize !== undefined && await verifyFeedArtifact(stagedPath, feed.sha512, expectedSize);
    const digests = computeArtifactDigests(stagedPath);
    if (!sha512Ok || digests.sha256Hex.toLowerCase() !== row.sha256.toLowerCase()) {
      rmSync(runStageDir, { recursive: true, force: true });
      return { ok: false, feedUrl: row.url, stage: 'verify', reason: 'hash-mismatch' };
    }

    const sig = opts.verifySignature
      ? await opts.verifySignature(stagedPath, publisher)
      : await defaultVerifyInstallerSignature(stagedPath, publisher, {
          env: opts.env,
          verifyScriptPath: opts.verifyScriptPath,
          verifyModulePath: opts.verifyModulePath,
          runPowerShell: opts.runPowerShell,
          timeoutMs: policy.operationTimeoutMs,
        });

    if (!sig.valid || sig.timestamped !== true || (sig.publisher && sig.publisher !== publisher)) {
      rmSync(runStageDir, { recursive: true, force: true });
      return { ok: false, feedUrl: row.url, stage: 'verify', reason: 'signature-invalid' };
    }

    return {
      ok: true,
      feedUrl: row.url,
      installerPath: stagedPath,
      installerName,
      version: feed.version,
      sha256: digests.sha256Hex,
      sha512: digests.sha512Base64,
      publisher,
    };
  } catch (err) {
    rmSync(runStageDir, { recursive: true, force: true });
    throw err;
  }
}

/** Compute overall PowerShell process timeout budget across sequential per-batch connect/copy and parallel install. */
export function computeRolloutProcessTimeoutMs(
  targetCount: number,
  throttleLimit: number,
  operationTimeoutMs: number,
): number {
  const safeTargets = Math.max(1, Math.trunc(targetCount));
  const safeThrottle = Math.max(1, Math.trunc(throttleLimit));
  const safeOp = Math.max(1000, Math.trunc(operationTimeoutMs));
  const batches = Math.ceil(safeTargets / safeThrottle);
  return Math.min(2_147_483_647, Math.max(safeOp, (safeTargets * 2 + batches) * safeOp));
}

function extractExecStdout(err: unknown): string {
  if (!err || typeof err !== 'object') return '';
  const stdout = (err as { stdout?: unknown }).stdout;
  if (typeof stdout === 'string') return stdout;
  if (Buffer.isBuffer(stdout)) return stdout.toString('utf8');
  return '';
}

function summarizeCounts(targets: readonly RolloutTargetResult[]): RolloutCounts {
  let succeeded = 0;
  let unreachable = 0;
  let failed = 0;
  for (const t of targets) {
    if (t.status === 'succeeded') succeeded++;
    else if (t.status === 'unreachable') unreachable++;
    else failed++;
  }
  return { total: targets.length, succeeded, unreachable, failed };
}

/**
 * Windows sub-captain office rollout: resolve and verify the signed Elanous desktop installer
 * from the official update feed, then push and install across N target Windows PCs via PowerShell remoting.
 */
export async function deployElanousRollout(options: DeployElanousRolloutOptions): Promise<RolloutReport> {
  if (options.signal?.aborted) throw new Error('Rollout aborted before start');
  const policy = loadRolloutPolicy();
  const targets = normalizeRolloutTargets(options.targets, policy.maxTargets);
  const transport: RolloutTransport = options.transport ?? 'kerberos';
  if (transport !== 'kerberos' && transport !== 'https') throw new Error(`Unsupported WinRM transport: ${String(transport)}`);
  const throttleLimit = clampInt(
    options.throttleLimit ?? policy.throttleLimitDefault,
    1,
    policy.throttleLimitMax,
    'throttleLimit',
  );
  const operationTimeoutMs = clampInt(
    options.operationTimeoutMs ?? policy.operationTimeoutMs,
    1000,
    1_800_000,
    'operationTimeoutMs',
  );
  const now = options.now ?? (() => new Date());
  const runId = randomUUID();
  const startedAt = now().toISOString();

  const resolved = await resolveOfficialWindowsInstaller({
    stagingDir: options.stagingDir,
    feedBaseUrl: options.feedBaseUrl,
    expectedPublisher: options.expectedPublisher,
    trustedKeys: options.trustedKeys,
    signal: options.signal,
    fetch: options.fetch,
    verifySignature: options.verifySignature,
    env: options.env,
    verifyScriptPath: options.verifyScriptPath,
    verifyModulePath: options.verifyModulePath,
    runPowerShell: options.runPowerShell,
  });

  if (!resolved.ok) {
    const abortedTargets: RolloutTargetResult[] = targets.map((t) => ({
      id: t.id,
      host: t.host,
      status: 'failed',
      stage: resolved.stage,
      reason: `aborted-before-execution:${resolved.reason}`,
      exitCode: null,
      verifiedBeforeExecution: false,
    }));
    return {
      runId,
      status: 'rejected',
      feedUrl: resolved.feedUrl,
      signatureVerified: false,
      targets: abortedTargets,
      counts: summarizeCounts(abortedTargets),
      reason: resolved.reason,
      startedAt,
      finishedAt: now().toISOString(),
    };
  }

  let results: RolloutTargetResult[];
  let remotingReason: string | undefined;
  try {
    if (options.signal?.aborted) {
      remotingReason = 'rollout-aborted';
      results = targets.map((t) => ({
        id: t.id,
        host: t.host,
        status: 'failed',
        stage: 'connect',
        reason: 'rollout-aborted',
        exitCode: null,
        verifiedBeforeExecution: false,
      }));
    } else {
      const args = buildRolloutRemoteArgs({
        fanoutScriptPath: options.fanoutScriptPath ?? DEFAULT_FANOUT_SCRIPT,
        installerPath: resolved.installerPath,
        expectedSha256: resolved.sha256,
        expectedPublisher: resolved.publisher,
        expectedVersion: resolved.version,
        transport,
        configurationName: options.configurationName,
        throttleLimit,
        port: options.port,
        operationTimeoutMs,
      });
      const psEnv: Record<string, string | undefined> = {
        ...(options.env ?? process.env),
        ELANOUS_ROLLOUT_TARGETS: JSON.stringify(targets),
      };
      const processTimeoutMs = computeRolloutProcessTimeoutMs(targets.length, throttleLimit, operationTimeoutMs);
      const run = options.runPowerShell ?? ((file, psArgs, env) => defaultRunPowerShell(file, psArgs, env, processTimeoutMs));
      try {
        const stdout = await spawnWindowsPowerShell(run, args, psEnv);
        results = parseRemoteTargetReports(stdout, targets, resolved.version);
      } catch (err) {
        remotingReason = 'remoting-process-failed';
        const partialStdout = extractExecStdout(err);
        results = partialStdout.trim()
          ? parseRemoteTargetReports(partialStdout, targets, resolved.version, {
              stage: 'connect',
              reason: 'remoting-process-failed',
            })
          : targets.map((t) => ({
              id: t.id,
              host: t.host,
              status: 'failed',
              stage: 'connect',
              reason: 'remoting-process-failed',
              exitCode: null,
              verifiedBeforeExecution: false,
            }));
      }
    }
  } finally {
    if (!options.keepStagedInstaller) {
      rmSync(dirname(resolved.installerPath), { recursive: true, force: true });
    }
  }

  const counts = summarizeCounts(results);
  const status = counts.succeeded === counts.total ? 'succeeded' : counts.succeeded > 0 ? 'partial' : 'failed';
  return {
    runId,
    status,
    feedUrl: resolved.feedUrl,
    signatureVerified: true,
    version: resolved.version,
    installerName: resolved.installerName,
    sha256: resolved.sha256,
    sha512: resolved.sha512,
    publisher: resolved.publisher,
    targets: results,
    counts,
    ...(remotingReason ? { reason: remotingReason } : {}),
    startedAt,
    finishedAt: now().toISOString(),
  };
}
