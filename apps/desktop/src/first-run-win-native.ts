/// <reference path="./powershell-text.d.ts" />
/// <reference path="./bun-version-text.d.ts" />
// WIN-NATIVE-FALLBACK (대표 12-14 15:4x «wsl 설치가 안 되면 네이티브로 진행»): the Windows first run when WSL cannot run.
// S: first-run-win.ts has one road — the WSL setup kit. A PC whose CPU virtualization is off, whose company policy turns WSL
//    off, whose Windows is too old, whose person has no administrator (or said no to the one prompt), or where WSL stayed
//    missing after two restarts stopped with a line for IT, and Elanous never started.
// C: the CLI and the daemon run on Windows itself: the official install.ps1 (bun bootstrap · no administrator · no restart)
//    and `eln nexus run` answered /v1/health in 4 s on the 12-14 test PC (elangram) once the boot path stopped assuming POSIX.
// A: the kit runs first, as before. When it stops on a code in graphs/policies/desktop-win-native-fallback.yaml (check.json
//    `blocked`, written by scripts/windows-setup.ps1) or the administrator prompt is declined, the same «kit» step installs
//    Elanous on Windows itself, starts its daemon and says «Ready (on Windows)» with one line about WSL. A marker file keeps
//    the app on that road at the next launch; a later WSL kit run that succeeds (File › Linux side (WSL)… › Check again)
//    stops the Windows daemon and removes the marker — WSL takes over.
// Three faces: observation = check.json codes, the marker, runtime.json + /v1/health · judgement = the policy's code list ·
// repair & handover = the native install + wake; anything else keeps the kit's own failure line (and its IT line).
import { spawnWindowsPowerShell } from '../../../src/platform/win-powershell-child.cjs';
import { writePs1File } from '../../../src/platform/win-ps1-write.js';
import { holdService } from '../../../src/process/service-hold.js';
import { expandShimBun, healShims } from '../../../src/platform/win-shim-bun.js';
import { execFile, spawn } from 'node:child_process';
import { closeSync, copyFileSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { DEFAULT_NEXUS_HTTP_PORT } from '../../../src/nexus/default-port.js';
import { homedir, hostname } from 'node:os';
import { isAliveLock, type LockMeta } from '../../../src/telegram-lock.js';
import { dirname, join, posix, win32 } from 'node:path';
import { createInterface } from 'node:readline';
import { bundledGitPolicy } from '../../../src/platform/default-shell.js';
import { withBundledPwsh } from './bundled-pwsh.js';
import installerPack from '../../../graphs/policies/desktop-win-native-installer.yaml';
import nativePolicyPack from '../../../graphs/policies/desktop-win-native-fallback.yaml';
import installScript from '../../../scripts/install.ps1' with { type: 'text' };
import bunPinText from '../../../.bun-version' with { type: 'text' };
import { needsCliUpgrade } from './first-run-cli-release.js';
import { parseNexusShow, parseRuntimeSidecar, type DaemonConnection } from './daemon-probe.js';
import { LIMITED_MODE_ENV, limitedModeLocale, windowsSetupText } from '../../../src/ui/windows-limited-mode.js';
import { sanitizeLogLine, FirstRunSetup, type SetupDeps, firstRunPolicy, installerProgress, type CliOpts, type Detected, type FirstRunPolicy, type HealthAnswer, type KitResult, type KitRun, type RunResult, type SignInProcess } from './first-run-setup.js';
import { windowsToWslPath } from './wsl-path.js';
import { createChatsNote, parseChatsLine, type ChatsAsk } from '../../../src/platform/chats-move.js';
import { createSwitchNote, parseSwitchRefusal, switchHandoverEnv, switchRefusal, switchRefusalText, type SwitchHandover, type SwitchRefusal } from '../../../src/platform/wsl-switch-refusal.js';
import { findPart, pruneStore, storeKeepSet, repairMissLine, repairPolicy, sha256File, type FetchLike, type RepairPolicy } from './doctor-remedy.js';
import { armInstallDeadline, attemptVerdict, type GuardSpawn } from './firstrun-install-guard.js';
import { createWindowsHost, parseInstallJsonVersion, type WindowsHostDeps } from './first-run-win.js';

// ── policy ─────────────────────────────────────────────────────────────────────────

export interface NativeFallbackPolicy {
  readonly onBlocked: readonly string[];
  readonly neverWith: readonly string[];
  readonly onUacDeclined: boolean;
  readonly stateDir: string;
  readonly markerFile: string;
  readonly daemonLog: string;
  readonly installPrefix: string;
  readonly shim: string;
  readonly startArgs: readonly string[];
  readonly stopArgs: readonly string[];
  readonly wakeWaitMs: number;
  /** The longer wait while the process this app started is still alive. */
  readonly wakeWaitAliveMs: number;
  /** A service that ends by itself is started this often, while the tries stay within `startTriesMs`. */
  readonly startTries: number;
  readonly startTriesMs: number;
  /** Where «Send the problem» writes to; empty = the button is not shown. */
  readonly problemMail: string;
  readonly runtimeFile: string;
  readonly installTimeoutMs: number;
  /** How long ending the installer's tree may take before the attempt is reported as «could not be stopped». */
  readonly killCapMs: number;
  readonly readyLine: string;
  readonly installShells: readonly [streaming: string, legacy: string];
  readonly installShellPaths: readonly string[];
  readonly installStartupMs: number;
  readonly installProgress: {
    start: number;
    daemon: number;
    clockMax: number;
    clockIntervalMs: number;
    fallbackClockHalfMs: number;
    clockTimeoutPercent: number;
    legacyLinePercent: number;
    lineHalfCount: number;
    stages: readonly { prefix: string; percent: number }[];
  };
}

function need<T>(ok: boolean, value: T, where: string): T {
  if (!ok) throw new Error(`desktop-win-native-fallback policy: ${where} is missing or malformed`);
  return value;
}
const isStr = (v: unknown): v is string => typeof v === 'string' && v.trim() !== '';
const isList = (v: unknown): v is string[] => Array.isArray(v) && v.length > 0 && v.every(isStr);
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0;

/** Parse the policy pack; throws on any missing or malformed value (no silent defaults). */
export function parseNativeFallbackPolicy(raw: unknown): NativeFallbackPolicy {
  const root = (raw as { desktop_win_native_fallback?: Record<string, unknown> } | null)?.desktop_win_native_fallback;
  if (!root || root.version !== 1) throw new Error('desktop-win-native-fallback policy: desktop_win_native_fallback.version must be 1');
  const s = (key: string) => need(isStr(root[key]), root[key] as string, key);
  const l = (key: string) => need(isList(root[key]), root[key] as string[], key);
  const n = (key: string) => need(isNum(root[key]), root[key] as number, key);
  const shells = root.install_shells;
  const progress = root.install_progress as Record<string, unknown> | undefined;
  const stages = progress?.stages;
  const percent = (v: unknown, key: string) => Math.min(100, Math.max(0, need(isNum(v), v as number, key)));
  const lineHalfCount = progress?.line_half_count;
  return {
    onBlocked: l('on_blocked'),
    neverWith: l('never_with'),
    onUacDeclined: need(typeof root.on_uac_declined === 'boolean', root.on_uac_declined as boolean, 'on_uac_declined'),
    stateDir: s('state_dir'), markerFile: s('marker_file'), daemonLog: s('daemon_log'),
    installPrefix: s('install_prefix'), shim: s('shim'),
    startArgs: l('start_args'), stopArgs: l('stop_args'),
    wakeWaitMs: n('wake_wait_ms'), wakeWaitAliveMs: n('wake_wait_alive_ms'), startTries: n('start_tries'), startTriesMs: n('start_tries_ms'),
    problemMail: need(typeof root.problem_mail === 'string', root.problem_mail as string, 'problem_mail').trim(), runtimeFile: s('runtime_file'), installTimeoutMs: n('install_timeout_ms'), killCapMs: n('kill_cap_ms'),
    readyLine: s('ready_line'),
    installShells: need(isList(shells) && shells.length === 2, shells as [string, string], 'install_shells'),
    installShellPaths: l('install_shell_paths'),
    installStartupMs: n('install_startup_ms'),
    installProgress: {
      start: percent(progress?.start, 'install_progress.start'),
      daemon: percent(progress?.daemon, 'install_progress.daemon'),
      clockMax: percent(progress?.clock_max, 'install_progress.clock_max'),
      clockIntervalMs: need(isNum(progress?.clock_interval_ms), progress?.clock_interval_ms as number, 'install_progress.clock_interval_ms'),
      fallbackClockHalfMs: need(isNum(progress?.fallback_clock_half_ms), progress?.fallback_clock_half_ms as number, 'install_progress.fallback_clock_half_ms'),
      clockTimeoutPercent: percent(progress?.clock_timeout_percent, 'install_progress.clock_timeout_percent'),
      legacyLinePercent: percent(progress?.legacy_line_percent, 'install_progress.legacy_line_percent'),
      lineHalfCount: Math.min(10_000, Math.max(1,
        need(isNum(lineHalfCount), lineHalfCount as number, 'install_progress.line_half_count'))),
      stages: need(Array.isArray(stages), stages as unknown[], 'install_progress.stages').map((stage) => {
        const row = stage as { prefix?: unknown; percent?: unknown } | null;
        return {
          prefix: need(isStr(row?.prefix), row?.prefix as string, 'install_progress.stages.prefix'),
          percent: percent(row?.percent, 'install_progress.stages.percent'),
        };
      }),
    },
  };
}

let cachedPolicy: NativeFallbackPolicy | null = null;
export function nativeFallbackPolicy(): NativeFallbackPolicy {
  cachedPolicy ??= parseNativeFallbackPolicy({
    desktop_win_native_fallback: {
      ...nativePolicyPack.desktop_win_native_fallback,
      ...installerPack.installer,
    },
  });
  return cachedPolicy;
}

// ── the kit's verdict ──────────────────────────────────────────────────────────────

/** check.json `blocked` codes (PowerShell 5.1 writes UTF-8 with a BOM). Unreadable · no field → none. */
export function readBlockedCodes(text: string): string[] {
  try {
    const doc = JSON.parse(text.replace(/^﻿/, '')) as { blocked?: unknown };
    const blocked = Array.isArray(doc.blocked) ? doc.blocked : typeof doc.blocked === 'string' ? [doc.blocked] : [];
    return blocked.filter((c): c is string => typeof c === 'string' && /^[a-z][a-z0-9-]*$/.test(c));
  } catch { return []; }
}

/** The codes that move the first run to Windows itself (the policy's list · a declined administrator prompt = `admin`) —
 *  none when the kit also stopped on a cause the native install shares (`never_with`: the network, the disk). */
export function nativeFallbackCodes(policy: NativeFallbackPolicy, blocked: readonly string[], declined: boolean): string[] {
  if (blocked.some((c) => policy.neverWith.includes(c))) return [];
  const codes = blocked.filter((c) => policy.onBlocked.includes(c));
  if (declined && policy.onUacDeclined && !codes.includes('admin')) codes.push('admin');
  return codes;
}

// ── the installer and the shim ─────────────────────────────────────────────────────

/** scripts/install.ps1 with the pinned Bun (release-build.ts does the same for the release asset). */
export function nativeInstallerScript(script: string, bunVersion: string): string {
  const pin = bunVersion.trim();
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(pin)) throw new Error(`the pinned Bun version is invalid: ${pin || '(empty)'}`);
  if (script.split('__ELANOUS_BUN_VERSION__').length !== 2) throw new Error('install.ps1 must contain exactly one Bun version placeholder');
  return script.replace('__ELANOUS_BUN_VERSION__', pin);
}

