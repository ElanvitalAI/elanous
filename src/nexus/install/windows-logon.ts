// NEXUS · Windows user-scope Task Scheduler logon install (WIN-AUTOMATIONS-LOGON)
//
// S: macOS uses launchd (launchd.ts) and Linux uses systemd --user (systemd.ts) so the daemon stays resident.
//    Windows native had no logon-resident installer, so Automations stopped when the user closed the desktop app.
// C: Windows users need the daemon to start at logon without administrator elevation or UAC prompts, with idempotent
//    re-install (/F overwrite, 0 duplicates), clean uninstall (/Delete), and honest one-line errors on schtasks failure.
// A: Direct schtasks.exe invocations (no shell spawn) backed by graphs/policies/daemon-resident.yaml and the existing
//    parseShim() bun.exe + entry resolver from apps/desktop/src/first-run-win-native.ts.
// Three faces:
//   - observation: schtasks /Query /TN <taskName> /FO LIST + world-registry actor row on install
//   - judgement:   graphs/policies/daemon-resident.yaml (task_name · trigger=ONLOGON · run_level=LIMITED · restart_interval)
//   - repair & handover: idempotent /Create /F refresh, clean /Delete removal, honest rc+stderr one-line failure on error

import { existsSync, readFileSync } from 'node:fs';
import { win32 } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { parseShim } from '../../../apps/desktop/src/first-run-win-native.js';
import { debug } from '../../debug/log.js';
import { localWorldHost, registerWorldActorQuietly } from '../../resource-ledger/world-register.js';
import { runCli as defaultRunCli, type CliResult, type RunCli } from '../config/secrets/cli-helper.js';
import { nexusRunCommand } from './launchd.js';

export interface DaemonResidentPolicy {
  readonly taskName: string;
  readonly trigger: string;
  readonly runLevel: 'LIMITED';
  readonly restartIntervalSeconds: number;
  readonly schtasksTimeoutMs: number;
  readonly installPrefix: string;
  readonly shim: string;
  readonly daemonArgs: readonly string[];
  readonly worldActorPurpose: string;
  readonly worldActorOwner: string;
  readonly worldActorWake: string;
}

const defaultPolicyPath = fileURLToPath(new URL('../../../graphs/policies/daemon-resident.yaml', import.meta.url));
let cachedPolicy: DaemonResidentPolicy | undefined;

function need<T>(ok: boolean, value: T, where: string): T {
  if (!ok) throw new Error(`daemon-resident policy: ${where} is missing or malformed`);
  return value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && !/[\r\n\0]/.test(value);
}

function isSafeTaskName(value: unknown): value is string {
  return isNonEmptyString(value) && value.trim() === value && !/["']/.test(value);
}

function isStringList(value: unknown): value is string[] {
  return Array.isArray(value) && value.length > 0 && value.every(isNonEmptyString);
}

function isPositiveFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.round(value)));
}

/** Parse and validate graphs/policies/daemon-resident.yaml; throws on missing/malformed fields or elevated run_level. */
export function parseDaemonResidentPolicy(raw: unknown): DaemonResidentPolicy {
  const doc = need(isRecord(raw), raw as Record<string, unknown>, 'root');
  if (doc.version !== 1) throw new Error('daemon-resident policy: version must be 1');
  const root = need(isRecord(doc.daemon_resident), doc.daemon_resident as Record<string, unknown>, 'daemon_resident');
  if (root.version !== 1) throw new Error('daemon-resident policy: daemon_resident.version must be 1');
  const win = need(isRecord(root.windows_logon), root.windows_logon as Record<string, unknown>, 'daemon_resident.windows_logon');

  const taskName = need(isSafeTaskName(win.task_name), win.task_name as string, 'windows_logon.task_name');
  const trigger = need(
    isNonEmptyString(win.trigger) && /^[A-Z][A-Z0-9_]*$/.test(win.trigger),
    win.trigger as string,
    'windows_logon.trigger',
  );
  if (win.run_level !== 'LIMITED') {
    throw new Error(`daemon-resident policy: windows_logon.run_level must be LIMITED (administrator elevation is forbidden; got ${String(win.run_level)})`);
  }

  const restartIntervalRaw = need(
    isPositiveFiniteNumber(win.restart_interval_seconds),
    win.restart_interval_seconds as number,
    'windows_logon.restart_interval_seconds',
  );
  const timeoutRaw = need(
    isPositiveFiniteNumber(win.schtasks_timeout_ms),
    win.schtasks_timeout_ms as number,
    'windows_logon.schtasks_timeout_ms',
  );

  return {
    taskName,
    trigger,
    runLevel: 'LIMITED',
    restartIntervalSeconds: clamp(restartIntervalRaw, 1, 3600),
    schtasksTimeoutMs: clamp(timeoutRaw, 1000, 60_000),
    installPrefix: need(isNonEmptyString(win.install_prefix), win.install_prefix as string, 'windows_logon.install_prefix'),
    shim: need(isNonEmptyString(win.shim), win.shim as string, 'windows_logon.shim'),
    daemonArgs: need(isStringList(win.daemon_args), win.daemon_args as string[], 'windows_logon.daemon_args'),
    worldActorPurpose: need(isNonEmptyString(win.world_actor_purpose), win.world_actor_purpose as string, 'windows_logon.world_actor_purpose'),
    worldActorOwner: need(isNonEmptyString(win.world_actor_owner), win.world_actor_owner as string, 'windows_logon.world_actor_owner'),
    worldActorWake: need(isNonEmptyString(win.world_actor_wake), win.world_actor_wake as string, 'windows_logon.world_actor_wake'),
  };
}

