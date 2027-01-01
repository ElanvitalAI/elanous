import { windowsDoctorProbe, windowsDoctorPolicy, windowsDoctorText, windowsRgInstalled, windowsRgLinkPresent, windowsRgPackagePresent } from './doctor-onboarding.js';
import { usesPosixModes } from '../platform/private-mode.js';
import { detectLocale } from '../expression/locale.js';
import { readPs1Profile, writePs1File } from '../platform/win-ps1-write.js';
import { nativeBuildEnv, nativeBuildShimDir } from '../native/native-build-env.js';
import { debug } from '../debug/log.js';
import { refuseRealUserService } from '../instance/real-user-service.js';
import type { GitInstallPlan } from './git-install-plan.js';
import { createInterface } from 'node:readline/promises';
import { getElanousConfigDir } from '../elanous-config-dir.js';
import { fixPrivateFiles, scanPrivateFiles } from './doctor-private-files.js';
import { freezeVenvBeforeReplace, windowsPython, type WindowsPythonRun } from '../platform/windows-uv.js';
import { checkPythonEnv, runPythonSetup } from './python-cli.js';
import { remediesFor, toolInstallLine } from './doctor-distro.js';
import { installManagedPython, installStaticTool, linuxArch, staticToolBinDir, STATIC_TOOLS, type StaticToolName } from './doctor-static-tools.js';
import { declaredPythonVersion, elanousVenvDir, PYTHON_MIN_SUPPORTED } from '../python/resolve-python.js';
import { ensureWinUserGit, type WinUserGitDeps } from '../platform/win-user-git.js';
import { randomUUID } from 'node:crypto';
import { appendFileSync, chmodSync, closeSync, constants, existsSync, fchmodSync, fstatSync, lstatSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync, writeSync } from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, posix, resolve, win32 } from 'node:path';
import { checkInstallPath, checkReadiness, compareToolVersions, ghVersionAtLeast, serviceSecretEntries, SERVICE_VERSION_FOLDER, type ReadinessDeps, type ReadinessItem } from './doctor-readiness.js';
import { psQuote, psQuoteAscii } from '../platform/ps-quote.js';
import { isUsableExternalWinNode, relativeWinPathEntries, verifyWinNodePaths, detectWinNativeNode, installWinNativeNode, loadWinNativeNodePolicy, winNativeNodeArch, winNativeNodeInstallDir, type WinNodeInstallDeps } from '../platform/win-node-install.js';

export interface GitInstallResult {
  ran: boolean;
  ok: boolean;
  detail: string;
  permissionDenied?: boolean;
}

function isSudoPermissionDenied(stderr: string): boolean {
  return /sudo:\s*(?:a password is required|a terminal is required|.*not allowed to execute)|not in the sudoers file/i.test(stderr);
}

/** Installation is never attempted without an explicit yes or an affirmative TTY answer. */
export async function applyGitInstall(plan: GitInstallPlan, deps: {
  yes?: boolean;
  interactive?: boolean;
  confirm?: (display: string) => Promise<boolean>;
  run?: (command: string, args: readonly string[]) => { status: number | null; stderr?: string };
  env?: NodeJS.ProcessEnv;
  writeStderr?: (chunk: string) => boolean | void;
  platform?: NodeJS.Platform;
  json?: boolean;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  fetchArchive?: (url: string) => Promise<Response>;
  winGit?: Partial<WinUserGitDeps>;
  waitForGitMs?: number;
  pollMs?: number;
} = {}): Promise<GitInstallResult> {
  const run = deps.run ?? ((command: string, args: readonly string[]) => {
    const result = spawnSync(command, [...args], { env: deps.env, stdio: ['inherit', deps.json ? process.stderr : process.stdout, process.stderr], timeout: 1_800_000 });
    return { status: result.status };
  });
  const confirm = deps.confirm ?? (async (display: string) => {
    const prompt = createInterface({ input: process.stdin, output: deps.json ? process.stderr : process.stdout });
    try { return /^(y|yes)$/i.test((await prompt.question(`${display} 실행할까요? [y/N] `)).trim()); }
    catch { return false; }
    finally { prompt.close(); }
  });
  let agreed = deps.yes === true;
  if (!agreed && deps.interactive === true && plan.command !== null) {
    try { agreed = await confirm(plan.display); } catch { agreed = false; }
  }
  let ran = false;
  let ok = false;
  let permissionDenied = false;
  let detail = plan.command === null ? plan.display : '설치하지 않음 — --fix --yes 또는 대화형 동의가 필요합니다.';
  const runInstallCommand = async (command: string, args: readonly string[]) => {
    const result: { status: number | null; stderr?: string } = deps.run || command !== 'sudo'
      ? run(command, args)
      : await new Promise<{ status: number | null; stderr: string }>((resolve) => {
        const child = spawn(command, [...args], { env: deps.env, stdio: ['inherit', deps.json ? process.stderr : process.stdout, 'pipe'] });
        let stderrTail = '';
        let settled = false;
        let killTimer: ReturnType<typeof setTimeout> | undefined;
        const timeout = setTimeout(() => {
          child.kill('SIGTERM');
          killTimer = setTimeout(() => child.kill('SIGKILL'), 5_000);
        }, 1_800_000);
        const finish = (status: number | null, stderr: string) => {
          if (settled) return;
          settled = true;
          clearTimeout(timeout);
          if (killTimer) clearTimeout(killTimer);
          resolve({ status, stderr });
        };
        child.stderr?.on('data', (chunk: Buffer | string) => {
          const text = chunk.toString();
          stderrTail = (stderrTail + text).slice(-8_192);
          const writeStderr = deps.writeStderr ?? ((value: string) => process.stderr.write(value));
          if (writeStderr(text) === false) {
            child.stderr?.pause();
            process.stderr.once('drain', () => child.stderr?.resume());
          }
        });
        child.on('error', (error) => {
          const message = error.message;
          (deps.writeStderr ?? ((value) => process.stderr.write(value)))(message);
          finish(null, `${stderrTail}\n${message}`);
        });
        child.on('close', (status) => finish(status, stderrTail));
      });
    if (command === 'sudo' && result.status !== 0 && isSudoPermissionDenied(result.stderr ?? '')) permissionDenied = true;
    return result;
  };
  if (agreed && plan.command && plan.minGit) {
    const result = await installMinGit(plan.command, run, deps).catch(() => ({
      ran: true, ok: false, detail: 'MinGit download or installation failed',
    }));
    debug.log('doctor.fix', 'git-install', { platform: 'win32', command: plan.command, ...result });
    return result;
  }
  if (agreed && plan.command) {
    ran = true;
    try {
      let preOk = true;
      for (const pre of plan.preCommands ?? []) {
        if ((await runInstallCommand(pre[0]!, pre.slice(1))).status !== 0) { preOk = false; break; }
      }
      const installed = preOk ? await runInstallCommand(plan.command[0]!, plan.command.slice(1)) : { status: 1 };
      if (installed.status === 0) {
        ok = smokeCheck('git', 'git', run);
        // xcode-select returns as soon as Apple's installer window opens — wait for git to appear.
        if (!ok && plan.waitForGit) {
          const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
          const deadline = (deps.now ?? Date.now)() + (deps.waitForGitMs ?? 15 * 60_000);
          while (!ok && (deps.now ?? Date.now)() < deadline) {
            await sleep(deps.pollMs ?? 10_000);
            ok = smokeCheck('git', 'git', run);
          }
        }
      }
      detail = ok ? 'git init 재확인 성공' : 'git 설치 또는 git init 재확인 실패';
    } catch {
      detail = 'git 설치 또는 git init 재확인 실패';
    }
  }
  debug.log('doctor.fix', 'git-install', { platform: deps.platform ?? process.platform, command: plan.command, ran, ok });
  return { ran, ok, detail, ...(permissionDenied ? { permissionDenied: true } : {}) };
}

async function installMinGit(
  command: string[],
  run: (command: string, args: readonly string[]) => { status: number | null },
  deps: { env?: NodeJS.ProcessEnv; fetchArchive?: (url: string) => Promise<Response>; winGit?: Partial<WinUserGitDeps> },
): Promise<GitInstallResult> {
  const env = deps.env ?? process.env;
  const system = env.SystemRoot ?? env.SYSTEMROOT;
  if (!system || !win32.isAbsolute(system)) return { ran: true, ok: false, detail: 'Missing Windows profile or system directory' };
  // DOCTOR-GIT-AUTO-INSTALL: user scope only (UAC 0) — the bundled MinGit offline, else the pinned archive with one retry.
  const result = await ensureWinUserGit({
    env,
    smoke: exe => smokeCheck('git', exe, run),
    extract: (archive, into) => run(win32.join(system, 'System32', command[0]!), [...command.slice(1), archive, '-C', into]).status === 0,
    ...(deps.fetchArchive ? { fetchArchive: deps.fetchArchive } : {}),
    ...deps.winGit,
  });
  return { ran: true, ok: result.ok, detail: result.ok ? `${result.detail} · git init verified` : result.detail };
}

