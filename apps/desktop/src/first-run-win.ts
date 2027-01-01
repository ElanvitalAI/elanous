/// <reference path="./powershell-text.d.ts" />
import { spawnWindowsPowerShell } from '../../../src/platform/win-powershell-child.cjs';
import { writePs1File } from '../../../src/platform/win-ps1-write.js';
import { wslInstallKitMode } from '../../../src/desktop/wsl-first-run.js';
// DESKTOP-ZERO-SETUP-DAEMON (Windows · 대표 12-03 22:40 «윈도우즈 데스크톱 쪽도 마찬가지 · 제로 셋업 doctor»):
// the Windows side of first-run-setup.ts. Today's page asked for an admin terminal, a pasted line and «Check again» after the
// restart; the app now runs the same WSL setup kit itself:
//   WSL missing        → the kit elevated (one UAC prompt) → it installs WSL, registers its resume task, restarts Windows
//   after the restart  → the kit's resume task runs at sign-in; the app follows its log (no second kit)
//   no distro / no eln → the kit as the person (no UAC)
//   then               → health (wake over wsl.exe, #42291 keep-alive) → keys → sign-in in the pane → app
// The CLI runs inside WSL (`wsl.exe -d <distro> --exec bash -lc 'cd ~ && eln …'`); Windows user environment keys reach it
// through WSLENV (names only on the command line — values travel in the environment, never in argv or a log).
import { execFile, spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import daemonProbePolicyPack from '../../../graphs/policies/desktop-daemon-probe.yaml';
import kitScript from '../../../scripts/windows-setup.ps1' with { type: 'text' };
import {
  connectDaemon, decodeWslOutput, defaultWslExec, measureWslPresence, parseWslList, pickWslDistro, type DaemonConnection, type WslExec,
} from './daemon-probe.js';
import type {
  Detected, FirstRunPolicy, HealthAnswer, KitCheckRowId, KitCheckStatus, KitCliPackage, KitEnvCheck, KitResult, KitRun, RunResult, SignInProcess,
} from './first-run-setup.js';
import {
  buildOnboardingDoctorTable, fixOnboardingDoctorReport, runOnboardingDoctor, type DoctorRun, type OnboardingDoctorTable,
} from './startup-diagnostics.js';
import { runAdminTask, setupTaskName, type SchedulerProcess } from './win-schtask-elevate.js';
import { windowsToWslPath } from './wsl-path.js';
import { psQuote } from '../../../src/platform/ps-quote.js';
import { limitedModeLocale } from '../../../src/ui/windows-limited-mode.js';

/** Windows environment variable names that may hold an API key (the CLI inside WSL keeps only catalogued ones). */
export function keyLikeEnvNames(env: Readonly<Record<string, string | undefined>>): string[] {
  return Object.keys(env)
    .filter((name) => /^[A-Z][A-Z0-9_]*$/.test(name) && /(_API_KEY|_KEY|_TOKEN|_SECRET)$/.test(name) && (env[name] ?? '').trim() !== '')
    .sort();
}

/** WSLENV entry list so those names are visible inside WSL (`/u` = Windows → WSL only). Existing WSLENV kept. */
export function wslEnvFor(names: readonly string[], existing = ''): string {
  const parts = existing.split(':').filter(Boolean);
  for (const name of names) if (!parts.some((p) => p.split('/')[0] === name)) parts.push(`${name}/u`);
  return parts.join(':');
}

/** One shell word for bash -lc (single-quoted). */
export function shQuote(word: string): string {
  return `'${word.replaceAll("'", "'\\''")}'`;
}

/** `bash -lc` line that runs eln from the WSL home (nexus commands answer for the cwd's project). */
export function elnLine(args: readonly string[]): string {
  return `cd ~ && eln ${args.map(shQuote).join(' ')}`;
}

/** `(Get-ScheduledTask …).State` output: the enum name is the same in every Windows language. */
export function parseTaskRunning(stdout: string): boolean {
  return stdout.trim() === 'Running';
}

/** Registered and waiting for its trigger. A finished one is disabled or gone. */
export function parseTaskWaiting(stdout: string): boolean {
  return ['Ready', 'Queued'].includes(stdout.trim());
}

/** The Windows ANSI code page for a locale, as a WHATWG encoding label (what PowerShell 5.1's Add-Content writes). */
export function ansiEncodingFor(locale: string): string {
  const l = locale.toLowerCase();
  if (l.startsWith('ko')) return 'euc-kr';
  if (l.startsWith('ja')) return 'shift_jis';
  if (l.startsWith('zh-tw') || l.startsWith('zh-hk') || l.includes('hant')) return 'big5';
  if (l.startsWith('zh')) return 'gbk';
  return 'windows-1252';
}

/** A log may contain lines appended by both PowerShell 5.1 and UTF-8 writers. */
export function decodeKitLog(bytes: Uint8Array, locale = Intl.DateTimeFormat().resolvedOptions().locale): string {
  const utf8 = new TextDecoder('utf-8', { fatal: true });
  let ansi: TextDecoder;
  try { ansi = new TextDecoder(ansiEncodingFor(locale)); } catch { ansi = new TextDecoder('utf-8'); }
  const lines: string[] = [];
  let start = 0;
  for (let i = 0; i <= bytes.length; i++) {
    if (i < bytes.length && bytes[i] !== 10) continue;
    const line = bytes.subarray(start, i);
    try { lines.push(utf8.decode(line)); } catch { lines.push(ansi.decode(line)); }
    start = i + 1;
  }
  return lines.join('\n');
}

/** Map today's Windows connection to the first-run state (and how the kit must run). */
export function windowsState(connection: DaemonConnection, resumeRunning: boolean): Detected {
  if (resumeRunning && connection.kind !== 'up') return { state: 'not-installed', bin: null, kitMode: 'attach' };
  switch (connection.kind) {
    case 'up': return { state: 'healthy', bin: 'wsl', baseUrl: connection.baseUrl };
    case 'wsl-missing': case 'wsl-no-distro': case 'wsl-no-eln': case 'wsl-setup-incomplete':
      return { state: 'not-installed', bin: null, kitMode: wslInstallKitMode(connection.kind) };
    case 'wake-failed': case 'port-taken': case 'down': return { state: 'unhealthy', bin: 'wsl' };
  }
}

function kitLogMessage(line: string): string {
  return line.replace(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\s+/, '').trim();
}

/** Progress / outcome from the kit's log text. */
export function readKitLog(policy: FirstRunPolicy, text: string, locale?: string): { percent: number; activity?: string; restart: boolean; failed: string | null; done: boolean; checked?: true } {
  const kit = policy.windowsKit;
  let percent = 0;
  let activity: string | undefined;
  let restart = false;
  let failed: string | null = null;
  let done = false;
  let checked = false;
  const korean = limitedModeLocale(locale ?? 'en') === 'ko';
  for (const raw of text.split(/\r?\n/)) {
    const line = kitLogMessage(raw);
    for (const mark of kit.progress) if (mark.percent > percent && mark.match.test(line)) { percent = mark.percent; activity = (korean ? mark.labelKo : undefined) ?? mark.label ?? activity; }
    if (kit.resumedCheckMatch?.test(line)) checked = true;
    if (kit.restartMatch.test(line)) restart = true;
    if (kit.failMatch.test(line)) failed = line;
    if (kit.doneMatch.test(line)) { done = true; restart = false; }
  }
  return { percent, ...(activity ? { activity } : {}), restart: restart && !done, failed, done, ...(checked ? { checked } : {}) };
}

/** PowerShell arguments for the desktop-owned setup process. */
export function windowsKitArgs(scriptPath: string, elevate: boolean): string[] {
  const inner = `-NoProfile -ExecutionPolicy Bypass -NonInteractive -File "${scriptPath}"`;
  return elevate
    // One UAC prompt. Wait for the hidden process so its log outcome is complete.
    ? ['-NoProfile', '-NonInteractive', '-Command', `try { $p = Start-Process -FilePath powershell.exe -Verb RunAs -Wait -PassThru -WindowStyle Hidden -ArgumentList ${psQuote(inner)}; exit $p.ExitCode } catch { Write-Output 'UAC-DECLINED'; exit 1223 }`]
    : ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-NonInteractive', '-File', scriptPath];
}

export const windowsKitCommand = (path: string, elevate: boolean) => ['powershell.exe', windowsKitArgs(path, elevate)] as const;

/** Resolve the elevated launch here so the UAC fallback always uses the original kit command. */
export async function launchAdminKit(scriptPath: string, scheduler?: SchedulerProcess) {
  const result = await runAdminTask(setupTaskName, [], scheduler);
  if (result === 'uac') return { route: 'uac', command: windowsKitCommand(scriptPath, true) } as const;
  return { route: 'scheduled-task', code: result === 'completed' ? 0 : null } as const;
}

// DESKTOP-WIN-BUNDLED-CLI (12-11): the kit installed «elanous-ready 0.4.10» (releases/latest) from a 0.4.11-dev app that
// carries its own CLI package — no `eln ai`, the old subscription list. The app stages its own release beside the kit's log
// (cli-source.txt: WSL paths), and the kit's step 6 installs that package with `install.sh --source`.
export const CLI_SOURCE_FILE = 'cli-source.txt';

/** cli-source.txt for the kit: the app's release and its staged package as paths inside WSL; null when a path has no WSL form. */
export function cliSourceText(pkg: KitCliPackage): string | null {
  const installer = windowsToWslPath(pkg.installer);
  const tarball = windowsToWslPath(pkg.tarball);
  if (!installer || !tarball || /[\r\n]/.test(pkg.version)) return null;
  return `version=${pkg.version}\ninstaller=${installer}\ntarball=${tarball}\n`;
}

// DESKTOP-WIN-ENV-AUTOSETUP: the kit's final check, beside its log (scripts/windows-setup.ps1 Invoke-Check):
//   {checkedAt, rows:{WSL:[st,txt],Ubuntu:[..],PowerShell:[..],Elanous:[..],Tools:[..],SignIn:[..]}, base:[..], it:[..], blocked:[code..]}
// PowerShell 5.1 `Set-Content -Encoding UTF8` puts a BOM in front.
export const KIT_CHECK_FILE = 'check.json';
const KIT_CHECK_ROWS: readonly KitCheckRowId[] = ['WSL', 'Ubuntu', 'PowerShell', 'Elanous'];
/** Native mode names its own tools. WSL and Ubuntu appear only when the person adds that mode. */
const NATIVE_CHECK_ROWS: readonly KitCheckRowId[] = ['PowerShell', 'Elanous'];
const KIT_TEXT_MAX = 400;
const KIT_IT_MAX = 12;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
/** A JSON list as PowerShell 5.1 may write it: an array, one bare value, or the `{ value: [...], Count }` wrapper. */
const listOf = (v: unknown): unknown[] => Array.isArray(v) ? v : isRecord(v) && Array.isArray(v.value) ? v.value : v === undefined || v === null ? [] : [v];
const kitText = (v: unknown): string => typeof v === 'string' || typeof v === 'number'
  ? String(v).replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, KIT_TEXT_MAX) : '';

