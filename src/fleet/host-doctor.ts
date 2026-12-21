import { spawnTailnetStatus } from '../kit/tailnet-status.js';
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { accessSync, constants, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { isIPv4 } from 'node:net';
import { dirname, join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { gridSshBroker } from '../grid/ssh-broker.js';
import { debug } from '../debug/log.js';
import type { ResourceView } from '../control-plane/ledger.js';
import type { MachineLedger, MachineFleetIntent } from '../machines/machine-ledger.js';
import { isPrivateIpv4 } from '../onboarding/lan-address.js';
import { readResourceLedgerShared, recordWorldEventsWith, resourceLedgerPath } from '../resource-ledger/resource-ledger.js';
import { foldWorld } from '../resource-ledger/world-registry.js';
import { validWorldLedgerEvent, type WorldHostCognitionEvent } from '../resource-ledger/world-ledger-events.js';
import { acquireLockAsync } from '../storage/file-lock.js';
import { refuseProductionLedgerWriteInTest } from '../harness/ledger-write-guard.js';

/**
 * 호스트 닥터 — 첫 조각(FLEET-DOCTOR-1 · 읽기 전용).
 * 설계 정본 = 내부 문서 `RFC-fleet-host-doctor-2026-10-11` §A1·A2·A4·A5.
 * 점검은 코드 분기가 아니라 선언 표(HOST_DOCTOR_CHECKS)다.
 */

export type HostDoctorPlatform = 'darwin' | 'linux' | 'wsl';
export type HostDoctorRole = 'worker' | 'hq';
export type HostDoctorFixKind = 'auto' | 'sudo' | 'approval' | 'human';
export type HostDoctorCheckStatus = 'pass' | 'fail' | 'unmeasured';
export type HostDoctorBundle = 'access' | 'engine' | 'platform';

/** 원격 한 발의 결과. `null` = 그 발을 아예 못 쐈다(→ unmeasured). */
export interface HostDoctorRun {
  status: number | null;
  stdout: string;
  stderr: string;
  timedOut?: boolean;
}

/** 주입 가능한 원격 실행 — 기본 = ssh BatchMode · `<host>=local` 이면 이 기계(bash -c). */
export type HostDoctorRemote = (host: string, probe: string) => HostDoctorRun | null | Promise<HostDoctorRun | null>;

/** HQ 실측값(본부의 설치 판 · 이미지 핀) — 없으면 그 점검은 unmeasured 다. */
export interface HostDoctorExpected {
  installVersion?: string;
  imagePin?: string;
}

export interface HostDoctorExpectContext {
  platform: HostDoctorPlatform | null;
  arch: string | null;
  expected: HostDoctorExpected;
  /** SPOT-ONBOARD-ONE-DEFINITION: the tools onboarding asks of this host (guardian-spot-workers.yaml onboard.done · relay | permanent) ·
   *  absent = the permanent default (bun ⊕ codex). */
  onboard?: { kind: 'relay' | 'permanent'; tools: readonly string[] };
}

export type HostDoctorExpectResult =
  | { status: 'pass' | 'fail'; observed: string; expected: string }
  | { status: 'unmeasured'; observed: string; expected: string };

export interface HostDoctorCheckSpec {
  id: string;
  bundle: HostDoctorBundle;
  platforms: readonly HostDoctorPlatform[];
  roles: readonly HostDoctorRole[];
  /** 원격 셸 한 줄. */
  probe: string;
  expect: (run: HostDoctorRun, ctx: HostDoctorExpectContext) => HostDoctorExpectResult & { fixKind?: HostDoctorFixKind };
  fixKind: HostDoctorFixKind;
  fix?: string;
}

export interface HostDoctorCheckResult {
  id: string;
  status: HostDoctorCheckStatus;
  observed: string;
  expected: string;
  fixKind: HostDoctorFixKind;
  fix?: string;
}

/** 대장 레코드 종류 `setup-status {id, ok, missing[], fixHref}` 의 몸 ⊕ 확장 칸(RFC-fleet-host-doctor §A0 · 독자 이름 fleet.host.v1 은 쓰지 않는다). */
export interface HostDoctorReport {
  /** setup-status.id — 호스트 이름. */
  id: string;
  /** setup-status.ok — fail 0 ⊕ unmeasured 0 일 때만. */
  ok: boolean;
  /** setup-status.missing — fail ⊕ unmeasured 점검 id. */
  missing: string[];
  /** setup-status.fixHref — 고치는 길(빠진 것이 없으면 null). */
  fixHref: string | null;
  // ── 확장 칸 ──
  platform: HostDoctorPlatform | null;
  arch: string | null;
  role: HostDoctorRole;
  measuredAt: string;
  checks: HostDoctorCheckResult[];
  repairs?: WorldHostCognitionEvent[];
}

/** 빠진 점검이 있을 때의 고치는 길 — 사람 손 처방은 RFC 표, 자동 처방은 node-setup(다음 조각 FLEET-DOCTOR-FIX 가 --fix 로 잇는다). */
export const HOST_DOCTOR_FIX_HREF = 'docs/RFC-fleet-host-doctor-2026-10-11.md';

const ALL_PLATFORMS: readonly HostDoctorPlatform[] = ['darwin', 'linux', 'wsl'];
const ALL_ROLES: readonly HostDoctorRole[] = ['worker', 'hq'];

function line(value: string): string {
  return value.trim().split('\n')[0] ?? '';
}

function nonEmpty(value: string | null | undefined): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

/** uname -m 과 docker 의 아키텍처 이름을 한 이름으로 — x86_64≡amd64 · aarch64≡arm64(10-11 WSL 실물: «x86_64 vs docker amd64» 오판). */
export function normalizeArch(arch: string): string {
  const lower = arch.trim().toLowerCase();
  if (lower === 'x86_64' || lower === 'x64') return 'amd64';
  if (lower === 'aarch64' || lower === 'arm64v8') return 'arm64';
  return lower;
}

/** Parse the ASCII-only PowerShell task observation emitted by the read-only WSL probe. */
export function parseWslKeepaliveObservation(stdout: string): HostDoctorExpectResult {
  const observed = line(stdout);
  const expected = 'enabled current-user logon task runs this distro keepalive indefinitely without idle or battery stop conditions';
  if (observed === 'no-windows-interop') {
    return { status: 'unmeasured', observed: 'powershell.exe is unavailable through WSL interop', expected };
  }
  if (observed === 'unsupported-distro') {
    return { status: 'unmeasured', observed: 'WSL_DISTRO_NAME is missing or is not a supported managed distro', expected };
  }
  if (observed === 'no-script-encoder') {
    return { status: 'unmeasured', observed: 'iconv or base64 is unavailable for safe PowerShell command encoding', expected };
  }
  const fields = observed.split('|');
  if (fields.length === 18 && fields[0] === 'task' && (fields[1] === 'ElangramWslKeepalive' || fields[1] === 'ElanainucWslKeepalive')) {
    const [, name = '', state = '', triggerType = '', triggerEnabled = '', triggerUser = '', principalUser = '', currentUser = '', logonType = '', stopOnIdleEnd = '', idleDuration = '', disallowStartOnBattery = '', stopOnBattery = '', executionTimeLimit = '', triggerExecutionTimeLimit = '', actionCount = '', execute = '', args = ''] = fields;
    const distro = name === 'ElangramWslKeepalive' ? 'elangram-wsl' : 'elanainuc-wsl';
    const argsNormalized = args.trim().replace(/\s+/g, ' ').toLowerCase();
    const actionMatches = /(?:^|\\|\/)wsl\.exe$/i.test(execute) && argsNormalized === `-d ${distro} --exec /usr/bin/sleep infinity`;
    const known = (value: string) => value !== '' && value !== '<unknown>';
    if (triggerUser === '<unknown>') {
      return { status: 'unmeasured', observed: `${name} trigger user SID could not be resolved`, expected };
    }
    const principalMatches = known(principalUser) && known(currentUser)
      && principalUser.toLowerCase() === currentUser.toLowerCase();
    const triggerUserMatches = triggerUser === '<not-set>'
      || (known(triggerUser) && known(currentUser) && triggerUser.toLowerCase() === currentUser.toLowerCase());
    const userMatches = principalMatches && triggerUserMatches;
    const seconds = (value: string): number => {
      const match = /^P(?:(\d+(?:\.\d+)?)D)?(?:T(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)S)?)?$/i.exec(value);
      if (!match || !match.slice(1).some((part) => part !== undefined)) return Number.NaN;
      return Number(match[1] ?? 0) * 86400 + Number(match[2] ?? 0) * 3600 + Number(match[3] ?? 0) * 60 + Number(match[4] ?? 0);
    };
    const taskLimitSeconds = seconds(executionTimeLimit);
    const triggerLimitSeconds = triggerExecutionTimeLimit === '<not-set>' ? 0 : seconds(triggerExecutionTimeLimit);
    const bool = (value: string) => value.toLowerCase();
    const finiteTaskLimit = known(executionTimeLimit) && Number.isFinite(taskLimitSeconds) && taskLimitSeconds > 0;
    const finiteTriggerLimit = known(triggerExecutionTimeLimit) && Number.isFinite(triggerLimitSeconds) && triggerLimitSeconds > 0;
    const failed = state === 'Disabled' || triggerType !== 'MSFT_TaskLogonTrigger' || bool(triggerEnabled) === 'false'
      || logonType !== 'InteractiveToken' || actionCount !== '1' || !actionMatches
      || (known(principalUser) && known(currentUser) && !userMatches)
      || bool(stopOnIdleEnd) === 'true' || bool(disallowStartOnBattery) === 'true' || bool(stopOnBattery) === 'true'
      || finiteTaskLimit || finiteTriggerLimit;
    const fullyMeasured = [state, triggerType, triggerEnabled, triggerUser, principalUser, currentUser, logonType,
      stopOnIdleEnd, disallowStartOnBattery, stopOnBattery, executionTimeLimit, triggerExecutionTimeLimit, actionCount, execute, args].every(known);
    const booleansKnown = [triggerEnabled, stopOnIdleEnd, disallowStartOnBattery, stopOnBattery].every((value) => ['true', 'false'].includes(bool(value)));
    const limitsKnown = known(executionTimeLimit) && Number.isFinite(taskLimitSeconds)
      && known(triggerExecutionTimeLimit) && Number.isFinite(triggerLimitSeconds);
    const passes = !failed && fullyMeasured && booleansKnown && limitsKnown && userMatches
      && bool(triggerEnabled) === 'true' && bool(stopOnIdleEnd) === 'false'
      && bool(disallowStartOnBattery) === 'false' && bool(stopOnBattery) === 'false'
      && taskLimitSeconds === 0 && triggerLimitSeconds === 0;
    const status = passes ? 'pass' : failed ? 'fail' : 'unmeasured';
    const detail = `${name} state=${state || 'unknown'} trigger=${triggerType || 'unknown'} triggerEnabled=${triggerEnabled || 'unknown'} triggerUser=${triggerUser || 'unknown'} principal=${principalUser || 'unknown'} currentUser=${currentUser || 'unknown'} logonType=${logonType || 'unknown'} actions=${actionCount || 'unknown'} action=${execute || 'none'} ${args || '(no arguments)'} idleStop=${stopOnIdleEnd || 'unknown'} idleDuration=${idleDuration || 'none'} disallowStartOnBattery=${disallowStartOnBattery || 'unknown'} stopOnBattery=${stopOnBattery || 'unknown'} executionTimeLimit=${executionTimeLimit || 'unknown'} triggerExecutionTimeLimit=${triggerExecutionTimeLimit || 'unknown'}`;
    return { status, observed: detail, expected };
  }
  if (observed === 'missing') return { status: 'fail', observed: 'no matching per-user logon task registered', expected };
  return { status: 'unmeasured', observed: observed || 'task query returned no readable result', expected };
}


export const HOST_DOCTOR_CHECKS: readonly HostDoctorCheckSpec[] = [
  // ── 접근 ──
  {
    id: 'ssh.batch',
    bundle: 'access',
    platforms: ALL_PLATFORMS,
    roles: ALL_ROLES,
    // 원격 한 발 자체가 `ssh -o BatchMode=yes <host>` 로 간다 — 그 발이 «ok» 를 돌려주면 그게 증거다.
    //   (원격 안에서 다시 `ssh localhost` 를 치면 «그 호스트가 자기 자신에게» 붙는지를 재게 된다 · 10-11 실물 오판)
    probe: 'echo ok',
    expect: (run) => ({
      status: run.status === 0 && line(run.stdout) === 'ok' ? 'pass' : 'fail',
      observed: run.status === 0 ? line(run.stdout) || '(empty)' : `exit ${run.status ?? 'none'}`,
      expected: 'ssh -o BatchMode=yes works without a password prompt',
    }),
    fixKind: 'human',
    fix: 'put this host key in ~/.ssh/authorized_keys of the host user',
  },
  {
    id: 'tailnet.online',
    bundle: 'access',
    platforms: ALL_PLATFORMS,
    roles: ALL_ROLES,
    probe: 'command -v tailscale >/dev/null 2>&1 || { echo no-cli; exit 0; }; tailscale status >/dev/null 2>&1 && echo online || echo offline',
    expect: (run) => {
      const out = line(run.stdout);
      if (out === 'no-cli') return { status: 'unmeasured', observed: 'tailscale CLI not on the non-interactive PATH', expected: 'tailscale is up and logged in' };
      return { status: out === 'online' ? 'pass' : 'fail', observed: out || `exit ${run.status ?? 'none'}`, expected: 'tailscale is up and logged in' };
    },
    fixKind: 'human',
    fix: 'run `tailscale up` on the host',
  },
  {
    id: 'tailnet.route',
    bundle: 'access',
    platforms: ALL_PLATFORMS,
    roles: ALL_ROLES,
    probe: 'tailscale status --json',
    expect: (run, { platform }) => {
      const expected = platform === 'darwin' ? 'tailnet peer routes through utun*' : 'tailnet peer routes through tailscale0';
      if (run.status === 127) {
        return { status: 'unmeasured', observed: 'tailscale CLI unavailable on the remote PATH', expected, fixKind: 'human' };
      }
      const iface = platform === 'darwin'
        ? /^\s*interface:\s*(\S+)/m.exec(run.stdout)?.[1]
        : /(?:^|\s)dev\s+(\S+)/.exec(line(run.stdout))?.[1];
      if (run.status === 0 && iface) {
        const pass = platform === 'darwin' ? /^utun[0-9]+$/.test(iface) : iface === 'tailscale0';
        return { status: pass ? 'pass' : 'fail', observed: iface, expected };
      }
      if (run.status !== 0 && /not in table|network is unreachable|no route to host/i.test(run.stderr)) {
        return { status: 'fail', observed: 'no route to tailnet peer', expected };
      }
      return { status: 'unmeasured', observed: 'tailnet peer route lookup returned no interface', expected, fixKind: 'human' };
    },
    fixKind: 'auto',
  },
  {
    id: 'path.noninteractive',
    bundle: 'access',
    platforms: ALL_PLATFORMS,
    roles: ALL_ROLES,
    probe: 'command -v bun; command -v codex',
    // SPOT-ONBOARD-ONE-DEFINITION (RCA-1211 R4): the required tools come from the one onboarding definition — a relay host (spot ·
    // brain hq:<backend>) never needs codex, so «install codex» is never its fix.
    expect: (run, ctx) => {
      const found = run.stdout.trim().split('\n').map((entry) => entry.trim()).filter(nonEmpty);
      const names = new Set(found.map((entry) => entry.split('/').pop() ?? entry));
      if (!ctx.onboard) {
        // host kind unknown (onboard.done unread): bun is asked of every kind · codex only of a permanent host — a missing codex is
        // «unmeasured», never a codex install requirement for a host that may be a relay host
        // the definition is unread → its tools are unknown too: never pass, never fail — unmeasured until the definition is read
        return { status: 'unmeasured', observed: found.length ? found.join(' ') : 'none on PATH', expected: 'host kind unknown (onboard.done unread) — its required tools cannot be judged' };
      }
      const want = ctx.onboard.tools;
      const missing = want.filter((tool) => !names.has(tool));
      return {
        status: missing.length === 0 ? 'pass' : 'fail',
        observed: found.length ? found.join(' ') : 'none on PATH',
        expected: `${want.join(' and ')} reachable on the default non-interactive PATH (onboard.done ${ctx.onboard.kind})`,
      };
    },
    fixKind: 'human',
    fix: 'install the onboard.done tools of this host kind into a PATH a non-interactive shell already sees (no ~/.bashrc edits)',
  },
  // ── 엔진 ──
  {
    id: 'docker.engine',
    bundle: 'engine',
    platforms: ALL_PLATFORMS,
    roles: ALL_ROLES,
    probe: "docker info --format '{{.ServerVersion}}' 2>/dev/null",
    expect: (run) => ({
      status: run.status === 0 && nonEmpty(line(run.stdout)) ? 'pass' : 'fail',
      observed: run.status === 0 ? line(run.stdout) || '(empty)' : `docker info exit ${run.status ?? 'none'}`,
      expected: 'a real docker engine answers (not a desktop shim)',
    }),
    fixKind: 'human',
    fix: 'start the docker engine on the host',
  },
  {
    id: 'k3d.cluster',
    bundle: 'engine',
    platforms: ALL_PLATFORMS,
    roles: ALL_ROLES,
    // ⛔ `--no-header` 는 k3d v5 에 없는 플래그다(«unknown flag» → 빈 출력 → «클러스터 없음» 오판 · 10-11 minih·WSL 실물).
    probe: 'command -v k3d >/dev/null 2>&1 || { echo no-cli; exit 0; }; out=$(k3d cluster list -o json 2>/dev/null) || { echo error; exit 0; }; printf %s "$out" | grep -q \'"name"\' && echo present || echo none',
    expect: (run) => {
      const out = line(run.stdout);
      if (out === 'no-cli') return { status: 'unmeasured', observed: 'k3d not on the non-interactive PATH', expected: 'at least one k3d cluster exists' };
      if (out === 'error') return { status: 'unmeasured', observed: 'k3d cluster list failed', expected: 'at least one k3d cluster exists' };
      return { status: out === 'present' ? 'pass' : 'fail', observed: out === 'present' ? 'present' : 'no k3d cluster', expected: 'at least one k3d cluster exists' };
    },
    fixKind: 'human',
    fix: 'create the k3d cluster (scripts/fleet/node-setup.sh)',
  },
  {
    id: 'registry.local',
    bundle: 'engine',
    platforms: ALL_PLATFORMS,
    roles: ALL_ROLES,
    // 풀 레지스트리는 k3d-elanous-registry:5050 이다(호스트 포트 5050) · 5000 은 맨 docker registry 관례라 대체로만 본다.
    probe: 'for port in 5050 5000; do curl -fsS --max-time 3 "http://localhost:$port/v2/" >/dev/null 2>&1 && { echo "reachable:$port"; exit 0; }; done; echo unreachable',
    expect: (run) => {
      const out = line(run.stdout);
      return {
        status: out.startsWith('reachable:') ? 'pass' : 'fail',
        observed: out.startsWith('reachable:') ? `localhost:${out.slice('reachable:'.length)} reachable` : 'localhost:5050/5000 /v2 unreachable',
        expected: 'local registry answers on localhost:5050 (or 5000)',
      };
    },
    fixKind: 'human',
    fix: 'start the local registry container',
  },
  // ── 판 ──
  {
    id: 'install.version',
    bundle: 'platform',
    platforms: ALL_PLATFORMS,
    roles: ALL_ROLES,
    probe: 'elanous --version 2>/dev/null || echo none',
    expect: (run, ctx) => {
      const observed = line(run.stdout) || 'none';
      if (!nonEmpty(ctx.expected.installVersion)) {
        return { status: 'unmeasured', observed, expected: 'HQ install version (not supplied)' };
      }
      return { status: observed === ctx.expected.installVersion ? 'pass' : 'fail', observed, expected: ctx.expected.installVersion };
    },
    fixKind: 'auto',
    fix: 'reinstall this host from the HQ install line',
  },
  {
    id: 'image.pin',
    bundle: 'platform',
    platforms: ALL_PLATFORMS,
    roles: ALL_ROLES,
    probe: "docker ps --format '{{.Image}}' 2>/dev/null | grep -m1 elanous || true",
    expect: (run, ctx) => {
      const observed = line(run.stdout);
      if (!nonEmpty(ctx.expected.imagePin)) {
        return { status: 'unmeasured', observed: observed || 'none', expected: 'HQ image pin (not supplied)' };
      }
      return { status: nonEmpty(observed) && observed === ctx.expected.imagePin ? 'pass' : 'fail', observed: observed || 'no elanous image running', expected: ctx.expected.imagePin };
    },
    fixKind: 'auto',
    fix: 'restart the pod from the pinned image',
  },
  {
    id: 'image.arch',
    bundle: 'platform',
    platforms: ALL_PLATFORMS,
    roles: ALL_ROLES,
    probe: "uname -m; docker version --format '{{.Server.Arch}}' 2>/dev/null",
    expect: (run) => {
      const [hostArch, engineArch] = run.stdout.trim().split('\n').map((entry) => entry.trim());
      // docker 가 답하지 않으면 엔진 쪽을 «못 쟀다» — fail 이 아니라 unmeasured(k3d·tailscale 과 같은 원칙).
      if (!nonEmpty(engineArch)) {
        return { status: 'unmeasured', observed: `${hostArch || 'none'} vs docker (no answer)`, expected: 'image architecture matches uname -m' };
      }
      return {
        status: nonEmpty(hostArch) && nonEmpty(engineArch) && normalizeArch(hostArch) === normalizeArch(engineArch) ? 'pass' : 'fail',
        observed: nonEmpty(hostArch) || nonEmpty(engineArch) ? `${hostArch ?? 'none'} vs docker ${engineArch ?? 'none'}` : 'none',
        expected: 'image architecture matches uname -m',
      };
    },
    fixKind: 'auto',
    fix: 'pull the image pinned to this host architecture',
  },
  {
    id: 'wsl.keepalive-logon-task',
    bundle: 'platform',
    platforms: ['wsl'],
    roles: ALL_ROLES,
    // WSL interop runs from a Linux shell outside the native Windows child adapter. Clear PSModulePath in that shell.
    probe: `command -v powershell.exe >/dev/null 2>&1 || { echo no-windows-interop; exit 0; }; case "\${WSL_DISTRO_NAME:-}" in elangram-wsl) taskName=ElangramWslKeepalive ;; elanainuc-wsl) taskName=ElanainucWslKeepalive ;; *) echo unsupported-distro; exit 0 ;; esac; command -v iconv >/dev/null 2>&1 && command -v base64 >/dev/null 2>&1 || { echo no-script-encoder; exit 0; }; psScript='$ErrorActionPreference="Stop";$name="TASKNAME";$task=Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue;if($null -eq $task){Write-Output "missing";exit 0};$trigger=@($task.Triggers|Where-Object{$_.CimClass.CimClassName -eq "MSFT_TaskLogonTrigger"}|Select-Object -First 1);$triggerType=if($trigger.Count -gt 0){"MSFT_TaskLogonTrigger"}else{"none"};$triggerUserRaw=if($trigger.Count -gt 0){$trigger[0].UserId}else{$null};$triggerUser=if([string]::IsNullOrWhiteSpace([string]$triggerUserRaw)){"<not-set>"}else{$triggerUserRaw};if($triggerUser -ne "<not-set>" -and $triggerUser -notmatch "^S-1-"){try{$triggerUser=[Security.Principal.NTAccount]::new($triggerUser).Translate([Security.Principal.SecurityIdentifier]).Value}catch{$triggerUser="<unknown>"}};$triggerEnabled=if($trigger.Count -gt 0){$trigger[0].Enabled}else{$null};$triggerExecutionTimeLimit=if($trigger.Count -gt 0){if($null -eq $trigger[0].ExecutionTimeLimit){"<not-set>"}else{$trigger[0].ExecutionTimeLimit}}else{$null};$action=$task.Actions|Select-Object -First 1;$principalUser=$task.Principal.UserId;if($principalUser -and $principalUser -notmatch "^S-1-"){try{$principalUser=[Security.Principal.NTAccount]::new($principalUser).Translate([Security.Principal.SecurityIdentifier]).Value}catch{$principalUser="<unknown>"}};$current=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value;$values=@("task",$name,$task.State,$triggerType,$triggerEnabled,$triggerUser,$principalUser,$current,$task.Principal.LogonType,$task.Settings.IdleSettings.StopOnIdleEnd,$task.Settings.IdleSettings.IdleDuration,$task.Settings.DisallowStartIfOnBatteries,$task.Settings.StopIfGoingOnBatteries,$task.Settings.ExecutionTimeLimit,$triggerExecutionTimeLimit,@($task.Actions).Count,$action.Execute,$action.Arguments);Write-Output (($values|ForEach-Object{if($null -eq $_){"<unknown>"}elseif($_ -is [bool]){$_.ToString()}elseif([string]$_ -eq ""){"<unknown>"}else{$_}}) -join "|")'; psScript="\${psScript/TASKNAME/$taskName}"; encoded=$(printf '%s' "$psScript" | iconv -f UTF-8 -t UTF-16LE | base64 | tr -d '\n') || { echo no-script-encoder; exit 0; }; unset PSModulePath; powershell.exe -NoProfile -NonInteractive -EncodedCommand "$encoded"`,
    expect: (run) => parseWslKeepaliveObservation(run.stdout),
    fixKind: 'human',
    fix: 'Windows 작업 스케줄러에서 per-user 로그온 작업을 등록/활성화한다: ElangramWslKeepalive는 InteractiveToken 로그온 트리거와 `wsl.exe -d elangram-wsl --exec /usr/bin/sleep infinity`, ElanainucWslKeepalive는 InteractiveToken 로그온 트리거와 `wsl.exe -d elanainuc-wsl --exec /usr/bin/sleep infinity`를 쓴다. 작업과 로그온 트리거의 실행 시간 제한을 무제한(PT0S)으로 두고, Idle 종료를 끄며 배터리 사용 중 시작·유지를 허용한 뒤 doctor를 다시 실행한다.',
  },
  {
    id: 'node.present',
    bundle: 'platform',
    platforms: ALL_PLATFORMS,
    roles: ALL_ROLES,
    probe: 'command -v node || echo none',
    expect: (run) => {
      const observed = line(run.stdout) || 'none';
      return { status: observed !== 'none' && nonEmpty(observed) ? 'pass' : 'fail', observed, expected: 'node is on PATH (codex shebang)' };
    },
    fixKind: 'auto',
    fix: 'install node (scripts/fleet/node-setup.sh)',
  },
];

/** 기본 원격 실행 — `<host>=local` 이면 이 기계의 비대화형 셸, 아니면 ssh BatchMode. 못 쏘면 null. */
export async function defaultHostDoctorRemote(host: string, probe: string): Promise<HostDoctorRun | null> {
  if (host !== 'local') {
    const result = await gridSshBroker.run(host, probe, 20_000);
    if (result.error === 'grid-ssh-timeout' || (result.status === 255 && /timed out/i.test(result.stderr))) {
      return { status: null, stdout: '', stderr: result.stderr, timedOut: true };
    }
    return hostDoctorRunFromSpawn({ status: result.status, stdout: result.stdout, stderr: result.stderr, error: result.error ? new Error(result.error) : undefined }, true);
  }
  if (probe === 'tailscale status --json') return hostDoctorRunFromSpawn(spawnTailnetStatus({ timeout: 15_000 }), false);
  return hostDoctorRunFromSpawn(spawnSync('bash', ['-c', probe], { encoding: 'utf8', timeout: 15_000, stdio: ['ignore', 'pipe', 'pipe'] }), false);
}

/** spawn 결과 → 원격 한 발. ⛔ ssh 는 «연결 자체» 실패(거부·이름 못 풂·키 거절)를 exit 255 로 낸다 — 그건 탐침이
 *  «못 쐈다» 이므로 null(→ unmeasured)이다. 그대로 넘기면 모든 점검이 «✗ fail» 로 읽힌다(10-11 리뷰 must-fix). */
export function hostDoctorRunFromSpawn(
  spawned: { error?: Error; status: number | null; stdout?: string | null; stderr?: string | null },
  viaSsh: boolean,
): HostDoctorRun | null {
  if (spawned.error || spawned.status === null) return null;
  if (viaSsh && spawned.status === 255) return null;
  return { status: spawned.status, stdout: spawned.stdout ?? '', stderr: spawned.stderr ?? '' };
}

export interface HostDoctorOptions {
  host: string;
  role?: HostDoctorRole;
  remote?: HostDoctorRemote;
  expected?: HostDoctorExpected;
  /** SPOT-ONBOARD-ONE-DEFINITION: this host's onboarding kind ⊕ tools (src/kit/onboard-done) · absent = permanent default. */
  onboard?: HostDoctorExpectContext['onboard'];
  now?: () => Date;
  /** Explicit opt-in to the policy-controlled tailnet reconnect. */
  fix?: boolean;
  by?: string;
  /** World ledger location, including the LAN endpoint and reconnect history. */
  ledgerPath?: string;
  /** HQ observations: null means the source could not be read; [] means a successful empty reading. */
  membership?: {
    intent: MachineLedger | null;
    machines: readonly ResourceView[] | null;
    parentHosts: readonly { host?: string; podPool?: string; approvalCapacity?: number }[] | null;
    intentError?: string;
    machinesError?: string;
    parentHostsError?: string;
  };
}

function membershipCheck(id: string, status: HostDoctorCheckStatus, observed: string, expected: string): HostDoctorCheckResult {
  return { id, status, observed, expected, fixKind: 'human', fix: 'compare Nexus machine registration, machines.yaml intent, and taskAgent.parentHost' };
}

/** Pure HQ comparison. A failed query is null (unmeasured); a successful empty result is a real missing host. */
export function checkHostMembership(host: string, platform: HostDoctorPlatform | null, membership: NonNullable<HostDoctorOptions['membership']>): HostDoctorCheckResult[] {
  const intent: MachineFleetIntent | undefined = membership.intent?.machines.find((row) => row.fleet?.sshName === host)?.fleet;
  const registryExpected = intent ? `live machine ${host} · role ${intent.role}` : `machines.yaml fleet intent for ${host}`;
  let registry: HostDoctorCheckResult;
  if (membership.intent === null || membership.machines === null) {
    registry = membershipCheck('registry.member', 'unmeasured', membership.intent === null
      ? `intent ledger unavailable (repository checkout required)${membership.intentError ? `: ${membership.intentError}` : ''}`
      : `Nexus machine query unavailable${membership.machinesError ? `: ${membership.machinesError}` : ''}`, registryExpected);
  } else if (!intent) {
    registry = membershipCheck('registry.member', 'fail', 'host absent from fleet intent', registryExpected);
  } else {
    // `machine` is the Nexus identity; `name` is a display label. A missing/expired record
    // is a measured failure even when the remote platform probe did not run.
    const rows = membership.machines.filter((row) => row.kind === 'machine' && row.machine === host && !row.expired);
    const row = rows[0];
    const role = row?.attrs.role;
    if (!row) registry = membershipCheck('registry.member', 'fail', 'no live Nexus machine record', registryExpected);
    else if (rows.length !== 1) registry = membershipCheck('registry.member', 'fail', `${rows.length} live machine records`, registryExpected);
    else if (typeof role !== 'string') registry = membershipCheck('registry.member', 'unmeasured', 'machine attrs.role unavailable', registryExpected);
    else if (role !== intent.role) registry = membershipCheck('registry.member', 'fail', `machine role ${role}`, registryExpected);
    // Existence and role have been measured above; a pass still needs the platform probe.
    else if (platform === null) registry = membershipCheck('registry.member', 'unmeasured', 'host platform unavailable', `intent platform ${intent.platform}`);
    else if (platform !== intent.platform) registry = membershipCheck('registry.member', 'fail', `host platform ${platform}`, `intent platform ${intent.platform}`);
    else registry = membershipCheck('registry.member', 'pass', `live machine ${host} · role ${role}`, registryExpected);
  }

  const parentExpected = intent ? `taskAgent.parentHost ${host} · ${intent.podPool} · cap ${intent.cap}` : `machines.yaml fleet intent for ${host}`;
  let parent: HostDoctorCheckResult;
  if (membership.intent === null || membership.parentHosts === null) {
    parent = membershipCheck('parentHost.member', 'unmeasured', membership.intent === null
      ? `intent ledger unavailable (repository checkout required)${membership.intentError ? `: ${membership.intentError}` : ''}`
      : `taskAgent.parentHost unavailable${membership.parentHostsError ? `: ${membership.parentHostsError}` : ''}`, parentExpected);
  } else if (!intent) {
    parent = membershipCheck('parentHost.member', 'fail', 'host absent from fleet intent', parentExpected);
  } else {
    const rows = membership.parentHosts.filter((row) => row.host === host);
    const row = rows[0];
    if (intent.cap === 0) parent = membershipCheck('parentHost.member', rows.length === 0 ? 'pass' : 'fail', rows.length === 0 ? 'disabled in both intent and parent config' : 'disabled host still in parent config', 'host absent from taskAgent.parentHost (cap 0)');
    else if (!row) parent = membershipCheck('parentHost.member', 'fail', 'host absent from taskAgent.parentHost', parentExpected);
    else if (rows.length !== 1 || row.podPool !== intent.podPool || row.approvalCapacity !== intent.cap) {
      parent = membershipCheck('parentHost.member', 'fail', `host entries ${rows.length} · pool ${row.podPool ?? '(missing)'} · cap ${row.approvalCapacity ?? '(missing)'}`, parentExpected);
    } else parent = membershipCheck('parentHost.member', 'pass', `host ${host} · pool ${row.podPool} · cap ${row.approvalCapacity}`, parentExpected);
  }
  return [registry, parent];
}

/** 원격 `uname -s` ⊕ `/proc/version` 의 microsoft 로 darwin|linux|wsl. 못 재면 null. */
export async function detectHostDoctorPlatform(remote: HostDoctorRemote, host: string): Promise<HostDoctorPlatform | null> {
  return platformFromUname(await remote(host, 'uname -s'), remote, host);
}

async function platformFromUname(uname: HostDoctorRun | null, remote: HostDoctorRemote, host: string): Promise<HostDoctorPlatform | null> {
  if (!uname || uname.status !== 0) return null;
  const kernel = line(uname.stdout).toLowerCase();
  if (kernel === 'darwin') return 'darwin';
  if (kernel === 'linux') {
    const procVersion = await remote(host, 'cat /proc/version 2>/dev/null || true');
    return procVersion && procVersion.status === 0 && /microsoft/i.test(procVersion.stdout) ? 'wsl' : 'linux';
  }
  return null;
}

/** 원격 아키텍처(`uname -m`). 못 재면 null. */
export async function detectHostDoctorArch(remote: HostDoctorRemote, host: string): Promise<string | null> {
  const run = await remote(host, 'uname -m');
  if (!run || run.status !== 0) return null;
  const arch = line(run.stdout);
  return nonEmpty(arch) ? arch : null;
}

/** 못 쏜 점검 — 기대값 칸엔 셸 탐침이 아니라 그 점검의 «기대 문장»을 싣는다(다른 경로와 같은 뜻). */
function unmeasuredBecauseUnreached(spec: HostDoctorCheckSpec, options: { platform: HostDoctorPlatform | null; arch: string | null; expected: HostDoctorExpected }): HostDoctorCheckResult {
  const expected = spec.expect({ status: 1, stdout: '', stderr: '' }, { platform: options.platform, arch: options.arch, expected: options.expected }).expected;
  return { id: spec.id, fixKind: spec.fixKind, ...(spec.fix !== undefined ? { fix: spec.fix } : {}), status: 'unmeasured', observed: 'remote probe did not run', expected };
}

/** Pick one IPv4 peer from the local daemon's tailnet. Never interpolate an unchecked value into a remote shell. */
function tailnetPeer(stdout: string): string | undefined {
  try {
    const status = JSON.parse(stdout);
    if (status.BackendState !== 'Running') return undefined;
    return Object.values(status.Peer ?? {}).flatMap((peer) => {
      const ips = (peer as { TailscaleIPs?: unknown } | null)?.TailscaleIPs;
      return Array.isArray(ips) ? ips : [];
    }).find((ip): ip is string => typeof ip === 'string' && isIPv4(ip));
  } catch {
    return undefined;
  }
}

async function runCheck(spec: HostDoctorCheckSpec, options: {
  host: string; remote: HostDoctorRemote; platform: HostDoctorPlatform | null; arch: string | null;
  expected: HostDoctorExpected; onboard?: HostDoctorExpectContext['onboard'];
}): Promise<HostDoctorCheckResult> {
  const { host, remote, platform } = options;
  let run = await remote(host, spec.probe);
  if (!run || run.status === null) return unmeasuredBecauseUnreached(spec, options);
  if (spec.id === 'tailnet.route' && run.status !== 127) {
    const peer = run.status === 0 ? tailnetPeer(run.stdout) : undefined;
    if (!peer || !platform) {
      return {
        id: spec.id, status: 'unmeasured', fixKind: 'human',
        observed: !platform ? 'host platform unavailable' : 'no IPv4 peer from running tailscale status',
        expected: spec.expect({ status: 1, stdout: '', stderr: '' }, options).expected,
      };
    }
    run = await remote(host, platform === 'darwin' ? `route -n get ${peer}` : `ip route get ${peer}`);
    if (!run || run.status === null) return unmeasuredBecauseUnreached(spec, options);
    if (run.status === 127) run = { ...run, status: 1 }; // Missing route tool, not missing tailscale.
  }
  return { id: spec.id, fixKind: spec.fixKind, ...(spec.fix !== undefined ? { fix: spec.fix } : {}), ...spec.expect(run, options) };
}

/** HOST-SELF-HEAL-ACT: the guardian repair ladder reads the same ledger second path (one source). */
export function ledgerLanAddress(host: string, path: string, now: Date): string | undefined {
  const declarations = readResourceLedgerShared(path).filter(event => event.event === 'world-actor'
    && event.actor.mode === 'owner' && (event.actor.kind === 'host' || event.actor.kind === 'vm'));
  const actors = foldWorld(declarations, now).actors;
  const actor = actors.find(row => row.id === `host:${host}`) ?? actors.find(row => row.id === `vm:${host}`);
  const address = actor?.meta?.lanAddress;
  return actor?.registered && actor.meta?.registryState !== 'removed' && actor.meta?.registryState !== 'retired'
    && typeof address === 'string' && isPrivateIpv4(address) ? address : undefined;
}

function loadReconnectPolicy() {
  const policy = parseYaml(readFileSync(join(import.meta.dir, '../../graphs/policies/host-liveness.yaml'), 'utf8'))?.host_doctor_tailnet_route;
  if (!policy || !nonEmpty(policy.actor) || !Number.isSafeInteger(policy.max_attempts) || policy.max_attempts < 0
    || !Number.isSafeInteger(policy.retry_interval_ms) || policy.retry_interval_ms <= 0
    || !Number.isSafeInteger(policy.attempt_window_ms) || policy.attempt_window_ms < policy.retry_interval_ms
    || !ALL_PLATFORMS.every(platform => nonEmpty(policy.reconnect?.[platform]))) {
    throw new Error('invalid host_doctor_tailnet_route policy');
  }
  return policy as { actor: string; max_attempts: number; retry_interval_ms: number; attempt_window_ms: number;
    reconnect: Record<HostDoctorPlatform, string> };
}

const RECONNECT_KEY = 'host-doctor:tailnet.route:';

async function repairTailnetRoute(input: {
  host: string; platform: HostDoctorPlatform; path: string; by?: string; now: () => Date;
  initial: HostDoctorCheckResult; probe: () => Promise<HostDoctorCheckResult>; reconnect: (command: string) => ReturnType<HostDoctorRemote>;
}): Promise<{ check: HostDoctorCheckResult; repairs: WorldHostCognitionEvent[] }> {
  const { host, path, now, initial } = input;
  const handoff = (fix: string) => ({ check: { ...initial, fixKind: 'human' as const, fix }, repairs: [] });
  try {
    const policy = loadReconnectPolicy();
    if (refuseProductionLedgerWriteInTest(dirname(path), 'host doctor reconnect')) return handoff('reconnect ledger refused');
    mkdirSync(dirname(path), { recursive: true });
    const key = createHash('sha256').update(host).digest('hex');
    const lock = await acquireLockAsync(`${path}.tailnet-route-${key}.lock`, { breakDeadHolder: true, maxTries: 1, retryBusyMs: 0 });
    try {
      const at = now();
      const attempts = readResourceLedgerShared(path).filter((row): row is WorldHostCognitionEvent =>
        row.event === 'world-host-cognition' && row.host === host && row.changeKey.startsWith(RECONNECT_KEY));
      const recent = attempts.filter(row => at.getTime() - Date.parse(row.at) < policy.attempt_window_ms);
      if (recent.length >= policy.max_attempts) return handoff('tailnet reconnect attempt limit reached');
      if (attempts.some(row => at.getTime() - Date.parse(row.at) < policy.retry_interval_ms)) {
        return { check: { ...initial, fix: 'tailnet reconnect cooldown is active' }, repairs: [] };
      }
      if (!lock.stillHeld()) return handoff('tailnet reconnect lock lost');
      const command = policy.reconnect[input.platform];
      const audit: WorldHostCognitionEvent = {
        event: 'world-host-cognition', at: at.toISOString(), by: input.by ?? policy.actor, host,
        changeKey: RECONNECT_KEY + randomUUID(), cognition: initial.observed,
        action: 'tailnet reconnect', result: 'failed',
      };
      if (!validWorldLedgerEvent(audit)) return handoff('reconnect audit identifiers are invalid');
      accessSync(existsSync(path) ? path : dirname(path), constants.W_OK);
      let run: HostDoctorRun | null = null;
      try { run = await input.reconnect(command); } catch { /* Verify even if the transport dropped. */ }
      const verified = await input.probe().catch(() => null);
      const healed = verified?.status === 'pass';
      const outcome: WorldHostCognitionEvent = {
        ...audit, at: now().toISOString(),
        action: `tailnet reconnect exit ${run?.status ?? 'unknown'}; route ${verified?.status ?? 'unmeasured'}`,
        result: healed ? 'acted' : 'failed',
      };
      const check = verified && (verified.status === 'pass' || verified.status === 'fail') ? verified : initial;
      try {
        if (!recordWorldEventsWith(path, () => [outcome]).length) throw new Error('reconnect ledger refused');
        return { check, repairs: [outcome] };
      } catch (error) {
        debug.log('fleet.doctor', 'tailnet-reconnect-audit-failed', { host, error: String(error) });
        return {
          check: { ...check, fixKind: 'human', fix: 'reconnect audit write failed' },
          repairs: [{ ...outcome, action: `${outcome.action} · ledger write failed` }],
        };
      }
    } finally {
      lock.release();
    }
  } catch (error) {
    debug.log('fleet.doctor', 'tailnet-reconnect-blocked', { host, error: String(error) });
    return handoff('tailnet reconnect could not be completed with its ledger and lock');
  }
}

/** `elanous doctor host <host>` reports readiness and optionally reconnects a measured broken tailnet route. */
export async function runHostDoctor(options: HostDoctorOptions): Promise<HostDoctorReport> {
  const host = options.host;
  const role: HostDoctorRole = options.role === 'hq' ? 'hq' : 'worker';
  const remote = options.remote ?? defaultHostDoctorRemote;
  const expected = options.expected ?? {};
  const now = options.now ?? (() => new Date());
  const path = options.ledgerPath ?? resourceLedgerPath();
  let endpoint = host;
  let uname = await remote(endpoint, 'uname -s');
  let lan: string | undefined;
  if (host !== 'local' && uname?.timedOut) {
    try { lan = ledgerLanAddress(host, path, now()); }
    catch (error) { debug.log('fleet.doctor', 'lan-address-unavailable', { host, error: String(error) }); }
    if (lan) {
      endpoint = lan;
      uname = await remote(endpoint, 'uname -s');
    }
  }
  const reached = !!uname && uname.status !== null;
  const platform = reached ? await platformFromUname(uname, remote, endpoint) : null;
  const arch = reached ? await detectHostDoctorArch(remote, endpoint) : null;
  const specs = HOST_DOCTOR_CHECKS.filter((spec) => spec.roles.includes(role) && (spec.id !== 'wsl.keepalive-logon-task' || platform === 'wsl'));
  const context = { host: endpoint, remote, platform, arch, expected, onboard: options.onboard };
  const remoteChecks = reached
    ? await Promise.all(specs.map(spec => runCheck(spec, context)))
    : specs.map(spec => unmeasuredBecauseUnreached(spec, context));
  const routeIndex = specs.findIndex(spec => spec.id === 'tailnet.route');
  const initial = remoteChecks[routeIndex];
  if (!reached && uname?.timedOut && initial) {
    initial.observed = lan ? 'LAN SSH probe timed out' : 'tailnet SSH timed out and no ledger LAN endpoint was available';
  }
  let repairs: WorldHostCognitionEvent[] = [];
  if (options.fix && platform && initial?.status === 'fail' && initial.fixKind === 'auto') {
    const repaired = await repairTailnetRoute({
      host, platform, path, by: options.by, now, initial,
      probe: () => runCheck(specs[routeIndex]!, context),
      reconnect: (command) => remote(endpoint, command),
    });
    remoteChecks[routeIndex] = repaired.check;
    repairs = repaired.repairs;
  }
  const checks = [...remoteChecks, ...(role === 'worker' && options.membership ? checkHostMembership(host, platform, options.membership) : [])];
  const mismatch = checks.filter((check) => (check.id === 'registry.member' || check.id === 'parentHost.member') && check.status === 'fail');
  if (mismatch.length) debug.log('fleet.doctor', 'membership-mismatch', { host, checks: mismatch.map((check) => ({ id: check.id, observed: check.observed, expected: check.expected })) });
  const membershipUnmeasured = checks.filter((check) => (check.id === 'registry.member' || check.id === 'parentHost.member') && check.status === 'unmeasured');
  if (membershipUnmeasured.length) debug.log('fleet.doctor', 'membership-unmeasured', { host, checks: membershipUnmeasured.map((check) => ({ id: check.id, observed: check.observed })) });
  const fail = checks.filter((check) => check.status === 'fail').map((check) => check.id);
  const unmeasured = checks.filter((check) => check.status === 'unmeasured').map((check) => check.id);
  const measuredAt = now().toISOString();
  debug.log('fleet.doctor', 'host-checked', { host, viaLan: endpoint !== host, platform, role, fail, unmeasured });
  const missing = [...fail, ...unmeasured];
  return {
    id: host,
    ok: missing.length === 0,
    missing,
    fixHref: missing.length === 0 ? null : HOST_DOCTOR_FIX_HREF,
    platform,
    arch,
    role,
    measuredAt,
    checks,
    ...(repairs.length ? { repairs } : {}),
  };
}

/** 사람 출력 한 줄씩 — 기본은 «✓|✗|→ <id> <한 줄>»(node-setup.sh --check),
 *  membership 미측정은 눈에 보이는 «⚠ <id> unmeasured: <원인>»을 쓴다. */
export function formatHostDoctorLines(report: HostDoctorReport): string[] {
  const lines = report.checks.map((check) => {
    if ((check.id === 'registry.member' || check.id === 'parentHost.member') && check.status === 'unmeasured') {
      return `⚠ ${check.id} unmeasured: ${check.observed}`;
    }
    const mark = check.status === 'pass' ? '✓' : check.status === 'fail' ? '✗' : '→';
    const detail = check.status === 'fail' ? `${check.observed} (expected: ${check.expected})` : check.observed;
    const remedy = (check.id === 'wsl.keepalive-logon-task' || check.id === 'tailnet.route') && check.fix
      ? ` · ${check.fixKind === 'human' ? '수동 조치: ' : ''}${check.fix}` : '';
    return `${mark} ${check.id} ${detail}${remedy}`;
  });
  return [...lines, ...(report.repairs ?? []).map(row => `${row.at} ${row.by} ${row.host} ${row.result} · ${row.action}`)];
}