export interface DoctorFixDeps {
  env?: NodeJS.ProcessEnv;
  home?: string;
  cacheDir?: string;
  configDir?: string;
  readiness?: ReadinessDeps;
  readdir?: (path: string) => string[];
  exists?: (path: string) => boolean;
  readFile?: (path: string) => string;
  writeFile?: (path: string, text: string, mode?: number) => void;
  appendFile?: (path: string, text: string) => void;
  mkdir?: (path: string) => void;
  lstat?: (path: string) => { mode: number; uid?: number; isDirectory?: () => boolean; isFile: () => boolean; isSymbolicLink: () => boolean };
  chmod?: (path: string, mode: number) => void;
  rename?: (from: string, to: string) => void;
  remove?: (path: string) => void;
  temporaryPath?: (backup: string) => string;
  /** Populate an existing empty regular cache without following links. */
  fillEmptyCache?: (path: string, value: string) => boolean;
  /** 키 캐시에서 다룰 파일 이름(소문자 env 이름) — 기본 = `.env.example` 의 자격 이름. 못 얻으면 권한을 하나도 안 바꾼다. */
  keyNames?: readonly string[];
  /** 심볼릭 링크를 끝까지 푼 경로(판 폴더 해석 · 시험 주입). */
  realpath?: (path: string) => string;
  /** 명령 실행(node-pty 재빌드 · 시험 주입). */
  runCommand?: (command: string, args: readonly string[], opts: { cwd: string; env: NodeJS.ProcessEnv }) => { status: number | null; stderr: string };
  /** 재빌드 뒤 확인 — 그 판 폴더에서 `require('node-pty')` 가 되나(시험 주입). */
  verifyNodePty?: (packageDir: string) => boolean;
  /** 네이티브 빌드 심 폴더(시험 주입 · 기본 = 임시 폴더에 node→bun · node-gyp→최신). */
  shimDir?: () => string;
  /** 폴더 통째 삭제(재빌드 전 node-pty 지우기 · 시험 주입). */
  removeTree?: (path: string) => void;
  /** elanous venv 셋업(`elanous python setup --yes` 와 같은 함수 · 시험 주입) — 반환 = exit code. */
  pythonSetup?: () => number;
  /** 셋업 뒤 다시 잰 python-env 상태(시험 주입). */
  recheckPythonEnv?: () => 'ok' | 'fixable' | 'manual';
  /** node 식 아키(`process.arch`) — 시험 주입. */
  arch?: string;
  /** 정적 도구 설치(시험 주입 · 기본 = doctor-static-tools). */
  installStaticTool?: (name: StaticToolName, dest: string) => { ok: boolean; detail: string };
  setupTools?: boolean;
  /** 설치 뒤 실제 도구 동작 확인(시험 주입). */
  smokeCheck?: (name: StaticToolName, dest: string) => boolean;
  /** 관리형 파이썬 설치(시험 주입). */
  runWindowsPython?: WindowsPythonRun;
  installManagedPython?: (minor: string) => { python: string | null; detail: string };
  /** Windows 네이티브 Node.js 설치 어댑터 seam(시험 주입). */
  winNode?: WinNodeInstallDeps;
}

export interface DoctorFixItem {
  id: 'private-files' | 'install-path' | 'key-cache-permissions' | 'bun-tmpdir' | 'service-file' | 'service-secrets' | 'node-pty-rebuild' | 'python-env' | 'static-tools' | 'python-managed' | 'rg' | 'win-node';
  path: string;
  action: string;
  status: 'fixable' | 'skipped' | 'warn' | 'failed';
  reason?: string;
}

export interface DoctorFixPlan {
  items: DoctorFixItem[];
  manual: ReadinessItem[];
  guidance?: { id: string; tier: 'optional' | 'required'; status: 'info'; evidence: string; guide?: string }[];
}
export interface DoctorFixResult {
  items: (DoctorFixItem & { result: 'fixed' | 'skipped' | 'failed'; recheckInNewShell?: boolean })[];
  exitCode: number;
}

type IO = { platform: NodeJS.Platform; nativeProfile: boolean } & Required<Omit<DoctorFixDeps, 'configDir' | 'readiness' | 'keyNames' | 'realpath' | 'runCommand' | 'verifyNodePty' | 'pythonSetup' | 'recheckPythonEnv' | 'shimDir' | 'removeTree' | 'arch' | 'installStaticTool' | 'setupTools' | 'smokeCheck' | 'runWindowsPython' | 'installManagedPython' | 'winNode'>> & { readiness: ReadinessDeps; keyNames: readonly string[] | undefined };
const cachePath = Symbol('cachePath');
type InternalFixItem = DoctorFixItem & { [cachePath]?: string };
const START = '# >>> elanous installer PATH >>>';
const END = '# <<< elanous installer PATH <<<';

function io(deps: DoctorFixDeps): IO {
  return {
    platform: deps.readiness?.platform ?? process.platform,
    nativeProfile: deps.readiness?.platform === 'win32' && !deps.readFile,
    env: deps.env ?? process.env,
    home: deps.home ?? homedir(),
    cacheDir: deps.cacheDir ?? ((deps.env ?? process.env).ELANOUS_KEY_CACHE_DIR?.trim() || join(deps.home ?? homedir(), '.cache')),
    readdir: deps.readdir ?? ((path) => readdirSync(path)),
    readiness: deps.readiness ?? {},
    exists: deps.exists ?? existsSync,
    readFile: deps.readFile ?? ((path) => readFileSync(path, 'utf8')),
    // ps1-encoding: not-ps1 backup, cache and service text adapter
    writeFile: deps.writeFile ?? ((path, text, mode) => writeFileSync(path, text, mode === undefined ? undefined : { mode, flag: 'wx' })),
    // ps1-encoding: not-ps1 POSIX shell profile append adapter
    appendFile: deps.appendFile ?? ((path, text) => appendFileSync(path, text)),
    mkdir: deps.mkdir ?? ((path) => mkdirSync(path, { recursive: true })),
    lstat: deps.lstat ?? lstatSync,
    chmod: deps.chmod ?? chmodSync,
    rename: deps.rename ?? renameSync,
    remove: deps.remove ?? ((path) => rmSync(path, { force: true })),
    temporaryPath: deps.temporaryPath ?? ((backup) => `${backup}.${randomUUID()}.tmp`),
    fillEmptyCache: deps.fillEmptyCache ?? (deps.readFile ? ((path, value) => {
      if (deps.readFile!(path) !== '') return false;
      (deps.chmod ?? chmodSync)(path, 0o600);
      // ps1-encoding: not-ps1 empty cache entry
      (deps.appendFile ?? ((file, text) => appendFileSync(file, text)))(path, `${value}\n`);
      return true;
    }) : fillEmptyCache),
    keyNames: deps.keyNames ?? defaultKeyNames(),
  };
}

function startupFile(fs: IO): string {
  if (fs.readiness.platform === 'win32') return fs.env.ELANOUS_POWERSHELL_PROFILE || win32.join(fs.env.USERPROFILE || fs.home, 'Documents', 'WindowsPowerShell', 'Microsoft.PowerShell_profile.ps1');
  if (fs.env.ELANOUS_SHELL_STARTUP) return fs.env.ELANOUS_SHELL_STARTUP;
  // zsh reads .zshenv for non-interactive SSH commands; .zshrc is interactive-only.
  // Keep the normal interactive repair target unchanged, and leave bash's SSH-aware .bashrc path alone.
  const isSsh = Boolean(fs.env.SSH_CONNECTION || fs.env.SSH_CLIENT || fs.env.SSH_TTY);
  const isZsh = fs.env.SHELL?.endsWith('/zsh') ?? false;
  if (isSsh && isZsh) return join(fs.env.ZDOTDIR || fs.home, '.zshenv');
  return join(fs.home, isZsh ? '.zshrc' : '.bashrc');
}

function pathBlock(prefix: string, platform?: NodeJS.Platform, asciiOnly = false): string {
  if (platform === 'win32') {
    const bin = win32.join(prefix, 'bin');
    // ANSI and UTF-8 share ASCII. Emit UTF-16 code units for a non-ASCII path.
    return `${START}\n$env:PATH = ${asciiOnly ? psQuoteAscii(bin) : psQuote(bin)} + [IO.Path]::PathSeparator + $env:PATH\n${END}`;
  }
  // scripts/install.sh shell_quote uses the POSIX single-quote escape sequence.
  const quoted = `'${join(prefix, 'bin').replace(/'/g, `'"'"'`)}'`;
  return `${START}\nexport PATH=${quoted}:"$PATH"\n${END}`;
}

const TMPDIR_START = '# >>> elanous doctor TMPDIR >>>';
const TMPDIR_END = '# <<< elanous doctor TMPDIR <<<';
/** 로드맵 8번 F4 — 리눅스에서 TMPDIR 를 bun 캐시와 같은 파일시스템(~/tmp-bun)으로(EXDEV · oven-sh/bun#38079). */
const TMPDIR_BLOCK = `${TMPDIR_START}\nmkdir -p "$HOME/tmp-bun" && export TMPDIR="$HOME/tmp-bun"\n${TMPDIR_END}`;

function tmpdirItem(fs: IO): DoctorFixItem | undefined {
  const readiness = checkReadiness(fs.readiness).items.find((item) => item.id === 'bun-tmpdir');
  if (readiness?.status !== 'fixable') return undefined;
  const path = startupFile(fs);
  try {
    if (fs.exists(path)) {
      const stat = fs.lstat(path);
      if (!stat.isFile() || stat.isSymbolicLink()) return { id: 'bun-tmpdir', path, action: TMPDIR_BLOCK, status: 'skipped', reason: 'startup file is not a regular file' };
      const lines = fs.readFile(path).split(/\r?\n/);
      if (lines.includes(TMPDIR_START) || lines.includes(TMPDIR_END)) {
        return { id: 'bun-tmpdir', path, action: TMPDIR_BLOCK, status: 'skipped', reason: 'TMPDIR block already exists; open a new shell' };
      }
    }
    return { id: 'bun-tmpdir', path, action: TMPDIR_BLOCK, status: 'fixable' };
  } catch {
    return { id: 'bun-tmpdir', path, action: TMPDIR_BLOCK, status: 'failed', reason: 'could not inspect startup file' };
  }
}