/** The kit finished writing this check: valid JSON (BOM stripped) carrying its end mark `complete: true` (windows-setup.ps1 writes
 *  it whole to check.json.tmp and moves it into place). Half a file, another shape or an older kit's unmarked file → false. */
export function kitCheckComplete(bytes: Uint8Array): boolean {
  try {
    const doc: unknown = JSON.parse(decodeKitLog(bytes).replace(/^\uFEFF/, ''));
    return isRecord(doc) && doc.complete === true;
  } catch { return false; }
}

/** check.json → the table and the blocked codes; null when it is not that JSON (broken, or nothing the screen can show). */
export function kitCheckRowIds(mode: 'native' | 'wsl' = 'wsl'): readonly KitCheckRowId[] {
  return mode === 'native' ? NATIVE_CHECK_ROWS : KIT_CHECK_ROWS;
}

export function readKitCheck(bytes: Uint8Array, mode: 'native' | 'wsl' = 'wsl'): KitEnvCheck | null {
  let doc: unknown;
  try { doc = JSON.parse(decodeKitLog(bytes).replace(/^﻿/, '')); } catch { return null; }
  if (!isRecord(doc) || doc.complete !== true || !isRecord(doc.rows)) return null;
  const rowsDoc = doc.rows;
  let present = 0;
  const rows = kitCheckRowIds(mode).map((id) => {
    const cell = listOf(rowsDoc[id]);
    if (!cell.length) return { id, status: 'UNKNOWN' as KitCheckStatus, text: '' };
    present += 1;
    const st = kitText(cell[0]).toUpperCase();
    const status: KitCheckStatus = st === 'OK' || st === 'FAIL' || st === 'SKIP' ? st : 'UNKNOWN';
    return { id, status, text: kitText(cell[1]) };
  });
  const blocked = [...new Set(listOf(doc.blocked).map((c) => kitText(c).toLowerCase()).filter((c) => /^[a-z][a-z0-9-]{0,39}$/.test(c)))];
  if (!present && !blocked.length) return null;
  const it = [...new Set(listOf(doc.it).map(kitText).filter(Boolean))].slice(0, KIT_IT_MAX);
  const checkedAt = typeof doc.checkedAt === 'string' && doc.checkedAt.trim() ? doc.checkedAt.trim().slice(0, 64) : null;
  return { checkedAt, rows, blocked, it };
}

