import { accessSync, constants, existsSync, lstatSync, statSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { posix, win32 } from 'node:path';
import { legacyPowerShell } from './win-powershell-child.cjs';
import nativePack from '../../graphs/policies/desktop-win-native-fallback.yaml';
import gitPack from '../../graphs/policies/bundled-git.yaml';
import policy from '../../graphs/policies/shell-profiles.yaml';

type ShellEnv = Readonly<Record<string, string | undefined>>;

export interface PosixShellDeps {
  platform?: NodeJS.Platform;
  env?: ShellEnv;
  existsSync?: (path: string) => boolean;
  gitExecPath?: () => string | undefined;
  /** Same injected policy reader as ShellAdapterDeps. A shell chosen from the cache must not ignore it. */
  readShellProfiles?: () => unknown;
}

export type PosixShellResult = { found: true; path: string } | { found: false; reason: string };

const MISSING_SHELL = 'Git Bash not found: set ELANOUS_GIT_BASH_PATH or install Git for Windows.';
const POSIX_SH = '/bin/sh';

export function resolvePosixShell(deps: PosixShellDeps = {}): PosixShellResult {
  const platform = deps.platform ?? process.platform;
  const env = deps.env ?? process.env;
  if (platform !== 'win32') return { found: true, path: env.SHELL ?? POSIX_SH };

  const path = findGitBash(deps, shellPolicy(deps.readShellProfiles).gitBash);
  return path ? { found: true, path } : { found: false, reason: MISSING_SHELL };
}

function findGitBash(deps: PosixShellDeps, profile: ShellProfilesPolicy['gitBash']): string | undefined {
  const env = deps.env ?? process.env;
  const exists = deps.existsSync ?? existsSync;
  const usable = (path: string | undefined): path is string =>
    !!path && win32.basename(path).toLowerCase() === profile.executable
    && !/(?:^|[\\/])system32(?:[\\/]|$)/i.test(win32.normalize(path))
    && exists(path);
  if (usable(env.ELANOUS_GIT_BASH_PATH)) return env.ELANOUS_GIT_BASH_PATH;

  const gitExecPath = deps.gitExecPath ?? (() => {
    const result = spawnSync('git', ['--exec-path'], { encoding: 'utf8', timeout: 5000, windowsHide: true });
    return result.status === 0 ? result.stdout.trim() : undefined;
  });
  let gitPath: string | undefined;
  try { gitPath = gitExecPath(); } catch { /* git may not be installed */ }
  const gitCore = gitPath ? win32.normalize(gitPath.trim()) : undefined;
  const gitRoot = gitCore && win32.basename(gitCore).toLowerCase() === 'git-core'
    && win32.basename(win32.dirname(gitCore)).toLowerCase() === 'libexec'
    ? win32.dirname(win32.dirname(win32.dirname(gitCore))) : undefined;
  // git --exec-path ends in <Git>/{mingw64,usr}/libexec/git-core.
  if (gitRoot) {
    for (const relative of profile.relativeToGitRoot) {
      const candidate = win32.join(gitRoot, relative);
      if (usable(candidate)) return candidate;
    }
  }
  return installationPaths(win32, env, profile.locations).find(usable);
}

/** Converts a missing Windows Git Bash into an actionable error before any spawn. */
export function requirePosixShell(fallback: '/bin/sh' | '/bin/bash' = '/bin/sh', deps: PosixShellDeps = {}): string {
  const result = resolvePosixShell(deps);
  if (!result.found) {
    const error = new Error(result.reason);
    error.stack = result.reason;
    throw error;
  }
  // Keep the historical fallback for callers that used /bin/bash rather than /bin/sh.
  const env = deps.env ?? process.env;
  return (deps.platform ?? process.platform) !== 'win32' && !env.SHELL ? fallback : result.path;
}

/** Non-executed fallback for remote and explicit-program transport contexts. */
export function posixShellHint(fallback: '/bin/sh' | '/bin/bash' = '/bin/bash', env: NodeJS.ProcessEnv = process.env): string {
  return env.SHELL ?? fallback;
}

/** Literal interpreter calls retain their exact POSIX executable and argv. */
export function requirePosixShellCommand(command: '/bin/sh' | 'sh' | 'bash', deps: PosixShellDeps = {}): string {
  return (deps.platform ?? process.platform) === 'win32' ? requirePosixShell('/bin/sh', deps) : command;
}

export type ShellKind = 'pwsh' | 'powershell' | 'bash' | 'sh' | 'zsh' | 'dash' | 'ksh';
type InteractiveCandidate = ShellKind | 'env-shell';
type ScriptCandidate = 'git-bash' | 'mingit-sh' | 'sh' | 'bash';

interface InstallLocation {
  root?: string;
  path: string;
}

interface ShellProfile {
  executable: string;
  interactive: string[];
  command: string[];
  locations?: InstallLocation[];
}

interface ShellProfilesPolicy {
  webterm: { login_shells: string[]; login_args: string[]; powershell_utf8: string[]; powershell_5_scripts: string };
  windows: { interactive: InteractiveCandidate[]; script: ScriptCandidate[] };
  posix: { interactive: InteractiveCandidate[]; script: ScriptCandidate[] };
  profiles: Record<ShellKind, ShellProfile>;
  gitBash: { executable: string; relativeToGitRoot: string[]; locations: InstallLocation[] };
}

export interface ShellAdapterDeps extends PosixShellDeps {
  statSync?: (path: string) => { isFile(): boolean } | undefined;
  lstatSync?: (path: string) => { isSymbolicLink(): boolean } | undefined;
  /** Value of global.shellPath, when the caller has loaded settings. */
  shellPath?: string;
  /** Read a decoded shell-profiles YAML document for this lookup only. */
  readShellProfiles?: () => unknown;
}

export interface UserShell {
  path: string;
  kind: ShellKind | 'other';
  args: string[];
  /** Windows: PowerShell opened because no Git Bash is here. */
  gitMissing?: true;
}

const SHELL_KINDS: readonly ShellKind[] = ['pwsh', 'powershell', 'bash', 'sh', 'zsh', 'dash', 'ksh'];

export class InvalidShellProfilesPolicy extends Error {
  constructor(field: string) {
    super(field);
    this.name = 'InvalidShellProfilesPolicy';
  }
}

function record(value: unknown, field: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new InvalidShellProfilesPolicy(field);
  }
  return value as Record<string, unknown>;
}

