import { directoryLease } from '../version/directory-lease.js';
import { holdService } from '../process/service-hold.js';
import { getElanousConfigDir } from '../elanous-config-dir.js';
import { tryAdvisoryFileLock } from '../storage/advisory-file-lock.js';
import { installedCopy, ownBunToMoveTo } from '../nexus/install/own-bun.js';
import { compiledCliPolicy } from '../version/compiled-cli-build.js';
import { writePs1File } from '../platform/win-ps1-write.js';
import { expandShimBun } from '../platform/win-shim-bun.js';
import { statfsSync, mkdtempSync, cpSync, existsSync, mkdirSync, readFileSync, realpathSync, readlinkSync, readdirSync, rmdirSync, statSync, rmSync, symlinkSync, renameSync, unlinkSync, writeFileSync, lstatSync } from 'node:fs';
import { resolve, join, basename, dirname, sep, win32 } from 'node:path';
import { homedir, platform, tmpdir, userInfo } from 'node:os';
import { spawn, spawnSync, type SpawnSyncOptions } from 'node:child_process';
import { parse as parseYaml } from 'yaml';
import { decideRestartNeeded, type RestartNeededResult } from './nexus-restart-needed.js';
import { debug } from '../debug/log.js';
import { defaultServicePlistPath } from '../hq/transfer.js';
import { readPwaBuildMarkerCommit, staticExportProblem } from './pwa-build.js';
import { spawnWindowsPowerShell, userShell, type ShellAdapterDeps } from '../platform/default-shell.js';
import { loadOnboardingPolicy } from './doctor-onboarding.js';
import type { DoctorContract } from './doctor-contract.js';
import { envLiteral } from '../platform/env-literal.js';
import { elanousStateRoot } from '../autopilot/state-paths.js';
import { getUserConfig } from '../user-config/reader.js';
import { planEdgeRail, type EdgeRailInput, type EdgeRailPlan } from './self-update-canary.js';
import { moveServerBun, type ServerBunMove } from '../kit/server-bun/index.js';
import { seenPath } from '../kit/reap/seen-path.js';
import { opsNumber } from '../kit/ops-values/reader.js';
import { liveRailIo, type RailSeams } from '../kit/stage-ledger/rail-live.js';
import { probeRailBoot, type RailProbePorts } from '../kit/stage-ledger/rail-health.js';
import { loadRunLedger } from '../self-implement/run-ledger.js';
import { detectLocale } from '../expression/locale.js';

function selfUpdateOutputTail(output: string): string {
  const lines = output.split(/\r?\n/).filter((line) => line.trim()).slice(-40);
  return Array.from(lines.join('\n')).slice(-20_000).join('');
}

const SELF_UPDATE_REASON_TAIL_CHARS = 4_000;

function selfUpdateReasonTail(tail: string): string {
  return Array.from(tail).slice(-SELF_UPDATE_REASON_TAIL_CHARS).join('');
}

export interface SelfUpdateOptions {
  from?: string;
  restart?: boolean;
  json?: boolean;
  /** 남길 최근 판 수(롤백용). 기본 3. 0 이하면 정리하지 않는다. */
  keep?: number;
  /** 실패(exit≠0)를 알림으로도 보낸다 — 무인(크론) 실행용. 🩸 없으면 pilot 이 더럽거나 설치가 실패해도 조용히 며칠씩 멈춘다. */
  alert?: boolean;
  /** 명시적으로 요청한 경우에만 체크아웃 설치 전 PWA 빌드를 건너뛴다. */
  skipPwaBuild?: boolean;
  /** 설치된 릴리스에서만 사용한다. 체크아웃 갱신에는 적용하지 않는다. */
  version?: string;
  /** 판 사이 dev 빌드 설치 — versions/<판>-dev.<sha12> · install.json channel:'dev'. 사람 승인 명령. */
  dev?: boolean;
  /** install.json 의 이전 versionDir 로 current 를 되돌린다. 이전이 없으면 거부. */
  rollback?: boolean;
  /** Canary rollout action; legacy --auto on|off|status is handled by the CLI scheduler. */
  auto?: boolean;
  catchUp?: boolean;
  /** Parent-approved exact desired commit for a pinned remote catch-up. */
  expectedDesired?: string;
  dryRun?: boolean;
  seat?: string;
  quietWindow?: boolean;
  failureRate?: EdgeRailInput['failureRate'];
  /** Unique ID of an independently successful canary run; no id means no new run. */
  canaryRunId?: string;
}

export type TriggerRegisterRunner = (command: string, args: string[]) => { status: number | null; stderr?: string };

/** Best effort: updating the binary must not be rolled back because registration failed. */
export function registerTriggersAfterUpdate(prefix: string, runner: TriggerRegisterRunner = (command, args) => {
  const r = spawnSync(command, args, { encoding: 'utf8', timeout: 30_000 });
  return { status: r.status, stderr: r.error?.message ?? r.stderr ?? '' };
}, out: { error: (text: string) => void } = console): void {
  try {
    const r = runner(join(prefix, 'bin', 'elanous'), ['loop', 'trigger', 'register', '--update']);
    if (r.status !== 0) out.error(`trigger registration failed: ${r.stderr || r.status}`);
  } catch (error) { out.error(`trigger registration failed: ${String(error)}`); }
}

export interface SelfUpdateDeps {
  /** Test boundary for starting the independent post-install worker. */
  devCleanup?: (root: string, current: string, previous: string) => void;
  readinessHosts?: readonly import('../kit/resource-facts/types.js').HostFact[];
  railSeams?: RailSeams;
  railProbe?: RailProbePorts;
  triggerRegisterRunner?: TriggerRegisterRunner;
  /** Internal: the enclosing edge/catch-up rail owns the post-health hook. */
  suppressTriggerRegistration?: boolean;
  cliRoot?: string;
  /** 설치 성공 직후 문서 색인 따라잡기 킥(분리 자식 · 기다리지 않음). 기본 = `<prefix>/bin/elanous docs index`. */
  kickDocsIndex?: (prefix: string) => void | Promise<void>;
  /** DOCTOR-CONTRACT-CLI-TRIGGER: 설치 성공 직후 doctor 계약 이행 킥(분리 자식 · 기다리지 않음). 기본 = `<prefix>/bin/elanous doctor --upgrade --json`. */
  kickDoctorUpgrade?: (prefix: string) => void | Promise<void>;
  /** DOCTOR-CONTRACT-CLI-TRIGGER test seam — the spawn boundary INSIDE the real post-install hook (config dir · spawn · live · exists). */
  doctorUpgradeHook?: DoctorUpgradeHook;
  git?: (cwd: string, args: string[]) => { status: number | null; stdout: string; stderr: string };
  decide?: (opts: { to: string; cwd: string; out: { log: (s: string) => void; error: (s: string) => void } }) => Promise<RestartNeededResult>;
  run?: (command: string, args: string[], cwd: string, options?: { timeout?: number; env?: Record<string, string> }) => { status: number | null; stderr: string; stdout?: string };
  /** RAIL-ISOLATED-ARTIFACT: optional isolated build/digest/staging adapter (absent = existing operating path runs unblocked). */
  isolatedArtifact?: import('./rail-isolated-artifact.js').IsolatedArtifactPort;
  installedVersion?: () => string;
  /** 캐너리 시작 «뒤»에 시작해 `completed` 로 끝난 런인가(주입 안 하면 런 원장 `canaryRunSucceededInLedger`). */
  canaryRunSucceeded?: (runId: string, sinceIso: string) => boolean;
  /** 재시작 뒤 데몬이 이 커밋으로 떴나(주입 안 하면 `/v1/health` 를 최대 90초 폴링). */
  verifyRestart?: (expectedCommit: string) => Promise<VerifyRestartResult>;
  /** 판 목록(이름) — 되돌릴 판 찾기. */
  listVersions?: () => string[];
  /** `current` 를 그 판으로 원자적으로 바꾼다. */
  relinkCurrent?: (versionName: string) => void;
  /** 무인 실패 알림(주입 안 하면 sendOutbound 'alert' — 야간 무음 규칙 포함). */
  alert?: (text: string) => void;
  /** 판 폴더 정리 — 주입하지 않으면 `~/.local/share/elanous/versions` 를 실제로 지운다. */
  pruneVersions?: (plan: { current: string; daemonSha: string; keep: number }) => VersionPruneOutcome;
  os?: NodeJS.Platform;
  uid?: number;
  /** relay 가 싣는 파일(저장소 상대) — 주입 안 하면 `scripts/openai-relay-server.ts` 에서 상대 import 를 따라 모은다. */
  relayFiles?: (checkout: string) => string[];
  /** 텔레그램 러너 서비스(`elanous telegram service --install`)가 깔려 있나 — 주입 안 하면 서비스 파일 존재로 본다. */
  telegramRunnerInstalled?: () => boolean;
  out?: { log: (s: string) => void; error: (s: string) => void };
  /** 판올림 성공 알림(주입 안 하면 sendOutbound 'report' · 시험에선 안 보냄). */
  notice?: (text: string) => void;
  /**
   * 설치 루트(versions · current · install.json). 주입하지 않으면 ~/.local/share/elanous.
   * 시험은 임시 루트만 넘긴다 — 실물 심링크·재시작을 만지지 않는다.
   */
  installRoot?: string;
  /** Free GB where the versions are · null = unknown (the install goes on). */
  freeGb?: (dir: string) => number | null;
  /** 패키지 버전(package.json). 주입하지 않으면 체크아웃 package.json. */
  packageVersion?: (checkout: string) => string;
  /** 재시작을 실제로 호출해도 되는지. NODE_ENV=test · ELANOUS_TEST_HOME 이면 기본 false. */
  allowLiveRestart?: boolean;
  /** Automatic edge-rail inputs; injected in tests, never a service registration. */
  now?: () => Date;
  /** Test process snapshot for a simulated server whose processes are isolated from the host. */
  devPruneProcesses?: { through: ProcessListing; list: ProcessListing; scan: ProcessScan; state: ProcessState };
  stateDir?: string;
  edgeRailConfig?: () => Pick<EdgeRailInput, 'canaryOkRuns' | 'failureMultiplier' | 'minSamples'>;
  installEdgeRail?: (options: SelfUpdateOptions, deps: SelfUpdateDeps) => Promise<SelfUpdateResult>;
  rollbackEdgeRail?: (deps: Pick<SelfUpdateDeps, 'installRoot'>) => ReturnType<typeof rollbackDevInstall>;
  restartEdgeRail?: () => Promise<boolean>;
  /** ELN-COMPILED-AT-INSTALL: compile the version just installed, in the background. Never the real machine in a test. */
  compileCli?: (installRoot: string) => void;
  /** COMPILED-BEFORE-SWITCH: compile a version that is on disk and not yet `current`; the switch waits. Never the real machine in a test. */
  compileAhead?: (installRoot: string, versionName: string) => void;
  /** SERVER-BUN-PIN: put the machine's pinned Bun in place before the restart. Never the real machine in a test. */
  serverBun?: (checkout: string) => ServerBunMove;
  /** RAIL-BOOT-NO-NEXUS-HOST: does this host run the nexus service the rail boot probe restarts? Injected in tests. */
  railNexusHosted?: () => boolean;
}

export interface SelfUpdateResult {
  exitCode: 0 | 1 | 2;
  installedVersion: string | null;
  installedProductVersion?: string | null;
  nexusStatusVersion?: string | null;
  decision: RestartNeededResult | null;
  restarted: boolean;
  reason: string;
  /** 체크아웃에서 PWA 빌드가 성공한 HEAD 커밋(12자)과 빌드 시각. */
  pwaBuiltCommit?: string;
  pwaBuiltAt?: string;
  /** 릴리스 갱신에 사용한 기준 URL 및 결정 출처. */
  releaseBase?: string;
  releaseBaseSource?: 'option' | 'env' | 'install-source' | 'default';
  /** 설치 뒤 옛 판 정리 결과. 정리를 건너뛰었으면 `skipped` 에 이유. */
  prune?: VersionPruneOutcome;
  /** 재시작 뒤 건강 — ok · rolled-back(직전 판으로 되돌려 회복) · rollback-failed · no-rollback-target. */
  health?: 'ok' | 'rolled-back' | 'rollback-failed' | 'no-rollback-target' | 'unmeasured';
  /** --dev 설치 또는 --rollback 이 옮긴 current 대상(versions/<name>). */
  current?: string;
  /** install.json channel. dev 설치면 'dev'. */
  channel?: string;
  /** --dev 가 남긴 이전 versionDir. */
  previous?: string;
  rolledBackTo?: string;
  /** relay(`com.elanous.openai-relay`) 판정 — 넥서스와 «따로» 본다(T5 · 2026-09-24). */
  relay?: RelayUpdateOutcome;
  /** 텔레그램 러너(`com.elanous.telegram` · `elanous-telegram.service`) 판정 — 🆕 2026-09-25. */
  telegramRunner?: RelayUpdateOutcome;
  edgeRail?: EdgeRailPlan;
  missingFixes?: string;
  /** 실패율 측정 원천이 없으면 자동 되돌림이 판단되지 않는다 — 측정 원천은 다음 조각(EDGE-RAIL2 범위 밖). */
  autoRollback?: 'active' | 'inactive-no-failure-rate';
  /** WIN-UPDATE-FILE-LOCK: ordered Windows stop-verify and file replacement trace rows. */
  winFileLockSteps?: WindowsFileLockStepRow[];
}

export interface RelayUpdateOutcome {
  verdict: 'restarted' | 'unchanged' | 'unknown' | 'failed' | 'skipped';
  reason: string;
  /** 바뀐 relay 파일(최대 10). */
  paths?: string[];
}

export const RELAY_ENTRY = 'scripts/openai-relay-server.ts';
export const RELAY_LAUNCHD_LABEL = 'com.elanous.openai-relay';

/** 데몬 커밋→새 커밋 구간에 relay 파일이 바뀌었으면(그리고 `--restart` 면) relay 만 재시작한다. 순수에 가깝게 — 부작용은 `run` 하나. */
export function updateRelay(
  decision: RestartNeededResult,
  checkout: string,
  restart: boolean,
  deps: Pick<SelfUpdateDeps, 'relayFiles' | 'os' | 'uid'>,
  git: (cwd: string, args: string[]) => { status: number | null; stdout: string; stderr: string },
  run: (command: string, args: string[], cwd: string) => { status: number | null; stderr: string },
): RelayUpdateOutcome {
  const from = decision.from;
  const to = decision.to;
  if (!from || !to) return { verdict: 'unknown', reason: '데몬 커밋 또는 새 커밋을 모름 — relay 판정 불가(재시작 안 함)' };
  const diff = git(checkout, ['diff', '-z', '--name-only', `${from}..${to}`]);
  if (diff.status !== 0) return { verdict: 'unknown', reason: `git diff 실패: ${diff.stderr.trim() || diff.status}` };
  const changed = new Set(diff.stdout.split('\0').filter(Boolean));
  const relayFiles = (deps.relayFiles ?? ((root: string) => relayImportClosure(root)))(checkout);
  if (!relayFiles.length) return { verdict: 'unknown', reason: `relay 진입 파일을 못 읽음: ${RELAY_ENTRY}` };
  const touched = relayFiles.filter((file) => changed.has(file));
  if (!touched.length) return { verdict: 'unchanged', reason: `relay 파일 ${relayFiles.length}개 중 바뀐 것 없음` };
  const paths = touched.slice(0, 10);
  if (!restart) return { verdict: 'skipped', reason: '--restart 없음: relay 재시작하지 않음', paths };
  const os = deps.os ?? platform();
  if (os !== 'darwin') return { verdict: 'skipped', reason: `relay 재시작 미지원 플랫폼: ${os}`, paths };
  const uid = deps.uid ?? process.getuid?.() ?? userInfo().uid;
  try {
    const restarted = run('launchctl', ['kickstart', '-k', `gui/${uid}/${RELAY_LAUNCHD_LABEL}`], checkout);
    if (restarted.status !== 0) return { verdict: 'failed', reason: `relay 재시작 실패: ${restarted.stderr.trim() || restarted.status}`, paths };
  } catch (error) {
    return { verdict: 'failed', reason: `relay 재시작 실패: ${String(error)}`, paths };
  }
  return { verdict: 'restarted', reason: `relay 파일 ${touched.length}개 바뀜 → 재시작`, paths };
}

/**
 * 텔레그램 러너 — 설치돼 있고 «새 커밋»이 깔렸으면 재시작한다(🆕 2026-09-25 텔레그램 분리 운영 전환 준비).
 * 🩸 종전엔 self-update 에 텔레그램이 «0줄»이라 러너가 옛 판으로 영영 돌았다.
 * 러너는 봇 코드 대부분을 싣는다(import 폐포가 사실상 전체) — relay 처럼 파일로 가르지 않고 «판이 바뀌었나»로 본다.
 * 재시작 비용은 몇 초 · 그 사이 온 메시지는 텔레그램 서버가 보관한다 · 미션은 분리 프로세스라 안 끊긴다.
 */
export function updateTelegramRunner(
  decision: RestartNeededResult,
  restart: boolean,
  deps: Pick<SelfUpdateDeps, 'telegramRunnerInstalled' | 'os' | 'uid'>,
  run: (command: string, args: string[], cwd: string) => { status: number | null; stderr: string },
  cwd: string,
  force = false,
): RelayUpdateOutcome {
  const os = deps.os ?? platform();
  const installed = (deps.telegramRunnerInstalled ?? (() => existsSync(os === 'darwin'
    ? join(homedir(), 'Library', 'LaunchAgents', 'com.elanous.telegram.plist')
    : join(homedir(), '.config', 'systemd', 'user', 'elanous-telegram.service'))))();
  if (!installed) return { verdict: 'skipped', reason: '러너 서비스 없음(telegram.poller=nexus) — 해당 없음' };
  const from = decision.from?.trim();
  const to = decision.to?.trim();
  if (!force && (!from || !to)) return { verdict: 'unknown', reason: '데몬 커밋 또는 새 커밋을 모름 — 러너 재시작 안 함' };
  if (!force && from && to && (to.startsWith(from) || from.startsWith(to))) return { verdict: 'unchanged', reason: '같은 커밋 — 러너 재시작 불필요' };
  if (!restart) return { verdict: 'skipped', reason: '--restart 없음: 러너 재시작하지 않음' };
  const [command, args] = os === 'darwin'
    ? ['launchctl', ['kickstart', '-k', `gui/${deps.uid ?? process.getuid?.() ?? userInfo().uid}/com.elanous.telegram`]] as const
    : os === 'linux' ? ['systemctl', ['--user', 'restart', 'elanous-telegram.service']] as const : [null, []] as const;
  if (!command) return { verdict: 'skipped', reason: `러너 재시작 미지원 플랫폼: ${os}` };
  try {
    const r = run(command, [...args], cwd);
    if (r.status !== 0) return { verdict: 'failed', reason: `러너 재시작 실패: ${r.stderr.trim() || r.status}` };
  } catch (error) {
    return { verdict: 'failed', reason: `러너 재시작 실패: ${String(error)}` };
  }
  return { verdict: 'restarted', reason: force ? 'Rail install: Telegram runner restarted' : `새 커밋(${from!.slice(0, 12)}→${to!.slice(0, 12)}) — 러너 재시작` };
}

