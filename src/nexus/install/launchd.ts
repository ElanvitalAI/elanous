// NEXUS · launchd install (Phase N-5 PR ψ)
//
// `elanous nexus install --launchd`:
//   1. Render plist (XML) with KeepAlive{SuccessfulExit=false} + ThrottleInterval=10
//      so launchd respawns on exit ≠ 0 (which includes the 75 graceful-restart code
//      from PR χ) but stays put after `elanous nexus --stop` (exit 0).
//   2. Write to ~/Library/LaunchAgents/com.elanous.nexus.plist (mode 0o600 —
//      EnvironmentVariables 가 provider API 키를 담으므로 소유자 전용).
//   3. (default) `launchctl bootstrap gui/<uid> <plist>` — load + start.
//      `--no-start` skips the bootstrap call.
//
// `elanous nexus uninstall --launchd`:
//   1. `launchctl bootout gui/<uid>/<label>` (idempotent — bootout failure on
//       missing unit is treated as success).
//   2. Remove the plist file.
//
// `elanous nexus status --launchd` / statusLaunchd():
//   - `launchctl print gui/<uid>/<label>` → parse 'state = ' for running/loaded.
//
// Cross-platform guard: `installLaunchd({ platformOverride: 'linux' })` returns
// `{ outcome: 'not-supported', reason }` so callers + tests don't need a real
// macOS host.

import { chmodSync, existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join as joinPath } from 'node:path';
import { nexusLogsDir } from '../paths.js';
import { runCli as defaultRunCli, type RunCli } from '../config/secrets/cli-helper.js';
import { debug } from '../../debug/log.js';
import { refuseRealUserService } from '../../instance/real-user-service.js';
import { PROVIDER_ENV_SPEC, summarizeAuxiliaryAiEnv, type AuxiliaryAiEnvVar } from '../../setup/llm-env-detect.js';
import { elanousBinDir, elanousHomeDir, elanousStateDir } from '../../instance/cli-bin.js';
import { stateDirSourceForChild } from '../../agent/identity-env.js';
import { installedDesktopBundleIds } from './desktop-app.js';
import { startupBun } from './own-bun.js';
import { launchdTimeoutArguments } from '../../auth/launchd.js';
import { holdService } from '../../process/service-hold.js';
import { getElanousConfigDir } from '../../elanous-config-dir.js';
import { loadNexusPortPolicy, type NexusPortPolicy } from '../universe-ports.js';

export const LAUNCHD_LABEL = 'com.elanous.nexus';
export const LAUNCHD_DEFAULT_THROTTLE_SECONDS = 10;
/** Without it macOS treats the daemon and every run it starts as background work. On HQ 12-23 ten busy processes got 24 to 27 of 40 CPU
 *  seconds that way and 39 with this value, while 41% of the CPU was idle. `launchctl kickstart` keeps the old value: bootout, then bootstrap. */
export const LAUNCHD_PROCESS_TYPE = 'Interactive';

export interface RenderLaunchdPlistOpts {
  label?: string;
  /** ProgramArguments — first element is the executable. */
  command: string[];
  workingDirectory: string;
  stdoutPath: string;
  stderrPath: string;
  throttleSeconds?: number;
  env?: Record<string, string>;
  /** launchd ProcessType. Absent = no key (launchd's background default). */
  processType?: 'Interactive';
  /**
   * MAC-BACKGROUND-ITEM-ELANOUS-NAME — bundle ids of the Elanous desktop app. macOS 13+ shows the app's name in
   * Login Items and the «can run in the background» notice instead of the executable's signer. Empty/absent → no key.
   */
  associatedBundleIds?: readonly string[];
}