/** PowerShell arguments for the installer: the app's own package (`-Source`) or the verified latest release. */
export function nativeInstallArgs(scriptPath: string, tarball?: string): string[] {
  return ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-NonInteractive', '-File', scriptPath, ...(tarball ? ['-Source', tarball] : [])];
}

/** bun.exe and the entry the installer's shim runs (`"<bun>" "%~dp0..\current\…\elanous.mjs" %*`), or null.
 *  Under a Korean account name the installer names bun from the shim's folder or %USERPROFILE% (install.ps1 Get-ShimBunPath). */
export function parseShim(text: string, shimPath: string, env: NodeJS.ProcessEnv = process.env): { bun: string; entry: string } | null {
  if (!/^rem elanous-wrapper\r?$/m.test(text)) return null;
  const line = /^"([^"]+\.exe)"\s+"%~dp0([^"]+)"\s+%\*\s*$/m.exec(text);
  if (!line) return null;
  const bun = expandShimBun(line[1]!, shimPath, env);
  if (!bun) return null;
  return { bun, entry: win32.normalize(win32.join(win32.dirname(shimPath), line[2]!)) };
}

// The attempt's deadline, tree kill and verdict live in firstrun-install-guard.ts (re-exported for existing callers).
export { installKillFailedDetail, installTimeoutDetail, killInstallTree, type KillOutcome } from './firstrun-install-guard.js';

// ── the native host ────────────────────────────────────────────────────────────────

/** `handover`: WSL is being added and Windows restarts to finish it (the kit resumes after sign-in) — the app follows WSL. */
export interface NativeMarker { mode: 'native'; since: string; codes: string[]; handover?: 'wsl-restart'; overwriteWsl?: boolean }

export type Spawn = typeof spawn;

export interface NativeHostDeps {
  policy: FirstRunPolicy;
  native?: NativeFallbackPolicy;
  localAppData: string;
  home: string;
  env?: NodeJS.ProcessEnv;
  spawnImpl?: Spawn;
  fetchImpl?: typeof fetch;
  isAlive?: (pid: number) => boolean;
  /** Ends a daemon `nexus stop` did not end (its own pid from runtime.json); default process.kill. */
  killPid?: (pid: number) => void;
  sleep?: (ms: number) => Promise<void>;
  now?: () => Date;
  /** The installer's text (tests); default = the bundled install.ps1 with the pinned Bun. */
  installerText?: () => string;
  which?: (name: string) => string | null;
  resourcesPath?: string;
  shellExists?: (path: string) => boolean;
  installClock?: { now: () => number; every: (fn: () => void, ms: number) => () => void };
  /** DOCTOR-REMEDY-CATALOG: the fetch for repair parts (the app passes Electron's net.fetch — the system proxy applies). */
  remedyFetch?: FetchLike;
  remedyPolicy?: RepairPolicy;
  /** Mirrors a network preflight found open (mirror-order remedy); none = policy order. */
  openMirrors?: () => readonly string[] | undefined;
}

function pidAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch (error) { return (error as { code?: unknown }).code === 'EPERM'; }
}

