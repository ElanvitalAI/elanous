// WIN-DOCTOR-NODE-NATIVE — Windows native (no WSL, non-admin) user-space Node.js Active LTS adapter.
// Single source of truth for version, distribution base URL, SHASUMS256 verification, install root and timeouts:
// graphs/policies/subscription-sign-in.yaml (`node.win_native`).
import { spawnWindowsPowerShell } from './win-powershell-child.cjs';
import { spawnSync } from 'node:child_process';
import { whereHits } from './win-where.js';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, win32 } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { codexMcpPaths } from '../kit/compute-grant/codex-mcp-setup.js';
import { detectLocale } from '../expression/locale.js';
import { findPartSync, type RepairPolicy } from '../../apps/desktop/src/doctor-remedy.js';
import { packageVersion } from '../version/code-revision.js';

export type WinNodeArch = 'x64' | 'arm64';
export type WinNodeSource = 'system' | 'nvm-windows' | 'elanous' | 'none';

export interface WinNativeNodePolicy {
  minMajor: number;
  version: string;
  lts: string;
  distBaseUrl: string;
  shasumsFile: string;
  shasumsSigFile: string;
  archiveTemplate: string;
  installRelDir: string;
  supportedArches: readonly WinNodeArch[];
  sha256: Partial<Record<WinNodeArch, string>>;
  systemPaths: readonly string[];
  nvmEnvVars: readonly string[];
  nvmPaths: readonly string[];
  timeoutsMs: { download: number; probe: number; broadcast: number };
}

export interface WinNodeProbeResult {
  freshPath: string | null;
  managedInUserPath: boolean;
  installed: boolean;
  source: WinNodeSource;
  path: string | null;
  dir: string | null;
  version: string | null;
  onPath: boolean;
  inUserPath: boolean;
  belowMinimum: boolean;
  matchesPolicyVersion: boolean;
  policyVersion: string;
  installDir: string | null;
}

export function isUsableExternalWinNode(probe: WinNodeProbeResult): boolean {
  return probe.installed && probe.onPath && probe.version != null && !probe.belowMinimum
    && (probe.source === 'system' || probe.source === 'nvm-windows');
}

export interface WinNodeCommandResult {
  code: number;
  stdout: string;
  stderr?: string;
}

export interface WinNodeInstallDeps {
  platform?: NodeJS.Platform;
  arch?: string;
  env?: Readonly<Record<string, string | undefined>>;
  exists?: (path: string) => boolean;
  run?: (cmd: string, args: readonly string[], env?: Readonly<Record<string, string | undefined>>) => WinNodeCommandResult | null;
  getUserPath?: () => string | null;
  /** `kind` = the value kind to keep (REG_SZ stays REG_SZ · absent or REG_EXPAND_SZ → ExpandString). */
  setUserPath?: (value: string, kind?: WinUserPathKind) => boolean;
  broadcastEnvChange?: () => boolean;
  fetchText?: (url: string) => { ok: true; text: string } | { ok: false; error: string };
  fetchBytes?: (url: string) => { ok: true; bytes: Uint8Array } | { ok: false; error: string };
  verifySignature?: (shasumsText: string, sigBytes: Uint8Array) => boolean | null;
  extractZip?: (zipPath: string, destDir: string) => { ok: boolean; error?: string };
  installExtractedDir?: (srcDir: string, destDir: string) => { ok: boolean; error?: string };
  mkdtemp?: (prefix: string) => string;
  writeFile?: (path: string, data: Uint8Array | string) => void;
  removeTree?: (path: string) => void;
  /** Rename a directory (quarantine / restore). Defaults to fs.renameSync. */
  renameDir?: (from: string, to: string) => void;
  now?: () => number;
  pathAdded?: readonly string[];
  policyPath?: string;
  locale?: 'en' | 'ko';
  /** DOCTOR-REMEDY-CATALOG (12-18 14:5x): the node zip as a signed repair part (our Seoul CDN → GitHub) before nodejs.org.
   *  Returns the verified zip (sha256 from the Ed25519-signed manifest) or null → the official road. Default: the shared
   *  door over curl.exe when no fetch is injected. */
  remedyZip?: (arch: WinNodeArch, policy: WinNativeNodePolicy) => { path: string; sha256: string; from: string } | null;
  /** Isolated-host dependencies; ordinary installations use the shipped policy, store and package version. */
  repairPolicy?: RepairPolicy;
  repairStore?: string;
  appVersion?: () => string;
  onRepairLine?: (line: string) => void;
}

export type WinNodeFailureReason =
  | 'unsupported-platform'
  | 'unsupported-arch'
  | 'missing-localappdata'
  | 'shasums-failed'
  | 'signature-failed'
  | 'download-failed'
  | 'checksum-mismatch'
  | 'extract-failed'
  | 'path-failed'
  | 'verify-failed';

export interface WinNodeInstallResult {
  ok: boolean;
  status: 'installed' | 'already-present' | 'path-updated' | 'failed';
  source: WinNodeSource;
  version: string | null;
  installDir: string | null;
  nodePath: string | null;
  downloaded: boolean;
  checksumVerified: boolean;
  signatureVerified: boolean | null;
  pathUpdated: boolean;
  pathBroadcast: boolean;
  adminRequired: false;
  wslRequired: false;
  reason?: WinNodeFailureReason;
  detail: string;
  nextAction?: string;
}

const DEFAULT_POLICY_PATH = join(import.meta.dir, '../../graphs/policies/subscription-sign-in.yaml');

function requireString(v: unknown, field: string): string {
  if (typeof v !== 'string' || !v.trim()) throw new Error(`win-native node policy: ${field} missing`);
  return v.trim();
}

function requireStringList(v: unknown, field: string): string[] {
  if (!Array.isArray(v) || v.length === 0 || !v.every((x) => typeof x === 'string' && x.trim())) {
    throw new Error(`win-native node policy: ${field} must be a non-empty string list`);
  }
  return v.map((x) => x.trim());
}

function clampTimeout(v: unknown, min: number, max: number, field: string): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`win-native node policy: ${field} must be a number`);
  return Math.min(max, Math.max(min, Math.trunc(v)));
}

export function loadWinNativeNodePolicy(policyPath: string = DEFAULT_POLICY_PATH): WinNativeNodePolicy {
  const raw = (parseYaml(readFileSync(policyPath, 'utf8')) ?? {}) as { node?: { win_native?: Record<string, unknown> } };
  const wn = raw.node?.win_native;
  if (!wn || typeof wn !== 'object') throw new Error('win-native node policy: node.win_native section missing');

  const distBaseUrl = requireString(wn.dist_base_url, 'dist_base_url').replace(/\/+$/, '');
  if (!distBaseUrl.startsWith('https://')) throw new Error('win-native node policy: dist_base_url must use https://');

  const bounds = (wn.timeout_bounds_ms ?? {}) as Record<string, unknown>;
  const minMs = typeof bounds.min === 'number' && Number.isFinite(bounds.min) && bounds.min > 0 ? Math.trunc(bounds.min) : 0;
  const maxMs = typeof bounds.max === 'number' && Number.isFinite(bounds.max) && bounds.max >= minMs ? Math.trunc(bounds.max) : 0;
  if (!minMs || !maxMs) throw new Error('win-native node policy: timeout_bounds_ms.min/max invalid');

  const timeouts = (wn.timeouts_ms ?? {}) as Record<string, unknown>;
  const arches = requireStringList(wn.supported_arches, 'supported_arches').filter(
    (a): a is WinNodeArch => a === 'x64' || a === 'arm64',
  );
  if (!arches.length) throw new Error('win-native node policy: supported_arches empty');

  const rawSha = (wn.sha256 ?? {}) as Record<string, unknown>;
  const sha256: Partial<Record<WinNodeArch, string>> = {};
  for (const arch of arches) {
    const digest = rawSha[arch];
    if (typeof digest === 'string' && /^[0-9a-f]{64}$/i.test(digest.trim())) {
      sha256[arch] = digest.trim().toLowerCase();
    }
  }

  const version = requireString(wn.version, 'version');
  const minMajor = wn.min_major;
  if (typeof minMajor !== 'number' || !Number.isSafeInteger(minMajor) || minMajor <= 0 ||
      !(Number(version.slice(1).split('.')[0]) >= minMajor)) {
    throw new Error('win-native node policy: invalid min_major or version');
  }
  return {
    version, minMajor,
    lts: requireString(wn.lts, 'lts'),
    distBaseUrl,
    shasumsFile: requireString(wn.shasums_file, 'shasums_file'),
    shasumsSigFile: requireString(wn.shasums_sig_file, 'shasums_sig_file'),
    archiveTemplate: requireString(wn.archive_template, 'archive_template'),
    installRelDir: requireString(wn.install_rel_dir, 'install_rel_dir'),
    supportedArches: arches,
    sha256,
    systemPaths: requireStringList(wn.system_paths, 'system_paths'),
    nvmEnvVars: requireStringList(wn.nvm_env_vars, 'nvm_env_vars'),
    nvmPaths: requireStringList(wn.nvm_paths, 'nvm_paths'),
    timeoutsMs: {
      download: clampTimeout(timeouts.download, minMs, maxMs, 'timeouts_ms.download'),
      probe: clampTimeout(timeouts.probe, minMs, maxMs, 'timeouts_ms.probe'),
      broadcast: clampTimeout(timeouts.broadcast, minMs, maxMs, 'timeouts_ms.broadcast'),
    },
  };
}

