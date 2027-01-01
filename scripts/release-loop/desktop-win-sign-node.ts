#!/usr/bin/env bun
// DESKTOP-WIN-SIGN-RAIL: release graph node that signs the Windows installer on a world-ledger host,
// streams secrets ONLY from `eln secret env` stdout -> base64 lines -> ssh stdin (0 argv/file/log values),
// supports DPAPI-less SSH via win-sign-logon-child.ps1, verifies Authenticode+timestamp+SHA-256,
// stages signed assets separately for crown approval gating, and skips Windows on failure.
// An unsigned installer never reaches a release asset or a feed: the last signed version stays live (DESKTOP-WIN-SIGN-LEASE-WAIT).
//
// 세 얼굴:
// - 관측: 호스트 선택(role 태그)·preflight(dpapi)·windows.installer.verified·마스크된 요약·fallback 사유 원장.
// - 판단 근거: desktop-release-assets.yaml windows_sign 정책(클램프) ⊕ 세계 원장 active/ready 호스트 ⊕ 서명 검증 영수 ⊕ 대표 승인 결과.
// - 수복과 인계: 호스트 없음 → Windows VM 임대·회수. 임대 거절·시간 초과 → 이름 붙은 실패(outcome fail · 재개 가능 · 무서명 산출물 0). 비밀 실패·서명/검증 실패 시 unverified 산출물 삭제 + 원격 정리 + skip_windows(발행 비차단) · 공개 업로드는 approve-win-signed-upload 승인 뒤만.
import { leasePolicy, SigningLeaseError, withSigningLease, type LeaseWait } from './desktop-sign-lease.js';
import { randomUUID } from 'node:crypto';
import { loadavg } from 'node:os';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { readGraphFile } from '../../src/graph-v2/graph-document.js';
import { resourceFacts } from '../../src/kit/resource-facts/facts.js';
import { hostsByTag } from '../../src/kit/resource-facts/route.js';
import type { ResourceFacts } from '../../src/kit/resource-facts/types.js';
import { desktopDigest, desktopReleaseManifest, desktopReleasePolicy } from './desktop-build-node.js';
import { installerNameRefusal } from '../../src/kit/win-ps/installer-name.js';
import { withMacHelperNoticeLine, withMacNoticeLine } from './desktop-mac-sign.js';
import { psQuote } from '../../src/platform/ps-quote.js';
import { errorResult, finishNode, nodeOutput, readGraphContext, type CommandResult, type GraphContext, type NodeOutcome, type NodeVerdict } from './node-verdict.js';

export interface WindowsSignPolicy {
  readonly host_role: string;
  readonly secret_names: readonly string[];
  readonly remote_root: string;
  readonly signed_assets_dir: string;
  readonly archive_name: string;
  readonly preflight_script: string;
  readonly logon_child_script: string;
  readonly build_timeout_ms: number;
  readonly build_timeout_min_ms: number;
  readonly build_timeout_max_ms: number;
  readonly command_timeout_ms: number;
  readonly command_timeout_min_ms: number;
  readonly command_timeout_max_ms: number;
  readonly transfer_timeout_ms: number;
  readonly transfer_timeout_min_ms: number;
  readonly transfer_timeout_max_ms: number;
  readonly temp_password_length: number;
  readonly temp_password_min_length: number;
  readonly temp_password_max_length: number;
  readonly ssh_connect_timeout_sec: number;
  readonly ssh_connect_timeout_min_sec: number;
  readonly ssh_connect_timeout_max_sec: number;
  /** A connection silent for alive_interval_sec × alive_count is dead: ssh ends instead of waiting for the build timeout. */
  readonly ssh_alive_interval_sec: number;
  readonly ssh_alive_count: number;
  /** After a lost connection: ask the host again this often whether the build has ended. */
  readonly resume_poll_ms: number;
  readonly logon_child_requires_disposable: boolean;
  readonly disposable_host_tag: string;
  readonly child_max_output_bytes: number;
  readonly child_max_output_min_bytes: number;
  readonly child_max_output_max_bytes: number;
  readonly pipe_drain_timeout_ms: number;
  readonly pipe_drain_timeout_min_ms: number;
  readonly pipe_drain_timeout_max_ms: number;
  readonly on_failure: 'skip_windows';
  readonly notice_signed: string;
}

export type WinSignCommandRunner = (
  command: string,
  args: string[],
  cwd?: string,
  timeoutMs?: number,
  input?: string,
  maxOutputBytes?: number,
) => CommandResult;

export interface DesktopAssetDigest {
  readonly name: string;
  readonly sha256: string;
}

export interface InstallerVerificationEvidence {
  readonly signature: 'valid';
  readonly timestamped: true;
  readonly publisherCn?: string;
  readonly skippedResourceSigners?: readonly string[];
  readonly sha256: string;
}

export interface WinSignPreflightReport {
  readonly dpapi: boolean;
  readonly logonType?: string;
  readonly next?: string;
}

export interface LogonChildCleanupReport {
  readonly status: 'ok' | 'failed';
  readonly reason?: string;
}

export interface LogonChildOrphanSweepReport {
  readonly found: number;
  readonly removed: number;
  readonly failed: number;
}

export interface DesktopWinSignResult {
  readonly outcome: NodeOutcome;
  readonly verdict: NodeVerdict;
  readonly version: string;
  readonly commit: string;
  readonly signed: boolean;
  readonly signing: 'mac-ad-hoc/windows-signed' | 'mac-ad-hoc/windows-unsigned';
  readonly hostRole: string;
  readonly host: string | null;
  readonly dpapiMode?: 'direct' | 'logon-child';
  readonly preflight?: WinSignPreflightReport;
  readonly assetsDir: string;
  readonly unsignedAssetsDir: string;
  readonly assets: readonly DesktopAssetDigest[];
  readonly unsignedAssets: readonly DesktopAssetDigest[];
  readonly verification?: InstallerVerificationEvidence;
  readonly fallback?: 'skip_windows';
  readonly fallbackReason?: string;
  readonly warning?: boolean;
  readonly cleanup?: LogonChildCleanupReport;
  readonly orphanSweep?: LogonChildOrphanSweepReport;
  readonly serviceStart?: { readonly ok: boolean; readonly detail?: string };
  readonly warnings?: readonly string[];
  readonly remoteCleaned: boolean;
  readonly summary: string;
}

export interface DesktopWinSignDeps {
  readonly run?: WinSignCommandRunner;
  readonly facts?: ResourceFacts;
  readonly policy?: WindowsSignPolicy;
  readonly repoRoot?: string;
  readonly elnBin?: string;
  readonly leaseWait?: LeaseWait;
  /** Start the lease reconciler; injectable so simulations can hold startup pending. */
  readonly startLeaseTick?: () => Promise<void>;
  /** Wait between two questions to the host after a lost connection. */
  readonly resumeSleep?: (ms: number) => Promise<void>;
}

export interface DesktopUploadPlan {
  readonly signed: boolean;
  readonly assetsDir: string;
  readonly assets: readonly DesktopAssetDigest[];
  readonly reason: string;
}

const ENV_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const SAFE_ASSET_RE = /^[\w.+-]+$/;
const SIGNED_WINDOWS_BUILDER_RE = /(?:^|\/)windows-signed$/;

/** The build step names its unsigned installer `….exe.unsigned`. A receipt of an earlier cut says `….exe`. */
const UNSIGNED_EXE = /\.exe(?:\.unsigned)?$/;

export function isSignedWindowsBuilder(signing: unknown): signing is string {
  return typeof signing === 'string' && SIGNED_WINDOWS_BUILDER_RE.test(signing.trim());
}

/** The one rule both release paths use before a Windows installer may be published. */
export function hasVerifiedWindowsSignature(result: { signed?: unknown; signing?: unknown; verification?: unknown; assets?: unknown }): boolean {
  const proof = result.verification as Partial<InstallerVerificationEvidence> | undefined;
  return result.signed === true && isSignedWindowsBuilder(result.signing)
    && proof?.signature === 'valid' && proof.timestamped === true && !!proof.publisherCn && SHA256_HEX_RE.test(proof.sha256 ?? '')
    && Array.isArray(result.assets) && (result.assets as DesktopAssetDigest[]).some(asset =>
      asset.name.endsWith('.exe') && asset.sha256.toLowerCase() === proof.sha256!.toLowerCase());
}
const SHA256_HEX_RE = /^[a-f0-9]{64}$/i;
const AZURE_ENDPOINT_HOST_RE = /[A-Za-z0-9.-]+\.codesigning\.azure\.net/gi;
const TIMEOUT_EXIT_CODE = 124; // not-policy: POSIX/Windows timeout exit status convention
const TIMEOUT_ERR_RE = /ETIMEDOUT|timed out/i;
const LOGON_CHILD_NOT_ALLOWED_EXIT_CODE = 77; // not-policy: win-sign-logon-child.ps1 exit code for disallowed or unprivileged ephemeral account
const LOGON_CHILD_NOT_ALLOWED_RE = /logon-child-not-allowed/i;
const CLEANUP_FAILED_STDERR_RE = /win-sign-logon-child cleanup failed:\s*(.+)/i;

export function capOutputBytes(text: string, maxBytes: number): string {
  if (!text || maxBytes <= 0) return '';
  const buf = Buffer.from(text, 'utf8');
  if (buf.length <= maxBytes) return text;
  return buf.subarray(buf.length - maxBytes).toString('utf8');
}

