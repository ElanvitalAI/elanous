// WIN-ONBOARD-DOCTOR-NATIVE-WSL (OP 12-10) — `eln doctor --onboarding` (alias `--classroom`): one run that judges whether this
// machine can use its AI tools now, on the side it runs on (Windows native · WSL · macOS · Linux), and fixes what a command can.
// 🔗 graphs/policies/onboarding-tools.yaml (the tool list is data — adding a tool needs no code)
//
// Rows:
//   env   — os · WSL (from Windows: distros via `wsl.exe -l -v` · from WSL: this distro) · PATH holds the install dirs · proxy
//   tools — per tool on this side: installed (command on PATH or a known path) · on PATH · version · signed in (a credential file
//           exists — presence only, never read) · fix (a command `--fix --yes` runs) · human (one line a person does) · notes
// Pure: every probe is injected (tests and the desktop pass their own); `liveOnboardingDeps()` is the real machine.
import { AsyncLocalStorage } from 'node:async_hooks';
import { legacyPowerShell, resolvePowerShell, spawnWindowsPowerShell, windowsPowerShellEnv } from '../platform/win-powershell-child.cjs';
import { writePs1File } from '../platform/win-ps1-write.js';
import { spawnSync, type SpawnSyncOptions } from 'node:child_process';
import { existsSync, statSync, readdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import nodePath, { join, win32 } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parse as parseYaml } from 'yaml';
import { resolvePosixShell } from '../platform/default-shell.js';
import { buildTools, windowsRustDoctorRow } from '../platform/win-rust.js';
import { windowsPython, pythonFixLine } from '../platform/windows-uv.js';
import { SHELL_PATH_AT_START } from '../shell-path.js';
import windowsPolicy from '../../graphs/policies/desktop-win-native-fallback.yaml';
import { declaredPythonVersion, elanousVenvDir, REPO_ROOT, resolvePython, type PythonProbe } from '../python/resolve-python.js';
import { nodeInstallCommand } from './doctor-node-lts.js';
import { getElanousConfigDir } from '../elanous-config-dir.js';
import { effectiveInstanceRoot } from '../instance/resolve.js';
import { deviceSeatsFile, seatsFile } from '../kit/compute-grant/seat-state.js';
import { inspectClassSession, type ClassSessionInspection } from '../onboarding/class-session-inspection.js';
import { limitedModeLocale, windowsSetupText } from '../ui/windows-limited-mode.js';
import { serviceFromScExit, wslPresenceFrom } from '../desktop/wsl-first-run.js';
import { detectLocale } from '../expression/locale.js';
import { verifyWinNodePaths, type WinNodeInstallDeps, detectWinNativeNode, loadWinNativeNodePolicy, ensureWinUserPathDir, parseWinUserPathFixLine } from '../platform/win-node-install.js';
import { addLaterLine, wslPrecheck, type WslPrecheck } from './onboarding-wsl.js';
import { installPwshRuntime, livePwshRuntimeDeps, livePwshRuntimeDoctor, PWSH_RUNTIME_FIX_LINE,
  type PwshRuntimeDeps, type PwshRuntimeInspection } from '../platform/win-pwsh-runtime.js';

export type OnboardingSide = 'native' | 'wsl';
export type OnboardingStatus = 'ok' | 'fixable' | 'human' | 'missing' | 'manual' | 'info';
type PlatformKey = 'win32' | 'darwin' | 'linux';

export interface OnboardingToolSpec {
  id: string;
  label: string;
  platforms: PlatformKey[];
  command?: string;
  versionArgs?: string[];
  paths?: Partial<Record<PlatformKey | 'posix', string[]>>;
  signedInFiles?: Partial<Record<PlatformKey | 'posix', string[]>>;
  signedInOverrideEnv?: string;
  signedInOverrideFile?: string;
  install?: Partial<Record<PlatformKey | 'posix', string>>;
  /** Used when the install line's installer (winget) is missing, or when installation or version verification fails. */
  installFallback?: Partial<Record<PlatformKey | 'posix', string>>;
  /** Nice to have, never blocking: not counted as a to-do. */
  optional?: boolean;
  /** WIN-DOCTOR-SYSTEM-PWSH7-ADDITIVE: an env row id (`pwsh-runtime`) — while that row is ok or repairable in process this tool is
   *  the person's choice (`doctor --add <id>`), never a default `--fix` line. */
  additiveWhen?: string;
  additiveHuman?: string;
  additiveHumanKo?: string;
  signIn?: string;
  human?: string;
  humanKo?: string;
  /** Where a person downloads it when the install line cannot run (e.g. no winget on this Windows). */
  download?: string;
  /** Desktop update feed pointer — the download link comes from it (graphs/policies/onboarding-tools.yaml `feed`). */
  feed?: { pointer: string; channel: string; maxAgeDays?: number; installGuideUrl?: string };
  /** A list applies on every platform · a map (`win32`/`darwin`/`linux`/`posix`) applies only there (12-10 minih: Windows notes showed on macOS). */
  notes?: string[] | Partial<Record<PlatformKey | 'posix', string[]>>;
}
export interface OnboardingPolicy { tools: OnboardingToolSpec[]; pathDirs: string[] }

export interface OnboardingEnvRow {
  id: string; status: OnboardingStatus; value: string; fix?: string; human?: string;
  /** The fix needs a Windows administrator — it runs with every other such line in ONE elevated run (ONBOARD-ELEVATE-ONCE). */
  admin?: boolean;
  /** WSL row: the preconditions, read-only (ONBOARD-WSL-PRECHECK-ADD-LATER) — the screens draw the checklist from it. */
  precheck?: WslPrecheck;
  /** A PATH fix: the directories its line adds (MAC-ONBOARD-FIX-CONVERGE — once the line ran they count as on PATH). */
  pathDirs?: string[];
  /** `pwsh-runtime` row (WIN-BUNDLED-PWSH7-RUNTIME): the Elanous-owned PowerShell 7 folder's state. */
  pwshRuntime?: PwshRuntimeInspection;
}
type DoctorTier = 'required' | 'optional';
interface WindowsDoctorPolicy {
  rows: Record<string, { tier: DoctorTier; command?: string; guide?: string; without_winget?: DoctorTier }>;
  rg_install: [string, string, string, ...string[]];
  rg_reinstall_args: string[];
  rg_links: string[];
  rg_packages: string[];
  pty_fix: string;
  pty_install: [string, ...string[]];
  timeout_ms: number;
  i18n: Record<'en' | 'ko', { tools: string; expand: string; provider: string; pty_restore: string; pty_reinstall: string; pty_ok: string; rg_repair: string; rg_recheck: string; rg_installed: string; missing: string }>;
}

export interface OnboardingToolRow {
  tier?: DoctorTier;
  guide?: string;
  summary?: string; admin?: boolean;
  tool: string; label: string; side: OnboardingSide;
  installed: boolean; onPath: boolean | null; path: string | null; version: string | null; signedIn: boolean | null;
  status: OnboardingStatus; fix?: string; fallback?: string; human?: string; notes?: string[];
  /** Not counted as a to-do (policy `optional`). */
  optional?: boolean;
  /** A PATH fix: the directory its line adds (MAC-ONBOARD-FIX-CONVERGE). */
  pathDirs?: string[];
  /** Node.js installation source on Windows native (`system` · `nvm-windows` · `elanous`). */
  source?: 'system' | 'nvm-windows' | 'elanous';
  requiredMajor?: number;
  nodePaths?: ReturnType<typeof verifyWinNodePaths>;
  /** The same tool on the other side (Windows native ↔ WSL) when both report a version and they differ. */
  versionSkew?: { otherSide: OnboardingSide; otherVersion: string; older: OnboardingSide; align?: string };
}
export interface OnboardingReport { side: OnboardingSide; platform: PlatformKey; env: OnboardingEnvRow[]; tools: OnboardingToolRow[]; todo: number }

export interface OnboardingDeps {
  /** Tracked classroom artifacts on the side being inspected, not all session data. */
  classSession?: () => ClassSessionInspection;
  /** Host path API. A probe may target another platform (e.g. WSL on Windows). */
  hostPath?: typeof nodePath;
  /** Explicit WSL setup, including an accepted feature request. */
  wsl?: boolean;
  /** Checkout containing the WSL toolchain declarations (isolated filesystem in SimKit). */
  toolchainRoot?: string;
  platform: PlatformKey;
  env: Readonly<Record<string, string | undefined>>;
  home: string;
  exists: (path: string) => boolean;
  isDirectory?: (path: string) => boolean;
  /** `{ code, stdout }` of a short command (timeout inside) — null when it could not start. */
  run: (cmd: string, args: string[], env?: WinNodeInstallDeps['env']) => { code: number; stdout: string; stderr?: string } | null;
  /** /proc/version (Linux) — WSL kernels say «microsoft». */
  procVersion?: () => string | null;
  /** Directories a PATH fix line already added in this run — the person's next terminal has them (MAC-ONBOARD-FIX-CONVERGE). */
  pathAdded?: string[];
  /** Optional en/ko locale override for localized onboarding rows. */
  locale?: 'en' | 'ko';
  /** Windows: the Elanous-owned PowerShell 7 folder and desktop rejection flag (WIN-BUNDLED-PWSH7-RUNTIME) — absent = no `pwsh-runtime` row. */
  pwshRuntime?: () => PwshRuntimeInspection | null;
  /** Additive tools the person chose (`doctor --add <id>`) — their rows keep the install line (WIN-DOCTOR-SYSTEM-PWSH7-ADDITIVE). */
  add?: readonly string[];
}

const POLICY_PATH = join(import.meta.dir, '../../graphs/policies/onboarding-tools.yaml');

let cachedDoctorPolicy: WindowsDoctorPolicy | undefined;
export function windowsDoctorPolicy(): WindowsDoctorPolicy {
  return cachedDoctorPolicy ??= parseYaml(readFileSync(POLICY_PATH, 'utf8')).windows_doctor;
}

export function windowsDoctorText() {
  return windowsDoctorPolicy().i18n[/^ko/i.test(Intl.DateTimeFormat().resolvedOptions().locale) ? 'ko' : 'en'];
}

export function windowsRgLinkPresent(env: OnboardingDeps['env'], exists: OnboardingDeps['exists']): boolean {
  return !!env.LOCALAPPDATA && exists(join(env.LOCALAPPDATA, ...windowsDoctorPolicy().rg_links));
}

// Scope the OS probe to one doctor invocation, including nested readiness and repair checks.
export const windowsDoctorProbe = new AsyncLocalStorage<OnboardingDeps['run']>();

export function windowsRgInstalled(env: OnboardingDeps['env'], exists: OnboardingDeps['exists'], run = windowsDoctorProbe.getStore() ?? liveProbe(env)): boolean {
  if (!windowsRgLinkPresent(env, exists)) return false;
  const links = win32.dirname(win32.join(env.LOCALAPPDATA!, ...windowsDoctorPolicy().rg_links));
  // rg verification is outside the PowerShell bootstrap and must not start 5.1.
  const shell = doctorShell({ env, run });
  return !!shell.version && savedUserPathContains({ env, run }, links, shell.file);
}