export function renderLaunchdPlist(opts: RenderLaunchdPlistOpts): string {
  const label = opts.label ?? LAUNCHD_LABEL;
  const throttle = opts.throttleSeconds ?? LAUNCHD_DEFAULT_THROTTLE_SECONDS;
  const args = launchdTimeoutArguments(opts.command).map((a) => `    <string>${escapeXml(a)}</string>`).join('\n');
  const envEntries = Object.entries(opts.env ?? {});
  const envBlock = envEntries.length === 0
    ? ''
    : '  <key>EnvironmentVariables</key>\n  <dict>\n' +
      envEntries
        .map(([k, v]) => `    <key>${escapeXml(k)}</key>\n    <string>${escapeXml(v)}</string>`)
        .join('\n') +
      '\n  </dict>\n';
  const processType = opts.processType ? `  <key>ProcessType</key>\n  <string>${opts.processType}</string>\n` : '';
  const associated = opts.associatedBundleIds ?? [];
  const associatedBlock = associated.length === 0
    ? ''
    : '  <key>AssociatedBundleIdentifiers</key>\n  <array>\n' +
      associated.map((id) => `    <string>${escapeXml(id)}</string>`).join('\n') +
      '\n  </array>\n';
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${escapeXml(label)}</string>
${associatedBlock}  <key>ProgramArguments</key>
  <array>
${args}
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <dict>
    <key>SuccessfulExit</key>
    <false/>
  </dict>
  <key>ThrottleInterval</key>
  <integer>${throttle}</integer>
${processType}  <key>WorkingDirectory</key>
  <string>${escapeXml(opts.workingDirectory)}</string>
  <key>StandardOutPath</key>
  <string>${escapeXml(opts.stdoutPath)}</string>
  <key>StandardErrorPath</key>
  <string>${escapeXml(opts.stderrPath)}</string>
${envBlock}</dict>
</plist>
`;
}

function escapeXml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export interface LaunchdEnvironment {
  platform: NodeJS.Platform;
  uid: number;
  plistDir: string;
  plistPath: string;
  label: string;
  workingDirectory: string;
  stdoutPath: string;
  stderrPath: string;
  command: string[];
  /** Installed desktop app bundle ids (darwin only) — empty on a CLI-only install. */
  associatedBundleIds: string[];
  bootstrapTarget: string;
  serviceTarget: string;
}

export interface LaunchdOpts {
  platformOverride?: NodeJS.Platform;
  uid?: number;
  label?: string;
  command?: string[];
  workingDirectory?: string;
  plistDir?: string;
  /** Override `nexusLogsDir()`-derived stdout/stderr paths. */
  stdoutPath?: string;
  stderrPath?: string;
  throttleSeconds?: number;
  env?: Record<string, string>;
  /** Override the installed-desktop-app probe (tests · special installs). Default: read the app's Info.plist. */
  associatedBundleIds?: string[];
  /** Skip the launchctl bootstrap call (writes plist only). */
  noStart?: boolean;
  runCli?: RunCli;
  writePlist?: (path: string, body: string) => void;
  readPlist?: (path: string) => string | null;
  /** Override interactive TTY detection (tests · headless callers). */
  isInteractive?: boolean;
  /** Prompt callback when a running service belongs to a different home. Return true to replace, false to keep unchanged. */
  askReplaceOtherHome?: (conflict: OtherHomeServiceConflict) => Promise<boolean>;
  /** Optional sink to record why a headless installation stopped. */
  recordReason?: (reason: string) => void;
  /** Override the Nexus port in generated ProgramArguments (defaults to nexus-ports.yaml production.nexus). */
  port?: number;
  /** Override the nexus-ports.yaml path (tests / sim worlds). */
  policyPath?: string;
  /** Override the failure-inbox state root used when recording plist drift incidents. */
  failureInboxRoot?: string;
}

export function resolveLaunchdEnvironment(opts: LaunchdOpts = {}): LaunchdEnvironment {
  const platform = opts.platformOverride ?? process.platform;
  const uid = opts.uid ?? (typeof process.getuid === 'function' ? process.getuid() : 0);
  const label = opts.label ?? LAUNCHD_LABEL;
  const plistDir = opts.plistDir ?? joinPath(homedir(), 'Library', 'LaunchAgents');
  const plistPath = joinPath(plistDir, `${label}.plist`);
  const port = opts.command ? undefined : (opts.port ?? loadNexusPortPolicy(opts.policyPath).production.nexus);
  const command = opts.command ?? nexusRunCommand(undefined, undefined, undefined, port);
  const workingDirectory = opts.workingDirectory ?? defaultServiceWorkingDirectory();
  const stdoutPath = opts.stdoutPath ?? joinPath(nexusLogsDir(), 'nexus-stdout.log');
  const stderrPath = opts.stderrPath ?? joinPath(nexusLogsDir(), 'nexus-stderr.log');
  const associatedBundleIds = opts.associatedBundleIds ?? (platform === 'darwin' ? installedDesktopBundleIds() : []);
  return {
    platform,
    uid,
    plistDir,
    plistPath,
    label,
    workingDirectory,
    stdoutPath,
    stderrPath,
    command,
    associatedBundleIds,
    bootstrapTarget: `gui/${uid}`,
    serviceTarget: `gui/${uid}/${label}`,
  };
}

/**
 * 서비스의 작업 폴더 기본값.
 * - 체크아웃에서 install → 그 트리(데몬의 git SHA(daemonSha)·상대경로가 정확해진다 · homedir 이면 rev-parse 실패).
 * - **설치본**에서 install → 홈(systemd 와 같다). 설치본의 판은 `install.json` 이 말하므로 트리가 필요 없고,
 *   cwd 를 쓰면 «install 을 친 폴더»가 박힌다 — 🩸 09-26 운영 plist 가 사람 작업 트리(pilot)를 가리켰다(로드맵 09-26 P: pilot 의존 완전 제거).
 */
export function defaultServiceWorkingDirectory(
  script: string | undefined = process.argv[1],
  cwd: string = process.cwd(),
  home: string = homedir(),
): string {
  const installed = !!script && script.includes('/node_modules/elanous/') && /\/(versions\/[^/]+|current)\/node_modules\//.test(script);
  return installed ? home : cwd;
}

function defaultCommand(): string[] {
  return nexusRunCommand();
}

/**
 * 서비스 파일(launchd · systemd)에 박을 `nexus run` 명령.
 * launchd·systemd 는 최소 PATH 로 띄운다 — bare `elanous` 를 못 찾아 exec 가 실패한다(launchd status 78 ·
 * systemd 는 `/usr/bin` 등 고정 경로에서만 찾는다). 그래서 인터프리터(process.execPath) ⊕ 스크립트 절대경로.
 * 🩸 2026-09-24: bun 은 argv[1] 을 «실경로»로 준다 — 설치본이면 `…/versions/<판>/node_modules/elanous/bin/elanous.mjs`.
 *    그 경로를 박으면 야간 설치가 새 판을 깔아도 데몬은 영영 옛 판으로 뜨고, 그 판이 정리되면 못 뜬다.
 *    ⇒ 설치본이면 고정 경로 `…/current/node_modules/elanous/…` 로 바꾼다.
 */
export function nexusRunCommand(
  execPath: string = startupBun(),
  script: string | undefined = process.argv[1],
  exists: (p: string) => boolean = existsSync,
  port: number = loadNexusPortPolicy().production.nexus,
): string[] {
  const base = execPath && script
    ? [execPath, stableInstalledScriptPath(script, exists), 'nexus', 'run']
    : ['elanous', 'nexus', 'run']; // fallback (테스트/비정상 argv)
  return [...base, '--port', String(port)];
}

/** `…/versions/<판>/node_modules/elanous/<rest>` → `…/current/node_modules/elanous/<rest>` (current 가 있을 때만). */
export function stableInstalledScriptPath(script: string, exists: (p: string) => boolean = existsSync): string {
  const m = /^(.*)\/versions\/[^/]+\/(node_modules\/elanous\/.*)$/.exec(script);
  if (!m) return script;
  const stable = `${m[1]}/current/${m[2]}`;
  return exists(stable) ? stable : script;
}

export function providerSecretNames(): string[] {
  // 여러 provider 가 같은 키를 쓴다(예: OPENAI_API_KEY) — 이름은 한 번만.
  return [...new Set(PROVIDER_ENV_SPEC.flatMap((spec) => [spec.primaryKeyEnv, ...(spec.aliasKeyEnvs ?? [])]).filter((n): n is string => Boolean(n)))];
}

export function defaultServiceEnv(sourceEnv: NodeJS.ProcessEnv = process.env, home: string = homedir()): Record<string, string> {
  // launchd/systemd 최소 PATH 보완 — ELANOUS_HOME(설치 뿌리) · ELANOUS_STATE_DIR(상태 뿌리)를 표준 env로 기록하고
  // $ELANOUS_HOME/bin 을 PATH 앞에 두어 데몬 자식이 eln/els 를 찾게 한다(ELANOUS-ENV-ROOTS).
  const installRoot = elanousHomeDir(sourceEnv, home);
  const stateRoot = elanousStateDir(sourceEnv, home);
  const binDir = elanousBinDir(sourceEnv, home);
  const env: Record<string, string> = {
    HOME: home,
    ELANOUS_HOME: installRoot,
    ELANOUS_STATE_DIR: stateRoot,
    ELANOUS_STATE_DIR_SOURCE: stateDirSourceForChild(stateRoot, sourceEnv),
  };
  const basePath = sourceEnv.PATH?.trim() ?? '';
  const pathParts = basePath ? basePath.split(':').filter(Boolean) : [];
  if (!pathParts.includes(binDir)) pathParts.unshift(binDir);
  env.PATH = pathParts.join(':');
  // ★ provider «비밀이 아닌» 설정(모델·base URL)만 plist/unit 로 스냅샷한다.
  //   ⛔ 2026-09-24 (재시작 최소화 RFC S1) — 키는 더 이상 plist 에 굽지 않는다. 07-22 처방(「launchd 는 셸 env 를
  //   못 봐 데몬이 키 없이 떠 401」)은 이제 데몬 부팅의 `hydrateEnvFromKeyCache`(키 캐시 → env · `#20109`)가 맡고,
  //   install 은 셸에만 있던 키를 키 캐시(600)로 옮긴다(`persistProviderKeysToCache`). 굽던 판의 결손 = 평문 비밀 ⊕
  //   키 회전 뒤 «옛 키» 고정(운영에서 xAI 가 실제로 캐시와 달랐다).
  const secrets = new Set(providerSecretNames());
  for (const spec of PROVIDER_ENV_SPEC) {
    for (const name of [spec.modelEnv, spec.baseUrlEnv]) {
      if (!name || name in env || secrets.has(name)) continue;
      const val = sourceEnv[name]?.trim();
      if (val) env[name] = val;
    }
  }
  return env;
}