export function normalizeWinPathKey(value: string): string {
  const cleaned = value.trim().replace(/^"(.*)"$/, '$1');
  if (!cleaned) return '';
  return win32.normalize(cleaned).replace(/[\\/]+$/, '').toLowerCase();
}

export function expandWinEnvPath(template: string, env: Readonly<Record<string, string | undefined>>): string | null {
  let missing = false;
  const out = template.replace(/%([^%]+)%/g, (_m, name: string) => {
    const exact = env[name];
    if (exact && exact.trim()) return exact.trim();
    const upper = name.toUpperCase();
    const found = Object.entries(env).find(([k, v]) => k.toUpperCase() === upper && typeof v === 'string' && v.trim());
    if (!found || !found[1]) {
      missing = true;
      return '';
    }
    return found[1].trim();
  });
  return missing ? null : win32.normalize(out);
}

export function winNativeNodeArch(arch: string = process.arch, policy: WinNativeNodePolicy = loadWinNativeNodePolicy()): WinNodeArch | null {
  const normalized = arch.toLowerCase();
  const mapped: WinNodeArch | null = normalized === 'x64' || normalized === 'amd64'
    ? 'x64'
    : normalized === 'arm64' ? 'arm64' : null;
  return mapped && policy.supportedArches.includes(mapped) ? mapped : null;
}

export function winNativeNodeInstallDir(
  env: Readonly<Record<string, string | undefined>>,
  policy: WinNativeNodePolicy = loadWinNativeNodePolicy(),
): string | null {
  const raw = env.LOCALAPPDATA ?? Object.entries(env).find(([k]) => k.toUpperCase() === 'LOCALAPPDATA')?.[1];
  const localAppData = raw?.trim();
  if (!localAppData || !win32.isAbsolute(localAppData)) return null;
  return win32.join(localAppData, policy.installRelDir);
}

export function winNativeNodeUrls(arch: WinNodeArch, policy: WinNativeNodePolicy = loadWinNativeNodePolicy()) {
  const archiveName = policy.archiveTemplate.replace('{version}', policy.version).replace('{arch}', arch);
  const extractedRootName = archiveName.replace(/\.zip$/i, '');
  return {
    archiveName,
    extractedRootName,
    archiveUrl: `${policy.distBaseUrl}/${policy.version}/${archiveName}`,
    shasumsUrl: `${policy.distBaseUrl}/${policy.version}/${policy.shasumsFile}`,
    shasumsSigUrl: `${policy.distBaseUrl}/${policy.version}/${policy.shasumsSigFile}`,
  };
}

/** Parse official Node.js SHASUMS256.txt (`<64-hex>  <filename>`). */
export function parseShasums256(text: string, filename: string): string | null {
  const target = filename.trim();
  for (const rawLine of text.split(/\r?\n/)) {
    const match = /^([0-9a-f]{64})\s+\*?(.+?)\s*$/i.exec(rawLine.trim());
    if (match && match[2] === target) return match[1]!.toLowerCase();
  }
  return null;
}

/** Merge a directory into Windows User PATH with zero duplicates (case/slash insensitive). Raw entries stay byte-for-byte;
 *  with `env` (pass it only for a REG_EXPAND_SZ value — Windows never expands %VAR% in REG_SZ), an unexpanded entry
 *  (`%USERPROFILE%\.cargo\bin`) that resolves to `dir` also counts as present. */
export function mergeUserPathEntry(currentUserPath: string, dir: string, env?: Readonly<Record<string, string | undefined>>): { next: string; updated: boolean; alreadyPresent: boolean } {
  const targetKey = normalizeWinPathKey(dir);
  const alreadyPresent = currentUserPath.split(';').some(entry => normalizeWinPathKey(entry) === targetKey ||
    (!!env && entry.includes('%') && normalizeWinPathKey(expandWinEnvPath(entry, env) ?? '') === targetKey));
  if (!targetKey || alreadyPresent) return { next: currentUserPath, updated: false, alreadyPresent };
  return { next: currentUserPath ? dir + ';' + currentUserPath : dir, updated: true, alreadyPresent: false };
}

/** A directory that may become ONE user-PATH entry: drive (`C:\\x`) or UNC (`\\\\server\\share\\x`) absolute, and no `;`
 *  (would split into two entries), quote or control character. Same absolute rule as #47506 isFixedWinPathEntry
 *  (to be merged into one predicate when both land). */