export function isTimeoutCommandResult(result: CommandResult): boolean {
  return result.status === TIMEOUT_EXIT_CODE || TIMEOUT_ERR_RE.test(result.stderr);
}

export const runWinSignCommand: WinSignCommandRunner = (command, args, cwd, timeoutMs, input, maxOutputBytes) => {
  const capBytes = typeof maxOutputBytes === 'number' && maxOutputBytes > 0
    ? Math.trunc(maxOutputBytes)
    : undefined;
  const res = spawnSync(command, args, {
    cwd,
    timeout: timeoutMs,
    input,
    encoding: 'utf8',
    maxBuffer: capBytes ?? 16 * 1024 * 1024,
  });
  const errCode = (res.error as NodeJS.ErrnoException | undefined)?.code;
  const timedOut = errCode === 'ETIMEDOUT';
  const rawStdout = res.stdout ?? '';
  const rawStderr = res.stderr || (res.error ? String(res.error) : '');
  return {
    status: timedOut ? TIMEOUT_EXIT_CODE : res.status,
    stdout: capBytes ? capOutputBytes(rawStdout, capBytes) : rawStdout,
    stderr: capBytes
      ? capOutputBytes(timedOut && !rawStderr ? 'ETIMEDOUT: command timed out' : rawStderr, capBytes)
      : (timedOut && !rawStderr ? 'ETIMEDOUT: command timed out' : rawStderr),
  };
};

function clampInt(value: number, min: number, max: number): number {
  const safeMin = Math.min(min, max);
  const safeMax = Math.max(min, max);
  const n = Number.isFinite(value) ? Math.trunc(value) : safeMin;
  return Math.min(safeMax, Math.max(safeMin, n));
}

export function clampWindowsSignPolicy(raw: WindowsSignPolicy): WindowsSignPolicy {
  return {
    ...raw,
    build_timeout_ms: clampInt(raw.build_timeout_ms, raw.build_timeout_min_ms, raw.build_timeout_max_ms),
    command_timeout_ms: clampInt(raw.command_timeout_ms, raw.command_timeout_min_ms, raw.command_timeout_max_ms),
    transfer_timeout_ms: clampInt(raw.transfer_timeout_ms, raw.transfer_timeout_min_ms, raw.transfer_timeout_max_ms),
    temp_password_length: clampInt(raw.temp_password_length, raw.temp_password_min_length, raw.temp_password_max_length),
    ssh_connect_timeout_sec: clampInt(raw.ssh_connect_timeout_sec, raw.ssh_connect_timeout_min_sec, raw.ssh_connect_timeout_max_sec),
    child_max_output_bytes: clampInt(raw.child_max_output_bytes, raw.child_max_output_min_bytes, raw.child_max_output_max_bytes),
    pipe_drain_timeout_ms: clampInt(raw.pipe_drain_timeout_ms, raw.pipe_drain_timeout_min_ms, raw.pipe_drain_timeout_max_ms),
  };
}

export function windowsSignPolicy(): WindowsSignPolicy {
  const doc = parseYaml(
    readFileSync(new URL('../../graphs/policies/desktop-release-assets.yaml', import.meta.url), 'utf8'),
  ) as { windows_sign?: WindowsSignPolicy };
  if (!doc?.windows_sign) throw new Error('desktop-release-assets.yaml is missing windows_sign policy');
  const ws = doc.windows_sign;
  if (!ws.host_role?.trim() || !Array.isArray(ws.secret_names) || ws.secret_names.length === 0) {
    throw new Error('windows_sign policy requires host_role and non-empty secret_names');
  }
  for (const name of ws.secret_names) {
    if (typeof name !== 'string' || !ENV_NAME_RE.test(name)) {
      throw new Error(`Invalid secret name in windows_sign policy: ${String(name)}`);
    }
  }
  if (typeof ws.logon_child_requires_disposable !== 'boolean' || !ws.disposable_host_tag?.trim()) {
    throw new Error('windows_sign policy requires logon_child_requires_disposable and disposable_host_tag');
  }
  if (ws.on_failure !== 'skip_windows') {
    throw new Error(`Unsupported windows_sign.on_failure policy: ${String(ws.on_failure)}`);
  }
  for (const key of ['ssh_alive_interval_sec', 'ssh_alive_count', 'resume_poll_ms'] as const) {
    if (!Number.isInteger(ws[key]) || ws[key] <= 0) throw new Error(`windows_sign policy requires a positive ${key}`);
  }
  return clampWindowsSignPolicy(ws);
}