function defaultEnv(): Record<string, string> {
  return defaultServiceEnv();
}

export interface KeyCachePersistResult {
  /** 셸 env 에만 있어서 키 캐시에 새로 쓴 이름. */
  written: string[];
  /** 캐시에 이미 있는데 셸 env 와 값이 다른 이름 — 캐시를 덮지 않는다(데몬은 캐시를 쓴다). */
  differs: string[];
}

/** install 시점 셸 env 의 provider 키를 키 캐시(`~/.cache/<소문자 이름>` · 600)로 — 값은 반환·로그하지 않는다. */
export function persistProviderKeysToCache(
  env: NodeJS.ProcessEnv = process.env,
  dir: string = env.ELANOUS_KEY_CACHE_DIR?.trim() || joinPath(homedir(), '.cache'),
): KeyCachePersistResult {
  const written: string[] = [];
  const differs: string[] = [];
  for (const name of providerSecretNames()) {
    const val = env[name]?.trim();
    if (!val) continue;
    const path = joinPath(dir, name.toLowerCase());
    let cached = '';
    try { cached = readFileSync(path, 'utf8').trim().replace(/^["']|["']$/g, ''); } catch { /* 없음 */ }
    if (!cached) {
      mkdirSync(dir, { recursive: true });
      writeFileSync(path, `${val}\n`, { mode: 0o600 });
      chmodSync(path, 0o600);
      written.push(name);
    } else if (cached !== val) {
      differs.push(name);
    }
  }
  return { written, differs };
}

export interface AuxiliaryAiEnvNotice {
  vars: AuxiliaryAiEnvVar[];
}

export function auxiliaryAiEnvNotice(env: NodeJS.ProcessEnv = process.env): AuxiliaryAiEnvNotice | undefined {
  const vars = summarizeAuxiliaryAiEnv(env);
  return vars.length > 0 ? { vars } : undefined;
}

export function renderAuxiliaryAiEnvNotice(notice: AuxiliaryAiEnvNotice): string[] {
  return [
    `         ${notice.vars.length} auxiliary AI key${notice.vars.length === 1 ? '' : 's'} were found in this shell but are not added to the launchd plist, so the daemon cannot access them:`,
    ...notice.vars.map(({ name, usedBy }) => `         ${name} (${usedBy})`),
    '         Review each integration’s supported setup if you want the daemon to use these keys.',
  ];
}

export interface RunningLaunchdServiceInfo {
  loaded: boolean;
  running: boolean;
  pid?: number;
  plistPath?: string;
  home?: string;
  elanousHome?: string;
  stateDir?: string;
  workingDirectory?: string;
  /** The settings file of the running service was read. */
  settingsRead?: boolean;
}

export interface OtherHomeServiceConflict {
  label: string;
  running: RunningLaunchdServiceInfo;
  targetHome: string;
  targetElanousHome?: string;
  targetStateDir?: string;
  targetPlistPath: string;
  mismatches: string[];
}

export type InstallOutcome =
  | { outcome: 'installed'; plistPath: string; bootstrapped: boolean; env: LaunchdEnvironment; auxiliaryAiEnvNotice?: AuxiliaryAiEnvNotice; keyCache?: KeyCachePersistResult }
  | { outcome: 'skipped-other-home'; reason: string; headless: boolean; running: RunningLaunchdServiceInfo; targetHome: string; plistPath: string }
  | { outcome: 'not-supported' | 'refused'; reason: string }
  | { outcome: 'error'; reason: string; plistPath?: string };

function normalizeDirPath(p: string): string {
  const trimmed = p.trim();
  if (trimmed === '/') return '/';
  return trimmed.replace(/\/+$/, '');
}

function unescapeXml(s: string): string {
  return s
    .replace(/&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&gt;/g, '>')
    .replace(/&lt;/g, '<')
    .replace(/&amp;/g, '&');
}

function parsePlistConfig(xml: string): { home?: string; elanousHome?: string; stateDir?: string; workingDirectory?: string } {
  const out: { home?: string; elanousHome?: string; stateDir?: string; workingDirectory?: string } = {};
  const wdMatch = /<key>WorkingDirectory<\/key>\s*<string>([^<]*)<\/string>/.exec(xml);
  if (wdMatch?.[1]) out.workingDirectory = unescapeXml(wdMatch[1]);
  const envMatch = /<key>EnvironmentVariables<\/key>\s*<dict>([\s\S]*?)<\/dict>/.exec(xml);
  if (envMatch?.[1]) {
    const pairRe = /<key>([^<]+)<\/key>\s*<string>([^<]*)<\/string>/g;
    let m: RegExpExecArray | null;
    while ((m = pairRe.exec(envMatch[1])) !== null) {
      const key = unescapeXml(m[1]!);
      const val = unescapeXml(m[2]!);
      if (key === 'HOME') out.home = val;
      else if (key === 'ELANOUS_HOME') out.elanousHome = val;
      else if (key === 'ELANOUS_STATE_DIR') out.stateDir = val;
    }
  }
  return out;
}

function parseLaunchctlPrint(stdout: string): RunningLaunchdServiceInfo {
  const stateMatch = stdout.match(/state\s*=\s*(\S+)/);
  const pidMatch = stdout.match(/pid\s*=\s*(\d+)/);
  const pathMatch = stdout.match(/^\s*path\s*=\s*(.+)$/m);
  const wdMatch = stdout.match(/^\s*working directory\s*=\s*(.+)$/m);
  const info: RunningLaunchdServiceInfo = {
    loaded: true,
    running: stateMatch?.[1] === 'running',
  };
  if (pidMatch) info.pid = parseInt(pidMatch[1]!, 10);
  if (pathMatch?.[1]?.trim()) info.plistPath = pathMatch[1].trim();
  if (wdMatch?.[1]?.trim()) info.workingDirectory = wdMatch[1].trim();

  const envBlockMatch = stdout.match(/environment\s*=\s*\{([\s\S]*?)\}/);
  if (envBlockMatch?.[1]) {
    for (const line of envBlockMatch[1].split('\n')) {
      const kv = /^\s*([A-Za-z0-9_]+)\s*=>\s*(.+?)\s*$/.exec(line);
      if (!kv) continue;
      if (kv[1] === 'HOME') info.home = kv[2]!;
      else if (kv[1] === 'ELANOUS_HOME') info.elanousHome = kv[2]!;
      else if (kv[1] === 'ELANOUS_STATE_DIR') info.stateDir = kv[2]!;
    }
  }
  return info;
}

function defaultReadPlist(path: string): string | null {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return null;
  }
}

export async function inspectRunningLaunchdService(
  env: LaunchdEnvironment,
  opts: Pick<LaunchdOpts, 'runCli' | 'readPlist'> = {},
): Promise<RunningLaunchdServiceInfo> {
  const cli = opts.runCli ?? defaultRunCli;
  const printResult = await cli(['launchctl', 'print', env.serviceTarget]).catch(() => ({
    exitCode: 1,
    stdout: '',
    stderr: '',
  }));
  if (printResult.exitCode !== 0) {
    return { loaded: false, running: false };
  }
  const info = parseLaunchctlPrint(printResult.stdout || '');
  const readPlist = opts.readPlist ?? defaultReadPlist;
  // Let the reader decide whether the fallback exists, including injected readers.
  const configPath = info.plistPath ?? env.plistPath;
  const xml = readPlist(configPath);
  if (xml) {
    info.settingsRead = /<plist[\s>]/.test(xml);
    const parsed = parsePlistConfig(xml);
    if (parsed.home && !info.home) info.home = parsed.home;
    if (parsed.elanousHome && !info.elanousHome) info.elanousHome = parsed.elanousHome;
    if (parsed.stateDir && !info.stateDir) info.stateDir = parsed.stateDir;
    if (parsed.workingDirectory && !info.workingDirectory) info.workingDirectory = parsed.workingDirectory;
  }
  return info;
}

export function detectOtherHomeConflict(
  label: string,
  running: RunningLaunchdServiceInfo,
  targetPlistPath: string,
  targetServiceEnv: Record<string, string>,
  fallbackHome: string = homedir(),
): OtherHomeServiceConflict | null {
  if (!running.loaded) return null;
  const targetHome = normalizeDirPath(targetServiceEnv.HOME ?? fallbackHome);
  const targetElanousHome = targetServiceEnv.ELANOUS_HOME ? normalizeDirPath(targetServiceEnv.ELANOUS_HOME) : undefined;
  const targetStateDir = targetServiceEnv.ELANOUS_STATE_DIR ? normalizeDirPath(targetServiceEnv.ELANOUS_STATE_DIR) : undefined;
  const normTargetPlist = normalizeDirPath(targetPlistPath);

  const mismatches: string[] = [];
  if (running.home && normalizeDirPath(running.home) !== targetHome) {
    mismatches.push(`HOME=${running.home} (current: ${targetHome})`);
  }
  if (running.elanousHome && targetElanousHome && normalizeDirPath(running.elanousHome) !== targetElanousHome) {
    mismatches.push(`ELANOUS_HOME=${running.elanousHome} (current: ${targetElanousHome})`);
  }
  if (running.stateDir && targetStateDir && normalizeDirPath(running.stateDir) !== targetStateDir) {
    mismatches.push(`ELANOUS_STATE_DIR=${running.stateDir} (current: ${targetStateDir})`);
  }
  if (running.plistPath && normalizeDirPath(running.plistPath) !== normTargetPlist) {
    mismatches.push(`plist=${running.plistPath} (current: ${normTargetPlist})`);
  }
  if (mismatches.length === 0) return null;
  return {
    label,
    running,
    targetHome,
    ...(targetElanousHome ? { targetElanousHome } : {}),
    ...(targetStateDir ? { targetStateDir } : {}),
    targetPlistPath: normTargetPlist,
    mismatches,
  };
}

async function defaultAskReplaceOtherHome(conflict: OtherHomeServiceConflict): Promise<boolean> {
  const { createInterface } = await import('node:readline/promises');
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = await rl.question(
      `launchd service ${conflict.label} is already running for another home (${conflict.mismatches.join(', ')}). Replace it with ${conflict.targetHome}? [y/N] `,
    );
    return /^(?:y|yes)$/i.test(answer.trim());
  } finally {
    rl.close();
  }
}

/** A caller that gives its own folder for the settings file and its own launchctl (or starts nothing) reaches nothing real. */
function refusal(opts: LaunchdOpts): string | null {
  if ((opts.plistDir || opts.writePlist) && (opts.runCli || opts.noStart)) return null;
  const reason = refuseRealUserService({ command: 'launchctl' });
  if (reason) {
    opts.recordReason?.(reason);
    debug.log('nexus.install.launchd.refused', LAUNCHD_LABEL, { reason });
  }
  return reason;
}

export async function installLaunchd(opts: LaunchdOpts = {}): Promise<InstallOutcome> {
  const env = resolveLaunchdEnvironment(opts);
  if (env.platform !== 'darwin') {
    return { outcome: 'not-supported', reason: `launchd install is macOS-only (current: ${env.platform})` };
  }
  const refused = refusal(opts);
  if (refused) return { outcome: 'refused', reason: refused };
  const serviceEnv = opts.env ?? defaultEnv();
  const running = await inspectRunningLaunchdService(env, opts);
  // Not known whose it is: replacing it could stop the Elanous of another home. The person gets the two commands that settle it.
  if (running.loaded && !running.home) {
    const problem = running.settingsRead ? 'does not identify its home' : 'could not be read';
    const reason = `Elanous is already running in the background on this Mac, but its settings file (${running.plistPath ?? env.plistPath}) ${problem}, so it is not clear whose it is. Nothing was changed.\n`
      + `See what is running: launchctl print ${env.serviceTarget}\n`
      + `If it is yours, stop it and install again: launchctl bootout ${env.serviceTarget} && elanous nexus install --launchd`;
    opts.recordReason?.(reason);
    if (debug.enabled) debug.log('nexus.install.launchd.owner-unread', env.plistPath, { running });
    return { outcome: 'error', reason, plistPath: env.plistPath };
  }
  const conflict = detectOtherHomeConflict(env.label, running, env.plistPath, serviceEnv);
  if (conflict) {
    const interactive = opts.isInteractive ?? (process.stdin.isTTY === true && process.stdout.isTTY === true);
    if (!interactive) {
      const reason = `launchd service ${env.label} is already running for another home (${conflict.mismatches.join(', ')}); headless installation left it unchanged`;
      opts.recordReason?.(reason);
      if (debug.enabled) {
        debug.log('nexus.install.launchd.other-home-skipped', env.plistPath, { reason, running, targetHome: conflict.targetHome });
      }
      return {
        outcome: 'skipped-other-home',
        reason,
        headless: true,
        running,
        targetHome: conflict.targetHome,
        plistPath: env.plistPath,
      };
    }
    const ask = opts.askReplaceOtherHome ?? defaultAskReplaceOtherHome;
    const proceed = await ask(conflict);
    if (!proceed) {
      const reason = `launchd service ${env.label} is already running for another home (${conflict.mismatches.join(', ')}); kept existing service unchanged`;
      opts.recordReason?.(reason);
      if (debug.enabled) {
        debug.log('nexus.install.launchd.other-home-declined', env.plistPath, { reason, running, targetHome: conflict.targetHome });
      }
      return {
        outcome: 'skipped-other-home',
        reason,
        headless: false,
        running,
        targetHome: conflict.targetHome,
        plistPath: env.plistPath,
      };
    }
  }

  const notice = auxiliaryAiEnvNotice();
  // 명시 env 를 준 호출(시험·특수 설치)은 셸 키를 건드리지 않는다.
  const keyCache = opts.env ? undefined : persistProviderKeysToCache();

  const plistBody = renderLaunchdPlist({
    label: env.label,
    processType: LAUNCHD_PROCESS_TYPE,
    command: env.command,
    workingDirectory: env.workingDirectory,
    stdoutPath: env.stdoutPath,
    stderrPath: env.stderrPath,
    ...(opts.throttleSeconds !== undefined ? { throttleSeconds: opts.throttleSeconds } : {}),
    env: serviceEnv,
    associatedBundleIds: env.associatedBundleIds,
  });

  const writePlist = opts.writePlist ?? defaultWritePlist;
  try {
    writePlist(env.plistPath, plistBody);
    if (debug.enabled) {
      debug.log('nexus.install.launchd.write', env.plistPath, { label: env.label });
    }
  } catch (err) {
    return { outcome: 'error', reason: `failed to write plist: ${(err as Error).message}`, plistPath: env.plistPath };
  }

  if (opts.noStart) {
    return { outcome: 'installed', plistPath: env.plistPath, bootstrapped: false, env, ...(notice ? { auxiliaryAiEnvNotice: notice } : {}), ...(keyCache ? { keyCache } : {}) };
  }

  const cli = opts.runCli ?? defaultRunCli;
  // Idempotent bootstrap: if it's already loaded, bootout first, then bootstrap.
  // launchctl returns non-zero when the unit isn't loaded — silent recovery.
  // The open desktop app must not load it again between the two commands.
  const release = opts.runCli ? () => {} : holdService(getElanousConfigDir(), 'service install');
  let result: Awaited<ReturnType<typeof cli>>;
  try {
  await cli(['launchctl', 'bootout', env.serviceTarget]).catch(() => undefined);
  // bootout 은 서비스 종료를 비동기로 진행 — 곧바로 bootstrap 하면 아직 로드된
  // 상태와 충돌해 exit 5(Input/output error) 가 난다. 짧게 대기 후 진행(최초
  // install 은 bootout 이 no-op 이라 이 대기가 무해).
  await new Promise((resolve) => setTimeout(resolve, 800));
  result = await cli(['launchctl', 'bootstrap', env.bootstrapTarget, env.plistPath]);
  } finally { release(); }
  if (result.exitCode !== 0) {
    return {
      outcome: 'error',
      reason: `launchctl bootstrap exit ${result.exitCode}: ${result.stderr.trim() || result.stdout.trim()}`,
      plistPath: env.plistPath,
    };
  }
  // WORLD-REGISTRY: an elanous installer registers what it bootstrapped (fail-open — never fails the install).
  try { (require('../../resource-ledger/world-register.js') as typeof import('../../resource-ledger/world-register.js')).registerLaunchdQuietly({ label: LAUNCHD_LABEL, plist: env.plistPath, purpose: 'nexus daemon', owner: 'TC' }); } catch { /* fail-open */ }
  return { outcome: 'installed', plistPath: env.plistPath, bootstrapped: true, env, ...(notice ? { auxiliaryAiEnvNotice: notice } : {}), ...(keyCache ? { keyCache } : {}) };
}

export type UninstallOutcome =
  | { outcome: 'uninstalled'; plistPath: string; removedFile: boolean; bootedOut: boolean }
  | { outcome: 'not-supported' | 'refused'; reason: string }
  | { outcome: 'not-installed'; plistPath: string }
  | { outcome: 'error'; reason: string; plistPath?: string };

export async function uninstallLaunchd(opts: LaunchdOpts = {}): Promise<UninstallOutcome> {
  const env = resolveLaunchdEnvironment(opts);
  if (env.platform !== 'darwin') {
    return { outcome: 'not-supported', reason: `launchd install is macOS-only (current: ${env.platform})` };
  }
  const refused = refusal(opts);
  if (refused) return { outcome: 'refused', reason: refused };

  const cli = opts.runCli ?? defaultRunCli;
  const bootoutResult = await cli(['launchctl', 'bootout', env.serviceTarget]).catch((err) => ({
    exitCode: 1,
    stdout: '',
    stderr: (err as Error).message,
  }));
  // Bootout exit code 36 = "Unknown service" (not loaded) — treat as success.
  const bootedOut = bootoutResult.exitCode === 0;

  const writePlist = opts.writePlist; // tests can stub remove via this
  let removedFile = false;
  if (existsSync(env.plistPath)) {
    if (writePlist) {
      // tests using writePlist stub get a synthetic remove signal.
      try { unlinkSync(env.plistPath); removedFile = true; } catch { /* ignore */ }
    } else {
      try { unlinkSync(env.plistPath); removedFile = true; } catch (err) {
        return { outcome: 'error', reason: `failed to remove plist: ${(err as Error).message}`, plistPath: env.plistPath };
      }
    }
  } else if (!bootedOut) {
    return { outcome: 'not-installed', plistPath: env.plistPath };
  }

  return { outcome: 'uninstalled', plistPath: env.plistPath, removedFile, bootedOut };
}

export type LaunchdPlistPortDriftResult =
  | { status: 'missing'; plistPath: string; expectedPort: number }
  | { status: 'unreadable'; plistPath: string; expectedPort: number; error: string }
  | { status: 'ok'; plistPath: string; port: number; expectedPort: number }
  | {
      status: 'drift';
      plistPath: string;
      installedPort: number | null;
      rawPort?: string;
      expectedPort: number;
      action: 'warn' | 'refuse';
      incidentId?: string;
    };

export function parsePlistProgramArguments(xml: string): string[] {
  const arrMatch = /<key>ProgramArguments<\/key>\s*<array>([\s\S]*?)<\/array>/.exec(xml);
  if (!arrMatch?.[1]) return [];
  const args: string[] = [];
  const itemRe = /<string>([^<]*)<\/string>/g;
  let m: RegExpExecArray | null;
  while ((m = itemRe.exec(arrMatch[1])) !== null) {
    args.push(unescapeXml(m[1]!));
  }
  return args;
}

export function parsePlistNexusPort(xml: string): { present: boolean; port: number | null; raw?: string } {
  const args = parsePlistProgramArguments(xml);
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!;
    if (arg === '--port') {
      const raw = args[i + 1];
      const n = raw !== undefined && /^\d+$/.test(raw) ? Number(raw) : NaN;
      return {
        present: true,
        port: Number.isInteger(n) && n > 0 && n < 65536 ? n : null,
        ...(raw !== undefined ? { raw } : {}),
      };
    }
    if (arg.startsWith('--port=')) {
      const raw = arg.slice('--port='.length);
      const n = /^\d+$/.test(raw) ? Number(raw) : NaN;
      return {
        present: true,
        port: Number.isInteger(n) && n > 0 && n < 65536 ? n : null,
        raw,
      };
    }
  }
  return { present: false, port: null };
}

