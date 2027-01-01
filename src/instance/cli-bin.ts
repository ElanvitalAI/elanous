// Canonical env roots & CLI binary resolution (ELANOUS-ENV-ROOTS · 0.4.1 P1):
//   ELANOUS_HOME      = install root (~/.local/share/elanous · bin/eln · bin/els)
//   ELANOUS_STATE_DIR = state root   (~/.elanous)
// The trigger tick runs from cron/launchd/systemd with PATH=/usr/bin:/bin and an unfamiliar cwd, so:
//   1. Internal calls use absolute paths (`elanousCliArgv`, `installedBin`).
//   2. On startup (`bin/elanous.mjs`), `prependElanousBinToPath` prepends this process's own bin dir
//      (`$ELANOUS_HOME/bin` / runtime bin) to `PATH` so any child spawned by `eln` finds `eln` and `els`.
import { existsSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { prodInstanceRoot } from './resolve.js';

/** Canonical install root (`ELANOUS_HOME`, default `~/.local/share/elanous`). Never a state root. */
export function elanousHomeDir(env: NodeJS.ProcessEnv = process.env, home: string = homedir()): string {
  const explicit = env.ELANOUS_HOME?.trim();
  if (explicit) return explicit;
  const xdg = env.XDG_DATA_HOME?.trim();
  return xdg ? join(xdg, 'elanous') : join(home, '.local', 'share', 'elanous');
}

/** Canonical state root (`ELANOUS_STATE_DIR` / `ELANOUS_CONFIG_DIR`, default `~/.elanous`). */
export function elanousStateDir(env: NodeJS.ProcessEnv = process.env, home: string = homedir()): string {
  return env.ELANOUS_STATE_DIR?.trim() || env.ELANOUS_CONFIG_DIR?.trim() || prodInstanceRoot(home);
}

/** Bin directory under the canonical install root (`$ELANOUS_HOME/bin`). */
export function elanousBinDir(env: NodeJS.ProcessEnv = process.env, home: string = homedir()): string {
  return join(elanousHomeDir(env, home), 'bin');
}

const SHIPPED_CODE_ROOT = resolve(import.meta.dir, '../..');

export interface RuntimeRootFn {
  (opts?: { readonly shipped?: boolean }): string;
  readonly shipped: () => string;
  readonly shippedCodeRoot: string;
}

/** The code root of the running elanous (the graph runner stamps ELANOUS_RUNTIME_ROOT on every cmd: child). */
export const runtimeRoot: RuntimeRootFn = Object.assign(
  (opts?: { readonly shipped?: boolean }): string =>
    opts?.shipped ? SHIPPED_CODE_ROOT : process.env.ELANOUS_RUNTIME_ROOT?.trim() || SHIPPED_CODE_ROOT,
  {
    shipped: (): string => SHIPPED_CODE_ROOT,
    shippedCodeRoot: SHIPPED_CODE_ROOT,
  },
);

/** An installed launcher by absolute path (`$ELANOUS_HOME/bin/<name>`) · the bare name when not installed. */
export function installedBin(name: string, env: NodeJS.ProcessEnv = process.env, home: string = homedir()): string {
  const p = join(elanousBinDir(env, home), name);
  return existsSync(p) ? p : name;
}

/** argv prefix for «eln …» from inside a loop/graph node: [bun, <runtime>/bin/elanous.mjs] — absolute, cwd- and PATH-free. */
export function elanousCliArgv(env: NodeJS.ProcessEnv = process.env, home: string = homedir()): string[] {
  const cli = join(runtimeRoot(), 'bin', 'elanous.mjs');
  if (existsSync(cli)) return [process.execPath, cli];
  return [installedBin('eln', env, home)];
}

export interface WindowsOldCleanupResult {
  readonly removed: readonly string[];
  readonly skipped: readonly string[];
}

export interface WindowsOldCleanupOpts {
  readonly home?: string;
  readonly scriptPath?: string;
  readonly platform?: NodeJS.Platform;
  readonly execPath?: string;
  readonly cleanupDirs?: readonly string[];
  readonly manifestPaths?: readonly string[];
  readonly asidePrefix?: string;
  readonly readdir?: (dir: string) => string[];
  readonly unlink?: (file: string) => void;
}

const INSTALLER_ASIDE_BASENAMES = new Set(['bun.exe', 'elanous.cmd', 'eln.cmd']);
const ASIDE_CLEANUP_MANIFEST = 'update-aside-cleanup.json';

function leafName(filePath: string): string {
  const parts = filePath.split(/[\\/]/);
  return parts[parts.length - 1] ?? '';
}

function parentDirNormalized(filePath: string): string {
  const normalized = filePath.replaceAll('\\', '/').replace(/\/+$/, '');
  const idx = normalized.lastIndexOf('/');
  return (idx > 0 ? normalized.slice(0, idx) : normalized).toLowerCase();
}

function normalizeDirForMatch(dir: string): string {
  return dir.replaceAll('\\', '/').replace(/\/+$/, '').toLowerCase();
}

function isOwnedAsideUpdateFile(name: string, asidePrefix: string): boolean {
  const idx = name.lastIndexOf(asidePrefix);
  if (idx <= 0) return false;
  const base = name.slice(0, idx).toLowerCase();
  if (!INSTALLER_ASIDE_BASENAMES.has(base)) return false;
  const suffix = name.slice(idx + asidePrefix.length);
  return /^\d+$/.test(suffix);
}

/**
 * WIN-UPDATE-FILE-LOCK: removes only installer-owned `.old-<pid>` backups (`bun.exe`, `elanous.cmd`, `eln.cmd`)
 * parked aside during a Windows self-update once the new version starts, preferring the installer's manifest file.
 * Unrelated `*.old-*` files are never deleted; locked backups are skipped silently with 0 error lines.
 */
export function cleanupWindowsOldUpdateFiles(
  env: NodeJS.ProcessEnv = process.env,
  opts: WindowsOldCleanupOpts = {},
): WindowsOldCleanupResult {
  const os = opts.platform ?? process.platform;
  if (os !== 'win32') return { removed: [], skipped: [] };
  const asidePrefix = opts.asidePrefix ?? '.old-';
  const readDir = opts.readdir ?? ((dir: string) => readdirSync(dir));
  const unlinkFile = opts.unlink ?? ((file: string) => unlinkSync(file));
  const dirs: string[] = [];
  const manifests: string[] = [];
  const addDir = (dir: string | null | undefined) => {
    if (!dir || dirs.includes(dir)) return;
    dirs.push(dir);
  };
  const addManifest = (prefixDir: string | null | undefined) => {
    if (!prefixDir) return;
    const candidate = join(prefixDir, ASIDE_CLEANUP_MANIFEST);
    if (!manifests.includes(candidate)) manifests.push(candidate);
  };
  if (opts.manifestPaths) {
    for (const p of opts.manifestPaths) {
      if (p && !manifests.includes(p)) manifests.push(p);
    }
  }
  if (opts.cleanupDirs) {
    for (const dir of opts.cleanupDirs) addDir(dir);
  } else {
    const home = opts.home ?? env.HOME ?? homedir();
    const explicitPrefix = env.ELANOUS_INSTALL_PREFIX?.trim();
    if (explicitPrefix) {
      addDir(join(explicitPrefix, 'bin'));
      addManifest(explicitPrefix);
    }
    const homePrefix = elanousHomeDir(env, home);
    addDir(join(homePrefix, 'bin'));
    addManifest(homePrefix);
    const localAppData = env.LOCALAPPDATA?.trim();
    if (localAppData) {
      const localPrefix = join(localAppData, 'elanous');
      addDir(join(localPrefix, 'bin'));
      addManifest(localPrefix);
      const bunRuntimeRoot = join(localAppData, 'Elanous', 'runtime', 'bun');
      try {
        for (const versionDir of readDir(bunRuntimeRoot)) addDir(join(bunRuntimeRoot, versionDir));
      } catch { /* runtime bun dir absent or unreadable — skip silently */ }
    }
    const script = opts.scriptPath ?? process.argv[1];
    if (script) {
      const installedMatch = /^(.*)[\\/](?:current|versions[\\/][^\\/]+)[\\/]node_modules[\\/]elanous[\\/]bin[\\/][^\\/]+$/u.exec(script);
      if (installedMatch?.[1]) {
        addDir(join(installedMatch[1], 'bin'));
        addManifest(installedMatch[1]);
      }
    }
    const execPath = opts.execPath ?? (env.NODE_ENV === 'test' ? undefined : process.execPath);
    if (execPath && leafName(execPath).toLowerCase() === 'bun.exe') addDir(dirname(execPath));
  }
  const allowedDirs = new Set(dirs.map(normalizeDirForMatch));
  const removed: string[] = [];
  const skipped: string[] = [];
  const seenTargets = new Set<string>();
  const manifestHandledDirs = new Set<string>();

  for (const manifestPath of manifests) {
    let raw: string;
    try { raw = readFileSync(manifestPath, 'utf8'); } catch { continue; }
    const manifestPrefixDir = dirname(manifestPath);
    manifestHandledDirs.add(normalizeDirForMatch(join(manifestPrefixDir, 'bin')));
    manifestHandledDirs.add(normalizeDirForMatch(manifestPrefixDir));
    let listed: string[] = [];
    try {
      const parsed = JSON.parse(raw) as { files?: unknown } | unknown;
      if (parsed && typeof parsed === 'object' && 'files' in parsed) {
        const files = (parsed as { files?: unknown }).files;
        if (Array.isArray(files)) listed = files.filter((f): f is string => typeof f === 'string' && f.trim().length > 0);
        else if (typeof files === 'string' && files.trim()) listed = [files];
      }
    } catch {
      continue;
    }
    const remaining: string[] = [];
    for (const target of listed) {
      const name = leafName(target);
      if (!isOwnedAsideUpdateFile(name, asidePrefix)) continue;
      const targetParent = parentDirNormalized(target);
      if (allowedDirs.size > 0 && !allowedDirs.has(targetParent)) continue;
      manifestHandledDirs.add(targetParent);
      const key = target.toLowerCase();
      if (seenTargets.has(key)) continue;
      seenTargets.add(key);
      if (!existsSync(target)) continue;
      try {
        unlinkFile(target);
        removed.push(target);
      } catch {
        skipped.push(target);
        remaining.push(target);
      }
    }
    try {
      if (remaining.length === 0) unlinkSync(manifestPath);
      else writeFileSync(manifestPath, JSON.stringify({ version: 1, files: remaining }));
    } catch { /* never fail startup on manifest maintenance */ }
  }

  for (const dir of dirs) {
    if (manifestHandledDirs.has(normalizeDirForMatch(dir))) continue;
    let entries: string[];
    try { entries = readDir(dir); } catch { continue; }
    for (const name of entries) {
      if (!isOwnedAsideUpdateFile(name, asidePrefix)) continue;
      const target = join(dir, name);
      const key = target.toLowerCase();
      if (seenTargets.has(key)) continue;
      seenTargets.add(key);
      try {
        unlinkFile(target);
        removed.push(target);
      } catch {
        skipped.push(target);
      }
    }
  }
  return { removed, skipped };
}

const UNIX_SYSTEM_PATH_DIRS = new Set([
  '/usr/local/sbin',
  '/usr/local/bin',
  '/usr/sbin',
  '/usr/bin',
  '/sbin',
  '/bin',
  '/opt/homebrew/bin',
  '/opt/homebrew/sbin',
  '/usr/games',
  '/usr/local/games',
  '/snap/bin',
]);

function isSystemPathDir(dir: string, windows: boolean, env: NodeJS.ProcessEnv): boolean {
  const normalized = (windows ? dir.replaceAll('\\', '/') : dir).replace(/\/+$/u, '');
  if (!normalized) return false;
  if (UNIX_SYSTEM_PATH_DIRS.has(normalized)) return true;
  if (!windows) return false;
  const lower = normalized.toLowerCase();
  const sysRoot = (env.SystemRoot ?? env.WINDIR ?? 'C:\\Windows').replaceAll('\\', '/').replace(/\/+$/u, '').toLowerCase();
  return lower === sysRoot || lower.startsWith(`${sysRoot}/system32`);
}

/**
 * Insert the running eln's own bin directory (`$ELANOUS_HOME/bin`, plus the running executable's sibling bin when it
 * holds `eln`/`els`) into `env.PATH` ahead of standard system directories so child processes spawned under
 * `PATH=/usr/bin:/bin` find `eln` and `els` without shadowing caller-prepended tool directories (e.g. `gh` shims or
 * test fake-bin directories).
 * Idempotent: preserves existing PATH order and never duplicates an entry already present.
 */
export function prependElanousBinToPath(
  env: NodeJS.ProcessEnv = process.env,
  opts: { home?: string; scriptPath?: string; exists?: (p: string) => boolean } & WindowsOldCleanupOpts = {},
): string {
  try { cleanupWindowsOldUpdateFiles(env, opts); } catch { /* never fail CLI startup on cleanup */ }
  const home = opts.home ?? env.HOME ?? homedir();
  const exists = opts.exists ?? existsSync;
  // The Windows install has `eln.cmd` in its bin folder, and its paths are written with `\`.
  const windows = (opts.platform ?? process.platform) === 'win32';
  const candidates: string[] = [];
  const addIfPresent = (dir: string | null | undefined, requireBin = true) => {
    if (!dir) return;
    if (candidates.includes(dir)) return;
    if (!requireBin || ['eln', 'els', 'elanous', ...(windows ? ['eln.cmd', 'elanous.cmd'] : [])].some((name) => exists(join(dir, name)))) {
      candidates.push(dir);
    }
  };

  // 1. Canonical install root bin (`$ELANOUS_HOME/bin`)
  addIfPresent(elanousBinDir(env, home), true);
  // 2. Installed prefix inferred from `<prefix>/(current|versions/<v>)/node_modules/elanous/bin/elanous.mjs`
  const script = opts.scriptPath ?? process.argv[1];
  if (script) {
    const installedMatch = /^(.*)\/(?:current|versions\/[^/]+)\/node_modules\/elanous\/bin\/[^/]+$/u.exec(windows ? script.replaceAll('\\', '/') : script);
    if (installedMatch?.[1]) addIfPresent(join(installedMatch[1], 'bin'), true);
    addIfPresent(dirname(script), true);
  }
  // 3. Running runtime bin dir
  addIfPresent(join(runtimeRoot(), 'bin'), true);

  const currentParts = (env.PATH ?? '').split(delimiter).filter(Boolean);
  const toPrepend = candidates.filter((dir) => !currentParts.includes(dir));
  const insertIdx = currentParts.findIndex((dir) => isSystemPathDir(dir, windows, env));
  const merged = toPrepend.length === 0
    ? [...currentParts]
    : insertIdx === -1
      ? [...currentParts, ...toPrepend]
      : [...currentParts.slice(0, insertIdx), ...toPrepend, ...currentParts.slice(insertIdx)];
  // ELAN-WORKDIR-CONTRACT: an Elan body's parent put its own eln shim dir first (ELANOUS_ELN_BIN_DIR) — it stays first, so a
  // test-universe body never reaches the installed eln through the install bin prepended here (12-03 gcp4 universe leak).
  const pinned = env.ELANOUS_ELN_BIN_DIR?.trim();
  const offloadShim = env.ELANOUS_HOST_ROLE === 'hq'
    ? currentParts.find((dir) => exists(join(dir, 'shim-rules.sh')) && exists(join(dir, 'bun')))
    : undefined;
  if (offloadShim) {
    const firstCandidateIdx = merged.findIndex((dir) => candidates.includes(dir));
    const shimIdx = merged.indexOf(offloadShim);
    if (firstCandidateIdx !== -1 && shimIdx > firstCandidateIdx) {
      merged.splice(shimIdx, 1);
      merged.splice(firstCandidateIdx, 0, offloadShim);
    }
  }
  if (pinned && exists(join(pinned, 'eln'))) {
    const nextPinned = [pinned, ...merged.filter((d) => d !== pinned)].join(delimiter);
    env.PATH = nextPinned;
    return nextPinned;
  }
  const nextPath = merged.join(delimiter);
  env.PATH = nextPath;
  return nextPath;
}

/** B6 / Z7 isolation audit input for an env-roots child execution inside a test or zero-base universe. */
export interface EnvRootsB6AuditInput {
  readonly env: Readonly<NodeJS.ProcessEnv>;
  readonly universeRoot: string;
  readonly allowedRoots?: readonly string[];
  readonly trustedCommands: readonly string[];
  readonly observedCommands: readonly string[];
  readonly observedPaths: readonly string[];
}

/** Result of auditing an env-roots execution against the zero-base B6 / Z7 contract. */
export interface EnvRootsB6AuditResult {
  readonly ok: boolean;
  readonly installRoot: string;
  readonly stateRoot: string;
  readonly rootsDistinct: boolean;
  readonly untrustedCommands: readonly string[];
  readonly forbiddenServiceCalls: readonly string[];
  readonly outOfUniversePaths: readonly string[];
}

const isInsideRoot = (candidate: string, root: string): boolean => {
  const rel = relative(resolve(root), resolve(candidate));
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
};

/**
 * Verify zero-base B6 / Z7 linkage for ELANOUS-ENV-ROOTS:
 * - ELANOUS_HOME (install root) and ELANOUS_STATE_DIR (state root) are distinct and inside the allowed universe roots
 * - Every observed child command basename is a subset of `trustedCommands`
 * - Zero host service-manager calls (`launchctl`, `crontab`, `systemctl`)
 * - Zero out-of-universe file paths
 */
export function auditEnvRootsChildIsolation(input: EnvRootsB6AuditInput): EnvRootsB6AuditResult {
  const allowed = [resolve(input.universeRoot), ...(input.allowedRoots ?? []).map((p) => resolve(p))];
  const installRoot = elanousHomeDir(input.env, input.env.HOME ?? input.universeRoot);
  const stateRoot = elanousStateDir(input.env, input.env.HOME ?? input.universeRoot);
  const rootsDistinct = resolve(installRoot) !== resolve(stateRoot);

  const trustSet = new Set(input.trustedCommands.map((c) => basename(c.trim())));
  const forbiddenNames = new Set(['launchctl', 'crontab', 'systemctl']);
  const untrustedCommands: string[] = [];
  const forbiddenServiceCalls: string[] = [];

  for (const rawCmd of input.observedCommands) {
    const cmd = basename(rawCmd.trim());
    if (!cmd) continue;
    if (forbiddenNames.has(cmd)) forbiddenServiceCalls.push(rawCmd);
    if (!trustSet.has(cmd)) untrustedCommands.push(rawCmd);
  }

  const outOfUniversePaths: string[] = [];
  for (const candidate of [installRoot, stateRoot, ...input.observedPaths]) {
    if (!candidate.trim()) continue;
    if (!allowed.some((root) => isInsideRoot(candidate, root))) {
      outOfUniversePaths.push(candidate);
    }
  }

  const ok = rootsDistinct && untrustedCommands.length === 0 && forbiddenServiceCalls.length === 0 && outOfUniversePaths.length === 0;
  return {
    ok,
    installRoot,
    stateRoot,
    rootsDistinct,
    untrustedCommands,
    forbiddenServiceCalls,
    outOfUniversePaths,
  };
}