export function isWinUserPathDir(dir: string): boolean {
  if (!dir || /[;"\x00-\x1f\x7f]/.test(dir) || dir !== dir.trim()) return false;
  // Root = drive (`C:\\`) or UNC server + share; every name after it is free of the Windows-forbidden <>:"|?* (so `C:\\a:b` fails).
  const root = /^(?:[A-Za-z]:[\\/]|[\\/]{2}[^\\/<>:"|?*]+[\\/][^\\/<>:"|?*]+)/.exec(dir);
  return !!root && !/[<>:"|?*]/.test(dir.slice(root[0].length));
}

/** WIN-ONBOARD-USER-PATH-EXPAND-SZ — the fix line for a directory missing from the user PATH. A real command
 *  (`elanous doctor --user-path`) that runs ensureWinUserPathDir; the onboarding fix runner runs it in process. */
export const winUserPathFixLine = (dir: string): string => `elanous doctor --user-path "${dir}"`;

/** The directory of a {@link winUserPathFixLine} line — null for any other line. */
export function parseWinUserPathFixLine(line: string): string | null {
  const m = /^elanous doctor --user-path "([^"]+)"$/.exec(line.trim());
  return m?.[1] && isWinUserPathDir(m[1]) ? m[1] : null;
}

function defaultRun(timeoutMs: number) {
  return (cmd: string, args: readonly string[], env?: Readonly<Record<string, string | undefined>>): WinNodeCommandResult | null => {
    const r = spawnSync(cmd, [...args], {
      encoding: 'utf8',
      timeout: timeoutMs,
      windowsHide: true,
      ...(env ? { env: env as NodeJS.ProcessEnv } : {}),
    });
    if (r.error || r.status === null) return null;
    return { code: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
  };
}

export type WinUserPathKind = 'ExpandString' | 'String';

/** HKCU\Environment Path as stored: raw text (never expanded) ⊕ value kind (null = no value · or a caller that cannot tell). */
function readUserPathValue(run: NonNullable<WinNodeInstallDeps['run']>, env: NonNullable<WinNodeInstallDeps['env']>, get?: WinNodeInstallDeps['getUserPath']): { raw: string; kind: WinUserPathKind | null } | null {
  try {
    if (get) {
      const raw = get();
      return raw === null ? null : { raw, kind: null };
    }
    const script = [
      "$ErrorActionPreference = 'Stop'",
      "[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)",
      "$key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment')",
      // A profile without HKCU\Environment has no Path yet — not a read failure.
      "if ($null -eq $key) { exit 0 }",
      "$value = $key.GetValue('Path', $null, 'DoNotExpandEnvironmentNames')",
      "if ($null -eq $value) { if ($key.GetValueNames() -contains 'Path') { exit 1 }; exit 0 }",
      "if ($value -isnot [string]) { exit 1 }",
      "[Console]::Write($key.GetValueKind('Path').ToString() + [char]10 + $value)",
    ].join('; ');
    const r = spawnWindowsPowerShell(run, ['-NoProfile', '-NonInteractive', '-Command', script], env);
    if (!r || r.code !== 0) return null;
    const m = /^(ExpandString|String)\n/.exec(r.stdout);
    return m ? { raw: r.stdout.slice(m[0].length), kind: m[1] as WinUserPathKind } : { raw: r.stdout, kind: null };
  } catch {
    return null;
  }
}

function readUserPath(run: NonNullable<WinNodeInstallDeps['run']>, env: NonNullable<WinNodeInstallDeps['env']>, get?: WinNodeInstallDeps['getUserPath']): string | null {
  return readUserPathValue(run, env, get)?.raw ?? null;
}

function defaultSetUserPath(
  run: NonNullable<WinNodeInstallDeps['run']>,
  env: Readonly<Record<string, string | undefined>>,
  nextPath: string,
  kind: WinUserPathKind = 'ExpandString',
): boolean {
  // A runner that drops the env overlay must not blank the user's PATH: an empty value is never written.
  if (!nextPath) return false;
  const r = spawnWindowsPowerShell(
    run,
    ['-NoProfile', '-NonInteractive', '-Command', [
      "$ErrorActionPreference = 'Stop'",
      "if ([string]::IsNullOrEmpty($env:ELANOUS_WIN_NODE_USER_PATH)) { exit 3 }",
      // CreateSubKey opens HKCU\Environment writable and creates it when the profile has none (OpenSubKey would be $null).
      "$key = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('Environment')",
      "$kind = if ($env:ELANOUS_WIN_NODE_USER_PATH_KIND -eq 'String') { 'String' } else { 'ExpandString' }",
      "$key.SetValue('Path', $env:ELANOUS_WIN_NODE_USER_PATH, $kind)",
    ].join('; ')],
    { ...env, ELANOUS_WIN_NODE_USER_PATH: nextPath, ELANOUS_WIN_NODE_USER_PATH_KIND: kind },
  );
  return !!r && r.code === 0;
}

/** Broadcast WM_SETTINGCHANGE ("Environment") so new terminals, Explorer, Codex Desktop and Codex CLI pick up User PATH. */
export function broadcastWinEnvChange(
  deps: Pick<WinNodeInstallDeps, 'broadcastEnvChange' | 'run' | 'env'> = {},
  policy: WinNativeNodePolicy = loadWinNativeNodePolicy(),
): boolean {
  if (deps.broadcastEnvChange) return deps.broadcastEnvChange();
  const run = deps.run ?? defaultRun(policy.timeoutsMs.broadcast);
  const timeout = policy.timeoutsMs.broadcast;
  const script = [
    '$sig = \'[DllImport("user32.dll", SetLastError=true, CharSet=CharSet.Auto)] public static extern IntPtr SendMessageTimeout(IntPtr hWnd, uint Msg, UIntPtr wParam, string lParam, uint fuFlags, uint uTimeout, out UIntPtr lpdwResult);\'',
    '$u32 = Add-Type -MemberDefinition $sig -Name "Win32EnvBroadcast" -Namespace "Elanous" -PassThru',
    '$res = [UIntPtr]::Zero',
    `[void]$u32::SendMessageTimeout([IntPtr]0xffff, 0x001A, [UIntPtr]::Zero, "Environment", 2, ${timeout}, [ref]$res)`,
  ].join('; ');
  const r = spawnWindowsPowerShell(run, ['-NoProfile', '-NonInteractive', '-Command', script], deps.env);
  return !!r && r.code === 0;
}

/** The one door for adding a directory to HKCU\Environment Path (Node, Rust · WIN-RUST-USER-PATH-EXPAND-SZ): read the raw
 *  value (DoNotExpandEnvironmentNames) and its kind, prepend only when absent (%VAR% entries count only in REG_EXPAND_SZ),
 *  write back with the same kind (a missing value or key is created as REG_EXPAND_SZ), then WM_SETTINGCHANGE.
 *  Never `[Environment]::SetEnvironmentVariable('Path', …, 'User')` — that stores REG_SZ with every %VAR% frozen. */
export function ensureWinUserPathDir(
  dir: string,
  deps: Pick<WinNodeInstallDeps, 'getUserPath' | 'setUserPath' | 'broadcastEnvChange' | 'run' | 'env'> = {},
  policy: WinNativeNodePolicy = loadWinNativeNodePolicy(),
): { ok: boolean; updated: boolean; alreadyPresent: boolean; broadcast: boolean; userPath: string; error?: string } {
  if (!isWinUserPathDir(dir)) {
    return { ok: false, updated: false, alreadyPresent: false, broadcast: false, userPath: '', error: 'not a single absolute directory' };
  }
  const run = deps.run ?? defaultRun(policy.timeoutsMs.probe);
  const env = deps.env ?? process.env;
  const value = readUserPathValue(run, env, deps.getUserPath);
  if (value === null) {
    return { ok: false, updated: false, alreadyPresent: false, broadcast: false, userPath: '', error: 'could not read user PATH' };
  }
  const current = value.raw;
  // REG_SZ: Windows hands %USERPROFILE%\x to programs literally, so only a REG_EXPAND_SZ entry may match after expansion.
  const merged = mergeUserPathEntry(current, dir, value.kind === 'ExpandString' ? env : undefined);
  const kind: WinUserPathKind = value.kind === 'String' ? 'String' : 'ExpandString';
  if (merged.alreadyPresent) {
    return { ok: true, updated: false, alreadyPresent: true, broadcast: false, userPath: merged.next };
  }
  const wrote = deps.setUserPath
    ? deps.setUserPath(merged.next, kind)
    : defaultSetUserPath(run, env, merged.next, kind);
  if (!wrote) {
    return { ok: false, updated: false, alreadyPresent: false, broadcast: false, userPath: current, error: 'could not write user PATH' };
  }
  const broadcast = broadcastWinEnvChange({ ...deps, run, env }, policy);
  return { ok: true, updated: true, alreadyPresent: false, broadcast, userPath: merged.next };
}

function classifyWinNodeSource(
  nodePath: string,
  env: Readonly<Record<string, string | undefined>>,
  installDir: string | null,
  policy: WinNativeNodePolicy,
): Exclude<WinNodeSource, 'none'> {
  const key = normalizeWinPathKey(nodePath);
  if (installDir) {
    const dirKey = normalizeWinPathKey(installDir);
    if (key === `${dirKey}\\node.exe` || key.startsWith(`${dirKey}\\`)) return 'elanous';
  }
  for (const envVar of policy.nvmEnvVars) {
    const raw = env[envVar] ?? Object.entries(env).find(([k]) => k.toUpperCase() === envVar.toUpperCase())?.[1];
    if (raw && raw.trim()) {
      const nvmKey = normalizeWinPathKey(raw);
      if (nvmKey && (key === `${nvmKey}\\node.exe` || key.startsWith(`${nvmKey}\\`))) return 'nvm-windows';
    }
  }
  for (const template of policy.nvmPaths) {
    const expanded = expandWinEnvPath(template, env);
    if (expanded && normalizeWinPathKey(expanded) === key) return 'nvm-windows';
  }
  if (/\\nvm(?:4w)?\\/i.test(nodePath)) return 'nvm-windows';
  return 'system';
}

function parseNodeVersion(stdout: string | undefined): string | null {
  const line = (stdout ?? '').split(/\r?\n/)[0]?.trim() ?? '';
  const match = /^(v?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/.exec(line);
  if (!match) return null;
  return match[1]!.startsWith('v') ? match[1]! : `v${match[1]!}`;
}

function withPath(env: NonNullable<WinNodeInstallDeps['env']>, path: string) {
  const copy = { ...env };
  for (const key of Object.keys(copy)) if (key.toUpperCase() === 'PATH') delete copy[key];
  return { ...copy, PATH: path };
}

function preferDir(dir: string, path: string): string {
  const key = normalizeWinPathKey(dir);
  return [dir, ...path.split(';').filter(entry => entry && normalizeWinPathKey(entry) !== key)].join(';');
}

/** Shared by the shell runner and doctor, including explicit child PATH overrides. */
export function winNodeChildPath(parent: NonNullable<WinNodeInstallDeps['env']>, path: string,
  exists = (p: string) => existsSync(p), policy = loadWinNativeNodePolicy(),
  run: NonNullable<WinNodeInstallDeps['run']> = defaultRun(policy.timeoutsMs.probe)): string {
  const dir = winNativeNodeInstallDir(parent, policy);
  if (!dir) return path;
  const managed = win32.join(dir, 'node.exe');
  if (!exists(managed)) return path;
  const env = withPath(parent, path);
  const current = whereNode(run, env, exists);
  if (current) {
    if (normalizeWinPathKey(current) === normalizeWinPathKey(managed)) return path;
    const probe = run(current, ['-v'], env);
    const version = probe?.code === 0 && parseNodeVersion(probe.stdout);
    if (!version || Number(version.slice(1).split('.')[0]) >= policy.minMajor) return path;
  }
  const probe = run(managed, ['-v'], env);
  return probe?.code === 0 && parseNodeVersion(probe.stdout) === policy.version ? preferDir(dir, path) : path;
}

function freshShellPath(run: NonNullable<WinNodeInstallDeps['run']>, env: NonNullable<WinNodeInstallDeps['env']>): string | null {
  const script = [
    "$ErrorActionPreference = 'Stop'",
    "[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)",
    "$machine = [Environment]::GetEnvironmentVariable('Path','Machine')",
    "$user = [Environment]::GetEnvironmentVariable('Path','User')",
    "[Console]::Write((@($machine,$user) | Where-Object { $_ }) -join ';')",
  ].join('; ');
  const result = spawnWindowsPowerShell(run, ['-NoProfile', '-NonInteractive', '-Command', script], env);
  return result?.code === 0 ? result.stdout : null;
}

function whereNode(run: NonNullable<WinNodeInstallDeps['run']>, env: NonNullable<WinNodeInstallDeps['env']>, exists?: (path: string) => boolean) {
  const result = run('where', ['node'], env);
  if (result?.code !== 0) return null;
  // where.exe lists the current directory before PATH; a PATH resolution must not be decided by the shell's cwd
  // (a stray node.exe there made the MCP path check fail on a healthy install · Skydive 12-17 실기).
  // Relative PATH entries (`.` · `bin`) are ignored on purpose: they resolve against whatever the cwd is, the same
  // hijack as above. A Node found only through one is not trusted as external Node → the managed install is used
  // (over-install, never a wrong Node · OP 12-17 r1c 결정).
  const pathDirs = new Set(absolutePathEntries(env).map(d => normalizeWinPathKey(win32.resolve(d))));
  return whereHits(result.stdout, 'node', env, exists).find(hit => pathDirs.has(normalizeWinPathKey(win32.dirname(hit)))) ?? null;
}

function pathEntries(env: Readonly<Record<string, string | undefined>>): string[] {
  return (env.PATH ?? env.Path ?? '').split(';').map(d => d.trim().replace(/^"(.*)"$/, '$1')).filter(Boolean);
}

function absolutePathEntries(env: Readonly<Record<string, string | undefined>>): string[] {
  return pathEntries(env).filter(d => win32.isAbsolute(d));
}

/** PATH entries that are relative (`.` · `bin` · `C:foo`) — ignored when resolving Node (see whereNode). */
export function relativeWinPathEntries(env: Readonly<Record<string, string | undefined>>): string[] {
  const absolute = new Set(absolutePathEntries(env));
  return pathEntries(env).filter(d => !absolute.has(d));
}

export function detectWinNativeNode(
  deps: Pick<WinNodeInstallDeps, 'env' | 'exists' | 'run' | 'getUserPath' | 'pathAdded' | 'policyPath'> = {},
  policy: WinNativeNodePolicy = loadWinNativeNodePolicy(deps.policyPath),
): WinNodeProbeResult {
  const env = deps.env ?? process.env;
  const exists = deps.exists ?? existsSync;
  const run = deps.run ?? defaultRun(policy.timeoutsMs.probe);
  const installDir = winNativeNodeInstallDir(env, policy);

  const freshPath = freshShellPath(run, env);
  const onPathExe = whereNode(run, freshPath === null ? env : withPath(env, freshPath), exists);
  const userPathRaw = readUserPath(run, env, deps.getUserPath);
  const managedInUserPath = !!installDir && !!userPathRaw?.split(';').some(
    entry => normalizeWinPathKey(entry) === normalizeWinPathKey(installDir));

  let nodePath: string | null = onPathExe;
  let source: WinNodeSource = 'none';

  if (nodePath) {
    source = classifyWinNodeSource(nodePath, env, installDir, policy);
  } else {
    const nvmHit = policy.nvmPaths
      .map((p) => expandWinEnvPath(p, env))
      .find((p): p is string => p !== null && exists(p));
    if (nvmHit) {
      nodePath = nvmHit;
      source = 'nvm-windows';
    } else {
      const sysHit = policy.systemPaths
        .map((p) => expandWinEnvPath(p, env))
        .find((p): p is string => p !== null && exists(p));
      if (sysHit) {
        nodePath = sysHit;
        source = 'system';
      } else if (installDir) {
        const managedExe = win32.join(installDir, 'node.exe');
        if (exists(managedExe)) {
          nodePath = managedExe;
          source = 'elanous';
        }
      }
    }
  }

  if (!nodePath) {
    return {
      freshPath, managedInUserPath,
      installed: false,
      source: 'none',
      path: null,
      dir: null,
      version: null,
      onPath: false,
      inUserPath: false,
      belowMinimum: false,
      matchesPolicyVersion: false,
      policyVersion: policy.version,
      installDir,
    };
  }

  const dir = win32.dirname(nodePath);
  const dirKey = normalizeWinPathKey(dir);
  const verRes = run(nodePath, ['-v'], env);
  const version = verRes && verRes.code === 0 ? parseNodeVersion(verRes.stdout) : null;

  const savedKeys = new Set(
    [...(userPathRaw ?? '').split(';'), ...(deps.pathAdded ?? [])]
      .map((entry) => normalizeWinPathKey(entry))
      .filter(Boolean),
  );
  const inUserPath = savedKeys.has(dirKey);
  const onPath = Boolean(onPathExe);

  return {
    freshPath, managedInUserPath,
    installed: true,
    source,
    path: nodePath,
    dir,
    version,
    onPath,
    inUserPath,
    belowMinimum: version !== null && Number(version.slice(1).split('.')[0]) < policy.minMajor,
    matchesPolicyVersion: version === policy.version,
    policyVersion: policy.version,
    installDir,
  };
}

const nextActionMessages = {
  en: {
    checksum: 'Checksum mismatch — retry `elanous doctor --fix --yes` on a clean network (nothing was installed).',
    download: 'Download failed — check network/proxy settings and retry `elanous doctor --fix --yes`.',
    signature: 'SHASUMS256 signature verification failed — check your GPG keyring or network and retry `elanous doctor --fix --yes`.',
    extract: 'Zip extraction failed — free disk space in %LOCALAPPDATA% and retry `elanous doctor --fix --yes`.',
    path: 'User PATH update failed — add %LOCALAPPDATA%\\elanous\\tools\\node to your User PATH and open a new terminal.',
    verify: 'Installed Node failed verification — retry `elanous doctor --fix --yes`.',
    verifyQuarantined: 'The new Node.js failed verification and was moved aside (not deleted) — run `elanous doctor --fix --yes` again for a fresh download; if it repeats, check antivirus quarantine and free space in %LOCALAPPDATA%.',
    verifyRestored: 'The new Node.js failed verification and was moved aside; your previous working Node.js was restored — retry `elanous doctor --fix --yes` later; if it repeats, check antivirus quarantine in %LOCALAPPDATA%.',
    localAppData: 'LOCALAPPDATA is unset — run from a normal Windows user session and retry `elanous doctor --fix --yes`.',
    arch: 'Unsupported Windows CPU architecture — install Node.js LTS manually from https://nodejs.org.',
  },
  ko: {
    checksum: '체크섬 불일치 — 네트워크 상태를 확인한 뒤 `elanous doctor --fix --yes` 를 다시 실행하세요(설치된 파일 없음).',
    download: '다운로드 실패 — 네트워크·프록시를 확인한 뒤 `elanous doctor --fix --yes` 를 다시 실행하세요.',
    signature: 'SHASUMS256 서명 검증 실패 — GPG 키링 또는 네트워크를 확인한 뒤 `elanous doctor --fix --yes` 를 다시 실행하세요.',
    extract: '압축 해제 실패 — %LOCALAPPDATA% 디스크 여유 공간을 확인한 뒤 `elanous doctor --fix --yes` 를 다시 실행하세요.',
    path: '사용자 PATH 갱신 실패 — 사용자 PATH 에 %LOCALAPPDATA%\\elanous\\tools\\node 를 추가하고 새 터미널을 여세요.',
    verify: '설치된 Node 확인 실패 — `elanous doctor --fix --yes` 를 다시 실행하세요.',
    verifyQuarantined: '새로 받은 Node.js 가 확인에 실패해 옆으로 옮겼습니다(삭제 안 함) — `elanous doctor --fix --yes` 를 다시 실행하면 새로 받습니다. 반복되면 백신 격리와 %LOCALAPPDATA% 여유 공간을 확인하세요.',
    verifyRestored: '새로 받은 Node.js 가 확인에 실패해 옆으로 옮기고, 이전에 잘 되던 Node.js 를 되돌려 두었습니다 — 나중에 `elanous doctor --fix --yes` 를 다시 실행하세요. 반복되면 %LOCALAPPDATA% 의 백신 격리를 확인하세요.',
    localAppData: 'LOCALAPPDATA 환경 변수가 없습니다 — 일반 Windows 사용자 세션에서 `elanous doctor --fix --yes` 를 다시 실행하세요.',
    arch: '지원하지 않는 Windows 아키텍처입니다 — https://nodejs.org 에서 Node.js LTS 를 직접 설치하세요.',
  },
} as const;

function nextActionFor(kind: keyof typeof nextActionMessages.en, locale: 'en' | 'ko'): string {
  return nextActionMessages[locale][kind];
}

function defaultFetchToFile(
  run: NonNullable<WinNodeInstallDeps['run']>,
  env: Readonly<Record<string, string | undefined>>,
  url: string,
  outPath: string,
): { ok: true } | { ok: false; error: string } {
  if (!url.startsWith('https://')) return { ok: false, error: `refused non-HTTPS URL: ${url}` };
  const r = run('curl.exe', ['-fsSL', '--retry', '2', '-o', outPath, url], env);
  if (!r || r.code !== 0) {
    return { ok: false, error: (r?.stderr ?? '').trim().split('\n').at(-1) || `curl.exe exit ${r?.code ?? 'error'}` };
  }
  return { ok: true };
}

function defaultExtractZip(
  run: NonNullable<WinNodeInstallDeps['run']>,
  env: Readonly<Record<string, string | undefined>>,
  zipPath: string,
  destDir: string,
): { ok: boolean; error?: string } {
  const r = spawnWindowsPowerShell(
    run,
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      'Expand-Archive -LiteralPath $env:ELANOUS_WIN_NODE_ZIP -DestinationPath $env:ELANOUS_WIN_NODE_EXTRACT_DIR -Force',
    ],
    { ...env, ELANOUS_WIN_NODE_ZIP: zipPath, ELANOUS_WIN_NODE_EXTRACT_DIR: destDir },
  );
  if (!r || r.code !== 0) {
    return { ok: false, error: (r?.stderr ?? '').trim().split('\n').at(-1) || `Expand-Archive exit ${r?.code ?? 'error'}` };
  }
  return { ok: true };
}

export function defaultInstallExtractedDir(
  srcDir: string, destDir: string, rename: (from: string, to: string) => void = renameSync,
): { ok: boolean; error?: string } {
  const backup = existsSync(destDir) ? destDir + '.old-' + randomUUID() : null;
  try {
    if (backup) rename(destDir, backup);
    try {
      rename(srcDir, destDir);
    } catch (error) {
      if (backup) rename(backup, destDir);
      throw error;
    }
    if (backup) rmSync(backup, { recursive: true, force: true });
    return { ok: true };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

export interface ManagedNodeHealth {
  ok: boolean;
  nodeVersion: string | null;
  npxOk: boolean;
  npmNotMeasured?: boolean;
  detail: string;
}

/** Child env for probing a managed install: its own dir first on PATH (npx.cmd resolves node through PATH). */
function managedProbeEnv(dir: string, parent: NonNullable<WinNodeInstallDeps['env']>) {
  return withPath(parent, preferDir(dir, parent.PATH ?? parent.Path ?? ''));
}

/** Observe a managed Node folder: files, `node -v`, `npx -v`. `wantVersion` null accepts any parseable version. */
export function diagnoseManagedNode(dir: string, deps: WinNodeInstallDeps, policy: WinNativeNodePolicy,
  wantVersion: string | null = policy.version): ManagedNodeHealth {
  const run = deps.run ?? defaultRun(policy.timeoutsMs.probe);
  const env = managedProbeEnv(dir, deps.env ?? process.env);
  const exists = deps.exists ?? existsSync;
  const missing = ['node.exe', 'npm.cmd', 'npx.cmd'].filter(file => !exists(win32.join(dir, file)));
  if (missing.length) return { ok: false, nodeVersion: null, npxOk: false, detail: `missing ${missing.join(', ')} in ${dir}` };
  // Run the managed files by absolute path: a bare `node`/`npx` resolves the current directory before PATH on Windows,
  // so a stray node.exe there could pass for a broken managed install (r1 should ①).
  const node = run(win32.join(dir, 'node.exe'), ['-v'], env);
  const nodeVersion = node?.code === 0 ? parseNodeVersion(node.stdout) : null;
  const npx = run('cmd', ['/d', '/c', win32.join(dir, 'npx.cmd'), '-v'], env);
  const npxOk = npx?.code === 0;
  if (!nodeVersion) return { ok: false, nodeVersion, npxOk, detail: `node -v exited ${node?.code ?? 'error'} in ${dir}` };
  if (wantVersion && nodeVersion !== wantVersion) {
    return { ok: false, nodeVersion, npxOk, detail: `node -v returned ${nodeVersion}, expected ${wantVersion}` };
  }
  if (!npxOk) return { ok: false, nodeVersion, npxOk, detail: `npx -v exited ${npx?.code ?? 'error'} in ${dir}` };
  const npm = run('cmd', ['/d', '/c', win32.join(dir, 'npm.cmd'), '-v'], env);
  if (!npm || (npm.code === 0 && !npm.stdout.trim())) return { ok: false, nodeVersion, npxOk, npmNotMeasured: true, detail: `npm not measured in ${dir}` };
  if (npm.code !== 0) return { ok: false, nodeVersion, npxOk, detail: `npm -v exited ${npm.code} in ${dir}` };
  return { ok: true, nodeVersion, npxOk, detail: `node ${nodeVersion}, npx and npm verified in ${dir}` };
}

export function verifyManagedNode(dir: string, deps: WinNodeInstallDeps, policy: WinNativeNodePolicy): boolean {
  return diagnoseManagedNode(dir, deps, policy).ok;
}

/** Move a managed folder aside (renamed, never deleted) so the next install starts clean. Returns the new path. */
function quarantineManagedDir(dir: string, tag: 'broken' | 'previous', deps: WinNodeInstallDeps): string {
  const exists = deps.exists ?? existsSync;
  const stamp = new Date((deps.now ?? Date.now)()).toISOString().replace(/\D/g, '').slice(0, 14);
  const base = `${dir}.${tag}-${stamp}`;
  let target = base;
  for (let i = 1; exists(target) || exists(win32.join(target, 'node.exe')); i++) target = `${base}-${i}`;
  (deps.renameDir ?? renameSync)(dir, target);
  return target;
}

/** Fresh shell and practice paths are separate observations. Never repair the Machine PATH. */
export function verifyWinNodePaths(probe: WinNodeProbeResult, deps: WinNodeInstallDeps,
  policy: WinNativeNodePolicy, repair = false): {
    unsupportedEnv?: string[];
    fresh: boolean; elanous: boolean; codex: boolean; ok: boolean; configUpdated?: boolean; userServers?: number;
  } {
  const dir = probe.installDir;
  const fresh = !!dir && probe.freshPath !== null && probe.onPath && probe.matchesPolicyVersion &&
    normalizeWinPathKey(probe.path ?? '') === normalizeWinPathKey(win32.join(dir, 'node.exe'));
  const failed = { fresh, elanous: false, codex: false, ok: false };
  if (!dir || !probe.managedInUserPath || probe.freshPath === null || !probe.onPath ||
      (!fresh && (!probe.belowMinimum || probe.source === 'elanous'))) return failed;
  const run = deps.run ?? defaultRun(policy.timeoutsMs.probe);
  const parent = deps.env ?? process.env;
  const matches = (path: string) => {
    const env = withPath(parent, path);
    const exe = whereNode(run, env, deps.exists);
    if (!exe || normalizeWinPathKey(exe) !== normalizeWinPathKey(win32.join(dir, 'node.exe'))) return false;
    const version = run(exe, ['-v'], env);
    return version?.code === 0 && parseNodeVersion(version.stdout) === policy.version;
  };
  const child = winNodeChildPath(parent, parent.PATH ?? parent.Path ?? '', deps.exists, policy, run);
  const elanous = matches(child) && verifyManagedNode(dir, deps, policy);
  if (!elanous) return failed;
  try {
    if (!parent.USERPROFILE && !parent.CODEX_HOME) return { ...failed, elanous };
    // Codex replaces the inherited PATH when a server declares its own.
    const { paths, changed, userServers, unsupportedEnv } = codexMcpPaths(parent.USERPROFILE ?? '', parent,
      repair ? current => preferDir(dir, current) : undefined);
    // Servers without an explicit PATH inherit the verified Elanous child PATH.
    const codex = paths.every(path => normalizeWinPathKey(path.split(';')[0]!) === normalizeWinPathKey(dir) && matches(path));
    return { fresh, elanous, codex, ok: codex, userServers, ...(changed ? { configUpdated: true } : {}),
      ...(!codex && unsupportedEnv.length ? { unsupportedEnv } : {}) };
  } catch {
    return { ...failed, elanous };
  }
}

/**
 * Install Node.js Active LTS into the user's LOCALAPPDATA directory on Windows native:
 * - No administrator privileges, no WSL, no bash/sh.
 * - Never modifies existing system Node or nvm-windows installations.
 * - Verifies SHASUMS256.txt (+ optional SHASUMS256.txt.sig when GPG verifier/keyring is available) before extraction.
 * - Deduplicates User PATH and broadcasts WM_SETTINGCHANGE for new terminals, Codex Desktop and Codex CLI.
 * - Idempotent on re-run (0 downloads, 0 PATH duplicates).
 */
export function installWinNativeNode(
  deps: WinNodeInstallDeps = {},
  policy: WinNativeNodePolicy = loadWinNativeNodePolicy(deps.policyPath),
): WinNodeInstallResult {
  const platform = deps.platform ?? process.platform;
  const env = deps.env ?? process.env;
  const locale: 'en' | 'ko' = deps.locale ?? (detectLocale(env as NodeJS.ProcessEnv) === 'ko' ? 'ko' : 'en');

  const fail = (
    reason: WinNodeFailureReason,
    detail: string,
    nextKind: keyof typeof nextActionMessages.en,
    extra: Partial<Pick<WinNodeInstallResult, 'downloaded' | 'checksumVerified' | 'signatureVerified' | 'installDir'>> = {},
  ): WinNodeInstallResult => ({
    ok: false,
    status: 'failed',
    source: 'none',
    version: null,
    installDir: extra.installDir ?? null,
    nodePath: null,
    downloaded: extra.downloaded ?? false,
    checksumVerified: extra.checksumVerified ?? false,
    signatureVerified: extra.signatureVerified ?? null,
    pathUpdated: false,
    pathBroadcast: false,
    adminRequired: false,
    wslRequired: false,
    reason,
    detail,
    nextAction: nextActionFor(nextKind, locale),
  });

  const verifyDetail = (servers: string[] | undefined, dir: string) => {
    if (!servers?.length) return 'Could not verify Elanous and Codex MCP Node paths';
    const names = servers.join(', ');
    return {
      en: `Cannot automatically repair the hand-edited env table for Codex MCP server ${names}. In config.toml, manually add ${dir} to the start of its env PATH.`,
      ko: `Codex MCP 서버 ${names}의 env 표는 손으로 편집된 형식이라 자동으로 수리할 수 없습니다. config.toml에서 해당 env PATH 맨 앞에 ${dir} 경로를 직접 넣으세요.`,
    }[locale];
  };

  if (platform !== 'win32') {
    return fail('unsupported-platform', `Windows native Node installer only runs on win32 (got ${platform})`, 'arch');
  }

  const probeRun = deps.run ?? defaultRun(policy.timeoutsMs.probe);
  const dlRun = deps.run ?? defaultRun(policy.timeoutsMs.download);
  const exists = deps.exists ?? existsSync;

  const probe = detectWinNativeNode({ ...deps, env, exists, run: probeRun }, policy);

  // Never touch existing system Node or nvm-windows installations.
  if (isUsableExternalWinNode(probe)) {
    return {
      ok: true,
      status: 'already-present',
      source: probe.source,
      version: probe.version,
      installDir: probe.dir,
      nodePath: probe.path,
      downloaded: false,
      checksumVerified: false,
      signatureVerified: null,
      pathUpdated: false,
      pathBroadcast: false,
      adminRequired: false,
      wslRequired: false,
      detail: `Node.js ${probe.version ?? ''} already present (${probe.source}) — untouched`.trim(),
    };
  }

  // A stale process PATH can still resolve an older external Node after a side-by-side install.
  const managedDir = probe.installDir;
  const managedExe = managedDir && win32.join(managedDir, 'node.exe');
  const managed = probe.belowMinimum && probe.source !== 'elanous' && managedExe && exists(managedExe)
    ? probeRun(managedExe, ['-v'], env) : null;
  const managedCandidate = !!managedDir && !!managedExe && ((probe.source === 'elanous' && probe.matchesPolicyVersion) ||
      (managed?.code === 0 && parseNodeVersion(managed.stdout) === policy.version));
  // A broken managed install (e.g. npx -v fails) is not a dead end: fall through to quarantine + re-download below.
  const existingHealth = managedDir && managedExe && exists(managedExe)
    ? diagnoseManagedNode(managedDir, { ...deps, env, run: probeRun }, policy, null) : null;
  if (existingHealth?.npmNotMeasured) return fail('verify-failed', existingHealth.detail, 'verify', { installDir: managedDir! });
  const managedHealth = managedCandidate ? existingHealth : null;
  if (managedHealth?.npmNotMeasured) return fail('verify-failed', managedHealth.detail, 'verify', { installDir: managedDir! });
  if (managedDir && managedExe && managedHealth?.ok) {
    const pathRes = ensureWinUserPathDir(managedDir, { ...deps, run: probeRun, env }, policy);
    if (!pathRes.ok) {
      return fail('path-failed', pathRes.error!, 'path', { installDir: managedDir });
    }
    const paths = verifyWinNodePaths(detectWinNativeNode(deps, policy), deps, policy, true);
    if (!paths.ok) return fail('verify-failed', verifyDetail(paths.unsupportedEnv, managedDir), 'verify',
      { installDir: probe.installDir, downloaded: false, checksumVerified: false });
    return {
      ok: true,
      status: pathRes.updated || paths.configUpdated ? 'path-updated' : 'already-present',
      source: 'elanous',
      version: policy.version,
      installDir: managedDir,
      nodePath: managedExe,
      downloaded: false,
      checksumVerified: false,
      signatureVerified: null,
      pathUpdated: pathRes.updated,
      pathBroadcast: pathRes.broadcast,
      adminRequired: false,
      wslRequired: false,
      detail: `Node.js ${policy.version} (elanous-managed) verified for Elanous and Codex MCP (fresh shell managed: ${paths.fresh})`,
    };
  }
  const brokenManagedDetail = managedHealth && !managedHealth.ok ? managedHealth.detail : null;

  const arch = winNativeNodeArch(deps.arch, policy);
  if (!arch) {
    return fail('unsupported-arch', `unsupported Windows architecture: ${deps.arch ?? process.arch}`, 'arch');
  }

  const installDir = winNativeNodeInstallDir(env, policy);
  if (!installDir) {
    return fail('missing-localappdata', 'LOCALAPPDATA is not set or not an absolute Windows path', 'localAppData');
  }

  const urls = winNativeNodeUrls(arch, policy);
  const parent = win32.dirname(installDir);
  let workDir: string;
  try {
    if (!deps.mkdtemp) mkdirSync(parent, { recursive: true });
    workDir = (deps.mkdtemp ?? mkdtempSync)(win32.join(parent, '.node-staging-'));
  } catch (error) {
    return fail('extract-failed', String(error), 'extract', { installDir });
  }
  const removeTree = deps.removeTree ?? ((p: string) => rmSync(p, { recursive: true, force: true }));
  const writeFile = deps.writeFile ?? ((p: string, data: Uint8Array | string) => writeFileSync(p, data));

  try {
    // 0. The same zip as a signed repair part from the mirrors (fast in Korea, open where nodejs.org is blocked).
    const repairLine = deps.onRepairLine ?? ((line: string) => { process.stderr.write(`${line}\n`); });
    const remedyZipFn = deps.remedyZip ?? (deps.fetchBytes || deps.fetchText ? undefined : (a: WinNodeArch, pol: WinNativeNodePolicy) => {
      const store = deps.repairStore ?? (env.LOCALAPPDATA ? win32.join(env.LOCALAPPDATA, 'Elanous', 'parts') : null);
      if (!store) { repairLine('[repair] signed Node part unavailable: LOCALAPPDATA is not set'); return null; }
      const version = (deps.appVersion ?? packageVersion)();
      const appVersion = /^\d+\.\d+\.\d+(?:[-+].*)?$/.test(version) ? version : '0.0.0';
      if (appVersion === '0.0.0') repairLine('[repair] app version unreadable or 0.0.0; treating it as 0.0.0');
      const found = findPartSync({ symptom: 'NODE_RUNTIME_MISSING', appVersion, match: { version: pol.version, arch: a } }, {
        store, policy: deps.repairPolicy, download: (url, out) => defaultFetchToFile(dlRun, env, url, out).ok,
        onLine: repairLine,
      });
      return found ? { path: found.path, sha256: found.part.sha256, from: found.from } : null;
    });
    let remedy: { path: string; sha256: string; from: string } | null = null;
    try { remedy = remedyZipFn?.(arch, policy) ?? null; } catch (error) {
      repairLine(`[repair] signed Node part unavailable: ${String(error)}`);
      remedy = null;
    }
    const remedyPinned = policy.sha256[arch];
    if (remedy && remedyPinned && remedy.sha256 !== remedyPinned) {
      repairLine('[repair] Node part hash does not match the pinned hash');
      remedy = null;
    }

    let signatureVerified: boolean | null = null;
    let expectedSha: string;
    let zipPath = join(workDir, urls.archiveName);
    let zipBytes: Uint8Array;
    if (remedy) {
      zipPath = remedy.path;
      zipBytes = readFileSync(zipPath);
      expectedSha = remedy.sha256;
    } else {
    // 1. Fetch SHASUMS256.txt over HTTPS.
    let shasumsText: string;
    const shasumsLocalPath = join(workDir, policy.shasumsFile);
    if (deps.fetchText) {
      const got = deps.fetchText(urls.shasumsUrl);
      if (!got.ok) return fail('shasums-failed', `failed to fetch ${urls.shasumsUrl}: ${got.error}`, 'download', { installDir });
      shasumsText = got.text;
    } else {
      const got = defaultFetchToFile(dlRun, env, urls.shasumsUrl, shasumsLocalPath);
      if (!got.ok) return fail('shasums-failed', `failed to fetch ${urls.shasumsUrl}: ${got.error}`, 'download', { installDir });
      shasumsText = readFileSync(shasumsLocalPath, 'utf8');
    }

    // 2. Verify SHASUMS256.txt.sig when a verifier or GPG keyring is available.
    if (deps.verifySignature) {
      const sigGot = deps.fetchBytes
        ? deps.fetchBytes(urls.shasumsSigUrl)
        : (() => {
            const sigPath = join(workDir, policy.shasumsSigFile);
            const r = defaultFetchToFile(dlRun, env, urls.shasumsSigUrl, sigPath);
            return r.ok ? { ok: true as const, bytes: readFileSync(sigPath) } : { ok: false as const, error: r.error };
          })();
      if (sigGot.ok) {
        const sigOk = deps.verifySignature(shasumsText, sigGot.bytes);
        if (sigOk === false) {
          return fail('signature-failed', `SHASUMS256 signature verification failed for ${policy.version}`, 'signature', {
            installDir,
            signatureVerified: false,
          });
        }
        signatureVerified = sigOk;
      }
    } else if (env.ELANOUS_NODE_GPG_KEYRING && exists(env.ELANOUS_NODE_GPG_KEYRING)) {
      const sigPath = join(workDir, policy.shasumsSigFile);
      const sigGot = defaultFetchToFile(dlRun, env, urls.shasumsSigUrl, sigPath);
      if (sigGot.ok) {
        const gpg = probeRun('gpg', ['--no-default-keyring', '--keyring', env.ELANOUS_NODE_GPG_KEYRING, '--verify', sigPath, shasumsLocalPath], env);
        if (gpg) {
          if (gpg.code !== 0) {
            return fail('signature-failed', `gpg --verify failed for ${policy.shasumsSigFile}`, 'signature', {
              installDir,
              signatureVerified: false,
            });
          }
          signatureVerified = true;
        }
      }
    }

    const listedSha = parseShasums256(shasumsText, urls.archiveName);
    if (!listedSha) {
      return fail('shasums-failed', `no SHASUMS256 entry for ${urls.archiveName}`, 'checksum', { installDir, signatureVerified });
    }
    expectedSha = listedSha;
    const pinnedSha = policy.sha256[arch];
    if (pinnedSha && expectedSha !== pinnedSha) {
      return fail(
        'checksum-mismatch',
        `SHASUMS256 digest for ${urls.archiveName} (${expectedSha}) differs from policy digest (${pinnedSha})`,
        'checksum',
        { installDir, signatureVerified },
      );
    }

    // 3. Download zip into staging and verify SHA-256 before extraction.
    if (deps.fetchBytes) {
      const got = deps.fetchBytes(urls.archiveUrl);
      if (!got.ok) return fail('download-failed', `failed to download ${urls.archiveUrl}: ${got.error}`, 'download', { installDir, signatureVerified });
      zipBytes = got.bytes;
      writeFile(zipPath, zipBytes);
    } else {
      const got = defaultFetchToFile(dlRun, env, urls.archiveUrl, zipPath);
      if (!got.ok) return fail('download-failed', `failed to download ${urls.archiveUrl}: ${got.error}`, 'download', { installDir, signatureVerified });
      zipBytes = readFileSync(zipPath);
    }
    }

    const actualSha = createHash('sha256').update(zipBytes).digest('hex').toLowerCase();
    if (actualSha !== expectedSha) {
      return fail(
        'checksum-mismatch',
        `SHA-256 mismatch for ${urls.archiveName}: expected ${expectedSha}, got ${actualSha}`,
        'checksum',
        { downloaded: true, checksumVerified: false, signatureVerified, installDir },
      );
    }

    // 4. Extract zip into staging, then move atomically into user installDir.
    const extractRoot = join(workDir, 'extracted');
    const extracted = deps.extractZip
      ? deps.extractZip(zipPath, extractRoot)
      : defaultExtractZip(dlRun, env, zipPath, extractRoot);
    if (!extracted.ok) {
      return fail('extract-failed', `failed to extract ${urls.archiveName}: ${extracted.error ?? 'unknown error'}`, 'extract', {
        downloaded: true,
        checksumVerified: true,
        signatureVerified,
        installDir,
      });
    }

    const nestedRoot = join(extractRoot, urls.extractedRootName);
    const stagedNodeRoot = exists(win32.join(nestedRoot, 'node.exe')) || exists(join(nestedRoot, 'node.exe'))
      ? nestedRoot
      : extractRoot;
    const rename = deps.renameDir ?? renameSync;
    // 4b. Set the existing folder aside (renamed, never deleted): a broken one stays for diagnosis,
    //     a working one is the rollback target if the new copy fails verification.
    let prior: { path: string; healthy: boolean; version: string | null } | null = null;
    if (exists(installDir) || ['node.exe', 'npm.cmd', 'npx.cmd'].some(f => exists(win32.join(installDir, f)))) {
      const health = diagnoseManagedNode(installDir, { ...deps, env, run: probeRun }, policy, null);
      if (health.npmNotMeasured) return fail('verify-failed', health.detail, 'verify', { downloaded: true, checksumVerified: true, signatureVerified, installDir });
      try {
        prior = { path: quarantineManagedDir(installDir, health.ok ? 'previous' : 'broken', deps), healthy: health.ok, version: health.nodeVersion };
      } catch (error) {
        return fail('extract-failed', `could not move the existing ${installDir} aside: ${error instanceof Error ? error.message : String(error)}`,
          'extract', { downloaded: true, checksumVerified: true, signatureVerified, installDir });
      }
    }
    const restorePrior = (): string => {
      if (!prior?.healthy) return '';
      try {
        rename(prior.path, installDir);
        return `; previous working Node.js${prior.version ? ` ${prior.version}` : ''} restored at ${installDir}`;
      } catch (error) {
        return `; previous working Node.js left at ${prior.path} (restore failed: ${error instanceof Error ? error.message : String(error)})`;
      }
    };
    const moved = deps.installExtractedDir
      ? deps.installExtractedDir(stagedNodeRoot, installDir)
      : defaultInstallExtractedDir(stagedNodeRoot, installDir);
    if (!moved.ok) {
      return fail('extract-failed', `failed to place Node.js into ${installDir}: ${moved.error ?? 'unknown error'}${restorePrior()}`, 'extract', {
        downloaded: true,
        checksumVerified: true,
        signatureVerified,
        installDir,
      });
    }

    // 5. Verify installed node.exe and npx.cmd work. A failing copy is moved aside, the previous working one restored.
    const verifyFail = (why: string): WinNodeInstallResult => {
      let aside = '';
      let movedAside = false;
      try {
        aside = `; failed copy moved aside to ${quarantineManagedDir(installDir, 'broken', deps)}`;
        movedAside = true;
      } catch (error) {
        aside = `; failed copy left in ${installDir} (move aside failed: ${error instanceof Error ? error.message : String(error)})`;
      }
      // The previous copy can only come back into an emptied install folder; the hint never claims a move that failed (r1 should ②).
      const restored = movedAside ? restorePrior() : prior?.healthy ? `; previous working Node.js kept at ${prior.path}` : '';
      const earlier = prior && !prior.healthy ? `; earlier broken install kept at ${prior.path}` : '';
      const stage = !movedAside ? 'verify' : restored && !restored.includes('restore failed') ? 'verifyRestored' : 'verifyQuarantined';
      return fail('verify-failed', `${why}${aside}${restored}${earlier}`, stage, {
        downloaded: true, checksumVerified: true, signatureVerified, installDir,
      });
    };
    const nodeExe = win32.join(installDir, 'node.exe');
    const npxCmd = win32.join(installDir, 'npx.cmd');
    const npmCmd = win32.join(installDir, 'npm.cmd');
    if (!exists(nodeExe) || !exists(npmCmd) || !exists(npxCmd)) {
      return verifyFail(`installed archive in ${installDir} is missing node.exe, npm.cmd or npx.cmd`);
    }
    // npx.cmd finds node through PATH — probe with the new install first on PATH.
    const verifyEnv = managedProbeEnv(installDir, env);
    const nodeCheck = probeRun(nodeExe, ['-v'], verifyEnv);
    const gotVersion = nodeCheck && nodeCheck.code === 0 ? parseNodeVersion(nodeCheck.stdout) : null;
    if (gotVersion !== policy.version) {
      return verifyFail(`installed node -v returned ${gotVersion ?? 'error'}, expected ${policy.version}`);
    }
    const npxCheck = probeRun('cmd', ['/d', '/c', npxCmd, '-v'], verifyEnv);
    if (!npxCheck || npxCheck.code !== 0) {
      return verifyFail(`installed npx -v exited ${npxCheck?.code ?? 'error'}`);
    }
    const npmCheck = probeRun('cmd', ['/d', '/c', npmCmd, '-v'], verifyEnv);
    if (!npmCheck || (npmCheck.code === 0 && !npmCheck.stdout.trim())) {
      return fail('verify-failed', `npm not measured; new copy kept at ${installDir}${prior ? `; previous copy kept at ${prior.path}` : ''}`,
        'verify', { downloaded: true, checksumVerified: true, signatureVerified, installDir });
    }
    if (npmCheck.code !== 0) return verifyFail(`installed npm -v exited ${npmCheck.code}`);
    if (prior?.healthy) { try { removeTree(prior.path); } catch { /* previous copy is only disk space */ } }

    // 6. Add installDir to User PATH (single deduped entry) + broadcast WM_SETTINGCHANGE.
    const pathRes = ensureWinUserPathDir(installDir, { ...deps, run: probeRun, env }, policy);
    if (!pathRes.ok) {
      return fail('path-failed', `Node.js ${policy.version} installed at ${installDir}, but ${pathRes.error}`, 'path', {
        downloaded: true,
        checksumVerified: true,
        signatureVerified,
        installDir,
      });
    }

    const paths = verifyWinNodePaths(detectWinNativeNode(deps, policy), deps, policy, true);
    if (!paths.ok) return fail('verify-failed', verifyDetail(paths.unsupportedEnv, installDir), 'verify',
      { installDir: probe.installDir, downloaded: true, checksumVerified: true });
    return {
      ok: true,
      status: 'installed',
      source: 'elanous',
      version: gotVersion,
      installDir,
      nodePath: nodeExe,
      downloaded: true,
      checksumVerified: true,
      signatureVerified,
      pathUpdated: pathRes.updated,
      pathBroadcast: pathRes.broadcast,
      adminRequired: false,
      wslRequired: false,
      detail: `Node.js ${gotVersion} (${arch}, SHASUMS256 verified) installed at ${installDir} and added to user PATH (fresh shell managed: ${paths.fresh})${
        brokenManagedDetail ? ` — repaired broken install (${brokenManagedDetail}); broken copy kept at ${prior?.path ?? 'n/a'}` : ''}`,
    };
  } finally {
    try { removeTree(workDir); } catch { /* best-effort staging cleanup */ }
  }
}