/**
 * Inspect an installed `com.elanous.nexus` launchd plist against `nexus-ports.yaml`.
 * When the installed plist's `--port` differs from `production.nexus` (or is missing),
 * logs `nexus.port-policy` `plist-drift` and records an incident in `failure-inbox`.
 */
export function checkInstalledLaunchdPlistDrift(opts: {
  plistPath?: string;
  label?: string;
  policy?: NexusPortPolicy;
  policyPath?: string;
  failureInboxRoot?: string;
  now?: number;
  readPlist?: (path: string) => string | null;
} = {}): LaunchdPlistPortDriftResult {
  const label = opts.label ?? LAUNCHD_LABEL;
  const plistPath = opts.plistPath ?? joinPath(homedir(), 'Library', 'LaunchAgents', `${label}.plist`);
  const policy = opts.policy ?? loadNexusPortPolicy(opts.policyPath);
  const expectedPort = policy.production.nexus;

  let xml: string | null;
  if (opts.readPlist) {
    try {
      xml = opts.readPlist(plistPath);
    } catch (err) {
      return { status: 'unreadable', plistPath, expectedPort, error: (err as Error).message };
    }
    if (xml === null) return { status: 'missing', plistPath, expectedPort };
  } else {
    if (!existsSync(plistPath)) return { status: 'missing', plistPath, expectedPort };
    try {
      xml = readFileSync(plistPath, 'utf8');
    } catch (err) {
      return { status: 'unreadable', plistPath, expectedPort, error: (err as Error).message };
    }
  }

  const parsed = parsePlistNexusPort(xml);
  if (parsed.present && parsed.port === expectedPort) {
    return { status: 'ok', plistPath, port: parsed.port, expectedPort };
  }

  const retired = parsed.port !== null && policy.production.retired.includes(parsed.port);
  if (debug.enabled) {
    debug.log('nexus.port-policy', 'plist-drift', {
      plistPath,
      installedPort: parsed.port,
      rawPort: parsed.raw ?? null,
      expectedPort,
      retired,
      action: policy.on_mismatch,
    });
  }

  const inboxRoot = opts.failureInboxRoot ?? elanousStateDir();
  // The failure inbox pulls in the fleet conductor; load it only when a drift needs recording.
  const { recordFailure } = require('../../kit/failure-inbox/index.js') as typeof import('../../kit/failure-inbox/index.js');
  const incidentId = recordFailure(
    `Installed launchd plist ${label} port drifted (${parsed.raw ?? parsed.port ?? 'missing'} != policy ${expectedPort})`,
    {
      kind: 'host',
      ref: `launchd-plist-port:${label}`,
      signature: `launchd-plist-port-drift:${label}:${expectedPort}`,
      by: 'NEXUS-PORT-POLICY',
      evidence: JSON.stringify({
        plistPath,
        installedPort: parsed.port,
        rawPort: parsed.raw ?? null,
        expectedPort,
        retired,
        action: policy.on_mismatch,
      }),
    },
    inboxRoot,
    opts.now ?? Date.now(),
    'observe',
  );

  return {
    status: 'drift',
    plistPath,
    installedPort: parsed.port,
    ...(parsed.raw !== undefined ? { rawPort: parsed.raw } : {}),
    expectedPort,
    action: policy.on_mismatch,
    incidentId,
  };
}