/** relay 진입 파일에서 상대 import 를 따라간 파일 집합(저장소 상대 · `.ts`). 못 읽는 파일은 건너뛴다. */
export function relayImportClosure(checkout: string, entry: string = RELAY_ENTRY, read: (path: string) => string = (path) => readFileSync(path, 'utf8')): string[] {
  const seen = new Set<string>();
  const queue = [entry];
  while (queue.length) {
    const rel = queue.shift()!;
    if (seen.has(rel)) continue;
    let source: string;
    try { source = read(join(checkout, rel)); } catch { continue; }
    seen.add(rel);
    for (const match of source.matchAll(/(?:from|import)\s*\(?\s*['"](\.{1,2}\/[^'"]+)['"]/g)) {
      const target = join(dirname(rel), match[1]!).replace(/\.js$/, '.ts');
      queue.push(target.endsWith('.ts') ? target : `${target}.ts`);
    }
  }
  return [...seen].sort();
}

/** 판 이름 `<ver>-<commit12>[-dirty]` 에서 커밋. */
export function versionCommit(name: string): string {
  return /-([0-9a-f]{12})(?:-dirty)?$/.exec(name)?.[1] ?? '';
}

/** 데몬이 돌던 sha 의 판(되돌릴 곳). 설치한 판 자신은 빼고, 여럿이면 이름순 마지막. */
export function rollbackTarget(versions: readonly string[], daemonSha: string, installed: string): string | null {
  const sha = daemonSha.replace(/-dirty$/, '').trim().toLowerCase();
  if (!/^[0-9a-f]{7,40}$/.test(sha)) return null;
  const hits = versions.filter((v) => v !== installed && versionCommit(v) !== '' && (versionCommit(v).startsWith(sha) || sha.startsWith(versionCommit(v))));
  return hits.length ? [...hits].sort().at(-1)! : null;
}

const VERSIONS_DIR = () => join(homedir(), '.local/share/elanous/versions');

/** 시험·ELANOUS_TEST_HOME 에서는 실물 재시작을 호출하지 않는다. */
export function liveRestartBlocked(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.NODE_ENV === 'test' || Boolean(env.ELANOUS_TEST_HOME?.trim());
}

export interface InstallRecord {
  version?: string;
  versionDir?: string;
  source?: string;
  installedAt?: string;
  builtAt?: number;
  commit?: string;
  channel?: string;
  previous?: string;
}

/** 설치가 끝났으면 문서 색인 따라잡기를 분리 자식으로 «시작»한다 — 시작(spawn)까지만 기다리고 색인은 기다리지 않는다.
 *  실패해도 갱신 결과는 바뀌지 않는다(검색 시 증분이 잇는다). */
async function kickDocsIndexAfterInstall(result: SelfUpdateResult, prefix: string, kick?: (prefix: string) => void | Promise<void>): Promise<void> {
  if (result.exitCode !== 0 || !result.installedVersion) return;
  try {
    if (kick) await kick(prefix);
    else await (await import('../knowledge/docs-index-refresh.js')).kickDocsIndexRefresh(prefix);
  } catch { /* 색인 킥 실패가 갱신을 막지 않는다 — 검색 시 증분이 잇는다 */ }
}

/** DOCTOR-CONTRACT-CLI-TRIGGER (T3): 새 판이 깔렸으면 그 판의 `bin/elanous doctor --upgrade --json` 을 분리 자식으로 «시작»만 한다 —
 *  차이 판단은 새 판 자식이 자기 계약으로 한다(구판 계약으로 미리 거르지 않음 · 차이 없으면 자식이 바로 끝남) · 실패해도 갱신 결과는 바뀌지 않는다(다음 데몬 기동 T2 가 잇는다). */
export interface DoctorUpgradeHook {
  configDir?: string;
  spawn?: (command: string, args: string[]) => Promise<void>;
  live?: boolean;
  platform?: NodeJS.Platform;
  exists?: (path: string) => boolean;
  /** Contract read from the newly installed release; tests use this to stand in for its shipped module. */
  contract?: DoctorContract;
}

async function installedDoctorContract(prefix: string, hook: DoctorUpgradeHook): Promise<DoctorContract | undefined> {
  if (hook.contract) return hook.contract;
  const roots = [join(prefix, 'current')];
  try {
    const record = JSON.parse(readFileSync(join(prefix, 'install.json'), 'utf8')) as { versionDir?: unknown };
    if (typeof record.versionDir === 'string') roots.unshift(resolve(prefix, record.versionDir));
  } catch { /* the child remains the authority when the install record is unavailable */ }
  for (const root of roots) {
    for (const extension of ['.ts', '.js']) {
      const modulePath = join(root, 'src', 'cli', `doctor-contract${extension}`);
      if (!existsSync(modulePath)) continue;
      try {
        const module = await import(modulePath) as { loadDoctorContract?: () => DoctorContract };
        if (module.loadDoctorContract) return module.loadDoctorContract();
      } catch { /* an unreadable new contract must not be hidden by the old release */ }
    }
  }
  return undefined;
}

export async function kickDoctorUpgradeAfterInstall(result: SelfUpdateResult, prefix: string, kick?: (prefix: string) => void | Promise<void>,
  hook: DoctorUpgradeHook = {}): Promise<void> {
  if (result.exitCode !== 0 || !result.installedVersion) return;
  try {
    if (kick) { await kick(prefix); return; }
    const [{ kickDoctorUpgrade }, { defaultSpawnDetached }, { getElanousConfigDir }] = await Promise.all([
      import('./doctor-contract-kick.js'), import('../knowledge/docs-index-refresh.js'), import('../elanous-config-dir.js')]);
    const command = join(prefix, 'bin', 'elanous');
    if (!(hook.exists ?? existsSync)(command)) return;
    // The installer is the OLD release. When the NEW contract is readable, precheck it here so an up-to-date install launches no child;
    // if it is not readable, leave the decision to the new child rather than letting the old contract hide a new difference.
    const contract = await installedDoctorContract(prefix, hook);
    await kickDoctorUpgrade('after-update', { configDir: hook.configDir ?? getElanousConfigDir(), ...(contract ? { contract } : { precheck: false }),
      ...(hook.live !== undefined ? { live: hook.live } : {}), ...(hook.platform !== undefined ? { platform: hook.platform } : {}),
      spawnDetached: args => (hook.spawn ?? defaultSpawnDetached)(command, [...args]) });
  } catch { /* contract/kick failure never changes the update result — daemon start retries it */ }
}

/** 갱신 함수가 끝나기 전에 걸어 둔 색인 킥(spawn 시작)을 기다린다 — CLI 가 process.exit 하기 전에 자식이 떠 있게. */
async function settleDocsIndexKicks<T>(kicks: Promise<void>[], result: T): Promise<T> {
  await Promise.allSettled(kicks);
  return result;
}

/** The builder of an installed copy and the Bun its `eln` runs on, not the one this updater began under: the copy's own when it has one. */
function compiledCliBuilder(versionDir: string): [bun: string, script: string] {
  const copy = join(versionDir, 'node_modules/elanous'), bun = join(homedir(), '.bun/bin/bun'), installed = installedCopy(join(copy, 'bin'));
  return [(installed && ownBunToMoveTo(installed, bun)) ?? bun, join(copy, 'src/version/compiled-cli-build.ts')];
}

function startCompiledCliBuild(installRoot: string): void {
  if (platform() === 'win32') return;
  const [bun, builder] = compiledCliBuilder(realpathSync(join(installRoot, 'current')));
  const child = spawn(bun, [builder, installRoot], { detached: true, stdio: 'ignore' });
  child.on('error', error => { debug.log('compiled-cli', 'not-started', { error: String(error) }); });
  child.unref();
}

/** After the new version is up: a build that fails or is skipped leaves the source running (compiled-cli-build.ts). */
function compileInstalledCli(deps: Pick<SelfUpdateDeps, 'compileCli' | 'installRoot'>): void {
  const compile = deps.compileCli ?? (liveRestartBlocked() ? undefined : startCompiledCliBuild);
  try { compile?.(deps.installRoot ?? defaultInstallRoot()); } catch (error) { debug.log('compiled-cli', 'not-started', { error: String(error) }); }
}

/** COMPILED-BEFORE-SWITCH: the old version serves while the new one is compiled. Whatever happens here the install goes on: without a file the new
 *  version runs from source and compileInstalledCli builds it after the switch. */
export function compileAheadCli(installRoot: string, versionName: string, test?: { bun: string; builder: string; beforeSwitchMin: number }): void {
  if (platform() === 'win32') return;
  const [bun, builder] = test ? [test.bun, test.builder] : compiledCliBuilder(join(installRoot, 'versions', versionName));
  const { enabled, beforeSwitchMin: configuredMinutes } = compiledCliPolicy(join(installRoot, 'versions', versionName, 'node_modules/elanous'));
  const beforeSwitchMin = test?.beforeSwitchMin ?? configuredMinutes;
  if (!enabled || !beforeSwitchMin) return;
  // No inherited pipes: descendants must not hold spawnSync open after the leader is killed.
  // spawnSync honours `detached` (setsid), but SpawnSyncOptions does not name it.
  const opts: SpawnSyncOptions & { detached: boolean } = { detached: true, stdio: 'ignore', timeout: beforeSwitchMin * 60_000, killSignal: 'SIGKILL' };
  const ran = spawnSync(bun, [builder, installRoot, versionName], opts);
  if (ran.error && (ran.error as NodeJS.ErrnoException).code === 'ETIMEDOUT' && ran.pid > 0) {
    try { process.kill(-ran.pid, 'SIGKILL'); } catch (error) { debug.log('compiled-cli', 'before-switch-cleanup', { versionName, error: String(error) }); }
  }
  debug.log('compiled-cli', 'before-switch', { versionName, status: ran.status, said: String(ran.error ?? '').slice(-400) });
}

export function defaultInstallRoot(): string {
  return join(homedir(), '.local/share/elanous');
}

export function readInstallRecord(root: string): InstallRecord | null {
  try {
    const parsed: unknown = JSON.parse(readFileSync(join(root, 'install.json'), 'utf8'));
    if (typeof parsed !== 'object' || parsed === null) return null;
    return parsed as InstallRecord;
  } catch {
    return null;
  }
}

/** install.json 의 version·commit. 못 읽으면 둘 다 «unknown». */
export function readInstalledIdentity(root: string = defaultInstallRoot()): { installedVersion: string; installedCommit: string } {
  const record = readInstallRecord(root);
  const version = typeof record?.version === 'string' && record.version.trim() ? record.version.trim() : '';
  const commit = typeof record?.commit === 'string' && record.commit.trim() ? record.commit.trim() : '';
  return { installedVersion: version || 'unknown', installedCommit: commit || 'unknown' };
}

const VERSION_DIR_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

function versionDirName(versionDir: string | undefined): string | null {
  if (typeof versionDir !== 'string') return null;
  if (!/^versions\/[A-Za-z0-9][A-Za-z0-9._-]*$/.test(versionDir) || versionDir.includes('..')) return null;
  return basename(versionDir);
}

/** 판 디렉터리에 실행 진입 파일이 있나(설치기가 실제로 내용을 깔았나). */
export function installEntryExists(root: string, versionName: string): boolean {
  return existsSync(join(root, 'versions', versionName, 'node_modules', 'elanous', 'bin', 'elanous.mjs'));
}

/** 판 이름 «<판>-<커밋12>» · «<판>-dev.<커밋12>» 에서 판·커밋을 읽는다(되돌림 메타 일치용). */
export function parseVersionDirName(name: string): { version: string; commit: string } | null {
  const m = /^(.+?)-(?:dev\.)?([0-9a-f]{12})(?:-dirty)?$/.exec(name);
  return m ? { version: m[1]!, commit: m[2]! } : null;
}

export interface RelinkInstallFs {
  isPidAlive?: (pid: number) => boolean;
  lstatSync?: typeof lstatSync;
  renameSync?: typeof renameSync;
  symlinkSync?: typeof symlinkSync;
  unlinkSync?: typeof unlinkSync;
  rmdirSync?: typeof rmdirSync;
}

function stripWin32DevicePrefix(pathStr: string): string {
  if (/^(?:\\\\\?|\\\?\?)\\UNC\\/i.test(pathStr)) return `\\\\${pathStr.slice(8)}`;
  return pathStr.replace(/^(?:\\\\\?|\\\?\?)\\/, '');
}

function assertInsideWin32InstallRoot(target: string, linkPath: string, allowedRoot: string): string {
  const cleanLinkDir = win32.dirname(stripWin32DevicePrefix(linkPath));
  const resolvedRoot = win32.resolve(stripWin32DevicePrefix(allowedRoot));
  const resolvedTarget = win32.resolve(cleanLinkDir, stripWin32DevicePrefix(target));
  const rel = win32.relative(resolvedRoot, resolvedTarget);
  if (!rel || rel === '..' || rel.startsWith('..\\') || rel.startsWith('../') || win32.isAbsolute(rel)) {
    throw new Error(`링크 대상이 설치 versions 폴더 밖이다: ${resolvedTarget}`);
  }
  return resolvedTarget;
}

function removeInstallSymlink(linkPath: string, os: NodeJS.Platform = platform(), fsOps: RelinkInstallFs = {}): void {
  if (os !== 'win32') { rmSync(linkPath, { force: true }); return; }
  const lstat = fsOps.lstatSync ?? lstatSync;
  const unlink = fsOps.unlinkSync ?? unlinkSync;
  const rmdir = fsOps.rmdirSync ?? rmdirSync;
  let stat: ReturnType<typeof lstatSync>;
  try {
    stat = lstat(linkPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
  if (!stat.isSymbolicLink()) {
    throw new Error(`심링크가 아닌 경로 제거 거부: ${linkPath}`);
  }
  try { unlink(linkPath); }
  catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') return;
    if (code === 'EPERM' || code === 'EACCES' || code === 'EISDIR') { rmdir(linkPath); return; }
    throw error;
  }
}

export function createInstallDirSymlink(
  relativeTarget: string,
  linkPath: string,
  absoluteTarget: string,
  os: NodeJS.Platform = platform(),
  options: { allowedRoot?: string; fsOps?: RelinkInstallFs } = {},
): void {
  const symlink = options.fsOps?.symlinkSync ?? symlinkSync;
  if (os !== 'win32') { symlink(relativeTarget, linkPath, 'dir'); return; }
  const allowedRoot = options.allowedRoot ?? win32.join(win32.dirname(stripWin32DevicePrefix(linkPath)), 'versions');
  assertInsideWin32InstallRoot(relativeTarget, linkPath, allowedRoot);
  const resolvedAbsolute = assertInsideWin32InstallRoot(absoluteTarget, linkPath, allowedRoot);
  try { symlink(relativeTarget, linkPath, 'dir'); }
  catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'EPERM' || code === 'EACCES') { symlink(resolvedAbsolute, linkPath, 'junction'); return; }
    throw error;
  }
}

/** Normalize a readlinkSync target so Windows `\`, device prefixes (`\\?\`, `\??\`), and junction paths match POSIX `versions/...` records. */
export function normalizeInstallLinkTarget(raw: string, linkPath: string, os: NodeJS.Platform = platform()): string {
  if (os !== 'win32') return raw;
  const cleanRaw = stripWin32DevicePrefix(raw);
  const cleanLink = stripWin32DevicePrefix(linkPath);
  const target = win32.isAbsolute(cleanRaw) ? win32.relative(win32.dirname(cleanLink), cleanRaw) : cleanRaw;
  return target.replace(/\\/g, '/').replace(/\/+$/, '');
}

// Only ESRCH proves the owner is gone. Access errors and reused PIDs defer cleanup.
function relinkOwnerAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; }
  catch (error) { return (error as NodeJS.ErrnoException).code !== 'ESRCH'; }
}

function cleanupPreviousRelinks(root: string, fsOps: RelinkInstallFs): void {
  const failed = (path: string, error: unknown) => {
    try {
      debug.log('self-update', 'relink-prev-cleanup-failed', {
        path, code: (error as NodeJS.ErrnoException)?.code ?? null, error: String(error),
      });
    } catch { /* logging cannot block the swap */ }
  };
  let names: string[];
  try { names = readdirSync(root); }
  catch (error) { failed(root, error); return; }
  for (const name of names) {
    const match = /^\.current-(?:(?:prev|dev|rollback)-)?([1-9]\d*)(?:-slot[1-9]\d*)?$/.exec(name);
    if (!match) continue;
    const pid = Number(match[1]);
    if (!Number.isSafeInteger(pid) || pid === process.pid) continue;
    const path = join(root, name);
    try {
      if (!(fsOps.lstatSync ?? lstatSync)(path).isSymbolicLink()) continue;
      if ((fsOps.isPidAlive ?? relinkOwnerAlive)(pid)) continue;
      removeInstallSymlink(path, 'win32', fsOps);
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') failed(path, error);
    }
  }
}

// A nested relink or a locked backup can still occupy this process's usual name.
function freeRelinkPath(base: string): string {
  for (let slot = 0; ; slot++) {
    const path = slot ? `${base}-slot${slot}` : base;
    try {
      if (!lstatSync(path).isSymbolicLink()) throw new Error(`심링크가 아닌 경로 제거 거부: ${path}`);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return path;
      throw error;
    }
  }
}

/** current 심링크를 versions/<name> 으로 원자적으로 옮긴다. 대상 폴더가 없으면 거부. */
export function relinkInstallCurrent(root: string, versionName: string, os: NodeJS.Platform = platform(), fsOps: RelinkInstallFs = {}): void {
  if (!VERSION_DIR_NAME.test(versionName) || versionName.includes('..')) throw new Error(`잘못된 판 이름: ${versionName}`);
  if (!existsSync(join(root, 'versions', versionName))) throw new Error(`판 디렉터리 없음: ${versionName}`);
  // EDGE-RAIL-VERIFY(10-06 05:30 사고): 진입 파일이 없는 판으로는 current 를 옮기지 않는다(빈 판 → 전역 elanous·크론 전부 실패).
  if (!installEntryExists(root, versionName)) throw new Error(`빈 판(진입 파일 없음): ${versionName} — current 를 옮기지 않는다`);
  const current = join(root, 'current');
  const tmpBase = join(root, `.current-dev-${process.pid}`);
  if (os !== 'win32') {
    const tmp = tmpBase;
    rmSync(tmp, { force: true });
    symlinkSync(`versions/${versionName}`, tmp);
    renameSync(tmp, current);
    return;
  }
  const lstat = fsOps.lstatSync ?? lstatSync;
  const rename = fsOps.renameSync ?? renameSync;
  // tmp 를 만들기 전에 current 가 링크(심링크·junction)인지 확인한다 — 진짜 디렉터리·파일이면 즉시 거절.
  let hadCurrent = false;
  try {
    const stat = lstat(current);
    if (!stat.isSymbolicLink()) {
      throw new Error(`current 가 링크가 아니다(실제 디렉터리·파일 보호): ${current}`);
    }
    hadCurrent = true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  cleanupPreviousRelinks(root, fsOps);
  const tmp = freeRelinkPath(tmpBase);
  const backup = freeRelinkPath(join(root, `.current-prev-${process.pid}`));
  createInstallDirSymlink(
    join('versions', versionName),
    tmp,
    join(root, 'versions', versionName),
    os,
    { allowedRoot: join(root, 'versions'), fsOps },
  );
  let movedCurrentToBackup = false;
  try {
    if (hadCurrent) {
      rename(current, backup);
      movedCurrentToBackup = true;
    }
    rename(tmp, current);
  } catch (error) {
    if (movedCurrentToBackup) {
      try { rename(backup, current); } catch { /* best-effort restore */ }
    }
    try { removeInstallSymlink(tmp, os, fsOps); } catch { /* best-effort cleanup */ }
    throw error;
  }
  if (movedCurrentToBackup) {
    try {
      removeInstallSymlink(backup, os, fsOps);
    } catch (error) {
      try {
        debug.log('self-update', 'relink-backup-cleanup-failed', {
          backup,
          versionName,
          error: error instanceof Error ? error.message : String(error),
          code: (error as NodeJS.ErrnoException)?.code ?? null,
        });
      } catch { /* 관측 실패가 막지 않는다 */ }
    }
  }
}

function checkoutPackageVersion(checkout: string): string {
  const parsed = JSON.parse(readFileSync(join(checkout, 'package.json'), 'utf8')) as { version?: unknown };
  if (typeof parsed.version !== 'string' || !parsed.version.trim()) throw new Error('package.json version 없음');
  return parsed.version.trim();
}

/** SELF-UPDATE-DEV-OVER-RELEASE — the env scripts/install.sh reads: the installed release version a dev build was proven to follow. */
export const DEV_OVER_RELEASE_ENV = 'ELANOUS_INSTALL_DEV_OVER_RELEASE';
const SEMVER_PARTS = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

export type DevOverReleaseProof =
  | { readonly ok: true; readonly releaseVersion: string; readonly via: 'installed-commit' | 'release-tag' }
  | { readonly ok: false; readonly reason: string };

/**
 * SELF-UPDATE-DEV-OVER-RELEASE (mbpo 12-06): a fresh host installs the public release 0.4.6, then the rail asks it to follow
 * a dev build of the same line (0.4.6-dev.0 at desired SHA). Semver orders 0.4.6-dev.0 before 0.4.6, so install.sh refused it
 * as a downgrade. A dev build is NOT a step back when it is the same x.y.z line and its commit comes after the release:
 *  ① the installed commit is an ancestor of HEAD, or
 *  ② the public release commit is not in this repository (public export), but the checkout's tag v<version> is, and HEAD
 *     is not an ancestor of that tag (HEAD is past the release cut, not before it).
 * Anything else — another line, a release-on-release, no proof — returns ok:false and the installer's refusal stands.
 */
export function proveDevOverRelease(
  installed: InstallRecord | null,
  packageVersion: string,
  git: (args: string[]) => { status: number | null; stdout: string },
): DevOverReleaseProof {
  const installedVersion = installed?.version?.trim() ?? '';
  const have = SEMVER_PARTS.exec(installedVersion);
  const next = SEMVER_PARTS.exec(packageVersion.trim());
  if (!have || !next) return { ok: false, reason: 'version not comparable' };
  if (have[4] !== undefined) return { ok: false, reason: `installed ${installedVersion} is not a release` };
  if (next[4] === undefined) return { ok: false, reason: `${packageVersion} is not a dev build` };
  if (have[1] !== next[1] || have[2] !== next[2] || have[3] !== next[3]) return { ok: false, reason: `${packageVersion} is another line than ${installedVersion}` };
  const commit = installed?.commit?.trim().toLowerCase() ?? '';
  if (/^[0-9a-f]{7,40}$/.test(commit) && git(['merge-base', '--is-ancestor', commit, 'HEAD']).status === 0) {
    return { ok: true, releaseVersion: installedVersion, via: 'installed-commit' };
  }
  const tag = `refs/tags/v${installedVersion}`;
  const tagged = git(['rev-parse', '--verify', '--quiet', `${tag}^{commit}`]);
  const tagCommit = tagged.status === 0 ? tagged.stdout.trim() : '';
  if (!tagCommit) return { ok: false, reason: `installed commit not in this checkout and tag v${installedVersion} missing (git fetch --tags origin)` };
  // HEAD an ancestor of the release tag = this dev build is from before the release cut: a real step back.
  if (git(['merge-base', '--is-ancestor', 'HEAD', tagCommit]).status === 0) return { ok: false, reason: `HEAD is before release v${installedVersion}` };
  // Some shared history is required — an unrelated history proves nothing.
  if (git(['merge-base', 'HEAD', tagCommit]).status !== 0) return { ok: false, reason: `HEAD shares no history with v${installedVersion}` };
  return { ok: true, releaseVersion: installedVersion, via: 'release-tag' };
}

/**
 * 판 사이 dev 빌드 — versions/<판>-dev.<sha12> 를 만들고 current 를 옮긴다.
 * install.json 에 channel:'dev' 와 이전 versionDir(previous) 를 남긴다. 실제 설치기·재시작은 부르지 않는다.
 */
/** The installed package's PWA app dir inside a version directory. */
function installedPwaDir(root: string, versionName: string): string {
  return join(root, 'versions', versionName, 'node_modules', 'elanous', 'apps', 'pwa');
}

/** A servable PWA export: `out` resolves (through any symlink) to a directory holding a regular index.html. */
function pwaOutServable(outDir: string): boolean {
  try {
    return statSync(outDir).isDirectory() && statSync(join(outDir, 'index.html')).isFile();
  } catch {
    return false;
  }
}

export type DevPwaOutcome =
  | { kind: 'present' }
  | { kind: 'carried'; from: string; generation: string }
  | { kind: 'no-screen' }
  | { kind: 'missing'; reason: string };

/**
 * LATENT-UPDATE-PWA (gcp1 12-03 06:08Z): `--dev --skip-pwa-build` laid down a version whose
 * apps/pwa/out was a symlink to a `.pwa-generations/generation-…` that was never copied into it.
 * `nexus --headless` then refuses («setup incomplete: PWA build») and systemd crash-loops it.
 *
 * Make the new version's `out` servable or say it is not: a dangling/broken `out` is removed;
 * when `carry` is set, the previous version's served PWA (the directory its `out` resolves to)
 * is copied into the new version's `.pwa-generations/` and `out` is pointed at that copy with a
 * relative link inside the new version. Never leaves a dangling `out`.
 */
export function ensureDevInstallPwa(root: string, versionName: string, previousName: string | null, carry: boolean, noScreen: boolean = false): DevPwaOutcome {
  if (noScreen) return { kind: 'no-screen' };
  const pwa = installedPwaDir(root, versionName);
  const out = join(pwa, 'out');
  if (pwaOutServable(out)) return { kind: 'present' };
  let present = false;
  try { lstatSync(out); present = true; } catch { /* nothing at out */ }
  if (present) {
    // A dangling symlink or an unservable directory: never keep it as the served path.
    if (lstatSync(out).isSymbolicLink()) removeInstallSymlink(out);
    else renameSync(out, join(pwa, `.out-invalid-${process.pid}-${Date.now()}`));
  }
  if (!carry) return { kind: 'missing', reason: 'new version has no PWA build (apps/pwa/out/index.html)' };
  if (!previousName || previousName === versionName) return { kind: 'missing', reason: 'no previous version to carry the PWA from' };
  const previousOut = join(installedPwaDir(root, previousName), 'out');
  if (!pwaOutServable(previousOut)) return { kind: 'missing', reason: `previous version ${previousName} has no servable PWA either` };
  const source = realpathSync(previousOut);
  const generations = join(pwa, '.pwa-generations');
  mkdirSync(generations, { recursive: true });
  const name = basename(source).startsWith('generation-') ? basename(source) : `generation-carried-${Date.now()}-${process.pid}`;
  const generation = join(generations, name);
  const staging = join(generations, `.carry-${process.pid}-${Date.now()}`);
  const link = join(pwa, `.out-link-${process.pid}-${Date.now()}`);
  try {
    cpSync(source, staging, { recursive: true, dereference: true });
    rmSync(generation, { recursive: true, force: true });
    renameSync(staging, generation);
    createInstallDirSymlink(join('.pwa-generations', name), link, generation, platform(), { allowedRoot: join(root, 'versions') });
    renameSync(link, out);
  } finally {
    rmSync(staging, { recursive: true, force: true });
    removeInstallSymlink(link);
  }
  if (!pwaOutServable(out)) {
    removeInstallSymlink(out);
    return { kind: 'missing', reason: `carried PWA from ${previousName} is not servable` };
  }
  return { kind: 'carried', from: previousName, generation: join('.pwa-generations', name) };
}

type DevInstallDeps = Pick<SelfUpdateDeps, 'installRoot' | 'packageVersion' | 'relinkCurrent' | 'compileAhead'> & { writeRestoreRecord?: (path: string, data: string) => void; runInstaller?: (stage: string) => { status: number | null; stderr: string }; expectedCurrent?: string; carryPreviousPwa?: boolean; noScreen?: boolean };

export function installDevBuild(_checkout: string, commit: string, deps: DevInstallDeps = {}): { versionName: string; versionDir: string; previous: string; record: InstallRecord; pwa: DevPwaOutcome } {
  const root = deps.installRoot ?? defaultInstallRoot();
  mkdirSync(root, { recursive: true });
  const unlock = platform() === 'win32' ? () => {} : directoryLease(root, true);
  if (!unlock) throw Error('Another host update is in progress');
  const stage = crypto.randomUUID();
  const receipt = join(root, '.stage-' + stage + '.json');
  try {
    if (deps.expectedCurrent !== undefined && (readInstallRecord(root)?.versionDir ?? '') !== deps.expectedCurrent)
      throw Error('Another host update already switched current');
    return installLocked(root, commit, deps, receipt, stage);
  } finally {
    unlock();
    rmSync(receipt, { force: true });
  }
}

/** RAIL-WAIT-TRAIN-MERGE-IDLE: the rail waits for a merge before it builds, and the build takes minutes, so the switch can fall into the
 *  next merge. It waits once more here, and the train is kept out only while `run` runs. A machine without a train has no lock file and
 *  waits for nothing; a merge that does not end within the limit does not stop the install. */
export function switchBetweenMerges(lockFile: string, run: () => void, limitMs = 30_000 /* not-policy: the same limit as the rail's own wait */): 'no-train' | 'between' | 'limit' {
  if (!existsSync(lockFile)) { run(); return 'no-train'; }
  const deadline = Date.now() + limitMs;
  let unlock: (() => void) | null = null;
  try {
    // wait-reason: one merge attempt holds the lock; the kernel drops it when its holder ends.
    while (!(unlock = tryAdvisoryFileLock(lockFile)) && Date.now() < deadline) Bun.sleepSync(50);
  } catch (error) { debug.log('self-update', 'merge-lock-unreadable', { lockFile, error: String(error) }); }
  if (!unlock) debug.log('self-update', 'switch-beside-a-merge', { lockFile, limitMs });
  try { run(); } finally { unlock?.(); }
  return unlock ? 'between' : 'limit';
}

function installLocked(root: string, commit: string, deps: DevInstallDeps, receipt: string, stage: string) {
  const sha12 = commit.trim().toLowerCase().slice(0, 12);
  if (!/^[0-9a-f]{12}$/.test(sha12)) throw new Error(`dev 설치 커밋이 12자가 아님: ${commit}`);
  const prior = readInstallRecord(root);
  const previous = versionDirName(prior?.versionDir) ? prior!.versionDir! : (typeof prior?.previous === 'string' ? prior.previous : '');
  // EDGE-RAIL-VERIFY: 빈 디렉터리를 만들고 current 만 옮기던 길(10-06 05:30 사고)을 버리고, 정식 길과 같은 설치기로 내용을 깐다.
  if (!deps.runInstaller) throw new Error('dev 설치기 없음 — 빈 판을 깔지 않는다');
  // install.sh 는 current 를 «먼저» 옮기고 뒤에서 실패할 수 있다 — 실패·빈 판 어느 쪽이든 이전 판·install.json 으로 되돌린다.
  const restore = (why: string, versionName: string | null): never => {
    if (existsSync(receipt)) throw Error(why);
    const previousName = versionDirName(previous);
    let relinkError: string | null = null;
    let recordError: string | null = null;
    const detail = (error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      const code = (error as NodeJS.ErrnoException)?.code;
      return code && !message.includes(code) ? `${code}: ${message}` : message;
    };
    if (previousName && installEntryExists(root, previousName)) {
      try {
        if (deps.relinkCurrent) deps.relinkCurrent(previousName);
        else relinkInstallCurrent(root, previousName);
      } catch (error) {
        relinkError = detail(error);
      }
      if (relinkError === null && prior) {
        try {
          (deps.writeRestoreRecord ?? writeFileSync)(join(root, 'install.json'), `${JSON.stringify(prior, null, 2)}\n`);
        } catch (error) {
          recordError = detail(error);
        }
      }
    }
    const currentPath = join(root, 'current');
    let current: string | null = null;
    try { current = versionDirName(normalizeInstallLinkTarget(readlinkSync(currentPath), currentPath)); }
    catch { /* missing or non-link current */ }
    const recorded = versionDirName(readInstallRecord(root)?.versionDir);
    if (relinkError !== null) why += ` — 이전 판(${previousName}) 복원 relink 실패(${relinkError})`;
    if (recordError !== null) why += ` — install.json 복원 실패(${recordError})`;
    if (current !== recorded || !current) why += ` — current=${current ?? '?'} · install.json=${recorded ?? '?'}`;
    try {
      debug.log('self-update', 'dev-install-refused', {
        why,
        versionName,
        kept: current,
        ...(relinkError !== null ? { restoreRelinkError: relinkError } : {}),
        ...(recordError !== null ? { restoreRecordError: recordError } : {}),
      });
    } catch { /* 관측 실패가 막지 않는다 */ }
    const kept = current && current === previousName ? ` — current 를 이전 판(${current})으로 유지` : '';
    throw new Error(`${why}: ${versionName ?? '?'}${kept}`);
  };
  let result: { status: number | null; stderr: string };
  try { result = deps.runInstaller(stage); }
  catch (error) { return restore(`설치기 예외(${String(error).slice(0, 200)})`, null); }
  // Older checkout installers publish directly and still need the restore path.
  const staged = existsSync(receipt);
  const after: InstallRecord | null = staged ? JSON.parse(readFileSync(receipt, 'utf8')) : readInstallRecord(root);
  if (staged && after?.commit !== commit.trim()) throw Error('Staged commit mismatch');
  const versionName = versionDirName(after?.versionDir);
  if (result.status !== 0) return restore(`Installer failed (exit code ${result.status}): ${selfUpdateReasonTail(result.stderr.trimEnd())}`, versionName);
  if (!versionName || !installEntryExists(root, versionName)) return restore('빈 판(진입 파일 없음)', versionName);
  // A version nexus cannot serve the PWA from is not switched to: headless boot refuses it
  // («setup incomplete: PWA build») and the service manager crash-loops (gcp1 12-03).
  let pwa: DevPwaOutcome;
  try { pwa = ensureDevInstallPwa(root, versionName, versionDirName(previous), deps.carryPreviousPwa === true, deps.noScreen === true); }
  catch (error) { return restore(`PWA 이월 실패(${String(error).slice(0, 200)})`, versionName); }
  if (pwa.kind === 'missing') return restore(`PWA 없음(${pwa.reason})`, versionName);
  if (pwa.kind === 'carried') {
    try { debug.log('self-update', 'pwa-carried', { versionName, from: pwa.from, generation: pwa.generation }); } catch { /* 관측 실패가 막지 않는다 */ }
  }
  const versionDir = `versions/${versionName}`;
  const record: InstallRecord = {
    ...(after ?? {}),
    versionDir,
    channel: 'dev',
    ...(previous && previous !== versionDir ? { previous } : {}),
  };
  // ps1-encoding: not-ps1 version install JSON
  writeFileSync(join(root, versionDir, 'install.json'), `${JSON.stringify(record, null, 2)}\n`);
  // ps1-encoding: not-ps1 self-update receipt JSON
  writeFileSync(receipt, JSON.stringify(record, null, 2) + '\n');
  if (staged) {
    try { deps.compileAhead?.(root, versionName); } catch (error) { debug.log('compiled-cli', 'before-switch-failed', { versionName, error: String(error) }); }
  }
  // Everything slow is done: only the switch itself and its record stand between two merges.
  switchBetweenMerges(process.env.LAND_TRAIN_LOCK ?? join(elanousStateRoot(), 'land-graph', 'land.lk'), () => {
    if (staged) relinkInstallCurrent(root, versionName);
    renameSync(receipt, join(root, 'install.json'));
  });
  return { versionName, versionDir, previous, record, pwa };
}

/** install.json.previous 의 판으로 current 를 되돌린다. previous 가 없으면 거부(exit 2). */
export function rollbackDevInstall(deps: Pick<SelfUpdateDeps, 'installRoot' | 'relinkCurrent'> = {}): { ok: true; versionName: string; record: InstallRecord } | { ok: false; reason: string } {
  const root = deps.installRoot ?? defaultInstallRoot();
  const prior = readInstallRecord(root);
  const previousName = versionDirName(prior?.previous);
  if (!prior || !previousName) return { ok: false, reason: '이전 판(install.json previous)이 없다 — rollback 거부' };
  if (!existsSync(join(root, 'versions', previousName))) return { ok: false, reason: `이전 판 디렉터리 없음: ${previousName}` };
  const currentName = versionDirName(prior.versionDir);
  const relink = deps.relinkCurrent ?? ((name: string) => relinkInstallCurrent(root, name));
  try {
    relink(previousName);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    const code = (error as NodeJS.ErrnoException)?.code;
    const suffix = code && !detail.includes(code) ? `${code}: ${detail}` : detail;
    return { ok: false, reason: `rollback relink 실패(${previousName}): ${suffix}` };
  }
  const parsed = parseVersionDirName(previousName);
  const previousRecord = readInstallRecord(join(root, 'versions', previousName));
  const record: InstallRecord = {
    ...(previousRecord ?? (parsed ? { version: parsed.version, commit: parsed.commit } : {})),
    versionDir: `versions/${previousName}`,
    previous: currentName ? `versions/${currentName}` : undefined,
    installedAt: new Date().toISOString(),
  };
  if (!record.channel) delete record.channel;
  if (!record.previous) delete record.previous;
  // ps1-encoding: not-ps1 restored install JSON
  writeFileSync(join(root, 'install.json'), `${JSON.stringify(record, null, 2)}\n`);
  return { ok: true, versionName: previousName, record };
}

/** `unmeasured` = 건강을 «잴 수» 없었다(REST 주소를 한 번도 못 얻음) — 「건강하지 않다」와 다르다. 되돌리지 않는다. */
export interface VerifyRestartResult { ok: boolean; daemonSha?: string; reason?: string; unmeasured?: boolean }

export async function defaultVerifyRestart(expectedCommit: string): Promise<VerifyRestartResult> {
  const { runNexusShow, joinRestHealthUrl, defaultProbeHealth } = await import('./nexus-show.js');
  const deadline = Date.now() + 90_000;
  let last = '';
  let sawRestUrl = false;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 3_000));
    try {
      const captured: string[] = [];
      const shown = await runNexusShow({ format: 'json', out: { log: (x) => captured.push(x), error: (x) => captured.push(x) } });
      const base = shown.urls?.rest.loopback;
      if (!base) { last = 'rest url 없음'; continue; }
      sawRestUrl = true;
      const health = await defaultProbeHealth(joinRestHealthUrl(base));
      const sha = typeof health?.daemonSha === 'string' ? health.daemonSha.trim() : '';
      if (!sha) { last = '데몬 무응답'; continue; }
      if (expectedCommit.startsWith(sha) || sha.startsWith(expectedCommit)) return { ok: true, daemonSha: sha };
      last = `daemonSha ${sha} ≠ ${expectedCommit}`;
    } catch (error) {
      last = String(error);
    }
  }
  // 🩸 2026-09-24: 비-리더 워크트리에서 돌리면 테스트 우주를 봐서 REST 주소가 «없다» — 그것을 「건강 실패」로 접으면
  //    멀쩡한 재시작을 옛 판으로 되돌린다. 못 잰 것은 못 잰 것으로 돌려준다.
  return { ok: false, reason: last || '시간 초과', ...(sawRestUrl ? {} : { unmeasured: true }) };
}