/** The installed CLI's version from install.json (read inside WSL), or null. */
export function parseInstallJsonVersion(text: string): string | null {
  try {
    const v = (JSON.parse(text) as { version?: unknown }).version;
    return typeof v === 'string' && v.trim() ? v.trim() : null;
  } catch { return null; }
}

/** DESKTOP-WIN-RESUME-OPEN-APP: the restart question the kit shows (it stays ASCII · this file carries the app's words). */
export const RESTART_PROMPT_FILE = 'restart-prompt.txt';
/** The person's own RunOnce value (written by this app, not elevated — the elevated kit may run as another administrator). */
export const REOPEN_RUNONCE_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\RunOnce';
export const REOPEN_RUNONCE_VALUE = 'ElanousSetupResume';
const RESTART_PROMPT: Readonly<Record<'en' | 'ko', { reopens: string; manual: string }>> = {
  en: {
    reopens: 'Windows needs to restart to finish installing WSL. Save your work first. After you sign in, Elanous opens again and continues by itself. Restart in 60 seconds?',
    manual: 'Windows needs to restart to finish installing WSL. Save your work first. After you sign in, open Elanous from the desktop to continue. Restart in 60 seconds?',
  },
  ko: {
    reopens: 'WSL 설치를 마치려면 Windows 를 다시 시작해야 해요. 열린 작업을 먼저 저장하세요. 다시 로그인하면 Elanous 가 저절로 열려 이어서 진행해요. 60초 뒤에 다시 시작할까요?',
    manual: 'WSL 설치를 마치려면 Windows 를 다시 시작해야 해요. 열린 작업을 먼저 저장하세요. 다시 로그인한 뒤 바탕화면의 Elanous 를 열면 이어서 진행해요. 60초 뒤에 다시 시작할까요?',
  },
};
/** The restart question in the app's language — it promises «opens by itself» only when the reopen was registered. */
export function restartPromptFor(locale: string, reopens: boolean): string {
  const t = locale.toLowerCase().startsWith('ko') ? RESTART_PROMPT.ko : RESTART_PROMPT.en;
  return reopens ? t.reopens : t.manual;
}
/** `reg.exe` arguments that register / clear the one-time reopen (the quoted executable path is one REG_SZ value). */
export function reopenRegArgs(exe: string | null): string[] {
  return exe
    ? ['add', REOPEN_RUNONCE_KEY, '/v', REOPEN_RUNONCE_VALUE, '/t', 'REG_SZ', '/d', `"${exe}"`, '/f']
    : ['delete', REOPEN_RUNONCE_KEY, '/v', REOPEN_RUNONCE_VALUE, '/f'];
}