function token(value: unknown): value is string {
  return typeof value === 'string' && value.trim() === value && value.length > 0 && !value.includes('\0');
}

function list<T>(value: unknown, allowed: (item: unknown) => item is T, field: string): T[] {
  if (!Array.isArray(value) || !value.length || !value.every(allowed) || new Set(value).size !== value.length) {
    throw new InvalidShellProfilesPolicy(field);
  }
  return value;
}

function candidates<T extends string>(value: unknown, allowed: readonly T[], field: string): T[] {
  return list(value, (item): item is T => allowed.some((candidate) => candidate === item), field);
}

function locations(value: unknown, field: string): InstallLocation[] {
  return list(value, (item): item is InstallLocation => {
    const entry = record(item, field);
    return token(entry.path) && (entry.root === undefined
      ? posix.isAbsolute(entry.path)
      : token(entry.root) && !win32.parse(entry.path).root && !entry.path.split(/[\\/]/).includes('..'));
  }, field);
}

export function loadShellProfilesPolicy(value: unknown = policy): ShellProfilesPolicy {
  const raw = record(value, 'shell-profiles');
  const webterm = record(raw.webterm, 'webterm');
  const windows = record(raw.windows, 'windows');
  const posixPolicy = record(raw.posix, 'posix');
  const source = record(raw.profiles, 'profiles');
  candidates(Object.keys(source), SHELL_KINDS, 'profiles');
  const profiles = {} as ShellProfilesPolicy['profiles'];
  for (const kind of SHELL_KINDS) {
    const profile = record(source[kind], `profiles.${kind}`);
    if (!token(profile.executable) || /[\\/:]/.test(profile.executable)) {
      throw new InvalidShellProfilesPolicy(`profiles.${kind}.executable`);
    }
    profiles[kind] = {
      executable: profile.executable,
      interactive: list(profile.interactive, token, `profiles.${kind}.interactive`),
      command: list(profile.command, token, `profiles.${kind}.command`),
      locations: profile.locations === undefined ? [] : locations(profile.locations, `profiles.${kind}.locations`),
    };
  }
  const gitBash = record(raw.gitBash, 'gitBash');
  if (!token(gitBash.executable) || /[\\/:]/.test(gitBash.executable)) {
    throw new InvalidShellProfilesPolicy('gitBash');
  }
  const relativeToGitRoot = list(gitBash.relativeToGitRoot, (path): path is string =>
    token(path) && !win32.parse(path).root && !path.split(/[\\/]/).includes('..')
    && win32.basename(path) === gitBash.executable, 'gitBash.relativeToGitRoot');
  return {
    webterm: {
      login_shells: list(webterm.login_shells, token, 'webterm.login_shells'),
      login_args: list(webterm.login_args, token, 'webterm.login_args'),
      powershell_utf8: list(webterm.powershell_utf8, token, 'webterm.powershell_utf8'),
      powershell_5_scripts: list([webterm.powershell_5_scripts], token, 'webterm.powershell_5_scripts')[0]!,
    },
    windows: {
      interactive: candidates(windows.interactive, ['pwsh', 'powershell'], 'windows.interactive'),
      script: candidates(windows.script, ['git-bash', 'mingit-sh'], 'windows.script'),
    },
    posix: {
      interactive: candidates(posixPolicy.interactive, ['env-shell', ...SHELL_KINDS], 'posix.interactive'),
      script: candidates(posixPolicy.script, ['sh', 'bash'], 'posix.script'),
    },
    profiles,
    gitBash: {
      executable: gitBash.executable,
      relativeToGitRoot,
      locations: locations(gitBash.locations, 'gitBash.locations'),
    },
  };
}