export function createNativeHost(deps: NativeHostDeps) {
  const native = deps.native ?? nativeFallbackPolicy();
  const env = deps.env ?? process.env;
  const spawnImpl = deps.spawnImpl ?? spawn;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const isAlive = deps.isAlive ?? pidAlive;
  const stateDir = join(deps.localAppData, ...native.stateDir.split('\\'));
  const markerPath = join(stateDir, native.markerFile);
  const switchNote = createSwitchNote(stateDir);
  const chatsNote = createChatsNote(stateDir);
  const savedMarker = join(stateDir, nativePolicyPack.windows.upgrade.saved_marker);
  const prefix = join(deps.localAppData, native.installPrefix);
  const shimPath = join(prefix, ...native.shim.split('\\'));
  const runtimePath = join(deps.home, ...native.runtimeFile.split('\\'));

  let remedyMiss: string | undefined;
  /** A download or the installer met a full disk. */
  let diskFull = false;
  const DISK_FULL_LINE = /\bENOSPC\b|not enough space on the disk|디스크 공간이 부족/i;
  /** FIRSTRUN_DEPS_MISSING: the app's package has no dependency cache beside it → a verified part from the PC's store or a
   *  mirror (DOCTOR-REMEDY-CATALOG). None → the installer's registry road, and the line says what to allow or import. */
  const remedyDepsCache = async (run: KitRun): Promise<{ path: string; kind: string; sha256: string } | undefined> => {
    remedyMiss = undefined;
    const tarball = run.cliPackage?.tarball;
    if (!tarball || !existsSync(tarball) || existsSync(join(tarball, '..', 'elanous-tree.tgz'))) return undefined;
    try {
      const policy = deps.remedyPolicy ?? repairPolicy();
      const store = join(deps.localAppData, ...policy.storeDir.split('\\'));
      const packageSha256 = await sha256File(tarball);
      const found = await findPart({ symptom: 'FIRSTRUN_DEPS_MISSING', packageSha256, appVersion: run.cliPackage!.version }, {
        store, policy, onLine: run.onLine, ...(deps.remedyFetch ? { fetchImpl: deps.remedyFetch } : {}),
        ...(deps.openMirrors?.() ? { openMirrors: deps.openMirrors() } : {}),
      });
      if (!found.ok && found.code === 'REPAIR_DISK_FULL') { diskFull = true; return undefined; }
      if (!found.ok) { remedyMiss = repairMissLine(found, policy); run.onLine(remedyMiss); return undefined; }
      // the PC keeps the current part and one earlier generation (roll back) — never user files
      const keep = storeKeepSet(store, found.part.sha256, policy.keepGenerations, policy);
      for (const gone of pruneStore(store, keep)) run.onLine(`[repair] removed an older part ${gone.slice(0, 12)}…`);
      return { path: found.path, kind: found.part.kind, sha256: found.part.sha256 };
    } catch (error) {
      run.onLine(`[repair] dependency cache lookup failed: ${String((error as Error)?.message ?? error).slice(0, 160)}`);
      return undefined;
    }
  };

  /** BUN_RUNTIME_MISSING (12-18 14:5x): the pinned Bun zip as a signed part (our Seoul CDN → GitHub mirror) instead of
   *  github.com/oven-sh — install.ps1 hashes it again and checks `bun --version`. None → install.ps1's own GitHub/npm road. */
  const remedyBunRuntime = async (run: KitRun): Promise<{ path: string; sha256: string } | undefined> => {
    if (!run.cliPackage) return undefined;
    // install.ps1 keeps the pinned runtime at %LOCALAPPDATA%\Elanous\runtime\bun\<version>\bun.exe — present = nothing to fetch
    if (existsSync(join(deps.localAppData, 'Elanous', 'runtime', 'bun', bunPinText.trim(), 'bun.exe'))) return undefined;
    try {
      const policy = deps.remedyPolicy ?? repairPolicy();
      const store = join(deps.localAppData, ...policy.storeDir.split('\\'));
      const found = await findPart({ symptom: 'BUN_RUNTIME_MISSING', appVersion: run.cliPackage.version, match: { version: bunPinText.trim(), arch: 'x64' } }, {
        store, policy, onLine: run.onLine, ...(deps.remedyFetch ? { fetchImpl: deps.remedyFetch } : {}),
        ...(deps.openMirrors?.() ? { openMirrors: deps.openMirrors() } : {}),
      });
      if (!found.ok && found.code === 'REPAIR_DISK_FULL') diskFull = true;
      return found.ok ? { path: found.path, sha256: found.part.sha256 } : undefined;
    } catch { return undefined; }
  };

  const marker = (): NativeMarker | null => {
    try {
      const m = JSON.parse(readFileSync(markerPath, 'utf8')) as Partial<NativeMarker>;
      return m.mode === 'native' ? {
        mode: 'native', since: String(m.since ?? ''), codes: Array.isArray(m.codes) ? m.codes.map(String) : [],
        ...(m.handover === 'wsl-restart' ? { handover: 'wsl-restart' as const, overwriteWsl: m.overwriteWsl === true } : {}),
      } : null;
    } catch { return null; }
  };
  const shim = (): { bun: string; entry: string } | null => {
    try { return parseShim(readFileSync(shimPath, 'utf8'), shimPath); } catch { return null; }
  };
  const runtimeBaseUrl = (): string | null => {
    try { return parseRuntimeSidecar(readFileSync(runtimePath, 'utf8'), isAlive); } catch { return null; }
  };
  const runtimePid = (): number | null => {
    try { const pid = (JSON.parse(readFileSync(runtimePath, 'utf8')) as { pid?: unknown }).pid; return typeof pid === 'number' && isAlive(pid) ? pid : null; }
    catch { return null; }
  };

  /** bun <entry> args — a .cmd shim cannot be spawned without a shell (Node refuses .cmd/.bat since CVE-2024-27980). */
  const runBun = (args: readonly string[], opts: CliOpts): Promise<RunResult> => new Promise((resolve) => {
    const s = shim();
    if (!s) { resolve({ code: null, stdout: '' }); return; }
    let child: ReturnType<Spawn>;
    try { child = spawnImpl(s.bun, [s.entry, ...args], { cwd: deps.home, env: opts.env ? { ...env, ...opts.env } : env, windowsHide: true, stdio: [opts.input !== undefined ? 'pipe' : 'ignore', 'pipe', 'pipe'] }); }
    catch { resolve({ code: null, stdout: '' }); return; }
    // stdin carries a member session or a recovery key (never argv).
    if (opts.input !== undefined) { child.stdin?.on('error', () => undefined); child.stdin?.end(opts.input); }
    let stdout = '';
    const timer = setTimeout(() => child.kill(), opts.timeoutMs);
    child.stdout?.on('data', (d: Buffer) => { stdout += d.toString('utf8'); });
    // stderr is always read (a full pipe would stall the CLI); lines go to onLine when there is one
    if (opts.onLine) for (const stream of [child.stdout, child.stderr]) { if (stream) createInterface({ input: stream }).on('line', (l) => opts.onLine!(l)); }
    else child.stderr?.resume();
    child.once('error', () => { clearTimeout(timer); resolve({ code: null, stdout }); });
    child.once('close', (code) => { clearTimeout(timer); resolve({ code, stdout }); });
  });

  let version: string | null = null;
  let verifyFault = '';
  let recoveryChild: ReturnType<Spawn> | null = null;
  /** The daemon process of the last start(), until it ends. */
  let started: ReturnType<Spawn> | null = null;
  let lastStartAttempt: { failed: boolean; ended: boolean } | null = null;
  /** Starts in a row that ended by themselves (0 after an answer). */
  let endedInRow = 0;
  /** A service of another start (the sign-in task, a terminal) holds the lock: ours ending beside it is no failure. */
  const lockHeld = (): boolean => {
    try {
      const lock = JSON.parse(readFileSync(join(dirname(runtimePath), '.lock'), 'utf8')) as LockMeta;
      return typeof lock.pid === 'number' && lock.host === hostname() && isAlive(lock.pid) && isAliveLock(lock);
    } catch { return false; }
  };
  const nothingRuns = () => !!lastStartAttempt?.ended && started === null && runtimePid() === null && !lockHeld();
  let waking: Promise<HealthAnswer> | null = null;
  const host = {
    shimPath,
    /** The daemon version its last health answer named. */
    version(): string | null { return version; },
    markerPath,
    /** Why the last switch to WSL ended on Windows, kept until the app has said it. */
    switchNote,
    chatsNote,
    /** The first run moved to Windows itself (the marker is there). */
    active(): boolean { return marker() !== null; },
    marker,
    resolveBin(): string | null { return shim() ? shimPath : null; },

    installedVersion(): string | null {
      try { return parseInstallJsonVersion(readFileSync(join(prefix, 'install.json'), 'utf8')); } catch { return null; }
    },

    async health(): Promise<HealthAnswer> {
      const baseUrl = runtimeBaseUrl();
      if (!baseUrl) return { up: false, reason: 'the service is not running', ...(nothingRuns() ? { ended: endedInRow } : {}) };
      try {
        const r = await (deps.fetchImpl ?? fetch)(`${baseUrl}/v1/health`, { signal: AbortSignal.timeout(3_000) });
        const body = await r.json() as { ok?: unknown; setupMode?: unknown; nexusVersion?: unknown };
        // only the Nexus health document is proof of identity (src/desktop/daemon-health.ts)
        if (body.ok !== true || typeof body.nexusVersion !== 'string' || !body.nexusVersion.trim()) return { up: false, reason: `${baseUrl}/v1/health is not the Elanous daemon` };
        version = body.nexusVersion;
        endedInRow = 0;
        return { up: true, baseUrl, setupMode: body.setupMode === true };
      } catch (error) {
        return { up: false, reason: error instanceof Error ? error.message : String(error) };
      }
    },

    // WSL health() can start the service. A failed stop needs a passive probe instead.
    async answersHealth(baseUrl: string): Promise<boolean> {
      try {
        const response = await (deps.fetchImpl ?? fetch)(`${baseUrl}/v1/health`, {
          signal: AbortSignal.timeout(deps.policy.restart.timeoutMs), redirect: 'manual',
        });
        await response.body?.cancel().catch(() => {});
        return true;
      } catch { return false; }
    },

    // Only accept a release identity on the destination runtime's address. Current Nexus
    // emits limitedMode exclusively on win32. An explicit platform always takes precedence.
    async verifyMode(baseUrl: string, expected: 'linux' | 'win32'): Promise<boolean> {
      try {
        const response = await (deps.fetchImpl ?? fetch)(`${baseUrl}/v1/health`, {
          signal: AbortSignal.timeout(deps.policy.restart.timeoutMs), redirect: 'error',
        });
        const body = await response.json() as Record<string, unknown>;
        const limited = body.limitedMode as { reasons?: unknown } | undefined;
        const platform = body.platform ?? (Array.isArray(limited?.reasons) ? 'win32' : undefined);
        verifyFault = !response.ok || body.ok !== true || typeof body.nexusVersion !== 'string' || !body.nexusVersion.trim() ? 'not-elanous'
          : typeof body.daemonSha !== 'string' || !/^[a-f0-9]+$/i.test(body.daemonSha) ? 'no-commit'
            : platform === undefined ? 'no-platform' : platform !== expected || (expected === 'linux' && limited) ? 'other-side' : '';
      } catch { verifyFault = 'no-answer'; }
      return !verifyFault;
    },
    /** Why the last verifyMode said no: a fixed word for the log. */
    verifyFault: (): string => verifyFault,

    /** Recovery must not launch another child while its previous start is still running. */
    recoveryRunning(): boolean { return recoveryChild !== null || lockHeld(); },
    /** The last start is over and no other service is there. */
    endedByItself(): boolean { return nothingRuns(); },
    startForRecovery(): boolean {
      if (recoveryChild) return true;
      return host.start(true);
    },

    /** The daemon in its own hidden process (no terminal → `nexus run` stays in the foreground of that process). */
    start(trackRecovery = false): boolean {
      const s = shim();
      if (!s) return false;
      mkdirSync(stateDir, { recursive: true });
      const fd = openSync(join(stateDir, native.daemonLog), 'a');
      try {
        // the limited mode's reasons (the marker's codes) travel to the daemon, which shows them in /v1/health (banner · «Needs WSL»)
        const reasons = marker()?.codes.join(',') ?? '';
        const daemonEnv: NodeJS.ProcessEnv = { ...env, [LIMITED_MODE_ENV]: reasons };
        const resources = deps.resourcesPath ?? (process as { resourcesPath?: string }).resourcesPath;
        if (resources) {
          const git = bundledGitPolicy();
          const root = win32.join(resources, git.dir);
          daemonEnv[git.root] = root;
          // WIN-PWSH7-DESKTOP-BUNDLE — the daemon's PowerShell children take the bundled pwsh 7 first (marker permitting).
          withBundledPwsh(daemonEnv, resources);
          const key = Object.keys(daemonEnv).find(k => k.toUpperCase() === 'PATH') ?? 'PATH';
          const path = daemonEnv[key] ?? '';
          const exists = deps.shellExists ?? ((file: string) => {
            try { return statSync(file).isFile(); } catch { return false; }
          });
          const systemGit = git.prefer_system_git && path.split(win32.delimiter)
            .map(part => part.trim().replace(/^"(.*)"$/, '$1'))
            .some(dir => win32.isAbsolute(dir) && exists(win32.join(dir, win32.basename(git.git_rel))));
          const bundled = win32.join(root, git.git_rel);
          if (!systemGit && exists(bundled)) {
            daemonEnv[key] = [win32.dirname(bundled), path].filter(Boolean).join(win32.delimiter);
          }
        }
        let child: ReturnType<Spawn>;
        try {
          child = spawnImpl(s.bun, [s.entry, ...native.startArgs], { cwd: deps.home, env: daemonEnv, windowsHide: true, detached: true, stdio: ['ignore', fd, fd] });
        } catch {
          return false;
        }
        const attempt = { failed: false, ended: false };
        lastStartAttempt = attempt;
        if (trackRecovery) recoveryChild = child;
        started = child;
        const clearRecoveryChild = () => { if (recoveryChild === child) recoveryChild = null; if (started === child) started = null; };
        child.once('error', () => { attempt.failed = true; clearRecoveryChild(); });
        child.once('exit', (code: number | null) => {
          attempt.ended = true; endedInRow += 1;
          console.warn(`[desktop] the Windows service ended by itself (exit ${code ?? 'none'}, start ${endedInRow} in a row)`);
          clearRecoveryChild();
        });
        child.unref();
      } finally { closeSync(fd); }
      return true;
    },

    /** Health, waking the daemon first when it is not running (the app's launch, after a restart of Windows). */
    async wake(waitMs = native.wakeWaitMs): Promise<HealthAnswer> {
      if (waking) return waking;
      waking = host.wakeOnce(waitMs);
      try { return await waking; } finally { waking = null; }
    },
    async wakeOnce(waitMs: number): Promise<HealthAnswer> {
      // The launch and the setup both pass here: a terminal's `eln` works again even when the daemon is already up.
      const healed = healShims(dirname(shimPath), env, undefined,
        name => console.warn(`[desktop] command file left as it is (its bun is missing, and it is not exactly what the installer writes): ${name}`));
      if (healed.length) console.log(`[desktop] command files repaired: ${healed.join(', ')}`);
      const first = await host.health();
      if (first.up) return first;
      if (!host.start()) return { up: false, reason: shim() ? 'The Windows service could not be started' : `Elanous is not installed on Windows (${shimPath} missing)` };
      let last: HealthAnswer = first;
      let tries = 1;
      // Files just unpacked are read by the virus scanner on their first start (129 s on a clean PC, 12-25): giving up on a
      // process that is still starting sent the setup back to its beginning.
      for (let waited = 0; waited < waitMs || (started !== null && waited < native.wakeWaitAliveMs); waited += 1_000) {
        await sleep(1_000);
        last = await host.health();
        if (last.up) return last;
        if (lastStartAttempt?.failed) return { up: false, reason: 'The Windows service could not be started' };
        // It started and ended, and no other service is there. One more try always (a start can be cut off by an update's last
        // step), further ones only while they end at once; a process that is still there is waited for above.
        if (!nothingRuns()) continue;
        if (tries < native.startTries && (tries === 1 || waited < native.startTriesMs) && host.start()) { tries += 1; continue; }
        return { up: false, reason: 'The Windows service ended right after each start', ended: tries };
      }
      return last;
    },

    /** Stop the Windows daemon; true only when none is left answering (a refused `nexus stop` ends its pid). */
    async stop(): Promise<boolean> {
      const waitGone = async (pid: number, seconds: number) => { for (let i = 0; i < seconds && isAlive(pid); i += 1) await sleep(1_000); };
      const pid = runtimePid();
      await runBun(native.stopArgs, { timeoutMs: 30_000 });
      if (pid !== null) {
        await waitGone(pid, 15);
        if (isAlive(pid)) {
          try { (deps.killPid ?? ((p: number) => process.kill(p)))(pid); } catch { /* gone meanwhile, or not ours */ }
          await waitGone(pid, 5);
        }
        if (isAlive(pid)) return false;
      }
      return !(await host.health()).up;
    },

    /** `appVersion` = the app that asks. A program older than it is replaced by the next step, so nobody waits for the old one to
     *  start: its first start took 142 s on a clean PC (12-25), all of it under «Checking this computer…». */
    async detect(appVersion?: string): Promise<Detected> {
      if (!shim()) return { state: 'not-installed', bin: null, kitMode: 'user' };
      const cliVersion = host.installedVersion();
      const h = appVersion && needsCliUpgrade(cliVersion, appVersion) ? await host.health() : await host.wake();
      if (!h.up) return { state: 'unhealthy', bin: shimPath, cliVersion };
      return { state: h.setupMode ? 'needs-brain' : 'healthy', bin: shimPath, baseUrl: h.baseUrl, cliVersion };
    },

    /** Install on Windows itself (the app's package or the verified latest release), remember the road, start the daemon. */
    async install(run: KitRun, codes: readonly string[]): Promise<KitResult> {
      // The app's own look for a dead service waits while this replaces its files.
      const release = holdService(join(deps.home, '.elanous'), 'install');
      try { return await host.installNow(run, codes); } finally { release(); }
    },

    async installNow(run: KitRun, codes: readonly string[]): Promise<KitResult> {
      mkdirSync(stateDir, { recursive: true });
      const scriptPath = join(stateDir, 'install.ps1');
      writePs1File(scriptPath, (deps.installerText ?? (() => nativeInstallerScript(installScript, bunPinText)))());
      const marks = native.installProgress;
      const now = deps.installClock?.now ?? Date.now;
      const attemptTimeout = Math.max(1, native.installTimeoutMs);
      const raise = (next: number) => {
        if (next > progress) {
          progress = next;
          run.onProgress(next);
        }
      };
      let progress = marks.start;
      run.onProgress(progress, 'Installing Elanous on Windows');
      diskFull = false;
      const noRoomLeft = (): KitResult => ({ ok: false, restartPending: false, diskFull: true, detail: windowsSetupText().diskFull });
      const depsCache = await remedyDepsCache(run);
      const bunPart = diskFull ? undefined : await remedyBunRuntime(run);
      if (diskFull) return noRoomLeft(); // the installer would fill what is left; the installed version is untouched
      const [streamingShell, legacyShell] = native.installShells;
      const shellExists = deps.shellExists ?? existsSync;
      // The desktop main process runs on Electron's Node runtime. Bun is available in the test runner.
      const which = deps.which ?? ((name: string) => {
        if (process.platform !== 'win32') return null;
        if (typeof Bun !== 'undefined') return Bun.which(name, { PATH: env.PATH, cwd: deps.home });
        return (env.PATH ?? '').split(win32.delimiter)
          .map((dir) => dir.trim().replace(/^"(.*)"$/, '$1'))
          .filter(win32.isAbsolute)
          .map((dir) => win32.join(dir, name))
          .find(shellExists) ?? null;
      });
      const streamingPath = which(streamingShell) ?? native.installShellPaths.flatMap((path) => {
        const root = /^%([^%]+)%\\/.exec(path);
        const base = root?.[1] && env[root[1]];
        return root && base ? [win32.join(base, path.slice(root[0].length))] : [];
      }).find(shellExists);
      const nextStageBoundary = (start: number) => marks.stages.reduce(
        (next, mark) => mark.percent > start ? Math.min(next, mark.percent) : next,
        marks.daemon,
      );
      const install = async (shell: string, streaming: boolean, fallbackStart?: number) => {
        const started = now();
        let bandStart = marks.start;
        let bandLineCount = 0;
        let began = false;
        let timedOut = false;
        let stopClock: (() => void) | undefined;
        try {
          return await new Promise<{ code: number | null; retry: boolean; timedOut: boolean; killFailed?: string }>((resolve) => {
            let child: ReturnType<Spawn>;
            try {
              child = spawnWindowsPowerShell((exe, args, childEnv) => spawnImpl(exe, args, {
                cwd: deps.home, env: childEnv, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
              }), nativeInstallArgs(scriptPath, run.cliPackage?.tarball),
                { ...env, ELANOUS_INSTALL_LANG: 'en', ELANOUS_INSTALL_OWNER: 'desktop-app', ...(depsCache ? (depsCache.kind === 'cli-tree' ? { ELANOUS_TREE_ARCHIVE: depsCache.path, ELANOUS_TREE_SHA256: depsCache.sha256 } : { ELANOUS_DEPS_CACHE_ARCHIVE: depsCache.path }) : {}),
                  ...(bunPart ? { ELANOUS_BUN_ARCHIVE: bunPart.path, ELANOUS_BUN_ARCHIVE_SHA256: bunPart.sha256 } : {}) }, shell);
            } catch {
              resolve({ code: null, retry: true, timedOut: false });
              return;
            }
            // WIN-FIRSTRUN-BUN-ADD-HANG: ending only PowerShell left its bun.exe child fetching from the registry for
            // 25 min+ (12-18 Azure D2s) — end the whole tree, so a Retry never races an orphaned install.
            // After the timeout `close` may never come (an orphan holding the pipes, a kill that failed): the guard ends the
            // attempt itself (firstrun-install-guard.ts armInstallDeadline).
            let killFailed: string | undefined;
            let done = false;
            const finish = (code: number | null, spawnError = false) => {
              if (done) return;
              done = true;
              deadline.disarm();
              const early = now() - started <= Math.min(attemptTimeout, native.installStartupMs);
              resolve({ code, retry: code !== 0 && !began && !timedOut && (spawnError || early), timedOut, ...(killFailed ? { killFailed } : {}) });
            };
            const deadline = armInstallDeadline({
              child, spawnImpl: spawnImpl as unknown as GuardSpawn, timeoutMs: attemptTimeout, killCapMs: native.killCapMs,
              onTimedOut: () => { timedOut = true; },
              onKillFailed: (why) => { killFailed = why; finish(null); },
            });
            child.once('error', () => finish(null, true));
            child.once('close', (code) => finish(code));
            if (!streaming) {
              // PS5.1 can buffer piped output until exit. A retry starts from the progress already shown.
              const fallbackBoundary = fallbackStart === undefined
                ? marks.clockMax
                : Math.min(marks.clockMax, nextStageBoundary(fallbackStart));
              const fallbackHalfMs = Math.max(1, marks.fallbackClockHalfMs);
              const creep = () => {
                if (fallbackStart !== undefined) {
                  const elapsed = Math.max(0, now() - started);
                  const fraction = elapsed / (elapsed + fallbackHalfMs);
                  const next = fallbackStart + (fallbackBoundary - fallbackStart) * fraction;
                  if (next < fallbackBoundary) raise(next);
                  return;
                }
                const range = marks.clockMax - marks.start;
                raise(Math.min(marks.clockMax, marks.start + Math.floor(((now() - started) / (attemptTimeout * marks.clockTimeoutPercent / 100)) * range)));
              };
              const interval = Math.max(1, marks.clockIntervalMs);
              if (deps.installClock) stopClock = deps.installClock.every(creep, interval);
              else {
                const clock = setInterval(creep, interval);
                clock.unref?.();
                stopClock = () => clearInterval(clock);
              }
            }
            for (const stream of [child.stdout, child.stderr]) {
              if (!stream) continue;
              if (streaming) stream.setEncoding('utf8');
              createInterface({ input: stream, crlfDelay: Infinity }).on('line', (line) => {
                run.onLine(line);
                if (DISK_FULL_LINE.test(line)) diskFull = true;
                if (!streaming) {
                  raise(Math.round(installerProgress(deps.policy, 0, line) * marks.legacyLinePercent / 100));
                  return;
                }
                const stage = marks.stages.find(({ prefix }) => line.startsWith(prefix));
                // Startup diagnostics count toward progress. Only a stage or nonblank stdout rules out a startup retry.
                began ||= stage !== undefined || (stream === child.stdout && line.trim() !== '');

                const stageStart = stage && Math.min(marks.daemon, stage.percent);
                if (stageStart !== undefined && stageStart > bandStart) {
                  bandStart = stageStart;
                  bandLineCount = 0;
                  raise(bandStart);
                  return;
                }
                const nextBoundary = nextStageBoundary(bandStart);
                bandLineCount += 1;
                const fraction = bandLineCount / (bandLineCount + marks.lineHalfCount);
                const next = bandStart + (nextBoundary - bandStart) * fraction;
                // Leave the boundary to the stage marker even if floating-point rounding reaches it.
                if (next < nextBoundary) raise(next);
              });
            }
          });
        } finally {
          stopClock?.();
        }
      };
      if (!streamingPath) {
        run.onLine(`[setup] native installer: ${streamingShell} not found on PATH or at policy install paths; using ${legacyShell}`);
      }
      let r = streamingPath ? await install(streamingPath, true) : await install(legacyShell, false);
      if (streamingPath && r.retry) {
        run.onLine(`[setup] native installer: ${streamingShell} failed at startup (exit ${r.code ?? 'unavailable'}); retrying with ${legacyShell}`);
        r = await install(legacyShell, false, progress);
      }
      const failed = attemptVerdict(r, attemptTimeout, remedyMiss);
      if (failed) return diskFull && !failed.restartPending ? noRoomLeft() : failed;
      if (!shim()) return { ok: false, restartPending: false, detail: `Installing Elanous on Windows finished, but ${shimPath} is missing.` };
      const previous = marker();
      const m: NativeMarker = { mode: 'native', since: previous?.since || (deps.now?.() ?? new Date()).toISOString(), codes: [...new Set([...(previous?.codes ?? []), ...codes])] };
      // ps1-encoding: not-ps1 native mode JSON marker
      writeFileSync(markerPath, `${JSON.stringify(m)}\n`);
      run.onLine(`[setup] native: Elanous ${host.installedVersion() ?? ''} installed on Windows (WSL: ${m.codes.join(', ') || 'not used'})`);
      // A daemon of an older native release still answers: one restart moves it to the new one — and one that will not stop is
      // a failed install, never the new release «started».
      if ((await host.health()).up && !(await host.stop())) {
        return { ok: false, restartPending: false, detail: 'Elanous is installed on Windows, but the running Elanous did not stop to start the new release. Quit Elanous, open it again and press Retry.' };
      }
      run.onProgress(marks.daemon, 'Starting Elanous on Windows');
      const h = await host.wake();
      if (!h.up) return { ok: false, restartPending: false, detail: `Elanous is installed on Windows but did not answer (${h.reason}).` };
      return { ok: true, restartPending: false, native: true, detail: native.readyLine };
    },

    /** WSL took over: stop the Windows daemon and save the marker for --native. False = the daemon did
     *  not stop — the marker stays, so the app keeps the road it can reach. */
    async retire(alreadyStopped = false): Promise<boolean> {
      if (!host.active()) return true;
      if (alreadyStopped ? runtimePid() !== null : !(await host.stop())) return false;
      if (marker()?.handover) host.setHandover(false);
      renameSync(markerPath, savedMarker);
      return true;
    },

    canReturn(): boolean { return !marker() && existsSync(savedMarker); },
    restore(): void {
      if (!host.canReturn()) throw new Error('NATIVE_MARKER_MISSING');
      // Keep the receipt so the next transfer can distinguish a repeat upgrade.
      copyFileSync(savedMarker, markerPath);
    },

    /** Mark (or clear) «WSL is being added across a Windows restart». */
    setHandover(on: boolean, overwriteWsl = false): void {
      const m = marker();
      if (!m) return;
      const { handover: _old, overwriteWsl: _approval, ...rest } = m;
      // ps1-encoding: not-ps1 WSL handover JSON marker
      writeFileSync(markerPath, `${JSON.stringify(on ? { ...rest, handover: 'wsl-restart', ...(overwriteWsl ? { overwriteWsl } : {}) } : rest)}\n`);
    },

    runCli(args: readonly string[], opts: CliOpts): Promise<RunResult> { return runBun(args, opts); },

    /** The restart after a sign-in (policy restart = systemctl inside WSL): stop, then start the Windows daemon. */
    async runDaemonHost(_command: string, _args: readonly string[], opts: { timeoutMs: number; onLine?: (line: string) => void }): Promise<RunResult> {
      opts.onLine?.('[setup] native: restarting the Elanous daemon on Windows');
      const release = holdService(join(deps.home, '.elanous'), 'restart');
      try {
        if (!(await host.stop())) { opts.onLine?.('[setup] native: the Elanous daemon on Windows did not stop'); return { code: 1, stdout: '' }; }
        const h = await host.wake(Math.max(opts.timeoutMs, native.wakeWaitMs));
        return { code: h.up ? 0 : 1, stdout: '' };
      } finally { release(); }
    },

    spawnSignIn(_bin: string, args: readonly string[], onLine: (line: string) => void, timeoutMs: number): SignInProcess {
      const s = shim();
      const child = spawnImpl(s?.bun ?? 'bun.exe', [...(s ? [s.entry] : []), ...args], { cwd: deps.home, env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
      const timer = setTimeout(() => child.kill(), timeoutMs);
      if (child.stdout) createInterface({ input: child.stdout }).on('line', onLine);
      if (child.stderr) createInterface({ input: child.stderr }).on('line', (line) => onLine(JSON.stringify({ t: 'line', text: line })));
      const done = new Promise<number | null>((resolve) => {
        child.once('error', () => { clearTimeout(timer); resolve(null); });
        child.once('close', (code) => { clearTimeout(timer); resolve(code); });
      });
      let stopped = false;
      return {
        answer: (id, answer) => { if (!stopped) child.stdin?.write(`${JSON.stringify({ id, answer })}\n`); },
        stop: () => {
          if (stopped) return;
          stopped = true;
          child.stdin?.end();
          setTimeout(() => { if (child.exitCode === null) child.kill(); }, 3_000).unref?.();
        },
        done,
      };
    },
  };
  return host;
}

// File menu IPC stays on the native CLI even when the active daemon is in WSL.
export async function requestWindowsMode(runCli: NativeHost['runCli'], mode: 'native' | 'wsl', continueNative = false, locale?: string, handover?: SwitchHandover) {
  const policy = firstRunPolicy();
  // Allow the setup kit and its separate transfer process their full budgets.
  const result = await runCli(['doctor', '--' + mode, '--yes', '--json', ...(continueNative ? ['--continue-native'] : [])], {
    timeoutMs: policy.windowsKit.timeoutMs + policy.windowsKit.timeoutMs + policy.member.cliTimeoutMs,
    ...(handover ? { env: switchHandoverEnv(handover) } : {}),
  });
  // A crashed or interrupted doctor may not have written its JSON receipt.
  // Keep the menu usable and offer a retry rather than throwing into IPC.
  let parsed: unknown;
  try { parsed = JSON.parse(result.stdout); } catch { return 'retry'; }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return 'retry';
  const reply = parsed as Record<string, unknown>;
  if (result.code === 0 && reply.ok === true && (reply.status === mode || reply.status === 'pending')) {
    return reply.status === 'pending' ? reply.reopens === true ? 'pending_reopen' : 'pending' : mode;
  }
  const refusal = mode === 'wsl' && reply.ok === false ? switchRefusal(reply.reason, reply.names, reply.step) : null;
  if (refusal) {
    const t = nativePolicyPack.windows.upgrade[limitedModeLocale(locale)];
    return { type: 'info' as const, title: 'Elanous', message: refusal.reason === 'not-returned' ? t.enable : t.stayed, detail: switchRefusalText(refusal, locale), buttons: [t.understood], defaultId: 0, cancelId: 0 };
  }
  if (mode === 'wsl' && reply.ok === false && typeof reply.reason === 'string'
      && (reply.status === 'native-restored' || reply.status === 'native-recovery-failed')) {
    const lang = limitedModeLocale(locale);
    const t = nativePolicyPack.windows.upgrade[lang];
    const restored = reply.status === 'native-restored';
    return {
      type: 'info' as const, title: 'Elanous', message: t.enable, detail: sanitizeLogLine(reply.reason),
      buttons: restored ? [t.continue_native, t.retry_native] : [t.retry_native, { en: 'Cancel', ko: '취소' }[lang]],
      defaultId: 0, cancelId: restored ? 0 : 1,
    };
  }
  if (reply.reason === 'distro-unknown') return 'unknown';
  if (reply.reason === 'port-busy') return 'port_busy';
  return reply.status === 'declined' ? 'declined' : 'retry';
}

export type NativeHost = ReturnType<typeof createNativeHost>;

/** The switch moved Elanous to the other side while the app is still connected to this one (`distro` null = Windows itself).
 *  Starting the service of the old side again would take the shared port from the new one. */
export function sideChanged(native: Pick<NativeHost, 'marker' | 'canReturn'>, distro: string | null): boolean {
  if (distro === null) return native.canReturn();
  const marker = native.marker();
  return !!marker && !marker.handover;
}
export type WslHost = ReturnType<typeof createWindowsHost>;

// ── the Windows host the app uses: WSL first, Windows itself when WSL cannot run ──────────

// Accept only the expected WSL backup path from child stdout. Never relay diagnostics.
export function isWslBackupPath(path: string) {
  const { backup_dir, backup_prefix } = nativePolicyPack.windows.upgrade;
  const name = posix.basename(path);
  return posix.isAbsolute(path) && !/[\x00-\x1f\x7f]/.test(path)
    && posix.basename(posix.dirname(path)) === backup_dir && name.startsWith(backup_prefix)
    && /^\d{8}T\d{6}Z(?:-[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})?$/.test(name.slice(backup_prefix.length));
}

async function canBindNativePort(port: number): Promise<boolean> {
  return new Promise(resolve => {
    const server = createServer();
    server.once('error', () => resolve(false));
    server.listen({ host: nativePolicyPack.windows.upgrade.bind_host, port, exclusive: true },
      () => server.close(error => resolve(!error)));
  });
}

export interface FallbackHostDeps {
  /** The person's home: where the note «the service is down on purpose» is kept. */
  home?: string;
  /** The folder of Elanous on Windows. With it the chats come along in both directions. */
  windowsState?: string;
  sharedPort?: number;
  warn?: (line: string) => void;
  run?: SetupDeps['run'];
  sleep?: WindowsHostDeps['sleep'];
  policy?: FirstRunPolicy;
  /** The native Bun CLI owns DPAPI. Never forward its output to the setup log. */
  transferCli?: NativeHost['runCli'];
  locale?: string;
  wsl: WslHost;
  native: NativeHost;
  nativePolicy?: NativeFallbackPolicy;
  /** check.json beside the kit's log (its text and when it was written), or null. */
  readCheck: () => { text: string; mtimeMs: number } | null;
  now?: () => number;
}

export function createWindowsFallbackHost(deps: FallbackHostDeps) {
  const policy = deps.nativePolicy ?? nativeFallbackPolicy();
  const now = deps.now ?? Date.now;
  const { wsl, native } = deps;
  const words = nativePolicyPack.windows.upgrade[limitedModeLocale(deps.locale)];
  const setup = deps.policy ?? firstRunPolicy();
  const retry = (): KitResult => ({ manualRetry: true, ok: false, restartPending: false, detail: words.retry });
  const wslUrl = async () => {
    const show = await wsl.runCli(['nexus', 'show', '--json'], { timeoutMs: setup.member.cliTimeoutMs });
    return show.code === 0 && parseNexusShow(show.stdout);
  };
  const stopWsl = async () => {
    const [command, ...args] = setup.restart.win32;
    const stop = args.map(arg => arg === 'restart' ? 'stop' : arg);
    if (!stop.includes('stop')) return false;
    const opts = { timeoutMs: setup.restart.timeoutMs };
    const result = await wsl.runDaemonHost(command!, stop, opts);
    // Only the distro lookup can report absence. A null process exit alone can be a timeout.
    if (result.distroUnknown) return 'unknown' as const;
    if (result.noDistro || result.code === 0) return true;
    // is-active reports stopped states with nonzero exits. A health timeout cannot rule out a live unit.
    const state = await wsl.runDaemonHost(command!, stop.map(arg => arg === 'stop' ? 'is-active' : arg), opts)
      .catch(() => null);
    if (state && state.code !== null) {
      switch (state.stdout.trim()) {
        case 'inactive':
        case 'failed':
        case 'unknown':
          return true;
        case '':
          break; // No unit state reported. Fall through to the passive health probe.
        default: // active, activating, reloading or another transition
          return false;
      }
    }
    // nexus show reads registry/runtime metadata without starting the service.
    const url = await wslUrl();
    return !!url && !await native.answersHealth(url);
  };
  /** Elanous is stopped on both sides while this runs. A chat that stays behind is said and stops nothing. */
  const moveChats = async (from: 'windows' | 'ubuntu'): Promise<void> => {
    if (!deps.windowsState) return;
    const ask: ChatsAsk = { from, windows: deps.windowsState, ...(deps.locale ? { locale: deps.locale } : {}) };
    const answer = await wsl.runCli(['doctor', 'wsl-chats'], { timeoutMs: setup.windowsKit.timeoutMs, input: JSON.stringify(ask) }).catch(() => null);
    const result = answer?.code === 0 ? parseChatsLine(answer.stdout) : null;
    if (!result) console.warn(`[desktop] the chats were not moved: rc ${answer?.code ?? 'none'}`);
    native.chatsNote?.write({ from, result });
  };
  /** Where the last return to Windows stopped: fixed words for the note and the log. */
  let returnStep = '';
  // WSL and Windows share a port. Keep the previous route until Windows proves its identity.
  // `chats`: the person goes back after working in Ubuntu. A switch that did not finish has nothing to bring back.
  const returnNative = async (onLine: KitRun['onLine'] = () => {}, continueNative = false, chats = false): Promise<KitResult> => {
    returnStep = 'start';
    try {
      const m = native.marker();
      if (!m && !native.canReturn()) return retry();
      returnStep = 'ubuntu-stop';
      const stopped = continueNative ? 'unknown' : await stopWsl().catch(() => false);
      if (stopped === 'unknown') {
        if (!continueNative) return { ...retry(), nativeChoice: 'unknown', detail: words.unknown };
        if (!await canBindNativePort(deps.sharedPort ?? DEFAULT_NEXUS_HTTP_PORT)) {
          return { ...retry(), nativeChoice: 'port-busy', detail: words.port_busy };
        }
      } else if (!stopped) {
        // A failed upgrade already stopped Windows. Wake it without committing a shared-port answer.
        if (m) await native.wake().catch(() => undefined);
        (deps.warn ?? onLine)(words.stop_failed);
        return retry();
      }
      if (chats && !m) {
        returnStep = 'chats';
        if (stopped === true) await moveChats('ubuntu');
        else if (deps.windowsState) native.chatsNote?.write({ from: 'ubuntu', result: null });
      }
      returnStep = 'windows-start';
      const health = await native.wake();
      if (!health.up) return retry();
      if (!await native.verifyMode(health.baseUrl, 'win32')) { returnStep = `windows-identity ${native.verifyFault?.() ?? ''}`.trim(); return retry(); }
      returnStep = 'windows-marker';
      if (m?.handover) {
        const runTask: SetupDeps['run'] = deps.run ?? ((command, args, opts) => new Promise(resolve => {
          execFile(command, args, { windowsHide: true, timeout: opts.timeoutMs }, (error, stdout, stderr) => {
            if (stderr) opts.onLine?.(stderr);
            resolve({ code: error ? typeof error.code === 'number' ? error.code : null : 0, stdout });
          });
        }));
        const warning = await FirstRunSetup.clearWslResume(setup, runTask, deps.locale);
        if (warning) (deps.warn ?? onLine)(warning);
        await wsl.clearReopen();
        native.setHandover(false);
      } else if (!m) native.restore();
      return { ok: true, native: true, restartPending: false, detail: words.native };
    } catch { return retry(); }
  };
  let ubuntuFault = '';
  const verifyWsl = async () => {
    const { waitMs, pollMs } = setup.health;
    const sleep = deps.sleep ?? ((ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms)));
    const deadline = now() + waitMs;
    do {
      const url = await wslUrl();
      if (url && await native.verifyMode(url, 'linux')) return true;
      ubuntuFault = url ? native.verifyFault?.() ?? '' : 'no-address';
      await sleep(pollMs);
    } while (now() < deadline);
    return false;
  };
  type TransferOptions = { overwrite?: boolean; onBackup?: (path: string) => void };
  const retire = async (run: TransferOptions = {}) => {
    if (!native.active()) return true;
    let refusal: SwitchRefusal = { reason: 'not-copied', names: [] };
    try {
      if (deps.transferCli) {
        // A Windows service that still answers holds the port Ubuntu is about to take.
        const old = await native.health?.();
        if (old?.up && await native.verifyMode(old.baseUrl, 'win32') && !await native.stop()) {
          refusal = { ...refusal, step: 'windows/stop' };
          throw new Error('WSL_TRANSFER_FAILED');
        }
        const overwrite = run.overwrite || native.marker()?.overwriteWsl;
        // The options of `doctor` stand before the action: behind it the command line does not know them.
        const result = await deps.transferCli(['doctor', ...(overwrite ? ['--yes'] : []), 'wsl-transfer'], { timeoutMs: setup.windowsKit.timeoutMs });
        if (result.code !== 0) refusal = parseSwitchRefusal(result.stdout) ?? refusal;
        const [receipt, backup, ...extra] = result.stdout.trim().split(/\r?\n/);
        if (result.code !== 0 || receipt !== 'WSL_TRANSFER_OK' || extra.length || (backup && !isWslBackupPath(backup))) {
          if (!refusal.step) refusal = { ...refusal, step: `windows/command rc-${result.code ?? 'none'}` };
          throw new Error('WSL_TRANSFER_FAILED');
        }
        if (!await verifyWsl()) { refusal = { ...refusal, step: `windows/ubuntu-answers ${ubuntuFault}`.trim() }; throw new Error('WSL_TRANSFER_FAILED'); }
        if (backup) run.onBackup?.(backup);
        // The settings are there. Now the chats, with Ubuntu stopped again; the service then starts with them.
        if (deps.windowsState && existsSync(join(deps.windowsState, 'sessions'))) {
          const [command, ...args] = setup.restart.win32;
          if (await stopWsl() === true) await moveChats('windows');
          else native.chatsNote?.write({ from: 'windows', result: null });
          await wsl.runDaemonHost(command!, args, { timeoutMs: setup.restart.timeoutMs });
          if (!await verifyWsl()) { refusal = { ...refusal, step: `windows/ubuntu-after-chats ${ubuntuFault}`.trim() }; throw new Error('WSL_TRANSFER_FAILED'); }
        }
        refusal = { ...refusal, step: 'windows/retire' };
      }
      if (await native.retire(!!deps.transferCli)) {
        native.switchNote?.take(); // the reason of an earlier try is over
        return true;
      }
    } catch { /* Only a fixed retry message may leave this boundary. */ }
    if (deps.transferCli) {
      native.chatsNote?.take(); // Elanous stays on Windows, where every chat still is
      const restored = await returnNative();
      console.warn(`[desktop] the switch to WSL stopped: ${String(refusal.reason)}${refusal.step ? ` at ${refusal.step}` : ''}`);
      native.switchNote?.write(restored.ok ? refusal : { ...refusal, step: `${refusal.step ?? ''} return ${returnStep}`.trim() });
      if (restored.nativeChoice) return restored;
      // «Elanous goes on in Windows» is said only when Windows is back.
      const said: SwitchRefusal = restored.ok ? refusal : { ...refusal, reason: 'not-returned' };
      if (!restored.ok) console.warn(`[desktop] the return to Windows did not finish: ${returnStep}`);
      return { ...retry(), ...(restored.ok ? { native: true } : {}), refusal: said, detail: switchRefusalText(said, deps.locale) };
    }
    return false;
  };
  // The Windows road: the marker without a pending WSL handover. A handover (WSL finishing across a restart) follows WSL.
  const onNative = () => { const m = native.marker(); return !!m && !m.handover; };
  const road = () => (onNative() ? native : wsl);
  const ready = (): KitResult => ({ ok: true, restartPending: false, native: true, detail: policy.readyLine });
  return {
    nativeInstaller: {
      async install(run: KitRun): Promise<KitResult> {
        // Preparing an already running Windows install before UAC needs no WSL rollback.
        const m = native.marker();
        if (m && !m.handover && (await native.health()).up) return ready();
        if (m) return returnNative(run.onLine);
        return native.install(run, []);
      },
    },
    wslState() { return wsl.runCli(['doctor', 'wsl-state'], { timeoutMs: setup.member.cliTimeoutMs }); },
    /** Why the last switch to WSL ended on Windows, until the app has said it. */
    switchNote: native.switchNote,
    /** How many chats came along, until the app has said it. */
    chatsNote: native.chatsNote,
    /** Which road the app is on (the marker decides). */
    upgradePending(): boolean { return !!native.marker()?.handover; },
    mode(): 'native' | 'wsl' { return onNative() ? 'native' : 'wsl'; },
    pathForDaemon(rawWindowsPath: string, distro?: string): string | null {
      return bridgeWindowsPath(rawWindowsPath, distro, onNative());
    },
    async detect(appVersion?: string): Promise<Detected> {
      const m = native.marker();
      if (!m) return { ...await wsl.detect(), canReturnNative: native.canReturn() };
      if (!m.handover) return native.detect(appVersion);
      // WSL was being added across a Windows restart: follow its kit; WSL answering = it took over.
      let d = await wsl.detect();
      // Windows starts the kit's task some seconds after the desktop, and Elanous may be open before it. Until then the setup is
      // not over: ending it here is what left the person on Windows without a word.
      const until = now() + setup.windowsKit.resumeStartMs;
      while (d.state !== 'healthy' && d.state !== 'needs-brain' && d.kitMode !== 'attach' && now() < until && await wsl.resumeWaiting?.()) {
        // wait-reason: Windows gives no event for the start of a task
        await (deps.sleep ?? ((ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))))(setup.windowsKit.pollMs);
        d = await wsl.detect();
      }
      if (d.state === 'healthy' || d.state === 'needs-brain') {
        const retired = await retire();
        if (retired === true) return d;
        if (retired && !retired.refusal) return { ...d, nativeRecovery: retired };
        if (!onNative()) throw new Error(retired ? retired.detail : words.retry);
      } else {
        if (d.kitMode === 'attach') return d;
        const restored = await returnNative();
        if (restored.nativeChoice) return { ...d, nativeRecovery: restored };
        if (!restored.ok) throw new Error(words.retry);
        native.switchNote?.write({ reason: 'unfinished', names: [] });
      }
      return native.detect();
    },
    health(): Promise<HealthAnswer> { return road().health(); },
    /** Start the service again and wait for it; WSL starts it with the look itself. */
    wake(): Promise<HealthAnswer> { return onNative() ? native.wake() : wsl.health(); },
    resolveBin(): string | null { return road().resolveBin(); },
    runCli(args: readonly string[], opts: CliOpts): Promise<RunResult> { return road().runCli(args, opts); },
    runDaemonHost(command: string, args: readonly string[], opts: { timeoutMs: number; onLine?: (line: string) => void }): Promise<RunResult> {
      return road().runDaemonHost(command, args, opts);
    },
    spawnSignIn(bin: string, args: readonly string[], onLine: (line: string) => void, timeoutMs: number): SignInProcess {
      return road().spawnSignIn(bin, args, onLine, timeoutMs);
    },
    kitLogAge(): number | null { return wsl.kitLogAge(); },
    /** DESKTOP-WIN-RESUME-OPEN-APP: the kit's one-time «open after the restart» is not needed once setup is done (either road). */
    clearReopen(): Promise<void> { return wsl.clearReopen(); },
    onboardingDoctor() {
      return wsl.onboardingDoctor((args) => native.runCli(args, { timeoutMs: setup.windowsKit.timeoutMs }));
    },
    fixOnboardingDoctor(side: 'native' | 'wsl', rowId?: string) {
      return wsl.fixOnboardingDoctor(side, rowId, (args) => native.runCli(args, { timeoutMs: setup.windowsKit.timeoutMs }));
    },

    // A healthy native daemon would otherwise bypass FirstRunSetup after an app update.
    async start(appVersion: string, showSetup: () => Promise<void>): Promise<DaemonConnection | 'setup' | null> {
      if (onNative() && needsCliUpgrade(native.installedVersion(), appVersion)) {
        await showSetup();
        return 'setup';
      }
      return this.connect();
    },

    /** The app's launch on the Windows road: the daemon's address (woken when needed); null = read WSL as before. */
    async connect(): Promise<DaemonConnection | null> {
      const m = native.marker();
      if (!m) {
        // Elanous moved to Ubuntu, but a Windows service still answers on the shared port: it would be taken for Ubuntu's.
        if (native.canReturn()) {
          const old = await native.health();
          if (old.up && await native.verifyMode(old.baseUrl, 'win32') && !await native.stop()) console.warn('[desktop] the old Windows service did not stop');
        }
        return null;
      }
      // A WSL handover: the app reads WSL; once WSL answers, the Windows road is retired — and while a Windows daemon still
      // answers on the shared port, the app does not take that answer for WSL.
      if (m.handover) {
        if (!(await wsl.health()).up) return null;
        const retired = await retire();
        return retired === true ? null : { kind: 'down', reason: retired ? retired.detail ?? words.retry : 'WSL is ready, but Elanous on Windows did not stop. Quit Elanous and open it again.' };
      }
      const h = await native.wake();
      return h.up ? { kind: 'up', baseUrl: h.baseUrl, version: native.version() ?? 'unknown' } : { kind: 'down', reason: `Elanous on Windows: ${h.reason}`, ...(h.ended ? { ended: true as const } : {}) };
    },

    async runKit(run: KitRun & TransferOptions & { switchToWsl?: boolean }): Promise<KitResult & { kitThrew?: boolean }> {
      // The Windows service may step aside for WSL here: the app must not start it again meanwhile.
      const marker = native.marker();
      const reason = run.returnNative ? 'return-to-windows'
        : run.switchToWsl || (marker && (marker.handover || run.mode !== 'user')) ? 'move-to-wsl' : 'setup';
      const release = deps.home ? holdService(join(deps.home, '.elanous'), reason) : () => {};
      try { return await runKitNow(run); } finally { release(); }
    },
  };
  async function runKitNow(run: KitRun & TransferOptions & { switchToWsl?: boolean }): Promise<KitResult & { kitThrew?: boolean }> {
      const m = native.marker();
      if (run.returnNative) return returnNative(run.onLine, run.continueNative, true);
      const wasNative = !!m;
      // On the Windows road a plain kit run (an older CLI raised, a broken install) stays there; «Check again» (elevate) and a
      // kit resumed after the restart (attach) try WSL.
      if (m && !m.handover && run.mode === 'user' && !run.switchToWsl) return native.install(run, []);
      // The WSL daemon's localhost forwarding binds the same Windows port: the Windows daemon steps aside while WSL is tried.
      if (m && !m.handover && !(await native.stop())) {
        return { ok: false, restartPending: false, detail: 'Elanous on Windows did not stop, so WSL cannot be added now. Quit Elanous, open it again and press Check again.' };
      }
      const started = now();
      let r: KitResult;
      try {
        r = await wsl.runKit(run);
      } catch (error) {
        // A launch timeout can throw after Windows has already stepped aside.
        if (m && !m.handover && run.switchToWsl) {
          const t = {
            en: { restored: 'Native Windows is running.', failed: 'Native recovery failed', identity: 'Could not verify the Windows daemon.' },
            ko: { restored: '네이티브로 복구했습니다.', failed: '네이티브 복구 실패', identity: 'Windows 데몬을 확인하지 못했습니다.' },
          }[limitedModeLocale(deps.locale)];
          const reason = (e: unknown) => sanitizeLogLine(e instanceof Error ? e.message : String(e));
          let failure: string | undefined;
          try {
            if (!await canBindNativePort(deps.sharedPort ?? DEFAULT_NEXUS_HTTP_PORT)) failure = words.port_busy;
            else {
              const health = await native.wake();
              if (!health.up) failure = reason(health.reason);
              else if (!await native.verifyMode(health.baseUrl, 'win32')) failure = t.identity;
            }
          } catch (recoveryError) { failure = reason(recoveryError); }
          const restored = failure === undefined;
          const detail = `WSL: ${reason(error)}\n${restored ? t.restored : t.failed + ': ' + failure}`;
          (deps.warn ?? run.onLine)(detail);
          return { ...retry(), kitThrew: true, native: restored, detail };
        }
        if (m && !m.handover && run.mode === 'elevate' && !run.switchToWsl) {
          const restored = await returnNative(run.onLine);
          if (restored.nativeChoice) return restored;
        }
        throw error;
      }
      if (r.ok) {
        if (run.mode === 'attach' && deps.transferCli && !native.marker()?.handover && wasNative) {
          return { ok: false, restartPending: false, detail: words.retry };
        }
        const retired = await retire(run);
        if (retired !== true) {
          if (retired) return retired;
          return deps.transferCli ? retry() : { ok: false, restartPending: false, detail: 'WSL is ready, but Elanous on Windows did not stop. Quit Elanous and open it again.' };
        }
        return r;
      }
      if (r.restartPending) { if (wasNative) native.setHandover(true, run.overwrite); return r; }
      // Only this run's verdict: a check.json older than this kit run says nothing about it (a declined prompt runs no kit).
      const check = r.declined || r.checkIssue ? null : deps.readCheck();
      const blocked = check && check.mtimeMs >= started - 2_000 ? readBlockedCodes(check.text) : [];
      const codes = nativeFallbackCodes(policy, blocked, r.declined === true);
      if (codes.length) run.onLine(`[setup] WSL cannot run on this PC (${codes.join(', ')}) — ${wasNative ? 'Elanous stays on Windows itself' : 'installing Elanous on Windows itself'}`);
      if (wasNative) {
        const kept = blocked.includes('ubuntu') ? 'ubuntu-not-ready' : blocked.includes('drives') ? 'ubuntu-drives' : null;
        // The kit started nothing in an Ubuntu it left alone, so there is nothing to stop there first: an Ubuntu that opens as root
        // cannot even be asked, and that ended here with a general line (12-30, real PC). Windows answering for itself is enough.
        const back = kept !== null && !m?.handover && await native.wake().then(health => health.up && native.verifyMode(health.baseUrl, 'win32'), () => false);
        if (!back) {
          const restored = await returnNative(run.onLine);
          if (!restored.ok) return restored;
        }
        if (kept) { // the kit left the person's own Ubuntu as it is: say that, not a general line
          const refusal: SwitchRefusal = { reason: kept, names: [] };
          return { ...retry(), native: true, refusal, detail: switchRefusalText(refusal, deps.locale) };
        }
        return r.declined || !codes.length ? r : ready();
      }
      if (!codes.length) return r;
      return native.install(run, codes);
  }
}