// WinGet portable packages may have a versioned extraction folder below the package ID.
export function windowsRgPackagePresent(env: OnboardingDeps['env'], exists: OnboardingDeps['exists'],
  list: (path: string) => string[] = readdirSync): boolean {
  const local = env.LOCALAPPDATA;
  if (!local) return false;
  const { rg_links, rg_packages, rg_install: [, , id] } = windowsDoctorPolicy();
  const packages = join(local, ...rg_packages);
  const exe = rg_links.at(-1)!;
  function entries(dir: string) {
    try { return list(dir); } catch { return []; }
  }
  return entries(packages).some(name => {
    if (name !== id && !name.startsWith(id + '_')) return false;
    const dir = join(packages, name);
    return exists(join(dir, exe)) || entries(dir).some(child => exists(join(dir, child, exe)));
  });
}

export function optionalToolsLine(count: number, command: string): string {
  const text = windowsDoctorText();
  return `  ▸ ${text.tools} (${count}) · ${text.expand}: ${command}`;
}

export function loadOnboardingPolicy(text = readFileSync(POLICY_PATH, 'utf8')): OnboardingPolicy {
  const doc = (parseYaml(text) ?? {}) as { tools?: unknown; path_dirs?: { posix?: unknown } };
  if (!Array.isArray(doc.tools)) throw new Error('onboarding-tools.yaml: tools must be a list');
  const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
  const map = <T>(v: unknown, f: (x: unknown) => T | undefined): Partial<Record<PlatformKey | 'posix', T>> => {
    const outMap: Partial<Record<PlatformKey | 'posix', T>> = {};
    if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { const y = f(x); if (y !== undefined) outMap[k as PlatformKey | 'posix'] = y; }
    return outMap;
  };
  const tools = doc.tools.map((raw, i): OnboardingToolSpec => {
    const t = (raw ?? {}) as Record<string, unknown>;
    if (typeof t.id !== 'string' || !t.id) throw new Error(`onboarding-tools.yaml: tools[${i}].id missing`);
    const feed = t.feed as Record<string, unknown> | undefined;
    return {
      id: t.id, label: typeof t.label === 'string' ? t.label : t.id,
      platforms: strs(t.platforms).filter((p): p is PlatformKey => p === 'win32' || p === 'darwin' || p === 'linux'),
      ...(typeof t.command === 'string' ? { command: t.command } : {}),
      ...(Array.isArray(t.version_args) ? { versionArgs: strs(t.version_args) } : {}),
      paths: map(t.paths, strs), signedInFiles: map(t.signed_in_files, strs),
      ...(typeof t.signed_in_override_env === 'string' ? { signedInOverrideEnv: t.signed_in_override_env } : {}),
      ...(typeof t.signed_in_override_file === 'string' ? { signedInOverrideFile: t.signed_in_override_file } : {}),
      install: map(t.install, (x) => (typeof x === 'string' ? x : undefined)),
      installFallback: map(t.install_fallback, (x) => (typeof x === 'string' ? x : undefined)),
      ...(t.optional === true ? { optional: true } : {}),
      ...(typeof t.additive_when === 'string' ? { additiveWhen: t.additive_when } : {}),
      ...(typeof t.additive_human === 'string' ? { additiveHuman: t.additive_human } : {}),
      ...(typeof t.additive_human_ko === 'string' ? { additiveHumanKo: t.additive_human_ko } : {}),
      ...(typeof t.sign_in === 'string' ? { signIn: t.sign_in } : {}),
      ...(typeof t.human_ko === 'string' ? { humanKo: t.human_ko } : {}),
      ...(typeof t.human === 'string' ? { human: t.human } : {}),
      ...(typeof t.download === 'string' ? { download: t.download } : {}),
      ...(typeof feed?.pointer === 'string' ? { feed: {
        pointer: feed.pointer, channel: typeof feed.channel === 'string' ? feed.channel : 'stable',
        ...(typeof feed.max_age_days === 'number' && Number.isFinite(feed.max_age_days) ? { maxAgeDays: feed.max_age_days } : {}),
        ...(typeof feed.install_guide_url === 'string' ? { installGuideUrl: feed.install_guide_url.trim() } : {}),
      } } : {}),
      ...(Array.isArray(t.notes) ? { notes: strs(t.notes) } : t.notes && typeof t.notes === 'object' ? { notes: map(t.notes, strs) } : {}),
    };
  });
  return { tools, pathDirs: strs(doc.path_dirs?.posix) };
}

/** `~` → home · `%NAME%` → env (Windows) · unknown variable → null (the path is skipped, never guessed). */
export function expandPath(p: string, deps: Pick<OnboardingDeps, 'home' | 'env'>): string | null {
  let unknown = false;
  const out = p.replace(/^~(?=$|[\\/])/, deps.home).replace(/%([A-Za-z0-9_]+)%/g, (_m, name: string) => {
    const v = deps.env[name] ?? deps.env[name.toUpperCase()];
    if (!v) { unknown = true; return ''; }
    return v;
  });
  return unknown ? null : out;
}

function sideOf(deps: OnboardingDeps): OnboardingSide {
  return deps.platform === 'linux' && /microsoft/i.test(deps.procVersion?.() ?? '') ? 'wsl' : 'native';
}
const pick = <T>(m: Partial<Record<PlatformKey | 'posix', T>> | undefined, platform: PlatformKey): T | undefined =>
  m?.[platform] ?? (platform === 'win32' ? undefined : m?.posix);
/** `wsl.exe -l -v` prints UTF-16LE — NULs between characters when read as UTF-8. */
export const decodeWslText = (s: string): string => s.replace(/\u0000/g, '').replace(/^﻿/, '');

/** Distro names from `wsl.exe -l -v` (header and the default marker dropped). */
export function parseWslList(text: string): { name: string; state: string; version: string }[] {
  return decodeWslText(text).split(/\r?\n/).slice(1).map((l) => l.replace(/^\s*\*?\s*/, '').trim()).filter(Boolean)
    .map((l) => l.split(/\s+/)).filter((c) => c.length >= 3).map((c) => ({ name: c[0]!, state: c[1]!, version: c[2]! }));
}

function brewOk(deps: OnboardingDeps): boolean {
  const r = deps.run('sh', ['-c', 'command -v brew']);
  return !!r && r.code === 0;
}

function wingetOk(deps: OnboardingDeps): boolean {
  const r = deps.run('where', ['winget']);
  return !!r && r.code === 0;
}

/** The startup file the person's login shell reads — macOS zsh never reads ~/.profile (12-10 minih clean user: the fix line landed
 *  in a file no terminal opened). zsh → ~/.zshrc (the elanous installer's file too) · bash on macOS → ~/.bash_profile · otherwise ~/.profile. */
export function shellProfile(deps: Pick<OnboardingDeps, 'platform' | 'env'>): string {
  const sh = (deps.env.SHELL ?? '').split('/').pop() ?? '';
  if (sh === 'zsh' || (!sh && deps.platform === 'darwin')) return '~/.zshrc';
  if (sh === 'bash' && deps.platform === 'darwin') return '~/.bash_profile';
  return '~/.profile';
}
/** The startup files a PATH line goes into. zsh: ~/.zshenv too — every zsh reads it, also the non-interactive ones (ssh commands ·
 *  mission children · `zsh -lc`), which never read ~/.zshrc (12-10 minih clean user: after the fix `claude` stayed off PATH there;
 *  the elanous installer writes both). */
export function shellProfiles(deps: Pick<OnboardingDeps, 'platform' | 'env'>): string[] {
  const main = shellProfile(deps);
  return main === '~/.zshrc' ? ['~/.zshenv', '~/.zshrc'] : [main];
}
/** One line per file, idempotent (a second `--fix` does not append the same export again). */
const pathFixLine = (dir: string, deps: Pick<OnboardingDeps, 'platform' | 'env'>): string => {
  const exp = `export PATH="${dir}:$PATH"`;
  return shellProfiles(deps).map((f) => `{ grep -qsF '${exp}' ${f} || echo '${exp}' >> ${f}; }`).join(' && ');
};

function onPathDirs(deps: OnboardingDeps): string[] {
  const raw = deps.env.PATH ?? deps.env.Path ?? '';
  return [...raw.split(deps.platform === 'win32' ? ';' : (deps.hostPath ?? nodePath).posix.delimiter).filter(Boolean), ...(deps.pathAdded ?? [])];
}

const updateMessages = {
  en: { label: 'Update', checked: 'last check', failed: 'failed', retry: 'check connectivity and retry next cycle',
    network: 'network', 'feed-missing': 'feed missing', error: 'update error', ok: 'feed reachable' },
  ko: { label: '업데이트', checked: '마지막 확인', failed: '실패', retry: '연결 확인 후 다음 주기에 재시도',
    network: '네트워크', 'feed-missing': '피드 없음', error: '업데이트 오류', ok: '피드 연결됨' },
};

export function windowsUpdateRow(deps: Pick<OnboardingDeps, 'env' | 'exists' | 'run'>,
  locale = Intl.DateTimeFormat().resolvedOptions().locale): OnboardingEnvRow {
  const t = updateMessages[/^ko/i.test(locale) ? 'ko' : 'en'];
  const policy = parseYaml(readFileSync(join(import.meta.dir, '../../graphs/policies/desktop-update-feed.yaml'), 'utf8'));
  const file = join(deps.env.APPDATA ?? '', policy.windows_update_state);
  let state: { fromVersion?: string; lastApplied?: { toVersion?: string }; lastCheck?: {
    ok: boolean; at: string; kind?: string } } = {};
  if (deps.env.APPDATA && deps.exists(file)) {
    try { state = JSON.parse(readFileSync(file, 'utf8')) ?? {}; } catch { /* interrupted write: probe below */ }
  }
  const current = state.fromVersion ?? state.lastApplied?.toVersion;
  const version = typeof current === 'string' && /^\d+\.\d+\.\d+[-.\w]*$/.test(current) ? current :
    'CLI ' + JSON.parse(readFileSync(join(import.meta.dir, '../../package.json'), 'utf8')).version;
  // Older desktop builds keep failed checks in memory only. Label a fresh diagnostic probe explicitly.
  let check = state.lastCheck;
  let probe = false;
  if (!check || typeof check.at !== 'string' || !Number.isFinite(Date.parse(check.at)) || typeof check.ok !== 'boolean') {
    probe = true;
    const url = new URL(policy.windows_stable_path + policy.windows_manifest, policy.public_feed_base);
    const result = deps.run('curl.exe', ['-fsS', '--max-time', String(Math.max(1, Math.ceil(policy.verify.request_timeout_ms / 1000))), url.href]);
    check = { at: new Date().toISOString(), ok: result?.code === 0, kind: result?.code === 22 ? 'feed-missing' : 'network' };
  }
  const reason = check?.kind === 'network' || check?.kind === 'feed-missing' ? t[check.kind] : t.error;
  const detail = check?.ok ? t.ok : `${t.failed} ${reason} → ${t.retry}`;
  return { id: 'update', status: 'info', value: `${t.label}: ${version} · ${t.checked} ${probe ? '(doctor) ' : ''}${new Date(check.at).toISOString()} · ${detail}` };
}