let cachedPolicy: ShellProfilesPolicy | undefined;

function shellPolicy(read?: ShellAdapterDeps['readShellProfiles']): ShellProfilesPolicy {
  // A failed read must never fall through to the cached installation policy.
  if (read) return loadShellProfilesPolicy(read() ?? null);
  return cachedPolicy ??= loadShellProfilesPolicy();
}

function installationPaths(pathApi: typeof posix | typeof win32, env: ShellEnv, entries: InstallLocation[]) {
  return entries.flatMap(({ root, path }) => {
    if (!root) return [path];
    const base = env[root];
    return base ? [pathApi.join(base, path)] : [];
  });
}

/** Shared by packaging, the Electron daemon host and the mingit-sh candidate. */
export function bundledGitPolicy(value: unknown = gitPack) {
  const raw = record(value, 'bundled-git');
  const { version, url, source, sha256, dir, git_rel, sh_rel, prefer_system_git, rename_tries, rename_wait_ms } = raw;
  const place = record(record(policy, 'shell-profiles')['mingit-sh'], 'mingit-sh'), root = place.root;
  const copy = record(place.user_copy, 'mingit-sh.user_copy'), user_copy = { root: copy.root, path: copy.path };
  const executable = (v: unknown): v is string =>
    token(v) && /^(?:[\w-]+\\)+[\w-]+\.exe$/i.test(v);
  const count = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) > 0;
  if (!token(version) || !/^\d+(?:\.\d+)+$/.test(version) || !count(rename_tries) || !count(rename_wait_ms)
    || !token(url) || !url.includes('{version}') || new URL(url).protocol !== 'https:'
    || !token(source) || new URL(source).protocol !== 'https:'
    || !token(sha256) || !/^[a-f0-9]{64}$/.test(sha256)
    || !token(dir) || !/^[\w-]+$/.test(dir) || !executable(git_rel) || !executable(sh_rel)
    || typeof prefer_system_git !== 'boolean' || !token(root) || !/^ELANOUS_[A-Z_]+$/.test(root)
    || !token(user_copy.root) || !token(user_copy.path)) {
    throw new InvalidShellProfilesPolicy('bundled-git');
  }
  return { version, url: url.replace('{version}', version), source, sha256, dir, git_rel, sh_rel, prefer_system_git, rename_tries, rename_wait_ms, root, user_copy: { root: user_copy.root, path: user_copy.path } };
}