export type WindowsFallbackHost = ReturnType<typeof createWindowsFallbackHost>;

/** The app's Windows host: the WSL kit host and the native host over the same %LOCALAPPDATA%, check.json beside the kit's log. */
export function createWindowsAppHost(deps: WindowsHostDeps & { home: string }): WindowsFallbackHost {
  const wsl = createWindowsHost(deps);
  const native = createNativeHost({ policy: deps.policy, localAppData: deps.localAppData, home: deps.home, ...(deps.env ? { env: deps.env } : {}) });
  const checkPath = join(deps.localAppData, 'Elanous', 'setup-kit', 'check.json');
  return createWindowsFallbackHost({
    wsl, native, home: deps.home, windowsState: join(deps.home, '.elanous'), locale: deps.locale, policy: deps.policy, sleep: deps.sleep,
    transferCli: native.runCli, warn: line => console.warn(line),
    readCheck: () => {
      try { return existsSync(checkPath) ? { text: readFileSync(checkPath, 'utf8'), mtimeMs: statSync(checkPath).mtimeMs } : null; }
      catch { return null; }
    },
  });
}

/** For a test or a log line: where the native road keeps its files. */
export function nativePaths(localAppData: string, home: string, policy: NativeFallbackPolicy = nativeFallbackPolicy()) {
  return {
    stateDir: join(localAppData, ...policy.stateDir.split('\\')),
    shim: join(localAppData, policy.installPrefix, ...policy.shim.split('\\')),
    runtime: join(home, ...policy.runtimeFile.split('\\')),
    log: join(localAppData, ...policy.stateDir.split('\\'), policy.daemonLog),
  };
}

/** Folder entry points without a host instance follow the same on-disk mode as first run. */
export type WindowsDaemonPath = WindowsFallbackHost['pathForDaemon'];

export function windowsDaemonPath(): WindowsDaemonPath {
  if (process.platform !== 'win32') return (raw, distro) => bridgeWindowsPath(raw, distro, false);
  const home = homedir();
  const localAppData = process.env.LOCALAPPDATA ?? join(home, 'AppData', 'Local');
  return createWindowsAppHost({ policy: firstRunPolicy(), localAppData, home }).pathForDaemon;
}

function bridgeWindowsPath(raw: string, distro: string | undefined, native: boolean): string | null {
  const path = raw.trim();
  if (!path || path.includes('\0') || path.split(/[\\/]+/).includes('..')) return null;
  if (!native) return windowsToWslPath(path, distro);
  // Local drive paths only. UNC and device paths are refused by the local-folder bridge.
  if (!/^[A-Za-z]:[\\/]/.test(path)) return null;
  const normalized = win32.normalize(path);
  return normalized === win32.parse(normalized).root ? normalized : normalized.replace(/\\+$/, '');
}
