// kit/config-overwrite-guard — OPS-CONFIG-OVERWRITE-GUARD (0.4.3 P0).
//
// S: the ops-universe config.json went from ~6KB to 253 bytes in one write: the `llm` and `onboarding` blocks vanished and
//    only default-save residue stayed. Every elanous started afterwards saw needsFirstRun and stopped at the first-run
//    «Choose LLM» menu, even with --provider/--model/--resume (7 hands stalled · OP evidence 20261201 «추가 ③»).
// C: the config writers (saveUserConfig · nexus writeUserConfig · .bak restore · import undo) overwrote whatever was on
//    disk without looking at it, and a test process writing the ops config was not refused on this path.
// Q: how does one write that drops the «configured install» blocks get stopped, and how does a legitimate big shrink
//    leave an actor for the next incident?
// A: {@link guardConfigWrite} runs before every config write, inside the writer's lock:
//      1. a test process writing inside the account's ops root → refused outright (instance/test-write-guard);
//      2. not the ops-universe config (isolated --config-dir / state dir / test root) → no-op;
//      3. a top-level protected block (policy YAML) present on disk and missing from the new bytes → refused
//         ({@link ConfigOverwriteRefusedError}) unless the caller passes an explicit intent (`reset` · `restore`);
//      4. an allowed write that drops a block or shrinks below the policy ratio → the old bytes are kept next to the file
//         (`config.json.bak-guard-<ms>-<pid>`) and one `config.guard` event names the actor (argv · pid · cwd).
//    No automatic restore — the backup is for a person to choose.
// 세 얼굴: 관측 = debug log `config.guard` (overwrite-refused · shrink-backup) / 판단 근거 = graphs/policies/
//          config-overwrite-guard.yaml + guardConfigWrite / 수복과 인계 = the guard backup file (a person restores it).
import { copyFileSync, existsSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';
import { debug } from '../../debug/log.js';
import { prodInstanceRoot } from '../../instance/resolve.js';
import { assertNotTestWritingOps, opsRoots, physicalPath, testProcessSignal } from '../../instance/test-write-guard.js';

/** Signal identifying a mission process (which must never write the host's own config). */
export function missionProcessSignal(env: Readonly<Record<string, string | undefined>> = process.env): string | null {
  if (env.ELANOUS_MISSION_CONTEXT?.trim()) return 'ELANOUS_MISSION_CONTEXT';
  if (env.ELANOUS_TRACK?.trim().startsWith('MISSION-')) return 'ELANOUS_TRACK';
  return null;
}

/** Why a caller may drop a protected block: an explicit reset/uninstall flow, or a restore of earlier bytes. */
export type ConfigWriteIntent = 'reset' | 'restore';

export interface ConfigGuardPolicy {
  protectedKeys: string[];
  /** Back up when new bytes < old bytes × ratio. Undefined = back up on any shrink (fail-safe). */
  shrinkBackupRatio?: number;
  /** Guard backups kept per config file. Undefined = keep all (fail-safe). */
  keepBackups?: number;
}

export const CONFIG_GUARD_POLICY_FILE = join(dirname(fileURLToPath(import.meta.url)), '../../../graphs/policies/config-overwrite-guard.yaml');

/** Load the policy. Unreadable or malformed → the fail-safe: protect llm + onboarding, back up on any shrink, keep all. */
export function loadConfigGuardPolicy(file: string = CONFIG_GUARD_POLICY_FILE): ConfigGuardPolicy {
  try {
    const o = parseYaml(readFileSync(file, 'utf8')) as Record<string, unknown>;
    const keys = Array.isArray(o.protected_keys) ? o.protected_keys.filter((k): k is string => typeof k === 'string' && k.trim() !== '') : [];
    if (!keys.length) throw new Error('protected_keys empty');
    const ratio = typeof o.shrink_backup_ratio === 'number' && Number.isFinite(o.shrink_backup_ratio) && o.shrink_backup_ratio > 0 ? o.shrink_backup_ratio : undefined;
    const keep = typeof o.keep_backups === 'number' && Number.isInteger(o.keep_backups) && o.keep_backups > 0 ? o.keep_backups : undefined;
    return { protectedKeys: keys, ...(ratio !== undefined ? { shrinkBackupRatio: ratio } : {}), ...(keep !== undefined ? { keepBackups: keep } : {}) };
  } catch (error) {
    try { debug.log('config.guard', 'policy-unreadable', { file, error: error instanceof Error ? error.message : String(error) }); } catch { /* fail-safe below */ }
    return { protectedKeys: ['llm', 'onboarding'] };
  }
}

let cachedPolicy: ConfigGuardPolicy | null = null;
function policy(): ConfigGuardPolicy { return (cachedPolicy ??= loadConfigGuardPolicy()); }

export class ConfigOverwriteRefusedError extends Error {
  readonly dropped: string[];
  constructor(path: string, dropped: string[]) {
    super(`[config-guard] refused: this write would drop ${dropped.join(', ')} from the ops config (${path}). `
      + 'A configured install must keep them — load the current config and change only what you mean to, '
      + 'or pass an explicit intent (reset/restore) from a real reset or uninstall flow.');
    this.name = 'ConfigOverwriteRefusedError';
    this.dropped = dropped;
  }
}

export class MissionHostConfigWriteRefusedError extends Error {
  readonly signal: string;
  constructor(path: string, signal: string) {
    super(`[config-guard] refused: a mission (${signal}) tried to write the host's own configuration (${path}). `
      + 'Use an isolated --config-dir / ELANOUS_STATE_DIR instead.');
    this.name = 'MissionHostConfigWriteRefusedError';
    this.signal = signal;
  }
}

export interface ConfigGuardDeps {
  /** The ops-universe config path(s). Default: `<prodInstanceRoot()>/config.json` and account `opsRoots()`. */
  opsConfigPaths?: string[];
  /** Test-process signal. Default: instance/test-write-guard. Injected null lets a unit test reach the shrink logic. */
  testSignal?: () => string | null;
  /** Mission-process signal. Default: {@link missionProcessSignal}. */
  missionSignal?: () => string | null;
  policy?: ConfigGuardPolicy;
  log?: (event: string, data: Record<string, unknown>) => void;
  now?: () => number;
}

export type ConfigGuardVerdict =
  | { kind: 'not-ops' }
  | { kind: 'allowed'; backup?: string; dropped: string[]; oldBytes: number; newBytes: number };

function actor(): Record<string, unknown> {
  return { argv: process.argv.slice(1).join(' '), pid: process.pid, cwd: process.cwd() };
}

function topLevelKeys(text: string): Set<string> | null {
  try {
    const parsed = JSON.parse(text) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? new Set(Object.keys(parsed)) : null;
  } catch { return null; }
}

function isOpsConfig(path: string, opsPaths: string[]): boolean {
  const target = physicalPath(path);
  return opsPaths.some((p) => physicalPath(p) === target);
}

function pruneBackups(path: string, keep: number | undefined): void {
  if (keep === undefined) return;
  const prefix = `${basename(path)}.bak-guard-`;
  const dir = dirname(path);
  const rows = readdirSync(dir).filter((n) => n.startsWith(prefix))
    .map((n) => ({ n, t: statSync(join(dir, n)).mtimeMs })).sort((a, b) => b.t - a.t || b.n.localeCompare(a.n));
  for (const row of rows.slice(keep)) rmSync(join(dir, row.n), { force: true });
}

/** Run before writing `nextText` to `path`. Throws {@link TestOpsWriteRefusedError} / {@link MissionHostConfigWriteRefusedError} / {@link ConfigOverwriteRefusedError};
 *  otherwise returns what it did (a backup is already on disk when `backup` is set). */
export function guardConfigWrite(
  path: string,
  nextText: string,
  opts: { intent?: ConfigWriteIntent; what?: string } = {},
  deps: ConfigGuardDeps = {},
): ConfigGuardVerdict {
  const what = opts.what ?? 'write config.json';
  const signal = deps.testSignal ?? testProcessSignal;
  // 1 — a test process never writes the account's ops root, whatever the intent.
  if (signal() !== null) assertNotTestWritingOps(path, what);
  // 2 — isolated universes are not this guard's business.
  const opsPaths = deps.opsConfigPaths ?? [...new Set([join(prodInstanceRoot(), 'config.json'), ...opsRoots().map((r) => join(r, 'config.json'))])];
  if (!isOpsConfig(path, opsPaths)) return { kind: 'not-ops' };
  const log = deps.log ?? ((event: string, data: Record<string, unknown>) => {
    try { debug.log('config.guard', event, data, { level: event === 'overwrite-refused' || event === 'mission-overwrite-refused' ? 'warn' : 'info' }); } catch { /* the verdict stands */ }
  });
  // 2b — a mission never writes the host's own configuration, whatever the intent or keys.
  const missionSig = (deps.missionSignal ?? missionProcessSignal)();
  if (missionSig !== null) {
    log('mission-overwrite-refused', { path, what, signal: missionSig, intent: opts.intent ?? null, ...actor() });
    throw new MissionHostConfigWriteRefusedError(path, missionSig);
  }
  const pol = deps.policy ?? policy();
  const newBytes = Buffer.byteLength(nextText, 'utf8');
  if (!existsSync(path)) return { kind: 'allowed', dropped: [], oldBytes: 0, newBytes };
  const oldText = readFileSync(path, 'utf8');
  const oldBytes = Buffer.byteLength(oldText, 'utf8');
  const oldKeys = topLevelKeys(oldText);
  const newKeys = topLevelKeys(nextText) ?? new Set<string>();
  const dropped = oldKeys ? pol.protectedKeys.filter((k) => oldKeys.has(k) && !newKeys.has(k)) : [];
  // 3 — dropping a «configured install» block needs an explicit intent.
  if (dropped.length && !opts.intent) {
    log('overwrite-refused', { path, what, oldBytes, newBytes, dropped, ...actor() });
    throw new ConfigOverwriteRefusedError(path, dropped);
  }
  // 4 — a big shrink (or an intended drop) keeps the old bytes and names the actor.
  const shrunk = newBytes < oldBytes && (pol.shrinkBackupRatio === undefined || newBytes < oldBytes * pol.shrinkBackupRatio);
  if (!shrunk && !dropped.length) return { kind: 'allowed', dropped, oldBytes, newBytes };
  const backup = `${path}.bak-guard-${(deps.now ?? Date.now)()}-${process.pid}`;
  copyFileSync(path, backup);
  try { pruneBackups(path, pol.keepBackups); } catch { /* pruning is hygiene */ }
  log('shrink-backup', { path, what, intent: opts.intent ?? null, oldBytes, newBytes, dropped, backup, ...actor() });
  return { kind: 'allowed', backup, dropped, oldBytes, newBytes };
}