function shellLookup(deps: ShellAdapterDeps) {
  const windows = (deps.platform ?? process.platform) === 'win32';
  const env = deps.env ?? process.env;
  const pathApi = windows ? win32 : posix;
  function exists(path: string): boolean {
    if (windows && win32.extname(path).toLowerCase() !== '.exe') return false;
    try {
      if (deps.existsSync) return deps.existsSync(path);
      let file;
      try {
        file = deps.statSync ? deps.statSync(path) : statSync(path, { throwIfNoEntry: false });
        if (!file) return false;
      } catch (error) {
        if ((error as NodeJS.ErrnoException)?.code !== 'EACCES') return false;
      }
      if (!file?.isFile()) {
        // Bun can launch Store AppExecLinks even when following the link fails.
        if (!windows || win32.basename(win32.dirname(win32.normalize(path))).toLowerCase() !== 'windowsapps') return false;
        const link = deps.lstatSync ? deps.lstatSync(path) : lstatSync(path, { throwIfNoEntry: false });
        return link?.isSymbolicLink() === true;
      }
      if (!windows) accessSync(path, constants.X_OK);
      return true;
    } catch {
      // Files outside our reach must not hide candidates later on PATH.
      return false;
    }
  }
  const pathDirs = (env.PATH ?? (windows ? env.Path : undefined) ?? '').split(pathApi.delimiter)
    .map((entry) => windows ? entry.trim().replace(/^"(.*)"$/, '$1') : entry)
    .filter((entry) => pathApi.isAbsolute(entry));
  const policy = shellPolicy(deps.readShellProfiles);

  function find(kind: ShellKind) {
    const profile = policy.profiles[kind];
    return [...pathDirs.map((dir) => pathApi.join(dir, profile.executable)),
      ...installationPaths(pathApi, env, profile.locations ?? [])].find((path) => pathApi.isAbsolute(path) && exists(path));
  }

  function isWindowsBashLauncher(path: string): boolean {
    return /(?:^|[\\/])(?:system32|windowsapps)(?:[\\/]|$)/i.test(win32.normalize(path));
  }

  function findScriptGitBash() {
    const usable = (path: string) => !isWindowsBashLauncher(path) && exists(path);
    return findGitBash({ ...deps, existsSync: usable }, policy.gitBash)
      ?? pathDirs.map((dir) => win32.join(dir, policy.gitBash.executable)).find(usable);
  }

  function selected(path: string | undefined, allowUnknown = false): UserShell | undefined {
    if (typeof path !== 'string' || !pathApi.isAbsolute(path)) return;
    const name = pathApi.basename(path);
    const basename = windows ? name.toLowerCase() : name;
    if (windows && basename === policy.gitBash.executable && isWindowsBashLauncher(path)) return;
    const kind = windows && basename === policy.gitBash.executable ? 'bash'
      : SHELL_KINDS.find((kind) => policy.profiles[kind].executable === basename);
    if ((!kind && !allowUnknown) || !exists(path)) return;
    return kind ? { path, kind, args: [...policy.profiles[kind].interactive] } : { path, kind: 'other', args: [] };
  }

  return { windows, env, find, findScriptGitBash, selected, policy, exists };
}