function defaultRelinkCurrent(versionName: string): void {
  const root = join(homedir(), '.local/share/elanous');
  const tmp = join(root, `.current-rollback-${process.pid}`);
  rmSync(tmp, { force: true });
  symlinkSync(`versions/${versionName}`, tmp);
  renameSync(tmp, join(root, 'current'));
}

/** 판올림 성공 알림 한 줄(대표 09-28 «수정·배포 과정이 매끄럽지 않다») — 사람이 «무엇을 해야 새 판을 보나»를 바로 안다. */
export function formatUpdateNotice(result: Pick<SelfUpdateResult, 'installedVersion' | 'restarted' | 'decision' | 'pwaBuiltCommit'>): string | null {
  if (!result.installedVersion) return null;
  const restartLine = result.restarted
    ? '넥서스 재시작함 — 열린 PWA 탭의 터미널·채팅 연결이 끊겼다 → **새로고침** 하면 다시 붙는다'
    : '넥서스 재시작 안 함(화면·스크립트만 바뀜)';
  const pwaLine = result.pwaBuiltCommit || result.restarted
    ? 'PWA 새 화면: 열린 탭은 **새로고침** 해야 보인다'
    : 'PWA 변경 없음';
  return [`🔄 **운영 판올림** \`${result.installedVersion}\``, `  • ${restartLine}`, `  • ${pwaLine}`].join('\n');
}

function defaultNotice(text: string): void {
  // 시험에선 텔레그램으로 나가지 않는다.
  if (process.env.NODE_ENV === 'test') return;
  import('../domains/outbound-alert.js').then((m) => { m.sendOutbound(text, 'ops-report'); }).catch(() => {});
}

function defaultAlert(text: string): void {
  import('../domains/outbound-alert.js').then((m) => { m.sendOutbound(text, 'ops-alert'); }).catch(() => {});
}

export interface VersionPruneOutcome {
  removed: string[];
  kept: string[];
  skipped?: string;
}

export interface RailSafeProcessListing {
  status: number | null;
  stdout: string;
  stderr: string;
  error?: Error;
}

export interface AssessRailSafeInput {
  entries: ReadonlyArray<{ name: string; mtimeMs: number }>;
  current: string;
  daemonSha: string;
  keep: number;
  versionsDir: string;
  listProcesses?: (pattern: string) => RailSafeProcessListing;
  readProcessCommand?: (pid: string) => string | null;
  isReleaseRunActive?: () => boolean;
  os?: NodeJS.Platform;
}

/** Shadow probes must never stall the install: a hung pgrep/ps reads as «no process» (status null). */
const RAIL_SAFE_PROBE_TIMEOUT_MS = 5_000;

function pgrepProcesses(pattern: string): RailSafeProcessListing {
  const result = spawnSync('pgrep', ['-f', pattern], { encoding: 'utf8', maxBuffer: SPAWN_MAX_BUFFER, timeout: RAIL_SAFE_PROBE_TIMEOUT_MS });
  return { status: result.status, stdout: result.stdout ?? '', stderr: result.error?.message ?? result.stderr ?? '', ...(result.error ? { error: result.error } : {}) };
}

function processCommand(pid: string): string | null {
  const result = spawnSync('ps', ['-p', pid, '-o', 'command='], { encoding: 'utf8', maxBuffer: SPAWN_MAX_BUFFER, timeout: RAIL_SAFE_PROBE_TIMEOUT_MS });
  return result.status === 0 ? (result.stdout ?? '').trim() || null : null;
}

function listedProcessCommands(listing: RailSafeProcessListing, readCommand: (pid: string) => string | null): string[] {
  if (listing.status !== 0) return [];
  return listing.stdout.split(/\r?\n/).flatMap((line) => {
    const entry = line.trim();
    if (!entry) return [];
    if (!/^\d+$/.test(entry)) return [entry];
    const command = readCommand(entry);
    return command ? [command] : [];
  });
}

