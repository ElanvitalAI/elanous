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
import { spawn } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, win32 } from 'node:path';
import { createInterface } from 'node:readline';
import { bundledGitPolicy } from '../../../src/platform/default-shell.js';
import nativePolicyPack from '../../../graphs/policies/desktop-win-native-fallback.yaml';
import installScript from '../../../scripts/install.ps1' with { type: 'text' };
import bunPinText from '../../../.bun-version' with { type: 'text' };
import { parseRuntimeSidecar, type DaemonConnection } from './daemon-probe.js';
import { LIMITED_MODE_ENV } from '../../../src/ui/windows-limited-mode.js';
import { firstRunPolicy, installerProgress, type CliOpts, type Detected, type FirstRunPolicy, type HealthAnswer, type KitResult, type KitRun, type RunResult, type SignInProcess } from './first-run-setup.js';
import { windowsToWslPath } from './wsl-path.js';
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
  readonly runtimeFile: string;
  readonly installTimeoutMs: number;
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
    wakeWaitMs: n('wake_wait_ms'), runtimeFile: s('runtime_file'), installTimeoutMs: n('install_timeout_ms'),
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
  cachedPolicy ??= parseNativeFallbackPolicy(nativePolicyPack);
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

/** bun.exe and the entry the installer's shim runs (`"<bun>" "%~dp0..\current\…\elanous.mjs" %*`), or null. */
export function parseShim(text: string, shimPath: string): { bun: string; entry: string } | null {
  if (!/^rem elanous-wrapper\r?$/m.test(text)) return null;
  const line = /^"([^"]+\.exe)"\s+"%~dp0([^"]+)"\s+%\*\s*$/m.exec(text);
  if (!line) return null;
  return { bun: line[1]!, entry: win32.normalize(win32.join(win32.dirname(shimPath), line[2]!)) };
}

// ── the native host ────────────────────────────────────────────────────────────────

/** `handover`: WSL is being added and Windows restarts to finish it (the kit resumes after sign-in) — the app follows WSL. */
export interface NativeMarker { mode: 'native'; since: string; codes: string[]; handover?: 'wsl-restart' }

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
  const prefix = join(deps.localAppData, native.installPrefix);
  const shimPath = join(prefix, ...native.shim.split('\\'));
  const runtimePath = join(deps.home, ...native.runtimeFile.split('\\'));

  const marker = (): NativeMarker | null => {
    try {
      const m = JSON.parse(readFileSync(markerPath, 'utf8')) as Partial<NativeMarker>;
      return m.mode === 'native' ? {
        mode: 'native', since: String(m.since ?? ''), codes: Array.isArray(m.codes) ? m.codes.map(String) : [],
        ...(m.handover === 'wsl-restart' ? { handover: 'wsl-restart' as const } : {}),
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
    try { child = spawnImpl(s.bun, [s.entry, ...args], { cwd: deps.home, env, windowsHide: true, stdio: [opts.input !== undefined ? 'pipe' : 'ignore', 'pipe', 'pipe'] }); }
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
  const host = {
    shimPath,
    /** The daemon version its last health answer named. */
    version(): string | null { return version; },
    markerPath,
    /** The first run moved to Windows itself (the marker is there). */
    active(): boolean { return marker() !== null; },
    marker,
    resolveBin(): string | null { return shim() ? shimPath : null; },

    installedVersion(): string | null {
      try { return parseInstallJsonVersion(readFileSync(join(prefix, 'install.json'), 'utf8')); } catch { return null; }
    },

    async health(): Promise<HealthAnswer> {
      const baseUrl = runtimeBaseUrl();
      if (!baseUrl) return { up: false, reason: `no running daemon in ${runtimePath}` };
      try {
        const r = await (deps.fetchImpl ?? fetch)(`${baseUrl}/v1/health`, { signal: AbortSignal.timeout(3_000) });
        const body = await r.json() as { ok?: unknown; setupMode?: unknown; nexusVersion?: unknown };
        // only the Nexus health document is proof of identity (src/desktop/daemon-health.ts)
        if (body.ok !== true || typeof body.nexusVersion !== 'string' || !body.nexusVersion.trim()) return { up: false, reason: `${baseUrl}/v1/health is not the Elanous daemon` };
        version = body.nexusVersion;
        return { up: true, baseUrl, setupMode: body.setupMode === true };
      } catch (error) {
        return { up: false, reason: error instanceof Error ? error.message : String(error) };
      }
    },

    /** The daemon in its own hidden process (no terminal → `nexus run` stays in the foreground of that process). */
    start(): boolean {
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
        const child = spawnImpl(s.bun, [s.entry, ...native.startArgs], { cwd: deps.home, env: daemonEnv, windowsHide: true, detached: true, stdio: ['ignore', fd, fd] });
        child.once('error', () => undefined);
        child.unref();
      } finally { closeSync(fd); }
      return true;
    },

    /** Health, waking the daemon first when it is not running (the app's launch, after a restart of Windows). */
    async wake(waitMs = native.wakeWaitMs): Promise<HealthAnswer> {
      const first = await host.health();
      if (first.up) return first;
      if (!host.start()) return { up: false, reason: `Elanous is not installed on Windows (${shimPath} missing)` };
      let last: HealthAnswer = first;
      for (let waited = 0; waited < waitMs; waited += 1_000) {
        await sleep(1_000);
        last = await host.health();
        if (last.up) return last;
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

    async detect(): Promise<Detected> {
      if (!shim()) return { state: 'not-installed', bin: null, kitMode: 'user' };
      const h = await host.wake();
      const cliVersion = host.installedVersion();
      if (!h.up) return { state: 'unhealthy', bin: shimPath, cliVersion };
      return { state: h.setupMode ? 'needs-brain' : 'healthy', bin: shimPath, baseUrl: h.baseUrl, cliVersion };
    },

    /** Install on Windows itself (the app's package or the verified latest release), remember the road, start the daemon. */
    async install(run: KitRun, codes: readonly string[]): Promise<KitResult> {
      mkdirSync(stateDir, { recursive: true });
      const scriptPath = join(stateDir, 'install.ps1');
      writeFileSync(scriptPath, (deps.installerText ?? (() => nativeInstallerScript(installScript, bunPinText)))());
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
      run.onProgress(progress, 'Installing Elanous on Windows (≈6 min)');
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
          return await new Promise<{ code: number | null; retry: boolean }>((resolve) => {
            let child: ReturnType<Spawn>;
            try {
              child = spawnImpl(shell, nativeInstallArgs(scriptPath, run.cliPackage?.tarball), {
                cwd: deps.home, env: { ...env, ELANOUS_INSTALL_LANG: 'en' }, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
              });
            } catch {
              resolve({ code: null, retry: true });
              return;
            }
            const timer = setTimeout(() => { timedOut = true; child.kill(); }, attemptTimeout);
            const finish = (code: number | null, spawnError = false) => {
              clearTimeout(timer);
              const early = now() - started <= Math.min(attemptTimeout, native.installStartupMs);
              resolve({ code, retry: code !== 0 && !began && !timedOut && (spawnError || early) });
            };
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
      if (r.code !== 0) return { ok: false, restartPending: false, detail: `Installing Elanous on Windows stopped (exit ${r.code ?? 'timeout'}). See the log for its last lines.` };
      if (!shim()) return { ok: false, restartPending: false, detail: `Installing Elanous on Windows finished, but ${shimPath} is missing.` };
      const previous = marker();
      const m: NativeMarker = { mode: 'native', since: previous?.since || (deps.now?.() ?? new Date()).toISOString(), codes: [...new Set([...(previous?.codes ?? []), ...codes])] };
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

    /** WSL took over: the Windows daemon stops and the marker goes (the native install stays, unused). False = the daemon did
     *  not stop — the marker stays, so the app keeps the road it can reach. */
    async retire(): Promise<boolean> {
      if (!host.active()) return true;
      if (!(await host.stop())) return false;
      rmSync(markerPath, { force: true });
      return true;
    },

    /** Mark (or clear) «WSL is being added across a Windows restart». */
    setHandover(on: boolean): void {
      const m = marker();
      if (!m) return;
      const { handover: _old, ...rest } = m;
      writeFileSync(markerPath, `${JSON.stringify(on ? { ...rest, handover: 'wsl-restart' } : rest)}\n`);
    },

    runCli(args: readonly string[], opts: CliOpts): Promise<RunResult> { return runBun(args, opts); },

    /** The restart after a sign-in (policy restart = systemctl inside WSL): stop, then start the Windows daemon. */
    async runDaemonHost(_command: string, _args: readonly string[], opts: { timeoutMs: number; onLine?: (line: string) => void }): Promise<RunResult> {
      opts.onLine?.('[setup] native: restarting the Elanous daemon on Windows');
      if (!(await host.stop())) { opts.onLine?.('[setup] native: the Elanous daemon on Windows did not stop'); return { code: 1, stdout: '' }; }
      const h = await host.wake(Math.max(opts.timeoutMs, native.wakeWaitMs));
      return { code: h.up ? 0 : 1, stdout: '' };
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

export type NativeHost = ReturnType<typeof createNativeHost>;
export type WslHost = ReturnType<typeof createWindowsHost>;

// ── the Windows host the app uses: WSL first, Windows itself when WSL cannot run ──────────

export interface FallbackHostDeps {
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
  // The Windows road: the marker without a pending WSL handover. A handover (WSL finishing across a restart) follows WSL.
  const onNative = () => { const m = native.marker(); return !!m && !m.handover; };
  const road = () => (onNative() ? native : wsl);
  const ready = (): KitResult => ({ ok: true, restartPending: false, native: true, detail: policy.readyLine });
  return {
    /** Which road the app is on (the marker decides). */
    mode(): 'native' | 'wsl' { return onNative() ? 'native' : 'wsl'; },
    pathForDaemon(rawWindowsPath: string, distro?: string): string | null {
      return bridgeWindowsPath(rawWindowsPath, distro, onNative());
    },
    async detect(): Promise<Detected> {
      const m = native.marker();
      if (!m) return wsl.detect();
      if (!m.handover) return native.detect();
      // WSL was being added across a Windows restart: follow its kit; WSL answering = it took over.
      const d = await wsl.detect();
      if ((d.state === 'healthy' || d.state === 'needs-brain') && await native.retire()) return d;
      if (d.kitMode === 'attach') return d;
      // the resumed kit is gone without WSL (or the Windows daemon would not step aside): back on the Windows road
      native.setHandover(false);
      return native.detect();
    },
    health(): Promise<HealthAnswer> { return road().health(); },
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

    /** The app's launch on the Windows road: the daemon's address (woken when needed); null = read WSL as before. */
    async connect(): Promise<DaemonConnection | null> {
      const m = native.marker();
      if (!m) return null;
      // A WSL handover: the app reads WSL; once WSL answers, the Windows road is retired — and while a Windows daemon still
      // answers on the shared port, the app does not take that answer for WSL.
      if (m.handover) {
        if (!(await wsl.health()).up) return null;
        return (await native.retire()) ? null : { kind: 'down', reason: 'WSL is ready, but Elanous on Windows did not stop. Quit Elanous and open it again.' };
      }
      const h = await native.wake();
      return h.up ? { kind: 'up', baseUrl: h.baseUrl, version: native.version() ?? 'unknown' } : { kind: 'down', reason: `Elanous on Windows: ${h.reason}` };
    },

    async runKit(run: KitRun): Promise<KitResult> {
      const m = native.marker();
      const wasNative = !!m;
      // On the Windows road a plain kit run (an older CLI raised, a broken install) stays there; «Check again» (elevate) and a
      // kit resumed after the restart (attach) try WSL.
      if (m && !m.handover && run.mode === 'user') return native.install(run, []);
      // The WSL daemon's localhost forwarding binds the same Windows port: the Windows daemon steps aside while WSL is tried.
      if (m && !m.handover && !(await native.stop())) {
        return { ok: false, restartPending: false, detail: 'Elanous on Windows did not stop, so WSL cannot be added now. Quit Elanous, open it again and press Check again.' };
      }
      const started = now();
      const r = await wsl.runKit(run);
      if (r.ok) {
        if (!(await native.retire())) return { ok: false, restartPending: false, detail: 'WSL is ready, but Elanous on Windows did not stop. Quit Elanous and open it again.' };
        return r;
      }
      if (r.restartPending) { if (wasNative) native.setHandover(true); return r; }
      // Only this run's verdict: a check.json older than this kit run says nothing about it (a declined prompt runs no kit).
      const check = r.declined ? null : deps.readCheck();
      const blocked = check && check.mtimeMs >= started - 2_000 ? readBlockedCodes(check.text) : [];
      const codes = nativeFallbackCodes(policy, blocked, r.declined === true);
      if (codes.length) run.onLine(`[setup] WSL cannot run on this PC (${codes.join(', ')}) — ${wasNative ? 'Elanous stays on Windows itself' : 'installing Elanous on Windows itself'}`);
      if (wasNative) {
        // WSL did not come: the Windows road goes on as it was (its daemon back up) — with the kit's own line when the stop
        // was not an outside cause.
        native.setHandover(false);
        const h = await native.wake();
        if (!codes.length) return r;
        return h.up ? ready() : { ok: false, restartPending: false, detail: `Elanous on Windows did not answer (${h.reason}).` };
      }
      if (!codes.length) return r;
      return native.install(run, codes);
    },
  };
}

export type WindowsFallbackHost = ReturnType<typeof createWindowsFallbackHost>;

/** The app's Windows host: the WSL kit host and the native host over the same %LOCALAPPDATA%, check.json beside the kit's log. */
export function createWindowsAppHost(deps: WindowsHostDeps & { home: string }): WindowsFallbackHost {
  const wsl = createWindowsHost(deps);
  const native = createNativeHost({ policy: deps.policy, localAppData: deps.localAppData, home: deps.home, ...(deps.env ? { env: deps.env } : {}) });
  const checkPath = join(deps.localAppData, 'Elanous', 'setup-kit', 'check.json');
  return createWindowsFallbackHost({
    wsl, native,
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