/** Interactive desktop tabs only. Script callers still require a POSIX interpreter. */
export function windowsTerminalShell(deps: ShellAdapterDeps & { /** The caller tells it in its own words: nothing is printed in the shell. */ quiet?: boolean } = {}): UserShell | undefined {
  if ((deps.platform ?? process.platform) !== 'win32') return;
  const { env, selected, exists } = shellLookup(deps);
  const configured = selected(deps.shellPath, true) ?? selected(env.SHELL, true);
  if (configured) return { ...configured, args: webtermShellArgs(configured.path, 'win32', deps.readShellProfiles) };
  const bash = resolvePosixShell({ ...deps, existsSync: exists });
  if (bash.found) return { path: bash.path, kind: 'bash', args: webtermShellArgs(bash.path, 'win32', deps.readShellProfiles) };

  const ps = legacyPowerShell(env);
  if (!exists(ps)) return; // Webterm can still discover a nonstandard user shell.
  const args = webtermShellArgs(ps, 'win32', deps.readShellProfiles);
  if (deps.quiet) return { path: ps, kind: 'powershell', args, gitMissing: true };
  const notice = /^ko/i.test(env.LC_ALL || env.LANG || Intl.DateTimeFormat().resolvedOptions().locale)
    ? 'Git Bash 없음 — PowerShell 로 열었습니다 · 설치하려면 elanous doctor --add git-bash'
    : 'Git Bash was not found — opened PowerShell. To install Git for Windows, run elanous doctor --add git-bash';
  // The profile ends in -NoExit -Command <UTF-8 setup>. Only fixed text enters PowerShell.
  args[args.length - 1] += "; Write-Host '" + notice + "'";
  return { path: ps, kind: 'powershell', args, gitMissing: true };
}

/** Keep the freshly read user PATH and include the desktop shim and running Bun. */
export function terminalRuntimeEnv(overlay: Record<string, string>, env: ShellEnv = process.env) {
  const native = nativePack.desktop_win_native_fallback;
  const dirs = [env.LOCALAPPDATA && win32.dirname(win32.join(env.LOCALAPPDATA, native.install_prefix, native.shim)),
    process.platform === 'win32' && win32.dirname(process.execPath)].filter((dir): dir is string => !!dir && win32.isAbsolute(dir));
  const key = (source: ShellEnv) => Object.keys(source).find(k => k.toLowerCase() === 'path');
  const name = key(overlay) ?? key(env) ?? 'Path';
  const current = overlay[name] ?? env[name] ?? '';
  return { ...overlay, [name]: [...new Set([...dirs, ...current.split(';').filter(Boolean)])].join(';') };
}

/** Webterm starts POSIX login shells and keeps PowerShell interactive after its startup command.
 *  `read` is the same lookup that chose the shell. Omitting it reads the cached default policy,
 *  which drops injected interactive and webterm arguments. */
export function webtermShellArgs(path: string, platform = process.platform, read?: ShellAdapterDeps['readShellProfiles']): string[] {
  const { webterm, profiles, gitBash } = shellPolicy(read);
  if (platform !== 'win32') {
    return webterm.login_shells.includes(posix.basename(path)) ? [...webterm.login_args] : [];
  }
  const name = win32.basename(path).toLowerCase();
  if (name === gitBash.executable) return [...profiles.bash.interactive];
  const profile = [profiles.pwsh, profiles.powershell].find(p => p.executable === name);
  if (!profile) return [];
  const args = [...profile.interactive, ...webterm.powershell_utf8];
  // The last argument is the startup command. Only the PowerShell of Windows itself needs the line: see the policy.
  if (profile === profiles.powershell) args[args.length - 1] += `; ${webterm.powershell_5_scripts}`;
  return args;
}