export interface WindowsHostDeps {
  policy: FirstRunPolicy;
  localAppData: string;
  /** This app's executable — registered once in the person's HKCU RunOnce before the kit runs (opens again after the restart). */
  appExe?: string;
  /** The app's locale (the restart question's language). */
  locale?: string;
  /** `reg.exe` with these arguments → did it succeed (seam; default runs reg.exe as this person, not elevated). */
  reg?: (args: readonly string[]) => Promise<boolean>;
  /** A line for the setup log (the reopen outcome). */
  log?: (line: string) => void;
  env?: NodeJS.ProcessEnv;
  wslExec?: WslExec;
  wslRegistration?: () => Promise<'empty' | 'nonempty' | 'unknown'>;
  lxssDirectory?: () => boolean | null;
  /** Is WSL itself on this PC (services and Store package; seam)? */
  wslPresence?: () => ReturnType<typeof measureWslPresence>;
  /** Is the kit's resume task running right now (after the WSL restart)? */
  resumeRunning?: () => Promise<boolean>;
  /** Is that task registered but not started yet (Windows starts it some seconds after the desktop shows)? */
  resumeWaiting?: () => Promise<boolean>;
  /** Start the kit (elevated through UAC, or as the person); resolves when that process ends. */
  launchKit?: (scriptPath: string, elevate: boolean) => Promise<{ code: number | null; declined: boolean }>;
  /** Run the native Windows CLI (for `doctor --onboarding --json`). */
  runNativeCli?: DoctorRun;
  sleep?: (ms: number) => Promise<void>;
  fetchImpl?: typeof fetch;
}