function windowsDefaultFlow() {
  const policy = parseYaml(readFileSync(join(import.meta.dir, '../../graphs/policies/desktop-win-native-fallback.yaml'), 'utf8'));
  return policy.windows.default_flow;
}

// Share the desktop's locale-independent presence verdict. Never run the inbox installation stub on a clean PC.
function wslAbsent(deps: OnboardingDeps): boolean {
  const policy = parseYaml(readFileSync(join(import.meta.dir, '../../graphs/policies/desktop-daemon-probe.yaml'), 'utf8')).desktop_daemon_probe.wsl_presence;
  const root = deps.env.ProgramFiles ?? deps.env.PROGRAMFILES;
  return wslPresenceFrom({
    services: policy.services.map((name: string) => serviceFromScExit(deps.run('sc.exe', ['query', name])?.code ?? null)),
    storeExe: root ? deps.exists(win32.join(root, ...policy.store_exe_under_program_files)) : null,
  }) === 'missing';
}

function envRows(deps: OnboardingDeps, side: OnboardingSide, policy: OnboardingPolicy): OnboardingEnvRow[] {
  const rows: OnboardingEnvRow[] = [];
  if (deps.platform === 'win32') {
    // Check the desktop bundle before other probes can select its pwsh.
    const runtime = deps.pwshRuntime?.();
    const ver = deps.run('cmd', ['/c', 'ver']);
    rows.push({ id: 'os', status: 'info', value: ver?.stdout.trim() || 'Windows (version unread)' });
    rows.push(windowsUpdateRow(deps));
    const python = windowsPython(deps as OnboardingDeps & { env: NodeJS.ProcessEnv }).inspect();
    rows.push({ id: 'python', status: python.manual ? 'manual' : python.ok ? 'ok' : 'fixable', value: python.value, admin: false,
      ...(!python.ok && !python.manual ? { fix: pythonFixLine } : {}) });
    const requested = deps.wsl || windowsDefaultFlow() === 'wsl';
    const optional: OnboardingEnvRow = { id: 'wsl', status: 'info', value: windowsSetupText(deps.env.LANG).optional };
    const wsl = requested || !wslAbsent(deps) ? deps.run('wsl.exe', ['-l', '-v']) : null;
    const distros = wsl && wsl.code === 0 ? parseWslList(wsl.stdout) : [];
    if (!requested && !distros.length) rows.push(optional);
    else if (!wsl || wsl.code !== 0) {
      const precheck = wslPrecheck(deps.run, deps.env);
      rows.push(precheck.ok
        ? { id: 'wsl', status: 'fixable', value: 'WSL is not installed', fix: 'wsl --install --no-distribution', admin: true, precheck,
          human: 'one Windows approval turns it on (with every other step that needs one) · a restart resumes setup at the next sign-in' }
        : { id: 'wsl', status: 'info', value: addLaterLine(precheck), precheck,
          human: precheck.items.filter((i) => i.ok === false).map((i) => i.how).filter(Boolean).join(' · ') });
    }
    else if (!distros.length) rows.push({ id: 'wsl', status: 'fixable', value: 'WSL is on but has no Linux distribution', fix: 'wsl --install -d Ubuntu --no-launch' });
    else {
      // `wsl --install` sets WSL 2 as the default; an older setup may still default to WSL 1 (new distributions would land on WSL 1)
      const st = deps.run('wsl.exe', ['--status']);
      const v1 = !!st && /default version:\s*1\b/i.test(decodeWslText(st.stdout));
      rows.push(!requested && (v1 || distros.every(d => d.version === '1')) ? optional : v1
        ? { id: 'wsl', status: 'fixable', value: `${distros.map((d) => `${d.name} (WSL${d.version})`).join(', ')} · default version is WSL 1`, fix: 'wsl --set-default-version 2' }
        : { id: 'wsl', status: 'ok', value: distros.map((d) => `${d.name} (WSL${d.version} · ${d.state})`).join(', '), human: 'the WSL side is checked by `wsl -e eln doctor --onboarding` inside the distribution' });
    }
    if (runtime) rows.push(pwshRuntimeRow(runtime));
    // Azure/LTSC/fresh images can lack winget (App Installer) — then winget install lines become a download step (toolRow).
    rows.push(wingetOk(deps) ? { id: 'winget', status: 'ok', value: 'winget available' }
      : { id: 'winget', status: 'human', value: 'winget is not available (App Installer missing)', human: 'install «App Installer» from the Microsoft Store, or use the download links below' });
  } else {
    rows.push({ id: 'os', status: 'info', value: side === 'wsl' ? `WSL · ${(deps.procVersion?.() ?? '').split(' ').slice(0, 3).join(' ')}` : deps.platform });
  }
  if (deps.platform === 'darwin') {
    // MAC-ONBOARD-DOCTOR-TOOLS: Homebrew carries the cask install lines — without it those rows become download steps (toolRow).
    rows.push(brewOk(deps) ? { id: 'brew', status: 'ok', value: 'Homebrew available' }
      : { id: 'brew', status: 'human', value: 'Homebrew is not installed', human: 'install Homebrew from https://brew.sh, or use the download links below' });
  }
  if (deps.platform !== 'win32') {
    const dirs = onPathDirs(deps);
    const missing = policy.pathDirs.map((d) => expandPath(d, deps)).filter((d): d is string => !!d && deps.exists(d) && !dirs.includes(d));
    rows.push(missing.length
      ? { id: 'path', status: 'fixable', value: `install directories off PATH: ${missing.join(', ')}`, fix: missing.map((d) => pathFixLine(d, deps)).join(' && '), human: 'open a new terminal after the fix', pathDirs: missing }
      : { id: 'path', status: 'ok', value: 'install directories are on PATH' });
  }
  const proxy = deps.env.HTTPS_PROXY ?? deps.env.https_proxy;
  rows.push({ id: 'proxy', status: 'info', value: proxy ? 'HTTPS proxy set (tools inherit it)' : 'no HTTPS proxy' });
  return rows;
}

/** `pwsh-runtime: <status>` — anything but ok carries the in-process repair line (unpack again · user scope · no UAC). Below
 *  the Windows floor the row is a person's step (Windows Update), and `--fix` only re-checks the floor — never installs around it. */
export function pwshRuntimeRow(r: PwshRuntimeInspection): OnboardingEnvRow {
  const value = `${r.status} · PowerShell ${r.version} ${r.arch}${r.detail ? ` · ${r.detail}` : ''}`;
  if (r.status === 'ok') return { id: 'pwsh-runtime', status: 'ok', value, pwshRuntime: r };
  if (r.status === 'needs-app-folder') {
    return { id: 'pwsh-runtime', status: 'human', value, pwshRuntime: r,
      human: 'sign in to Windows with a normal user profile (LOCALAPPDATA must be an absolute folder such as C:\\Users\\<name>\\AppData\\Local), then run doctor again' };
  }
  return { id: 'pwsh-runtime', status: r.status === 'needs-os-baseline' ? 'human' : 'fixable', value, fix: PWSH_RUNTIME_FIX_LINE, admin: false,
    ...(r.status === 'needs-os-baseline' ? { human: 'update Windows (Windows PowerShell 5.1 ⊕ .NET Framework 4.8 · Windows 10 22H2 or Windows 11)' } : {}),
    pwshRuntime: r };
}

const feedMessages = {
  en: { pending: 'update feed in preparation', guide: 'get the installer from the guide', host: 'ask the session host for the installer' },
  ko: { pending: '업데이트 피드 준비 중', guide: '설치본은 안내 링크로', host: '세션 호스트에게 설치본을 요청하세요' },
};

/** The download step for a desktop app from its update feed pointer (fetched with curl — present on Windows 10+, macOS, Linux).
 *  A platform build on the channel → its link · none / test-only / unreadable → the row says exactly that. */