/** 셸 시작 파일을 (같은 권한으로) 백업한 뒤 블록을 덧붙인다 · 반환 = 덧붙이기 전 내용. */
function backupAndAppend(fs: IO, path: string, block: string, backupSuffix: string): string {
  const exists = fs.exists(path);
  const profile = fs.nativeProfile && exists ? readPs1Profile(path) : undefined;
  const old = profile?.text ?? (exists ? fs.readFile(path) : '');
  const mode = fs.exists(path) ? fs.lstat(path).mode & 0o777 : 0o600;
  fs.mkdir(fs.readiness.platform === 'win32' ? win32.dirname(path) : dirname(path));
  const backup = `${path}${backupSuffix}`;
  if (fs.exists(backup)) {
    const backupStat = fs.lstat(backup);
    if (!backupStat.isFile() || backupStat.isSymbolicLink()) throw new Error('unsafe backup');
  }
  const temporary = fs.temporaryPath(backup);
  if (fs.exists(temporary)) throw new Error('temporary backup already exists');
  try {
    // ps1-encoding: not-ps1 preserve original profile backup bytes
    if (profile) writeFileSync(temporary, profile.bytes, { flag: 'wx', mode: 0o600 });
    // ps1-encoding: not-ps1 text backup for the shell profile
    else fs.writeFile(temporary, old, 0o600);
    // Windows inherits the directory ACL. chmod cannot make lstat report POSIX 0600.
    if (fs.nativeProfile) {
      const stat = fs.lstat(temporary);
      if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('unsafe temporary backup');
    } else {
      fs.chmod(temporary, 0o600);
      if ((fs.lstat(temporary).mode & 0o7777) !== 0o600) throw new Error('temporary backup mode mismatch');
      fs.chmod(temporary, mode);
    }
    fs.rename(temporary, backup);
  } catch (error) {
    fs.remove(temporary);
    throw error;
  }
  const saved = fs.lstat(backup);
  if (!saved.isFile() || saved.isSymbolicLink()) throw new Error('unsafe backup');
  if (!fs.nativeProfile && (saved.mode & 0o7777) !== mode) throw new Error('backup mode mismatch');
  const addition = `\n${block}\n`;
  if (profile) profile.append(addition);
  else if (fs.nativeProfile) writePs1File(path, addition, 'wx');
  else fs.appendFile(path, addition);
  return old;
}

function pathItem(fs: IO): DoctorFixItem | undefined {
  const readiness = checkInstallPath(fs.readiness);
  if (readiness?.status !== 'fixable' || typeof fs.readiness.installPrefix !== 'string') return undefined;
  const path = startupFile(fs);
  const prefix = fs.readiness.installPrefix.trim().replace(/[\\/]+$/, '');
  let block = pathBlock(prefix, fs.readiness.platform);
  try {
    if (fs.exists(path)) {
      const stat = fs.lstat(path);
      if (!stat.isFile() || stat.isSymbolicLink()) return { id: 'install-path', path, action: block, status: 'skipped', reason: 'startup file is not a regular file' };
      const profile = fs.nativeProfile ? readPs1Profile(path) : undefined;
      if (profile?.asciiOnly) block = pathBlock(prefix, fs.readiness.platform, true);
      const text = profile?.text ?? fs.readFile(path);
      const lines = text.split(/\r?\n/);
      const start = lines.indexOf(START);
      if (start !== -1) {
        const end = lines.indexOf(END, start + 1);
        const inside = end === -1 ? [] : lines.slice(start + 1, end);
        return { id: 'install-path', path, action: block, status: 'skipped', reason: end === -1
          ? 'incomplete installer PATH block; inspect startup file manually'
          : inside.includes(block.split('\n')[1]!) ? 'installer PATH block already exists; open a new shell'
            : 'PATH block already points to a different installation prefix' };
      }
      if (lines.includes(END)) {
        return { id: 'install-path', path, action: block, status: 'skipped', reason: 'incomplete installer PATH block; inspect startup file manually' };
      }
    }
    return { id: 'install-path', path, action: block, status: 'fixable' };
  } catch {
    return { id: 'install-path', path, action: block, status: 'failed', reason: 'could not inspect startup file' };
  }
}