export function createWindowsHost(deps: WindowsHostDeps) {
  const env = deps.env ?? process.env;
  const exec = deps.wslExec ?? defaultWslExec;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const kitDir = join(deps.localAppData, 'Elanous', 'setup-kit');
  const logPath = join(kitDir, deps.policy.windowsKit.logFile);
  const checkPath = join(kitDir, KIT_CHECK_FILE);
  let distro: string | null = null;

  const probe = daemonProbePolicyPack.desktop_daemon_probe;
  const lxssDirectory = deps.lxssDirectory ?? (() => {
    if (!env.SystemRoot) return null;
    try {
      const entry = statSync(join(env.SystemRoot, ...probe.lxss_under_system_root));
      return entry.isDirectory() ? true : null;
    } catch (error) { return (error as NodeJS.ErrnoException).code === 'ENOENT' ? false : null; }
  });
  // OpenSubKey returns null for a missing key. Access failures must never count as zero registrations.
  const registration = deps.wslRegistration ?? (() => new Promise<'empty' | 'nonempty' | 'unknown'>(resolve => {
    const script = `$ErrorActionPreference='Stop'
      $key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey($env:ELN_LXSS_KEY)
      if ($null -eq $key -or $key.SubKeyCount -eq 0) { 'empty' } else { 'nonempty' }`;
    spawnWindowsPowerShell((file, args, childEnv) => execFile(file, args, {
      env: childEnv,
      windowsHide: true, timeout: Math.max(1, probe.nexus_show_timeout_ms),
    }, (error, stdout) => resolve(!error && stdout.trim() === 'empty' ? 'empty'
      : !error && stdout.trim() === 'nonempty' ? 'nonempty' : 'unknown')),
    ['-NoProfile', '-NonInteractive', '-Command', script],
    { ...env, ELN_LXSS_KEY: probe.wsl_registry_key.slice('HKEY_CURRENT_USER\\'.length) }, 'powershell.exe');
  }));

  type DistroLookup = { kind: 'present'; name: string } | { kind: 'absent'; name?: never } | { kind: 'unknown'; name?: never };
  const findDistro = async (): Promise<DistroLookup> => {
    if (distro) return { kind: 'present', name: distro };
    const list = await exec(['-l', '-v'], 10_000).catch(() => undefined);
    // createWslExec reserves null for ENOENT and maps timeouts/signals to a nonzero exit.
    if (list && !list.executionFailed && list.code === null) return { kind: 'absent' };
    // Windows 11 keeps System32\lxss and the wsl.exe stub (exit 1) on a PC without WSL, so the checks below read «unknown» there and
    // a declined approval left the Windows service stopped (measured 12-23). Without WSL's services there is no distro.
    if (list?.code !== 0 && await (deps.wslPresence ?? (() => measureWslPresence({ env })))().catch(() => 'unknown') === 'missing') return { kind: 'absent' };
    if (!list || list.executionFailed) return { kind: 'unknown' };
    if (list.code !== 0) {
      try {
        if (lxssDirectory() === false && await registration() === 'empty') return { kind: 'absent' };
      } catch { /* Unreadable feature state cannot prove absence. */ }
      return { kind: 'unknown' };
    }
    const parsed = parseWslList(list.stdout);
    distro = pickWslDistro(parsed.distros)?.name ?? null;
    if (distro) return { kind: 'present', name: distro };
    // A rejected row or ambiguous selection cannot establish that the list was empty.
    return { kind: parsed.empty ? 'absent' : 'unknown' };
  };

  // The task's State enum, not `schtasks` text: schtasks prints the status in the Windows language («실행 중» on a Korean
  // Windows — measured 12-03 on the Azure VM, where the app started a second kit beside the resumed one).
  const taskState = `(Get-ScheduledTask -TaskName '${deps.policy.windowsKit.resumeTask}' -ErrorAction SilentlyContinue).State`;
  const askTask = (parse: (stdout: string) => boolean) => () => new Promise<boolean>((resolve) => {
    // WIN-POLICY-PATH-BAKED: a PowerShell that cannot even be resolved is «no resumed kit», like a failed query — never a
    // rejected detect (12-17: the throw here left the first run on «Checking this computer…» for good).
    try {
      spawnWindowsPowerShell((file, args, env) => execFile(file, args, { env, windowsHide: true, timeout: 15_000 }, (error, stdout) => { // 출처: #42315 — Get-ScheduledTask answers in ~1-2 s; 15 s for a loaded PC
        resolve(!error && parse(String(stdout)));
      }), ['-NoProfile', '-NonInteractive', '-Command', taskState], env, 'powershell.exe');
    } catch (error) {
      console.log(`[desktop] first-run: resume task check failed: ${error instanceof Error ? error.message : String(error)}`);
      resolve(false);
    }
  });
  const resumeRunning = deps.resumeRunning ?? askTask(parseTaskRunning);

  const launchKit = deps.launchKit ?? (async (scriptPath: string, elevate: boolean) => {
    const admin = elevate ? await launchAdminKit(scriptPath) : undefined;
    if (admin?.route === 'scheduled-task') return { code: admin.code, declined: false };
    const [file, args] = admin?.command ?? windowsKitCommand(scriptPath, false);
    return new Promise<{ code: number | null; declined: boolean }>((resolve) => {
      let out = '';
      const child = spawnWindowsPowerShell((cmd, argv, env) => spawn(cmd, argv, { env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }), args, env, file);
      child.stdout?.on('data', (d: Buffer) => { out += d.toString('utf8'); });
      child.once('error', () => resolve({ code: null, declined: false }));
      child.once('close', (code) => resolve({ code, declined: /UAC-DECLINED/.test(out) || code === 1223 }));
    });
  });

  // The app's release, copied beside the kit (a fixed path that survives an app update and the WSL restart); no package →
  // no file, so the kit falls back to the latest public release.
  const stageCli = (pkg: KitCliPackage | undefined): void => {
    const sourceFile = join(kitDir, CLI_SOURCE_FILE);
    rmSync(sourceFile, { force: true });
    if (!pkg) return;
    const dir = join(kitDir, 'cli');
    mkdirSync(dir, { recursive: true });
    const staged = { version: pkg.version, installer: join(dir, 'install.sh'), tarball: join(dir, 'elanous.tgz') };
    copyFileSync(pkg.installer, staged.installer);
    copyFileSync(pkg.tarball, staged.tarball);
    const text = cliSourceText(staged);
    // ps1-encoding: not-ps1 CLI source descriptor
    if (text) writeFileSync(sourceFile, text);
  };

  // After the WSL restart: Elanous opens again by itself (the person's RunOnce, written here — not by the elevated kit, which may run
  // as another administrator) and the restart question says so; when it could not be registered, the question says «open Elanous».
  const reg = deps.reg ?? ((args: readonly string[]) => new Promise<boolean>((resolve) => {
    execFile('reg.exe', [...args], { windowsHide: true, timeout: 15_000 }, (error) => resolve(!error)); // 출처: #42315 — the same ceiling as the task-state query above (a loaded PC)
  }));
  /** A reopen that could not be cleared (Elanous may open once at the next sign-in) — said in the step's own words, not only the log. */
  let reopenLeft = false;
  const LEFT_NOTE = ' Elanous may open once by itself at your next sign-in — that is expected.';
  /** Only a pending WSL restart keeps the one-time reopen: a declined prompt, a failed or finished kit clears it (no surprise launch). */
  const dropReopen = async (registered: boolean): Promise<boolean> => {
    if (!registered) return true;
    const cleared = await reg(reopenRegArgs(null)) || await reg(reopenRegArgs(null)); // one retry
    deps.log?.(cleared ? '[setup] no restart pending — the one-time reopen was cleared'
      : '[setup] no restart pending, but the one-time reopen could not be cleared — Elanous may open once at the next sign-in');
    return cleared;
  };
  const stageResume = async (): Promise<boolean> => {
    let reopens = false;
    if (deps.appExe && !/["\r\n]/.test(deps.appExe)) reopens = await reg(reopenRegArgs(deps.appExe));
    try {
      // ps1-encoding: not-ps1 restart prompt text
      writeFileSync(join(kitDir, RESTART_PROMPT_FILE), `${restartPromptFor(deps.locale ?? Intl.DateTimeFormat().resolvedOptions().locale, reopens)}\n`, 'utf8');
    } catch (error) {
      // No question file: the kit asks in English and promises nothing — undo the reopen rather than leave it unexplained.
      const left = reopens && !(await dropReopen(true));
      deps.log?.(`[setup] restart question not staged: ${error instanceof Error ? error.message : String(error)}`);
      reopenLeft = left;
      return false;
    }
    deps.log?.(reopens ? '[setup] reopens after the restart (RunOnce)' : '[setup] could not register the reopen after the restart — the restart question asks the person to open Elanous');
    return reopens;
  };

  // PowerShell 5.1 writes the kit log in the Windows ANSI code page (Korean = CP949), not UTF-8 (12-03 Azure ko VM).
  const readLogBytes = (): Buffer => { try { return readFileSync(logPath); } catch { return Buffer.alloc(0); } };
  const checkBytes = (): Buffer => { try { return readFileSync(checkPath); } catch { return Buffer.alloc(0); } };
  const checkPending = () => existsSync(`${checkPath}.tmp`);

  // The CLI inside WSL (install.json under install.sh's default prefix) — an older one is raised to the app's release.
  const installedVersion = async (d: string | undefined): Promise<string | null> => {
    const name = d ?? (await findDistro()).name;
    if (!name) return null;
    const r = await exec(['-d', name, '--exec', 'bash', '-lc', 'cat "${XDG_DATA_HOME:-$HOME/.local/share}/elanous/install.json"'], 10_000);
    return r.code === 0 ? parseInstallJsonVersion(decodeWslOutput(r.stdout)) : null;
  };

  return {
    async detect(): Promise<Detected> {
      const connection = await connectDaemon({ wakePolls: 5 });
      const detected = windowsState(connection, await resumeRunning());
      if (connection.kind === 'up') {
        const cliVersion = await installedVersion(connection.distro);
        const h = await this.health();
        if (h.up && h.setupMode) return { ...detected, state: 'needs-brain', cliVersion };
        return { ...detected, cliVersion };
      }
      return detected;
    },

    async health(): Promise<HealthAnswer> {
      const connection = await connectDaemon({ wakePolls: 3 });
      if (connection.kind !== 'up') return { up: false, reason: connection.kind };
      if (connection.distro) distro = connection.distro;
      try {
        const r = await (deps.fetchImpl ?? fetch)(`${connection.baseUrl}/v1/health`, { signal: AbortSignal.timeout(3_000) });
        const body = await r.json() as { setupMode?: unknown };
        return { up: true, baseUrl: connection.baseUrl, setupMode: body.setupMode === true };
      } catch (error) {
        return { up: false, reason: error instanceof Error ? error.message : String(error) };
      }
    },

    resolveBin(): string | null { return 'wsl'; },

    async runKit(run: KitRun): Promise<KitResult> {
      mkdirSync(kitDir, { recursive: true });
      const startBytes = readLogBytes();
      const start = decodeKitLog(startBytes, deps.locale);
      // Following a resumed kit: judge from its own run (its header line), which may have started — or ended — before the app opened.
      let before = run.mode === 'attach' ? Math.max(0, start.lastIndexOf('Elanous lab setup')) : start.length;
      let seen = before;
      let previous = startBytes;
      const follow = () => {
        const bytes = readLogBytes();
        const text = decodeKitLog(bytes, deps.locale);
        // Compare bytes: decoding an incomplete multibyte character can change after an append.
        if (bytes.length < previous.length || !bytes.subarray(0, previous.length).equals(previous)) { before = 0; seen = 0; }
        previous = bytes;
        for (const line of text.slice(seen).split(/\r?\n/)) if (line.trim()) run.onLine(line);
        seen = text.length;
        const currentRun = text.slice(before);
        const state = readKitLog(deps.policy, currentRun, deps.locale);
        if (state.percent) run.onProgress(state.percent, state.activity);
        return { ...state, text: currentRun };
      };
      const deadline = Date.now() + deps.policy.windowsKit.timeoutMs;
      const resumedCheck = deps.policy.windowsKit.resumedCheckMatch;
      const resumeCompleted = (text: string) =>
        text.split(/\r?\n/).some((line) => resumedCheck?.test(kitLogMessage(line)));
      let launchSucceeded = true;
      let followedCheck: Buffer | undefined;
      let stillRunning = false;
      let reopens = false;
      if (run.mode === 'attach') {
        // The stop line can precede both Invoke-Check and its first log line. Only the kit deadline bounds that wait.
        const checkBefore = checkBytes();
        while ((stillRunning = await resumeRunning())) {
          // A task already finished when we first attach may have published its answer before the app opened.
          followedCheck = checkBefore;
          const state = follow();
          if (state.failed) {
            const bytes = checkBytes();
            if (!checkPending() && !bytes.equals(checkBefore) && kitCheckComplete(bytes)) break;
          } else if (state.done && resumeCompleted(state.text)) break;
          const remaining = deadline - Date.now();
          if (remaining <= 0) {
            return { ok: false, restartPending: false, manualRetry: true, checkIssue: 'timeout',
              detail: `Windows setup timeout: the resumed kit is still running.${reopenLeft ? LEFT_NOTE : ''}` };
          }
          await sleep(Math.min(deps.policy.windowsKit.pollMs, remaining));
        }
      } else {
        const scriptPath = join(kitDir, 'windows-setup.ps1');
        writePs1File(scriptPath, kitScript);
        stageCli(run.cliPackage);
        // a new run writes its own check: an older one must not stand in for it (a resumed run keeps the file it is writing)
        rmSync(checkPath, { force: true });
        reopenLeft = false;
        reopens = await stageResume();
        let finished = false;
        const launched = launchKit(scriptPath, run.mode === 'elevate').then((r) => { finished = true; return r; });
        while (!finished && Date.now() < deadline) { follow(); await sleep(deps.policy.windowsKit.pollMs); }
        const outcome = await launched;
        if (outcome.declined) {
          if (!(await dropReopen(reopens))) reopenLeft = true;
          return { ok: false, restartPending: false, declined: true, detail: `Windows did not get permission to install WSL (the administrator prompt was declined). Press Fix to ask again.${reopenLeft ? LEFT_NOTE : ''}` };
        }
        launchSucceeded = outcome.code === 0;
      }
      const state = follow();
      if (run.mode !== 'attach' && launchSucceeded && !state.failed && state.restart) {
        return { ok: false, restartPending: true, reopens, detail: reopens
          ? 'Windows needs to restart to finish WSL. After you sign in, Elanous opens again and continues setup.'
          : 'Windows needs to restart to finish WSL. After you sign in, open Elanous from the desktop to continue setup.' };
      }
      if (!(await dropReopen(reopens))) reopenLeft = true;
      const bytes = checkBytes();
      const pending = checkPending();
      // Recheck the final bytes even if the stop and task exit happened between polls.
      const stopped = !!state.failed && followedCheck !== undefined;
      const fresh = !pending && followedCheck !== undefined && !bytes.equals(followedCheck) && kitCheckComplete(bytes);
      const checkUsable = fresh || (!stillRunning && !stopped);
      const envCheck = checkUsable && !pending ? readKitCheck(bytes) : null;
      const incomplete = pending || (stopped && !stillRunning && !fresh && existsSync(checkPath))
        || (!envCheck && existsSync(checkPath) && (checkUsable || !kitCheckComplete(bytes)));
      const missing = followedCheck !== undefined && !stillRunning && !envCheck && !resumeCompleted(state.text);
      if (missing || incomplete) {
        const checkIssue = incomplete ? 'incomplete' : 'missing';
        const reason = state.failed ?? 'The Windows setup kit did not finish its checks.';
        return { ok: false, restartPending: false, manualRetry: true, checkIssue,
          detail: `${reason}${reopenLeft ? LEFT_NOTE : ''}` };
      }
      const check = envCheck ? { envCheck } : {};
      if (state.failed) return { ok: false, restartPending: false, detail: `${state.failed}${reopenLeft ? LEFT_NOTE : ''}`, ...check };
      if (run.mode === 'attach' && !resumeCompleted(state.text)) {
        return { ok: false, restartPending: false, detail: 'The Windows setup kit did not finish its checks after restarting.', ...check };
      }
      if (!launchSucceeded || !state.done) {
        const last = kitLogMessage(state.text.trimEnd().split(/\r?\n/).at(-1) ?? '');
        return { ok: false, restartPending: false, detail: `${last || (launchSucceeded ? 'The Windows setup kit did not write a log.' : 'The Windows setup kit exited unsuccessfully and did not write a log.')}${reopenLeft ? LEFT_NOTE : ''}`, ...check };
      }
      distro = null;
      return { ok: true, restartPending: false, ...check, ...(reopenLeft ? { detail: LEFT_NOTE.trim() } : {}) };
    },

    /** eln inside WSL; Windows env keys are visible to it through WSLENV (for `secret shell-keys`). */
    async runCli(args: readonly string[], opts: { timeoutMs: number; onLine?: (line: string) => void; input?: string }): Promise<RunResult> {
      const d = (await findDistro()).name;
      if (!d) return { code: null, stdout: '' };
      return runWsl(['-d', d, '--exec', 'bash', '-lc', elnLine(args)], opts, env);
    },

    async runDaemonHost(command: string, args: readonly string[], opts: { timeoutMs: number; onLine?: (line: string) => void }): Promise<RunResult & { noDistro?: boolean; distroUnknown?: boolean }> {
      const lookup = await findDistro();
      if (lookup.kind === 'absent') return { code: null, stdout: '', noDistro: true };
      if (lookup.kind === 'unknown') return { code: null, stdout: '', distroUnknown: true };
      const d = lookup.name;
      return runWsl(['-d', d, '--exec', 'bash', '-lc', [command, ...args].map(shQuote).join(' ')], opts, env);
    },

    spawnSignIn(_bin: string, args: readonly string[], onLine: (line: string) => void, timeoutMs: number): SignInProcess {
      const child = spawn('wsl.exe', ['-d', distro ?? 'Ubuntu', '--exec', 'bash', '-lc', elnLine(args)], {
        windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], env: { ...env, WSL_UTF8: '1' },
      });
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

    /** Setup finished: the one-time reopen is no longer needed (a PC that never restarted keeps no RunOnce value). */
    async clearReopen(): Promise<void> { await reg(reopenRegArgs(null)); },

    resumeWaiting: deps.resumeWaiting ?? (deps.resumeRunning ? async () => false : askTask(parseTaskWaiting)),

    kitLogAge(): number | null { try { return Date.now() - statSync(logPath).mtimeMs; } catch { return null; } },

    /** Run `eln doctor --onboarding --json` on Windows native and inside WSL (when available) to build the progress table. */
    async onboardingDoctor(nativeRun: DoctorRun | undefined = deps.runNativeCli): Promise<OnboardingDoctorTable> {
      const wslRun: DoctorRun = (args) => this.runCli(args, { timeoutMs: deps.policy.windowsKit.timeoutMs });
      const [nativeReport, wslReport] = await Promise.all([
        nativeRun ? runOnboardingDoctor(nativeRun, 'native') : Promise.resolve(null),
        runOnboardingDoctor(wslRun, 'wsl'),
      ]);
      return buildOnboardingDoctorTable(nativeReport, wslReport, { wslAvailable: wslReport !== null });
    },

    /** Fix failing onboarding doctor checks on the chosen side (`native` or `wsl`) and return the refreshed table. */
    async fixOnboardingDoctor(
      side: 'native' | 'wsl',
      _rowId?: string,
      nativeRun: DoctorRun | undefined = deps.runNativeCli,
    ): Promise<OnboardingDoctorTable> {
      if (side === 'native') {
        if (nativeRun) await fixOnboardingDoctorReport(nativeRun, 'native');
      } else {
        const lookup = await findDistro();
        if (lookup.kind === 'present') {
          await fixOnboardingDoctorReport((args) => this.runCli(args, { timeoutMs: deps.policy.windowsKit.timeoutMs }), 'wsl');
        } else if (nativeRun) {
          await fixOnboardingDoctorReport(nativeRun, 'native');
        }
      }
      return this.onboardingDoctor(nativeRun);
    },
  };
}

function runWsl(args: string[], opts: { timeoutMs: number; onLine?: (line: string) => void; input?: string }, env: NodeJS.ProcessEnv): Promise<RunResult> {
  return new Promise((resolve) => {
    const names = keyLikeEnvNames(env);
    const child = spawn('wsl.exe', args, { windowsHide: true, stdio: [opts.input !== undefined ? 'pipe' : 'ignore', 'pipe', 'pipe'], env: { ...env, WSL_UTF8: '1', WSLENV: wslEnvFor(names, env.WSLENV ?? '') } });
    // stdin carries a member session or a recovery key into the CLI inside WSL (never argv).
    if (opts.input !== undefined) { child.stdin?.on('error', () => undefined); child.stdin?.end(opts.input); }
    let stdout = '';
    const timer = setTimeout(() => child.kill(), opts.timeoutMs);
    child.stdout?.on('data', (d: Buffer) => { stdout += decodeWslOutput(d); });
    for (const stream of [child.stdout, child.stderr]) if (stream && opts.onLine) createInterface({ input: stream }).on('line', (l) => opts.onLine!(l));
    child.once('error', () => { clearTimeout(timer); resolve({ code: null, stdout }); });
    child.once('close', (code) => { clearTimeout(timer); resolve({ code, stdout }); });
  });
}
