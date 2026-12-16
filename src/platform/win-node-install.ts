// WIN-DOCTOR-NODE-NATIVE — Windows native (no WSL, non-admin) user-space Node.js Active LTS adapter.
// Single source of truth for version, distribution base URL, SHASUMS256 verification, install root and timeouts:
// graphs/policies/subscription-sign-in.yaml (`node.win_native`).
import { spawnWindowsPowerShell } from './win-powershell-child.cjs';
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, win32 } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { codexMcpPaths } from '../kit/compute-grant/codex-mcp-setup.js';
import { detectLocale } from '../expression/locale.js';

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
  setUserPath?: (value: string) => boolean;
  broadcastEnvChange?: () => boolean;
  fetchText?: (url: string) => { ok: true; text: string } | { ok: false; error: string };
  fetchBytes?: (url: string) => { ok: true; bytes: Uint8Array } | { ok: false; error: string };
  verifySignature?: (shasumsText: string, sigBytes: Uint8Array) => boolean | null;
  extractZip?: (zipPath: string, destDir: string) => { ok: boolean; error?: string };
  installExtractedDir?: (srcDir: string, destDir: string) => { ok: boolean; error?: string };
  mkdtemp?: (prefix: string) => string;
  writeFile?: (path: string, data: Uint8Array | string) => void;
  removeTree?: (path: string) => void;
  pathAdded?: readonly string[];
  policyPath?: string;
  locale?: 'en' | 'ko';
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

/** Merge a directory into Windows User PATH with zero duplicates (case/slash insensitive). */
export function mergeUserPathEntry(currentUserPath: string, dir: string): { next: string; updated: boolean; alreadyPresent: boolean } {
  const targetKey = normalizeWinPathKey(dir);
  const alreadyPresent = currentUserPath.split(';').some(entry => normalizeWinPathKey(entry) === targetKey);
  if (!targetKey || alreadyPresent) return { next: currentUserPath, updated: false, alreadyPresent };
  return { next: currentUserPath ? dir + ';' + currentUserPath : dir, updated: true, alreadyPresent: false };
}