export function loadDaemonResidentPolicy(opts: { policyPath?: string; readFile?: (path: string) => string } = {}): DaemonResidentPolicy {
  if (!opts.policyPath && !opts.readFile) {
    cachedPolicy ??= parseDaemonResidentPolicy(parse(readFileSync(defaultPolicyPath, 'utf8')));
    return cachedPolicy;
  }
  const reader = opts.readFile ?? ((p: string) => readFileSync(p, 'utf8'));
  return parseDaemonResidentPolicy(parse(reader(opts.policyPath ?? defaultPolicyPath)));
}

export interface WindowsLogonCommandOpts {
  policy?: DaemonResidentPolicy;
  command?: readonly string[];
  localAppData?: string;
  shimPath?: string;
  env?: Readonly<Record<string, string | undefined>>;
  readFile?: (path: string) => string;
  execPath?: string;
  script?: string | undefined;
  exists?: (path: string) => boolean;
}

/**
 * Resolve `[bun.exe, entry, ...daemonArgs]` by reusing `parseShim()` from `first-run-win-native.ts`.
 * Falls back to `nexusRunCommand()` when no installed Windows shim is present (e.g. dev checkout).
 */
export function resolveWindowsDaemonCommand(opts: WindowsLogonCommandOpts = {}): string[] {
  const policy = opts.policy ?? loadDaemonResidentPolicy();
  if (opts.command && opts.command.length > 0) {
    return [...opts.command];
  }
  const env = opts.env ?? process.env;
  const localAppData = opts.localAppData ?? env.LOCALAPPDATA ?? '';
  const shimPath = opts.shimPath
    ?? (localAppData ? win32.join(localAppData, policy.installPrefix, ...policy.shim.split('\\')) : undefined);
  if (shimPath) {
    const reader = opts.readFile ?? ((p: string) => readFileSync(p, 'utf8'));
    try {
      const parsed = parseShim(reader(shimPath), shimPath);
      if (parsed) return [parsed.bun, parsed.entry, ...policy.daemonArgs];
    } catch {
      // Missing or unreadable shim falls through to nexusRunCommand.
    }
  }
  const fallback = nexusRunCommand(opts.execPath, opts.script, opts.exists ?? existsSync);
  if (fallback.length >= 2 && fallback[0] !== 'elanous') {
    return [fallback[0]!, fallback[1]!, ...policy.daemonArgs];
  }
  return [fallback[0] ?? 'elanous', ...policy.daemonArgs];
}