function pgrepPathPattern(path: string): string {
  return path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Shadow-only observation: determine whether a prune plan targets an argv-held version or a release run is active. */
export function assessRailSafe(input: AssessRailSafeInput): {
  wouldBlock: boolean;
  reasons: Array<'held-version' | 'release-run-active'>;
  heldVersions: string[];
  releaseRunActive: boolean;
} {
  const plan = planVersionPrune(input.entries, input.current, input.daemonSha, input.keep);
  const os = input.os ?? platform();
  const joinPath = os === 'win32' ? win32.join : join;
  const listProcesses = input.listProcesses ?? pgrepProcesses;
  const readCommand = input.readProcessCommand ?? processCommand;
  const heldVersions = plan.removed.filter((name) => {
    const path = joinPath(input.versionsDir, name);
    try {
      return listedProcessCommands(listProcesses(pgrepPathPattern(path)), readCommand).some((argv) => argvReferencesVersion(argv, path, os));
    } catch { return false; }
  });
  let releaseRunActive = false;
  try {
    releaseRunActive = input.isReleaseRunActive?.() ?? listedProcessCommands(
      listProcesses('release[[:space:]]+(run|resume)'), readCommand,
    ).some((argv) => /release\s+(?:run|resume)/.test(argv));
  } catch { releaseRunActive = false; }
  const reasons: Array<'held-version' | 'release-run-active'> = [];
  if (heldVersions.length) reasons.push('held-version');
  if (releaseRunActive) reasons.push('release-run-active');
  return { wouldBlock: reasons.length > 0, reasons, heldVersions, releaseRunActive };
}

/** A version folder on its way out has this name, so a deletion that is cut off never leaves half a version. */
export const DELETING = '.deleting-';

/**
 * 야간 자동 설치는 하룻밤에 한 판(약 641MB · 2026-09-24 실측)을 쌓는다. 설치기는 옛 판을 안 지운다.
 * 남기는 것: `current` 가 가리키는 판 · 지금 데몬이 도는 판(판정의 `from` sha) · 최근 `keep` 판(롤백용).
 * ⛔ 데몬 판을 모르면(판정 실패·데몬 무응답) 아무것도 지우지 않는다 — 도는 데몬의 파일을 지울 수 있어서.
 */
export function planVersionPrune(
  entries: ReadonlyArray<{ name: string; mtimeMs: number }>,
  current: string,
  daemonSha: string,
  keep: number,
): VersionPruneOutcome {
  entries = entries.filter((e) => !e.name.startsWith(DELETING)); // `.retired-*` copies of the installer still go here
  const all = entries.map((e) => e.name);
  if (keep <= 0) return { removed: [], kept: all, skipped: 'keep<=0' };
  const sha = daemonSha.replace(/-dirty$/, '').trim().toLowerCase();
  if (!/^[0-9a-f]{7,40}$/.test(sha)) return { removed: [], kept: all, skipped: `데몬 판 모름: ${daemonSha || '없음'}` };
  if (!all.includes(current)) return { removed: [], kept: all, skipped: `current 판이 목록에 없음: ${current}` };
  const commitOf = (name: string) => /-([0-9a-f]{12})(?:-dirty)?$/.exec(name)?.[1] ?? '';
  const isDaemon = (name: string) => {
    const c = commitOf(name);
    return c !== '' && (c.startsWith(sha) || sha.startsWith(c));
  };
  if (!all.some(isDaemon)) return { removed: [], kept: all, skipped: `데몬 판(${sha})이 목록에 없음` };
  const newest = [...entries].sort((a, b) => b.mtimeMs - a.mtimeMs).slice(0, keep).map((e) => e.name);
  const kept = all.filter((n) => n === current || isDaemon(n) || newest.includes(n));
  return { removed: all.filter((n) => !kept.includes(n)), kept };
}

function isInsideVersion(path: string, version: string): boolean {
  const normalized = path.replace(/ \(deleted\)$/, '');
  let actual = normalized;
  try { actual = platform() === 'win32' ? realpathSync(normalized) : seenPath(normalized); } catch { /* A process can exit between observation and resolution. */ }
  return actual === version || actual.startsWith(`${version}${sep}`)
    || normalized === version || normalized.startsWith(`${version}${sep}`);
}

/** Whether a command line names a path inside the version folder (as a whole path token, not a sibling prefix). */
export function argvReferencesVersion(argv: string, version: string, os: NodeJS.Platform = platform()): boolean {
  if (os === 'win32') {
    const escaped = version.replace(/[\\/]+/g, '/').replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\//g, '[\\\\/]');
    return new RegExp(`(?:^|[\\s=:'"])${escaped}(?=$|[\\\\/\\s:'"])`, 'i').test(argv);
  }
  const escaped = version.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|[\\s=:'"])${escaped}(?=$|[\\/\\s:'"])`).test(argv);
}

/** Linux /proc/<pid>/stat: a zombie has released its cwd/exe, and a kernel thread (PF_KTHREAD) never had them. */
export function procStatHoldsNothing(stat: string): boolean {
  // After the comm field: state ppid pgrp session tty_nr tpgid flags …
  const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
  return fields[0] === 'Z' || (Number(fields[6]) & 0x00200000) !== 0;
}

type ProcessListing = () => { status: number | null; stdout: string; stderr: string; error?: Error };
type ProcessScan = (pid: string) => { status: number | null; stdout: string; stderr: string; error?: Error };
type ProcessState = (pid: string) => { status: number | null; stdout: string; stderr: string; error?: Error };

/** Inspect live cwd and executable references before deleting any candidate; an unavailable scan must not authorize deletion. */
function pruneUnusedVersions(dir: string, outcome: VersionPruneOutcome, listProcesses: ProcessListing = () => spawnSync('ps', ['-axww', '-o', 'pid=,uid=,args='], { encoding: 'utf8', maxBuffer: SPAWN_MAX_BUFFER }), scanProcess?: ProcessScan, processState?: ProcessState, most = Infinity, deadline = Infinity, stillEligible?: (name: string) => boolean, remove: (path: string) => void = path => rmSync(path, { recursive: true, force: true })): VersionPruneOutcome {
  if (!outcome.removed.length) return outcome;
  if (Date.now() >= deadline) return { removed: [], kept: [...outcome.kept, ...outcome.removed], skipped: 'clean-up time ended' };
  const probe = scanProcess ?? ((pid: string) => spawnSync('lsof', ['-nP', '-F', 'pfn', '-p', pid], { encoding: 'utf8', maxBuffer: SPAWN_MAX_BUFFER }));
  const candidates = outcome.removed.map((name) => ({ name, path: realpathSync(join(dir, name)) }));
  const references: Array<{ path: string; kind: string; pid: string }> = [
    { path: process.cwd(), kind: 'cwd', pid: String(process.pid) },
    { path: process.execPath, kind: 'exe', pid: String(process.pid) },
  ];
  let scanError = '';
  // Other-UID processes: unreadable without privilege (root alone is ~200 on a Mac),
  // so requiring them would disable pruning entirely. Counted and observed instead.
  // Their argv is still readable (ps on macOS, /proc/<pid>/cmdline on Linux): an argv naming
  // a candidate folder holds it. Only processes whose argv is unreadable too are count-only.
  const uninspected = new Set<string>();
  // Our own processes too: the program is bun, and the version is only in its arguments (a sim's old version was deleted under its process, 12-24).
  const otherArgv: Array<{ pid: string; argv: string }> = [];
  const otherUid = (pid: string, argv: string | undefined): void => {
    if (argv === undefined || !argv.trim() || /^\(.*\)$/.test(argv.trim())) uninspected.add(pid);
    else otherArgv.push({ pid, argv });
  };
  if (platform() === 'linux') {
    const argvRead = new Set<string>();
    try {
      for (const pid of readdirSync('/proc').filter((entry) => /^\d+$/.test(entry))) {
        try { otherArgv.push({ pid, argv: readFileSync(join('/proc', pid, 'cmdline'), 'utf8').split('\0').join(' ') }); } catch { /* ended, or read below by its links */ }
        for (const [link, kind] of [['cwd', 'cwd'], ['exe', 'exe']] as const) {
          try { references.push({ path: readlinkSync(join('/proc', pid, link)), kind, pid }); }
          catch (error) {
            const code = (error as NodeJS.ErrnoException).code;
            // Only a vanished /proc/<pid> proves exit: a live process whose main thread
            // ended can also report ENOENT for cwd/exe while worker threads still run.
            let owner: number | undefined;
            // Only ENOENT/ESRCH proves the process exited; any other failure leaves the scan incomplete.
            const exited = (failure: unknown): boolean => ['ENOENT', 'ESRCH'].includes(String((failure as NodeJS.ErrnoException).code));
            let stat: string;
            try { owner = statSync(join('/proc', pid)).uid; stat = readFileSync(join('/proc', pid, 'stat'), 'utf8'); }
            catch (failure) { if (exited(failure) && !existsSync(join('/proc', pid))) continue; throw failure; }
            if (procStatHoldsNothing(stat)) continue;
            // A denied link falls back to argv for any owner: Linux ptrace access also refuses same-UID
            // processes holding extra capabilities or another user namespace (systemd --user, rootless
            // containers), so requiring them would disable pruning on every systemd host. ENOENT from a
            // live process stays fatal for our own UID and falls back to argv only for another UID.
            if (code === 'EACCES' || code === 'EPERM' || (code === 'ENOENT' && owner !== process.getuid?.())) {
              if (!argvRead.has(pid)) {
                argvRead.add(pid);
                let argv: string | undefined;
                try { argv = readFileSync(join('/proc', pid, 'cmdline'), 'utf8').split('\0').join(' '); } catch { argv = undefined; }
                otherUid(pid, argv);
              }
              continue;
            }
            throw error;
          }
        }
      }
    } catch (error) { scanError = String(error); }
  } else if (platform() === 'darwin') {
    // Bulk lsof may omit individual files. Only a complete scan of every
    // still-live process of our own UID permits deletion; other UIDs count
    // via positive bulk sightings only (lsof cannot inspect them unprivileged).
    try {
      const listing = listProcesses();
      const rows = listing.stdout.trim().split('\n').filter(Boolean);
      const parsed = rows.map((row) => /^\s*(\d+)\s+(-?\d+)(?:\s+(.*?))?\s*$/.exec(row));
      if (listing.error || listing.status !== 0 || !listing.stdout.trim() || parsed.some((match) => !match)) {
        scanError = `lsof scope incomplete (ps unavailable: ${listing.error?.message || listing.stderr.trim() || listing.status})`;
      } else {
        const sections = new Map<string, string>();
        if (!scanProcess) {
          const bulk = spawnSync('lsof', ['-nP', '-F', 'pfn'], { encoding: 'utf8', maxBuffer: SPAWN_MAX_BUFFER });
          if (bulk.error || bulk.status !== 0) scanError = `lsof scope incomplete: ${bulk.error?.message || bulk.stderr?.trim() || bulk.status}`;
          else {
            let id = '';
            for (const line of bulk.stdout.split('\n')) {
              if (/^p\d+$/.test(line)) { id = line.slice(1); sections.set(id, ''); }
              else if (id) sections.set(id, `${sections.get(id)}${line}\n`);
            }
          }
        }
        const complete = (lines: string): boolean => /(?:^|\n)fcwd\nn[^\n]+\n/.test(lines) && /(?:^|\n)ftxt\nn[^\n]+\n/.test(lines);
        const readReferences = (id: string, lines: string): void => {
          let kind = '';
          for (const line of lines.split('\n')) {
            if (line.startsWith('f')) kind = line.slice(1);
            else if (line.startsWith('n') && (kind === 'cwd' || kind === 'txt')) references.push({ path: line.slice(1), kind: kind === 'txt' ? 'exe' : 'cwd', pid: id });
          }
        };
        // Positive bulk sightings matter even if another UID cannot be inspected.
        for (const [id, lines] of sections) readReferences(id, lines);
        for (const match of parsed) {
          const id = match![1]!;
          // Compare against the complete ps list; lsof may omit even our own UID.
          // An injected scan is the test stand-in for that own-UID probe only.
          // Other UIDs stay argv-only — never a per-process lsof of every UID.
          if (Number(match![2]) !== process.getuid?.()) { otherUid(id, match![3]); continue; }
          if (match![3]) otherArgv.push({ pid: id, argv: match![3] });
          if (!scanProcess && complete(sections.get(id) ?? '')) continue;
          const state = (processState ?? ((pid: string) => spawnSync('ps', ['-p', pid, '-o', 'stat='], { encoding: 'utf8', maxBuffer: SPAWN_MAX_BUFFER })))(id);
          if (state.error || (state.status !== 0 && state.status !== 1) || (state.status === 0 && !state.stdout.trim())) {
            scanError = `lsof scope incomplete (pid=${id} state unavailable: ${state.error?.message || state.stderr?.trim() || state.status})`;
            break;
          }
          // A zombie has no cwd or executable. Only ps stat Z proves that; a parenthesized
          // name is also how macOS prints a live process whose arguments could not be read.
          if (state.stdout.trim().startsWith('Z')) continue;
          if (state.status === 1) {
            // ps can fail to show another UID as well as a process that exited.
            // Only ESRCH proves the latter; EPERM/unknown must hold candidates.
            try { process.kill(Number(id), 0); }
            catch (error) {
              if ((error as NodeJS.ErrnoException).code === 'ESRCH') continue;
              scanError = `lsof scope incomplete (pid=${id} existence unavailable: ${String(error)})`;
              break;
            }
            scanError = `lsof scope incomplete (pid=${id} still alive but ps unavailable)`;
            break;
          }
          const scan = probe(id);
          if (scan.error || scan.status !== 0 || !scan.stdout.startsWith(`p${id}\n`) || !complete(scan.stdout)) {
            scanError = `lsof scope incomplete (pid=${id} cwd/executable unavailable: ${scan.error?.message || scan.stderr?.trim() || scan.status})`;
            break;
          }
          readReferences(id, scan.stdout.slice(`p${id}\n`.length));
        }
      }
    } catch (error) { scanError = `lsof scope incomplete: ${String(error)}`; }
  } else scanError = `unsupported platform: ${platform()}`;
  const removed: string[] = [];
  const kept = [...outcome.kept];
  let timedOut = false;
  for (const candidate of candidates) {
    if (Date.now() >= deadline) { timedOut = true; kept.push(candidate.name); continue; }
    if (removed.length >= most) { kept.push(candidate.name); continue; }
    const literal = join(dir, candidate.name);
    const ref = references.find((entry) => isInsideVersion(entry.path, candidate.path))
      ?? otherArgv.filter((entry) => argvReferencesVersion(entry.argv, candidate.path) || argvReferencesVersion(entry.argv, literal))
        .map((entry) => ({ path: entry.argv, kind: 'argv', pid: entry.pid }))[0];
    if (scanError || ref) {
      kept.push(candidate.name);
      console.error(`self-update: prune kept ${candidate.name} — ${ref ? `live pid=${ref.pid} ${ref.kind}` : `process scan unavailable: ${scanError}`}`);
    } else {
      // Serialize with staging and recheck current after the process snapshot.
      const target = join(dir, `${DELETING}${candidate.name}-${crypto.randomUUID()}`);
      const unlock = directoryLease(dirname(dir), true);
      if (!unlock) { kept.push(candidate.name); continue; }
      let retired = '';
      try {
        const current = join(dirname(dir), 'current');
        const release = directoryLease(literal, true);
        if (!release) { kept.push(candidate.name); continue; }
        try {
          if (existsSync(current) && realpathSync(current) === candidate.path) { kept.push(candidate.name); continue; }
          if (stillEligible && !stillEligible(candidate.name)) { kept.push(candidate.name); continue; }
          if (Date.now() >= deadline) { timedOut = true; kept.push(candidate.name); continue; }
          try { renameSync(literal, target); retired = target; }
          catch { kept.push(candidate.name); }
        } finally { release(); }
      } finally { unlock(); }
      if (retired) { remove(retired); removed.push(candidate.name); }
    }
  }
  if (uninspected.size) console.error(`self-update: prune removed ${removed.join(', ') || 'none'} — ${uninspected.size} other-UID process(es) not inspectable without privilege (argv unreadable too)`);
  return { ...outcome, removed, kept, ...(timedOut ? { skipped: 'clean-up time ended' } : {}) };
}

export function defaultPruneVersions(plan: { current: string; daemonSha: string; keep: number }, dir: string = VERSIONS_DIR(), listProcesses?: ProcessListing, scanProcess?: ProcessScan, processState?: ProcessState): VersionPruneOutcome {
  const unlock = directoryLease(dir, true);
  if (!unlock) return { removed: [], kept: [], skipped: 'another clean-up is running' };
  try {
    const folders = readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory());
    const entries = folders.filter((d) => !d.name.startsWith(DELETING))
      .map((d) => ({ name: d.name, mtimeMs: statSync(join(dir, d.name)).mtimeMs }));
    const outcome = planVersionPrune(entries, plan.current, plan.daemonSha, plan.keep);
    if (!outcome.skipped) outcome.removed.push(...folders.filter(d => d.name.startsWith(DELETING)).map(d => d.name));
    return pruneUnusedVersions(dir, outcome, listProcesses, scanProcess, processState);
  } finally { unlock(); }
}

const freeGbAt = (dir: string): number | null => { try { const s = statfsSync(dir); return s.bavail * s.bsize / 1024 ** 3; } catch { return null; } };

/** HQ names the versions its fleet has finished work on, newest first. Without them a dev install deletes nothing. */
export const PROVEN_VERSIONS_ENV = 'ELANOUS_PROVEN_VERSIONS';

function cleanupStartFailed(error: unknown): void {
  const reason = String(error);
  try { debug.log('self-update', 'dev-cleanup-start-failed', { error: reason }); } catch { /* install stands */ }
  try { debug.log('self-update', 'dev-cleanup-finished', { removed: 0, skipped: reason, errors: reason }); debug.flush(); } catch { /* install stands */ }
}

/** Start after the rail receipt so cleanup cannot hold the install open. */
export function startDevCleanup(root: string, current: string, previous: string): void {
  try {
    const worker = join(root, 'versions', current, 'node_modules/elanous/src/cli/dev-cleanup-worker.ts');
    const args = { root, current, previous, proven: (process.env[PROVEN_VERSIONS_ENV] ?? '').split(',').filter(Boolean),
      keepHours: opsNumber('rail-install.yaml#old_versions.keep_hours'), most: opsNumber('rail-install.yaml#old_versions.per_install'), maxMs: opsNumber('rail-install.yaml#old_versions.max_seconds') * 1000 };
    const child = spawn(process.execPath, [worker, 'watch', JSON.stringify(args)], { detached: true, stdio: 'ignore', cwd: root });
    child.on('error', cleanupStartFailed);
    child.unref();
  } catch (error) { cleanupStartFailed(error); }
}

/**
 * Versions that a process started through `current/` may still read. Its arguments name no version, so its start time does: the version that was the
 * newest then, and the one before it, because `current` moves a little after the folder is made. null = the processes could not be read.
 */
function startedThroughCurrent(dir: string, entries: ReadonlyArray<{ name: string; born: number }>, now: number, list: ProcessListing = () => spawnSync('ps', ['-axww', '-o', 'etime=,args='], { encoding: 'utf8', maxBuffer: SPAWN_MAX_BUFFER })): string[] | null {
  const said = list();
  if (said.error || said.status !== 0 || !said.stdout.trim()) return null;
  const through = `${join(dirname(dir), 'current')}${sep}`, held = new Set<string>();
  for (const line of said.stdout.split('\n')) {
    const m = /^\s*(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)\s+(.*)$/.exec(line);
    if (!m || !m[5]!.includes(through)) continue;
    const start = now - (((Number(m[1] ?? 0) * 24 + Number(m[2] ?? 0)) * 60 + Number(m[3])) * 60 + Number(m[4])) * 1000 + 2000;
    for (const e of entries.filter((x) => x.born <= start).sort((a, b) => b.born - a.born).slice(0, 2)) held.add(e.name);
  }
  return [...held];
}

/** When a version was made. Its changed date says nothing: each compile deletes `compiled/` from every other version, and on 12-29 01:29 that made 49 old
 *  versions of one spot young again (64 kept, 47 GB). A disk that keeps no birth time tells the changed date. */
const madeAt = (s: { birthtimeMs: number; mtimeMs: number; ctimeMs: number }): number => s.birthtimeMs > 0 ? s.birthtimeMs : Math.max(s.mtimeMs, s.ctimeMs);

/**
 * OLD-INSTALLS-GO: a dev install on a server without a Nexus never cleaned up (minim5, 12-24: 204 versions, 370 GB). It keeps this version, the one
 * before it, the newest proven one that is here, every one younger than `keepHours`, and every one a process uses. The oldest go first, `most` a time.
 */
export function pruneDevVersions(plan: { current: string; previous: string; proven: readonly string[]; keepHours: number; most: number; now?: number; deadline?: number }, dir: string,
  listProcesses?: ProcessListing, scanProcess?: ProcessScan, through?: ProcessListing, processState?: ProcessState, recheck = false, remove?: (path: string) => void): VersionPruneOutcome {
  const deadline = plan.deadline ?? Infinity;
  const entries = readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory() && VERSION_DIR_NAME.test(d.name))
    .map((d) => { const s = statSync(join(dir, d.name)); return { name: d.name, born: madeAt(s) }; });
  const all = entries.map((e) => e.name), none = (skipped: string): VersionPruneOutcome => ({ removed: [], kept: all, skipped });
  if (!all.includes(plan.current) || !all.includes(plan.previous)) return none('this version or the one before it is not in the folder');
  const proven = plan.proven.filter((sha) => /^[0-9a-f]{40}$/.test(sha)).map((sha) => all.find((name) => name.endsWith(`-${sha.slice(0, 12)}`))).find((name) => name !== undefined);
  if (!proven) return none(plan.proven.length ? 'no version here is proven' : 'HQ did not say which versions are proven');
  const held = startedThroughCurrent(dir, entries, Date.now(), through);
  if (!held) return none('the processes could not be read');
  const young = (plan.now ?? Date.now()) - plan.keepHours * 3_600_000;
  const old = entries.filter((e) => ![plan.current, plan.previous, proven, ...held].includes(e.name) && e.born < young).sort((a, b) => a.born - b.born);
  // One that a process uses must not take the place of one that can go.
  const valid = recheck ? (name: string) => {
    const record = readInstallRecord(dirname(dir));
    if (versionDirName(record?.versionDir) !== plan.current || versionDirName(record?.previous) !== plan.previous) return false;
    const fresh = readdirSync(dir, { withFileTypes: true }).filter(d => d.isDirectory() && VERSION_DIR_NAME.test(d.name))
      .map(d => { const s = statSync(join(dir, d.name)); return { name: d.name, born: madeAt(s) }; });
    const proof = plan.proven.filter(sha => /^[0-9a-f]{40}$/.test(sha)).map(sha => fresh.find(e => e.name.endsWith(`-${sha.slice(0, 12)}`))?.name).find(Boolean);
    const inUse = startedThroughCurrent(dir, fresh, Date.now(), through);
    return !!proof && !!inUse && ![plan.current, plan.previous, proof, ...inUse].includes(name)
      && !!fresh.find(e => e.name === name && e.born < (plan.now ?? Date.now()) - plan.keepHours * 3_600_000);
  } : undefined;
  return pruneUnusedVersions(dir, { removed: old.map((e) => e.name), kept: all.filter((name) => !old.some((e) => e.name === name)) }, listProcesses, scanProcess, processState, plan.most, deadline, valid, remove);
}

/**
 * 자식 PATH 앞에 «지금 이 CLI 를 돌리는 bun» 의 폴더를 붙인다.
 * 🩸 2026-09-24 실측: 크론의 PATH 는 `/usr/bin:/bin` 뿐이라 설치기가 `bun` 을 못 찾고 «공식 설치기로 bun 을 새로 깔려» 든다.
 *    야간 자동 self-update 가 크론에서 돌므로, 이미 떠 있는 bun 을 쓰게 한다(중복 설치·네트워크 없음).
 */
export function childPath(env: NodeJS.ProcessEnv = process.env, execPath: string = process.execPath): string {
  const bunDir = dirname(execPath);
  const current = env.PATH ?? '';
  return current.split(':').includes(bunDir) ? current : [bunDir, current].filter(Boolean).join(':');
}

// bun 1.4 는 maxBuffer(기본 1MiB)를 넘는 출력을 자르고 자식을 죽인다 — 설치·빌드 로그는 그보다 클 수 있다.
const SPAWN_MAX_BUFFER = 64 * 1024 * 1024;

/** The web screen of an install is built without its type check: main and the release run that check, and one wrong type in one page left
 *  every server on the old screen and stopped the new spots, which have no older one (12-23 14:17). */
const INSTALL_WEB_BUILD = { timeout: 15 * 60_000, env: { ELANOUS_PWA_INSTALL_BUILD: '1' } };
const execute = (command: string, args: string[], cwd: string, options?: { timeout?: number; env?: Record<string, string> }) => {
  const result = spawnSync(command, args, { cwd, encoding: 'utf8', timeout: options?.timeout, maxBuffer: SPAWN_MAX_BUFFER, env: { ...process.env, ...(options?.env ?? {}), PATH: childPath() } });
  return { status: result.status, stdout: result.stdout ?? '', stderr: result.error?.message ?? result.stderr ?? '' };
};

export interface WinUpdateFileLockPolicy {
  readonly stopVerifyTimeoutMs: number;
  readonly stopVerifyPollMs: number;
  readonly stopVerifyMinMs: number;
  readonly stopVerifyMaxMs: number;
  readonly asidePrefix: string;
}

export interface WindowsProcessIdentity {
  /** Absolute path to the live process executable image (e.g. C:\...\bun.exe). */
  readonly executablePath: string;
  /** Process creation timestamp in UTC epoch milliseconds. */
  readonly startedAtMs: number;
}

export type WindowsDaemonProbeState =
  | { readonly kind: 'stopped' }
  | { readonly kind: 'owned'; readonly pid: number }
  | { readonly kind: 'uncertain'; readonly pid: number; readonly reason: string };

export interface WindowsStopProbe {
  /** Returns verified daemon state (stopped · owned · uncertain); takes precedence over runningPid. */
  readonly probeState?: () => WindowsDaemonProbeState;
  /** Returns the owned daemon pid if running, or null once stopped. */
  readonly runningPid?: () => number | null;
  /** Sends a graceful stop request only to a verified owned daemon pid. */
  readonly requestStop?: (pid: number) => void;
  /** Clock in milliseconds (injectable for deterministic tests). */
  readonly now?: () => number;
  /** Policy YAML path override (defaults to graphs/policies/update-all.yaml). */
  readonly policyPath?: string;
}

export interface CreateWindowsStopProbeOpts {
  readonly prefix: string;
  readonly policy: WinUpdateFileLockPolicy;
  readonly runtimePaths?: readonly string[];
  readonly expectedBunPaths?: readonly string[];
  readonly isPidAlive?: (pid: number) => boolean;
  readonly inspectProcess?: (pid: number) => WindowsProcessIdentity | null;
  readonly killPid?: (pid: number) => void;
  readonly now?: () => number;
  readonly policyPath?: string;
  readonly shell?: Pick<ShellAdapterDeps, 'env' | 'existsSync'>;
}

export interface WindowsFileLockStepRow {
  readonly step: 'stop-verify' | 'bun-rename-aside' | 'bun-copy' | 'shim-stage' | 'shim-swap' | 'junction-switch' | 'rollback' | 'failed';
  readonly status: 'ok' | 'timed-out' | 'rolled-back' | 'partial' | 'failed';
  readonly target?: string;
  readonly detail?: string;
}

function defaultUpdateAllPolicyPath(): string {
  return join(import.meta.dir, '../../graphs/policies/update-all.yaml');
}

function isPositiveSafeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

/** Reads and clamps WIN-UPDATE-FILE-LOCK timing bounds from graphs/policies/update-all.yaml (throws if malformed). */
export function loadWinUpdateFileLockPolicy(policyPath: string = defaultUpdateAllPolicyPath()): WinUpdateFileLockPolicy {
  const raw = parseYaml(readFileSync(policyPath, 'utf8')) as {
    win_update_file_lock?: {
      stop_verify_timeout_ms?: unknown;
      stop_verify_poll_ms?: unknown;
      stop_verify_min_ms?: unknown;
      stop_verify_max_ms?: unknown;
      aside_prefix?: unknown;
    };
  } | null;
  const section = raw?.win_update_file_lock;
  if (!section || typeof section !== 'object') {
    throw new Error(`update-all policy missing win_update_file_lock section: ${policyPath}`);
  }
  const { stop_verify_min_ms, stop_verify_max_ms, stop_verify_timeout_ms, stop_verify_poll_ms, aside_prefix } = section;
  if (!isPositiveSafeInt(stop_verify_min_ms) || !isPositiveSafeInt(stop_verify_max_ms) || stop_verify_max_ms < stop_verify_min_ms) {
    throw new Error(`update-all policy win_update_file_lock clamp bounds invalid: ${policyPath}`);
  }
  if (!isPositiveSafeInt(stop_verify_timeout_ms) || !isPositiveSafeInt(stop_verify_poll_ms)) {
    throw new Error(`update-all policy win_update_file_lock wait values invalid: ${policyPath}`);
  }
  if (typeof aside_prefix !== 'string' || !aside_prefix.startsWith('.') || aside_prefix.trim() !== aside_prefix) {
    throw new Error(`update-all policy win_update_file_lock aside_prefix invalid: ${policyPath}`);
  }
  const stopVerifyTimeoutMs = Math.min(stop_verify_max_ms, Math.max(stop_verify_min_ms, stop_verify_timeout_ms));
  const stopVerifyPollMs = Math.min(stopVerifyTimeoutMs, stop_verify_poll_ms);
  return {
    stopVerifyTimeoutMs,
    stopVerifyPollMs,
    stopVerifyMinMs: stop_verify_min_ms,
    stopVerifyMaxMs: stop_verify_max_ms,
    asidePrefix: aside_prefix,
  };
}

function isOwnedPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function normalizeWindowsIdentityPath(filePath: string): string {
  return filePath.trim().replace(/^\\\\\?\\/, '').replaceAll('/', '\\').toLowerCase();
}

function discoverExpectedWindowsBunPaths(prefix: string, env: Readonly<Record<string, string | undefined>> = process.env): string[] {
  const candidates: string[] = [];
  const add = (candidate: string | null | undefined) => {
    const trimmed = candidate?.trim();
    if (!trimmed) return;
    candidates.push(trimmed);
  };
  try {
    const shimText = readFileSync(join(prefix, 'bin', 'elanous.cmd'), 'utf8');
    const match = /"([^"\r\n]+bun\.exe)"/i.exec(shimText);
    if (match?.[1]) add(expandShimBun(match[1], win32.join(prefix, 'bin', 'elanous.cmd'), env));
  } catch { /* shim absent or unreadable */ }
  if (basename(process.execPath).toLowerCase() === 'bun.exe') add(process.execPath);
  const localAppData = env.LOCALAPPDATA?.trim();
  if (localAppData) {
    const bunRoot = join(localAppData, 'Elanous', 'runtime', 'bun');
    try {
      for (const entry of readdirSync(bunRoot)) add(join(bunRoot, entry, 'bun.exe'));
    } catch { /* runtime bun dir absent */ }
  }
  return candidates;
}

/** The answer is read as UTF-8. Without the first statement a Korean Windows writes it in its own code page: a Korean account
 *  folder came back broken, never matched, and every `eln update` with the app open stopped (WIN-UPDATE-KOREAN-ACCOUNT-PATH). */
export function windowsProcessIdentityCommand(pid: number): string {
  return `[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); $p = Get-Process -Id ${pid} -ErrorAction Stop; [pscustomobject]@{ executablePath = $p.Path; startedAtUtc = $p.StartTime.ToUniversalTime().ToString('o') } | ConvertTo-Json -Compress`;
}

function defaultInspectWindowsProcess(
  pid: number,
  policy: WinUpdateFileLockPolicy,
  shellDeps?: Pick<ShellAdapterDeps, 'env' | 'existsSync'>,
): WindowsProcessIdentity | null {
  if (!isPositiveSafeInt(pid)) return null;
  const shell = userShell({
    platform: 'win32',
    existsSync: shellDeps?.existsSync,
    env: { ...(shellDeps?.env ?? process.env), SHELL: undefined, ELANOUS_GIT_BASH_PATH: undefined },
  });
  if (shell.kind !== 'pwsh' && shell.kind !== 'powershell') return null;
  const result = spawnWindowsPowerShell((exe, args, env) => spawnSync(exe, args, {
    encoding: 'utf8', timeout: policy.stopVerifyTimeoutMs, env, windowsHide: true,
  }), [...shell.args, '-NoProfile', '-NonInteractive', '-Command', windowsProcessIdentityCommand(pid)], process.env, shell.path);
  if (result.error || result.status !== 0 || !result.stdout?.trim()) return null;
  try {
    const parsed = JSON.parse(result.stdout.trim()) as { executablePath?: unknown; startedAtUtc?: unknown };
    if (typeof parsed.executablePath !== 'string' || !parsed.executablePath.trim()) return null;
    const startedAtMs = typeof parsed.startedAtUtc === 'string' ? Date.parse(parsed.startedAtUtc) : Number.NaN;
    if (!Number.isFinite(startedAtMs)) return null;
    return { executablePath: parsed.executablePath.trim(), startedAtMs };
  } catch {
    return null;
  }
}

/**
 * WIN-UPDATE-FILE-LOCK: builds a Windows daemon stop probe that verifies BOTH live executable image path
 * (this installation's bun.exe) and process start time against runtime.json before allowing termination.
 * If process identity cannot be verified (PID reuse, wrong image, start-time skew, or unreadable process),
 * reports `uncertain` so the updater aborts without killing the process.
 */