function defaultRun(timeoutMs: number) {
  return (cmd: string, args: readonly string[], env?: Readonly<Record<string, string | undefined>>): WinNodeCommandResult | null => {
    const r = spawnSync(cmd, [...args], {
      encoding: 'utf8',
      timeout: timeoutMs,
      windowsHide: true,
      ...(env ? { env: env as NodeJS.ProcessEnv } : {}),
    });
    if (r.error) return null;
    return { code: r.status ?? 1, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
  };
}

function readUserPath(run: NonNullable<WinNodeInstallDeps['run']>, env: NonNullable<WinNodeInstallDeps['env']>, get?: WinNodeInstallDeps['getUserPath']): string | null {
  try {
    if (get) return get();
    const script = [
      "$ErrorActionPreference = 'Stop'",
      "[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)",
      "$key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment')",
      "$value = $key.GetValue('Path', $null, 'DoNotExpandEnvironmentNames')",
      "if ($null -eq $value) { if ($key.GetValueNames() -contains 'Path') { exit 1 }; exit 0 }",
      "if ($value -isnot [string]) { exit 1 }",
      "[Console]::Write($value)",
    ].join('; ');
    const r = spawnWindowsPowerShell(run, ['-NoProfile', '-NonInteractive', '-Command', script], env);
    return r && r.code === 0 ? r.stdout : null;
  } catch {
    return null;
  }
}

function defaultSetUserPath(
  run: NonNullable<WinNodeInstallDeps['run']>,
  env: Readonly<Record<string, string | undefined>>,
  nextPath: string,
): boolean {
  const r = spawnWindowsPowerShell(
    run,
    ['-NoProfile', '-NonInteractive', '-Command', "$ErrorActionPreference = 'Stop'; $key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment', $true); $key.SetValue('Path', $env:ELANOUS_WIN_NODE_USER_PATH, 'ExpandString')"],
    { ...env, ELANOUS_WIN_NODE_USER_PATH: nextPath },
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

export function ensureWinUserPathDir(
  dir: string,
  deps: Pick<WinNodeInstallDeps, 'getUserPath' | 'setUserPath' | 'broadcastEnvChange' | 'run' | 'env'> = {},
  policy: WinNativeNodePolicy = loadWinNativeNodePolicy(),
): { ok: boolean; updated: boolean; alreadyPresent: boolean; broadcast: boolean; userPath: string; error?: string } {
  const run = deps.run ?? defaultRun(policy.timeoutsMs.probe);
  const env = deps.env ?? process.env;
  const current = readUserPath(run, env, deps.getUserPath);
  if (current === null) {
    return { ok: false, updated: false, alreadyPresent: false, broadcast: false, userPath: '', error: 'could not read user PATH' };
  }
  const merged = mergeUserPathEntry(current, dir);
  if (merged.alreadyPresent) {
    return { ok: true, updated: false, alreadyPresent: true, broadcast: false, userPath: merged.next };
  }
  const wrote = deps.setUserPath
    ? deps.setUserPath(merged.next)
    : defaultSetUserPath(run, env, merged.next);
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
  const current = whereNode(run, env);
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

function whereNode(run: NonNullable<WinNodeInstallDeps['run']>, env: NonNullable<WinNodeInstallDeps['env']>) {
  const result = run('where', ['node'], env);
  return result?.code === 0 ? result.stdout.split(/\r?\n/)[0]?.trim() || null : null;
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
  const onPathExe = whereNode(run, freshPath === null ? env : withPath(env, freshPath));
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

export function verifyManagedNode(dir: string, deps: WinNodeInstallDeps, policy: WinNativeNodePolicy): boolean {
  const run = deps.run ?? defaultRun(policy.timeoutsMs.probe);
  const parent = deps.env ?? process.env;
  const env = withPath(parent, preferDir(dir, parent.PATH ?? parent.Path ?? ''));
  const exists = deps.exists ?? existsSync;
  if (!['node.exe', 'npm.cmd', 'npx.cmd'].every(file => exists(win32.join(dir, file)))) return false;
  const node = run('cmd', ['/d', '/c', 'node', '-v'], env);
  const npx = run('cmd', ['/d', '/c', 'npx', '-v'], env);
  return node?.code === 0 && parseNodeVersion(node.stdout) === policy.version && npx?.code === 0;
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
    const exe = whereNode(run, env);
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
  if (managedDir && managedExe && ((probe.source === 'elanous' && probe.matchesPolicyVersion) ||
      (managed?.code === 0 && parseNodeVersion(managed.stdout) === policy.version))) {
    if (!verifyManagedNode(managedDir, { ...deps, env, run: probeRun }, policy)) {
      return fail('verify-failed', 'managed node -v or npx -v failed verification', 'verify', { installDir: managedDir });
    }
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
    let signatureVerified: boolean | null = null;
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

    const expectedSha = parseShasums256(shasumsText, urls.archiveName);
    if (!expectedSha) {
      return fail('shasums-failed', `no SHASUMS256 entry for ${urls.archiveName}`, 'checksum', { installDir, signatureVerified });
    }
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
    const zipPath = join(workDir, urls.archiveName);
    let zipBytes: Uint8Array;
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
    const moved = deps.installExtractedDir
      ? deps.installExtractedDir(stagedNodeRoot, installDir)
      : defaultInstallExtractedDir(stagedNodeRoot, installDir);
    if (!moved.ok) {
      return fail('extract-failed', `failed to place Node.js into ${installDir}: ${moved.error ?? 'unknown error'}`, 'extract', {
        downloaded: true,
        checksumVerified: true,
        signatureVerified,
        installDir,
      });
    }

    // 5. Verify installed node.exe and npx.cmd work.
    const nodeExe = win32.join(installDir, 'node.exe');
    const npxCmd = win32.join(installDir, 'npx.cmd');
    const npmCmd = win32.join(installDir, 'npm.cmd');
    if (!exists(nodeExe) || !exists(npmCmd) || !exists(npxCmd)) {
      return fail('verify-failed', `installed archive in ${installDir} is missing node.exe, npm.cmd or npx.cmd`, 'verify', {
        downloaded: true,
        checksumVerified: true,
        signatureVerified,
        installDir,
      });
    }
    const nodeCheck = probeRun(nodeExe, ['-v'], env);
    const gotVersion = nodeCheck && nodeCheck.code === 0 ? parseNodeVersion(nodeCheck.stdout) : null;
    if (gotVersion !== policy.version) {
      return fail('verify-failed', `installed node -v returned ${gotVersion ?? 'error'}, expected ${policy.version}`, 'verify', {
        downloaded: true,
        checksumVerified: true,
        signatureVerified,
        installDir,
      });
    }
    const npxCheck = probeRun('cmd', ['/d', '/c', npxCmd, '-v'], env);
    if (!npxCheck || npxCheck.code !== 0) {
      return fail('verify-failed', `installed npx -v exited ${npxCheck?.code ?? 'error'}`, 'verify', {
        downloaded: true,
        checksumVerified: true,
        signatureVerified,
        installDir,
      });
    }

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
      detail: `Node.js ${gotVersion} (${arch}, SHASUMS256 verified) installed at ${installDir} and added to user PATH (fresh shell managed: ${paths.fresh})`,
    };
  } finally {
    try { removeTree(workDir); } catch { /* best-effort staging cleanup */ }
  }
}