function quoteTaskRunToken(token: string, alwaysQuote: boolean): string {
  if (/[\r\n\0]/.test(token)) {
    throw new Error('windows-logon: task command token must not contain control characters');
  }
  const needsQuotes = alwaysQuote || /[\s"'&|<>^]/.test(token) || /[\\/]/.test(token);
  if (!needsQuotes) return token;
  return `"${token.replace(/"/g, '\\"')}"`;
}

/** Format `[bun, entry, ...args]` into the single `/TR` string argument expected by `schtasks /Create`. */
export function formatTaskRunCommand(command: readonly string[]): string {
  if (command.length === 0) {
    throw new Error('windows-logon: daemon command must not be empty');
  }
  return command.map((token, idx) => quoteTaskRunToken(token, idx === 0)).join(' ');
}

export interface WindowsLogonEnvironment {
  readonly platform: NodeJS.Platform;
  readonly taskName: string;
  readonly trigger: string;
  readonly runLevel: 'LIMITED';
  readonly restartIntervalSeconds: number;
  readonly timeoutMs: number;
  readonly command: readonly string[];
  readonly taskRun: string;
}

export interface WindowsLogonOpts extends WindowsLogonCommandOpts {
  platformOverride?: NodeJS.Platform;
  taskName?: string;
  runCli?: RunCli;
  /**
   * World ledger path injected via deps.
   * When omitted, windows-logon functions never fall back to the ambient/production ledger;
   * a CLI entrypoint that wants production registration passes `resourceLedgerPath()` explicitly.
   */
  ledgerPath?: string;
  host?: string;
  now?: () => Date;
}

export function resolveWindowsLogonEnvironment(opts: WindowsLogonOpts = {}): WindowsLogonEnvironment {
  const policy = opts.policy ?? loadDaemonResidentPolicy();
  const platform = opts.platformOverride ?? process.platform;
  const taskName = opts.taskName ?? policy.taskName;
  if (!isSafeTaskName(taskName)) {
    throw new Error(`windows-logon: invalid task name: ${String(taskName)}`);
  }
  const command = resolveWindowsDaemonCommand({ ...opts, policy });
  const taskRun = formatTaskRunCommand(command);
  return {
    platform,
    taskName,
    trigger: policy.trigger,
    runLevel: policy.runLevel,
    restartIntervalSeconds: policy.restartIntervalSeconds,
    timeoutMs: policy.schtasksTimeoutMs,
    command,
    taskRun,
  };
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function formatSchtasksError(action: string, result: CliResult): string {
  const detail = oneLine(result.stderr) || oneLine(result.stdout) || 'unknown error';
  return `${action} exit ${result.exitCode}: ${detail}`;
}

function isTaskNotFound(result: CliResult): boolean {
  const combined = `${result.stderr}\n${result.stdout}`;
  return /cannot find the file specified|cannot find the path|does not exist|지정된 파일을 찾을 수 없습니다/i.test(combined);
}

async function runSchtasks(cli: RunCli, argv: string[], timeoutMs: number): Promise<CliResult> {
  try {
    return await cli(argv, { timeoutMs });
  } catch (err) {
    return { exitCode: 1, stdout: '', stderr: err instanceof Error ? err.message : String(err) };
  }
}

export type InstallWindowsLogonOutcome =
  | {
      outcome: 'installed';
      taskName: string;
      argv: readonly string[];
      env: WindowsLogonEnvironment;
      registeredInLedger: boolean;
    }
  | { outcome: 'not-supported'; reason: string }
  | { outcome: 'error'; reason: string; exitCode?: number; taskName: string };

/**
 * Install or refresh (idempotent via `/F`) the user-scope Windows Task Scheduler logon task.
 * Runs `schtasks /Create /SC ONLOGON /TN <taskName> /TR <taskRun> /RL LIMITED /F` without administrator rights.
 */
export async function installWindowsLogonTask(opts: WindowsLogonOpts = {}): Promise<InstallWindowsLogonOutcome> {
  const policy = opts.policy ?? loadDaemonResidentPolicy();
  const env = resolveWindowsLogonEnvironment({ ...opts, policy });
  if (env.platform !== 'win32') {
    return { outcome: 'not-supported', reason: `windows-logon install is Windows-only (current: ${env.platform})` };
  }

  const argv = [
    'schtasks',
    '/Create',
    '/SC', env.trigger,
    '/TN', env.taskName,
    '/TR', env.taskRun,
    '/RL', env.runLevel,
    '/F',
  ];
  const cli = opts.runCli ?? defaultRunCli;
  const result = await runSchtasks(cli, argv, env.timeoutMs);
  if (result.exitCode !== 0) {
    return {
      outcome: 'error',
      reason: formatSchtasksError('schtasks /Create', result),
      exitCode: result.exitCode,
      taskName: env.taskName,
    };
  }

  if (debug.enabled) {
    debug.log('nexus.install.windows-logon.create', env.taskName, {
      trigger: env.trigger,
      runLevel: env.runLevel,
    });
  }

  // WORLD-REGISTRY: only write to the ledger when the caller explicitly passes `ledgerPath` via deps.
  // Never fall back to the ambient/production ledger here; a CLI entrypoint passes `resourceLedgerPath()` explicitly.
  const ledgerPath = opts.ledgerPath?.trim();
  let registeredInLedger = false;
  if (ledgerPath) {
    try {
      const host = opts.host ?? localWorldHost();
      registeredInLedger = registerWorldActorQuietly(
        {
          id: `win-logon:${env.taskName}@${host}`,
          kind: 'supervisor',
          host,
          purpose: policy.worldActorPurpose,
          owner: policy.worldActorOwner,
          wake: policy.worldActorWake,
          meta: {
            platform: 'win32',
            taskName: env.taskName,
            trigger: env.trigger,
            runLevel: env.runLevel,
            taskRun: env.taskRun,
            restartIntervalSeconds: env.restartIntervalSeconds,
          },
        },
        'elanous-install',
        {
          path: ledgerPath,
          ...(opts.now ? { now: opts.now() } : {}),
        },
      );
    } catch {
      registeredInLedger = false;
    }
  }

  return {
    outcome: 'installed',
    taskName: env.taskName,
    argv,
    env,
    registeredInLedger,
  };
}

export type UninstallWindowsLogonOutcome =
  | { outcome: 'uninstalled'; taskName: string; removed: true }
  | { outcome: 'not-installed'; taskName: string }
  | { outcome: 'not-supported'; reason: string }
  | { outcome: 'error'; reason: string; exitCode?: number; taskName: string };

/** Remove the user-scope Windows Task Scheduler logon task via `schtasks /Delete /TN <taskName> /F`. */
export async function uninstallWindowsLogonTask(opts: WindowsLogonOpts = {}): Promise<UninstallWindowsLogonOutcome> {
  const policy = opts.policy ?? loadDaemonResidentPolicy();
  const platform = opts.platformOverride ?? process.platform;
  const taskName = opts.taskName ?? policy.taskName;
  if (platform !== 'win32') {
    return { outcome: 'not-supported', reason: `windows-logon uninstall is Windows-only (current: ${platform})` };
  }
  if (!isSafeTaskName(taskName)) {
    return { outcome: 'error', reason: `windows-logon: invalid task name: ${String(taskName)}`, taskName: String(taskName) };
  }

  const cli = opts.runCli ?? defaultRunCli;
  const result = await runSchtasks(cli, ['schtasks', '/Delete', '/TN', taskName, '/F'], policy.schtasksTimeoutMs);
  if (result.exitCode === 0) {
    if (debug.enabled) debug.log('nexus.install.windows-logon.delete', taskName);
    return { outcome: 'uninstalled', taskName, removed: true };
  }
  if (isTaskNotFound(result)) {
    return { outcome: 'not-installed', taskName };
  }
  return {
    outcome: 'error',
    reason: formatSchtasksError('schtasks /Delete', result),
    exitCode: result.exitCode,
    taskName,
  };
}

export type StatusWindowsLogonOutcome =
  | { outcome: 'installed'; taskName: string; running: boolean; statusText: string; raw: string }
  | { outcome: 'not-installed'; taskName: string }
  | { outcome: 'not-supported'; reason: string }
  | { outcome: 'error'; reason: string; exitCode?: number; taskName: string };

/** Inspect the user-scope Windows Task Scheduler logon task via `schtasks /Query /TN <taskName> /FO LIST`. */
export async function statusWindowsLogonTask(opts: WindowsLogonOpts = {}): Promise<StatusWindowsLogonOutcome> {
  const policy = opts.policy ?? loadDaemonResidentPolicy();
  const platform = opts.platformOverride ?? process.platform;
  const taskName = opts.taskName ?? policy.taskName;
  if (platform !== 'win32') {
    return { outcome: 'not-supported', reason: `windows-logon status is Windows-only (current: ${platform})` };
  }
  if (!isSafeTaskName(taskName)) {
    return { outcome: 'error', reason: `windows-logon: invalid task name: ${String(taskName)}`, taskName: String(taskName) };
  }

  const cli = opts.runCli ?? defaultRunCli;
  const result = await runSchtasks(cli, ['schtasks', '/Query', '/TN', taskName, '/FO', 'LIST'], policy.schtasksTimeoutMs);
  if (result.exitCode === 0) {
    const raw = result.stdout || '';
    const statusMatch = /^Status:\s*(.+)$/im.exec(raw);
    const statusText = statusMatch ? statusMatch[1]!.trim() : 'Ready';
    const running = /^running$/i.test(statusText);
    return { outcome: 'installed', taskName, running, statusText, raw };
  }
  if (isTaskNotFound(result)) {
    return { outcome: 'not-installed', taskName };
  }
  return {
    outcome: 'error',
    reason: formatSchtasksError('schtasks /Query', result),
    exitCode: result.exitCode,
    taskName,
  };
}