export function createWindowsStopProbe(opts: CreateWindowsStopProbeOpts): WindowsStopProbe {
  const runtimePaths = opts.runtimePaths ?? [
    join(elanousStateRoot(), 'nexus', 'runtime.json'),
    join(elanousStateRoot(), 'runtime.json'),
  ];
  const checkAlive = opts.isPidAlive ?? isOwnedPidAlive;
  const inspect = opts.inspectProcess ?? ((pid: number) => defaultInspectWindowsProcess(pid, opts.policy, opts.shell));
  const kill = opts.killPid ?? ((pid: number) => { process.kill(pid); });
  const expectedSet = new Set(
    (opts.expectedBunPaths ?? discoverExpectedWindowsBunPaths(opts.prefix, opts.shell?.env ?? process.env))
      .map(normalizeWindowsIdentityPath)
      .filter(Boolean),
  );

  const probeState = (): WindowsDaemonProbeState => {
    let parsed: { pid?: unknown; startedAt?: unknown } | null = null;
    for (const candidate of runtimePaths) {
      try {
        parsed = JSON.parse(readFileSync(candidate, 'utf8')) as { pid?: unknown; startedAt?: unknown };
        break;
      } catch { /* try next candidate */ }
    }
    if (!parsed || !isPositiveSafeInt(parsed.pid)) return { kind: 'stopped' };
    const pid = parsed.pid;
    if (!checkAlive(pid)) return { kind: 'stopped' };
    if (pid === process.pid) {
      return { kind: 'uncertain', pid, reason: 'runtime.json pid matches current updater process' };
    }
    const runtimeStartedAtMs = typeof parsed.startedAt === 'string' ? Date.parse(parsed.startedAt) : Number.NaN;
    if (!Number.isFinite(runtimeStartedAtMs)) {
      return { kind: 'uncertain', pid, reason: 'runtime.json missing valid startedAt' };
    }
    if (expectedSet.size === 0) {
      return { kind: 'uncertain', pid, reason: 'expected installation bun.exe path unavailable' };
    }
    const identity = inspect(pid);
    if (!identity || !identity.executablePath.trim() || !Number.isFinite(identity.startedAtMs)) {
      return { kind: 'uncertain', pid, reason: 'live process identity unreadable' };
    }
    if (!expectedSet.has(normalizeWindowsIdentityPath(identity.executablePath))) {
      return { kind: 'uncertain', pid, reason: `image path mismatch (${identity.executablePath})` };
    }
    // The service writes its start time itself, once its code is loaded: 91 s after the process began on the first start after an
    // install (measured 12-24). So a process that began earlier is the service; one that took over the number began later.
    const skewMs = identity.startedAtMs - runtimeStartedAtMs;
    if (skewMs > 0) {
      return { kind: 'uncertain', pid, reason: `start time mismatch (${skewMs}ms skew)` };
    }
    return { kind: 'owned', pid };
  };

  return {
    probeState,
    requestStop(pid: number): void {
      // Defense in depth: re-verify process identity immediately before signalling termination.
      const state = probeState();
      if (state.kind !== 'owned' || state.pid !== pid) return;
      try { kill(pid); } catch { /* already exited */ }
    },
    ...(opts.now ? { now: opts.now } : {}),
    ...(opts.policyPath ? { policyPath: opts.policyPath } : {}),
  };
}

function defaultWindowsStopProbe(
  prefix: string,
  policy: WinUpdateFileLockPolicy,
  shellDeps?: Pick<ShellAdapterDeps, 'env' | 'existsSync'>,
): WindowsStopProbe {
  // Never inspect a non-Windows host's operational runtime.json during win32 seam tests.
  if (process.platform !== 'win32') return { probeState: () => ({ kind: 'stopped' }) };
  return createWindowsStopProbe({ prefix, policy, shell: shellDeps });
}

function readWindowsDaemonProbeState(probe: WindowsStopProbe): WindowsDaemonProbeState {
  if (probe.probeState) return probe.probeState();
  const pid = probe.runningPid?.() ?? null;
  return pid === null ? { kind: 'stopped' } : { kind: 'owned', pid };
}

export async function verifyWindowsDaemonStopped(
  probe: WindowsStopProbe,
  policy: WinUpdateFileLockPolicy,
  wait: (milliseconds: number) => Promise<void>,
): Promise<{ stopped: boolean; uncertain?: boolean; pid: number | null; waitedMs: number; reason?: string; step: WindowsFileLockStepRow }> {
  const now = probe.now ?? Date.now;
  const initial = readWindowsDaemonProbeState(probe);
  if (initial.kind === 'stopped') {
    return {
      stopped: true,
      pid: null,
      waitedMs: 0,
      step: { step: 'stop-verify', status: 'ok', detail: 'daemon already stopped' },
    };
  }
  if (initial.kind === 'uncertain') {
    return {
      stopped: false,
      uncertain: true,
      pid: initial.pid,
      waitedMs: 0,
      reason: initial.reason,
      step: {
        step: 'stop-verify',
        status: 'failed',
        target: `pid:${initial.pid}`,
        detail: `process identity uncertain (${initial.reason}); not terminated`,
      },
    };
  }
  try { probe.requestStop?.(initial.pid); } catch { /* re-check via polling below */ }
  const started = now();
  let simulatedElapsed = 0;
  let lastPid: number = initial.pid;
  while (true) {
    const elapsed = Math.max(0, now() - started, simulatedElapsed);
    if (elapsed >= policy.stopVerifyTimeoutMs) {
      return {
        stopped: false,
        pid: lastPid,
        waitedMs: elapsed,
        step: {
          step: 'stop-verify',
          status: 'timed-out',
          target: `pid:${lastPid}`,
          detail: `daemon pid ${lastPid} still running after ${policy.stopVerifyTimeoutMs}ms`,
        },
      };
    }
    const sleepMs = Math.min(policy.stopVerifyPollMs, policy.stopVerifyTimeoutMs - elapsed);
    await wait(sleepMs);
    simulatedElapsed += sleepMs;
    const current = readWindowsDaemonProbeState(probe);
    if (current.kind === 'stopped') {
      const waitedMs = Math.max(0, now() - started, simulatedElapsed);
      return {
        stopped: true,
        pid: initial.pid,
        waitedMs,
        step: {
          step: 'stop-verify',
          status: 'ok',
          target: `pid:${initial.pid}`,
          detail: `daemon pid ${initial.pid} stopped in ${waitedMs}ms`,
        },
      };
    }
    if (current.kind === 'uncertain') {
      const waitedMs = Math.max(0, now() - started, simulatedElapsed);
      return {
        stopped: false,
        uncertain: true,
        pid: current.pid,
        waitedMs,
        reason: current.reason,
        step: {
          step: 'stop-verify',
          status: 'failed',
          target: `pid:${current.pid}`,
          detail: `process identity uncertain (${current.reason}); not terminated`,
        },
      };
    }
    lastPid = current.pid;
  }
}

export function parseWindowsFileLockSteps(stdout: string | undefined): WindowsFileLockStepRow[] {
  if (!stdout) return [];
  const validSteps = new Set<WindowsFileLockStepRow['step']>([
    'stop-verify', 'bun-rename-aside', 'bun-copy', 'shim-stage', 'shim-swap', 'junction-switch', 'rollback', 'failed',
  ]);
  const validStatuses = new Set<WindowsFileLockStepRow['status']>(['ok', 'timed-out', 'rolled-back', 'partial', 'failed']);
  const rows: WindowsFileLockStepRow[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    const match = /^WIN-LOCK-STEP:\s+(\S+)\s+(\S+)(?:\s+(.+))?$/.exec(line.trim());
    if (!match) continue;
    const step = match[1] as WindowsFileLockStepRow['step'];
    const status = match[2] as WindowsFileLockStepRow['status'];
    if (!validSteps.has(step) || !validStatuses.has(status)) continue;
    const target = match[3]?.trim();
    rows.push(target ? { step, status, target } : { step, status });
  }
  return rows;
}

export interface ReleaseUpdateOptions {
  version?: string;
  restart?: boolean;
  json?: boolean;
  alert?: boolean;
  keep?: number;
}

export interface ReleaseUpdateDeps {
  triggerRegisterRunner?: TriggerRegisterRunner;
  packageRoot?: string;
  verifyRestart?: (expectedCommit: string) => Promise<VerifyRestartResult>;
  /** 설치 성공 직후 문서 색인 따라잡기 킥 — SelfUpdateDeps.kickDocsIndex 와 같다. */
  kickDocsIndex?: (prefix: string) => void | Promise<void>;
  /** DOCTOR-CONTRACT-CLI-TRIGGER: 설치 성공 직후 doctor 계약 이행 킥(분리 자식 · 기다리지 않음). 기본 = `<prefix>/bin/elanous doctor --upgrade --json`. */
  kickDoctorUpgrade?: (prefix: string) => void | Promise<void>;
  /** DOCTOR-CONTRACT-CLI-TRIGGER test seam — the spawn boundary INSIDE the real post-install hook (config dir · spawn · live · exists). */
  doctorUpgradeHook?: DoctorUpgradeHook;
  exists?: (path: string) => boolean;
  shell?: Pick<ShellAdapterDeps, 'env' | 'existsSync'>;
  fetchInstaller?: (url: string) => Promise<string>;
  /** Bounded latest-release retry delay; injectable so retry behavior stays deterministic in tests. */
  wait?: (milliseconds: number) => Promise<void>;
  run?: (command: string, args: string[], cwd: string, input?: string, env?: NodeJS.ProcessEnv) => { status: number | null; stderr: string; stdout?: string };
  /** Where the note «the service is down on purpose» is kept; default = the config dir. */
  serviceHoldDir?: string;
  /** WIN-UPDATE-FILE-LOCK: Windows daemon stop probe seam (injectable on non-Windows hosts). */
  windowsStop?: WindowsStopProbe;
  os?: NodeJS.Platform;
  uid?: number;
  out?: { log: (text: string) => void; error: (text: string) => void };
  alert?: (text: string) => void;
  pruneVersions?: (plan: { current: string; previous: string; keep: number; prefix: string }) => VersionPruneOutcome;
  /** Process scope probe for pruning; when absent the host's process list is used. */
  listPruneProcesses?: ProcessListing;
  /** Per-process cwd/executable probe; when absent the host's lsof is used. */
  scanPruneProcess?: ProcessScan;
  /** Shadow-only rail-safe process listing override. */
  listRailSafeProcesses?: (pattern: string) => RailSafeProcessListing;
  /** Resolves pgrep's PID-only output to a command line; defaults to `ps -p <pid> -o command=`. */
  readRailSafeProcessCommand?: (pid: string) => string | null;
  /** Shadow-only release-run detector override. */
  isReleaseRunActive?: () => boolean;
  /** 릴리스 기준 URL 주입 — 환경변수와 설치 출처보다 우선한다. */
  releaseBase?: string;
  /** Locale detection override for user-facing refusal messages. */
  env?: NodeJS.ProcessEnv;
  /** Optional seam to resolve the latest offered release version before downloading/running the installer. */
  fetchLatestVersion?: (base: string) => Promise<string | null>;
}

function pruneReleaseVersions(plan: { current: string; previous: string; keep: number; prefix: string }, listProcesses?: ProcessListing, scanProcess?: ProcessScan): VersionPruneOutcome {
  const dir = join(plan.prefix, 'versions');
  const entries = readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => ({ name: entry.name, mtimeMs: statSync(join(dir, entry.name)).mtimeMs }));
  const all = entries.map((entry) => entry.name);
  if (plan.keep <= 0) return { removed: [], kept: all, skipped: 'keep<=0' };
  if (!plan.current || !plan.previous || !all.includes(plan.current) || !all.includes(plan.previous)) {
    return { removed: [], kept: all, skipped: '현재 또는 직전 판을 확인할 수 없음' };
  }
  const newest = [...entries].sort((a, b) => b.mtimeMs - a.mtimeMs).slice(0, plan.keep).map((entry) => entry.name);
  const kept = all.filter((name) => name === plan.current || name === plan.previous || newest.includes(name));
  const removed = all.filter((name) => !kept.includes(name));
  return pruneUnusedVersions(dir, { removed, kept }, listProcesses, scanProcess);
}

/** The build identity of an install.json — version, version folder and commit; empty when it cannot be read. */
function installedBuild(metadata: unknown): string {
  if (typeof metadata !== 'object' || metadata === null) return '';
  const { version, versionDir, commit } = metadata as { version?: unknown; versionDir?: unknown; commit?: unknown };
  if (typeof version !== 'string' || !version || typeof versionDir !== 'string' || !versionDir) return '';
  return JSON.stringify([version, versionDir, typeof commit === 'string' ? commit : '']);
}

/** A release update never packs the checkout: the downloaded installer verifies its own release tarball. */
export async function runReleaseUpdate(options: ReleaseUpdateOptions = {}, deps: ReleaseUpdateDeps = {}): Promise<SelfUpdateResult> {
  const kicks: Promise<void>[] = [];
  const prefix = installPrefixForCliRoot(resolve(deps.packageRoot ?? resolve(import.meta.dir, '../..')), deps.exists ?? existsSync);
  const readBuild = (): { identity: string; commit: string } => {
    try { const record = JSON.parse(readFileSync(join(prefix!, 'install.json'), 'utf8')); return { identity: installedBuild(record), commit: typeof record.commit === 'string' ? record.commit : '' }; }
    catch { return { identity: '', commit: '' }; }
  };
  const before = prefix ? readBuild() : { identity: '', commit: '' };
  // The open desktop app starts a dead service again by itself: not while its files are being replaced.
  const release = prefix ? holdService(deps.serviceHoldDir ?? getElanousConfigDir(), 'update') : () => {};
  let result: SelfUpdateResult;
  try { result = await settleDocsIndexKicks(kicks, await runReleaseUpdateCore(options, deps, kicks)); }
  finally { release(); }
  const after = prefix ? readBuild() : { identity: '', commit: '' };
  if (prefix && result.exitCode === 0 && result.restarted && result.installedVersion && !result.rolledBackTo
    && before.identity && after.identity && before.identity !== after.identity && after.commit) {
    const health: VerifyRestartResult = await (deps.verifyRestart ?? defaultVerifyRestart)(after.commit).catch(() => ({ ok: false }));
    if (health.ok && health.daemonSha && (after.commit.startsWith(health.daemonSha) || health.daemonSha.startsWith(after.commit))) registerTriggersAfterUpdate(prefix, deps.triggerRegisterRunner, deps.out);
  }
  return result;
}