export type StatusOutcome =
  | { outcome: 'running'; plistPath: string; loaded: true; pid?: number; raw: string; plistDrift?: LaunchdPlistPortDriftResult }
  | { outcome: 'loaded'; plistPath: string; loaded: true; raw: string; plistDrift?: LaunchdPlistPortDriftResult }
  | { outcome: 'not-loaded'; plistPath: string; plistDrift?: LaunchdPlistPortDriftResult }
  | { outcome: 'not-supported'; reason: string }
  | { outcome: 'error'; reason: string };

export async function statusLaunchd(opts: LaunchdOpts = {}): Promise<StatusOutcome> {
  const env = resolveLaunchdEnvironment(opts);
  if (env.platform !== 'darwin') {
    return { outcome: 'not-supported', reason: `launchd install is macOS-only (current: ${env.platform})` };
  }

  let plistDrift: LaunchdPlistPortDriftResult | undefined;
  try {
    const checked = checkInstalledLaunchdPlistDrift({
      plistPath: env.plistPath,
      label: env.label,
      ...(opts.policyPath ? { policyPath: opts.policyPath } : {}),
      ...(opts.readPlist ? { readPlist: opts.readPlist } : {}),
      ...(opts.failureInboxRoot ? { failureInboxRoot: opts.failureInboxRoot } : {}),
    });
    if (checked.status === 'drift' || checked.status === 'unreadable') plistDrift = checked;
  } catch { /* fail-soft when policy or inbox is unavailable */ }

  const cli = opts.runCli ?? defaultRunCli;
  const result = await cli(['launchctl', 'print', env.serviceTarget]);
  if (result.exitCode !== 0) {
    return { outcome: 'not-loaded', plistPath: env.plistPath, ...(plistDrift ? { plistDrift } : {}) };
  }
  const text = result.stdout || '';
  // launchctl print emits 'state = running' or 'state = not running'.
  const stateMatch = text.match(/state\s*=\s*(\S+)/);
  const pidMatch = text.match(/pid\s*=\s*(\d+)/);
  const state = stateMatch?.[1] ?? '';
  if (state === 'running') {
    const out: StatusOutcome = { outcome: 'running', plistPath: env.plistPath, loaded: true, raw: text, ...(plistDrift ? { plistDrift } : {}) };
    if (pidMatch) out.pid = parseInt(pidMatch[1]!, 10);
    return out;
  }
  return { outcome: 'loaded', plistPath: env.plistPath, loaded: true, raw: text, ...(plistDrift ? { plistDrift } : {}) };
}

function defaultWritePlist(path: string, body: string): void {
  mkdirSync(dirname(path), { recursive: true });
  // 0o600 (was 0o644·2026-07-22) — EnvironmentVariables 가 이제 provider API 키를
  //   스냅샷하므로 world-readable 금지. 소유자 전용.
  writeFileSync(path, body, { mode: 0o600 });
  // ⚠️ writeFileSync 의 mode 는 **파일 생성 시에만** 적용된다 — 기존 plist(예: 0o644)
  //   덮어쓰기(재설치)에는 mode 가 안 먹어 world-readable 로 남는다. 시크릿(API 키) 노출
  //   방지로 항상 명시 chmod(2026-07-22 재설치 실측 버그 수복).
  try { chmodSync(path, 0o600); } catch { /* fail-soft — 권한 변경 실패는 설치 자체를 막지 않음 */ }
}