/** Resolve the interactive shell. A configured path takes precedence over automatic discovery. */
export function userShell(deps: ShellAdapterDeps = {}, mode?: 'webterm'): UserShell {
  if (mode !== 'webterm') return resolveUserShell(deps);
  const platform = deps.platform ?? process.platform;
  if (platform !== 'win32') {
    const policy = shellPolicy(deps.readShellProfiles);
    const env = deps.env ?? process.env;
    // Keep the historical SHELL or /bin/bash choice even when PATH shadows bash.
    const path = shellLookup(deps).selected(deps.shellPath, true)?.path || env.SHELL || policy.profiles.bash.locations?.[0]?.path;
    if (!path) throw new InvalidShellProfilesPolicy('profiles.bash.locations');
    const kind = SHELL_KINDS.find(k => policy.profiles[k].executable === posix.basename(path)) ?? 'other';
    return { path, kind, args: webtermShellArgs(path, platform, deps.readShellProfiles) };
  }
  const shell = resolveUserShell(deps);
  return { ...shell, args: webtermShellArgs(shell.path, platform, deps.readShellProfiles) };
}

function resolveUserShell(deps: ShellAdapterDeps): UserShell {
  const { windows, env, find, selected, policy } = shellLookup(deps);
  const preferred = selected(deps.shellPath, true)
    ?? (windows ? selected(env.SHELL) ?? selected(env.ELANOUS_GIT_BASH_PATH) : undefined);
  if (preferred) return preferred;

  for (const kind of (windows ? policy.windows : policy.posix).interactive) {
    if (kind === 'env-shell') {
      const fromEnv = selected(env.SHELL, true);
      if (fromEnv) return fromEnv;
    } else {
      const path = find(kind);
      if (path) return { path, kind, args: [...policy.profiles[kind].interactive] };
    }
  }
  throw new Error('needs-user-shell');
}

export type ScriptShellResult =
  | { found: true; path: string; args: string[] }
  | { found: false; reason: 'needs-sh' };

/** The returned args precede the script text in argv. */
export function scriptShell(deps: ShellAdapterDeps = {}): ScriptShellResult {
  const { windows, find, findScriptGitBash, policy, env, exists } = shellLookup(deps);
  for (const candidate of (windows ? policy.windows : policy.posix).script) {
    if (candidate === 'mingit-sh') {
      const git = bundledGitPolicy();
      const own = env[git.root], local = env[git.user_copy.root];
      for (const root of [own, local && win32.join(local, git.user_copy.path)]) {
        if (!root || !win32.isAbsolute(root)) continue;
        const path = win32.join(root, git.sh_rel);
        if (exists(path)) return { found: true, path, args: [...policy.profiles.sh.command] };
      }
      continue;
    }
    const kind = candidate === 'git-bash' ? 'bash' : candidate;
    const path = candidate === 'git-bash' ? findScriptGitBash() : find(kind);
    if (path) return { found: true, path, args: [...policy.profiles[kind].command] };
  }
  return { found: false, reason: 'needs-sh' };
}

/** A bare program or tokens run directly; any other text is a line for a shell. */
export const isShellLine = (cmd: string, args: number): boolean => args === 0 && /[ \t|&;<>$`(){}[\]"'\\*?]/.test(cmd);

export function shellArgsFor(kind: ShellKind, command: string): string[] {
  return [...shellPolicy().profiles[kind].command, command];
}

/** Quote one argument in shell source, before passing that source to shellArgsFor. */
export function quoteFor(kind: ShellKind, arg: string): string {
  const escaped = kind === 'pwsh' || kind === 'powershell'
    ? arg.replace(/['‘’‚‛]/g, '$&$&')
    : arg.replace(/'/g, "'\\''");
  return `'${escaped}'`;
}

// Also consumed directly by plain Node lifecycle scripts before TypeScript is available.
export { spawnWindowsPowerShell, windowsPowerShellEnv } from './win-powershell-child.cjs';