/** Parse shell-quoted `export NAME='...'` lines emitted by `eln secret env --names ...`. */
export function parseSecretEnvExports(
  stdout: string,
  requiredNames: readonly string[],
): Record<string, string> {
  const secrets: Record<string, string> = {};
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const match = /^export\s+([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(line);
    if (!match) throw new Error('Unexpected eln secret env export format');
    const name = match[1]!;
    const rawVal = match[2]!;
    let value: string;
    if (rawVal.startsWith("'") && rawVal.endsWith("'") && rawVal.length >= 2) {
      value = rawVal.slice(1, -1).replace(/'\\''/g, "'");
    } else if (rawVal.startsWith('"') && rawVal.endsWith('"') && rawVal.length >= 2) {
      value = rawVal.slice(1, -1);
    } else {
      value = rawVal;
    }
    if (!value || value.includes('\0')) throw new Error(`Empty or invalid secret value for ${name}`);
    secrets[name] = value;
  }
  const missing = requiredNames.filter((name) => !Object.hasOwn(secrets, name));
  if (missing.length > 0) {
    throw new Error(`Missing required signing secrets: ${missing.join(', ')}`);
  }
  return secrets;
}

/** Convert parsed secrets to `NAME=<base64>` lines for SSH stdin transport only. */
export function encodeSecretsAsBase64Lines(
  secrets: Readonly<Record<string, string>>,
  orderedNames: readonly string[],
): string {
  const lines: string[] = [];
  for (const name of orderedNames) {
    if (!ENV_NAME_RE.test(name)) throw new Error(`Invalid secret name: ${name}`);
    const val = secrets[name];
    if (typeof val !== 'string' || !val) throw new Error(`Missing secret value for ${name}`);
    lines.push(`${name}=${Buffer.from(val, 'utf8').toString('base64')}`);
  }
  return `${lines.join('\n')}\n`;
}

/** Mask all secret values (raw, base64, URL-encoded) and Azure signing endpoint hosts from any text. */
export function maskSensitiveOutput(
  text: string,
  secrets: Readonly<Record<string, string>>,
  extraHosts: readonly string[] = [],
): string {
  if (!text) return '';
  let masked = text;
  const endpointHosts = new Set<string>(extraHosts.filter((h) => h.length > 0));
  const endpointVal = secrets.ELANOUS_WINDOWS_SIGNING_ENDPOINT;
  if (endpointVal) {
    try {
      const parsed = new URL(endpointVal);
      if (parsed.hostname) endpointHosts.add(parsed.hostname);
    } catch { /* ignore malformed URL during redaction */ }
  }
  const sensitiveValues = new Set<string>();
  for (const [key, val] of Object.entries(secrets)) {
    if (!val || key === 'ELANOUS_WINDOWS_SIGNING_ENDPOINT') continue;
    sensitiveValues.add(val);
    sensitiveValues.add(Buffer.from(val, 'utf8').toString('base64'));
    try { sensitiveValues.add(encodeURIComponent(val)); } catch { /* ignore */ }
  }
  // Redact Azure signing endpoint URLs and hostnames first so endpoint markers remain distinct.
  if (endpointVal) {
    masked = masked.split(endpointVal).join('[REDACTED_ENDPOINT]');
    masked = masked.split(Buffer.from(endpointVal, 'utf8').toString('base64')).join('[REDACTED_ENDPOINT]');
    try { masked = masked.split(encodeURIComponent(endpointVal)).join('[REDACTED_ENDPOINT]'); } catch { /* ignore */ }
  }
  masked = masked.replace(AZURE_ENDPOINT_HOST_RE, '[REDACTED_ENDPOINT]');
  for (const host of endpointHosts) {
    masked = masked.split(host).join('[REDACTED_ENDPOINT]');
  }
  // Redact longest secret tokens first to avoid partial matches leaving fragments behind.
  const ordered = [...sensitiveValues].sort((a, b) => b.length - a.length);
  for (const token of ordered) {
    if (token.length > 0) masked = masked.split(token).join('[REDACTED]');
  }
  return masked;
}

/** Select the first active + ready host matching `hostRole` from the world ledger. Never uses host literals. */
export function selectWindowsSigningHost(hostRole: string, facts?: ResourceFacts): string | null {
  const selector = hostRole.includes(':') ? hostRole.trim() : `role:${hostRole.trim()}`;
  const candidates = hostsByTag(selector, { ...(facts ? { facts } : {}) });
  return candidates[0] ?? null;
}

/** Check whether the selected host carries the world-ledger disposable marker tag. */
export function isDisposableSigningHost(
  host: string,
  facts?: ResourceFacts,
  disposableTag = 'disposable',
): boolean {
  const tag = disposableTag.trim();
  if (!tag) return false;
  const resolved = facts ?? resourceFacts({ fresh: true });
  const target = host.slice(host.lastIndexOf('@') + 1).toLowerCase();
  const row = resolved.hosts.find((f) => f.host.toLowerCase() === target);
  if (!row) return false;
  return (row.tags ?? []).some((t) => t === tag || t.endsWith(`:${tag}`));
}

/** Validate a release graph YAML file directly against release-graph.schema.yaml. */
export function validateReleaseGraphAgainstSchema(
  graphPath: string,
  schemaPath: string,
): { readonly ok: boolean; readonly errors: readonly string[] } {
  const errors: string[] = [];
  const graph = readGraphFile(graphPath) as Record<string, unknown>;
  const schema = parseYaml(readFileSync(schemaPath, 'utf8')) as {
    apiVersion?: string;
    graphId?: string;
    requiredGraphFields?: string[];
    nodeKinds?: string[];
    edgeTriggers?: string[];
    terminalStates?: string[];
    recipePrefixes?: string[];
  };

  if (schema.apiVersion !== 'elanous.dev/release-graph-schema/v1') {
    errors.push(`unexpected schema apiVersion: ${String(schema.apiVersion)}`);
  }
  for (const field of schema.requiredGraphFields ?? []) {
    if (!Object.hasOwn(graph, field)) errors.push(`missing required graph field: ${field}`);
  }
  if (graph.graph_id !== schema.graphId) {
    errors.push(`graph_id mismatch: expected ${String(schema.graphId)}, got ${String(graph.graph_id)}`);
  }

  const nodeIds = new Set<string>();
  const nodes = Array.isArray(graph.nodes)
    ? (graph.nodes as Array<{ node_id?: string; kind?: string; recipe?: string }>)
    : [];
  for (const node of nodes) {
    if (!node.node_id || nodeIds.has(node.node_id)) {
      errors.push(`invalid or duplicate node_id: ${String(node.node_id)}`);
    } else {
      nodeIds.add(node.node_id);
    }
    if (!node.kind || !(schema.nodeKinds ?? []).includes(node.kind)) {
      errors.push(`invalid node kind on ${String(node.node_id)}: ${String(node.kind)}`);
    }
    const recipe = node.recipe ?? 'none';
    if (recipe !== 'none') {
      const sep = recipe.indexOf(':');
      const prefix = sep > 0 ? recipe.slice(0, sep) : '';
      const suffix = sep > 0 ? recipe.slice(sep + 1) : '';
      if (!(schema.recipePrefixes ?? []).includes(prefix) || !suffix) {
        errors.push(`invalid recipe on ${String(node.node_id)}: ${recipe}`);
      }
    }
  }
  if (typeof graph.entry_node !== 'string' || !nodeIds.has(graph.entry_node)) {
    errors.push(`invalid entry_node: ${String(graph.entry_node)}`);
  }
  const terminals = Array.isArray(graph.terminal_nodes) ? (graph.terminal_nodes as string[]) : [];
  if (JSON.stringify([...terminals].sort()) !== JSON.stringify([...(schema.terminalStates ?? [])].sort())) {
    errors.push(`terminal_nodes mismatch: ${JSON.stringify(terminals)}`);
  }
  const edges = Array.isArray(graph.edges)
    ? (graph.edges as Array<{ from?: string; on?: string; to?: string; map?: Record<string, string> }>)
    : [];
  for (const edge of edges) {
    if (!edge.from || !nodeIds.has(edge.from)) errors.push(`invalid edge.from: ${String(edge.from)}`);
    if (edge.to && !nodeIds.has(edge.to)) errors.push(`invalid edge.to: ${edge.to}`);
    if (edge.on && !(schema.edgeTriggers ?? []).includes(edge.on)) errors.push(`invalid edge.on: ${edge.on}`);
    for (const target of Object.values(edge.map ?? {})) {
      if (!nodeIds.has(target)) errors.push(`invalid edge target from ${String(edge.from)}: ${target}`);
    }
  }
  return { ok: errors.length === 0, errors };
}

export function encodePowerShellCommand(script: string): string {
  return Buffer.from(script, 'utf16le').toString('base64');
}

export function decodePowerShellCommand(encoded: string): string {
  return Buffer.from(encoded, 'base64').toString('utf16le');
}

export function buildRemotePrepCommand(remoteWorkDir: string): string {
  return [
    '# ELANOUS_WIN_SIGN_PHASE=prep',
    '$ErrorActionPreference = "Stop"',
    `$work = ${psQuote(remoteWorkDir)}`,
    'New-Item -ItemType Directory -Force -Path $work | Out-Null',
    'New-Item -ItemType Directory -Force -Path (Join-Path $work "src") | Out-Null',
  ].join('\n');
}

export function buildRemoteExtractCommand(
  remoteWorkDir: string,
  archiveName: string,
  cliPackage: string,
): string {
  return [
    '# ELANOUS_WIN_SIGN_PHASE=extract',
    '$ErrorActionPreference = "Stop"',
    `$work = ${psQuote(remoteWorkDir)}`,
    `$archive = Join-Path $work ${psQuote(archiveName)}`,
    '$src = Join-Path $work "src"',
    '$srcDist = Join-Path $src "dist"',
    `$cliPkg = Join-Path $work ${psQuote(cliPackage)}`,
    `$destCliPkg = Join-Path $srcDist ${psQuote(cliPackage)}`,
    'tar -xzf $archive -C $src',
    'New-Item -ItemType Directory -Force -Path $srcDist | Out-Null',
    'if (Test-Path -LiteralPath $cliPkg) {',
    '  Copy-Item -LiteralPath $cliPkg -Destination $destCliPkg -Force',
    '}',
  ].join('\n');
}

export function buildRemotePreflightCommand(remoteWorkDir: string, preflightRelPath: string): string {
  const work = psQuote(remoteWorkDir);
  const rel = psQuote(preflightRelPath);
  return [
    '# ELANOUS_WIN_SIGN_PHASE=preflight',
    '$ErrorActionPreference = "Stop"',
    `$work = ${work}`,
    `$relPath = (${rel} -replace '[/\\\\]', [System.IO.Path]::DirectorySeparatorChar)`,
    '$preflight = Join-Path (Join-Path $work "src") $relPath',
    'if (Test-Path -LiteralPath $preflight) {',
    '  if ($IsWindows) {',
    '    & pwsh -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $preflight',
    '  } else {',
    '    & pwsh -NoProfile -NonInteractive -File $preflight',
    '  }',
    '  exit $LASTEXITCODE',
    '}',
    '$dpapi = $false',
    'try {',
    '  Add-Type -AssemblyName System.Security',
    '  $b = [System.Text.Encoding]::UTF8.GetBytes("probe")',
    '  $enc = [System.Security.Cryptography.ProtectedData]::Protect($b, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)',
    '  $dec = [System.Security.Cryptography.ProtectedData]::Unprotect($enc, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)',
    '  $dpapi = ($dec.Length -eq $b.Length)',
    '} catch {',
    '  $dpapi = $false',
    '}',
    '$logonType = if ($dpapi) { "interactive" } else { "network" }',
    '$next = if ($dpapi) { "direct" } else { "logon-child" }',
    '@{ dpapi = $dpapi; logonType = $logonType; next = $next } | ConvertTo-Json -Compress',
  ].join('\n');
}

/** The kept answer of the build, its last part only: evidence and errors come last, and ssh output over maxBytes ends the question.
 *  One character of a PowerShell string takes at most 3 bytes in UTF-8: an eighth for each of the two streams stays under maxBytes together. */
const printBuild = (maxBytes: number): string[] => [
  `$tail = { param($file) if (Test-Path -LiteralPath $file) { $text = "" + (Get-Content -Raw -LiteralPath $file); $text.Substring([Math]::Max(0, $text.Length - ${Math.floor(maxBytes / 8)})) } }`,
  '[Console]::Error.Write((& $tail $err))',
  '& $tail $out',
];

/** Has the build whose connection was lost ended? «done» prints what it would have answered; «gone» = it stopped without an end. */
export function buildRemoteResumeCommand(remoteWorkDir: string, maxOutputBytes: number): string {
  return [
    '# ELANOUS_WIN_SIGN_PHASE=resume',
    `$work = ${psQuote(remoteWorkDir)}`,
    '$out = Join-Path $work "build.out"; $err = Join-Path $work "build.err"; $exit = Join-Path $work "build.exit"',
    '$id = Get-Content -LiteralPath (Join-Path $work "build.pid") -ErrorAction SilentlyContinue',
    // The process first: a build that ends between the two questions has written its exit code by then.
    '$alive = $id -and (Get-Process -Id $id -ErrorAction SilentlyContinue)',
    'if (Test-Path -LiteralPath $exit) {',
    '  $code = [int](Get-Content -LiteralPath $exit)',
    '  @{ event = "windows.sign.resume"; state = "done"; exit = $code } | ConvertTo-Json -Compress',
    ...printBuild(maxOutputBytes).map(line => '  ' + line),
    '  exit 0',
    '}',
    '@{ event = "windows.sign.resume"; state = $(if ($alive) { "running" } else { "gone" }) } | ConvertTo-Json -Compress',
    'exit 0',
  ].join('\n');
}

const SSH_CONNECTION_LOST = 255;

/** The connection of a running build was lost: ask the host over new connections until the build ends or its time is over. */
export async function resumeRemoteBuild(lost: CommandResult, ask: (timeoutMs: number) => CommandResult, opts: { readonly deadline: number; readonly pollMs: number; readonly askMs: number;
  readonly now?: () => number; readonly sleep?: (ms: number) => Promise<void> }): Promise<CommandResult> {
  const now = opts.now ?? Date.now, sleep = opts.sleep ?? (ms => Bun.sleep(ms));
  const over = (): CommandResult => ({ status: TIMEOUT_EXIT_CODE, stdout: lost.stdout, stderr: `${lost.stderr}\nConnectionLost: no end of the build before its time limit` });
  let gone = 0;
  for (;;) {
    const left = opts.deadline - now();
    if (left <= 0) return over();
    const answer = ask(Math.min(opts.askMs, left));
    if (now() >= opts.deadline) return over();
    const line = answer.status === 0 ? answer.stdout.split(/\r?\n/).find(text => text.includes('"windows.sign.resume"')) : undefined;
    let seen: { state?: string; exit?: number } = {};
    try { if (line) seen = JSON.parse(line.replace(/^\uFEFF/, '')); } catch { /* an unreadable answer: ask again */ }
    if (seen.state === 'done') return { status: seen.exit ?? 1, stdout: answer.stdout, stderr: answer.stderr };
    // Twice in a row: the first question can come before the build has written its process id.
    gone = seen.state === 'gone' ? gone + 1 : 0;
    if (gone > 1) return { ...lost, stderr: `${lost.stderr}\nConnectionLost: the build stopped on the host when its connection was lost` };
    await sleep(Math.max(0, Math.min(opts.pollMs, opts.deadline - now())));
  }
}

export function buildRemoteSignCommand(opts: {
  remoteWorkDir: string;
  version: string;
  dpapi: boolean;
  logonChildRelPath: string;
  tempPasswordLength: number;
  buildTimeoutMs: number;
  maxOutputBytes: number;
  pipeDrainTimeoutMs: number;
  disposableHost: boolean;
}): string {
  const work = psQuote(opts.remoteWorkDir);
  const ver = psQuote(opts.version);
  const logonChild = psQuote(opts.logonChildRelPath);
  // Enrich the event outside the logon child (which redacts the configured
  // publisher). Bind the observed certificate to the hook's verified digest.
  const withSigner = (command: string) => [
    command + ' | ForEach-Object {',
    '  $line = $_',
    '  if ($line -like "*windows.installer.verified*") {',
    '    try {',
    '      $proof = $line | ConvertFrom-Json -ErrorAction Stop',
    '      if ($proof.event -eq "windows.installer.verified") {',
    '        $proof.PSObject.Properties.Remove("publisherCn")',
    '        $line = $proof | ConvertTo-Json -Compress',
    // The Electron hook reports a basename. SSH and the logon child have different working directories.
    `        $proof.installer = Join-Path (Join-Path $app ${psQuote(desktopReleasePolicy().builder_output)}) ([IO.Path]::GetFileName($proof.installer))`,
    '        $sig = Get-AuthenticodeSignature -LiteralPath $proof.installer',
    '        if ($sig.Status -eq "Valid" -and $sig.TimeStamperCertificate -and (Get-FileHash -LiteralPath $proof.installer -Algorithm SHA256).Hash -eq $proof.sha256) {',
    '          $cn = $sig.SignerCertificate.GetNameInfo([System.Security.Cryptography.X509Certificates.X509NameType]::SimpleName, $false)',
    '          $line = $proof | Add-Member -NotePropertyName publisherCn -NotePropertyValue $cn -PassThru -Force | ConvertTo-Json -Compress',
    '        }',
    '      }',
    '    } catch { }', // Preserve the original signing verdict. No CN means no feed.
    '  }',
    '  $line',
    '}',
  ].join('\n');
  const checkExit = 'if (-not $?) { if ($LASTEXITCODE) { exit $LASTEXITCODE }; exit 1 }; if ($LASTEXITCODE) { exit $LASTEXITCODE }';
  // The desktop bundle takes modules from src/, whose packages live in the repository's own node_modules (the Mac build links it).
  // Installing apps/desktop alone left «yaml» unresolved on the leased host (12-22 rehearsal).
  const installSteps = (check: string): string => `Push-Location (Join-Path ".." ".."); bun install --no-save --production --ignore-scripts; ${check}; Pop-Location; bun install --no-save; ${check}`;
  const install = installSteps(checkExit);
  const prepareModule = 'bun build/prepare-trusted-signing.cjs';
  const innerBuild = `$env:ELANOUS_RELEASE_VERSION = ${ver}; ${install}; ${prepareModule}; ${checkExit}; bun run dist:win:signed`;
  // 12-22 the build ended signed, but its silent connection had been dropped on the way: HQ waited for an answer that could not
  // come. Output and exit code are written on the host first, so a new connection can read them (buildRemoteResumeCommand).
  const keepResult = (command: string): string[] => [
    '$out = Join-Path $work "build.out"; $err = Join-Path $work "build.err"; $exit = Join-Path $work "build.exit"',
    'try {',
    withSigner(`${command} 2> $err`) + ' | Set-Content -LiteralPath $out -Encoding utf8',
    '$ok = $?; $code = $LASTEXITCODE; if (-not $code) { $code = if ($ok) { 0 } else { 1 } }',
    '} catch { Add-Content -LiteralPath $err -Value ([string]$_); $code = 1 }',
    'Set-Content -LiteralPath "$exit.tmp" -Value $code; Move-Item -LiteralPath "$exit.tmp" -Destination $exit -Force',
    ...printBuild(opts.maxOutputBytes),
    'exit $code',
  ];
  const started = 'Remove-Item -LiteralPath (Join-Path $work "build.exit") -Force -ErrorAction SilentlyContinue; Set-Content -LiteralPath (Join-Path $work "build.pid") -Value $PID';
  if (!opts.dpapi) {
    const disposableFlag = opts.disposableHost ? ' -DisposableHost' : '';
    return [
      '# ELANOUS_WIN_SIGN_PHASE=build',
      '$ErrorActionPreference = "Stop"',
      `$work = ${work}`,
      started,
      '$app = Join-Path (Join-Path $work "src") (Join-Path "apps" "desktop")',
      `$childRel = (${logonChild} -replace '[/\\\\]', [System.IO.Path]::DirectorySeparatorChar)`,
      '$childScript = Join-Path (Join-Path $work "src") $childRel',
      `$innerCmd = ${psQuote(innerBuild)}`,
      ...keepResult(`& powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $childScript -WorkDir $app -Command $innerCmd -TempPasswordLength ${opts.tempPasswordLength} -TimeoutMs ${opts.buildTimeoutMs} -MaxOutputBytes ${opts.maxOutputBytes} -PipeDrainTimeoutMs ${opts.pipeDrainTimeoutMs}${disposableFlag}`),
    ].join('\n');
  }
  return [
    '# ELANOUS_WIN_SIGN_PHASE=build',
    '$ErrorActionPreference = "Stop"',
    `$work = ${work}`,
    started,
    '$app = Join-Path (Join-Path $work "src") (Join-Path "apps" "desktop")',
    'while ($null -ne ($line = [Console]::In.ReadLine())) {',
    '  $t = $line.Trim()',
    '  if (-not $t) { continue }',
    '  $i = $t.IndexOf("=")',
    '  if ($i -le 0) { throw "bad stdin line" }',
    '  $k = $t.Substring(0, $i)',
    '  $v = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($t.Substring($i + 1)))',
    '  [Environment]::SetEnvironmentVariable($k, $v, "Process")',
    '}',
    'Set-Location -LiteralPath $app',
    `$env:ELANOUS_RELEASE_VERSION = ${ver}`,
    // The install is inside: its failure is kept for a new connection like that of the build itself.
    ...keepResult(`& { ${installSteps('if (-not $? -or $LASTEXITCODE) { if (-not $LASTEXITCODE) { throw "bun install did not run" }; return }')}; ${prepareModule}; if (-not $? -or $LASTEXITCODE) { if (-not $LASTEXITCODE) { throw "TrustedSigning preparation did not run" }; return }; bun run dist:win:signed }`),
  ].join('\n');
}

/** Starts the package's service on the signing machine (win-service-trial.ts says how); its last line is the answer. */
export function buildRemoteServiceStartCommand(remoteWorkDir: string, cliPackage: string): string {
  return [
    '# ELANOUS_WIN_SIGN_PHASE=service-start',
    '$ErrorActionPreference = "Stop"',
    `$src = Join-Path ${psQuote(remoteWorkDir)} "src"`,
    'Set-Location -LiteralPath $src',
    `bun (Join-Path $src "scripts/release-loop/win-service-trial.ts") (Join-Path (Join-Path $src "dist") ${psQuote(cliPackage)})`,
    'exit $LASTEXITCODE',
  ].join('\n');
}

/** What the signing machine said about the service. No readable answer = the trial could not be prepared, and that never holds the signed app. */
export function readServiceTrial(result: { status: number | null; stdout: string; stderr: string }): { prepared: boolean; ok: boolean; reason: string } {
  for (const line of result.stdout.trim().split(/\r?\n/).reverse()) {
    try {
      const row = JSON.parse(line) as { event?: unknown; prepared?: unknown; ok?: unknown; reason?: unknown };
      if (row?.event === 'windows.service.trial') return { prepared: row.prepared === true, ok: row.prepared === true && row.ok === true, reason: typeof row.reason === 'string' ? row.reason : '' };
    } catch { /* not the answer */ }
  }
  // stderr last: the packages that were installed (stdout) pushed the error out of the kept end on 1 January.
  return { prepared: false, ok: false, reason: `no answer (exit ${result.status}): ${buildFailureDetail(`${result.stdout.trim()}\n${result.stderr.trim()}`)}` };
}

export function buildRemoteCleanupCommand(remoteWorkDir: string): string {
  const work = psQuote(remoteWorkDir);
  return [
    '# ELANOUS_WIN_SIGN_PHASE=cleanup',
    '$ErrorActionPreference = "SilentlyContinue"',
    `$work = ${work}`,
    'if (Test-Path -LiteralPath $work) {',
    '  Remove-Item -LiteralPath $work -Recurse -Force',
    '}',
    '@{ event = "windows.sign.cleaned"; path = $work; ok = $true } | ConvertTo-Json -Compress',
  ].join('\n');
}

export function parsePreflightReport(stdout: string): WinSignPreflightReport | null {
  const lines = stdout.trim().split(/\r?\n/).reverse();
  for (const line of lines) {
    try {
      const parsed = JSON.parse(line.trim()) as {
        dpapi?: unknown;
        logonType?: unknown;
        next?: unknown;
      };
      if (typeof parsed?.dpapi === 'boolean') {
        return {
          dpapi: parsed.dpapi,
          ...(typeof parsed.logonType === 'string' && parsed.logonType ? { logonType: parsed.logonType } : {}),
          ...(typeof parsed.next === 'string' && parsed.next ? { next: parsed.next } : {}),
        };
      }
    } catch { /* scan earlier lines */ }
  }
  return null;
}

export function parseLogonChildCleanup(stdout: string, stderr: string): LogonChildCleanupReport | null {
  const lines = stdout.trim().split(/\r?\n/).reverse();
  for (const line of lines) {
    try {
      const parsed = JSON.parse(line.trim()) as {
        cleanup?: { status?: unknown; reason?: unknown };
      };
      const cleanup = parsed?.cleanup;
      if (cleanup && (cleanup.status === 'ok' || cleanup.status === 'failed')) {
        return {
          status: cleanup.status,
          ...(typeof cleanup.reason === 'string' && cleanup.reason.trim()
            ? { reason: cleanup.reason.trim() }
            : {}),
        };
      }
    } catch { /* scan earlier lines */ }
  }
  const errMatch = CLEANUP_FAILED_STDERR_RE.exec(stderr);
  if (errMatch?.[1]?.trim()) {
    return { status: 'failed', reason: errMatch[1].trim() };
  }
  return null;
}

export function parseLogonChildOrphanSweep(stdout: string): LogonChildOrphanSweepReport | null {
  const lines = stdout.trim().split(/\r?\n/).reverse();
  for (const line of lines) {
    try {
      const parsed = JSON.parse(line.trim()) as {
        orphanSweep?: { found?: unknown; removed?: unknown; failed?: unknown };
      };
      const sweep = parsed?.orphanSweep;
      if (
        sweep
        && typeof sweep.found === 'number' && Number.isFinite(sweep.found) && sweep.found >= 0
        && typeof sweep.removed === 'number' && Number.isFinite(sweep.removed) && sweep.removed >= 0
        && typeof sweep.failed === 'number' && Number.isFinite(sweep.failed) && sweep.failed >= 0
      ) {
        return {
          found: Math.trunc(sweep.found),
          removed: Math.trunc(sweep.removed),
          failed: Math.trunc(sweep.failed),
        };
      }
    } catch { /* scan earlier lines */ }
  }
  return null;
}

export function parseVerifiedEvidence(stdout: string, expectedPublisher: string): { installer: string; evidence: InstallerVerificationEvidence } | null {
  const lines = stdout.trim().split(/\r?\n/).reverse();
  for (const line of lines) {
    try {
      const parsed = JSON.parse(line.trim()) as {
        event?: unknown;
        installer?: unknown;
        signature?: unknown;
        timestamped?: unknown;
        publisherCn?: unknown;
        skippedResourceSigners?: unknown;
        sha256?: unknown;
      };
      if (parsed?.event !== 'windows.installer.verified') continue;
      if (
        typeof parsed.installer === 'string' && parsed.installer.trim()
        && parsed.signature === 'valid'
        && parsed.timestamped === true
        && typeof parsed.sha256 === 'string' && SHA256_HEX_RE.test(parsed.sha256)
      ) {
        return {
          installer: parsed.installer.trim(),
          evidence: {
            signature: 'valid',
            timestamped: true,
            sha256: parsed.sha256.toLowerCase(),
            ...(Array.isArray(parsed.skippedResourceSigners)
              && parsed.skippedResourceSigners.every(name => typeof name === 'string' && name.trim())
              ? { skippedResourceSigners: parsed.skippedResourceSigners } : {}),
            ...(expectedPublisher && parsed.publisherCn === expectedPublisher ? { publisherCn: parsed.publisherCn } : {}),
          },
        };
      }
      return null;
    } catch { /* ignore non-JSON output lines */ }
  }
  return null;
}

export function sshArgs(host: string, connectTimeoutSec: number, remoteScript: string, alive: readonly string[] = []): string[] {
  return [
    '-o', 'BatchMode=yes',
    '-o', `ConnectTimeout=${connectTimeoutSec}`,
    ...alive,
    host,
    'pwsh', '-NoProfile', '-NonInteractive', '-EncodedCommand', encodePowerShellCommand(remoteScript),
  ];
}

function scpArgs(connectTimeoutSec: number, src: string, dst: string): string[] {
  return ['-o', 'BatchMode=yes', '-o', `ConnectTimeout=${connectTimeoutSec}`, src, dst];
}

function signingInput(context: GraphContext, deps: DesktopWinSignDeps) {
  if (context.nodeId !== 'desktop-win-sign') throw new Error('Wrong desktop-win-sign graph visit');
  const releasePolicy = desktopReleasePolicy();
  const wsPolicy = deps.policy ? clampWindowsSignPolicy(deps.policy) : windowsSignPolicy();
  const manifest = desktopReleaseManifest(context, releasePolicy);
  const prior = context.outputs['desktop-build'];
  if (prior?.outcome === 'fail' || prior?.causeKind === 'source-links' ||
      (typeof prior?.summary === 'string' && /symbolic link/i.test(prior.summary))) {
    throw new Error(`Desktop build refused before Windows signing: ${typeof prior.summary === 'string' ? prior.summary : String(prior.outcome)}`);
  }
  const build = prior?.outcome === 'ok' ? prior : undefined;
  if (build && (build.version !== manifest.version || build.commit !== manifest.sourceCommit ||
      typeof build.assetsDir !== 'string' || !isAbsolute(build.assetsDir) || !Array.isArray(build.assets))) {
    throw new Error('Invalid desktop-build receipt for desktop-win-sign');
  }
  const unsignedAssets = (build?.assets ?? []) as DesktopAssetDigest[];
  const unsignedExe = unsignedAssets.find(a => UNSIGNED_EXE.test(a.name));
  const exeAsset = unsignedExe ? { ...unsignedExe, name: unsignedExe.name.replace(UNSIGNED_EXE, '.exe') } :
    { name: leasePolicy.installer.replace('{version}', manifest.version) };
  const dmgAsset = unsignedAssets.find(a => a.name.endsWith('.dmg'));
  if (!SAFE_ASSET_RE.test(exeAsset.name) || (dmgAsset && !SAFE_ASSET_RE.test(dmgAsset.name))) {
    throw new Error('Unsafe desktop artifact name');
  }
  const buildAssetsDir = build ? String(build.assetsDir) :
    join(mkdtempSync(join(dirname(manifest.distDir), leasePolicy.work_prefix)), releasePolicy.assets_dir);
  // WIN-INSTALLER-NAME-SELF-KILL: an installer named like the product exe kills itself (NSIS taskkill /IM) — refuse before signing.
  const nameRefusal = installerNameRefusal(exeAsset.name);
  if (nameRefusal) throw new Error(`Desktop build installer name: ${nameRefusal}`);

  return { context, deps, releasePolicy, wsPolicy, manifest, build, unsignedAssets, exeAsset, dmgAsset, buildAssetsDir };
}

function packageSource(input: ReturnType<typeof signingInput>, run: WinSignCommandRunner, archivePath: string): string | undefined {
  const { deps, wsPolicy, manifest } = input;
  const archiveTimeoutMs = 300_000;
  const durations: number[] = [];
  const archive = () => {
    const started = performance.now();
    const result = run('git', ['archive', '--format=tar.gz', '-o', archivePath, manifest.sourceCommit], deps.repoRoot, archiveTimeoutMs, undefined, wsPolicy.child_max_output_bytes);
    durations.push(Math.round(performance.now() - started));
    return result;
  };
  let result = archive();
  if (result.status !== 0 && isTimeoutCommandResult(result)) {
    rmSync(archivePath, { force: true });
    result = archive();
    if (result.status !== 0 && isTimeoutCommandResult(result)) {
      return `git archive timed out twice; durations ${durations.join('ms, ')}ms; machine load average ${loadavg().join(', ')}`;
    }
  }
  if (result.status !== 0 || !existsSync(archivePath)) return `git archive exited ${result.status}`;
}

export async function runDesktopWinSign(context: GraphContext, deps: DesktopWinSignDeps = {}): Promise<DesktopWinSignResult> {
  const input = signingInput(context, deps);
  const run = deps.run ?? runWinSignCommand;
  const selected = selectWindowsSigningHost(input.wsPolicy.host_role, deps.facts);
  if (selected) return signOnHost(input, run, selected, false);
  const scratch = mkdtempSync(join(dirname(input.buildAssetsDir), leasePolicy.work_prefix));
  try {
    const archivePath = join(scratch, input.wsPolicy.archive_name);
    return await withSigningLease<DesktopWinSignResult>(run, deps.elnBin ?? 'eln', scratch,
      (host, transport) => signOnHost(input, transport, host, true, archivePath), deps.leaseWait,
      () => {
        const detail = packageSource(input, run, archivePath);
        if (!detail) return undefined;
        return {
          outcome: 'partial', verdict: 'flaky', version: input.manifest.version, commit: input.manifest.sourceCommit,
          signed: false, signing: 'mac-ad-hoc/windows-unsigned', hostRole: input.wsPolicy.host_role, host: null,
          assetsDir: input.buildAssetsDir, unsignedAssetsDir: input.buildAssetsDir,
          assets: input.unsignedAssets, unsignedAssets: input.unsignedAssets,
          fallback: input.wsPolicy.on_failure, fallbackReason: 'source-archive-failed', warning: true,
          warnings: ['Windows signing lease cleanup pending; verify guardian TTL'], remoteCleaned: false,
          summary: `Windows signing failed (source-archive-failed): ${detail}`,
        } satisfies DesktopWinSignResult;
      }, deps.startLeaseTick);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/** The named errors first, then the end: the last 400 characters alone were stack frames and hid «EPERM … symlink» (12-22).
 *  electron-builder prints its signing errors to stdout, so the caller passes both streams, stdout last. */
export function buildFailureDetail(output: string): string {
  const tail = output.slice(-400);
  const named = output.split(/\r?\n/).filter((line) => /\b(?:E[A-Z]{3,}|\w*(?:Error|Exception))\b\s*:/.test(line) && !tail.includes(line)).slice(0, 3).map((line) => line.trim().slice(0, 300));
  return [...named, tail].join('\n');
}

async function signOnHost(input: ReturnType<typeof signingInput>, run: WinSignCommandRunner,
  host: string, leased: boolean, preparedArchive?: string): Promise<DesktopWinSignResult> {
  const { context, deps, releasePolicy, wsPolicy, manifest, build, unsignedAssets, exeAsset, dmgAsset, buildAssetsDir } = input;
  const elnBin = deps.elnBin ?? 'eln';
  let secrets: Record<string, string> = {};
  let remoteCleaned = false;
  let remoteCreated = false;
  let activeHost: string | null = null;
  let activeRemoteWorkDir: string | null = null;
  let jobWarnings: string[] = [];
  let logonChildCleanup: LogonChildCleanupReport | null = null;
  let logonChildOrphanSweep: LogonChildOrphanSweepReport | null = null;

  const cleanupMeta = (): {
    cleanup?: LogonChildCleanupReport;
    warnings?: readonly string[];
    cleanupWarningNote?: string;
  } => {
    const diagnostics = jobWarnings.length ? { warnings: jobWarnings } : {};
    if (!logonChildCleanup) return diagnostics;
    if (logonChildCleanup.status === 'failed') {
      const detail = maskSensitiveOutput(logonChildCleanup.reason ?? 'ephemeral cleanup failed', secrets);
      const warnMsg = `logon-child cleanup failed: ${detail}`;
      return {
        cleanup: { status: 'failed', reason: detail },
        warnings: [warnMsg, ...jobWarnings],
        cleanupWarningNote: warnMsg,
      };
    }
    return { ...diagnostics, cleanup: { status: 'ok' } };
  };

  const cleanupRemote = (): void => {
    if (!remoteCreated || !activeHost || !activeRemoteWorkDir) return;
    remoteCreated = false;
    const cleanRes = run(
      'ssh',
      sshArgs(activeHost, wsPolicy.ssh_connect_timeout_sec, buildRemoteCleanupCommand(activeRemoteWorkDir)),
      undefined,
      wsPolicy.command_timeout_ms,
    );
    remoteCleaned = cleanRes.status === 0;
  };

  const fallback = (
    host: string | null,
    reason: string,
    detail: string,
    dpapiMode?: 'direct' | 'logon-child',
    preflight?: WinSignPreflightReport | null,
  ): DesktopWinSignResult => {
    cleanupRemote();
    const meta = cleanupMeta();
    const baseSummary = `Windows signing failed (${reason}): ${detail}`;
    return {
      outcome: 'partial',
      verdict: 'flaky',
      version: manifest.version,
      commit: manifest.sourceCommit,
      signed: false,
      signing: 'mac-ad-hoc/windows-unsigned',
      hostRole: wsPolicy.host_role,
      host,
      ...(dpapiMode ? { dpapiMode } : {}),
      ...(preflight ? { preflight } : {}),
      assetsDir: buildAssetsDir,
      unsignedAssetsDir: buildAssetsDir,
      assets: unsignedAssets,
      unsignedAssets,
      fallback: wsPolicy.on_failure,
      fallbackReason: reason,
      warning: true,
      ...(meta.cleanup ? { cleanup: meta.cleanup } : {}),
      ...(logonChildOrphanSweep ? { orphanSweep: logonChildOrphanSweep } : {}),
      ...(meta.warnings ? { warnings: meta.warnings } : {}),
      remoteCleaned,
      summary: maskSensitiveOutput(
        meta.cleanupWarningNote ? `${baseSummary} [warning: ${meta.cleanupWarningNote}]` : baseSummary,
        secrets,
      ),
    };
  };

  const secretRes = run(elnBin, ['secret', 'env', '--names', wsPolicy.secret_names.join(',')], undefined, wsPolicy.command_timeout_ms, undefined, wsPolicy.child_max_output_bytes);
  if (secretRes.status !== 0) {
    return fallback(host, 'secret-fetch-failed', `eln secret env exited ${secretRes.status}`);
  }
  try {
    secrets = parseSecretEnvExports(secretRes.stdout, wsPolicy.secret_names);
  } catch (err) {
    return fallback(host, 'secret-parse-failed', err instanceof Error ? err.message : String(err));
  }
  const stdinSecrets = encodeSecretsAsBase64Lines(secrets, wsPolicy.secret_names);

  const safeRun = (context.runId ?? 'run').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 24) || 'run';
  const runGuid = randomUUID();
  const remoteWorkDir = `${wsPolicy.remote_root}\\${safeRun}-${runGuid}`;
  activeHost = host;
  activeRemoteWorkDir = remoteWorkDir;
  const localScratch = mkdtempSync(join(dirname(buildAssetsDir), 'win-sign-scratch-'));
  const stagedSignedDir = join(dirname(buildAssetsDir), wsPolicy.signed_assets_dir);
  let dpapiMode: 'direct' | 'logon-child' | undefined;

  try {
    // (b) Archive pinned tag/commit source & transfer to isolated remote folder
    const archivePath = preparedArchive ?? join(localScratch, wsPolicy.archive_name);
    const archiveFailure = preparedArchive ? undefined : packageSource(input, run, archivePath);
    if (archiveFailure) return fallback(host, 'source-archive-failed', archiveFailure);

    const prepCmd = buildRemotePrepCommand(remoteWorkDir);
    const prepRes = run('ssh', sshArgs(host, wsPolicy.ssh_connect_timeout_sec, prepCmd), undefined, wsPolicy.command_timeout_ms, undefined, wsPolicy.child_max_output_bytes);
    if (prepRes.status !== 0) {
      return fallback(host, 'remote-prep-failed', `ssh prep exited ${prepRes.status}: ${prepRes.stderr.slice(-400)}`);
    }
    remoteCreated = true;

    const remoteArchive = `${remoteWorkDir}\\${wsPolicy.archive_name}`;
    const upArch = run('scp', scpArgs(wsPolicy.ssh_connect_timeout_sec, archivePath, `${host}:${remoteArchive}`), undefined, wsPolicy.transfer_timeout_ms, undefined, wsPolicy.child_max_output_bytes);
    if (upArch.status !== 0) {
      return fallback(host, 'archive-upload-failed', `scp source archive exited ${upArch.status}`);
    }

    const cliPkgLocal = join(manifest.distDir, releasePolicy.cli_package);
    const remoteCliPkg = `${remoteWorkDir}\\${releasePolicy.cli_package}`;
    if (existsSync(cliPkgLocal)) {
      const upCli = run('scp', scpArgs(wsPolicy.ssh_connect_timeout_sec, cliPkgLocal, `${host}:${remoteCliPkg}`), undefined, wsPolicy.transfer_timeout_ms, undefined, wsPolicy.child_max_output_bytes);
      if (upCli.status !== 0) {
        return fallback(host, 'cli-upload-failed', `scp cli package exited ${upCli.status}`);
      }
    }

    const extractCmd = buildRemoteExtractCommand(remoteWorkDir, wsPolicy.archive_name, releasePolicy.cli_package);
    const extractRes = run('ssh', sshArgs(host, wsPolicy.ssh_connect_timeout_sec, extractCmd), undefined, wsPolicy.command_timeout_ms, undefined, wsPolicy.child_max_output_bytes);
    if (extractRes.status !== 0) {
      return fallback(host, 'remote-extract-failed', `remote extract exited ${extractRes.status}`);
    }

    // (d) Remote preflight (DESKTOP-WIN-SIGNED-HOST-FIX: apps/desktop/build/win-sign-logon-preflight.ps1 -> {dpapi, logonType, next})
    const preflightRes = run(
      'ssh',
      sshArgs(host, wsPolicy.ssh_connect_timeout_sec, buildRemotePreflightCommand(remoteWorkDir, wsPolicy.preflight_script)),
      undefined,
      wsPolicy.command_timeout_ms,
      undefined,
      wsPolicy.child_max_output_bytes,
    );
    const preflightReport = parsePreflightReport(capOutputBytes(preflightRes.stdout, wsPolicy.child_max_output_bytes));
    if (preflightRes.status !== 0 && !preflightReport) {
      return fallback(host, 'preflight-failed', `preflight exited ${preflightRes.status}`);
    }
    const dpapiAvailable = preflightReport?.dpapi === true;
    dpapiMode = dpapiAvailable ? 'direct' : 'logon-child';
    const hostIsDisposable = leased || isDisposableSigningHost(host, deps.facts, wsPolicy.disposable_host_tag);
    if (!dpapiAvailable && wsPolicy.logon_child_requires_disposable && !hostIsDisposable) {
      return fallback(
        host,
        'logon-child-not-allowed',
        `dpapi unavailable on non-disposable host ${host}; refusing ephemeral logon-child provisioning`,
        dpapiMode,
        preflightReport,
      );
    }

    // (e) Remote signed build with secrets ONLY on SSH stdin (never argv/file/log)
    const signCmd = buildRemoteSignCommand({
      remoteWorkDir,
      version: manifest.version,
      dpapi: dpapiAvailable,
      logonChildRelPath: wsPolicy.logon_child_script,
      tempPasswordLength: wsPolicy.temp_password_length,
      buildTimeoutMs: wsPolicy.build_timeout_ms,
      maxOutputBytes: wsPolicy.child_max_output_bytes,
      pipeDrainTimeoutMs: wsPolicy.pipe_drain_timeout_ms,
      disposableHost: hostIsDisposable,
    });
    const alive = ['-o', `ServerAliveInterval=${wsPolicy.ssh_alive_interval_sec}`, '-o', `ServerAliveCountMax=${wsPolicy.ssh_alive_count}`];
    const buildDeadline = Date.now() + wsPolicy.build_timeout_ms;
    let buildRes = run(
      'ssh',
      sshArgs(host, wsPolicy.ssh_connect_timeout_sec, signCmd, alive),
      undefined,
      wsPolicy.build_timeout_ms,
      stdinSecrets,
      wsPolicy.child_max_output_bytes,
    );
    if (buildRes.status === SSH_CONNECTION_LOST) {
      console.error(`[desktop-win-sign] connection to ${host} lost during the build: asking the host for its result`);
      buildRes = await resumeRemoteBuild(buildRes, askMs => run('ssh', sshArgs(host, wsPolicy.ssh_connect_timeout_sec, buildRemoteResumeCommand(remoteWorkDir, wsPolicy.child_max_output_bytes), alive),
        undefined, askMs, undefined, wsPolicy.child_max_output_bytes),
        { deadline: buildDeadline, pollMs: wsPolicy.resume_poll_ms, askMs: wsPolicy.command_timeout_ms, sleep: deps.resumeSleep });
    }
    const boundedBuildOut = capOutputBytes(buildRes.stdout, wsPolicy.child_max_output_bytes);
    const boundedBuildErr = capOutputBytes(buildRes.stderr, wsPolicy.child_max_output_bytes);
    const maskedBuildOut = maskSensitiveOutput(boundedBuildOut, secrets);
    const maskedBuildErr = maskSensitiveOutput(boundedBuildErr, secrets);
    if (dpapiMode === 'logon-child') {
      // Preserve only the fixed Win32 diagnostic, never arbitrary build stderr.
      jobWarnings = maskedBuildErr.match(/^win-sign-logon-child: (?:CreateJobObjectW|SetInformationJobObject|AssignProcessToJobObject|TerminateJobObject) failed \(Win32=\d+\), using taskkill \/T \/F$/gm) ?? [];
    }
    logonChildCleanup = parseLogonChildCleanup(maskedBuildOut, maskedBuildErr);
    logonChildOrphanSweep = parseLogonChildOrphanSweep(maskedBuildOut);
    const buildTail = buildFailureDetail(`${maskedBuildErr.trim()}\n${maskedBuildOut.trim()}`);
    if (isTimeoutCommandResult(buildRes)) {
      return fallback(host, 'build-timeout', `dist:win:signed timed out after ${wsPolicy.build_timeout_ms}ms: ${buildTail}`, dpapiMode, preflightReport);
    }
    if (buildRes.status === LOGON_CHILD_NOT_ALLOWED_EXIT_CODE || (buildRes.status !== 0 && LOGON_CHILD_NOT_ALLOWED_RE.test(maskedBuildErr))) {
      return fallback(
        host,
        'logon-child-not-allowed',
        `ephemeral logon-child refused or lacked account-creation privileges (exit ${buildRes.status}): ${maskedBuildErr.slice(-400)}`,
        dpapiMode,
        preflightReport,
      );
    }
    if (buildRes.status !== 0) {
      return fallback(host, 'remote-build-failed', `dist:win:signed exited ${buildRes.status}: ${buildTail}`, dpapiMode, preflightReport);
    }

    // Keep credentials masked, except for the exact public certificate name in the verified event.
    const verified = parseVerifiedEvidence(boundedBuildOut, secrets.ELANOUS_WINDOWS_SIGNING_PUBLISHER);
    if (!verified) {
      return fallback(host, 'verification-failed', 'afterAllArtifactBuild did not emit valid timestamped Authenticode evidence', dpapiMode, preflightReport);
    }

    // (f) Retrieve signed installer -> verify SHA-256 -> stage into signed_assets_dir (keep unsigned intact for rejection fallback)
    const downloadedExe = join(localScratch, exeAsset.name);
    const dlRes = run('scp', scpArgs(wsPolicy.ssh_connect_timeout_sec, `${host}:${maskSensitiveOutput(verified.installer, secrets)}`, downloadedExe), undefined, wsPolicy.transfer_timeout_ms, undefined, wsPolicy.child_max_output_bytes);
    if (dlRes.status !== 0 || !existsSync(downloadedExe)) {
      rmSync(downloadedExe, { force: true });
      return fallback(host, 'artifact-download-failed', `scp signed installer exited ${dlRes.status}`, dpapiMode, preflightReport);
    }

    const actualSha = (await desktopDigest(downloadedExe, 'sha256', 'hex')).toLowerCase();
    if (actualSha !== verified.evidence.sha256) {
      rmSync(downloadedExe, { force: true });
      return fallback(host, 'sha256-mismatch', 'downloaded installer SHA-256 differs from verified signing receipt', dpapiMode, preflightReport);
    }

    // Start the packed service on the rented Windows machine right after signing. Only a service that was started and did not answer holds the Windows feed.
    const serviceCmd = buildRemoteServiceStartCommand(remoteWorkDir, releasePolicy.cli_package);
    const serviceRes = run('ssh', sshArgs(host, wsPolicy.ssh_connect_timeout_sec, serviceCmd, alive), undefined, wsPolicy.build_timeout_ms, undefined, wsPolicy.child_max_output_bytes);
    const trial = readServiceTrial(serviceRes), trialReason = maskSensitiveOutput(trial.reason, secrets);
    if (trial.prepared && !trial.ok) {
      rmSync(downloadedExe, { force: true });
      return fallback(host, 'service-start-failed', `the packed service was started on ${host} and did not answer: ${trialReason}`, dpapiMode, preflightReport);
    }
    if (!trial.ok) console.error(`[desktop-win-sign] the service was NOT tried on Windows, the signed app goes on without it: ${trialReason}`);

    rmSync(stagedSignedDir, { recursive: true, force: true });
    mkdirSync(stagedSignedDir, { recursive: true });
    if (dmgAsset) copyFileSync(join(buildAssetsDir, dmgAsset.name), join(stagedSignedDir, dmgAsset.name));
    copyFileSync(downloadedExe, join(stagedSignedDir, exeAsset.name));
    // MAC-SIGN-NOTARIZE-DESKTOP — desktop-build only succeeds Developer ID notarized: the signed notice carries that macOS line.
    // RTCU-NATIVE-MAC-HELPER-SIGN — the app/helper DR re-approval line from desktop-build survives the signed notice rewrite.
    const helperLine = (build?.macHelper as { noticeLine?: string | null } | undefined)?.noticeLine ?? null;
    // ps1-encoding: not-ps1 signed release notice text
    if (dmgAsset) writeFileSync(join(stagedSignedDir, releasePolicy.notice_file),
      withMacHelperNoticeLine(withMacNoticeLine(wsPolicy.notice_signed, releasePolicy.mac_sign.notice_line), helperLine));

    const signedAssets: DesktopAssetDigest[] = await Promise.all(
      (dmgAsset ? [dmgAsset.name, exeAsset.name, releasePolicy.notice_file] : [exeAsset.name]).map(async (name) => ({
        name,
        sha256: (await desktopDigest(join(stagedSignedDir, name), 'sha256', 'hex')).toLowerCase(),
      })),
    );

    // (g) Explicit remote cleanup before returning success so remoteCleaned reflects actual status
    cleanupRemote();

    const meta = cleanupMeta();
    const hasCleanupFailure = meta.cleanup?.status === 'failed';
    const baseSummary = `Signed Windows installer verified (${dpapiMode}) on ${host}; staged for crown upload approval`;
    return {
      outcome: 'ok',
      verdict: 'pass',
      version: manifest.version,
      commit: manifest.sourceCommit,
      signed: true,
      signing: 'mac-ad-hoc/windows-signed',
      hostRole: wsPolicy.host_role,
      host,
      dpapiMode,
      ...(preflightReport ? { preflight: preflightReport } : {}),
      assetsDir: stagedSignedDir,
      unsignedAssetsDir: buildAssetsDir,
      assets: signedAssets,
      unsignedAssets,
      verification: verified.evidence,
      serviceStart: trial.ok ? { ok: true } : { ok: false, detail: trialReason },
      ...(hasCleanupFailure ? { warning: true } : {}),
      ...(meta.cleanup ? { cleanup: meta.cleanup } : {}),
      ...(logonChildOrphanSweep ? { orphanSweep: logonChildOrphanSweep } : {}),
      ...(meta.warnings ? { warnings: meta.warnings } : {}),
      remoteCleaned,
      summary: maskSensitiveOutput(
        meta.cleanupWarningNote ? `${baseSummary} [warning: ${meta.cleanupWarningNote}]` : baseSummary,
        secrets,
      ),
    };
  } finally {
    rmSync(localScratch, { recursive: true, force: true });
    cleanupRemote();
  }
}

/**
 * Determine which staged desktop assets `desktop-assets-upload` may publish:
 * - Signed assets ONLY when `desktop-win-sign` succeeded with verified signed assets AND
 *   `approve-win-signed-upload` recorded crown approval (`outcome === 'ok'`).
 * - Mac only on rejection, timeout, signing failure, or absent sign receipt. The Windows installer and the notice that describes
 *   it are left out, so a resumed signing visit can add them without conflicting with bytes that are already public.
 */
export async function resolveDesktopUploadPlan(context: GraphContext): Promise<DesktopUploadPlan> {
  const releasePolicy = desktopReleasePolicy();
  const manifest = desktopReleaseManifest(context, releasePolicy);
  const build = context.outputs['desktop-build'];
  const macFailed = build?.outcome === 'error';
  if (macFailed && (typeof build?.summary !== 'string' || !build.summary.trim())) throw new Error('Mac build error record has no reason');
  if (!macFailed && (build?.outcome !== 'ok' || build.version !== manifest.version || build.commit !== manifest.sourceCommit)) {
    throw new Error('Desktop build receipt is missing or belongs to another cut');
  }
  const buildDir = macFailed ? '' : nodeOutput(context, 'desktop-build', 'assetsDir');
  if (!macFailed && (!isAbsolute(buildDir) || !Array.isArray(build?.assets))) {
    throw new Error('Invalid desktop-build receipt');
  }
  const buildAssets = (build?.assets ?? []) as DesktopAssetDigest[];

  const verifyDir = async (dir: string, assets: readonly DesktopAssetDigest[], count = 3): Promise<boolean> => {
    if (!isAbsolute(dir) || assets.length !== count) return false;
    for (const { name, sha256 } of assets) {
      if (!SAFE_ASSET_RE.test(name)) return false;
      const full = join(dir, name);
      if (!existsSync(full)) return false;
      if ((await desktopDigest(full, 'sha256', 'hex')).toLowerCase() !== sha256.toLowerCase()) return false;
    }
    return true;
  };

  const signOut = context.outputs['desktop-win-sign'];
  const approval = context.outputs['approve-win-signed-upload'];
  if (!signOut || typeof signOut.outcome !== 'string') throw new Error('Missing or unreadable desktop-win-sign record');
  if (signOut.outcome === 'ok' && (!approval || typeof approval.outcome !== 'string')) throw new Error('Missing or unreadable approve-win-signed-upload record');
  const approved = approval?.outcome === 'approved' || approval?.outcome === 'ok';
  const hasRequiredDesktopFiles = (assets: readonly DesktopAssetDigest[], exe = /\.exe$/): boolean =>
    assets.length === 3
    && assets.some((asset) => asset.name.endsWith('.dmg'))
    && assets.some((asset) => exe.test(asset.name))
    && assets.some((asset) => asset.name === releasePolicy.notice_file);
  if (
    approved
    && signOut?.outcome === 'ok'
    && hasVerifiedWindowsSignature(signOut)
    && signOut.version === manifest.version
    && signOut.commit === manifest.sourceCommit
    && typeof signOut.assetsDir === 'string'
    && Array.isArray(signOut.assets)
  ) {
    const signedAssets = signOut.assets as DesktopAssetDigest[];
    if ((macFailed ? signedAssets.length === 1 && signedAssets[0]?.name.endsWith('.exe') : hasRequiredDesktopFiles(signedAssets)) && await verifyDir(signOut.assetsDir, signedAssets, macFailed ? 1 : 3)) {
      return {
        signed: true,
        assetsDir: signOut.assetsDir,
        assets: signedAssets,
        reason: 'crown-approved-signed-windows-installer',
      };
    }
  }

  if (signOut.outcome === 'ok' && approved) throw new Error('Signed Windows receipt or staged assets are invalid');
  if (macFailed) return { signed: false, assetsDir: '', assets: [], reason: String(signOut?.fallbackReason ?? signOut?.summary ?? 'Windows signing unavailable') };
  if (!hasRequiredDesktopFiles(buildAssets, UNSIGNED_EXE)) {
    throw new Error('Desktop build must contain both installers and the signing notice');
  }
  if (!(await verifyDir(buildDir, buildAssets))) {
    throw new Error('Desktop asset changed after build');
  }
  const reason = approval?.outcome === 'rejected' || approval?.outcome === 'fail'
    ? 'crown-approval-rejected'
    : approval?.outcome === 'error' || approval?.outcome === 'timeout'
      ? 'crown-approval-timeout-or-error'
      : signOut?.fallbackReason
        ? `win-sign-failed:${String(signOut.fallbackReason)}`
        : signOut?.causeKind ? String(signOut.causeKind) : 'no-signed-windows-installer';
  return {
    signed: false,
    assetsDir: buildDir,
    assets: buildAssets.filter(asset => asset.name.endsWith('.dmg')),
    reason,
  };
}

/** Written once the rest of the release has finished without a signed Windows installer. */
export function windowsPendingPath(context: GraphContext): string {
  return join(nodeOutput(context, 'prepare', 'out'), 'desktop-win-pending.json');
}

/** Last release visit: name the missing Windows signature and leave the run resumable for Windows only. */
export function runDesktopWinVerdict(context: GraphContext) {
  if (context.nodeId !== 'desktop-win-verdict') throw new Error('Wrong desktop-win-verdict graph visit');
  const upload = context.outputs['desktop-assets-upload'], pending = windowsPendingPath(context);
  const causeKind = String(upload?.uploadReason ?? 'no-signed-windows-installer');
  if (upload?.signed === true || causeKind === 'crown-approval-rejected') {
    rmSync(pending, { force: true });
    return { outcome: 'ok' as const, verdict: 'pass' as const, signed: upload?.signed === true,
      summary: upload?.signed === true ? 'Signed Windows installer published' : `Windows skipped (${causeKind})` };
  }
  // ps1-encoding: not-ps1 pending release JSON record
  writeFileSync(pending, JSON.stringify({ runId: context.runId, causeKind }));
  return { outcome: 'fail' as const, verdict: 'fail' as const, signed: false, causeKind,
    summary: `Windows held (${causeKind}). The rest of the release finished and the last signed Windows version stays live. Resume Windows only: eln release resume --run ${context.runId} --from desktop-win-sign` };
}

if (import.meta.main) {
  try {
    const context = readGraphContext();
    // Release command bindings require a -node.ts entry point.
    if (context.nodeId === 'desktop-win-feed-stage' || context.nodeId === 'desktop-feed-publish') {
      const { runWindowsFeedNode } = await import('./desktop-win-feed-stage.js');
      process.exitCode = await runWindowsFeedNode(context);
    } else if (context.nodeId === 'desktop-win-verdict') process.exitCode = finishNode('desktop-win-verdict', context.input.version, runDesktopWinVerdict(context));
    else process.exitCode = finishNode('desktop-win-sign', context.input.version, await runDesktopWinSign(context) as unknown as Record<string, unknown> & { outcome: NodeOutcome; verdict: NodeVerdict; summary: string });
  } catch (error) {
    process.exitCode = finishNode('desktop-win-sign', '', error instanceof SigningLeaseError
      ? { outcome: 'fail', verdict: 'fail', signed: false, causeKind: error.causeKind, summary: error.message } : errorResult(error));
  }
}
