// Canonical env roots & CLI binary resolution (ELANOUS-ENV-ROOTS · 0.4.1 P1):
//   ELANOUS_HOME      = install root (~/.local/share/elanous · bin/eln · bin/els)
//   ELANOUS_STATE_DIR = state root   (~/.elanous)
// The trigger tick runs from cron/launchd/systemd with PATH=/usr/bin:/bin and an unfamiliar cwd, so:
//   1. Internal calls use absolute paths (`elanousCliArgv`, `installedBin`).
//   2. On startup (`bin/elanous.mjs`), `prependElanousBinToPath` prepends this process's own bin dir
//      (`$ELANOUS_HOME/bin` / runtime bin) to `PATH` so any child spawned by `eln` finds `eln` and `els`.
import { existsSync } from 'node:fs';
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

/** The code root of the running elanous (the graph runner stamps ELANOUS_RUNTIME_ROOT on every cmd: child). */
export const runtimeRoot = (): string => process.env.ELANOUS_RUNTIME_ROOT?.trim() || resolve(import.meta.dir, '../..');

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

/**
 * Prepend the running eln's own bin directory (`$ELANOUS_HOME/bin`, plus the running executable's sibling bin when it
 * holds `eln`/`els`) to `env.PATH` so child processes spawned under `PATH=/usr/bin:/bin` find `eln` and `els`.
 * Idempotent: preserves existing PATH order and never duplicates an entry already at the front.
 */
export function prependElanousBinToPath(
  env: NodeJS.ProcessEnv = process.env,
  opts: { home?: string; scriptPath?: string; exists?: (p: string) => boolean } = {},
): string {
  const home = opts.home ?? env.HOME ?? homedir();
  const exists = opts.exists ?? existsSync;
  const candidates: string[] = [];
  const addIfPresent = (dir: string | null | undefined, requireBin = true) => {
    if (!dir) return;
    if (candidates.includes(dir)) return;
    if (!requireBin || exists(join(dir, 'eln')) || exists(join(dir, 'els')) || exists(join(dir, 'elanous'))) {
      candidates.push(dir);
    }
  };

  // 1. Canonical install root bin (`$ELANOUS_HOME/bin`)
  addIfPresent(elanousBinDir(env, home), true);
  // 2. Installed prefix inferred from `<prefix>/(current|versions/<v>)/node_modules/elanous/bin/elanous.mjs`
  const script = opts.scriptPath ?? process.argv[1];
  if (script) {
    const installedMatch = /^(.*)\/(?:current|versions\/[^/]+)\/node_modules\/elanous\/bin\/[^/]+$/u.exec(script);
    if (installedMatch?.[1]) addIfPresent(join(installedMatch[1], 'bin'), true);
    addIfPresent(dirname(script), true);
  }
  // 3. Running runtime bin dir
  addIfPresent(join(runtimeRoot(), 'bin'), true);

  const currentParts = (env.PATH ?? '').split(delimiter).filter(Boolean);
  const toPrepend = candidates.filter((dir) => !currentParts.includes(dir));
  // ELAN-WORKDIR-CONTRACT: an Elan body's parent put its own eln shim dir first (ELANOUS_ELN_BIN_DIR) — it stays first, so a
  // test-universe body never reaches the installed eln through the install bin prepended here (12-03 gcp4 universe leak).
  const pinned = env.ELANOUS_ELN_BIN_DIR?.trim();
  const offloadShim = env.ELANOUS_HOST_ROLE === 'hq'
    ? currentParts.find((dir) => exists(join(dir, 'shim-rules.sh')) && exists(join(dir, 'bun')))
    : undefined;
  if (offloadShim) {
    const pin = pinned && exists(join(pinned, 'eln')) ? [pinned] : [];
    const next = [...pin, offloadShim, ...candidates, ...currentParts];
    const nextPath = next.filter((dir, index) => next.indexOf(dir) === index).join(delimiter);
    env.PATH = nextPath;
    return nextPath;
  }
  if (pinned && exists(join(pinned, 'eln'))) {
    const nextPinned = [pinned, ...toPrepend, ...currentParts].filter((d, i) => i === 0 || d !== pinned).join(delimiter);
    env.PATH = nextPinned;
    return nextPinned;
  }
  const nextPath = [...toPrepend, ...currentParts].join(delimiter);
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