const RELEASE_SEMVER_RE = /^[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
function normalizeReleaseSemver(raw: string | null | undefined): string | null {
  const trimmed = raw?.trim().replace(/^v(?=[0-9])/, '');
  return trimmed && RELEASE_SEMVER_RE.test(trimmed) ? trimmed : null;
}

async function resolveLatestReleaseVersion(base: string, windows: boolean, deps: ReleaseUpdateDeps): Promise<string | null> {
  if (deps.fetchLatestVersion) {
    try { return normalizeReleaseSemver(await deps.fetchLatestVersion(base)); } catch { return null; }
  }
  if (deps.fetchInstaller || !/^https?:\/\//i.test(base)) return null;
  try {
    const probeUrl = `${base}/latest/download/${windows ? 'install.ps1' : 'install.sh'}`;
    const response = await fetch(probeUrl, { method: 'HEAD', redirect: 'follow' });
    const match = response.url.match(/\/download\/(v?[^/?#]+)\//);
    return normalizeReleaseSemver(match?.[1]);
  } catch {
    return null;
  }
}

async function runReleaseUpdateCore(options: ReleaseUpdateOptions, deps: ReleaseUpdateDeps, kicks: Promise<void>[]): Promise<SelfUpdateResult> {
  const out = deps.out ?? console;
  let selection: Pick<SelfUpdateResult, 'releaseBase' | 'releaseBaseSource'> = {};
  let installPrefix: string | null = null;
  let winFileLockSteps: WindowsFileLockStepRow[] | undefined;
  const finish = (result: SelfUpdateResult): SelfUpdateResult => {
    result = { ...result, ...selection, ...(winFileLockSteps ? { winFileLockSteps } : {}) };
    if (options.alert && result.exitCode !== 0) (deps.alert ?? defaultAlert)(`⛔ elanous self-update 실패(exit ${result.exitCode}): ${result.reason}`);
    if (installPrefix) kicks.push(kickDocsIndexAfterInstall(result, installPrefix, deps.kickDocsIndex));
    if (installPrefix) kicks.push(kickDoctorUpgradeAfterInstall(result, installPrefix, deps.kickDoctorUpgrade, deps.doctorUpgradeHook));
    if (options.json) out.log(JSON.stringify(result));
    else out.log(`release-update: installed=${result.installedVersion ?? 'none'} restarted=${result.restarted} reason=${result.reason}`);
    return result;
  };
  const fail = (exitCode: 1 | 2, reason: string): SelfUpdateResult => finish({ exitCode, installedVersion: null, decision: null, restarted: false, reason });
  const packageRoot = resolve(deps.packageRoot ?? resolve(import.meta.dir, '../..'));
  const exists = deps.exists ?? existsSync;
  const holder = resolve(packageRoot, '..', '..');
  const parent = resolve(holder, '..');
  const prefix = basename(parent) === 'versions' && exists(join(resolve(parent, '..'), 'install.json'))
    ? resolve(parent, '..')
    : basename(holder) === 'current' && exists(join(parent, 'install.json')) ? parent
    : exists(join(holder, 'install.json')) ? holder : null;
  if (!prefix) return fail(2, `설치 prefix 확인 실패 (install.json 없음): ${packageRoot}`);
  installPrefix = prefix;
  const version = options.version?.trim();
  if (options.version !== undefined && (!version || !/^[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?$/.test(version))) {
    return fail(2, `잘못된 릴리스 버전: ${options.version}`);
  }
  const source = readInstallSource(packageRoot, exists);
  const inferred = source?.match(/^(https?:\/\/[^?#]+|file:\/\/[^?#]+)\/(?:latest\/download|download\/v[^/]+)\/elanous\.tgz$/)?.[1];
  const base = (deps.releaseBase ?? process.env.ELANOUS_RELEASE_BASE ?? inferred ?? 'https://github.com/ElanvitalAI/elanous/releases').replace(/\/+$/, '');
  selection = { releaseBase: base, releaseBaseSource: deps.releaseBase !== undefined ? 'option' : process.env.ELANOUS_RELEASE_BASE !== undefined ? 'env' : inferred ? 'install-source' : 'default' };
  const isTailnet = (value: string | null): boolean => {
    try { return value !== null && new URL(value).hostname.toLowerCase().endsWith('.ts.net'); }
    catch { return false; }
  };
  if (isTailnet(source) && !isTailnet(base)) return fail(2, '내부 설치본을 공개 기준으로 바꾸지 않는다');
  const windows = (deps.os ?? platform()) === 'win32';
  let checkedVersion: string | null = null;
  if (!version) {
    let installed: string | null = null;
    try {
      const raw: unknown = JSON.parse(readFileSync(join(prefix, 'install.json'), 'utf8'));
      if (typeof raw === 'object' && raw !== null && 'version' in raw && raw.version != null && raw.version !== '') {
        installed = typeof raw.version === 'string' ? normalizeReleaseSemver(raw.version) : null;
        if (!installed) return fail(1, 'Cannot determine the installed version; leaving the installation unchanged.');
      }
    } catch { /* missing or unreadable install.json */ }
    const offered = installed ? await resolveLatestReleaseVersion(base, windows, deps) : null;
    checkedVersion = offered;
    if (installed && !offered) return fail(1, 'Cannot determine the latest release; leaving the installed version unchanged.');
    if (installed && offered && Bun.semver.order(offered, installed) < 0) {
      const locale = detectLocale(deps.env ?? process.env);
      return fail(2, locale === 'ko'
        ? `더 낮은 판으로 바꾸지 않습니다: 현재 ${installed}, 받으려는 판 ${offered}. 일부러 내리려면 --version ${offered} 으로 지정하세요.`
        : `Refusing to downgrade from ${installed} to ${offered}. Pass --version ${offered} to downgrade explicitly.`);
    }
  }
  const url = `${base}/${version ? `download/v${version}` : 'latest/download'}/${windows ? 'install.ps1' : 'install.sh'}`;
  let installer = '';
  try {
    const fetchInstaller = deps.fetchInstaller ?? (async (address) => {
      const response = await fetch(address);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return response.text();
    });
    const attempts = version ? 1 : 3;
    let lastError: unknown;
    let fetchedInstaller = false;
    for (let attempt = 1; attempt <= attempts; attempt++) {
      try {
        installer = await fetchInstaller(url);
        if (!installer.trim()) throw new Error('empty installer');
        fetchedInstaller = true;
        break;
      } catch (error) {
        lastError = error;
        if (attempt < attempts) await (deps.wait ?? ((milliseconds) => new Promise<void>((resolve) => setTimeout(resolve, milliseconds))))(1_000 * attempt);
      }
    }
    if (!fetchedInstaller) throw lastError ?? new Error('installer download failed');
  } catch (error) {
    return fail(1, `설치기 다운로드 실패 (${url}): ${String(error)}`);
  }
  let previous = '';
  let previousBuild = '';
  let previousCommit = '';
  let replacedDev: { from: string; to: string } | null = null;
  try {
    const metadata: unknown = JSON.parse(readFileSync(join(prefix, 'install.json'), 'utf8'));
    previousBuild = installedBuild(metadata);
    if (typeof metadata === 'object' && metadata !== null && typeof (metadata as { commit?: unknown }).commit === 'string') {
      previousCommit = (metadata as { commit: string }).commit;
    }
    if (typeof metadata === 'object' && metadata !== null && (metadata as { channel?: unknown }).channel === 'dev') {
      const fromDir = typeof (metadata as { versionDir?: unknown }).versionDir === 'string' ? (metadata as { versionDir: string }).versionDir : '';
      replacedDev = { from: fromDir, to: '' };
    }
    if (typeof metadata === 'object' && metadata !== null && 'versionDir' in metadata && typeof metadata.versionDir === 'string') {
      const dir = metadata.versionDir;
      if (/^versions\/[a-zA-Z0-9._-]+$/.test(dir) && !dir.includes('..')) previous = basename(dir);
    }
  } catch { previous = ''; }
  const run = deps.run ?? ((command: string, args: string[], cwd: string, input?: string, env?: NodeJS.ProcessEnv) => {
    const result = spawnSync(command, args, { cwd, encoding: 'utf8', input, maxBuffer: SPAWN_MAX_BUFFER, env: windows ? env : { ...process.env, ...env, PATH: childPath() } });
    return { status: result.status, stderr: result.error?.message ?? result.stderr ?? '', stdout: result.stdout ?? '' };
  });
  let railSafeEntries: Array<{ name: string; mtimeMs: number }> = [];
  try {
    railSafeEntries = readdirSync(join(prefix, 'versions'), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => ({ name: entry.name, mtimeMs: statSync(join(prefix, 'versions', entry.name)).mtimeMs }));
  } catch { /* shadow observation cannot change the install decision */ }
  let railSafe: ReturnType<typeof assessRailSafe> = { wouldBlock: false, reasons: [], heldVersions: [], releaseRunActive: false };
  try {
    railSafe = assessRailSafe({
      entries: railSafeEntries,
      current: previous,
      daemonSha: previousCommit,
      keep: options.keep ?? 3,
      versionsDir: join(prefix, 'versions'),
      ...(deps.listRailSafeProcesses ? { listProcesses: deps.listRailSafeProcesses } : {}),
      ...(deps.readRailSafeProcessCommand ? { readProcessCommand: deps.readRailSafeProcessCommand } : {}),
      ...(deps.isReleaseRunActive ? { isReleaseRunActive: deps.isReleaseRunActive } : {}),
    });
  } catch { /* shadow observation cannot change the install decision */ }
  try { debug.log('self-update.rail-safe', 'shadow', railSafe); } catch { /* shadow observation never changes update decisions */ }
  try {
    const env = envLiteral({ ELANOUS_VERSION: version ?? checkedVersion ?? '', ELANOUS_INSTALL_SOURCE: '', ELANOUS_RELEASE_BASE: base });
    let install: ReturnType<typeof run>;
    if (windows) {
      // WIN-UPDATE-FILE-LOCK: verify the Windows daemon stopped within the policy budget before touching any file.
      const lockPolicy = loadWinUpdateFileLockPolicy(deps.windowsStop?.policyPath);
      const waitFn = deps.wait ?? ((milliseconds: number) => new Promise<void>((resolveWait) => setTimeout(resolveWait, milliseconds)));
      const stopCheck = await verifyWindowsDaemonStopped(deps.windowsStop ?? defaultWindowsStopProbe(prefix, lockPolicy, deps.shell), lockPolicy, waitFn);
      winFileLockSteps = [stopCheck.step];
      if (!stopCheck.stopped) {
        if (stopCheck.uncertain) {
          try { debug.log('self-update', 'win-file-lock-pid-identity-uncertain', { pid: stopCheck.pid, reason: stopCheck.reason }); } catch { /* observe only */ }
          return fail(1, `데몬 프로세스 신원 불확실(pid ${stopCheck.pid}, ${stopCheck.reason ?? 'unknown'}): 종료하지 않고 갱신 중단 — 옛 판 유지. 다음: 실행 중인 프로세스를 확인하고 eln nexus stop 후 다시 시도`);
        }
        try { debug.log('self-update', 'win-file-lock-stop-timeout', { pid: stopCheck.pid, waitedMs: stopCheck.waitedMs, budgetMs: lockPolicy.stopVerifyTimeoutMs }); } catch { /* observe only */ }
        return fail(1, `정지 확인 시간 초과(daemon pid ${stopCheck.pid}, ${lockPolicy.stopVerifyTimeoutMs}ms): 변경 없음 — 옛 판 유지. 다음: eln nexus stop 실행 후 다시 시도`);
      }
      // A preferred interactive Git Bash cannot run the PowerShell installer.
      const child = envLiteral({ ...(deps.shell?.env ?? process.env), ...env });
      const paths = [dirname(process.execPath)];
      for (const key of Object.keys(child)) {
        if (key.toLowerCase() !== 'path') continue;
        const value = child[key];
        if (value) paths.push(value);
        delete child[key];
      }
      child.PATH = paths.join(';');
      const missingShell = () => {
        const tool = loadOnboardingPolicy().tools.find(t => t.command === 'pwsh');
        return fail(1, `needs-user-shell: ${tool?.label ?? 'PowerShell'} → ${tool?.install?.win32 ?? 'eln doctor --onboarding'}`);
      };
      let shell;
      try {
        shell = userShell({ platform: 'win32', existsSync: deps.shell?.existsSync,
          env: { ...child, SHELL: undefined, ELANOUS_GIT_BASH_PATH: undefined } });
      } catch (error) {
        if (error instanceof Error && error.message === 'needs-user-shell') return missingShell();
        throw error;
      }
      if (shell.kind !== 'pwsh' && shell.kind !== 'powershell') return missingShell();
      // -File binds the param block and keeps the prefix out of PowerShell source. PS 5.1 needs a UTF-8 BOM.
      const dir = mkdtempSync(join(tmpdir(), 'elanous-update-'));
      try {
        const file = join(dir, 'install.ps1');
        writePs1File(file, installer);
        install = spawnWindowsPowerShell((exe, args, env) => run(exe, args, prefix, undefined, env),
          [...shell.args, '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
          // Keep the native switch for pinned installers with older argument parsers.
          '-File', file, version ? '-Yes' : '--yes', '-Prefix', prefix, '-NoModifyPath'], child, shell.path);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
      winFileLockSteps = [...winFileLockSteps, ...parseWindowsFileLockSteps(install.stdout)];
    } else {
      install = run('bash', ['-s', '--', '--yes', '--no-modify-path', ...(version ? ['--allow-downgrade'] : []), '--prefix', prefix], prefix, installer, env);
    }
    const partialRollbacks = windows && winFileLockSteps
      ? winFileLockSteps.filter((row) => row.step === 'rollback' && row.status === 'partial')
      : [];
    if (install.status === 3 && !version) {
      const detail = install.stderr.trim();
      const locale = detectLocale(deps.env ?? process.env);
      return fail(2, detail || (locale === 'ko' ? '더 낮은 판으로 바꾸지 않습니다' : 'Refusing to downgrade to an older version'));
    }
    if (install.status !== 0 || partialRollbacks.length > 0) {
      if (windows && winFileLockSteps) {
        winFileLockSteps = [...winFileLockSteps, { step: 'failed', status: 'failed', detail: install.stderr.trim() || String(install.status) }];
      }
      if (partialRollbacks.length > 0) {
        const failedTargets = partialRollbacks.map((row) => row.target).filter((target): target is string => Boolean(target));
        const targetText = failedTargets.length > 0 ? failedTargets.join(', ') : 'install.json';
        const isInstallJson = failedTargets.length === 0 || failedTargets.some((target) => /(?:^|[\\/])install\.json$/i.test(target));
        const partialNote = isInstallJson
          ? `부분 되돌림(install.json 복원 중 잠금: ${targetText}) — 실제 실행 판과 메타데이터가 어긋날 수 있음. 다음: 잠금을 풀고 eln self-update 를 다시 실행`
          : `부분 되돌림(복원 중 잠금: ${targetText}) — 일부 파일이 옛 판으로 복원되지 않았을 수 있음. 다음: 잠금을 풀고 eln self-update 를 다시 실행`;
        return fail(1, `설치 실패(${partialNote}): ${install.stderr.trim() || install.status}`);
      }
      return fail(1, `설치 실패: ${install.stderr.trim() || install.status}`);
    }
    const metadata: unknown = JSON.parse(readFileSync(join(prefix, 'install.json'), 'utf8'));
    const installedVersion = typeof metadata === 'object' && metadata !== null && 'version' in metadata && typeof metadata.version === 'string'
      ? metadata.version : null;
    if (!installedVersion) return fail(1, '설치판 확인 실패: install.json version 없음');
    if (replacedDev) {
      const toDir = typeof metadata === 'object' && metadata !== null && typeof (metadata as { versionDir?: unknown }).versionDir === 'string'
        ? (metadata as { versionDir: string }).versionDir : installedVersion;
      replacedDev = { from: replacedDev.from, to: toDir };
      try { debug.log('self-update', 'dev-replaced', replacedDev); } catch { /* 관측 실패가 갱신을 막지 않는다 */ }
    }
    const internalRevision = isTailnet(source) && version?.match(/^(.*)-([0-9a-f]{12})$/);
    if (version && installedVersion !== version && (!internalRevision || installedVersion !== internalRevision[1])) {
      return fail(1, `설치판 버전 불일치: 요청 ${version}, 설치 ${installedVersion}`);
    }
    let prune: VersionPruneOutcome;
    try {
      const current = typeof metadata === 'object' && metadata !== null && 'versionDir' in metadata && typeof metadata.versionDir === 'string'
        && /^versions\/[a-zA-Z0-9._-]+$/.test(metadata.versionDir) && !metadata.versionDir.includes('..') ? basename(metadata.versionDir) : '';
      // runReleaseUpdate → pruneReleaseVersions → pruneUnusedVersions (all-UID cwd/executable guard).
      prune = (deps.pruneVersions ?? ((plan) => pruneReleaseVersions(plan, deps.listPruneProcesses, deps.scanPruneProcess)))({ current, previous, keep: options.keep ?? 3, prefix });
    } catch (error) {
      prune = { removed: [], kept: [], skipped: `정리 실패: ${String(error)}` };
    }
    if (!options.restart) return finish({ exitCode: 0, installedVersion, decision: null, restarted: false, prune, reason: '--restart 없음: 재시작하지 않음' });
    // REL6: the same build again (version · folder · commit unchanged) leaves the running daemon as it is.
    if (previousBuild && previousBuild === installedBuild(metadata)) {
      return finish({ exitCode: 0, installedVersion, decision: null, restarted: false, prune, reason: `already at ${installedVersion} · restart skipped` });
    }
    const os = deps.os ?? platform();
    const command = os === 'darwin' ? 'launchctl' : os === 'linux' ? 'systemctl' : null;
    if (!command) return finish({ exitCode: 1, installedVersion, decision: null, restarted: false, prune, reason: `지원하지 않는 플랫폼: ${os}` });
    const args = os === 'darwin' ? ['kickstart', '-k', `gui/${deps.uid ?? process.getuid?.() ?? userInfo().uid}/com.elanous.nexus`] : ['--user', 'restart', 'elanous-nexus'];
    const restart = run(command, args, prefix);
    return finish({ exitCode: restart.status === 0 ? 0 : 1, installedVersion, decision: null, restarted: restart.status === 0, prune, reason: restart.status === 0 ? '재시작 완료' : `재시작 실패: ${restart.stderr.trim() || restart.status}` });
  } catch (error) {
    return fail(1, `설치 또는 재시작 실패: ${String(error)}`);
  }
}

/** True when install.json `source` is a local package tarball installed by the desktop app (not a release URL or checkout). */
export function isDesktopAppInstallSource(source: string | null): boolean {
  if (!source) return false;
  if (/^(?:https?:|file:)\/\//.test(source)) return false;
  return /\.(?:tgz|tar\.gz)$/i.test(source);
}

/** 설치본의 `install.json` 에서 `source` 를 읽는다 — prefix 는 판 폴더·`current`·prefix 셋 중 install.json 이 있는 곳. */
function readInstallSource(cliRoot: string, exists: (path: string) => boolean, readText: (path: string) => string = (p) => readFileSync(p, 'utf8')): string | null {
  const prefix = installPrefixForCliRoot(cliRoot, exists);
  if (!prefix) return null;
  try {
    const metadata = JSON.parse(readText(join(prefix, 'install.json'))) as { source?: unknown };
    return typeof metadata.source === 'string' && metadata.source.trim() ? metadata.source.trim() : null;
  } catch {
    return null;
  }
}

function installPrefixForCliRoot(cliRoot: string, exists: (path: string) => boolean): string | null {
  const holder = resolve(cliRoot, '..', '..');
  const parent = resolve(holder, '..');
  return basename(parent) === 'versions' && exists(join(resolve(parent, '..'), 'install.json')) ? resolve(parent, '..')
    : basename(holder) === 'current' && exists(join(parent, 'install.json')) ? parent
    : exists(join(holder, 'install.json')) ? holder : null;
}

function isDesktopOwned(cliRoot: string, exists: (path: string) => boolean, readText: (path: string) => string = (p) => readFileSync(p, 'utf8')): boolean {
  const prefix = installPrefixForCliRoot(cliRoot, exists);
  try { return !!prefix && JSON.parse(readText(join(prefix, 'install.json'))).owner === 'desktop-app'; }
  catch { return false; }
}

/** Output only; never uses a title to decide whether to install. */
export function missingFixCommitTitles(checkout: string, installed: string, main: string, git: NonNullable<SelfUpdateDeps['git']>): string {
  if (!/^[a-f0-9]{12,40}$/i.test(installed) || !/^[a-f0-9]{12,40}$/i.test(main)) return 'main 엔 있고 운영엔 없는 수리: 판정 불가';
  const result = git(checkout, ['log', '--format=%s', '--no-merges', `${installed}..${main}`]);
  if (result.status !== 0) return 'main 엔 있고 운영엔 없는 수리: 판정 불가';
  const titles = result.stdout.split(/\r?\n/).map((line) => line.trim()).filter((line) => /\bfix(?:es|ed)?\b|(?:^|[(:])fix[:)]/i.test(line))
    .map((line) => line.replace(/[\r\n\t]+/g, ' ').slice(0, 160)).slice(0, 10);
  return `main 엔 있고 운영엔 없는 수리: ${titles.length ? titles.join(' · ') : '없음'}`;
}

interface EdgeRailState { canary: NonNullable<EdgeRailInput['canary']>; mainCommit: string; lastRunId?: string; countedRunIds?: string[]; failureRate?: NonNullable<EdgeRailInput['failureRate']>; promoted?: boolean; rolledBack?: boolean }

function saveEdgeRailState(file: string, state: EdgeRailState): void {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  // ps1-encoding: not-ps1 staged update state JSON
  writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`);
  renameSync(tmp, file);
}

/** 런 원장에서: `start` 가 캐너리 시작 이후이고 마지막 `run-status` 가 `completed` 인 런만 참. 못 읽으면 거짓. */
export function canaryRunSucceededInLedger(runId: string, sinceIso: string, dir?: string): boolean {
  try {
    const entries = (dir ? loadRunLedger(runId, dir) : loadRunLedger(runId)) ?? [];
    const started = Date.parse(entries.find((entry) => entry.event === 'start')?.timestamp ?? '');
    const last = entries.filter((entry) => entry.event === 'run-status').at(-1);
    return Number.isFinite(started) && started >= Date.parse(sinceIso) && last?.data.runStatus === 'completed';
  } catch { return false; }
}

/** PKG-IMPORT-CLOSURE-RELATIVE-FAILOPEN-FU (#46857 post-land review): the ONE «may the edge rail restart the live nexus?» judgement —
 *  restartEdgeRail and runEdgeRailUpdate's prechecks (before a rollback · before an install) both ask it. They used to differ: the
 *  precheck read only liveRestartBlocked() (ignoring allowLiveRestart), so `allowLiveRestart: false` passed the precheck, installed and
 *  switched `current`, and only then had its restart refused — a half-applied rail · and `allowLiveRestart: true` was refused up front
 *  although the restart itself would run. An injected restartEdgeRail is never blocked here (it is the restart). */
export function railRestartBlocked(deps: Pick<SelfUpdateDeps, 'restartEdgeRail' | 'allowLiveRestart'>, env: NodeJS.ProcessEnv = process.env): boolean {
  return !deps.restartEdgeRail && (deps.allowLiveRestart === false || (deps.allowLiveRestart !== true && liveRestartBlocked(env)));
}

export async function restartEdgeRail(deps: SelfUpdateDeps, checkout: string, timeout?: number): Promise<boolean> {
  if (deps.restartEdgeRail) return deps.restartEdgeRail();
  if (railRestartBlocked(deps)) return false;
  const os = deps.os ?? platform();
  const command = os === 'darwin' ? 'launchctl' : os === 'linux' ? 'systemctl' : null;
  if (!command) return false;
  const args = os === 'darwin' ? ['kickstart', '-k', `gui/${deps.uid ?? process.getuid?.() ?? userInfo().uid}/com.elanous.nexus`] : ['--user', 'restart', 'elanous-nexus'];
  return (deps.run ?? execute)(command, args, checkout, { timeout }).status === 0;
}

/**
 * RAIL-BOOT-NO-NEXUS-HOST: the boot probe restarts and probes com.elanous.nexus. A hand host that never installed
 * the nexus service (msb1 · minim5 · spot · wsl) has nothing to boot — kickstart fails and every install there
 * was rolled back (12-16 #46857 → rail rc=1 on every run). Judged by the static service definition (as the
 * telegram runner is), never by load state: a hosted nexus that crashed or was booted out is still probed.
 * Unknown platform = hosted (probe runs).
 */
export function railNexusHosted(deps: SelfUpdateDeps): boolean {
  if (deps.railNexusHosted) return deps.railNexusHosted();
  if (deps.restartEdgeRail) return true;
  const os = deps.os ?? platform();
  // the launchd plist path is the one hq/transfer.ts already owns (`$HOME/…/<label>.plist`) — no second host-path literal here
  if (os === 'darwin') return serviceDefinitionPresent(defaultServicePlistPath('com.elanous.nexus').replace('$HOME', homedir()));
  if (os === 'linux') return serviceDefinitionPresent(join(homedir(), '.config', 'systemd', 'user', 'elanous-nexus.service'));
  return true;
}

/** Only ENOENT reads as «not hosted» · any other error (EACCES …) = cannot tell = hosted (the probe runs · fail-closed). */
export function serviceDefinitionPresent(path: string, stat: (p: string) => unknown = statSync): boolean {
  try { stat(path); return true; }
  catch (e) { return (e as NodeJS.ErrnoException | null)?.code !== 'ENOENT'; }
}

// The updater runs from the pinned checkout, so recovery never needs to load the failed package.
async function activateRailBuild(
  installed: ReturnType<typeof installDevBuild>, sha: string, checkout: string, deps: SelfUpdateDeps,
  { policy: { boot }, host, incident }: import('../kit/stage-ledger/rail.js').RailIo, bun?: ServerBunMove,
): Promise<{ failure: SelfUpdateResult | null; nexusVersion: string | null }> {
  const restart = () => restartEdgeRail(deps, checkout, boot.windowMs).catch(() => false);
  const now = deps.railProbe?.now ?? (() => performance.now());
  const bootVersion = async (commit: string) => {
    const deadline = now() + boot.windowMs;
    const restarted = await restart();
    const windowMs = deadline - now();
    const probe = restarted && windowMs > 0 ? await probeRailBoot(commit, { ...boot, windowMs }, deps.railProbe)
      .catch(() => ({ ok: false, nexusVersion: null })) : { ok: false, nexusVersion: null };
    return { restarted, healthy: probe.ok, nexusVersion: probe.nexusVersion };
  };
  const { restarted, healthy, nexusVersion } = await bootVersion(sha);
  const installedProductVersion = installed.record.version?.trim() || null;
  if (healthy && installedProductVersion && nexusVersion === installedProductVersion) return { failure: null, nexusVersion };
  if (healthy || (nexusVersion && nexusVersion !== installedProductVersion)) {
    const reason = `rail-service-stale: installed=${installedProductVersion ?? 'unknown'} nexus=${nexusVersion ?? 'unknown'}`;
    try { incident?.({ key: `rail-service-stale:${host}:${sha}`, owner: boot.owner, severity: boot.severity, detail: reason, refs: [installed.versionDir] }); } catch { /* the rail result records the failure */ }
    if (healthy) return { failure: { exitCode: 1, installedVersion: installed.versionName, installedProductVersion, nexusStatusVersion: nexusVersion,
      decision: null, restarted, current: installed.versionDir, reason }, nexusVersion };
  }
  // The old build must start with the Bun it ran with, or the way back fails for the same reason.
  const bunBack = bun?.outcome !== 'moved' ? '' : bun.undo() ? ' · server bun put back' : ' · server bun could not be put back';

  const root = deps.installRoot ?? defaultInstallRoot();
  let restored: string | undefined;
  let recovered = false;
  let recovery = 'no previous version';
  try {
    // A concurrent update must never be rolled back on this attempt's evidence.
    const record = readInstallRecord(root);
    const link = join(root, 'current');
    if (installed.previous && installed.previous !== installed.versionDir
      && record?.versionDir === installed.versionDir && record.previous === installed.previous
      && normalizeInstallLinkTarget(readlinkSync(link), link) === installed.versionDir) {
      const rolled = rollbackDevInstall(deps);
      if (rolled.ok) {
        restored = rolled.versionName;
        recovered = (await bootVersion(rolled.record.commit ?? '')).healthy;
        recovery = recovered ? `restored ${restored}, health verified`
          : `both failed: previous ${restored} also failed boot verification, manual recovery required`;
      } else recovery = rolled.reason;
    } else if (installed.previous) recovery = 'rollback target changed or unchanged install';
  } catch (error) { recovery = `rollback failed: ${String(error)}`; }
  const reason = `rail ${host} ${sha}: ${restarted ? 'health deadline exceeded' : 'restart failed'} · ${recovery}${bunBack}`;
  incident?.({ key: `rail-boot:${host}:${sha}`, owner: boot.owner, severity: boot.severity,
    detail: reason, refs: [installed.versionDir, installed.previous].filter(Boolean) });
  return { failure: { exitCode: 1, installedVersion: installed.versionName, installedProductVersion, nexusStatusVersion: nexusVersion, decision: null, restarted,
    current: readInstallRecord(root)?.versionDir, rolledBackTo: restored,
    health: recovered ? 'rolled-back' : installed.previous ? 'rollback-failed' : 'no-rollback-target', reason }, nexusVersion };
}

export async function runEdgeRailUpdate(options: SelfUpdateOptions, deps: SelfUpdateDeps = {}): Promise<SelfUpdateResult> {
  const out = deps.out ?? console;
  const root = deps.installRoot ?? defaultInstallRoot();
  const record = readInstallRecord(root);
  const checkout = resolve(options.from ?? record?.source ?? deps.cliRoot ?? resolve(import.meta.dir, '../..'));
  const stateFile = join(deps.stateDir ?? elanousStateRoot(), 'self-update-edge-rail.json');
  const git = deps.git ?? ((cwd: string, args: string[]) => execute('git', args, cwd));
  const fail = (reason: string): SelfUpdateResult => {
    const result: SelfUpdateResult = { exitCode: 2, installedVersion: null, decision: null, restarted: false, reason };
    out.log(options.json ? JSON.stringify(result) : `self-update --auto: hold — ${reason}`);
    return result;
  };
  if (options.dev || options.rollback || options.version || options.restart) return fail('--auto cannot combine with --dev, --rollback, --version or --restart');
  if (options.seat !== 'OP' && options.seat !== 'TC' && options.seat !== 'MK' && options.seat !== 'UX') return fail('--auto requires a known --seat (OP|TC|MK|UX)');
  if (!record?.commit) return fail('installed commit unknown');
  const currentName = versionDirName(record.versionDir);
  if (!currentName || !installEntryExists(root, currentName)) return fail('installed entry missing');
  try {
    const currentPath = join(root, 'current');
    if (normalizeInstallLinkTarget(readlinkSync(currentPath), currentPath) !== record.versionDir) return fail('current does not match installed record');
  } catch { return fail('current is not a version link'); }
  if (!options.from && (!record.source || /^(?:https?:|file:)/.test(record.source))) return fail('local checkout source unknown — use --from');
  if (!existsSync(join(checkout, 'scripts', 'install.sh'))) return fail('checkout installer missing');
  const verifiedRoot = git(checkout, ['rev-parse', '--show-toplevel']);
  try {
    if (verifiedRoot.status !== 0 || !verifiedRoot.stdout.trim() || realpathSync(verifiedRoot.stdout.trim()) !== realpathSync(checkout)) return fail('checkout git root mismatch');
  } catch { return fail('checkout git root mismatch'); }
  const head = git(checkout, ['rev-parse', '--verify', 'main']);
  if (head.status !== 0 || !/^[a-f0-9]{12,40}$/i.test(head.stdout.trim())) return fail('main commit unknown');
  if (!options.dryRun) {
    const tracked = git(checkout, ['diff', '--quiet', 'HEAD', '--']);
    const working = git(checkout, ['rev-parse', '--verify', 'HEAD']);
    if (tracked.status !== 0 || working.status !== 0 || working.stdout.trim() !== head.stdout.trim()) return fail('main is not the clean checkout HEAD');
    const untracked = git(checkout, ['ls-files', '--others', '--exclude-standard']);
    if (untracked.status !== 0 || untracked.stdout.trim()) return fail('checkout contains untracked files');
  }
  let state: EdgeRailState | null = null;
  if (existsSync(stateFile)) {
    try {
      const value: unknown = JSON.parse(readFileSync(stateFile, 'utf8'));
      if (value && typeof value === 'object' && 'canary' in value && 'mainCommit' in value) state = value as EdgeRailState;
      else return fail('invalid edge-rail state');
    } catch { return fail('invalid edge-rail state'); }
  }
  const mainCommit = head.stdout.trim();
  const config = deps.edgeRailConfig?.() ?? getUserConfig().harness?.edgeRail ?? {};
  const canary = state?.mainCommit === mainCommit ? state.canary : null;
  const observed = (deps.now ?? (() => new Date()))();
  if (!options.dryRun && canary && canary.okRuns < (config.canaryOkRuns ?? 3) && options.seat === 'OP' && (record.commit.startsWith(mainCommit) || mainCommit.startsWith(record.commit))
    && !options.failureRate && options.canaryRunId?.trim() && options.canaryRunId !== state?.lastRunId
    // 같은 런을 두 번 세지 않고, 캐너리 시작 뒤 «성공으로 끝난» 런만 센다(임의·과거·실패 id 로 승격을 열지 못하게).
    && !(state?.countedRunIds ?? []).includes(options.canaryRunId.trim())
    && (deps.canaryRunSucceeded ?? canaryRunSucceededInLedger)(options.canaryRunId.trim(), canary.startedAt)
    && Number.isFinite(observed.getTime()) && observed.getTime() >= Date.parse(canary.startedAt)) {
    const health = await (deps.verifyRestart ?? defaultVerifyRestart)(mainCommit);
    if (health.ok && health.daemonSha && (health.daemonSha.startsWith(mainCommit) || mainCommit.startsWith(health.daemonSha)) && state) {
      state = { ...state, canary: { ...canary, okRuns: canary.okRuns + 1 }, lastRunId: options.canaryRunId, countedRunIds: [...(state.countedRunIds ?? []), options.canaryRunId.trim()] };
      saveEdgeRailState(stateFile, state);
    }
  }
  const input: EdgeRailInput = {
    // 설정에서는 세 수치만 받는다 — 여분 키가 판단 입력(seat·failureRate·canary…)을 덮지 못하게.
    ...(config.canaryOkRuns !== undefined ? { canaryOkRuns: config.canaryOkRuns } : {}),
    ...(config.failureMultiplier !== undefined ? { failureMultiplier: config.failureMultiplier } : {}),
    ...(config.minSamples !== undefined ? { minSamples: config.minSamples } : {}),
    now: observed, mainCommit, installed: record.commit, seat: options.seat,
    canary: state?.mainCommit === mainCommit ? state.canary : null,
    failureRate: options.failureRate ?? (state?.mainCommit === mainCommit ? state.failureRate : null) ?? null,
    quietWindow: options.quietWindow === true, promoted: state?.mainCommit === mainCommit ? state.promoted : false,
  };
  // 이 main 은 이미 되돌렸다 — 새 main 이 올 때까지 다시 깔거나 승격하지 않는다.
  const plan = state?.mainCommit === mainCommit && state.rolledBack
    ? { decision: 'hold' as const, reason: 'this main was rolled back; waiting for a new main' }
    : planEdgeRail(input);
  const fixes = missingFixCommitTitles(checkout, record.commit, mainCommit, git);
  if (!options.dryRun) try { debug.log('self-update.edge-rail', 'plan', { decision: plan.decision, reason: plan.reason, seat: options.seat, mainCommit, installed: record.commit, fixes }); } catch { /* log sink optional */ }
  const emit = (result: SelfUpdateResult): SelfUpdateResult => {
    const autoRollback = input.failureRate ? 'active' as const : 'inactive-no-failure-rate' as const;
    const merged = { ...result, edgeRail: plan, missingFixes: fixes, autoRollback };
    out.log(options.json ? JSON.stringify(merged) : `self-update --auto: ${plan.decision} — ${plan.reason} · ${fixes}${autoRollback === 'active' ? '' : ' · 자동 되돌림 비활성 — 실패율 측정 원천 없음'}`);
    return merged;
  };
  if (options.dryRun || plan.decision === 'hold' || plan.decision === 'wait-quiet') return emit({ exitCode: 0, installedVersion: null, decision: null, restarted: false, reason: plan.reason });
  if (plan.decision === 'rollback' && (!record.previous || !versionDirName(record.previous))) return emit({ exitCode: 2, installedVersion: null, decision: null, restarted: false, reason: 'no previous version for rollback' });
  if (plan.decision === 'rollback' && railRestartBlocked(deps)) return emit({ exitCode: 2, installedVersion: null, decision: null, restarted: false, reason: 'live restart blocked' });
  if (plan.decision === 'rollback') {
    const rolled = (deps.rollbackEdgeRail ?? rollbackDevInstall)(deps);
    if (!rolled.ok) return emit({ exitCode: 2, installedVersion: null, decision: null, restarted: false, reason: rolled.reason });
    // 되돌린 main 은 표시해 둔다 — 캐너리 OK 수가 남아 있어도 다음 실행이 다시 승격하지 못하게.
    if (state?.mainCommit === mainCommit) saveEdgeRailState(stateFile, { ...state, promoted: false, rolledBack: true });
    else saveEdgeRailState(stateFile, { mainCommit, canary: { seat: 'OP', okRuns: 0, startedAt: input.now.toISOString() }, rolledBack: true });
    const restarted = await restartEdgeRail(deps, checkout);
    const health = restarted ? await (deps.verifyRestart ?? defaultVerifyRestart)(rolled.record.commit ?? '') : null;
    const confirmed = !!(health?.ok && health.daemonSha && rolled.record.commit
      && (health.daemonSha.startsWith(rolled.record.commit) || rolled.record.commit.startsWith(health.daemonSha)));
    return emit({ exitCode: confirmed ? 0 : 1, installedVersion: rolled.versionName, decision: null, restarted, current: `versions/${rolled.versionName}`, reason: confirmed ? plan.reason : `${plan.reason}; rollback health not confirmed` });
  }
  if (railRestartBlocked(deps)) return emit({ exitCode: 2, installedVersion: null, decision: null, restarted: false, reason: 'live restart blocked' });
  const installer = deps.installEdgeRail ?? ((next: SelfUpdateOptions, injected: SelfUpdateDeps) => runUpdateForInstallation(next, { cliRoot: injected.cliRoot, checkout: injected }));
  // The existing --from dev installer checks entry existence and restores current even when install.sh fails after relinking.
  const installed = await installer({ from: checkout, dev: true, restart: false }, { ...deps, compileAhead: deps.compileAhead ?? (liveRestartBlocked() ? undefined : compileAheadCli), suppressTriggerRegistration: true, notice: () => {}, out: { log: () => {}, error: () => {} } });
  if (installed.exitCode !== 0) return emit(installed);
  const nextRecord = readInstallRecord(root);
  const nextName = versionDirName(nextRecord?.versionDir);
  let currentLink = '';
  const currentPath = join(root, 'current');
  try { currentLink = normalizeInstallLinkTarget(readlinkSync(currentPath), currentPath); } catch { /* no valid installed current */ }
  if (!nextName || !installEntryExists(root, nextName) || nextRecord?.commit !== mainCommit || currentLink !== nextRecord.versionDir) {
    const rolled = record.versionDir && nextRecord?.previous === record.versionDir ? (deps.rollbackEdgeRail ?? rollbackDevInstall)(deps) : null;
    return emit({ ...installed, exitCode: 1, reason: `installed entry/commit not confirmed${rolled?.ok ? '; previous build restored' : '; rollback not confirmed'}` });
  }
  const restarted = await restartEdgeRail(deps, checkout);
  // 설치한 판이 재시작·건강에서 실패해 되돌렸으면 같은 main 을 다시 깔지 않게 표시한다.
  const markRolledBack = (): void => saveEdgeRailState(stateFile, { mainCommit, canary: { seat: 'OP', okRuns: 0, startedAt: input.now.toISOString() }, rolledBack: true });
  if (!restarted) {
    const rolled = record.versionDir && readInstallRecord(root)?.previous === record.versionDir
      ? (deps.rollbackEdgeRail ?? rollbackDevInstall)(deps) : null;
    if (rolled?.ok) markRolledBack();
    return emit({ ...installed, exitCode: 1, restarted: false, reason: `${plan.reason}; restart not confirmed${rolled?.ok ? '; previous build restored' : '; rollback not confirmed'}` });
  }
  const verified = await (deps.verifyRestart ?? defaultVerifyRestart)(mainCommit);
  if (!verified.ok || !verified.daemonSha || !(verified.daemonSha.startsWith(mainCommit) || mainCommit.startsWith(verified.daemonSha))) {
    const rolled = record.versionDir && readInstallRecord(root)?.previous === record.versionDir
      ? (deps.rollbackEdgeRail ?? rollbackDevInstall)(deps) : null;
    if (rolled?.ok) { markRolledBack(); await restartEdgeRail(deps, checkout); }
    return emit({ ...installed, exitCode: 1, restarted: true, reason: `${plan.reason}; restarted build health not confirmed${rolled?.ok ? '; previous build restored' : '; rollback not confirmed'}` });
  }
  if (plan.decision === 'canary-install') {
    const next: EdgeRailState = { mainCommit, canary: { seat: 'OP', okRuns: 0, startedAt: input.now.toISOString() }, ...(options.failureRate ? { failureRate: options.failureRate } : {}) };
    saveEdgeRailState(stateFile, next);
  } else if (state?.mainCommit === mainCommit && plan.decision === 'promote-all') {
    saveEdgeRailState(stateFile, { ...state, promoted: true });
  }
  if (installed.installedVersion && !installed.rolledBackTo && installedBuild(record) && installedBuild(nextRecord) && installedBuild(record) !== installedBuild(nextRecord)) registerTriggersAfterUpdate(root, deps.triggerRegisterRunner, out);
  compileInstalledCli(deps); // the install above ran without a rail of its own, so it started no build
  return emit({ ...installed, restarted: true });
}

/** Route an installed CLI by where it was installed from: a release URL → release installer, a local checkout → git update. */
export async function runUpdateForInstallation(
  options: SelfUpdateOptions = {},
  deps: { cliRoot?: string; exists?: (path: string) => boolean; readText?: (path: string) => string; env?: NodeJS.ProcessEnv; release?: ReleaseUpdateDeps; checkout?: SelfUpdateDeps } = {},
): Promise<SelfUpdateResult> {
  const cliRoot = resolve(deps.cliRoot ?? resolve(import.meta.dir, '../..'));
  // catch-up is decided before --auto: a bare --auto must never bypass the dev-channel check, rail gate or OP protection.
  if (options.catchUp) return (await import('./self-update-catch-up.js')).runCatchUp(options, { cliRoot, ...deps.checkout });
  if (options.auto) return runEdgeRailUpdate(options, { cliRoot, ...deps.checkout });
  const exists = deps.exists ?? existsSync;
  const holder = resolve(cliRoot, '..', '..');
  const parent = resolve(holder, '..');
  const installed = basename(parent) === 'versions' && exists(join(resolve(parent, '..'), 'install.json'))
    || basename(holder) === 'current' && exists(join(parent, 'install.json'))
    || exists(join(holder, 'install.json'));
  if (!options.from && installed) {
    // ⛔⭐ 설치본이라고 전부 «릴리스» 설치본이 아니다 — 이 기계의 설치본은 체크아웃에서 깔렸고 `install.json.source` 가 그 경로다
    //   (2026-09-25 실측: `~/.local/share/elanous/install.json` source = pilot 체크아웃). 그것을 릴리스로 보내면 없는 공개판을 받으러 간다.
    //   ⇒ source 가 http(s) 면 릴리스 · 로컬 경로면 그 체크아웃으로 git 갱신 · 못 읽으면 멈춘다(추측하지 않는다).
    const source = readInstallSource(cliRoot, exists, deps.readText);
    // New desktop installs explicitly record ownership; older bundled installs recorded only the package path.
    if (isDesktopOwned(cliRoot, exists, deps.readText)) {
      const result: SelfUpdateResult = { exitCode: 0, installedVersion: null, decision: null, restarted: false,
        reason: 'Update from the app: Elanous → Check for Updates… / 앱에서 업데이트: Elanous → 업데이트 확인…' };
      const out = deps.checkout?.out ?? console;
      out.log(options.json ? JSON.stringify(result) : result.reason);
      return result;
    }
    if (isDesktopAppInstallSource(source)) {
      const reason = detectLocale(deps.env ?? process.env) === 'ko'
        ? '앱에서 업데이트하세요. 이 PC의 Elanous는 데스크톱 앱에서 설치되었으므로 앱의 Elanous › 업데이트 확인… 메뉴를 여세요.'
        : 'Update from the app. This CLI was installed by the Elanous desktop app, so open Elanous › Check for Updates… in the app.';
      const result: SelfUpdateResult = { exitCode: 2, installedVersion: null, decision: null, restarted: false, reason };
      const out = deps.checkout?.out ?? deps.release?.out ?? console;
      out.log(options.json ? JSON.stringify(result) : `self-update: ${result.reason}`);
      return result;
    }
    if (options.dryRun) {
      // A dry run must stop before either installer path: release scripts and checkout install.sh both write `current`/install.json.
      const routesToRelease = Boolean(source && /^https?:\/\/|^file:\/\//.test(source));
      const routesToCheckout = Boolean(source && options.version === undefined && exists(join(source, 'scripts/install.sh')));
      if (routesToRelease || routesToCheckout) {
        const prefix = installPrefixForCliRoot(cliRoot, exists);
        const record = prefix ? readInstallRecord(prefix) : null;
        const installedVersion = typeof record?.version === 'string' && record.version.trim() ? record.version.trim() : null;
        const result: SelfUpdateResult = installedVersion
          ? { exitCode: 0, installedVersion, decision: null, restarted: false, reason: 'dry-run: 설치 파일을 변경하지 않았습니다' }
          : { exitCode: 2, installedVersion: null, decision: null, restarted: false, reason: 'dry-run을 안전하게 확인할 설치 버전을 install.json에서 읽지 못했습니다' };
        const out = (routesToRelease ? deps.release?.out : deps.checkout?.out) ?? console;
        out.log(options.json ? JSON.stringify(result) : `self-update: ${result.reason}${installedVersion ? ` (현재 ${installedVersion})` : ''}`);
        return result;
      }
    }
    if (source && /^https?:\/\/|^file:\/\//.test(source)) {
      return runReleaseUpdate({ version: options.version, restart: options.restart, json: options.json, alert: options.alert, keep: options.keep }, { packageRoot: cliRoot, ...(deps.env ? { env: deps.env } : {}), ...deps.release });
    }
    if (source && options.version === undefined && exists(join(source, 'scripts/install.sh'))) {
      return runSelfUpdate({ ...options, from: source }, { cliRoot, ...deps.checkout });
    }
    const result: SelfUpdateResult = { exitCode: 2, installedVersion: null, decision: null, restarted: false,
      reason: source ? `설치 출처가 릴리스도 체크아웃도 아니다(또는 --version 은 릴리스 설치본 전용): ${source}` : '설치 출처(install.json source)를 못 읽었다 — --from <체크아웃> 으로 지정하라' };
    const out = deps.checkout?.out ?? console;
    out.log(options.json ? JSON.stringify(result) : `self-update: ${result.reason}`);
    return result;
  }
  if (options.dev || options.rollback) {
    return runSelfUpdate(options, { cliRoot, ...deps.checkout });
  }
  if (options.version !== undefined) {
    const result: SelfUpdateResult = { exitCode: 2, installedVersion: null, decision: null, restarted: false, reason: '--version 은 릴리스 설치본에서만 사용 가능' };
    const out = deps.checkout?.out ?? console;
    out.log(options.json ? JSON.stringify(result) : `self-update: ${result.reason}`);
    return result;
  }
  return runSelfUpdate(options, { cliRoot, ...deps.checkout });
}

export async function runSelfUpdate(options: SelfUpdateOptions = {}, deps: SelfUpdateDeps = {}): Promise<SelfUpdateResult> {
  const kicks: Promise<void>[] = [];
  const root = deps.installRoot ?? defaultInstallRoot();
  const before = installedBuild(readInstallRecord(root));
  const result = await settleDocsIndexKicks(kicks, await runSelfUpdateCore(options, deps, kicks));
  const after = installedBuild(readInstallRecord(root));
  if (before && after && before !== after && !deps.suppressTriggerRegistration && !options.dryRun && !options.rollback && result.exitCode === 0 && result.restarted && result.health === 'ok' && result.installedVersion && !result.rolledBackTo)
    registerTriggersAfterUpdate(deps.installRoot ?? defaultInstallRoot(), deps.triggerRegisterRunner, deps.out);
  return result;
}

async function runSelfUpdateCore(options: SelfUpdateOptions, deps: SelfUpdateDeps, kicks: Promise<void>[]): Promise<SelfUpdateResult> {
  const out = deps.out ?? console;
  const git = deps.git ?? ((cwd, args) => execute('git', args, cwd));
  const run = deps.run ?? execute;
  const checkout = resolve(options.from ?? deps.cliRoot ?? resolve(import.meta.dir, '../..'));
  const sendAlert = deps.alert ?? defaultAlert;
  let alerted = false;
  const alertOnce = (text: string): void => { alerted = true; sendAlert(text); };
  let relayOutcome: RelayUpdateOutcome | undefined;
  let runnerOutcome: RelayUpdateOutcome | undefined;
  let pwaBuild: Pick<SelfUpdateResult, 'pwaBuiltCommit' | 'pwaBuiltAt'> | undefined;
  const emit = (raw: SelfUpdateResult): SelfUpdateResult => {
    const withBuild: SelfUpdateResult = pwaBuild ? { ...raw, ...pwaBuild } : raw;
    const withRelay: SelfUpdateResult = relayOutcome && !withBuild.relay ? { ...withBuild, relay: relayOutcome } : withBuild;
    const result: SelfUpdateResult = runnerOutcome && !withRelay.telegramRunner ? { ...withRelay, telegramRunner: runnerOutcome } : withRelay;
    // ⭐ 셀프힐(되돌림) 로직이라 관측을 logs.db 에 남긴다 — /tmp 로그 한 줄로는 `elanous logs` 가 못 본다.
    //   조회: elanous logs --category self-update --event finished
    try {
      debug.log('self-update', 'finished', {
        exitCode: result.exitCode, installedVersion: result.installedVersion, verdict: result.decision?.verdict ?? null,
        daemonFrom: result.decision?.from ?? null, restarted: result.restarted, health: result.health ?? null,
        rolledBackTo: result.rolledBackTo ?? null, pruned: result.prune?.removed ?? null, pruneSkipped: result.prune?.skipped ?? null,
        relay: result.relay?.verdict ?? null,
        telegramRunner: result.telegramRunner?.verdict ?? null,
        reason: result.reason, checkout, ...selfUpdateCaller(),
      });
    } catch { /* 관측 실패가 갱신을 막지 않는다 */ }
    if (options.alert && result.exitCode !== 0 && !alerted) alertOnce(`⛔ elanous self-update 실패(exit ${result.exitCode}): ${result.reason}`);
    if (!options.rollback) kicks.push(kickDocsIndexAfterInstall(result, deps.installRoot ?? defaultInstallRoot(), deps.kickDocsIndex));
    if (!options.rollback) kicks.push(kickDoctorUpgradeAfterInstall(result, deps.installRoot ?? defaultInstallRoot(), deps.kickDoctorUpgrade, deps.doctorUpgradeHook));
    if (result.exitCode === 0) {
      const notice = formatUpdateNotice(result);
      if (notice) (deps.notice ?? defaultNotice)(notice);
    }
    if (options.json) out.log(JSON.stringify(result));
    else out.log(`self-update: installed=${result.installedVersion ?? 'none'} decision=${result.decision?.verdict ?? 'unknown'} restarted=${result.restarted} pruned=${result.prune ? `${result.prune.removed.length}${result.prune.skipped ? ` (${result.prune.skipped})` : ''}` : 'n/a'} reason=${result.reason}`);
    return result;
  };
  const reject = (reason: string): SelfUpdateResult => emit({ exitCode: 2, installedVersion: null, decision: null, restarted: false, reason });
  if (options.rollback) {
    try {
      const rolled = rollbackDevInstall(deps);
      if (!rolled.ok) return reject(rolled.reason);
      return emit({
        exitCode: 0, installedVersion: rolled.versionName, decision: null, restarted: false,
        current: `versions/${rolled.versionName}`, previous: rolled.record.previous, channel: rolled.record.channel,
        reason: `rollback: current → ${rolled.versionName}`,
      });
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      return reject(`rollback 예외: ${detail}`);
    }
  }
  try {
    if (!existsSync(join(checkout, 'scripts/install.sh'))) return reject(`체크아웃 없음 또는 설치기 없음: ${checkout}`);
    const root = git(checkout, ['rev-parse', '--show-toplevel']);
    if (root.status !== 0 || realpathSync(root.stdout.trim()) !== realpathSync(checkout)) return reject(`git 체크아웃 아님: ${checkout}`);
    const head = git(checkout, ['rev-parse', '--verify', 'HEAD']);
    if (head.status !== 0 || !head.stdout.trim()) return reject(`체크아웃 HEAD 확인 실패: ${checkout}`);
    const dirty = git(checkout, ['diff', '--quiet', 'HEAD', '--']);
    if (dirty.status !== 0) return reject(dirty.status === 1 ? '추적 파일 변경: 체크아웃이 더러움' : `git diff 실패: ${dirty.stderr}`);

    if (options.dev) {
      const expectedCurrent = readInstallRecord(deps.installRoot ?? defaultInstallRoot())?.versionDir ?? '';
      const rail = options.restart ? liveRailIo(deps.railSeams) : undefined;
      if (rail && !rail.io) return reject(rail.errors.join(' · '));
      if (rail && railRestartBlocked(deps))
        return reject('live restart blocked');
      if (!options.dryRun) {
        const { railCanary } = await import('../kit/host-readiness/rail-canary.js');
        const refusal = await railCanary(checkout, head.stdout.trim(), deps.stateDir, deps.readinessHosts);
        if (refusal) return reject(refusal);
      }
      const cleanOld = (current: string, previous: string): VersionPruneOutcome => {
        try {
          return pruneDevVersions({ ...(deps.now ? { now: deps.now().getTime() } : {}), current, previous: versionDirName(previous) ?? '', proven: (process.env[PROVEN_VERSIONS_ENV] ?? '').split(',').filter(Boolean),
            keepHours: opsNumber('rail-install.yaml#old_versions.keep_hours'), most: opsNumber('rail-install.yaml#old_versions.per_install') }, join(deps.installRoot ?? defaultInstallRoot(), 'versions'),
            deps.devPruneProcesses?.list, deps.devPruneProcesses?.scan, deps.devPruneProcesses?.through, deps.devPruneProcesses?.state);
        } catch (error) { return { removed: [], kept: [], skipped: `clean-up failed: ${String(error)}` }; }
      };
      // INSTALL-REACHES-SHORT-DISK: a server short of disk makes room before the build, not after it. Still too little: it steps back here, with
      // nothing begun and the version it runs in place.
      if (rail?.io && !options.dryRun) {
        const root = deps.installRoot ?? defaultInstallRoot(), need = opsNumber('rail-install.yaml#short_disk_min_free_gb'), free = deps.freeGb ?? freeGbAt;
        const short = () => { const gb = free(root); return gb !== null && gb < need ? gb : null; };
        if (short() !== null) {
          const record = readInstallRecord(root), cleaned = cleanOld(versionDirName(record?.versionDir) ?? '', record?.previous ?? '');
          const left = short();
          if (left !== null) return emit({ exitCode: 1, installedVersion: null, decision: null, restarted: false, prune: cleaned,
            reason: `not enough disk for a build: ${left.toFixed(1)} GB free, ${need} GB needed, ${cleaned.removed.length} old version(s) deleted. The version it runs is unchanged` });
        }
      }
      // PWA-RUNTIME-LEAN: the package must carry THIS commit's PWA so the
      // installed copy never builds in place (~750MB apps/pwa/node_modules).
      // An out whose build marker names another commit is rebuilt here, not
      // only a missing one — rail edges packed a days-old PWA. An out without
      // a marker predates markers (every build writes one): on 12-22 HQ still
      // packed the 11-16 screen because it was kept. It is rebuilt too.
      const pwaOut = join(checkout, 'apps/pwa/out');
      const presentPwaOut = existsSync(join(pwaOut, 'index.html'));
      const pwaMarker = presentPwaOut ? readPwaBuildMarkerCommit(pwaOut) : '';
      // Only a servable export may be shipped as the stale fallback; a stub
      // (no _next, error shell) counts as missing.
      const servablePwaOut = presentPwaOut && staticExportProblem(pwaOut) === undefined;
      const stalePwaOut = presentPwaOut && pwaMarker !== head.stdout.trim() && (pwaMarker !== '' || servablePwaOut);
      const hadPwaOut = stalePwaOut && servablePwaOut;
      let carryInstalledPwa = false;
      // ONE-FINISHED-PACKAGE: a given package brings this commit's screen; install.sh checks it and refuses a wrong one.
      if (!options.skipPwaBuild && !process.env.ELANOUS_INSTALL_PACKAGE && (!presentPwaOut || stalePwaOut)) {
        const commit = head.stdout.trim().slice(0, 12);
        const started = Date.now();
        let ok = false;
        let tail = '';
        try {
          // A real-directory out (older checkouts) cannot take an atomic swap;
          // adopt it into .pwa-generations first. Never throws; a failed adopt
          // leaves the directory and the build reports why.
          if (hadPwaOut && !lstatSync(pwaOut).isSymbolicLink()) {
            const adopted = run('bun', ['apps/pwa/scripts/static-generation.ts', 'adopt-packaged'], checkout, { timeout: 5 * 60_000 });
            try { debug.log('self-update', 'pwa-adopt', { commit, verdict: (adopted.stderr || adopted.stdout || '').trim().split(/\r?\n/).at(-1) ?? '' }); } catch { /* 관측 실패가 갱신을 막지 않는다 */ }
          } else if (stalePwaOut && !hadPwaOut && !lstatSync(pwaOut).isSymbolicLink()) {
            // Not servable and blocks the atomic publish: set it aside, build as if missing.
            const aside = `${pwaOut}.invalid-${Date.now()}`;
            renameSync(pwaOut, aside);
            try { debug.log('self-update', 'pwa-invalid-out-aside', { commit, aside }); } catch { /* 관측 실패가 갱신을 막지 않는다 */ }
          }
          const build = run('bun', ['bin/elanous.mjs', 'nexus', 'build'], checkout, INSTALL_WEB_BUILD);
          ok = build.status === 0;
          const output = build.stderr?.trim() || build.stdout?.trim() || '';
          tail = ok ? output.split(/\r?\n/).filter((line) => line.trim()).at(-1)?.trim().slice(0, 500) ?? '' : selfUpdateOutputTail(output);
        } catch (error) {
          tail = selfUpdateOutputTail(String(error));
        }
        try {
          debug.log('self-update', 'pwa-build', { ok, commit, ms: Date.now() - started, rail: 'dev', reason: presentPwaOut ? (hadPwaOut ? 'stale-marker' : 'invalid-out') : 'missing' });
          if (!ok) debug.log('self-update', 'build-failed', { stage: 'pwa-build', commit, tail: tail || '출력 없음' });
        } catch { /* 관측 실패가 갱신을 막지 않는다 */ }
        if (!ok && hadPwaOut && existsSync(join(pwaOut, 'index.html'))) {
          // An older PWA still exists: install with it rather than block the rail. The installed
          // `nexus build` sees the marker mismatch and falls back to the in-place build.
          out.error(`pwa.lean fallback=stale-out reason=checkout-build-failed commit=${commit}`);
          try { debug.log('self-update', 'pwa-lean-fallback', { fallback: 'stale-out', reason: 'checkout-build-failed', commit, tail: tail || '출력 없음' }); } catch { /* 관측 실패가 갱신을 막지 않는다 */ }
        } else if (!ok || !existsSync(join(checkout, 'apps/pwa/out/index.html'))) {
          const previousName = versionDirName(expectedCurrent);
          carryInstalledPwa = !!rail?.io && !!previousName && pwaOutServable(join(installedPwaDir(deps.installRoot ?? defaultInstallRoot(), previousName), 'out'));
          if (!carryInstalledPwa) {
            const reason = `PWA build failed and no installed PWA export is available: ${selfUpdateReasonTail(tail) || 'apps/pwa/out/index.html missing'}`;
            if (rail?.io) {
              const { host, policy, incident } = rail.io;
              try { incident?.({ key: `rail-pwa-missing:${host}:${head.stdout.trim()}`, owner: policy.boot.owner, severity: policy.boot.severity, detail: reason, refs: [] }); } catch { /* the rail result records the failure */ }
            }
            return emit({ exitCode: 1, installedVersion: null, decision: null, restarted: false, reason: `PWA 빌드 실패: ${selfUpdateReasonTail(tail) || 'apps/pwa/out/index.html 없음'} — current 를 바꾸지 않음` });
          }
          out.error(`pwa.lean fallback=installed-out reason=checkout-build-failed commit=${commit}`);
        }
      }
      let stagedArtifact: import('./rail-isolated-artifact.js').StagedArtifactReceipt | null = null;
      if (deps.isolatedArtifact) {
        const { stageIsolatedArtifact } = await import('./rail-isolated-artifact.js');
        const staged = await stageIsolatedArtifact(head.stdout.trim(), deps.isolatedArtifact);
        if (!staged.ok) {
          return emit({
            exitCode: 1,
            installedVersion: null,
            decision: null,
            restarted: false,
            reason: `격리 산출물 준비 실패(${staged.code}): ${staged.reason}`,
          });
        }
        stagedArtifact = staged.receipt;
      }
      // SELF-UPDATE-DEV-OVER-RELEASE: a proven same-line dev build over its release is an upgrade, not a downgrade.
      let overRelease: DevOverReleaseProof = { ok: false, reason: 'not checked' };
      try {
        const packageVersion = (deps.packageVersion ?? checkoutPackageVersion)(checkout);
        overRelease = proveDevOverRelease(readInstallRecord(deps.installRoot ?? defaultInstallRoot()), packageVersion, (args) => git(checkout, args));
        if (overRelease.ok) debug.log('self-update', 'dev-over-release', { releaseVersion: overRelease.releaseVersion, via: overRelease.via, packageVersion });
      } catch { /* no proof — the installer's own downgrade check stands */ }
      const installerEnv: Record<string, string> = {
        ...(stagedArtifact ? stagedArtifact.env : {}),
        ...(overRelease.ok ? { [DEV_OVER_RELEASE_ENV]: overRelease.releaseVersion } : {}),
      };
      try {
        const installed = installDevBuild(checkout, head.stdout.trim(), {
          ...deps,
          compileAhead: deps.compileAhead ?? (rail?.io && !liveRestartBlocked() ? compileAheadCli : undefined),
          carryPreviousPwa: options.skipPwaBuild === true || carryInstalledPwa,
          expectedCurrent,
          runInstaller: stage => run(
            'bash',
            [join(checkout, 'scripts/install.sh'), '--no-modify-path', '--yes', ...(deps.installRoot ? ['--prefix', deps.installRoot] : [])],
            checkout,
            { env: { ...installerEnv, ELANOUS_DEV_STAGE: stage } },
          ),
        });
        const nexusHosted = rail?.io ? railNexusHosted(deps) : true;
        const move = deps.serverBun ?? (liveRestartBlocked() ? undefined : moveServerBun);
        const bun = rail?.io && move ? move(checkout) : undefined;
        if (bun) {
          out.error(bun.said);
          try { debug.log('self-update', 'server-bun', { host: rail!.io!.host, outcome: bun.outcome, said: bun.said }); } catch { /* observe only */ }
        }
        if (rail?.io && !nexusHosted) {
          try { debug.log('self-update', 'rail-boot-skipped', { host: rail.io.host, sha: head.stdout.trim(), reason: 'nexus service not hosted' }); } catch { /* observe only */ }
        }
        const activation = rail?.io && nexusHosted
          ? await activateRailBuild(installed, head.stdout.trim(), checkout, deps, rail.io, bun)
          : null;
        const failure = activation?.failure ?? null;
        if (rail?.io) {
          // Restart Telegram even when Nexus failed; recovery may have switched current back.
          runnerOutcome = updateTelegramRunner({ exitCode: 0 }, true, deps, run, checkout, true);
          if (failure) {
            if (failure.rolledBackTo && failure.health === 'rollback-failed') alertOnce(failure.reason);
            stagedArtifact?.rollback(failure.reason);
            return emit(failure);
          }
          stagedArtifact?.commit();
          if (runnerOutcome.verdict === 'failed' || runnerOutcome.verdict === 'unknown') {
            return emit({ exitCode: 1, installedVersion: installed.versionName, installedProductVersion: installed.record.version?.trim() || null,
              nexusStatusVersion: activation?.nexusVersion ?? null, decision: null, restarted: nexusHosted,
              reason: `Telegram runner restart failed: ${runnerOutcome.reason}` });
          }
        }
        if (!rail?.io) stagedArtifact?.commit();
        if (rail?.io) compileInstalledCli(deps);
        return emit({
          exitCode: 0,
          installedVersion: installed.versionName,
          ...(activation ? { installedProductVersion: installed.record.version?.trim() || null, nexusStatusVersion: activation.nexusVersion } : {}),
          decision: null,
          restarted: !!rail && nexusHosted,
          ...(rail ? { health: nexusHosted ? 'ok' as const : 'unmeasured' as const } : {}),
          current: installed.versionDir,
          channel: 'dev',
          previous: installed.previous || undefined,
          reason: `dev 설치: current → ${installed.versionName}${rail && !nexusHosted ? ' (rail boot skipped: nexus not hosted)' : ''}${installed.pwa.kind === 'carried' ? ` (pwa 이월 ← ${installed.pwa.from})` : ''}${stagedArtifact ? ` (isolated-artifact sha256:${stagedArtifact.sha256.slice(0, 12)}@${stagedArtifact.buildHost})` : ''}`,
        });
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        stagedArtifact?.rollback(msg);
        return emit({ exitCode: 1, installedVersion: null, decision: null, restarted: false, reason: `dev 설치 실패: ${msg}` });
      }
    }

    const silence = { log: (_s: string) => {}, error: (_s: string) => {} };
    let decision: RestartNeededResult;
    try {
      decision = await (deps.decide ?? decideRestartNeeded)({ to: head.stdout.trim(), cwd: checkout, out: silence });
    } catch (error) {
      decision = { exitCode: 2, reason: `판정 실패: ${String(error)}` };
    }
    const depsDirs = options.skipPwaBuild ? [checkout] : [checkout, join(checkout, 'apps/pwa')];
    for (const dir of depsDirs) {
      const started = Date.now();
      let ok = false;
      let tail = '';
      try {
        const installed = run('bun', ['install', '--frozen-lockfile'], dir, { timeout: 15 * 60_000 });
        ok = installed.status === 0;
        tail = (installed.stderr?.trim() || installed.stdout?.trim() || '').split(/\r?\n/).filter((line) => line.trim()).at(-1)?.trim().slice(0, 500) ?? '';
      } catch (error) {
        tail = String(error).split(/\r?\n/).at(-1)?.trim().slice(0, 500) ?? '';
      }
      try { debug.log('self-update', 'deps-install', { dir, ok, ms: Date.now() - started }); }
      catch { /* 관측 실패가 갱신을 막지 않는다 */ }
      if (!ok) return emit({ exitCode: 1, installedVersion: null, decision, restarted: false, reason: `의존 설치 실패: ${tail || '출력 없음'}` });
    }
    if (!options.skipPwaBuild) {
      const commit = head.stdout.trim().slice(0, 12);
      const started = Date.now();
      let ok = false;
      let tail = '';
      try {
        const build = run('bun', ['bin/elanous.mjs', 'nexus', 'build'], checkout, INSTALL_WEB_BUILD);
        ok = build.status === 0;
        const output = build.stderr?.trim() || build.stdout?.trim() || '';
        tail = ok ? output.split(/\r?\n/).filter((line) => line.trim()).at(-1)?.trim().slice(0, 500) ?? '' : selfUpdateOutputTail(output);
      } catch (error) {
        tail = selfUpdateOutputTail(String(error));
      }
      const ms = Date.now() - started;
      try {
        debug.log('self-update', 'pwa-build', { ok, commit, ms });
        debug.log('self-update', 'pwa-build-tail', { commit, tail: tail || '출력 없음' });
        if (!ok) debug.log('self-update', 'build-failed', { stage: 'pwa-build', commit, tail: tail || '출력 없음' });
      } catch { /* 관측 실패가 갱신을 막지 않는다 */ }
      if (!ok) return emit({ exitCode: 1, installedVersion: null, decision, restarted: false, reason: `PWA 빌드 실패: ${selfUpdateReasonTail(tail) || '출력 없음'}` });
      pwaBuild = { pwaBuiltCommit: commit, pwaBuiltAt: new Date().toISOString() };
    }
    let install: ReturnType<NonNullable<SelfUpdateDeps['run']>>;
    let installTail = '';
    try {
      install = run('bash', [join(checkout, 'scripts/install.sh'), '--no-modify-path'], checkout);
      if (install.status !== 0) installTail = selfUpdateOutputTail(install.stderr?.trim() || install.stdout?.trim() || '');
    } catch (error) {
      installTail = selfUpdateOutputTail(String(error));
      try { debug.log('self-update', 'build-failed', { stage: 'install', commit: head.stdout.trim().slice(0, 12), tail: installTail || '출력 없음' }); } catch { /* 관측 실패가 갱신을 막지 않는다 */ }
      return emit({ exitCode: 1, installedVersion: null, decision, restarted: false, reason: `설치 실패: ${selfUpdateReasonTail(installTail) || '출력 없음'}` });
    }
    if (install.status !== 0) {
      try { debug.log('self-update', 'build-failed', { stage: 'install', commit: head.stdout.trim().slice(0, 12), tail: installTail || '출력 없음' }); } catch { /* 관측 실패가 갱신을 막지 않는다 */ }
      return emit({ exitCode: 1, installedVersion: null, decision, restarted: false, reason: `설치 실패: ${selfUpdateReasonTail(installTail) || '출력 없음'}` });
    }
    let installedVersion: string;
    try {
      installedVersion = (deps.installedVersion ?? (() => basename(readlinkSync(join(homedir(), '.local/share/elanous/current')))))();
    } catch (error) {
      return emit({ exitCode: 1, installedVersion: null, decision, restarted: false, reason: `설치판 확인 실패: ${String(error)}` });
    }
    let prune: VersionPruneOutcome;
    try {
      // runSelfUpdate → defaultPruneVersions → pruneUnusedVersions (all-UID cwd/executable guard).
      prune = (deps.pruneVersions ?? defaultPruneVersions)({ current: installedVersion, daemonSha: decision.from ?? '', keep: options.keep ?? 3 });
    } catch (error) {
      prune = { removed: [], kept: [], skipped: `정리 실패: ${String(error)}` };
    }
    // T5(2026-09-24): relay 는 넥서스와 «따로» 판정한다 — 종전엔 넥서스만 재시작해 relay 가 옛 판으로 계속 돌았다.
    //   ⚠️ relay 가 도는 커밋을 묻는 길이 없어 «데몬 커밋 → 새 커밋» 구간으로 본다(두 서비스는 같은 설치에서 뜬다).
    const relay = updateRelay(decision, checkout, options.restart === true, deps, git, run);
    relayOutcome = relay;
    try { debug.log('self-update', 'relay', { ...relay, installedVersion }); } catch { /* 관측 실패가 갱신을 막지 않는다 */ }
    runnerOutcome = updateTelegramRunner(decision, options.restart === true, deps, run, checkout);
    try { debug.log('self-update', 'telegram-runner', { ...runnerOutcome, installedVersion }); } catch { /* */ }
    if (runnerOutcome.verdict === 'failed' && options.alert) alertOnce(`⚠️ elanous self-update: 텔레그램 러너 재시작 실패 — ${runnerOutcome.reason}`);
    // ⛔ `build`(PWA 만 바뀜)도 재시작한다 — 이 길은 새 판을 `versions/<새 판>` 에 깔고 `current` 를 옮긴다.
    //    도는 넥서스는 «부팅 때의» 판 디렉터리에서 정적 파일을 서빙하므로, 재시작 없이는 새 PWA 가 영영 안 보인다
    //    (2026-09-28 실측: decision=build · restarted=false 뒤에도 운영이 옛 빌드 id 를 서빙 → kickstart 뒤에야 새 id).
    //    `build = 재빌드만` 은 체크아웃에서 도는 데몬(같은 apps/pwa/out 을 읽는다)의 전제였다.
    const needsRestart = (decision.verdict === 'restart' && decision.exitCode === 11) || (decision.verdict === 'build' && decision.exitCode === 10);
    if (!needsRestart) {
      return emit({ exitCode: 0, installedVersion, decision, restarted: false, prune, relay, reason: decision.exitCode === 2 ? `판정 모름: ${decision.reason ?? '이유 없음'}` : `판정 ${decision.verdict ?? 'unknown'}: 재시작 불필요` });
    }
    if (!options.restart) return emit({ exitCode: 0, installedVersion, decision, restarted: false, prune, reason: '--restart 없음: 재시작하지 않음' });
    const os = deps.os ?? platform();
    const command = os === 'darwin' ? 'launchctl' : os === 'linux' ? 'systemctl' : null;
    if (!command) return emit({ exitCode: 1, installedVersion, decision, restarted: false, prune, reason: `지원하지 않는 플랫폼: ${os}` });
    if (deps.allowLiveRestart === false || (deps.allowLiveRestart !== true && liveRestartBlocked())) {
      return emit({ exitCode: 0, installedVersion, decision, restarted: false, prune, reason: '테스트 가드: 실물 재시작 0' });
    }
    const args = os === 'darwin' ? ['kickstart', '-k', `gui/${deps.uid ?? process.getuid?.() ?? userInfo().uid}/com.elanous.nexus`] : ['--user', 'restart', 'elanous-nexus'];
    try {
      const restarted = run(command, args, checkout);
      if (restarted.status !== 0) return emit({ exitCode: 1, installedVersion, decision, restarted: false, prune, reason: `재시작 실패: ${restarted.stderr}` });
      // 🆕 2026-09-24: 야간 자동(04:33)은 아무도 안 보는 시각이다 — 새 판이 부팅에 실패하면 데몬이 죽은 채 남는다.
      //    ⇒ 건강을 확인하고, 실패하면 데몬이 돌던 판(정리 규칙이 보존)으로 `current` 를 되돌려 다시 띄운다.
      const verify = deps.verifyRestart ?? defaultVerifyRestart;
      const first = await verify(versionCommit(installedVersion) || installedVersion);
      try { debug.log('self-update', 'restart-verified', { installedVersion, ok: first.ok, unmeasured: first.unmeasured ?? false, daemonSha: first.daemonSha ?? null, reason: first.reason ?? null }); } catch { /* */ }
      if (first.ok) return emit({ exitCode: 0, installedVersion, decision, restarted: true, prune, health: 'ok', reason: '재시작 완료 · 건강 확인' });
      const alert = alertOnce;
      if (first.unmeasured) {
        alert(`⚠️ elanous self-update: ${installedVersion} 재시작 뒤 건강을 «잴 수» 없었다(${first.reason ?? '이유 없음'}) — 되돌리지 않음. 확인: elanous nexus show · elanous doctor`);
        return emit({ exitCode: 1, installedVersion, decision, restarted: true, prune, health: 'unmeasured', reason: `재시작 뒤 건강 측정 불가: ${first.reason ?? '이유 없음'} · 되돌리지 않음` });
      }
      const target = rollbackTarget((deps.listVersions ?? (() => readdirSync(VERSIONS_DIR())))(), decision.from ?? '', installedVersion);
      if (!target) {
        alert(`⛔ elanous self-update: ${installedVersion} 재시작 뒤 건강 실패(${first.reason ?? '이유 없음'}) — 되돌릴 판을 못 찾았습니다. 확인: elanous doctor · launchctl print gui/$(id -u)/com.elanous.nexus`);
        return emit({ exitCode: 1, installedVersion, decision, restarted: true, prune, health: 'no-rollback-target', reason: `재시작 뒤 건강 실패: ${first.reason ?? '이유 없음'} · 되돌릴 판 없음` });
      }
      try { debug.log('self-update', 'rollback-start', { installedVersion, target, reason: first.reason ?? null }); } catch { /* */ }
      (deps.relinkCurrent ?? defaultRelinkCurrent)(target);
      const again = run(command, args, checkout);
      const second = again.status === 0 ? await verify(versionCommit(target)) : { ok: false, reason: `재시작 실패: ${again.stderr}` };
      const health = second.ok ? 'rolled-back' as const : 'rollback-failed' as const;
      alert(`${second.ok ? '⚠️' : '⛔'} elanous self-update: ${installedVersion} 가 재시작 뒤 건강 실패(${first.reason ?? '이유 없음'}) → ${target} 로 되돌림 — ${second.ok ? '회복' : `회복 실패(${second.reason ?? ''})`}. 원인 확인 전까지 야간 설치는 같은 판을 다시 깔 수 있다.`);
      return emit({ exitCode: 1, installedVersion, decision, restarted: true, prune, health, rolledBackTo: target, reason: `재시작 뒤 건강 실패: ${first.reason ?? '이유 없음'} → ${target} 로 되돌림(${second.ok ? '회복' : '회복 실패'})` });
    } catch (error) {
      return emit({ exitCode: 1, installedVersion, decision, restarted: false, prune, reason: `재시작 실패: ${String(error)}` });
    }
  } catch (error) {
    return reject(`체크아웃 확인 실패: ${String(error)}`);
  }
}

// ── RAIL-ACTOR-LEDGER: `eln self-update` is a request to the rail stage ledger (graphs/policies/stage-ledger/rail.yaml) ─────────
// Every install path (release · checkout · --dev · --rollback · --catch-up · --auto) writes one request row (actor · why ·
// approval · host · door) before it runs and one result row after. No actor → refused before anything moves ⊕ one incident to
// the rail owner. --dry-run writes nothing (it moves nothing). The actor comes from env (ELANOUS_ACTOR · ELANOUS_TRACK ·
// ELANOUS_SEAT) or a person at a terminal — env, not a flag, so an older build that a rollback lands on reads the same call.
/** SELF-UPDATE-CALLER (12-02 16:05: a rollback's `finished` row named no caller — the rail ledger had RAIL-CANARY, the log row
 *  did not): who called this run — the env actor the rail door reads (ELANOUS_ACTOR · ELANOUS_TRACK · ELANOUS_SEAT) · argv ·
 *  cwd · parent pid. Flags and paths only (self-update takes no secret argument) · argv capped. */
export function selfUpdateCaller(env: NodeJS.ProcessEnv = process.env, argv: readonly string[] = process.argv, cwd: () => string = () => process.cwd()): { actor: string | null; argv: string; cwd: string | null; ppid: number } {
  const actor = env.ELANOUS_ACTOR?.trim() || env.ELANOUS_TRACK?.trim() || env.ELANOUS_SEAT?.trim() || null;
  let dir: string | null;
  try { dir = cwd(); } catch { dir = null; }
  return { actor, argv: argv.slice(2).join(' ').slice(0, 300), cwd: dir, ppid: process.ppid };
}

export function selfUpdateLedgerKind(options: Pick<SelfUpdateOptions, 'rollback' | 'catchUp' | 'auto' | 'dev'>): 'rollback' | 'catch-up' | 'auto' | 'install' | 'self-update' {
  return options.rollback ? 'rollback' : options.catchUp ? 'catch-up' : options.auto ? 'auto' : options.dev ? 'install' : 'self-update';
}

/** The scheduled update service (update-auto: `self-update --restart --alert` · `--catch-up --seat <s> --restart --alert`) is its own
 *  actor AUTO-UPDATE (update-auto UPDATE_ACTOR). A unit installed before RAIL-ACTOR-LEDGER has no ELANOUS_ACTOR in its plist/unit —
 *  without this it would be refused on every run. `--alert` is the unattended-run flag only that unit passes; env and a terminal
 *  person still win (the door asks them first). */
export function selfUpdateFallbackActor(options: Pick<SelfUpdateOptions, 'auto' | 'alert'>): string | null {
  return options.auto || options.alert ? 'AUTO-UPDATE' : null;
}

export async function runUpdateThroughRailLedger(
  options: SelfUpdateOptions,
  deps: Parameters<typeof runUpdateForInstallation>[1] & { ledger?: import('../kit/stage-ledger/rail-live.js').RailSeams & { env?: import('../kit/stage-ledger/rail-live.js').RailEnv } } = {},
): Promise<SelfUpdateResult> {
  if (options.dryRun) return runUpdateForInstallation(options, deps);
  // A desktop-app install is updated by the app, not by this CLI. Route it before
  // consulting the HQ actor ledger so the human gets the same actionable answer
  // in a terminal and in a non-interactive launch.
  if (!options.from && !options.catchUp && !options.auto) {
    const cliRoot = resolve(deps.cliRoot ?? resolve(import.meta.dir, '../..'));
    const source = readInstallSource(cliRoot, deps.exists ?? existsSync, deps.readText);
    if (isDesktopOwned(cliRoot, deps.exists ?? existsSync, deps.readText) || isDesktopAppInstallSource(source)) return runUpdateForInstallation(options, deps);
  }
  const { liveRailDoor } = await import('../kit/stage-ledger/rail-live.js');
  const kind = selfUpdateLedgerKind(options);
  const r = await liveRailDoor({ kind, door: `self-update${options.rollback ? ' --rollback' : options.catchUp ? ' --catch-up' : options.auto ? ' --auto' : options.dev ? ' --dev' : ''}`, target: options.expectedDesired ?? null,
    fallbackActor: selfUpdateFallbackActor(options) },
    async () => {
      const result = await runUpdateForInstallation(options, { ...deps, checkout: { railSeams: deps.ledger, ...deps.checkout } });
      const target = result.current ?? result.installedVersion ?? null;
      const versions = result.installedProductVersion !== undefined || result.nexusStatusVersion !== undefined
        ? `installed=${result.installedProductVersion ?? 'unknown'} nexus=${result.nexusStatusVersion ?? 'unknown'} · ` : '';
      return { value: result, rc: result.exitCode, target, detail: `${versions}${result.reason}${result.rolledBackTo ? ` · rolledBackTo ${result.rolledBackTo}` : ''}`.slice(0, 400) };
    }, deps.ledger ?? {});
  if (!r.refused) {
    const result = r.value;
    if (options.dev && options.restart && result.exitCode === 0 && result.installedVersion && result.previous) {
      try {
        const root = deps.checkout?.installRoot ?? defaultInstallRoot();
        const previous = versionDirName(result.previous);
        if (previous) (deps.checkout?.devCleanup ?? startDevCleanup)(root, result.installedVersion, previous);
      } catch (error) { cleanupStartFailed(error); }
    }
    return result;
  }
  const result: SelfUpdateResult = { exitCode: 2, installedVersion: null, decision: null, restarted: false,
    reason: `rail ledger refused: ${r.reason}${r.incidentKey ? ` · incident ${r.incidentKey}` : ''}` };
  const out = deps.checkout?.out ?? console;
  out.log(options.json ? JSON.stringify(result) : `self-update: ${result.reason}`);
  try { debug.log('self-update', 'ledger-refused', { kind, reason: r.reason, incident: r.incidentKey }); } catch { /* observe only */ }
  return result;
}