export function feedDownloadLine(feed: NonNullable<OnboardingToolSpec['feed']>, platform: PlatformKey, deps: Pick<OnboardingDeps, 'run'> & Partial<Pick<OnboardingDeps, 'env'>>): string {
  const r = deps.run(platform === 'win32' ? 'curl.exe' : 'curl', ['-fsSL', '-m', '10', feed.pointer]);
  if (!r || r.code !== 0) return `the update feed could not be read (${feed.pointer}) — ask the session host for the installer`;
  let doc: { test_only?: unknown; published_at?: unknown; channels?: Record<string, Record<string, unknown>> };
  try { doc = JSON.parse(r.stdout) as typeof doc; } catch { return `the update feed is not valid JSON (${feed.pointer}) — ask the session host for the installer`; }
  // Only the Windows policy opts into freshness checks. Check before trusting even a matching URL.
  if (platform === 'win32' && feed.maxAgeDays !== undefined) {
    const published = typeof doc?.published_at === 'string' ? Date.parse(doc.published_at) : NaN;
    const maxAgeMs = Math.max(0, feed.maxAgeDays) * 86_400_000;
    if (doc?.test_only === true || !Number.isFinite(published) || Date.now() - published > maxAgeMs) {
      // POSIX order: LC_ALL → LC_MESSAGES → LANG (messages category).
      const locale = deps.env?.LC_ALL || deps.env?.LC_MESSAGES || deps.env?.LANG || Intl.DateTimeFormat().resolvedOptions().locale;
      const msg = feedMessages[/^ko/i.test(locale) ? 'ko' : 'en'];
      const step = feed.installGuideUrl ? `${msg.guide}: ${feed.installGuideUrl}` : msg.host;
      return `${msg.pending} · ${step}`;
    }
  }
  const ch = doc.channels?.[feed.channel];
  const keys = platform === 'win32' ? ['win32', 'windows', 'win'] : platform === 'darwin' ? ['darwin', 'mac', 'macos'] : ['linux'];
  for (const k of keys) {
    const entry = ch?.[k] as { url?: unknown } | string | undefined;
    const url = typeof entry === 'string' ? entry : typeof entry?.url === 'string' ? entry.url : null;
    if (url && /^https:\/\//.test(url)) return `download and install: ${url}`;
  }
  const why = doc.test_only === true ? 'the feed pointer is a test pointer' : !ch ? `no «${feed.channel}» channel in the feed` : `no ${platform} build on the «${feed.channel}» channel`;
  return `no published ${platform === 'win32' ? 'Windows' : platform === 'darwin' ? 'macOS' : 'Linux'} build yet (${why}${typeof doc.published_at === 'string' ? ` · ${doc.published_at}` : ''}) — ask the session host for the installer`;
}

/** Status of an installed row once PATH is settled (sign-in decides). */
function pathlessStatus(signedIn: boolean | null, t: OnboardingToolSpec): { status: OnboardingStatus; human?: string } {
  return signedIn === false ? { status: 'human', human: t.signIn ?? t.human ?? 'sign in once' } : { status: 'ok' };
}

function doctorShell(deps: Pick<OnboardingDeps, 'env' | 'run'>, discovered?: string) {
  return resolvePowerShell(deps.env, { discovered, probe(file, args) {
    const r = deps.run(file, args, deps.env);
    return r && { status: r.code, stdout: r.stdout };
  } });
}

function runPowerShellProbe(deps: Pick<OnboardingDeps, 'env' | 'run'>, args: string[], file?: string) {
  const selected = spawnWindowsPowerShell(deps.run, args, deps.env, file ?? doctorShell(deps).file);
  // Callers that explicitly require PowerShell 7 must never fall back to Windows PowerShell.
  if (file || selected?.code === 0) return selected;
  // Preserve the PATH recovery promised by the onboarding probe when the selected shell cannot run.
  // Use the shared environment isolation for legacy PowerShell without resolving its bare name again.
  for (const fallback of ['powershell', 'pwsh']) {
    const result = deps.run(fallback, args, windowsPowerShellEnv(fallback, deps.env));
    if (result?.code === 0) return result;
  }
  return null;
}

function savedUserPathContains(deps: Pick<OnboardingDeps, 'env' | 'run'>, dir: string, file?: string): boolean {
  const userPath = runPowerShellProbe(deps, ['-NoProfile', '-Command', "[Environment]::GetEnvironmentVariable('Path','User')"], file);
  if (userPath?.code !== 0) return false;
  const normalize = (path: string) => win32.normalize(path).replace(/\\$/, '').toLowerCase();
  const target = normalize(dir);
  return userPath.stdout.split(';').some(entry => {
    const path = entry.trim().replace(/^"(.*)"$/, '$1').replace(/%LOCALAPPDATA%/gi, () => deps.env.LOCALAPPDATA ?? '%LOCALAPPDATA%');
    return path && normalize(path) === target;
  });
}

// A Store package can be registered for this user with its execution alias disabled.
// Only request the package version. Desktop sign-in cannot be inferred from CLI credentials.
function codexAppxVersion(deps: OnboardingDeps): string | null {
  const pkg = runPowerShellProbe(deps, ['-NoProfile', '-NonInteractive', '-Command',
    'Get-AppxPackage -Name OpenAI.Codex | Select-Object -First 1 -ExpandProperty Version']);
  const version = pkg?.code === 0 ? pkg.stdout.trim() : '';
  return /^\d+\.\d+\.\d+\.\d+$/.test(version) ? version : null;
}

function codexVersion(line: string | null): string | null {
  return line && /^(?:codex-cli\s+)?\d+\.\d+\.\d+(?:-alpha\.\d+)?$/.test(line) ? line : null;
}

function toolRow(t: OnboardingToolSpec, deps: OnboardingDeps, side: OnboardingSide): OnboardingToolRow {
  const p = deps.platform;
  const which = t.command ? deps.run(p === 'win32' ? 'where' : 'sh', p === 'win32' ? [t.command] : ['-c', `command -v ${t.command}`]) : null;
  const onPathAt = which && which.code === 0 ? which.stdout.split(/\r?\n/)[0]!.trim() || null : null;
  // MinGit supplies git.exe, and System32 can supply a WSL launcher. Neither proves Git Bash.
  const bash = p === 'win32' && t.id === 'git-bash' ? resolvePosixShell({
    platform: p, env: deps.env, existsSync: deps.exists,
    gitExecPath: () => {
      const result = deps.run('git', ['--exec-path']);
      return result?.code === 0 ? result.stdout.trim() : undefined;
    },
  }) : undefined;
  const known = bash?.found ? bash.path : (pick(t.paths, p) ?? []).map((x) => expandPath(x, deps)).find((x): x is string => !!x && deps.exists(x)) ?? null;
  const shell = p === 'win32' && t.id === 'powershell-7' ? doctorShell(deps, onPathAt ?? undefined) : undefined;
  const path = shell ? (shell.version ? shell.file : null) : onPathAt ?? known;
  const appx = p === 'win32' && t.id === 'codex-desktop' ? codexAppxVersion(deps) : null;
  const installed = !!path || !!appx;
  // a known path whose directory a PATH fix already added in this run counts as on PATH (MAC-ONBOARD-FIX-CONVERGE)
  const addedDir = !onPathAt && known && p !== 'win32' && (deps.pathAdded ?? []).includes(known.replace(/\/[^/]+$/, ''));
  const onPath = t.command ? !!onPathAt || !!addedDir : null;
  if (shell?.version) return { tool: t.id, label: t.label, side, installed, onPath, path, version: shell.version, signedIn: null, status: 'ok' };
  let version: string | null = appx;
  if (installed && t.command && t.versionArgs) {
    // a .cmd/.bat shim cannot be spawned without a shell on Windows — run it through cmd
    const v = /\.(cmd|bat)$/i.test(path!) ? deps.run('cmd', ['/d', '/c', path!, ...t.versionArgs]) : deps.run(path!, t.versionArgs);
    version = v && v.code === 0 ? v.stdout.split(/\r?\n/)[0]!.trim() || null : null;
  }
  if (t.id === 'codex-cli' && (p === 'win32' || side === 'wsl')) version = codexVersion(version);
  const override = t.signedInOverrideEnv && deps.env[t.signedInOverrideEnv]?.trim();
  const hostPath = deps.hostPath ?? nodePath;
  const creds = override && t.signedInOverrideFile
    ? [(p === 'win32' ? hostPath.win32.join : hostPath.posix.join)(override, t.signedInOverrideFile)]
    : (pick(t.signedInFiles, p) ?? []).map((x) => expandPath(x, deps)).filter((x): x is string => !!x);
  const signedIn = creds.length ? creds.some((c) => deps.exists(c)) : null;
  const install = pick(t.install, p);
  const notes = Array.isArray(t.notes) ? t.notes : pick(t.notes, p);
  const base = { tool: t.id, label: t.label, side, installed, onPath, path, version, signedIn, ...(notes?.length ? { notes } : {}), ...(t.optional ? { optional: true } : {}) };
  const fallback = pick(t.installFallback, p);
  const human = t.humanKo && onboardingLocale(deps.env, deps.locale) === 'ko' ? t.humanKo : t.human;
  if (!installed && install && fallback && /^winget\s/.test(install))
    return { ...base, status: 'fixable', ...(wingetOk(deps) ? { fix: install, fallback } : { fix: fallback }), ...(human ? { human } : {}) };
  if (!installed && install && /^brew\s/.test(install) && !brewOk(deps))
    return { ...base, status: 'human', human: [t.download ? `download and install: ${t.download}` : 'install it by hand (Homebrew is not installed)', t.human].filter(Boolean).join(' · ') };
  if (!installed && install && /^winget\s/.test(install) && !wingetOk(deps))
    return { ...base, status: 'human', human: [t.download ? `download and install: ${t.download}` : 'install it by hand (winget is not available)', t.human].filter(Boolean).join(' · ') };
  if (!installed && !install && t.feed) return { ...base, status: 'human', human: [feedDownloadLine(t.feed, p, deps), t.human].filter(Boolean).join(' · ') };
  // no install line but a person step (download page · human line) → «✗ you», like every other person row (12-10 minih: Antigravity app)
  if (!installed && !install && (t.download || t.human))
    return { ...base, status: 'human', human: [t.download && !(t.human ?? '').includes(t.download.replace(/^https?:\/\//, '')) ? `download and install: ${t.download}` : '', t.human].filter(Boolean).join(' · ') };
  if (!installed) return { ...base, status: install ? 'fixable' : 'missing', ...(install ? { fix: install } : {}), ...(t.human ? { human: t.human } : {}) };
  if (onPath === false && p !== 'win32') {
    const dir = path!.replace(/\/[^/]+$/, '');
    return { ...base, status: 'fixable', fix: pathFixLine(dir, deps), human: 'open a new terminal after the fix', pathDirs: [dir] };
  }
  if (onPath === false && p === 'win32') {
    // The current terminal may still have the old PATH. Only ask for a manual edit if the saved PATH lacks this directory.
    const dir = path!.replace(/\\[^\\]+$/, '');
    if (savedUserPathContains(deps, dir)) return { ...base, onPath: true, ...pathlessStatus(signedIn, t) };
    return { ...base, status: 'human', human: `add "${dir}" to your user PATH, then open a new terminal` };
  }
  if (signedIn === false) return { ...base, status: 'human', human: t.signIn ?? t.human ?? 'sign in once' };
  return { ...base, status: 'ok' };
}

/** x.y.z out of a version line («codex-cli 0.175.0» → [0,175,0]) — null when none. */
export function versionTriple(line: string | null): [number, number, number] | null {
  const m = line ? /(\d+)\.(\d+)\.(\d+)/.exec(line) : null;
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}
const cmpTriple = (a: number[], b: number[]): number => a[0]! - b[0]! || a[1]! - b[1]! || a[2]! - b[2]!;

/** Windows native ↔ WSL: the same tool reporting two versions is a classroom trap (a fix applied on one side, a turn run on the
 *  other). Ask the other side for its version (interop: `wsl.exe` from Windows · `cmd.exe` from WSL); a difference becomes
 *  `versionSkew` + a note + an align line (the older side's install line, run across). 12-10: codex 0.175 native vs 0.156.1 in WSL. */
function withVersionSkew(row: OnboardingToolRow, t: OnboardingToolSpec, deps: OnboardingDeps, side: OnboardingSide): OnboardingToolRow {
  if (!row.version || !t.command || !t.versionArgs || !t.platforms.includes('win32') || !t.platforms.includes('linux')) return row;
  const ver = `${t.command} ${t.versionArgs.join(' ')}`;
  const other = side === 'wsl'
    ? deps.run('cmd.exe', ['/d', '/c', ver])
    : deps.run('wsl.exe', ['-e', 'bash', '-lc', `command -v ${t.command} >/dev/null && ${ver}`]);
  const otherVersion = other && other.code === 0 ? other.stdout.replace(/\u0000/g, '').split(/\r?\n/).map((l) => l.trim()).find(Boolean) ?? null : null;
  const a = versionTriple(row.version); const b = versionTriple(t.id === 'codex-cli' ? codexVersion(otherVersion) : otherVersion);
  if (!a || !b || cmpTriple(a, b) === 0) return row;
  const otherSide: OnboardingSide = side === 'wsl' ? 'native' : 'wsl';
  const older: OnboardingSide = cmpTriple(a, b) < 0 ? side : otherSide;
  const olderInstall = older === 'wsl' ? t.install?.linux ?? t.install?.posix : t.install?.win32;
  const align = !olderInstall ? undefined
    : older === side ? olderInstall
    : older === 'wsl' ? `wsl.exe -e bash -lc "${olderInstall.replace(/"/g, '\\"')}"` : `cmd.exe /d /c ${olderInstall}`;
  const note = `version differs: ${side} ${a.join('.')} · ${otherSide} ${b.join('.')} — the ${older} side is older${align ? '' : ' (update it there)'}`;
  return { ...row, versionSkew: { otherSide, otherVersion: b.join('.'), older, ...(align ? { align } : {}) }, notes: [...(row.notes ?? []), note],
    ...(row.status === 'ok' && align ? { status: 'fixable' as const, fix: align, human: 'open a new terminal on that side after the fix' } : {}) };
}

const wslMessages = {
  en: { native: 'Check Windows native readiness in Windows PowerShell', policy: 'Toolchain policy unavailable' },
  ko: { native: 'Windows 쪽 네이티브 준비 — Windows PowerShell 에서', policy: '개발 도구 정책을 읽을 수 없음' },
};

function wslDevRows(deps: OnboardingDeps, env: OnboardingEnvRow[]): OnboardingToolRow[] {
  const words = wslMessages[/^ko/i.test(deps.env.LANG ?? Intl.DateTimeFormat().resolvedOptions().locale) ? 'ko' : 'en'];
  if (!env.some(row => row.id === 'native-ready')) {
    env.push({ id: 'native-ready', status: 'info', value: `${words.native} elanous doctor --onboarding` });
  }
  const root = deps.toolchainRoot ?? REPO_ROOT;
  function policy(name: string) {
    try { return parseYaml(readFileSync(join(root, 'graphs/policies', name), 'utf8')); }
    catch { return null; }
  }
  const major = policy('subscription-sign-in.yaml')?.node?.win_native?.min_major;
  const rust = policy('dev-toolchains.yaml')?.dev_toolchains?.rust;
  const floor = versionTriple(rust?.min_version);
  const pin = declaredPythonVersion(root);
  const read = (cmd: string, args = ['--version']) => {
    const result = deps.run(cmd, args);
    return result?.code === 0 ? result.stdout.trim() : null;
  };
  function row(tool: string, label: string, cmd: string, target: string | null,
    meets: (v: number[], path: string) => boolean): OnboardingToolRow {
    const path = read('sh', ['-c', `command -v ${cmd}`]);
    const version = path ? read(path) : null;
    const v = versionTriple(version);
    const ok = target && v && path && meets(v, path);
    return { tool, label, side: 'wsl', installed: !!path, onPath: !!path, path, version, signedIn: null,
      status: ok ? 'ok' : 'fixable', ...(!ok && { fix: '/usr/local/bin/elanous-wsl-base-tools', notes: [target ?? words.policy] }) };
  }
  return [
    row('python', 'Python', 'python', pin, (v, path) =>
      v.join('.') === pin && path === nodePath.posix.join(elanousVenvDir({ ...deps.env } as NodeJS.ProcessEnv, deps.home, 'linux'), 'bin/python')),
    row('node', 'Node.js', 'node', Number.isSafeInteger(major) && major > 0 ? `Node >= ${major}` : null, v => v[0]! >= major),
    row('rust', 'Rust', 'rustc', floor && rust.channel ? `Rust ${rust.channel} >= ${rust.min_version} + cargo, cc, pkg-config` : null,
      v => cmpTriple(v, floor!) >= 0 && !!read('rustup', ['show', 'active-toolchain'])?.startsWith(`${rust.channel}-`) &&
        !!read('cargo') && !!read('cc') && !!read('pkg-config')),
  ];
}

const upgrade = windowsPolicy.windows.upgrade;

// Use the same Windows interpreter selection as python check (including uv and the Elanous venv).
function nativePython(deps: OnboardingDeps): OnboardingToolRow {
  const pin = declaredPythonVersion();
  const probes = new Map<string, PythonProbe>();
  const probe = (path: string): PythonProbe => {
    const cached = probes.get(path);
    if (cached) return cached;
    const result = deps.run(path, ['--version']);
    const measured = { version: versionTriple(result?.code === 0 ? result.stdout : null), missing: [] };
    probes.set(path, measured);
    return measured;
  };
  const selected = resolvePython({
    platform: 'win32', home: deps.home, env: { ...process.env, ...deps.env, ELANOUS_PYTHON: deps.env.ELANOUS_PYTHON, PATH: deps.env.PATH },
    exists: deps.exists, declared: pin,
    probePath: probe, probeUv: probe, runUv: floor => {
      const found = deps.run('uv', ['python', 'find', floor]);
      return { status: found?.code ?? null, stdout: found?.stdout ?? '' };
    },
  });
  const version = selected && probe(selected.path).version;
  const minimum = versionTriple(pin);
  const ok = version && minimum && cmpTriple(version, minimum) >= 0;
  return { tool: 'python', label: pin ? `Python ${pin}+` : 'Python', side: 'native', installed: !!selected,
    path: selected?.path ?? null, onPath: selected?.source === 'path' ? true : null,
    version: version?.join('.') ?? null, signedIn: null, status: ok ? 'ok' : pin ? 'fixable' : 'missing',
    ...(!ok && pin && { fix: upgrade.python_install.replace('{version}', pin) }) };
}

function nativeReadiness(deps: OnboardingDeps, side: OnboardingSide, env: OnboardingEnvRow[], tools: OnboardingToolRow[]) {
  if (side !== 'wsl' && deps.platform !== 'win32') return;
  const words = upgrade[limitedModeLocale(deps.env.ELANOUS_LANG ?? deps.env.LANG ?? Intl.DateTimeFormat().resolvedOptions().locale)];
  if (side === 'wsl') {
    let value = words.check;
    try {
      const result = deps.run('cmd.exe', upgrade.check_args);
      const report = result?.code === 0 && JSON.parse(result.stdout);
      // Only translate the status. Never relay text, paths or diagnostics across the boundary.
      const status = report?.platform === 'win32' && report.env.find((e: OnboardingEnvRow) => e.id === 'native-ready')?.status;
      if (status === 'ok' || status === 'fixable') value = [status === 'ok' ? words.ready : words.attention, words.check].join(' · ');
    } catch { /* interop unavailable or older Windows CLI */ }
    env.unshift({ id: 'native-ready', status: 'info', value });
    return;
  }
  const local = deps.env.LOCALAPPDATA ?? win32.join(deps.home, ...windowsPolicy.windows.local_app_data_under_home);
  const state = win32.join(local, windowsPolicy.desktop_win_native_fallback.state_dir);
  if (!deps.exists(win32.join(state, upgrade.saved_marker)) || deps.exists(win32.join(state, windowsPolicy.desktop_win_native_fallback.marker_file))) return;

  const missing: string[] = [];
  for (const spec of upgrade.native_tools) {
    const install = (installed: boolean) => spec.id === 'node'
      ? nodeInstallCommand(spec.major, 'win32', 'unknown', false, undefined, installed) ?? undefined : spec.install;
    const row = toolRow({ id: spec.id, label: spec.label, platforms: ['win32'], command: spec.id,
      versionArgs: ['--version'], install: { win32: install(false) } }, deps, side);
    const version = versionTriple(row.version);
    if (row.installed && (!version || (spec.major && version[0] !== spec.major))) {
      row.status = 'fixable';
      row.fix = install(true);
    }
    tools.push(row);
    if (row.status !== 'ok') missing.push(row.label);
  }
  const python = nativePython(deps);
  tools.push(python);
  if (python.status !== 'ok') missing.push(python.label);
  const desktop = tools.find(t => t.tool === 'codex-desktop');
  const cli = tools.find(t => t.tool === 'codex-cli');
  if (!desktop?.installed || !cli?.onPath || !cli.signedIn) missing.push(words.codex);
  const configured = (deps.isDirectory ?? deps.exists)(getElanousConfigDir({ ...process.env, ...deps.env }, deps.home));
  env.push({ id: 'native-config', value: words.config, status: configured ? 'ok' : 'fixable',
    ...(!configured && { fix: upgrade.config_fix }) });
  if (!configured) missing.push(words.config);
  // Display the prescription only. The individual rows own execution and the to-do count.
  env.unshift({ id: 'native-ready', status: missing.length ? 'fixable' : 'ok',
    value: missing.length ? words.repair.replace('{tools}', missing.join(', ')) : words.ready });
}

const nodeMessages = {
  en: {
    practice: (source: string, version: string, major: number) =>
      `${source === 'system' ? 'System' : source} Node ${version} (too old) · exercises use Node ${major}`,
    userServers: (n: number) => `${n} user MCP ${n === 1 ? 'server uses' : 'servers use'} system Node`,
    retry: 'Check the Elanous shell and Codex MCP PATH settings, then retry doctor --fix.',
    missing: 'not installed',
    low: (version: string, major: number) => `installed · too old (${version} → ${major} required)`,
    present: 'installed',
    offPath: 'off PATH',
    sources: { system: 'system', 'nvm-windows': 'nvm-windows', elanous: 'elanous-managed' },
    nextStep: 'open a new terminal so Codex and npx see node on PATH',
  },
  ko: {
    practice: (source: string, version: string, major: number) =>
      `${source} Node ${version} (낮음) · 실습은 ${major}`,
    userServers: (n: number) => `사용자 MCP 서버 ${n}개는 시스템 Node 사용`,
    retry: 'Elanous 셸과 Codex MCP PATH 설정을 확인한 뒤 doctor --fix 를 다시 실행하세요.',
    missing: '없음',
    low: (version: string, major: number) => `있음 · 낮음(${version} → ${major} 필요)`,
    present: '있음',
    offPath: 'PATH 에 없음',
    sources: { system: '시스템', 'nvm-windows': 'nvm-windows', elanous: 'elanous 관리' },
    nextStep: '설치 뒤 새 터미널을 열면 Codex·npx 에서 node 가 잡힙니다',
  },
} as const;

function onboardingLocale(env?: Readonly<Record<string, string | undefined>>, explicit?: 'en' | 'ko'): 'en' | 'ko' {
  if (explicit === 'ko' || explicit === 'en') return explicit;
  if (env && (env.ELANOUS_LANG || env.LC_ALL || env.LC_MESSAGES || env.LANG)) {
    return detectLocale(env as NodeJS.ProcessEnv) === 'ko' ? 'ko' : 'en';
  }
  if (detectLocale() === 'ko') return 'ko';
  return /^ko/i.test(Intl.DateTimeFormat().resolvedOptions().locale) ? 'ko' : 'en';
}

function winNativeNodeRow(deps: OnboardingDeps, side: OnboardingSide): OnboardingToolRow {
  const msg = nodeMessages[onboardingLocale(deps.env, deps.locale)];
  const policy = loadWinNativeNodePolicy();
  const nodeDeps: WinNodeInstallDeps = {
    env: deps.env,
    exists: deps.exists,
    run: (cmd, args, env) => deps.run(cmd, [...args], env),
    pathAdded: deps.pathAdded,
  };
  const probe = detectWinNativeNode(nodeDeps, policy);
  if (!probe.installed) {
    return {
      tool: 'node',
      label: 'Node.js',
      side,
      installed: false,
      onPath: false,
      path: null,
      version: null,
      signedIn: null,
      status: 'fixable',
      fix: 'elanous doctor --fix --yes',
      human: msg.nextStep,
    };
  }
  const source = probe.source === 'none' ? undefined : probe.source;
  if (!probe.belowMinimum && (source === 'system' || source === 'nvm-windows')) {
    return {
      tool: 'node',
      label: 'Node.js',
      side,
      installed: true,
      onPath: probe.onPath,
      path: probe.path,
      version: probe.version,
      signedIn: null,
      source,
      status: 'ok',
    };
  }
  const nodePaths = verifyWinNodePaths(probe, nodeDeps, policy);
  return {
    tool: 'node', label: 'Node.js', side, installed: true, onPath: probe.onPath,
    path: probe.path, version: probe.version, source, signedIn: null, nodePaths,
    ...(probe.belowMinimum ? { requiredMajor: policy.minMajor } : {}),
    ...(nodePaths.ok ? { status: 'ok' as const } : {
      status: 'fixable' as const, fix: 'elanous doctor --fix --yes',
      ...(source === 'elanous' && probe.dir && !probe.inUserPath ? { pathDirs: [probe.dir] } : {}),
      human: probe.managedInUserPath ? msg.retry : msg.nextStep,
    }),
  };
}

export function buildOnboardingReport(deps: OnboardingDeps, policy: OnboardingPolicy = loadOnboardingPolicy()): OnboardingReport {
  const side = sideOf(deps);
  const env = envRows(deps, side, policy);
  if (deps.classSession) {
    let session: ClassSessionInspection;
    try { session = side === 'wsl' && deps.platform === 'win32' ? 'unknown' : deps.classSession(); } catch { session = 'unknown'; }
    env.push({ id: 'class-session', status: session === 'clear' ? 'ok' : 'human', value: session === 'clear'
      ? (deps.platform === 'darwin'
        ? 'Clean — no session grant links, keys or caches remain on this side.'
        : 'No tracked class seats or managed class keys on this side; other session data was not checked.')
      : session === 'tracked' ? 'Tracked class seat or managed class key remains on this side.'
      : 'Class session state could not be read on this side.' });
  }
  const wslRow = env.find((e) => e.id === 'wsl');
  const otherSide = side === 'wsl' || (deps.platform === 'win32' && wslRow?.status === 'ok');
  const tools = policy.tools.filter((t) => t.platforms.includes(deps.platform)).map((t) => {
    const row = toolRow(t, deps, side);
    return otherSide ? withVersionSkew(row, t, deps, side) : row;
  });
  additiveRows(deps, env, tools, policy);
  nativeReadiness(deps, side, env, tools);
  if (side === 'wsl') tools.push(...wslDevRows(deps, env));
  if (deps.platform === 'win32' && side === 'native') tools.push(windowsRustDoctorRow(deps));
  if (deps.platform === 'win32') {
    if (!tools.some(t => t.tool === 'node')) tools.push(winNativeNodeRow(deps, side));
    const { rows } = windowsDoctorPolicy();
    for (const [id, rule] of Object.entries(rows)) {
      if (!rule.command) continue;
      tools.push(toolRow({ id, label: rule.command, command: rule.command, platforms: ['win32'],
        download: rule.guide }, deps, side));
    }
    if (env.find(row => row.id === 'winget')?.status !== 'ok' && deps.run('where', ['rg'])?.code !== 0
      && !windowsRgInstalled(deps.env, deps.exists, deps.run)) {
      tools.push({ tool: 'rg', label: 'rg', side, status: 'info', installed: false, onPath: false,
        path: null, version: null, signedIn: null, tier: rows.rg!.without_winget });
    }
    for (const row of tools) {
      const rule = rows[row.tool];
      row.tier ??= rule?.tier ?? (row.optional ? 'optional' : 'required');
      if (row.tier === 'optional' && rule?.guide) {
        row.optional = true;
        row.guide = rule.guide;
      }
    }
  }
  const todo = [...env.filter(e => e.id !== 'native-ready'), ...tools].filter((r) => !('optional' in r && r.optional) && (r.status === 'fixable' || r.status === 'human' || r.status === 'manual' || r.status === 'missing')).length;
  return { side, platform: deps.platform, env, tools, todo };
}

/** WIN-DOCTOR-SYSTEM-PWSH7-ADDITIVE (대표 12-16 «시스템 전체 pwsh 7 = 추가형» · 12-18 Azure x64: a clean user got two PowerShell 7s
 *  from one `--fix`). A tool with `additive_when: <env row>` is the person's choice while that row exists and is not a dead end for
 *  this run: ok, or repairable in process (its own fix line unpacks the Elanous-owned PowerShell 7). Below the Windows floor / without
 *  an app folder the row is a person's step and Elanous keeps running on Windows PowerShell 5.1 — the system-wide install is still
 *  not run by default (it would install around the floor the runtime row asks a person to fix). An installed copy is reported as is;
 *  `doctor --add <id>` (deps.add) keeps the install line; no such env row (older callers) → unchanged. */
function additiveRows(deps: OnboardingDeps, env: OnboardingEnvRow[], tools: OnboardingToolRow[], policy: OnboardingPolicy): void {
  for (const t of policy.tools) {
    if (!t.additiveWhen || deps.add?.includes(t.id) || !env.some(e => e.id === t.additiveWhen)) continue;
    const i = tools.findIndex(r => r.tool === t.id);
    const row = tools[i];
    if (!row || row.installed) continue;
    const { fix: _fix, fallback: _fallback, human: _human, ...rest } = row;
    const human = t.additiveHumanKo && onboardingLocale(deps.env, deps.locale) === 'ko' ? t.additiveHumanKo : t.additiveHuman;
    tools[i] = { ...rest, status: 'info', optional: true, ...(human ? { human } : {}) };
  }
}

/** `doctor --add <id>` for an additive onboarding row (`additive_when` · WIN-DOCTOR-SYSTEM-PWSH7-ADDITIVE): the real report with the
 *  person's choice, then the same fix path as `--fix --yes` on that one row only — no other row's repair runs. null = no such tool here. */
export function addOnboardingTool(deps: OnboardingDeps, id: string, run: Parameters<typeof applyOnboardingFixes>[1],
  opts: { onEvent?: (e: OnboardingEvent) => void; policy?: OnboardingPolicy } = {}):
  { ran: { id: string; line: string; code: number }[]; row: OnboardingToolRow } | null {
  const policy = opts.policy ?? loadOnboardingPolicy();
  if (!policy.tools.some(t => t.id === id && t.additiveWhen && t.platforms.includes(deps.platform))) return null;
  const chosen = { ...deps, add: [...(deps.add ?? []), id] };
  const before = buildOnboardingReport(chosen, policy);
  const row = before.tools.find(t => t.tool === id);
  if (!row) return null;
  const { ran } = row.fix ? applyOnboardingFixes({ ...before, env: [], tools: [row] }, run, { ...(opts.onEvent ? { onEvent: opts.onEvent } : {}) }) : { ran: [] };
  return { ran, row: buildOnboardingReport(chosen, policy).tools.find(t => t.tool === id) ?? row };
}

const codexMessages = {
  en: { versionUnknown: 'version unknown' },
  ko: { versionUnknown: '판을 알 수 없음' },
};

const MARK: Record<OnboardingStatus, string> = { ok: '✓', fixable: '✗ fix', human: '✗ you', manual: '✗ you', missing: '✗', info: '·' };
export function formatOnboardingReport(r: OnboardingReport, opts?: { locale?: 'en' | 'ko' }): string[] {
  const lines = [`Onboarding check · ${r.platform} · ${r.side} side`];
  for (const e of r.env) lines.push(`  ${MARK[e.status]} ${e.id === 'update' ? '' : e.id + ': '}${e.value}${e.fix ? ` — fix: ${e.fix}` : ''}${e.human ? ` — ${e.human}` : ''}`);
  for (const t of r.tools) {
    if (t.guide) continue;
    if (t.summary) {
      lines.push(`  ${MARK[t.status]} ${t.summary}${t.human ? ' — ' + t.human : ''}`);
      continue;
    }
    if (t.tool === 'node') {
      const msg = nodeMessages[opts?.locale ?? onboardingLocale()];
      const version = t.requiredMajor && t.version ? msg.low(t.version, t.requiredMajor) : t.version ?? msg.present;
      const facts = t.nodePaths?.ok && !t.nodePaths.fresh && t.requiredMajor && t.version && t.source
        ? msg.practice(msg.sources[t.source], t.version.slice(1).split('.')[0]!, t.requiredMajor)
        : t.installed
        ? [version, t.source ? msg.sources[t.source] : '', t.onPath === false ? msg.offPath : ''].filter(Boolean).join(' · ')
        : msg.missing;
      lines.push(`  ${MARK[t.status]} ${t.label}: ${facts}${t.fix ? ` — fix: ${t.fix}` : ''}${t.human ? ` — ${t.human}` : ''}`);
      if (t.nodePaths?.userServers) lines.push(`      ${msg.userServers(t.nodePaths.userServers)}`);
      for (const n of t.notes ?? []) if (t.status !== 'ok') lines.push(`      note: ${n}`);
      continue;
    }
    const unknown = t.tool === 'codex-cli' && (r.platform === 'win32' || r.side === 'wsl') && !t.version;
    const fallback = unknown ? codexMessages[/^ko/i.test(Intl.DateTimeFormat().resolvedOptions().locale) ? 'ko' : 'en'].versionUnknown : 'installed';
    const facts = t.installed ? [t.version ?? fallback, t.onPath === false ? 'off PATH' : '', t.signedIn === true ? 'signed in' : t.signedIn === false ? 'not signed in' : 'sign-in not checked'].filter(Boolean).join(' · ') : 'not installed';
    lines.push(`  ${MARK[t.status]} ${t.label}: ${facts}${t.fix ? ` — fix: ${t.fix}` : ''}${t.human ? ` — ${t.human}` : ''}`);
    for (const n of t.notes ?? []) if (t.status !== 'ok') lines.push(`      note: ${n}`);
  }
  const optional = r.tools.filter(t => t.guide);
  if (optional.length) lines.push(optionalToolsLine(optional.length, 'elanous doctor --onboarding --json'));
  lines.push(r.todo ? `To do: ${r.todo} · run \`eln doctor --onboarding --fix --yes\` for the fix lines · «you» lines need a person` : 'All set — every tool on this side is ready');
  return lines;
}

/** One progress event for the screens (desktop approval guide · installer page · `--events`). */
export type OnboardingEvent =
  | { t: 'step'; id: string; status: 'running' | 'done' | 'failed'; line?: string; shellPath?: string; reason?: string; warning?: string }
  | { t: 'approval'; status: 'waiting' | 'approved' | 'declined' | 'unavailable'; steps: string[]; reason?: string }
  | { t: 'restart'; resume: boolean };
/** The one elevated run: every admin line together, one approval. `approved` false = the person said No (nothing changed). */
export type AdminRunner = (lines: string[]) => { approved: boolean; codes: number[]; restartNeeded: boolean; reason?: string; stderr?: string };

/** `--fix --yes`: user-level fix lines first (each once, through the platform shell), then every line that needs an administrator in
 *  ONE elevated run (ONBOARD-ELEVATE-ONCE) — without an admin runner (not Windows, or a remote session) those lines are reported, not
 *  run. Person-only rows are listed, never run. */
/** One fix line's outcome. `error` = a thrown message or a diagnostic supplied by the repair · `warning` = it finished but left something behind. */
export type OnboardingFixRan = { id: string; line: string; code: number; admin?: boolean; error?: string; warning?: string };
/** Runs one fix line. `warning` = a leftover that does not change `code` (a locked staging folder). */
export type OnboardingFixRunner = (line: string, step?: { id: string; pwsh?: string; fallback?: string }) =>
  { code: number; output: string; shellPath?: string; error?: string; warning?: string };

/** WIN-DOCTOR-FIX-ROW-ISOLATION — one line's exception is that line's failure, never the whole run's (12-18 arm64 clean user: the
 *  Python line's staging EPERM stopped `--fix` before the pwsh-runtime line). No line depends on an earlier one succeeding — a
 *  non-zero line already let the next run, and the onboarding policy declares no ordering beyond «powershell-7 first». */
function runFixLine(run: OnboardingFixRunner, line: string, step: { id: string; pwsh?: string; fallback?: string }): ReturnType<OnboardingFixRunner> {
  try { return run(line, step); }
  catch (e) {
    const err = e as NodeJS.ErrnoException;
    const error = `${err?.code ? `${err.code}: ` : ''}${err?.message ?? String(e)}`.replace(/^(\w+): \1: /, '$1: ');
    return { code: 1, output: error, error };
  }
}

export function applyOnboardingFixes(r: OnboardingReport, run: OnboardingFixRunner,
  opts: { runAdmin?: AdminRunner; onEvent?: (e: OnboardingEvent) => void; adminUnavailable?: string; skip?: ReadonlySet<string> } = {}):
  { ran: OnboardingFixRan[]; approval?: 'approved' | 'declined' | 'unavailable'; restartNeeded?: boolean } {
  const ran: OnboardingFixRan[] = [];
  const seen = new Set<string>(opts.skip ?? []);
  const admin: { id: string; line: string }[] = [];
  const emit = opts.onEvent ?? (() => {});
  const tools = r.tools.filter(t => !t.guide).map(t => ({ id: t.tool, fix: t.fix, admin: t.admin ?? false, path: t.path, fallback: t.fallback }));
  const first = r.platform === 'win32' ? tools.find(t => t.id === 'powershell-7') : undefined;
  const pwsh = first?.path ?? undefined;
  for (const row of [...(first ? [first] : []), ...r.env, ...tools.filter(t => t !== first)]) {
    if (!row.fix || seen.has(row.fix)) continue;
    seen.add(row.fix);
    if (row.admin) { admin.push({ id: row.id, line: row.fix }); continue; }
    emit({ t: 'step', id: row.id, status: 'running', line: row.fix });
    const res = runFixLine(run, row.fix, { id: row.id, pwsh, fallback: row === first ? first.fallback : undefined });
    ran.push({ id: row.id, line: row.fix, code: res.code, ...(res.error && { error: res.error }), ...(res.warning && { warning: res.warning }) });
    emit({ t: 'step', id: row.id, status: res.code === 0 ? 'done' : 'failed', ...(res.shellPath && { shellPath: res.shellPath }),
      ...(res.error && { reason: res.error }), ...(res.warning && { warning: res.warning }) });
  }
  if (!admin.length) return { ran };
  const steps = admin.map((a) => a.id);
  if (!opts.runAdmin) {
    emit({ t: 'approval', status: 'unavailable', steps, reason: opts.adminUnavailable ?? 'no administrator runner here' });
    return { ran, approval: 'unavailable' };
  }
  emit({ t: 'approval', status: 'waiting', steps });
  const res = opts.runAdmin(admin.map((a) => a.line));
  if (!res.approved) { emit({ t: 'approval', status: 'declined', steps, ...(res.reason ? { reason: res.reason } : {}) }); return { ran, approval: 'declined' }; }
  emit({ t: 'approval', status: 'approved', steps });
  admin.forEach((a, i) => { ran.push({ id: a.id, line: a.line, code: res.codes[i] ?? 1, admin: true }); emit({ t: 'step', id: a.id, status: (res.codes[i] ?? 1) === 0 ? 'done' : 'failed' }); });
  if (res.restartNeeded) emit({ t: 'restart', resume: true });
  return { ran, approval: 'approved', restartNeeded: res.restartNeeded };
}

/** `--fix --yes` until nothing new to run (MAC-ONBOARD-FIX-CONVERGE · 12-10 minih clean user: installing Claude Code put it in
 *  ~/.local/bin off PATH — a new fix line the same run never ran, so the to-do went 4 → 5 and a second `--fix` was needed).
 *  Each pass re-checks; a fix line runs at most once; the administrator approval is asked at most once; a PATH line that ran
 *  counts its directories as on PATH for the re-check (the person's next terminal reads the startup file). */
export function settleOnboardingFixes(deps: OnboardingDeps, run: Parameters<typeof applyOnboardingFixes>[1],
  opts: { runAdmin?: AdminRunner; onEvent?: (e: OnboardingEvent) => void; adminUnavailable?: string; maxPasses?: number; policy?: OnboardingPolicy } = {}):
  { report: OnboardingReport; ran: OnboardingFixRan[]; approval?: 'approved' | 'declined' | 'unavailable'; restartNeeded?: boolean; passes: number;
    /** 1 when any line that ran failed (threw or exited non-zero) — every other line still ran. */
    exitCode: 0 | 1 } {
  const { maxPasses = 3, policy = loadOnboardingPolicy(), ...applyOpts } = opts;
  const done = new Set<string>();
  const added: string[] = [];
  const ran: OnboardingFixRan[] = [];
  let approval: 'approved' | 'declined' | 'unavailable' | undefined;
  let restartNeeded: boolean | undefined;
  let report = buildOnboardingReport(deps, policy);
  let passes = 0;
  const rows = (r: OnboardingReport) => [...r.env, ...r.tools] as { fix?: string; pathDirs?: string[] }[];
  while (passes < maxPasses && rows(report).some((x) => x.fix && !done.has(x.fix))) {
    passes++;
    const pathDirsOf = new Map(rows(report).filter((x) => x.fix && x.pathDirs).map((x) => [x.fix!, x.pathDirs!]));
    // the administrator approval is asked once: a later pass reports new admin lines instead of asking again
    const { runAdmin, ...rest } = applyOpts;
    const res = applyOnboardingFixes(report, run, { ...rest, skip: done, ...(runAdmin && !approval ? { runAdmin } : {}) });
    for (const x of rows(report)) if (x.fix) done.add(x.fix);
    for (const r of res.ran) if (r.code === 0) for (const d of pathDirsOf.get(r.line) ?? []) if (!added.includes(d)) added.push(d);
    for (const step of res.ran) done.add(step.line);
    ran.push(...res.ran);
    approval ??= res.approval;
    restartNeeded ||= res.restartNeeded;
    report = buildOnboardingReport({ ...deps, pathAdded: added }, policy);
  }
  return { report, ran, ...(approval ? { approval } : {}), ...(restartNeeded ? { restartNeeded } : {}), passes,
    exitCode: ran.some((x) => x.code !== 0) ? 1 : 0 };
}

/** Only these tools' rows — the AI list needs a few answers, not the whole doctor. */
export function onboardingToolRows(ids: readonly string[], deps: OnboardingDeps, policy: OnboardingPolicy = loadOnboardingPolicy()): OnboardingToolRow[] {
  return policy.tools.filter((t) => ids.includes(t.id) && t.platforms.includes(deps.platform)).map((t) => toolRow(t, deps, sideOf(deps)));
}

function liveProbe(env: OnboardingDeps['env'], timeoutMs: number = 15_000): OnboardingDeps['run'] {
  return (cmd, args, override) => {
    const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: timeoutMs, windowsHide: true, env: (override ?? env) as NodeJS.ProcessEnv });
    return r.error ? null : { code: r.status ?? 1, stdout: `${r.stdout ?? ''}`, stderr: r.stderr ?? '' };
  };
}

export function liveOnboardingDeps(probeTimeoutMs?: number): OnboardingDeps {
  const platform = (process.platform === 'win32' || process.platform === 'darwin' ? process.platform : 'linux') as PlatformKey;
  // The person's PATH, not the one ensure-bin-path widened for elanous' own subprocesses (12-10 minih clean user: `claude` in ~/.local/bin
  // read «on PATH» while a new terminal said «command not found»). Windows keeps process.env — ensure-bin-path adds no Windows dirs.
  const shellPath = platform !== 'win32' && SHELL_PATH_AT_START !== undefined ? SHELL_PATH_AT_START : undefined;
  const env = shellPath === undefined ? process.env : { ...process.env, PATH: shellPath };
  return {
    platform, env, home: homedir(), exists: (p) => existsSync(p),
    classSession: () => inspectClassSession({ home: homedir(), env, platform }, seatsFile(effectiveInstanceRoot()), [deviceSeatsFile(homedir())]),
    isDirectory: p => { try { return statSync(p).isDirectory(); } catch { return false; } },
    run: liveProbe(env, probeTimeoutMs),
    ...(platform === 'win32' ? { pwshRuntime: () => livePwshRuntimeDoctor(env) } : {}),
    procVersion: () => { try { return readFileSync('/proc/version', 'utf8'); } catch { return null; } },
  };
}

export function liveOnboardingFixRunner(platform: PlatformKey, parent = process.env,
  execute: (file: string, args: string[], opts: import('node:child_process').SpawnSyncOptionsWithStringEncoding) =>
    { status: number | null; stdout?: string; stderr?: string } = spawnSync,
  pwshRuntime: () => PwshRuntimeDeps | null = () => livePwshRuntimeDeps(parent, execute),
  python: () => Pick<ReturnType<typeof windowsPython>, 'repair'> = () => windowsPython({ env: parent, home: homedir(), exists: existsSync })): OnboardingFixRunner {
  let shell: ReturnType<typeof resolvePowerShell> | undefined;
  const resolve = (discovered?: string) => resolvePowerShell(parent, { discovered, probe: execute });
  const windows = platform === 'win32';
  return (line, step) => {
    // The user-PATH line goes through the shared door in process (no child doctor · no PATH lookup for `elanous`).
    const pathDir = windows ? parseWinUserPathFixLine(line) : null;
    if (pathDir) {
      const added = ensureWinUserPathDir(pathDir, { env: parent, run: (cmd, args, env) => {
        const r = execute(cmd, [...args], { encoding: 'utf8', timeout: 60_000, windowsHide: true, env: (env ?? parent) as NodeJS.ProcessEnv });
        return r.status === null && !r.stdout && !r.stderr ? null : { code: r.status ?? 1, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
      } });
      return { code: added.ok ? 0 : 1, output: added.ok ? `user PATH ${added.updated ? '+=' : 'has'} ${pathDir}` : `user PATH: ${added.error}` };
    }
    // The Elanous-owned PowerShell 7 is unpacked in process (WIN-BUNDLED-PWSH7-RUNTIME) — hash, signatures and the atomic move
    // live in one function; a shell line could not hold them.
    if (windows && line === PWSH_RUNTIME_FIX_LINE) {
      const deps = pwshRuntime();
      if (!deps) return { code: 1, output: 'pwsh-runtime: LOCALAPPDATA is not an absolute folder' };
      const r = installPwshRuntime(deps);
      return { code: r.status === 'ok' ? 0 : 1, output: `pwsh-runtime: ${r.status}${r.detail ? ` · ${r.detail}` : ''}` };
    }
    // Only repair Python here. Running the full doctor again would also apply unrelated fixes.
    if (platform === 'win32' && line === pythonFixLine) {
      const state = python().repair();
      return { code: state.ok ? 0 : 1, output: state.value, ...(!state.ok && { error: state.value }), ...(state.warning && { warning: state.warning }) };
    }
    const installing = windows && step?.id === 'powershell-7';
    const attempt = (command: string) => {
      let env = parent;
      let shellPath: string | undefined;
      // Qualify only the executable, leaving the PowerShell payload intact.
      if (windows) command = command.replace(/^(\s*)powershell(?:\.exe)?(?=\s)/i, (_, prefix) => {
        shellPath = installing ? legacyPowerShell(parent) : (shell ??= resolve(step?.pwsh)).file;
        env = windowsPowerShellEnv(shellPath, parent);
        return prefix + '"' + shellPath + '"';
      });
      if (windows && command === upgrade.config_fix) env = { ...env, ELANOUS_NATIVE_CONFIG: getElanousConfigDir() };
      const r = windows
        // cmd /s strips the outer quotes. Keep the inner quotes around the absolute executable.
        ? execute('cmd', ['/d', '/s', '/c', `"${command}"`], { encoding: 'utf8', timeout: 600_000, windowsHide: true, windowsVerbatimArguments: true, env })
        : execute('sh', ['-c', command], { encoding: 'utf8', timeout: 600_000 });
      let code = r.status ?? 1;
      if (installing) {
        shell = resolve();
        if (!shell.version && !code) code = 1;
        // Winget runs no PowerShell script itself. Report the verified probe in that case.
        if (!shellPath && shell.version) shellPath = shell.file;
      }
      return { code, output: `${r.stdout ?? ''}${r.stderr ?? ''}`.slice(-2000), shellPath };
    };
    const result = attempt(line);
    return installing && result.code !== 0 && step.fallback ? attempt(step.fallback) : result;
  };
}

export function adminScriptText(lines: readonly string[], result: string): string {
  const errors = join(nodePath.dirname(result), 'build-tools.err');
  return [
    '[Environment]::SetEnvironmentVariable("PSModulePath", $null, "Process")',
    '$ErrorActionPreference = "Continue"', '$codes = @()',
    // Keep winget --override a single PowerShell argument through elevation.
    ...lines.map((l) => l === buildTools ? `${buildTools} 2> '${errors.replace(/'/g, "''")}'; $codes += $LASTEXITCODE` : `cmd /d /s /c "${l.replace(/"/g, '""')}"; $codes += $LASTEXITCODE`),
    `Set-Content -LiteralPath '${result.replace(/'/g, "''")}' -Value ($codes -join ',')`,
  ].join('\r\n');
}

export function writeAdminScript(script: string, lines: readonly string[], result: string): void {
  writePs1File(script, adminScriptText(lines, result));
}

/** Windows: the one elevated run. The admin lines go into one script; `Start-Process -Verb RunAs` asks Windows once (the person sees
 *  the approval guide meanwhile). Declined → nothing ran. A pending restart registers a per-user RunOnce that resumes setup at the
 *  next sign-in (HKCU — no administrator needed for that). A remote (ssh) session never tries: elevation needs the person at the PC. */
export function liveAdminRunner(env: Readonly<Record<string, string | undefined>>, resumeCommand: string,
  host: {
    platform: NodeJS.Platform;
    tmpdir: () => string;
    spawnSync: (command: string, args: string[], options: SpawnSyncOptions) => { status: number | null; stderr?: string | Buffer | null };
  } = { platform: process.platform, tmpdir, spawnSync }): { runner?: AdminRunner; unavailable?: string } {
  if (host.platform !== 'win32') return { unavailable: 'not Windows' };
  if (env.SSH_CONNECTION || env.SSH_CLIENT) return { unavailable: 'a remote (ssh) session — the approval needs the person at this PC' };
  return { runner: (lines) => {
    const dir = mkdtempSync(join(host.tmpdir(), 'eln-elevate-'));
    const script = join(dir, 'elevated.ps1');
    const result = join(dir, 'result.txt');
    const errors = join(dir, 'build-tools.err');
    const legacy = legacyPowerShell(env);
    writeAdminScript(script, lines, result);
    // the approval guide page (Figma 78-2 F2b · src/onboarding/setup-guide/approve.html) opens in the system browser just before
    // Windows asks — the same design as the desktop guide · Korean when this PC's language is Korean
    const guide = join(import.meta.dir, '../onboarding/setup-guide/approve.html');
    if (!env.ELANOUS_NO_GUIDE_PAGE && existsSync(guide)) {
      const lang = /^ko/i.test(Intl.DateTimeFormat().resolvedOptions().locale) ? 'ko' : 'en';
      const page = `${pathToFileURL(guide).href}#${lang}`;
      spawnWindowsPowerShell((file, args, env) => host.spawnSync(file, args, { env, windowsHide: true, timeout: 15_000 }), ['-NoProfile', '-Command', `Start-Process '${page.replace(/'/g, "''")}'`], env);
    }
    const r = spawnWindowsPowerShell((file, args, env) => host.spawnSync(file, args, { env, encoding: 'utf8', timeout: 1_800_000, windowsHide: true }), ['-NoProfile', '-Command',
      `try { Start-Process '${legacy.replace(/'/g, "''")}' -Verb RunAs -Wait -WindowStyle Hidden -ArgumentList '-NoProfile','-ExecutionPolicy','Bypass','-File','${script.replace(/'/g, "''")}'; exit 0 } catch { exit 5 }`], env, legacy);
    let codes: number[] = [];
    try { codes = readFileSync(result, 'utf8').trim().split(',').filter(Boolean).map(Number); } catch { codes = []; }
    let stderr = r.stderr?.toString() ?? '';
    if (lines.includes(buildTools)) {
      try { stderr = readFileSync(errors, 'utf16le').trim(); } catch { /* no elevated stderr */ }
    }
    rmSync(dir, { recursive: true, force: true });
    if (r.status !== 0 || !codes.length) return { approved: false, codes: [], restartNeeded: false, stderr, reason: r.status === 5 ? 'the approval was declined' : 'the elevated run did not report back' };
    const pending = [
      ['query', 'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Component Based Servicing\\RebootPending'],
      ['query', 'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\WindowsUpdate\\Auto Update\\RebootRequired'],
    ].some((args) => host.spawnSync('reg', args, { windowsHide: true }).status === 0);
    if (pending) host.spawnSync('reg', ['add', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\RunOnce', '/v', 'ElanousSetupResume', '/t', 'REG_SZ', '/d', resumeCommand, '/f'], { windowsHide: true });
    return { approved: true, codes, restartNeeded: pending, stderr };
  } };
}

// WIN-WSL-UPGRADE-PATH. --onboarding --wsl stays a read-only probe.
export function windowsModeRequest(options: { onboarding?: boolean; classroom?: boolean; wsl?: boolean; native?: boolean }) {
  if (options.native && (options.wsl || options.onboarding || options.classroom)) return 'invalid';
  if (options.native) return 'native';
  if (options.wsl && !options.onboarding && !options.classroom) return 'wsl';
  return undefined;
}

// The installed Windows runtime supplies the trusted module path and signer, never the recipe.
export interface WindowsRecipeRuntime {
  modulePath: string;
  signer: string;
  probe?: Pick<OnboardingDeps, 'env' | 'run'>;
}

import type { RecipeApiCard } from '../decide/recipe.js';
// The fields this function reads from the desktop engine's TargetBinding (apps/desktop/src/computer-use-engine.ts) — kept
// structural, not imported: the PWA static build type-checks src/ without apps/desktop, and that import broke the 0.4.22 prepare.
type TargetBinding = { app: string; pid: number; startedAt: string; frontmost: boolean };
import { recheckUia } from '../graph-runner/capability-providers/computer-use-action-outcome.js';

export function doctorRecipeFunction(card: RecipeApiCard, runtime: WindowsRecipeRuntime, signal: AbortSignal, binding?: TargetBinding) {
  const refused = { applied: false, started: false, reason: 'Windows API target or signature refused' };
  const { signer, modulePath } = runtime;
  if (!binding?.frontmost || binding.app !== card.app || !win32.isAbsolute(modulePath)
    || win32.basename(modulePath) !== 'UIAutomationClient.dll' || !/^[a-f0-9]{40}$/i.test(signer)) return refused;
  const { env, run } = runtime.probe ?? liveOnboardingDeps();
  const deps = { run, env: { ...env, ELN_UIA_DLL: modulePath, ELN_UIA_PIN: signer,
    ELN_UIA_TARGET: JSON.stringify({ ...card, pid: binding.pid, started: binding.startedAt }) } };
  const shell = doctorShell(deps);
  if (!shell.version?.startsWith('7.')) return refused;
  const probe = (body: string) => runPowerShellProbe(deps, ['-NoProfile', '-NonInteractive', '-Command', body], shell.file);
  const verify = `
    $ErrorActionPreference = 'Stop'
    $sig = Get-AuthenticodeSignature -LiteralPath $env:ELN_UIA_DLL
    if ($sig.Status -ne 'Valid') { exit 1 }
    $pin = $sig.SignerCertificate.Thumbprint`;
  const signature = probe(verify + '\n$pin');
  if (signature?.code !== 0 || signature.stdout.trim().toUpperCase() !== signer.toUpperCase() || signal.aborted) return refused;
  // Revalidate under a read lock in the process loading the assembly. No command text from the recipe.
  const result = probe(`
    $lock = [IO.File]::OpenRead($env:ELN_UIA_DLL)
    if (!$lock) { exit 1 }
    ${verify}
    if ($pin -ne $env:ELN_UIA_PIN) { exit 1 }
    Add-Type -LiteralPath $env:ELN_UIA_DLL
    $t = ConvertFrom-Json $env:ELN_UIA_TARGET
    $p = Get-Process -Id $t.pid
    if ($p.ProcessName -cne $t.app -or $p.StartTime.ToUniversalTime().ToString('o') -ne $t.started) { exit 1 }
    $window = [System.Windows.Automation.AutomationElement]::FromHandle($p.MainWindowHandle)
    if ($window.Current.Name -cne $t.before -or $window.Current.ProcessId -ne $t.pid) { exit 1 }
    $condition = [System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::NameProperty,$t.button)
    $buttons = $window.FindAll([System.Windows.Automation.TreeScope]::Descendants,$condition)
    if ($buttons.Count -ne 1) { exit 1 }
    $b = $buttons[0].Current
    if ($b.ProcessId -ne $t.pid -or $b.IsPassword -or !$b.IsEnabled -or $b.IsOffscreen -or
      $b.ControlType -ne [System.Windows.Automation.ControlType]::Button) { exit 1 }
    $buttons[0].GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
    $window.Current.Name | ConvertTo-Json -Compress`);
  return recheckUia(result?.code === 0, result?.code === 0 ? JSON.parse(result.stdout) : null, card.after);
}