/** `.env.example` 의 자격 이름(대문자 env) → 키 캐시 파일 이름(소문자). 못 읽으면 undefined(= 아무것도 안 바꾼다). */
function defaultKeyNames(): readonly string[] | undefined {
  try {
    const example = readFileSync(join(resolve(import.meta.dir, '..', '..'), '.env.example'), 'utf8');
    const names = new Set<string>();
    for (const line of example.split('\n')) {
      const match = line.match(/^\s*(?:#\s*)?([A-Z][A-Z0-9_]*)=/);
      if (match) names.add(match[1]!.toLowerCase());
    }
    return names.size ? [...names] : undefined;
  } catch {
    return undefined;
  }
}

const aclMessages = {
  en: { action: 'Inspect permissions', reason: 'Not verified on Windows — owner-only ACL check not implemented yet · in folder Properties › Security, only your account and SYSTEM (and Administrators) should be listed' },
  ko: { action: '권한 확인', reason: 'Windows 에서 미검증 — 소유자 전용 ACL 검사는 아직 없음 · 폴더 속성 › 보안 탭에 본인 계정과 SYSTEM(그리고 Administrators)만 있는지 직접 확인하세요' },
};

function aclWarning(fs: IO, id: 'private-files' | 'key-cache-permissions', path: string): DoctorFixItem {
  return { id, path, status: 'warn', ...aclMessages[detectLocale(fs.env) === 'ko' ? 'ko' : 'en'] };
}

function cacheItems(fs: IO): InternalFixItem[] {
  // ⛔ 2026-09-24(리뷰 must-fix): 키 캐시 기본 폴더는 `~/.cache` — 다른 프로그램의 캐시가 같이 산다.
  //   ⇒ 알려진 자격 이름(소문자 env 이름)의 파일만 다룬다. 이름 목록을 못 얻으면 아무것도 안 바꾼다.
  const posix = usesPosixModes(fs.platform);
  if (posix && !fs.keyNames?.length) {
    return [{ id: 'key-cache-permissions', path: '(key cache)', action: 'inspect permissions', status: 'failed', reason: 'credential names unknown — nothing changed' }];
  }
  try {
    if (!fs.exists(fs.cacheDir)) return [];
    const directory = fs.lstat(fs.cacheDir);
    if (directory.isSymbolicLink() || directory.isFile() || (!posix && directory.isDirectory?.() === false)) {
      return [{ id: 'key-cache-permissions', path: '(key cache)', action: 'inspect permissions', status: 'failed', reason: 'key cache is not a regular directory' }];
    }
  } catch {
    return [{ id: 'key-cache-permissions', path: '(key cache)', action: 'inspect permissions', status: 'failed', reason: 'could not inspect key cache directory' }];
  }
  if (!posix) return [aclWarning(fs, 'key-cache-permissions', '(key cache)')];
  const allowed = new Set(fs.keyNames?.map((name) => name.toLowerCase()));
  let names: string[];
  try {
    names = fs.readdir(fs.cacheDir).sort();
  } catch {
    return [{ id: 'key-cache-permissions', path: '(key cache)', action: 'inspect permissions', status: 'failed', reason: 'could not list key cache directory' }];
  }
  return names.flatMap((name): InternalFixItem[] => {
    // Never open credential contents or follow links.
    if (name === '.' || name === '..' || name.includes('/') || name.includes('\\')) return [];
    if (!allowed.has(name)) return [];   // 자격 파일이 아니면 건드리지 않는다
    const fullPath = join(fs.cacheDir, name);
    try {
      const stat = fs.lstat(fullPath);
      if (!stat.isFile() || stat.isSymbolicLink() || (stat.mode & 0o7777) === 0o600) return [];
      return [{ id: 'key-cache-permissions', path: name, [cachePath]: fullPath, action: 'chmod 600', status: 'fixable' }];
    } catch {
      return [{ id: 'key-cache-permissions', path: name, action: 'chmod 600', status: 'failed', reason: 'could not inspect cache file' }];
    }
  });
}

const SERVICE_VERSION_FOLDER_GLOBAL = new RegExp(SERVICE_VERSION_FOLDER.source, 'g');

/** 서비스 파일이 판 폴더를 가리키면 `…/current/node_modules/elanous/` 로 바꾼 본문. 바꿀 대상의 `current` 가 없으면 null. */
export function stableServiceText(text: string, exists: (path: string) => boolean): string | null {
  let missing = false;
  const next = text.replace(SERVICE_VERSION_FOLDER_GLOBAL, (match, offset: number) => {
    // 이 경로 토큰의 앞부분(설치 뿌리) — `<string>`·`=`·공백·따옴표 뒤부터.
    const before = text.slice(0, offset);
    const prefix = before.slice(before.search(/[^<>\s"'=]*$/));
    const stable = `${prefix}/current/node_modules/elanous/`;
    if (!exists(stable)) missing = true;
    return '/current/node_modules/elanous/';
  });
  return missing || next === text ? null : next;
}

function serviceSecretsItem(fs: IO): InternalFixItem | undefined {
  const service = fs.readiness.serviceFile;
  if (!service || serviceSecretEntries(service.text).length === 0) return undefined;
  return { id: 'service-secrets', path: service.path, action: 'move provider keys to private cache and remove only migrated service environment entries (takes effect on the next restart)', status: 'fixable' };
}

function fillEmptyCache(path: string, value: string): boolean {
  const fd = openSync(path, constants.O_RDWR | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (!fstatSync(fd).isFile()) return false;
    if (readFileSync(fd, 'utf8') !== '') return false;
    fchmodSync(fd, 0o600);
    // O_APPEND avoids writing over a value created by a concurrent writer.
    const append = openSync(path, constants.O_WRONLY | constants.O_APPEND | constants.O_NOFOLLOW);
    try {
      if (fstatSync(append).size !== 0) return false;
      writeSync(append, `${value}\n`);
    } finally {
      closeSync(append);
    }
    return true;
  } finally {
    closeSync(fd);
  }
}

function migrateServiceSecrets(fs: IO, item: DoctorFixItem): DoctorFixResult['items'][number] {
  const stat = fs.lstat(item.path);
  if (!stat.isFile() || stat.isSymbolicLink()) return { ...item, result: 'failed', reason: 'service file is not a regular file' };
  const text = fs.readFile(item.path);
  const entries = serviceSecretEntries(text);
  if (!entries.length) return { ...item, result: 'skipped', reason: 'service file no longer contains provider keys' };
  const differs = new Set<string>();
  const migrated = new Set<string>();
  for (const { name, value } of entries) {
    const val = value.trim();
    if (!val) { differs.add(name); continue; }
    const path = join(fs.cacheDir, name.toLowerCase());
    if (fs.exists(path)) {
      const cacheStat = fs.lstat(path);
      if (!cacheStat.isFile() || cacheStat.isSymbolicLink()) { differs.add(name); continue; }
    }
    let cached = '';
    if (fs.exists(path)) cached = fs.readFile(path).trim().replace(/^["']|["']$/g, '');
    if (cached && cached !== val) { differs.add(name); continue; }
    if (!cached) {
      if (fs.exists(fs.cacheDir)) {
        const directory = fs.lstat(fs.cacheDir);
        if (directory.isSymbolicLink() || directory.isFile()) { differs.add(name); continue; }
      }
      fs.mkdir(fs.cacheDir);
      if (fs.exists(path)) {
        if (!fs.fillEmptyCache(path, val)) { differs.add(name); continue; }
      } else {
        // ps1-encoding: not-ps1 service credential cache entry
        fs.writeFile(path, `${val}\n`, 0o600);
        fs.chmod(path, 0o600);
      }
    }
    if ((fs.lstat(path).mode & 0o7777) !== 0o600) fs.chmod(path, 0o600);
    if ((fs.lstat(path).mode & 0o7777) !== 0o600 || fs.readFile(path).trim().replace(/^["']|["']$/g, '') !== val) {
      differs.add(name);
      continue;
    }
    migrated.add(name);
  }
  const removed = entries.filter((entry) => migrated.has(entry.name) && !differs.has(entry.name));
  const names = [...differs].sort();
  if (!removed.length) return { ...item, result: 'skipped', reason: `no service entries removed; cache differs or cannot be verified for: ${names.join(', ')}` };
  let next = text;
  for (const entry of removed.sort((a, b) => b.start - a.start)) next = next.slice(0, entry.start) + next.slice(entry.end);
  const firstBackup = `${item.path}.elanous-doctor.bak`;
  let backup = firstBackup;
  if (fs.exists(backup)) {
    backup = `${firstBackup}.${Date.now()}`;
    for (let suffix = 1; fs.exists(backup); suffix++) backup = `${firstBackup}.${Date.now()}.${suffix}`;
  }
  // ps1-encoding: not-ps1 service configuration backup
  fs.writeFile(backup, text, 0o600);
  const temporary = fs.temporaryPath(item.path);
  // ps1-encoding: not-ps1 staged service configuration
  fs.writeFile(temporary, next, 0o600);
  fs.chmod(temporary, stat.mode & 0o777);
  fs.rename(temporary, item.path);
  const after = serviceSecretEntries(fs.readFile(item.path));
  const verified = removed.every((entry) => !after.some((remaining) => remaining.name === entry.name));
  return { ...item, result: verified ? 'fixed' : 'failed', reason: verified
    ? `service keys migrated (backup: ${backup}); next service restart applies the change — nothing was restarted${names.length ? `; cache differs for: ${names.join(', ')} (left in service file)` : ''}`
    : 'provider keys remain in service file on recheck' };
}

function serviceItem(fs: IO): InternalFixItem | undefined {
  const service = fs.readiness.serviceFile;
  const readiness = checkReadiness(fs.readiness).items.find((entry) => entry.id === 'service-file');
  if (readiness?.status !== 'fixable' || !service) return undefined;
  const next = stableServiceText(service.text, fs.exists);
  if (next === null) return { id: 'service-file', path: service.path, action: 'point the service at .../current/node_modules/elanous', status: 'skipped', reason: 'the stable current path does not exist — run: elanous nexus install' };
  return { id: 'service-file', path: service.path, action: 'replace .../versions/<ver>/node_modules/elanous/ with .../current/node_modules/elanous/ (takes effect on the next service restart)', status: 'fixable' };
}

/** node-pty 재빌드 계획 — 판 폴더 ⊕ 고정 판 ⊕ (amzn2 면) 컴파일러 환경. 체크아웃에서 돌면(설치본 없음) 계획 없음. */
export function nodePtyRebuildPlan(deps: DoctorFixDeps): { versionDir: string; packageDir: string; spec: string; env: Record<string, string> } | undefined {
  const readiness = deps.readiness ?? {};
  const item = checkReadiness(readiness).items.find((entry) => entry.id === 'node-pty');
  if (item?.status !== 'fixable' || typeof readiness.installPrefix !== 'string') return undefined;
  try {
    const versionDir = (deps.realpath ?? realpathSync)(join(readiness.installPrefix, 'current'));
    const packageDir = join(versionDir, 'node_modules', 'elanous');
    const pkg = JSON.parse((deps.readFile ?? ((path: string) => readFileSync(path, 'utf8')))(join(packageDir, 'package.json'))) as { dependencies?: Record<string, string>; optionalDependencies?: Record<string, string>; peerDependencies?: Record<string, string>; elanousOptionalIntegrations?: Record<string, string> };
    const version = pkg.elanousOptionalIntegrations?.['node-pty'] ?? pkg.optionalDependencies?.['node-pty'] ?? pkg.dependencies?.['node-pty'] ?? pkg.peerDependencies?.['node-pty'];
    if (!version) return undefined;
    // RFC #20265 A2 amzn2: node-pty 는 C++20(gcc10) · node-gyp 는 Python 3.8+ 를 요구한다.
    const env: Record<string, string> = readiness.distro === 'amzn2' ? { CC: 'gcc10-gcc', CXX: 'gcc10-g++', PYTHON: 'python3.8' } : {};
    return { versionDir, packageDir, spec: `node-pty@${version}`, env };
  } catch {
    return undefined;
  }
}

/** python-env — fixable(elanous venv 없음·선언 모듈 import 실패)일 때만. 되돌리기 = venv 폴더 삭제. */
function pythonEnvItem(deps: DoctorFixDeps): InternalFixItem | undefined {
  const item = checkReadiness(deps.readiness ?? {}).items.find((entry) => entry.id === 'python-env');
  if (item?.status !== 'fixable') return undefined;
  return { id: 'python-env', path: '~/.local/share/elanous/python/venv', action: 'elanous python setup --yes (venv --system-site-packages ⊕ requirements-python.txt) — undo: remove the venv folder', status: 'fixable' };
}

/** 패키지 관리자에 줄이 «없는» 리눅스 계열에서 빠진 rg·codex — 고정 판 정적 바이너리(sha256 검증)를 elanous bin(PATH)에.
 *  📏 2026-09-25 amazonlinux:2·2023 컨테이너에서 실측(`doctor-static-tools.ts` 머리말). sudo 불필요. */
export function staticToolsNeeded(readiness: ReadinessDeps, setupTools = false): StaticToolName[] {
  if (readiness.platform !== 'linux') return [];
  const family = readiness.distro ?? 'unknown';
  const tools: StaticToolName[] = [];
  if (readiness.rgOnPath === false && (setupTools || !toolInstallLine('rg', family))) tools.push('rg');
  // Always install the policy release, including on distros with an npm route.
  if (readiness.codexOnPath === false) tools.push('codex');
  // Align any measured skew, or repair a missing paired host at the pinned version.
  else if (readiness.codexOnPath === true && readiness.codexVersion &&
    (compareToolVersions(readiness.codexVersion, STATIC_TOOLS.codex.version) !== null) &&
    (readiness.codexVersion !== STATIC_TOOLS.codex.version || readiness.codexCodeModeHost === false)) tools.push('codex');
  // gh 가 없거나 낡았다(배포판 gh 가 GH_MIN_VERSION 미만) — 고정 판 정적 gh(elanous bin 이 PATH 앞이라 그쪽이 쓰인다).
  if (readiness.ghOnPath === false || (readiness.ghVersion && !ghVersionAtLeast(readiness.ghVersion))) tools.push('gh');
  return tools;
}

export function applySetupBrewTools(readiness: ReadinessDeps, run: (command: string, args: readonly string[]) => { status: number | null } = (command, args) => spawnSync(command, [...args], { stdio: 'ignore', timeout: 1_800_000, env: { ...process.env, HOMEBREW_NO_AUTO_UPDATE: '1', HOMEBREW_NO_INSTALL_CLEANUP: '1', NONINTERACTIVE: '1' } })): { failed: string[] } {
  const tools = ([['gh', readiness.ghOnPath, 'gh'], ['rg', readiness.rgOnPath, 'ripgrep'], ['codex', readiness.codexOnPath, 'codex']] as const).filter(([, present]) => present === false);
  const failed: string[] = [];
  for (const [name, , formula] of tools) {
    const args = name === 'codex' ? ['install', '--cask', formula] : ['install', formula];
    if (run('brew', args).status !== 0 || run(name, ['--version']).status !== 0) failed.push(name);
  }
  return { failed };
}

function staticToolsItem(deps: DoctorFixDeps, fs: IO): InternalFixItem | undefined {
  const tools = staticToolsNeeded(deps.readiness ?? {}, deps.setupTools);
  if (!tools.length) return undefined;
  const dir = staticToolBinDir(fs.env, fs.home);
  const names = tools.map((t) => `${t} ${STATIC_TOOLS[t].version}`).join(', ');
  if (!linuxArch(deps.arch)) return { id: 'static-tools', path: dir, action: `download ${names}`, status: 'skipped', reason: `unsupported architecture ${deps.arch ?? process.arch}` };
  return { id: 'static-tools', path: dir, action: `download pinned static ${names} (GitHub releases · sha256-verified) into ${dir} — undo: delete ${tools.join(', ')} there`, status: 'fixable' };
}

/** 관리형 파이썬이 필요한가 — 파이썬이 «없고» 배포판 파이썬 줄도 없거나, 있는 파이썬이 하한 미만. */
export function managedPythonNeeded(readiness: ReadinessDeps): boolean {
  if (readiness.platform !== 'linux') return false;
  const py = readiness.pythonEnv;
  if (py?.status !== 'manual') return false;
  if (/older than the minimum/.test(py.evidence)) return true;
  // 파이썬이 없는데 배포판 파이썬 줄이 있으면(debian) 그쪽(--sudo)이 먼저다.
  return /^no python3 found/.test(py.evidence) && !remediesFor(readiness.distro ?? 'unknown')?.pythonBase;
}

function managedPythonMinor(): string {
  const pin = declaredPythonVersion() ?? PYTHON_MIN_SUPPORTED;
  return pin.split('.').slice(0, 2).join('.');
}

function pythonManagedItem(deps: DoctorFixDeps, fs: IO, manual: ReadinessItem[]): InternalFixItem | undefined {
  if (fs.readiness.platform === 'win32') {
    const managed = windowsPython({ ...fs, run: deps.runWindowsPython });
    const state = managed.inspect();
    if (state.ok) return undefined;
    if (state.manual) {
      manual.push({ id: 'python-env', status: 'manual', evidence: managed.venv, remedy: state.value });
      return undefined;
    }
    return { id: 'python-managed', path: managed.venv, status: managed.pin ? 'fixable' : 'failed',
      action: `uv ${managed.uvVersion} → Python ${managed.pin ?? '?'} → elanous venv`, reason: state.value };
  }
  if (!managedPythonNeeded(deps.readiness ?? {})) return undefined;
  const minor = managedPythonMinor();
  const path = '~/.local/share/elanous/python/cpython';
  if (!linuxArch(deps.arch)) return { id: 'python-managed', path, action: `uv python install ${minor}`, status: 'skipped', reason: `unsupported architecture ${deps.arch ?? process.arch}` };
  void fs;
  return { id: 'python-managed', path, action: `uv ${STATIC_TOOLS.uv.version} (static · sha256-verified) → python ${minor} (python-build-standalone) → elanous python setup --yes — undo: remove ${path} and the elanous venv`, status: 'fixable' };
}

/** Windows 네이티브 Node.js Active LTS 사용자 영역 설치 계획(관리자 0 · WSL 0 · 시스템/nvm-windows 건드림 0). */
function winNodeItem(deps: DoctorFixDeps, fs: IO): InternalFixItem | undefined {
  const readiness = deps.readiness ?? {};
  if (readiness.platform !== 'win32') return undefined;
  if (readiness.nodeOnPath == null) return undefined;
  const policy = loadWinNativeNodePolicy(deps.winNode?.policyPath);
  const nodeEnv = deps.winNode?.env ?? fs.env;
  const run = windowsDoctorProbe.getStore();
  const probe = detectWinNativeNode({ env: nodeEnv, ...(run ? { run: (cmd, args, env) => run(cmd, [...args], env) } : {}), ...deps.winNode }, policy);
  if (isUsableExternalWinNode(probe)) return undefined;
  if (verifyWinNodePaths(probe, { ...deps.winNode, env: nodeEnv }, policy).ok) return undefined;
  const installDir = winNativeNodeInstallDir(nodeEnv, policy);
  if (!installDir) {
    return {
      id: 'win-node',
      path: '',
      action: `install Node.js ${policy.version} into %LOCALAPPDATA%\\${policy.installRelDir}`,
      status: 'failed',
      reason: 'LOCALAPPDATA is not set',
    };
  }
  const arch = winNativeNodeArch(deps.arch ?? deps.winNode?.arch, policy);
  if (!arch) {
    return {
      id: 'win-node',
      path: installDir,
      action: `install Node.js ${policy.version}`,
      status: 'skipped',
      reason: `unsupported architecture ${deps.arch ?? deps.winNode?.arch ?? process.arch}`,
    };
  }
  // Relative PATH entries resolve against the cwd — never trusted for Node (win-node-install whereNode) · say so on the row.
  const relative = relativeWinPathEntries(nodeEnv);
  const relativeNote = relative.length ? ` · relative PATH entries are ignored (상대 경로 PATH 항목은 무시합니다: ${relative.join(', ')})` : '';
  if ((probe.source === 'elanous' && probe.matchesPolicyVersion) || (probe.belowMinimum && probe.managedInUserPath)) {
    return {
      id: 'win-node',
      path: installDir,
      action: `verify Node.js ${policy.version} and npx (a broken install is moved aside and re-downloaded), repair user PATH and Codex MCP PATH for ${installDir}${relativeNote}`,
      status: 'fixable',
    };
  }
  return {
    id: 'win-node',
    path: installDir,
    action: `download Node.js ${policy.version} (${arch} · SHASUMS256 verified) into ${installDir} and add to user PATH (no admin, no WSL)${relativeNote}`,
    status: 'fixable',
  };
}

function nodePtyItem(deps: DoctorFixDeps): InternalFixItem | undefined {
  const plan = nodePtyRebuildPlan(deps);
  if (!plan) return undefined;
  if (deps.readiness?.platform === 'win32') {
    return { id: 'node-pty-rebuild', path: plan.versionDir, status: 'fixable',
      action: [...windowsDoctorPolicy().pty_install, plan.spec].join(' ') };
  }
  const envText = Object.entries(plan.env).map(([key, value]) => `${key}=${value} `).join('');
  return { id: 'node-pty-rebuild', path: plan.versionDir, action: `${envText}bun add ${plan.spec} (in ${plan.versionDir}) — then require('node-pty')`, status: 'fixable' };
}

// The fix-only PATH probe may omit PATHEXT. Resolve the actual executable before offering installation.
function windowsExecutable(fs: IO, name: string): string | undefined {
  const dirs = fs.readiness.pathEntries ?? fs.env.PATH?.split(';') ?? [];
  return dirs.filter(Boolean).map(dir => join(dir, name + '.exe')).find(path => fs.exists(path));
}

function windowsRgInstall(fs: IO) {
  const policy = windowsDoctorPolicy();
  return windowsRgPackagePresent(fs.env, fs.exists, fs.readdir)
    ? [...policy.rg_install, ...policy.rg_reinstall_args] : policy.rg_install;
}

export function doctorPermissionWarnings(deps: DoctorFixDeps): DoctorFixItem[] {
  if (usesPosixModes(deps.readiness?.platform ?? process.platform)) return [];
  return buildFixPlan(deps, true).items.filter(item => item.status === 'warn');
}

export function planDoctorFixes(deps: DoctorFixDeps = {}): DoctorFixPlan {
  return buildFixPlan(deps, false);
}

function buildFixPlan(deps: DoctorFixDeps, permissionsOnly: boolean): DoctorFixPlan {
  const fs = io(deps);
  const items: DoctorFixItem[] = [];
  const manual: ReadinessItem[] = [];
  function inspect(id: DoctorFixItem['id'], plan: () => DoctorFixItem | DoctorFixItem[] | undefined) {
    try {
      const result = plan();
      if (result) items.push(...(Array.isArray(result) ? result : [result]));
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      items.push({ id, path: '', action: 'Inspect the reported error', status: 'failed', reason });
    }
  }
  const guidance: NonNullable<DoctorFixPlan['guidance']> = [];
  const windows = !permissionsOnly && fs.readiness.platform === 'win32' ? windowsDoctorPolicy() : undefined;
  if (!permissionsOnly) {
    inspect('install-path', () => pathItem(fs));
    inspect('bun-tmpdir', () => tmpdirItem(fs));
    inspect('service-secrets', () => serviceSecretsItem(fs));
    inspect('service-file', () => serviceItem(fs));
    inspect('node-pty-rebuild', () => nodePtyItem(deps));
    if (windows && fs.readiness.rgOnPath === false) inspect('rg', () => {
      if (windowsExecutable(fs, 'rg') || windowsRgInstalled(fs.env, fs.exists)) return;
      const [command] = windows.rg_install;
      const path = windowsExecutable(fs, command);
      if (path) return { id: 'rg', path, action: windowsRgInstall(fs).join(' '), status: 'fixable' };
      guidance.push({ id: 'rg', tier: windows.rows.rg.without_winget!, status: 'info',
        evidence: windowsDoctorText().missing, guide: windows.rows.rg.guide });
    });
    inspect('static-tools', () => staticToolsItem(deps, fs));
    inspect('win-node', () => winNodeItem(deps, fs));
    inspect('python-managed', () => pythonManagedItem(deps, fs, manual));
    if (fs.readiness.platform !== 'win32') inspect('python-env', () => pythonEnvItem(deps));
  }
  inspect('key-cache-permissions', () => cacheItems(fs));
  inspect('private-files', () => {
    const configDir = deps.configDir ?? getElanousConfigDir(fs.env, deps.home);
    const scan = scanPrivateFiles(configDir, { ...fs, exists: deps.exists, realpath: deps.realpath });
    if (scan.manualReason) {
      manual.push({ id: 'private-files', status: 'manual', evidence: configDir, remedy: scan.manualReason });
      return undefined;
    }
    if (scan.aclInherited) return aclWarning(fs, 'private-files', configDir);
    if (scan.dirMode === null || (scan.dirMode === 0o700 && scan.loose.length === 0)) return undefined;
    return { id: 'private-files', path: configDir, action: 'chmod directory 700 and restrict private files', status: 'fixable',
      reason: `directory ${scan.dirMode.toString(8)} · files ${scan.loose.length}` };
  });
  if (permissionsOnly) return { items, manual };
  try {
    const readiness = { ...fs.readiness };
    if (windows && readiness.rgOnPath === false) {
      // rg has its own prescription. Keep simultaneous node/codex failures visible.
      readiness.rgOnPath = null;
      if (windowsExecutable(fs, 'node')) readiness.nodeOnPath = true;
      if (windowsExecutable(fs, 'codex')) readiness.codexOnPath = true;
    }
    for (const item of checkReadiness(readiness).items) {
      if (item.status !== 'manual' || (windows && item.id === 'python-env')) continue;
      const rule = windows?.rows[item.id];
      const tier = rule?.tier ?? item.tier;
      const guide = rule?.guide ?? item.guide;
      if (tier === 'optional' || (windows && item.id === 'provider-decision' && (readiness.provider === 'auto' || readiness.provider === 'openai-codex'))) {
        const text = windowsDoctorText();
        guidance.push({ id: item.id, tier: tier ?? 'required', status: 'info', guide,
          evidence: item.id === 'provider-decision' ? text.provider : item.evidence });
      } else manual.push(item);
    }
  } catch (error) {
    const evidence = error instanceof Error ? error.message : String(error);
    manual.push({ id: 'readiness', status: 'manual', evidence, remedy: `Could not complete the readiness checks (${evidence}).` });
  }
  return { items, manual, ...(guidance.length ? { guidance } : {}) };
}

function defaultVerifyNodePty(packageDir: string): boolean {
  const r = spawnSync(process.execPath, ['-e', "require('node-pty')"], { cwd: packageDir, encoding: 'utf8', timeout: 30_000 });
  return r.status === 0;
}

export function smokeCheck(name: StaticToolName | 'git', dest: string, run?: (command: string, args: readonly string[]) => { status: number | null }): boolean {
  if (name === 'uv') return true;
  if (name === 'codex-code-mode-host') {
    if (run) return run(dest, ['--help']).status === 0;
    const hello = Buffer.from(JSON.stringify({ type: 'connection/hello', supportedVersions: [1], requiredCapabilities: [], optionalCapabilities: [] }));
    const frame = Buffer.alloc(4 + hello.length);
    frame.writeUInt32LE(hello.length, 0);
    hello.copy(frame, 4);
    const reply = spawnSync(dest, [], { input: frame, timeout: 15_000, maxBuffer: 1024 * 1024 });
    if (reply.status !== 0 || reply.stdout.length < 5) return false;
    // Newer hosts speak HTTP/2 and initiate with a SETTINGS frame (stream zero).
    if (reply.stdout.length >= 9 && reply.stdout[3] === 4 && reply.stdout.readUInt32BE(5) === 0) {
      const settingsLength = reply.stdout.readUIntBE(0, 3);
      return settingsLength % 6 === 0 && reply.stdout.length >= 9 + settingsLength;
    }
    const length = reply.stdout.readUInt32LE(0);
    if (length !== reply.stdout.length - 4) return false;
    try {
      const ready = JSON.parse(reply.stdout.subarray(4).toString('utf8')) as { type?: string; selectedVersion?: number };
      return ready.type === 'connection/ready' && ready.selectedVersion === 1;
    } catch { return false; }
  }
  const work = mkdtempSync(join(tmpdir(), name === 'git' ? 'elanous-doctor-git-' : 'elanous-doctor-tool-'));
  try {
    const args = name === 'git' ? ['init', work] : name === 'rg' ? ['doctor smoke', 'smoke.txt'] : name === 'gh' ? ['help'] : ['--help'];
    // ps1-encoding: not-ps1 ripgrep smoke text
    if (name === 'rg') writeFileSync(join(work, 'smoke.txt'), 'doctor smoke\n');
    return (run ? run(dest, args) : spawnSync(dest, args, { cwd: work, stdio: 'ignore', timeout: 15_000 })).status === 0;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

export function applyDoctorFixes(deps: DoctorFixDeps = {}, yes = false, only?: ReadonlySet<DoctorFixItem['id']>): DoctorFixResult {
  const fs = io(deps);
  const plan = planDoctorFixes(deps);
  if (!yes) return {
    items: plan.items.map((item) => item.status !== 'warn' && only && !only.has(item.id)
      ? { ...item, result: 'skipped' as const, reason: 'not selected' }
      : { ...item, result: item.status === 'failed' ? 'failed' as const : 'skipped' as const, reason: item.reason ?? 'requires --yes' }),
    exitCode: plan.items.some((item) => item.status === 'failed' && (!only || only.has(item.id))) ? 1 : 0,
  };
  const items: DoctorFixResult['items'] = [];
  for (const item of plan.items) {
    if (item.status !== 'warn' && only && !only.has(item.id)) {
      items.push({ ...item, result: 'skipped', reason: 'not selected' });
      continue;
    }
    if (item.status !== 'fixable') {
      items.push({ ...item, result: item.status === 'failed' ? 'failed' : 'skipped' });
      continue;
    }
    try {
      if (item.id === 'private-files') {
        const scan = scanPrivateFiles(item.path, { ...fs, exists: deps.exists, realpath: deps.realpath });
        if (scan.manualReason) {
          items.push({ ...item, result: 'failed', reason: scan.manualReason });
          continue;
        }
        if (scan.dirMode === null || (scan.dirMode === 0o700 && !scan.loose.length)) {
          items.push({ ...item, result: 'skipped', reason: 'permissions already private' });
          continue;
        }
        fixPrivateFiles(scan, fs);
        const after = scanPrivateFiles(item.path, { ...fs, exists: deps.exists, realpath: deps.realpath });
        const repaired = after.dirMode === 0o700 && after.loose.length === 0;
        items.push({ ...item, result: repaired ? 'fixed' : 'failed', reason: repaired ? 'permissions restricted' : 'permissions remain loose' });
      } else if (item.id === 'install-path') {
        // Reinspect immediately before writing; a competing installer may have changed it.
        const current = pathItem(fs);
        if (current?.status !== 'fixable' || current.action !== item.action) {
          items.push({ ...item, result: current?.status === 'failed' ? 'failed' : 'skipped', reason: current?.reason ?? 'PATH state changed' });
          continue;
        }
        const old = backupAndAppend(fs, item.path, item.action, '.elanous-doctor.bak');
        const after = fs.nativeProfile ? readPs1Profile(item.path).text : fs.readFile(item.path);
        // A startup-file edit only becomes active in a new shell: recheck the
        // persisted block, not the unchanged PATH of this doctor process.
        const verified = after === `${old}\n${item.action}\n` &&
          pathItem(fs)?.reason === 'installer PATH block already exists; open a new shell';
        const currentReadiness = checkInstallPath(fs.readiness);
        items.push({ ...item, result: verified ? 'fixed' : 'failed', reason: verified
          ? `startup file repaired; current process readiness is ${currentReadiness?.status ?? 'unknown'} until a new shell loads it`
          : 'PATH block was not present on recheck' });
      } else if (item.id === 'bun-tmpdir') {
        const current = tmpdirItem(fs);
        if (current?.status !== 'fixable') {
          items.push({ ...item, result: current?.status === 'failed' ? 'failed' : 'skipped', reason: current?.reason ?? 'TMPDIR state changed' });
          continue;
        }
        // 백업 이름을 PATH 와 다르게 — 한 번에 둘을 고치면 원본 백업이 덮이지 않게.
        const old = backupAndAppend(fs, item.path, item.action, '.elanous-doctor-tmpdir.bak');
        const verified = fs.readFile(item.path) === `${old}\n${item.action}\n` && tmpdirItem(fs)?.status === 'skipped';
        items.push({ ...item, result: verified ? 'fixed' : 'failed', reason: verified
          ? 'startup file repaired; open a new shell, then re-run the install so bun sees the new TMPDIR'
          : 'TMPDIR block was not present on recheck' });
      } else if (item.id === 'python-env') {
        const code = (deps.pythonSetup ?? (() => runPythonSetup({ yes: true }, { out: { log: () => {}, error: () => {} } })))();
        const after = (deps.recheckPythonEnv ?? (() => checkPythonEnv(false).status))();
        items.push({ ...item, result: code === 0 && after === 'ok' ? 'fixed' : 'failed', reason: code === 0 && after === 'ok'
          ? 'elanous venv ready — required modules import'
          : `elanous python setup exit ${code} · python-env ${after} after setup` });
      } else if (item.id === 'node-pty-rebuild') {
        const plan = nodePtyRebuildPlan(deps);
        if (!plan) {
          items.push({ ...item, result: 'skipped', reason: 'node-pty no longer needs a rebuild, or the installed copy is gone' });
          continue;
        }
        const runCommand = deps.runCommand ?? ((command, args, opts) => {
          const r = spawnSync(command, [...args], { cwd: opts.cwd, env: opts.env, encoding: 'utf8', timeout: 600_000 });
          return { status: r.status, stderr: r.stderr ?? '' };
        });
        // 🩸 09-24 빈 VM: 이미 깔린(잘못 빌드된) node-pty 에는 `bun add` 가 «아무것도 안 한다» — 먼저 지운다.
        (deps.removeTree ?? ((path: string) => rmSync(path, { recursive: true, force: true })))(join(plan.versionDir, 'node_modules', 'node-pty'));
        if (fs.readiness.platform === 'win32') {
          // The published Windows addon ships prebuilds. Never run node-gyp or the POSIX build shim.
          const { pty_install: [command, ...args] } = windowsDoctorPolicy();
          const text = windowsDoctorText();
          const ran = runCommand(command, [...args, plan.spec], { cwd: plan.versionDir, env: fs.env });
          const verified = ran.status === 0 && (deps.verifyNodePty ?? defaultVerifyNodePty)(plan.packageDir);
          items.push({ ...item, result: verified ? 'fixed' : 'failed', reason: verified ? text.pty_ok : text.pty_reinstall });
          continue;
        }
        //    그리고 빌드는 심(node=bun · node-gyp 고정판)으로 — apt node 가 있는 기계에서 빌드가 bun 과 안 맞았다.
        const shim = (deps.shimDir ?? (() => nativeBuildShimDir()))();
        const ran = runCommand('bun', ['add', plan.spec], { cwd: plan.versionDir, env: nativeBuildEnv({ ...fs.env, ...plan.env }, shim) });
        const verified = ran.status === 0 && (deps.verifyNodePty ?? defaultVerifyNodePty)(plan.packageDir);
        items.push({ ...item, result: verified ? 'fixed' : 'failed', reason: verified
          ? 'node-pty rebuilt and loads'
          : ran.status === 0 ? 'bun add finished but node-pty still does not load' : `bun add failed: ${ran.stderr.trim().split('\n').at(-1) ?? ran.status}` });
      } else if (item.id === 'rg') {
        const [, ...args] = windowsRgInstall(fs);
        const { timeout_ms } = windowsDoctorPolicy();
        const result = deps.runCommand
          ? deps.runCommand(item.path, args, { cwd: fs.home, env: fs.env })
          : spawnSync(item.path, args, { env: fs.env, encoding: 'utf8', timeout: Math.max(1, timeout_ms) });
        const available = windowsRgInstalled(fs.env, fs.exists);
        if (!available && (windowsRgLinkPresent(fs.env, fs.exists) || windowsRgPackagePresent(fs.env, fs.exists, fs.readdir))) {
          items.push({ ...item, result: 'failed', reason: windowsDoctorText().rg_repair });
        } else if (result.status !== 0) {
          items.push({ ...item, result: 'failed', reason: result.stderr?.trim() || String(result.status) });
        } else if (available) {
          items.push({ ...item, result: 'fixed' });
        } else {
          items.push({ ...item, result: 'skipped', recheckInNewShell: true, reason: windowsDoctorText().rg_recheck });
        }
      } else if (item.id === 'static-tools') {
        const arch = linuxArch(deps.arch)!;
        // codex 는 짝(`codex-code-mode-host`)과 «한 벌»이다 — 없으면 셸 도구가 못 뜬다(2026-09-25 L2 실측).
        const tools = staticToolsNeeded(deps.readiness ?? {}, deps.setupTools);
        const outcomes: { ok: boolean; detail: string }[] = [];
        for (const tool of tools.flatMap((tool): StaticToolName[] => (tool === 'codex' ? ['codex', 'codex-code-mode-host'] : [tool]))) {
          const outcome = (deps.installStaticTool ?? ((name, to) => installStaticTool(name, arch, to)))(tool, join(item.path, tool));
          outcomes.push(outcome);
          if (!outcome.ok) break;
        }
        const installed = outcomes.length > 0 && outcomes.every((o) => o.ok);
        const verified = installed && tools.every((tool) => (deps.smokeCheck ?? smokeCheck)(tool, join(item.path, tool)) &&
          (tool !== 'codex' || (deps.smokeCheck ?? smokeCheck)('codex-code-mode-host', join(item.path, 'codex-code-mode-host'))));
        items.push({ ...item, result: verified ? 'fixed' : 'failed', reason: installed && !verified ? 'installed, but smoke check failed' : outcomes.map((o) => o.detail).join(' · ') || 'nothing to install' });
      } else if (item.id === 'win-node') {
        const res = installWinNativeNode({
          env: fs.env,
          arch: deps.arch,
          ...deps.winNode,
          platform: 'win32',
        });
        items.push({
          ...item,
          result: !res.ok ? 'failed' : res.status === 'already-present' ? 'skipped' : 'fixed',
          reason: !res.ok && res.nextAction ? `${res.detail} — ${res.nextAction}` : res.detail,
        });
      } else if (item.id === 'python-managed') {
        if (fs.readiness.platform === 'win32') {
          const state = windowsPython({ ...fs, run: deps.runWindowsPython }, fs.readFile).repair();
          items.push({ ...item, result: state.ok ? 'fixed' : 'failed', reason: state.value });
          continue;
        }
        const got = (deps.installManagedPython ?? ((minor) => installManagedPython(minor, { env: fs.env, home: fs.home })))(managedPythonMinor());
        if (!got.python) { items.push({ ...item, result: 'failed', reason: got.detail }); continue; }
        // python-managed means the base Python was missing or too old, so `python setup` recreates an existing venv:
        // record its packages first (WIN-MANAGED-VENV-FREEZE-BEFORE-REPLACE · same as the Windows renameSync path).
        const venv = elanousVenvDir(fs.env, fs.home, fs.readiness.platform);
        const oldPython = posix.join(venv, 'bin', 'python');
        const frozen = fs.exists(venv)
          ? ` · ${freezeVenvBeforeReplace({ venv, python: oldPython, env: fs.env, run: fs.exists(oldPython) ? deps.runWindowsPython : () => null, readPolicy: fs.readFile }).line}`
          : '';
        const code = (deps.pythonSetup ?? (() => runPythonSetup({ yes: true }, { out: { log: () => {}, error: () => {} } })))();
        const after = (deps.recheckPythonEnv ?? (() => checkPythonEnv(false).status))();
        items.push({ ...item, result: code === 0 && after === 'ok' ? 'fixed' : 'failed', reason: (code === 0 && after === 'ok'
          ? `${got.detail} · elanous venv ready — required modules import`
          : `${got.detail} · elanous python setup exit ${code} · python-env ${after} after setup`) + frozen });
      } else if (item.id === 'service-secrets') {
        items.push(migrateServiceSecrets(fs, item));
      } else if (item.id === 'service-file') {
        // Reread right before writing — the service file may have been reinstalled meanwhile.
        const text = fs.readFile(item.path);
        const next = stableServiceText(text, fs.exists);
        if (next === null) {
          items.push({ ...item, result: 'skipped', reason: 'service file no longer points at a version folder, or current is missing' });
          continue;
        }
        const firstBackup = `${item.path}.elanous-doctor.bak`;
        const backup = fs.exists(firstBackup) ? `${firstBackup}.${Date.now()}` : firstBackup;
        // ps1-encoding: not-ps1 service path repair backup
        fs.writeFile(backup, text, 0o600);
        const temporary = fs.temporaryPath(item.path);
        // ps1-encoding: not-ps1 staged service path repair
        fs.writeFile(temporary, next, 0o644);
        fs.rename(temporary, item.path);
        const verified = !SERVICE_VERSION_FOLDER.test(fs.readFile(item.path));
        items.push({ ...item, result: verified ? 'fixed' : 'failed', reason: verified
          ? `service file now uses the stable current path (backup: ${backup}); it takes effect on the next service restart — nothing was restarted`
          : 'service file still points at a version folder on recheck' });
      } else {
        const fullPath = (item as InternalFixItem)[cachePath];
        if (!fullPath) throw new Error('cache path unavailable');
        const stat = fs.lstat(fullPath);
        if (!stat.isFile() || stat.isSymbolicLink()) {
          items.push({ ...item, result: 'skipped', reason: 'cache entry is not a regular file' });
          continue;
        }
        if ((stat.mode & 0o7777) === 0o600) {
          items.push({ ...item, result: 'skipped', reason: 'permissions are already 600' });
          continue;
        }
        fs.chmod(fullPath, 0o600);
        const repaired = (fs.lstat(fullPath).mode & 0o7777) === 0o600;
        items.push({ ...item, result: repaired ? 'fixed' : 'failed', reason: repaired ? 'permissions are 600' : 'permissions remain different from 600' });
      }
    } catch (error) {
      if (item.id === 'install-path' && fs.nativeProfile && error instanceof Error) {
        const { syscall, code } = error as NodeJS.ErrnoException;
        items.push({ ...item, result: 'failed', reason: code ? `${syscall ?? 'profile'}: ${code}` : error.message });
        continue;
      }
      if (item.id === 'node-pty-rebuild' && fs.readiness.platform === 'win32') {
        items.push({ ...item, result: 'failed', reason: windowsDoctorText().pty_reinstall });
        continue;
      }
      items.push({ ...item, result: 'failed', reason: item.id === 'key-cache-permissions' ? 'could not chmod or recheck cache file' : item.id === 'service-secrets' ? 'could not migrate cache or back up, write or recheck service file' : item.id === 'private-files' ? 'could not chmod or recheck private files' : 'could not back up, write or recheck startup file' });
    }
  }
  return { items, exitCode: items.some((item) => item.result === 'failed') ? 1 : 0 };
}

/**
 * P5 `--fix --yes --sudo`(RFC #20265 · 대표 결정 2026-09-24): «사람 한 줄» 중 `sudo ` 로 시작하는 설치 명령만 대신 친다.
 * ⛔ 암호 없는 sudo(`sudo -n true` 가 0)인 기계에서만 — 대화형 암호가 필요하면 아무것도 안 한다.
 * ⛔ 우리가 만든 처방(계열별 표)만 — 같은 명령은 한 번만 · 한 명령 실패가 다른 명령을 막지 않는다.
 */
export interface SudoFixResult {
  readonly sudoAvailable: boolean;
  readonly runs: Array<{ command: string; result: 'ran' | 'failed' | 'skipped'; detail?: string }>;
  readonly exitCode: number;
}

export function sudoFixCommands(manual: readonly ReadinessItem[]): string[] {
  // ⛔ pyenv 는 sudo 로 깔 수 없다 — `pyenv install` 이 든 처방은 사람 몫(🩸 2026-09-25 amazonlinux:2023 컨테이너에서 셸로 쳐 죽었다).
  // ⛔ 설명문이 섞인 처방(` — ` 로 안내가 이어지는 줄)은 명령이 아니다 — 셸로 치면 문법 오류로 죽는다(2026-09-25 컨테이너 실측).
  return [...new Set(manual.map((item) => item.remedy?.trim() ?? '').filter((remedy) => remedy.startsWith('sudo ') && !remedy.includes(' — ') && !remedy.includes('pyenv install')))];
}

export function applySudoFixes(
  manual: readonly ReadinessItem[],
  deps: {
    run?: (command: string, args: readonly string[]) => { status: number | null; stderr: string };
    /** A terminal is attached: say what needs sudo and why, then ask for the password once instead of skipping. */
    interactive?: boolean;
    say?: (line: string) => void;
    /** Interactive `sudo -v` (password prompt on the terminal). Test seam. */
    authenticate?: () => number | null;
  } = {},
): SudoFixResult {
  const run = deps.run ?? ((command, args) => {
    const r = spawnSync(command, [...args], { encoding: 'utf8', timeout: 1_800_000, stdio: ['ignore', 'pipe', 'pipe'] });
    return { status: r.status, stderr: r.stderr ?? '' };
  });
  let probe = run('sudo', ['-n', 'true']);
  if (probe.status !== 0 && deps.interactive && sudoFixCommands(manual).length > 0) {
    const say = deps.say ?? ((line: string) => { process.stderr.write(`${line}\n`); });
    for (const item of manual.filter((entry) => sudoFixCommands([entry]).length > 0)) say(`Needs sudo — ${item.id}: ${item.evidence} → ${item.remedy}`);
    say('Asking for your sudo password once to run the lines above.');
    (deps.authenticate ?? (() => spawnSync('sudo', ['-v'], { stdio: 'inherit', timeout: 300_000 }).status))();
    probe = run('sudo', ['-n', 'true']);
  }
  if (probe.status !== 0) return { sudoAvailable: false, runs: [], exitCode: 1 };
  const runs = sudoFixCommands(manual).map((command) => {
    // 치기 «전»에 셸에게 «명령인가»를 묻는다 — 문자열 모양으로 거르는 위 가드는 설명문 하나를 놓쳤다
    // (🩸 09-25 GCP debian-12: `… && reinstall elanous (the package must ship …)` → `Syntax error: "(" unexpected` · rc 1).
    const syntax = run('sh', ['-n', '-c', command]);
    if (syntax.status !== 0) return { command, result: 'skipped' as const, detail: 'not a shell command — read it and run the parts by hand' };
    const r = run('sh', ['-c', command]);
    return r.status === 0
      ? { command, result: 'ran' as const }
      : { command, result: 'failed' as const, detail: r.stderr.trim().split('\n').at(-1) ?? String(r.status) };
  });
  return { sudoAvailable: true, runs, exitCode: runs.some((entry) => entry.result === 'failed') ? 1 : 0 };
}

/**
 * D5 `--fix --yes --restart`(RFC doctor-fix · «확인 받고»): 서비스가 «다른 판»으로 돌 때(service-version manual)만
 * 넥서스를 재시작하고 새 `daemonSha` 가 이 코드의 커밋인지 다시 잰다.
 * ⛔ 설치본에서 도는 doctor 만 — 체크아웃이면 재시작해도 설치본 코드가 뜬다(`elanous self-update --restart` 의 몫).
 * ⛔ 재시작은 봇·PTY·진행 중 턴을 끊는다 — 그래서 `--yes` 와 «별개의» 플래그다.
 */
export interface ServiceRestartResult {
  readonly result: 'restarted' | 'skipped' | 'failed';
  readonly reason: string;
  readonly daemonSha?: string;
}

export interface ServiceRestartDeps {
  readiness: ReadinessDeps;
  run?: (command: string, args: readonly string[]) => { status: number | null; stderr: string };
  verify?: (expectedCommit: string) => Promise<{ ok: boolean; daemonSha?: string; reason?: string; unmeasured?: boolean }>;
  uid?: number;
}

export async function applyServiceRestart(deps: ServiceRestartDeps): Promise<ServiceRestartResult> {
  const version = checkReadiness(deps.readiness).items.find((entry) => entry.id === 'service-version');
  if (!version || version.status === 'unknown') return { result: 'skipped', reason: `service version was not measured${version ? ` (${version.evidence})` : ''}` };
  if (version.status === 'ok') return { result: 'skipped', reason: 'the service already runs this code' };
  const prefix = deps.readiness.installPrefix;
  if (typeof prefix !== 'string' || !prefix) {
    return { result: 'skipped', reason: 'doctor runs from a checkout — a restart would load the installed copy, not this code; use `elanous self-update --restart`' };
  }
  const expected = (deps.readiness.codeRevision ?? '').trim();
  const platform = deps.readiness.platform;
  const uid = deps.uid ?? process.getuid?.() ?? 0;
  const command = platform === 'darwin'
    ? { cmd: 'launchctl', args: ['kickstart', '-k', `gui/${uid}/com.elanous.nexus`] }
    : platform === 'linux' ? { cmd: 'systemctl', args: ['--user', 'restart', 'elanous-nexus'] } : undefined;
  if (!command) return { result: 'skipped', reason: `no service restart known for platform ${platform ?? 'unmeasured'}` };
  const refused = deps.run ? null : refuseRealUserService({ command: platform === 'darwin' ? 'launchctl' : 'systemctl' });
  if (refused) return { result: 'skipped', reason: refused };
  const run = deps.run ?? ((cmd, args) => {
    const r = spawnSync(cmd, [...args], { encoding: 'utf8', timeout: 60_000 });
    return { status: r.status, stderr: r.stderr ?? '' };
  });
  const ran = run(command.cmd, command.args);
  if (ran.status !== 0) return { result: 'failed', reason: `${command.cmd} ${command.args.join(' ')} exited ${ran.status}: ${ran.stderr.trim().split('\n').at(-1) ?? ''}` };
  const verify = deps.verify ?? (async (commit: string) => (await import('./self-update.js')).defaultVerifyRestart(commit));
  const checked = await verify(expected);
  if (checked.ok) return { result: 'restarted', reason: `daemonSha ${checked.daemonSha ?? '?'} now matches this code`, ...(checked.daemonSha ? { daemonSha: checked.daemonSha } : {}) };
  return { result: 'failed', reason: `restarted, but ${checked.unmeasured ? 'the new daemon could not be measured' : 'the new daemon does not run this code'}: ${checked.reason ?? 'unknown'}` };
}


// WIN-WSL-UPGRADE-PATH. Only the existing desktop kit can install or resume WSL.
export async function applyWindowsMode(mode: import('../platform/win-mode-switch.js').WindowsModeAction,
  deps: import('../platform/win-mode-switch.js').WindowsModeDeps) {
  const { windowsModeText, runWindowsMode, SwitchRefused } = await import('../platform/win-mode-switch.js');
  const { switchRefusalLine } = await import('../platform/wsl-switch-refusal.js');
  const env = deps.env ?? process.env;
  const text = windowsModeText(env);
  try {
    return await runWindowsMode(mode, deps);
  } catch (error) {
    // The two halves of the copy hand the reason on over stdout: names of keys, never a value.
    if (error instanceof SwitchRefused) return { ok: false, reason: error.refusal.reason, names: error.refusal.names, step: error.refusal.step, line: switchRefusalLine(error.refusal) };
    const reason = mode === 'wsl-transfer' ? 'state-transfer' : mode === 'wsl-receive' ? 'state-import' : mode === 'wsl-chats' ? 'chats-not-moved' : 'state-read';
    return { ok: false, reason, line: text.retry };
  }
}
