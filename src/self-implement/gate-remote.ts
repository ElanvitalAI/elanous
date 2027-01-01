/** GATE-REMOTE (0.2.18 · 10-06) — run a heavy pre-landing check (self gate · changed-file tsc · public-export test run)
 *  on a remote host at the SAME commit and bring back only its result (exit code · stdout · stderr).
 *  Reach: the release gate's bare mirror (`~/mirror/elanous-agent.git`, refs/elanous/gate/<sha>) — copied minimally from
 *  scripts/release-loop/gate-node.ts (RELGUARD path, not edited); gate-node could later switch to this module. */
import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import { parse as parseYaml } from 'yaml';
import { availableParallelism, loadavg } from 'node:os';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { checkBox, overMemory, type CheckBox } from '../land-graph/check-box.js';
import { loadLandChecksPolicy } from '../land-graph/land-checks-remote.js';
import { debug } from '../debug/log.js';
import { scenePackageInstallLine } from '../ux-sim/sim-world/scene-packages.js';
import { SPAWN_SYNC_MAX_BUFFER } from '../util/spawn-sync-output.js';
import { ensureGateHostReservationDirectory, gateHostReservationRoot, inspectReleaseGateHost, readGateHostResourcesForHost, type GateHostResourceReading } from '../release-loop/gate-host-reservation.js';
import type { GateRemoteConfig } from '../user-config/types.js';
import { loadHqGitOffloadPolicy, mirrorSeedScript, parseSeeded, type HqGitOffloadPolicy } from '../kit/hq-git-offload/index.js';
import { stepWasKilled } from '../kit/gate-desk/index.js';
import { KNOB, knobOf, liveKnobLookup, type KnobCarrier } from '../kit/resource-facts/cap-knobs.js';

export type GateRemoteTool = 'self-gate' | 'ci-typecheck-changed' | 'public-export-test-run';

export interface GateRemoteSettings {
  enabled: boolean;
  host?: string;
  candidates?: () => string[];
  loadThreshold: number;
  hostCap: number;
  /** Whether hostCap came from configuration rather than the fallback. */
  hostCapConfigured?: boolean;
  hostCaps?: Record<string, number>;
  mirror: string;
  slotWaitSeconds: number;
}

export const MAX_HOST_CAP = 8;

export const GATE_REMOTE_DEFAULTS: GateRemoteSettings = {
  enabled: true, loadThreshold: 20, hostCap: 2, hostCapConfigured: false, hostCaps: {}, mirror: '~/mirror/elanous-agent.git', slotWaitSeconds: 600,
};

const hostPattern = /^(?:[\w.-]+@)?[\w.-]+$/;
export const isValidGateHost = (host: string): boolean => hostPattern.test(host) && !host.startsWith('-');
const mirrorPattern = /^(?:\/|~\/)[\w./-]+$/;
const shaPattern = /^[0-9a-f]{40}$/;

/** The default dispatch threshold is the guardian's per-cpu overload line (host_load_per_cpu_max) × this machine's cores — the one
 *  line the gate desk and the repair hosts read — so a 32-core host at load 28 (0.875) is healthy, not busy. The fixed
 *  GATE_REMOTE_DEFAULTS.loadThreshold stays only when the guardian policy cannot be read. */
export function guardianLoadThreshold(ncpu: number = availableParallelism()): number {
  try {
    const { gp } = require('../guardian-agent/def.js') as typeof import('../guardian-agent/def.js');
    const line = gp('host_load_per_cpu_max');
    return Number.isFinite(line) && line > 0 && ncpu > 0 ? line * ncpu : GATE_REMOTE_DEFAULTS.loadThreshold;
  } catch { return GATE_REMOTE_DEFAULTS.loadThreshold; }
}

/** config > env > guardian line (user-config hierarchy). Env: ELANOUS_GATE_REMOTE=off|on · ELANOUS_GATE_REMOTE_HOST · ELANOUS_GATE_REMOTE_LOAD. */
export function resolveGateRemoteSettings(config: GateRemoteConfig | undefined, env: NodeJS.ProcessEnv = process.env, ncpu?: number): GateRemoteSettings {
  const envEnabled = env.ELANOUS_GATE_REMOTE === 'off' || env.ELANOUS_GATE_REMOTE === '0' ? false
    : env.ELANOUS_GATE_REMOTE === 'on' || env.ELANOUS_GATE_REMOTE === '1' ? true : undefined;
  const envLoadRaw = env.ELANOUS_GATE_REMOTE_LOAD && /^\d+(?:\.\d+)?$/.test(env.ELANOUS_GATE_REMOTE_LOAD) ? Number(env.ELANOUS_GATE_REMOTE_LOAD) : undefined;
  const envLoad = envLoadRaw !== undefined && Number.isFinite(envLoadRaw) ? envLoadRaw : undefined;
  const host = config?.host ?? env.ELANOUS_GATE_REMOTE_HOST?.trim();
  const mirror = config?.mirror ?? GATE_REMOTE_DEFAULTS.mirror;
  return {
    enabled: config?.enabled ?? envEnabled ?? GATE_REMOTE_DEFAULTS.enabled,
    ...(host && isValidGateHost(host) ? { host } : {}),
    loadThreshold: config?.loadThreshold ?? envLoad ?? guardianLoadThreshold(ncpu),
    hostCap: Math.min(MAX_HOST_CAP, Math.max(1, Math.floor(config?.hostCap ?? GATE_REMOTE_DEFAULTS.hostCap))),
    hostCapConfigured: config?.hostCap !== undefined,
    hostCaps: Object.fromEntries(Object.entries(config?.hostCaps ?? {}).filter(([key, value]) =>
      isValidGateHost(key) && Number.isSafeInteger(value) && value >= 1 && value <= MAX_HOST_CAP)),
    mirror: mirrorPattern.test(mirror) && !mirror.split('/').includes('..') ? mirror : GATE_REMOTE_DEFAULTS.mirror,
    slotWaitSeconds: config?.slotWaitSeconds ?? GATE_REMOTE_DEFAULTS.slotWaitSeconds,
  };
}

/** Explicit config hostCaps overrides stay first; otherwise read the world ledger `slots` knob, falling back to `settings.hostCap`. */
export function gateRemoteHostCap(settings: GateRemoteSettings, host: string, lookup: (host: string) => KnobCarrier | undefined = liveKnobLookup()): number {
  const caps = settings.hostCaps;
  const bareHost = host.split('@').at(-1)!;
  const configured = caps && Object.hasOwn(caps, host) ? caps[host]
    : caps && Object.hasOwn(caps, bareHost) ? caps[bareHost] : undefined;
  const ledger = configured === undefined ? knobOf(lookup(host) ?? (bareHost !== host ? lookup(bareHost) : undefined), KNOB.slots) : null;
  return Math.min(MAX_HOST_CAP, Math.max(1, Math.floor(configured ?? ledger ?? settings.hostCap)));
}

/** The token after a bare `--remote` is its host when it is a valid ssh destination that is not an existing path and does
 *  not look like a test/list file — so `--remote msb1.lan a.test.ts` takes the host and `--remote a.test.ts` keeps the file. */
export function looksLikeHost(token: string, exists: (path: string) => boolean = existsSync): boolean {
  if (!isValidGateHost(token) || exists(token)) return false;
  return !/\.(?:test\.)?(?:[cm]?[jt]sx?|txt|json|md)$/i.test(token);
}

export interface GateRemoteFlags { remote?: string | true; local: boolean; rest: string[]; error?: string }

/** Pull `--remote [host]` / `--remote=<host>` / `--local` out of argv; everything else is left for the tool. */
export function extractGateRemoteFlags(argv: readonly string[]): GateRemoteFlags {
  const out: GateRemoteFlags = { local: false, rest: [] };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === '--local') out.local = true;
    else if (arg.startsWith('--remote=')) out.remote = arg.slice('--remote='.length);
    else if (arg === '--remote') {
      const next = argv[i + 1];
      if (next !== undefined && looksLikeHost(next)) { out.remote = next; i++; } else out.remote = true;
    } else out.rest.push(arg);
  }
  if (typeof out.remote === 'string' && !isValidGateHost(out.remote)) out.error = `invalid --remote host: ${out.remote}`;
  if (out.remote !== undefined && out.local) out.error = '--remote and --local cannot be combined';
  return out;
}

/** A remote importer sweep must not silently become one large test process. The measured planner may grow this
 *  starting count further when the observed RSS needs more memory-bounded bundles. */
export function remoteSelfGateArgv(input: {
  changed?: boolean;
  base?: string;
  shards?: number;
  shardConcurrency?: number;
  fixedShardDistribution?: boolean;
  includeImporters?: boolean;
  noInherit?: boolean;
  artifactDir?: string;
}, sha: (ref: string) => string): string[] {
  const shards = input.shards ?? (input.includeImporters ? 2 : undefined);
  return ['bun', 'bin/elanous.mjs', 'self', 'gate', '--local', ...(input.changed ? ['--changed'] : []),
    ...(input.base ? ['--base', input.base === 'origin/main' ? input.base : sha(input.base)] : []),
    ...(shards !== undefined ? ['--shards', String(shards)] : []),
    ...(input.shardConcurrency !== undefined ? ['--shard-concurrency', String(input.shardConcurrency)] : []),
    ...(input.fixedShardDistribution ? ['--fixed-shard-distribution'] : []),
    ...(input.includeImporters ? ['--include-importers'] : []),
    ...(input.noInherit ? ['--no-inherit'] : []),
    ...(input.artifactDir ? ['--artifact-dir', input.artifactDir] : [])];
}

/** A PR can be measured remotely when its checked-out head and GitHub base are pinned to exact commits. */
export function resolveGatePrBase(pr: string, repo: string, deps: {
  gh?: (args: readonly string[]) => { status: number | null; stdout: string };
  git?: (args: readonly string[]) => { status: number | null; stdout: string };
} = {}): string | null {
  if (!/^[1-9]\d*$/.test(pr)) return null;
  const gh = deps.gh ?? ((args: readonly string[]) => {
    const result = spawnSync('gh', [...args], { cwd: repo, encoding: 'utf8', timeout: 15_000, maxBuffer: SPAWN_SYNC_MAX_BUFFER });
    return { status: result.status, stdout: result.stdout ?? '' };
  });
  const git = deps.git ?? ((args: readonly string[]) => {
    const result = spawnSync('git', [...args], { cwd: repo, encoding: 'utf8', timeout: 15_000, maxBuffer: SPAWN_SYNC_MAX_BUFFER });
    return { status: result.status, stdout: result.stdout ?? '' };
  });
  const view = gh(['pr', 'view', pr, '--json', 'files,baseRefOid,headRefOid']);
  if (view.status !== 0) return null;
  let row: { baseRefOid?: unknown; headRefOid?: unknown; files?: unknown };
  try { row = JSON.parse(view.stdout) as typeof row; } catch { return null; }
  if (typeof row.baseRefOid !== 'string' || !/^[a-f0-9]{40}$/i.test(row.baseRefOid) ||
    typeof row.headRefOid !== 'string' || !/^[a-f0-9]{40}$/i.test(row.headRefOid) || !Array.isArray(row.files) ||
    row.files.some((file) => !file || typeof file !== 'object' || typeof (file as { path?: unknown }).path !== 'string')) return null;
  const head = git(['rev-parse', 'HEAD']);
  if (head.status !== 0 || head.stdout.trim().toLowerCase() !== row.headRefOid.toLowerCase()) return null;
  const base = git(['cat-file', '-e', `${row.baseRefOid}^{commit}`]);
  if (base.status !== 0) return null;
  const changed = git(['diff', '--name-only', '-z', `${row.baseRefOid}...HEAD`]);
  if (changed.status !== 0) return null;
  const localFiles = changed.stdout.split('\0').filter(Boolean).sort();
  const prFiles = (row.files as Array<{ path: string }>).map(({ path }) => path).sort();
  return localFiles.length === prFiles.length && localFiles.every((file, index) => file === prFiles[index]) ? row.baseRefOid : null;
}

export interface GateDispatchDecision { mode: 'local' | 'remote' | 'unmeasured'; host?: string; reason: string; load1: number }

export function decideGateDispatch(input: { flags: Pick<GateRemoteFlags, 'remote' | 'local'>; settings: GateRemoteSettings; load1: number; env?: NodeJS.ProcessEnv; candidates?: () => string[] }): GateDispatchDecision {
  const { flags, settings, load1 } = input;
  const env = input.env ?? process.env;
  if (flags.local) return { mode: 'local', reason: 'flag-local', load1 };
  if (env.ELANOUS_GATE_REMOTE_CHILD === '1') return { mode: 'local', reason: 'remote-child', load1 };
  const remote = (reason: string): GateDispatchDecision => {
    if (typeof flags.remote === 'string') return { mode: 'remote', host: flags.remote, reason, load1 };
    try {
      const hosts = (input.candidates?.() ?? settings.candidates?.() ?? placementRemoteHosts('pregate', 'gate-dispatch')).filter(isValidGateHost);
      const host = settings.host && hosts.includes(settings.host) ? settings.host : hosts[0];
      if (host) return { mode: 'remote', host, reason, load1 };
    } catch (error) { debug.log('gate.remote', 'placement-error', { error: String(error) }); }
    return { mode: 'unmeasured', reason: 'no routable remote host in the placement door', load1 };
  };
  if (flags.remote !== undefined) return remote('flag-remote');
  if (!settings.enabled) return { mode: 'local', reason: 'config-off', load1 };
  // Tests never reach a real host on their own (an explicit --remote with an injected runner still can).
  if (env.NODE_ENV === 'test') return { mode: 'local', reason: 'test-env', load1 };
  if (load1 > settings.loadThreshold) return remote(`load ${load1.toFixed(1)} > ${settings.loadThreshold}`);
  return { mode: 'local', reason: `load ${load1.toFixed(1)} <= ${settings.loadThreshold}`, load1 };
}

// ── host lock (on the remote host, cap N) ───────────────────────
// The slots live on the host itself, so every machine that dispatches there shares one cap. Each slot is a kernel file
// lock (flock(1) / BSD lockf(1)) held for exactly the life of the run — a crashed or killed run releases it, so there is
// no staleness guess and no reclaim race.

export const SLOT_DIR = '/tmp/elanous-gate-remote-slots';
const BUSY = '__GATE_REMOTE_BUSY';
const HEARTBEAT = '__GATE_REMOTE_HEARTBEAT=';
/** The exit code of the notice reader that means «read, and its time is long past». Any other code = the notice stands. */
const NOTICE_IS_PAST = 42;
/** A run's stderr line when its server holds a «being taken away» notice whose time is long past: `<marker><host>`. */
export const NOTICE_PAST = '__GATE_REMOTE_NOTICE_PAST=';
/** The server a run named as holding such a leftover notice, or null. */
export function noticePastHost(stderr: string): string | null {
  const m = new RegExp(`^${NOTICE_PAST}(\\S*)$`, 'mu').exec(stderr);
  return m ? m[1] || 'unknown' : null;
}
interface SupervisorPolicy { wall_limit_seconds: number; ready_attempts: number; ready_interval_seconds: number; poll_interval_seconds: number; term_grace_seconds: number; cleanup_margin_seconds: number; notice_past_seconds: number }
const supervisorPolicy = (parseYaml(readFileSync(join(import.meta.dir, 'gate-remote-supervise.policy.yaml'), 'utf8')) as { production: SupervisorPolicy }).production;
if (!supervisorPolicy || Object.values(supervisorPolicy).some(value => typeof value !== 'number' || !Number.isFinite(value) || value <= 0) || !Number.isSafeInteger(supervisorPolicy.ready_attempts)) throw new Error('invalid gate remote supervisor policy');
const REMOTE_RUN_LIMIT_SECONDS = supervisorPolicy.wall_limit_seconds;
// The silent-child check bounds wall-limit overshoot; TERM grace lets cooperative workers exit before KILL.
const SUPERVISOR_POLL_INTERVAL_SECONDS = supervisorPolicy.poll_interval_seconds;
const SUPERVISOR_TERM_GRACE_SECONDS = supervisorPolicy.term_grace_seconds;

/** Shell lines that run "$W/run.sh" under the first free of `cap` slot locks, or print the busy marker and exit 98.
 *  run.sh must create "$W/started" first: that is how a lock refusal is told apart from the run's own exit code. */
export type SlotLockTool = 'flock' | 'lockf';
const SLOT_LOCK = { flock: 'flock -n', lockf: 'lockf -k -s -t 0' } as const;

/** `tools` is the preference order (default: Linux flock, then BSD/macOS lockf); a test can pin one path. */
function hostSlotScriptWithSlot(cap: number, dir: string, tools: readonly SlotLockTool[], passSlot: boolean, supervised = false): string[] {
  const n = Math.min(MAX_HOST_CAP, Math.max(1, Math.floor(cap)));
  const pick = tools.map((tool, i) => `${i ? 'elif' : 'if'} command -v ${tool} >/dev/null 2>&1; then GL="${SLOT_LOCK[tool]}"; `).join('');
  return [
    `GS=${quote(dir)}; mkdir -p "$GS" || infra slots`,
    `${pick}else infra lock-tool; fi`,
    'load1() { if [ -r /proc/loadavg ]; then awk \'NR==1 {print $1}\' /proc/loadavg; elif command -v sysctl >/dev/null 2>&1; then sysctl -n vm.loadavg 2>/dev/null | awk \'{gsub(/[{}]/, ""); print $1}\'; else echo unknown; fi; }',
    `n=1; while [ $n -le ${n} ]; do $GL "$GS/slot$n" ${passSlot ? 'env GATE_REMOTE_SLOT="$n" ' : ''}sh "$W/${supervised ? 'supervise.sh' : 'run.sh'}"; s=$?; ${supervised ? '[ -f "$W/supervisor-timeout" ] && infra run-timeout; [ -f "$W/infra_interrupted" ] && infra infra_interrupted; [ -f "$W/supervisor-infra" ] && infra supervisor-lost; [ "$s" -eq 97 ] && exit "$s"; ' : ''}[ -f "$W/started" ] && exit $s; n=$((n+1)); done`,
    `echo "${BUSY}=$((n-1));load1=$(load1)" >&2; exit 98`,
  ];
}

export function hostSlotScript(cap: number, dir = SLOT_DIR, tools: readonly SlotLockTool[] = ['flock', 'lockf']): string[] {
  return hostSlotScriptWithSlot(cap, dir, tools, false);
}

/** A slot holder owns exactly one new process group. On a lost SSH shell or wall limit it signals only that group,
 *  after checking its unreaped direct child's PGID. The heartbeat also detects a severed SSH output pipe while
 *  a silent test is running; runOnRemote removes only these transport lines from the tool's stderr. */
export function remoteSupervisorScript(
  limitSeconds = REMOTE_RUN_LIMIT_SECONDS,
  timing: { pollIntervalSeconds?: number; termGraceSeconds?: number; readyAttempts?: number; readyIntervalSeconds?: number; cleanupMarginSeconds?: number; noticePastSeconds?: number } = {},
): string {
  const limit = Number.isSafeInteger(limitSeconds) && limitSeconds > 0 ? limitSeconds : REMOTE_RUN_LIMIT_SECONDS;
  const pollInterval = Number.isFinite(timing.pollIntervalSeconds) && (timing.pollIntervalSeconds ?? 0) > 0 ? timing.pollIntervalSeconds! : SUPERVISOR_POLL_INTERVAL_SECONDS;
  const termGrace = Number.isFinite(timing.termGraceSeconds) && (timing.termGraceSeconds ?? 0) > 0 ? timing.termGraceSeconds! : SUPERVISOR_TERM_GRACE_SECONDS;
  const readyAttempts = Number.isSafeInteger(timing.readyAttempts) && (timing.readyAttempts ?? 0) > 0 ? timing.readyAttempts! : supervisorPolicy.ready_attempts;
  const readyInterval = Number.isFinite(timing.readyIntervalSeconds) && (timing.readyIntervalSeconds ?? 0) > 0 ? timing.readyIntervalSeconds! : supervisorPolicy.ready_interval_seconds;
  const margin = Number.isFinite(timing.cleanupMarginSeconds) && (timing.cleanupMarginSeconds ?? 0) > 0 ? timing.cleanupMarginSeconds! : supervisorPolicy.cleanup_margin_seconds;
  const noticePast = Number.isFinite(timing.noticePastSeconds) && (timing.noticePastSeconds ?? 0) > 0 ? timing.noticePastSeconds! : supervisorPolicy.notice_past_seconds;
  const grace = Math.min(termGrace, limit / 4);
  const cleanupMargin = Math.min(margin, limit / 4);
  const workBudget = limit - grace - cleanupMargin;
  const guardBudget = workBudget + cleanupMargin / 2;
  const guardPoll = Math.min(readyInterval, grace / 2, cleanupMargin / 2);
  return [
    '#!/bin/sh',
    `refuse() { echo "${INFRA}$1" >&2; exit 97; }`,
    '[ -n "$W" ] && [ -r "$W/run.sh" ] || refuse supervisor-worker-unreadable',
    'case "$GATE_REMOTE_SSH_SHELL" in ""|0*|1|*[!0-9]*) refuse supervisor-owner-invalid;; esac',
    'kill -0 "$GATE_REMOTE_SSH_SHELL" 2>/dev/null || refuse supervisor-owner-unavailable',
    'child=',
    'started=$(perl -MTime::HiRes=clock_gettime,CLOCK_MONOTONIC -e \'print clock_gettime(CLOCK_MONOTONIC)\')',
    'ready=0',
    `remaining_time() { perl -MTime::HiRes=clock_gettime,CLOCK_MONOTONIC -e 'printf "%.6f", $ARGV[0] + $ARGV[1] - clock_gettime(CLOCK_MONOTONIC)' "$started" ${workBudget}; }`,
    'has_time() { perl -e \'exit($ARGV[0] > 0 ? 0 : 1)\' -- "$1"; }',
    'owned_group() {',
    '  remaining=$(remaining_time)',
    '  has_time "$remaining" || return 1',
    '  [ -n "$child" ] && kill -0 "$child" 2>/dev/null || return 1',
    '  perl -MTime::HiRes=alarm -e \'alarm shift; exec @ARGV\' "$remaining" ps -p "$child" -o pgid= > "$W/supervisor-ps" 2>/dev/null || return 1',
    '  [ "$(tr -d " " < "$W/supervisor-ps")" = "$child" ] || return 1',
    '}',
    'stop_child() {',
    '  trap "" HUP INT TERM',
    '  [ -n "$child" ] || return 0',
    '  had_group=0',
    // The TERM-resistant leader pins the PGID until KILL. If it already died, its guard reaps the group.
    '  if [ -f "$W/group-$child" ]; then',
    '    had_group=1',
    '    if kill -0 "$child" 2>/dev/null; then',
    '      kill -TERM -- "-$child" || kill -TERM "-$child" || :',
    `      sleep ${grace}`,
    '      kill -KILL -- "-$child" || kill -KILL "-$child" || :',
    '    fi',
    '    rm -f "$W/group-$child"',
    '  else',
    '    kill -KILL "$child" || :',
    '  fi',
    '  wait "$child" || :',
    // SIGKILL is asynchronous; wait briefly for any remaining group members to finish exiting before cleanup().
    '  if [ "$had_group" -eq 1 ]; then',
    '    wait_i=0',
    '    while [ "$wait_i" -lt 20 ] && (kill -0 -- "-$child" || kill -0 "-$child") 2>/dev/null; do',
    '      sleep 0.05',
    '      wait_i=$((wait_i+1))',
    '    done',
    '  fi',
    '  child=',
    // Shell job-death diagnostics must stay out of the remote RC transport.
    '} 2>/dev/null',
    'timeout() { : > "$W/supervisor-timeout"; stop_child; exit 124; }',
    // A-NOTICE-LONG-PAST-STOPS-NOTHING (1 January: on msb1 a «park» notice of 31 December 10:25, gone by 10:30, was never taken
    // away because the command that wrote it was cut. For 20 hours every check there ended «interrupted» within three minutes:
    // 510 checks of six kinds.) A machine that still runs this long after it should be gone is not being taken away. A notice
    // without a readable time stands as before. Only the one exit code that means «read, and long past» lets the run go on: no perl
    // (127), no Time::Local (2), a file that cannot be opened, any other failure = the notice stands, so a real one is never missed.
    `notice_stands() { [ -s "$HOME/.elanous/spot/notice.json" ] || return 1; perl -MTime::Local -e 'local $/; open(my $f, "<", $ARGV[0]) or exit 0; my $t = <$f>; exit 0 unless $t =~ /"goneBy"\\s*:\\s*"(\\d{4})-(\\d\\d)-(\\d\\d)T(\\d\\d):(\\d\\d):(\\d\\d)/; exit(time - timegm($6, $5, $4, $3, $2 - 1, $1) > $ARGV[1] ? ${NOTICE_IS_PAST} : 0)' "$HOME/.elanous/spot/notice.json" ${noticePast}; [ $? -eq ${NOTICE_IS_PAST} ] && return 1; return 0; }`,
    'finish_worker() { [ ! -f "$W/supervisor-timeout" ] || timeout; rc=$(cat "$W/worker-rc"); stop_child; trap - HUP INT TERM EXIT; exit "$rc"; }',
    'trap \'[ ! -f "$W/supervisor-timeout" ] || timeout; : > "$W/supervisor-infra"; stop_child; exit 125\' HUP INT TERM',
    'trap \'stop_child\' EXIT',
    // The in-group guard pins the PGID even if the leader exits. It also enforces the deadline
    // if the shell is stopped or blocked, using the same monotonic start as the shell.
    `perl -MPOSIX -MTime::HiRes=clock_gettime,CLOCK_MONOTONIC,sleep -e '
      my $deadline = shift(@ARGV) + ${guardBudget};
      POSIX::setpgid(0,0) == 0 or die "setpgid: $!";
      $SIG{TERM} = "IGNORE";
      open(my $f, ">", "$ENV{W}/group-$$") or die "group: $!";
      close $f;
      my $leader = $$;
      my $guard = fork();
      defined($guard) or die "guard fork: $!";
      if (!$guard) {
        while (getppid() == $leader) {
          my $remaining = $deadline - clock_gettime(CLOCK_MONOTONIC);
          if ($remaining <= 0) {
            # Failed marker I/O must not prevent cleanup.
            if (open(my $marker, ">>", "$ENV{W}/supervisor-timeout")) { close $marker }
            last;
          }
          sleep($remaining < ${guardPoll} ? $remaining : ${guardPoll});
        }
        my %kids; my %pg;
        for (qx(ps -eo pid=,ppid=,pgid= 2>/dev/null)) {
          if (/^\\s*(\\d+)\\s+(\\d+)\\s+(\\d+)/) { push @{$kids{$2}}, $1; $pg{$1} = $3 }
        }
        my @q = ($leader); my %seen = ($leader => 1); my %pgs = ($leader => 1);
        while (@q) {
          my $cur = shift @q;
          for my $k (@{$kids{$cur} || []}) {
            next if $seen{$k}++;
            $pgs{$pg{$k}} = 1 if $pg{$k} && $pg{$k} > 1;
            push @q, $k;
          }
        }
        for my $g (keys %pgs) { kill "TERM", -$g }
        sleep ${grace};
        for my $g (keys %pgs) { kill "KILL", -$g if $g != $leader }
        kill "KILL", -$leader;
        exit 0;
      }
      my $p = fork();
      defined($p) or die "fork: $!";
      if (!$p) { $SIG{TERM} = "DEFAULT"; exec @ARGV; die "exec: $!" }
      waitpid($p, 0);
      my $s = $?;
      open(my $r, ">", "$ENV{W}/worker-rc.tmp") or die "worker-rc: $!";
      print $r (($s & 127) ? 128 + ($s & 127) : $s >> 8);
      close $r;
      rename("$ENV{W}/worker-rc.tmp", "$ENV{W}/worker-rc") or die "rename: $!";
      sleep 1 while 1;
    ' "$started" sh "$W/run.sh" &`,
    'child=$!',
    // Set this only after spawning the worker so the worker keeps its normal SIGPIPE behavior.
    'trap \'\' PIPE',
    // The SSH parent can disappear before the child has called setpgid. Wait briefly for the ownership proof first.
    'ready=0; attempt=0',
    `while [ "$attempt" -lt ${readyAttempts} ] && kill -0 "$child" 2>/dev/null; do`,
    '  if [ -f "$W/worker-rc" ]; then finish_worker; fi',
    '  if owned_group; then ready=1; break; fi',
    '  if [ -f "$W/worker-rc" ]; then finish_worker; fi',
    '  if ! has_time "$(remaining_time)"; then timeout; fi',
    '  attempt=$((attempt+1))',
    `  remaining=$(remaining_time); if has_time "$remaining"; then if perl -e 'exit($ARGV[0] < $ARGV[1] ? 0 : 1)' "$remaining" ${readyInterval}; then sleep "$remaining"; else sleep ${readyInterval}; fi; fi`,
    'done',
    'if [ -f "$W/worker-rc" ]; then finish_worker; fi',
    '[ ! -f "$W/supervisor-timeout" ] || timeout',
    'if [ "$ready" -eq 0 ] && kill -0 "$child" 2>/dev/null; then : > "$W/supervisor-infra"; stop_child; exit 125; fi',
    'while kill -0 "$child" 2>/dev/null; do',
    '  if notice_stands; then : > "$W/infra_interrupted"; stop_child; exit 125; fi',
    // a notice that is long past stops nothing; the run says once that it lies there
    `  if [ -s "$HOME/.elanous/spot/notice.json" ] && [ ! -f "$W/notice-past" ]; then : > "$W/notice-past"; printf "\\n${NOTICE_PAST}%s\\n" "$(hostname 2>/dev/null)" >&2 || true; fi`,
    '  if [ -f "$W/worker-rc" ]; then finish_worker; fi',
    '  if ! has_time "$(remaining_time)"; then timeout; fi',
    '  if ! kill -0 "$GATE_REMOTE_SSH_SHELL" 2>/dev/null; then : > "$W/supervisor-infra"; stop_child; exit 125; fi',
    '  if ! printf "\\n' + HEARTBEAT + '%s\\n" "$W" >&2; then : > "$W/supervisor-infra"; stop_child; exit 125; fi',
    `  remaining=$(remaining_time); if has_time "$remaining"; then if perl -e 'exit($ARGV[0] < $ARGV[1] ? 0 : 1)' "$remaining" ${pollInterval}; then sleep "$remaining"; else`,
    `  sleep ${pollInterval}`,
    '  fi; fi',
    'done',
    '[ ! -f "$W/supervisor-timeout" ] || timeout',
    ': > "$W/supervisor-infra"',
    'stop_child',
    'trap - HUP INT TERM EXIT',
    'exit 125',
    '',
  ].join('\n');
}

// ── remote execution ───────────────────────────────────────────────

export interface ExecResult { rc: number | null; stdout: string; stderr: string; error?: string }
/** Raw bytes from the host — the tool's output is passed on byte for byte (strings are accepted from test runners). */
export interface SshResult { rc: number | null; stdout: Buffer | string; stderr: Buffer | string; error?: string }
export interface GateRemoteRunner {
  /** Run a command locally (git rev-parse · status · push). */
  local(cmd: string, args: string[], cwd: string, options?: { timeoutMs?: number; env?: NodeJS.ProcessEnv }): ExecResult;
  /** Run a shell script on the host over ssh. */
  ssh(host: string, script: string, timeoutMs: number): SshResult;
  /** HQ-GIT-FETCH-OFFLOAD ①: run the forge-seed script on the host (absent = no seed · every gate SHA is pushed by the HQ). */
  seed?(host: string, script: string, timeoutMs: number): SshResult;
}

// Strip inherited Git repository overrides so the explicit repo path decides where commits are checked and pushed.
export function withoutGitRepositoryOverrides(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const clean = { ...env };
  for (const key of [
    'GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_INDEX_FILE',
    'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_NAMESPACE',
    'GIT_CEILING_DIRECTORIES', 'GIT_DISCOVERY_ACROSS_FILESYSTEM',
  ]) delete clean[key];
  return clean;
}

export const realGateRemoteRunner: GateRemoteRunner = {
  local(cmd, args, cwd, options) {
    const env = cmd === 'git' ? withoutGitRepositoryOverrides(options?.env ?? process.env) : options?.env;
    const run = spawnSync(cmd, args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
      ...(env ? { env } : {}), ...(options?.timeoutMs ? { timeout: options.timeoutMs, killSignal: 'SIGKILL' as const } : {}) });
    return { rc: run.status, stdout: run.stdout ?? '', stderr: run.stderr ?? '', ...(run.error ? { error: String(run.error) } : {}) };
  },
  ssh(host, script, timeoutMs) {
    const run = spawnSync('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', host, 'sh', '-s'], {
      input: script, cwd: '/tmp', maxBuffer: 256 * 1024 * 1024, timeout: timeoutMs, killSignal: 'SIGKILL',
    });
    return { rc: run.status, stdout: run.stdout ?? Buffer.alloc(0), stderr: run.stderr ?? Buffer.alloc(0), ...(run.error ? { error: String(run.error) } : {}) };
  },
  seed(host, script, timeoutMs) { return realGateRemoteRunner.ssh(host, script, timeoutMs); },
};

const quote = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`;

/** Stable repo identity passed into remote checkouts whose origin URL is only the host-local mirror path. */
function normalizeRepositoryIdentity(raw: string): string | undefined {
  const value = raw.trim();
  if (!value) return undefined;
  if (!value.includes('://')) {
    const scp = /^(?:[^@]+@)?([^:]+):(.+)$/.exec(value);
    if (scp) {
      const path = scp[2]!.split(/[?#]/, 1)[0]!;
      return `${scp[1]!.toLowerCase()}/${path}`.replace(/\.git$/i, '').replace(/\/$/, '');
    }
  }
  try {
    const url = new URL(value);
    url.username = '';
    url.password = '';
    url.search = '';
    url.hash = '';
    return `${url.protocol.toLowerCase()}//${url.host.toLowerCase()}${url.pathname}`.replace(/\.git$/i, '').replace(/\/$/, '');
  } catch { return undefined; }
}
/** Resolve from this checkout only: never inherit a host-wide GH_REPO. */
function remoteRepositoryIdentity(repo: string, runner: GateRemoteRunner): string | undefined {
  const read = (cwd: string, key: string) => {
    const r = runner.local('git', ['config', '--get', key], cwd);
    return r.rc === 0 ? r.stdout.trim() : '';
  };
  const origin = read(repo, 'remote.origin.url');
  const direct = normalizeRepositoryIdentity(origin);
  if (githubRepository(direct)) return direct;
  const upstream = normalizeRepositoryIdentity(read(repo, 'remote.upstream.url'));
  if (githubRepository(upstream)) return upstream;
  // A submitter may itself be a mirror checkout. Read that mirror's recorded origin,
  // bounded to one hop; do not follow arbitrary URL transports or a global singleton.
  if (origin && (isAbsolute(origin) || origin.startsWith('.'))) {
    const recorded = normalizeRepositoryIdentity(read(resolve(repo, origin), 'remote.origin.url'));
    if (githubRepository(recorded)) return recorded;
  }
  return direct;
}

function githubRepository(identity?: string): string | undefined {
  if (!identity) return undefined;
  try {
    const url = new URL(identity.includes('://') ? identity : `https://${identity}`);
    const slug = url.pathname.slice(1);
    return url.hostname === 'github.com' && /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(slug) ? slug : undefined;
  } catch { return undefined; }
}
const INFRA = '__GATE_REMOTE_INFRA=';
const RC = '__GATE_REMOTE_RC=';
export const PUSH_TIMEOUT_MS = 10 * 60_000;

export type RemoteRunOutcome =
  | { kind: 'ran'; rc: number; stdout: Buffer; stderr: Buffer; commit: string; host: string; ms: number }
  | { kind: 'busy'; occupied?: number; load1?: number | null; rc?: number }
  | { kind: 'infra'; reason: string; stage?: string; rc?: number | null; stderr?: string };

export interface RemoteRunOptions {
  repo: string;
  host: string;
  mirror: string;
  /** GitHub-reading jobs fail before dispatch if their canonical identity is missing. */
  requireRepositoryIdentity?: boolean;
  /** Exact local commit to run instead of HEAD; permits a dirty worktree. */
  commit?: string;
  /** argv run from the remote checkout root, e.g. ['bun', 'bin/elanous.mjs', 'self', 'gate', ...]; a function receives
   *  `sha(ref)` for each of `refs` so the remote command names the exact commit, not a ref the host may not have. */
  argv: RemoteArgv;
  hostCap?: number;
  /** Host-side slot lock directory (default SLOT_DIR) — tests point it at a scratch dir. */
  slotDir?: string;
  /** Extra local refs whose commits must exist remotely (e.g. a --base ref). Resolved to shas. */
  refs?: string[];
  /** Pin the comparison commit recorded by a queued job. */
  mainCommit?: string;
  installPwa?: boolean;
  /** E4-SCENE-DESKTOP-DEPS: repo-relative packages a scene declares on its pack row (`packages:`) — installed after the root
   *  deps, scripts off · a failure is the INFRA stage bun-install-scene-package. Absent / empty = nothing extra. */
  installPackages?: readonly string[];
  /** An exclusive slot checkout path allows the opt-in TypeScript graph cache to survive scratch runs. */
  stableCheckout?: boolean;
  timeoutMs?: number;
  /** Files the remote run needs from this machine (e.g. the private export redaction table): sent over ssh stdin, written
   *  mode 600 inside the scratch directory, exposed to the tool via `env`, removed with it. Never on argv. */
  payloadFiles?: PayloadFile[];
  /** REMOTE-RUN-HAS-ITS-BOX: absent = the memory box of every other check (land-checks-remote.yaml slots) · null = none, for a gate
   *  that spreads its own shards over the server's free memory. */
  box?: CheckBox | null;
}

export interface PayloadFile { env: string; content: string }
export type RemoteArgv = string[] | ((sha: (ref: string) => string) => string[]);

/** Build the remote shell script (exported for tests). Every setup failure ends in an INFRA marker, the tool's rc in an RC marker. */
export function remoteScript(input: { mirror: string; commit: string; fetchShas: string[]; mainSha?: string; argv: string[]; installPwa: boolean; installPackages?: readonly string[]; stableCheckout?: boolean; payloadFiles?: PayloadFile[]; repositoryIdentity?: string; hostCap?: number; slotDir?: string; runLimitSeconds?: number; box?: CheckBox | null }): string {
  const mirror = input.mirror.startsWith('~/') ? `"$HOME"/${quote(input.mirror.slice(2))}` : quote(input.mirror);
  const fetches = input.fetchShas.map((sha) => `refs/elanous/gate/${sha}:refs/elanous/gate/${sha}`).join(' ');
  const payloads = (input.payloadFiles ?? []).filter((file) => /^[A-Z_][A-Z0-9_]*$/.test(file.env));
  const payloadLines = payloads.flatMap((file, i) => {
    const delimiter = `__GATE_REMOTE_PAYLOAD_${i}__`;
    if (file.content.split('\n').includes(delimiter)) throw new Error('payload contains its delimiter');
    return [`cat > "$W/payload-${i}" <<'${delimiter}' || infra payload`, file.content.replace(/\n$/, ''), delimiter];
  });
  const payloadEnv = payloads.map((file, i) => `${file.env}="$W/payload-${i}" `).join('');
  const ghRepo = githubRepository(input.repositoryIdentity);
  const ghRepoEnv = ghRepo ? `GH_REPO=${quote(ghRepo)} ` : '';
  const repositoryIdentityEnv = input.repositoryIdentity ? `ELANOUS_GATE_REPOSITORY_IDENTITY=${quote(input.repositoryIdentity)} ` : '';
  const BOX = '__GATE_REMOTE_BOX__';
  if (input.box?.program.split('\n').includes(BOX)) throw new Error('memory box contains its delimiter');
  // One brace group: sh parses the whole script off stdin before running anything, so no child can swallow the rest of it.
  // The work itself is written to "$W/run.sh" and runs under a host slot lock.
  const RUN = '__GATE_REMOTE_RUN__';
  const work = [
    `infra() { echo "${INFRA}$1" >&2; exit 97; }`,
    ': > "$W/started"',
    ...(input.stableCheckout ? [
      'T="$HOME/.cache/elanous/gate-remote/slot$GATE_REMOTE_SLOT/checkout"',
      'mkdir -p "$(dirname "$T")" || infra stable-dir',
      'if [ -d "$T/.git" ]; then',
      `  git -C "$T" remote set-url origin ${mirror} >>"$W/setup.log" 2>&1 || infra stable-origin`,
      'else',
      '  rm -rf "$T" || infra stable-remove',
      `  git clone -q --shared --no-checkout ${mirror} "$T" >"$W/setup.log" 2>&1 || infra clone`,
      'fi',
      'rm -rf "$T/apps/pwa/.next" || infra pwa-build-clean',
      'rm -f "$T/apps/pwa/"*.tsbuildinfo || infra pwa-buildinfo-clean',
      'ELANOUS_TSC_CACHE_DIR="$HOME/.cache/elanous/gate-remote/slot$GATE_REMOTE_SLOT/cache"; export ELANOUS_TSC_CACHE_DIR',
    ] : [
      'T="$W/t"',
      `git clone -q --shared --no-checkout ${mirror} "$T" >"$W/setup.log" 2>&1 || infra clone`,
    ]),
    'cd "$T" || infra cd',
    // Shared clones can retain refs to objects pruned from their alternate mirror. Remove only
    // missing-object refs, in one transaction, while the slot lock excludes other gate runs.
    ...(input.stableCheckout ? [
      // CHECK-REMOTE-HOST-VIA-PLACEMENT ④ (12-21 msb1 «remote-fetch»): a worktree someone added off this slot checkout and then
      // deleted leaves .git/worktrees/<name>/HEAD at an object the mirror pruned — every fetch then dies «bad object worktrees/…/HEAD».
      // Prune stale worktree entries first (only entries whose directory is gone · never a live one).
      'git worktree prune >>"$W/setup.log" 2>&1 || infra slot-worktree-prune',
      'git for-each-ref --format="%(objectname) %(refname)" > "$W/slot-refs" || infra slot-refs',
      'cut -d " " -f 1 "$W/slot-refs" > "$W/slot-oids" || infra slot-refs',
      'git cat-file --batch-check="%(objectname) %(objecttype)" < "$W/slot-oids" > "$W/slot-objects" || infra slot-objects',
      `paste "$W/slot-refs" "$W/slot-objects" > "$W/slot-pairs" || infra slot-refs`,
      `awk '$4 == "missing" { print "delete " $2 " " $1 }' "$W/slot-pairs" > "$W/slot-deletes" || infra slot-refs`,
      'git update-ref --stdin < "$W/slot-deletes" >>"$W/setup.log" 2>&1 || infra slot-prune',
    ] : []),
    // An unreachable detached HEAD also poisons fetch negotiation. Point HEAD at an
    // unborn, per-run ref; no branch is changed, and a later run can repeat this after interruption.
    ...(input.stableCheckout ? ['git symbolic-ref HEAD "refs/elanous/gate-bootstrap/$$" >>"$W/setup.log" 2>&1 || infra stable-head'] : []),
    `git fetch -q origin ${fetches} >>"$W/setup.log" 2>&1 || infra fetch`,
    ...(input.stableCheckout ? [
      // Detach directly: checkout cannot read the old tree when its HEAD was pruned.
      `git update-ref --no-deref HEAD ${input.commit} >>"$W/setup.log" 2>&1 || infra stable-head`,
      'git -C "$T" reset --hard -q >>"$W/setup.log" 2>&1 || infra stable-reset',
      'git -C "$T" clean -ffd -q >>"$W/setup.log" 2>&1 || infra stable-clean',
    ] : [`git checkout -q --detach ${input.commit} >>"$W/setup.log" 2>&1 || infra checkout`]),
    ...(input.mainSha ? [`git update-ref refs/remotes/origin/main ${input.mainSha} || infra origin-main`] : []),
    'bun install >>"$W/setup.log" 2>&1 || infra bun-install',
    ...(input.installPwa ? ['(cd apps/pwa && bun install) >>"$W/setup.log" 2>&1 || infra bun-install-pwa'] : []),
    ...(input.installPackages ?? []).map(scenePackageInstallLine),
    // A scratch universe: the remote run never touches the host's operational ~/.elanous state.
    'mkdir -p "$W/state" || infra scratch',
    // The box asks the server's own memory book, so the scratch universe is set inside it.
    `${input.box ? `sh "$W/box" ${input.box.args.map(quote).join(' ')} env ` : ''}${payloadEnv}${ghRepoEnv}${repositoryIdentityEnv}ELANOUS_STATE_DIR="$W/state" ELANOUS_GATE_REMOTE_CHILD=1 ${input.argv.map(quote).join(' ')} </dev/null`,
    // The marker always starts on its own line, whatever the tool's stderr ended with; the parser strips that newline.
    `rc=$?; printf '\\n%s%s\\n' '${RC}' "$rc" >&2; printf '%s\\n' "$rc" > "$W/result-rc" 2>/dev/null || :`,
    'exit 0',
  ];
  // Any argument line equal to the delimiter would end run.sh early and run the rest outside the slot lock.
  if (work.join('\n').split('\n').includes(RUN)) throw new Error('run script contains its delimiter');
  return [
    '{',
    'umask 077',
    'PATH="$HOME/.bun/bin:/opt/homebrew/bin:$PATH"; export PATH',
    `infra() { echo "${INFRA}$1" >&2; exit 97; }`,
    // The checkout is about 100,000 files: one process per server deletes, and this run ends without waiting for it.
    readFileSync(join(import.meta.dir, '../../scripts/land/discard.sh'), 'utf8'),
    // `/tmp` is a 20 GiB tmpfs on WSL. One baseline checkout can exhaust it before any shard starts.
    // Keep the entire child temp tree on the host disk; a low-space host yields infra fallback.
    'TMPDIR=/var/tmp; export TMPDIR',
    'free_kib=$(df -Pk "$TMPDIR" 2>/dev/null | awk \'NR==2 {print $4}\')',
    'case "$free_kib" in ""|*[!0-9]*) infra disk-unmeasured;; esac',
    'if [ "$free_kib" -lt 8388608 ]; then infra "disk-low:${free_kib}KiB"; fi',
    'W=$(mktemp -d /var/tmp/elanous-gate-remote-XXXXXXXX) || infra mktemp',
    'export W',
    // The commits this check was given, beside the checkout: when the caller dies, the cleaner (src/kit/reap/test-folders.ts)
    // knows from them that the checkout holds nothing of its own.
    `printf '%s\\n' ${input.fetchShas.map(quote).join(' ')} > "$W/commits" || infra commit-record`,
    'RECEIPT_DIR="$HOME/.cache/elanous/gate-remote-receipts"',
    'write_receipt() { rc=$1; mkdir -p "$RECEIPT_DIR" 2>/dev/null || return 0; receipt="$RECEIPT_DIR/$(basename -- "$W").json"; tmp="$receipt.$$"; printf \'{"folder":"%s","exit":%s,"finishedAt":"%s"}\\n\' "$(basename -- "$W")" "$rc" "$(date -u +%Y-%m-%dT%H:%M:%SZ 2>/dev/null || printf unknown)" > "$tmp" 2>/dev/null && mv -f -- "$tmp" "$receipt" 2>/dev/null || rm -f -- "$tmp" 2>/dev/null || :; }',
    'ELANOUS_MODULE_ROOT=$(dirname "$(readlink -f "$(command -v eln)")")/../current/node_modules/elanous; export ELANOUS_MODULE_ROOT',
    'log_cleanup_failure() { ELANOUS_STATE_DIR="$HOME/.elanous" ELANOUS_MODULE_ROOT="$ELANOUS_MODULE_ROOT" bun -e \'const root=process.env.ELANOUS_MODULE_ROOT; const {debug}=await import(`${root}/src/debug/log.ts`); debug.log("git-fs.worktree", "dependency-scratch.cleanup-failed", {target:"gate-remote", reason:"scratch-cleanup-failed"}, {level:"warn"});\' >/dev/null 2>&1 || :; }',
    // `cd -P … && pwd -P`, not `realpath -e`: BSD realpath (macOS gate hosts) has no -e, so the scratch was never removed.
    'cleanup() { status=$?; trap - EXIT; result_rc=$(cat "$W/result-rc" 2>/dev/null || printf "%s" "$status"); write_receipt "$result_rc"; cd "$HOME" || :; parent=$(cd -P -- /var/tmp 2>/dev/null && pwd -P) || parent=; target=$(cd -P -- "$W" 2>/dev/null && pwd -P) || target=; if [ -n "$parent" ] && [ -n "$target" ] && [ -d "$W" ] && [ ! -L "$W" ] && [ "$(dirname "$target")" = "$parent" ] && [ "$(basename "$target")" = "$(basename "$W")" ]; then discard "$target"; [ ! -e "$target" ] || log_cleanup_failure; else [ -e "$W" ] && log_cleanup_failure || :; fi; exit "$status"; }; trap cleanup EXIT',
    'command -v perl >/dev/null 2>&1 && command -v ps >/dev/null 2>&1 || infra supervisor-tool',
    'GATE_REMOTE_SSH_SHELL=$$; export GATE_REMOTE_SSH_SHELL',
    ...payloadLines,
    ...(input.box ? [`cat > "$W/box" <<'${BOX}' || infra box`, input.box.program.replace(/\n$/, ''), BOX] : []),
    `cat > "$W/run.sh" <<'${RUN}' || infra run-script`,
    ...work,
    RUN,
    'cat > "$W/supervise.sh" <<\'__GATE_REMOTE_SUPERVISE__\' || infra supervise-script',
    remoteSupervisorScript(input.runLimitSeconds),
    '__GATE_REMOTE_SUPERVISE__',
    ...hostSlotScriptWithSlot(input.hostCap ?? GATE_REMOTE_DEFAULTS.hostCap, input.slotDir ?? SLOT_DIR, ['flock', 'lockf'], !!input.stableCheckout, true),
    '}',
    '',
  ].join('\n');
}

function revParse(runner: GateRemoteRunner, repo: string, ref: string): string | undefined {
  const r = runner.local('git', ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], repo);
  const sha = r.stdout.trim();
  return r.rc === 0 && shaPattern.test(sha) ? sha : undefined;
}

const GATE_PUSH_ENV = (): NodeJS.ProcessEnv => ({ ...process.env, GIT_SSH_COMMAND: 'ssh -o BatchMode=yes -o ConnectTimeout=10', GIT_TERMINAL_PROMPT: '0' });
const REF_EXISTS = /reference already exists/u;
const SHALLOW_REFUSED = /shallow update not allowed/u;
/** GATE-PUSH-REF-IDEMPOTENT (12-06): push the gate refs to the host mirror. Gate refs are content-addressed
 *  (refs/elanous/gate/<sha> → <sha>), so «reference already exists» from a concurrent push of the same sha is success once
 *  ls-remote shows every ref naming its own sha; a ref naming another sha stays a failure. A shallow mirror («shallow update
 *  not allowed») is unshallowed once on the host and the push retried exactly once. Returns the push's own result shape. */
type GatePushOperation = { kind: 'local'; args: string[]; cwd: string; env: NodeJS.ProcessEnv } | { kind: 'ssh'; host: string; script: string };
type GatePushParams = { repo: string; host: string; mirror: string; pushTarget: string; shas: readonly string[] };
function* gateRefPush(p: { repo: string; host: string; mirror: string; pushTarget: string; shas: readonly string[] }): Generator<GatePushOperation, ExecResult, ExecResult> {
  const refs = p.shas.map((sha) => `${sha}:refs/elanous/gate/${sha}`);
  const push = (): GatePushOperation => ({ kind: 'local', args: ['push', '--quiet', p.pushTarget, ...refs], cwd: p.repo, env: { ...GATE_PUSH_ENV(), ELANOUS_HQ_GATE_TARGET: p.pushTarget } });
  const alreadyThere = function* (r: ExecResult): Generator<GatePushOperation, boolean, ExecResult> {
    if (r.rc === 0 || !REF_EXISTS.test(r.stderr)) return false;
    const ls = yield { kind: 'local', args: ['ls-remote', p.pushTarget, ...p.shas.map((sha) => `refs/elanous/gate/${sha}`)], cwd: p.repo, env: GATE_PUSH_ENV() };
    if (ls.rc !== 0) return false;
    const have = new Map(ls.stdout.split('\n').map((l) => l.trim().split(/\s+/u)).filter((x) => x.length === 2).map(([sha, ref]) => [ref!, sha!] as const));
    return p.shas.every((sha) => have.get(`refs/elanous/gate/${sha}`) === sha);
  };
  let r = yield push();
  if (r.rc === 0) return r;
  if (yield* alreadyThere(r)) return { rc: 0, stdout: r.stdout, stderr: '' };
  if (!SHALLOW_REFUSED.test(r.stderr)) return r;
  const mirror = p.mirror.startsWith('~/') ? `"$HOME"/${quote(p.mirror.slice(2))}` : quote(p.mirror);
  const deepen = yield { kind: 'ssh', host: p.host, script: `git -C ${mirror} fetch --quiet --unshallow origin || git -C ${mirror} fetch --quiet --depth=2147483647 origin\n` };
  if (deepen.rc !== 0) return { ...r, stderr: `${r.stderr.trimEnd()}\nunshallow ${p.host}:${p.mirror} failed rc=${deepen.rc}` };
  r = yield push();
  if (r.rc === 0 || (yield* alreadyThere(r))) return { rc: 0, stdout: r.stdout, stderr: '' };
  return r;
}

export function pushGateRefs(runner: GateRemoteRunner, p: GatePushParams): ExecResult {
  const steps = gateRefPush(p);
  let step = steps.next();
  while (!step.done) {
    const op = step.value;
    const result = op.kind === 'local' ? runner.local('git', op.args, op.cwd, { timeoutMs: PUSH_TIMEOUT_MS, env: op.env })
      : runner.ssh(op.host, op.script, PUSH_TIMEOUT_MS);
    step = steps.next({ ...result, stdout: String(result.stdout), stderr: String(result.stderr) });
  }
  return step.value;
}

/** The same gate ref delivery, driven by an asynchronous and deadline-aware transport. */
export async function pushGateRefsAsync(runner: {
  local(cmd: string, args: string[], cwd: string, options: { env: NodeJS.ProcessEnv }): Promise<ExecResult>;
  ssh(host: string, script: string): Promise<SshResult>;
}, p: GatePushParams): Promise<ExecResult> {
  const steps = gateRefPush(p);
  let step = steps.next();
  while (!step.done) {
    const op = step.value;
    const result = op.kind === 'local' ? await runner.local('git', op.args, op.cwd, { env: op.env }) : await runner.ssh(op.host, op.script);
    step = steps.next({ ...result, stdout: String(result.stdout), stderr: String(result.stderr) });
  }
  return step.value;
}

/** HQ-GIT-FETCH-OFFLOAD ① (대표 12-09 00:3x): the gate host fetches the gate SHAs from the forge into its own mirror and writes
 *  the gate refs itself (graphs/policies/hq-git-offload.yaml mirror_seed). Returns the SHAs the HQ still has to push —
 *  HQ-only commits, or all of them when the seed is off / the ssh fails (the old path, never worse). */
export function seedGateRefsFromForge(runner: GateRemoteRunner, p: { host: string; mirror: string; shas: readonly string[] },
  policy: HqGitOffloadPolicy | null = loadHqGitOffloadPolicy()): string[] {
  const all = [...p.shas];
  const seed = policy?.mirror_seed;
  if (!seed?.enabled || !seed.forge_url || !all.length || !runner.seed) return all;
  let script: string;
  try { script = mirrorSeedScript({ mirror: p.mirror, shas: all, forgeUrl: seed.forge_url }); } catch { return all; }
  const started = Date.now();
  const r = runner.seed(p.host, script, seed.fetch_timeout_ms);
  const seeded = r.rc === 0 ? parseSeeded(String(r.stdout)) : new Set<string>();
  const rest = all.filter((sha) => !seeded.has(sha));
  debug.log('hq-git-offload', rest.length ? 'seed.push-rest' : 'seed.forge', { host: p.host, seeded: seeded.size, rest: rest.length, rc: r.rc, ms: Date.now() - started });
  return rest;
}

export function runOnRemote(opts: RemoteRunOptions, runner: GateRemoteRunner = realGateRemoteRunner): RemoteRunOutcome {
  const prepared = prepareRemoteRun(opts, runner);
  if (prepared.kind !== 'prepared') return prepared;
  const run = runner.ssh(opts.host, prepared.script, prepared.sshTimeoutMs);
  return decodeRemoteRun(run, prepared.commit, opts.host, Date.now() - prepared.started);
}

export function prepareRemoteRun(opts: RemoteRunOptions, runner: GateRemoteRunner, detached = false):
    Extract<RemoteRunOutcome, { kind: 'infra' }> | { kind: 'prepared'; script: string; commit: string; sshTimeoutMs: number; started: number } {
  const started = Date.now();
  let commit: string;
  if (opts.commit !== undefined) {
    if (!shaPattern.test(opts.commit)) return { kind: 'infra', reason: 'invalid-commit' };
    const object = runner.local('git', ['cat-file', '-t', opts.commit], opts.repo);
    if (object.rc !== 0 || object.stdout.trim() !== 'commit') return { kind: 'infra', reason: 'commit-missing' };
    commit = opts.commit;
  } else {
    const status = runner.local('git', ['status', '--porcelain'], opts.repo);
    if (status.rc !== 0) return { kind: 'infra', reason: 'git-status-failed' };
    // A remote checkout can only reproduce a commit — uncommitted or untracked files would silently not be measured.
    if (status.stdout.trim()) return { kind: 'infra', reason: 'dirty-tree' };
    const head = revParse(runner, opts.repo, 'HEAD');
    if (!head) return { kind: 'infra', reason: 'head-unresolved' };
    commit = head;
  }
  // Every check measures against merge-base(origin/main); without the local one the host would fall back to its mirror's
  // (possibly stale) branch — not the same measurement.
  if (opts.mainCommit !== undefined && !shaPattern.test(opts.mainCommit)) return { kind: 'infra', reason: 'invalid-main' };
  const mainSha = revParse(runner, opts.repo, opts.mainCommit ?? 'origin/main');
  if (!mainSha) return { kind: 'infra', reason: 'origin-main-unresolved' };
  const resolved = new Map<string, string>();
  for (const ref of opts.refs ?? []) {
    const sha = revParse(runner, opts.repo, ref);
    if (!sha) return { kind: 'infra', reason: `ref-unresolved:${ref}` };
    resolved.set(ref, sha);
  }
  const extra = [...resolved.values()];
  const repositoryIdentity = remoteRepositoryIdentity(opts.repo, runner);
  if (opts.requireRepositoryIdentity && !githubRepository(repositoryIdentity))
    return { kind: 'infra', reason: 'repository-identity-missing', stage: 'prepare' };
  let argv: string[];
  try {
    argv = typeof opts.argv === 'function' ? opts.argv((ref) => {
      const sha = resolved.get(ref);
      if (!sha) throw new Error(`ref not declared: ${ref}`);
      return sha;
    }) : opts.argv;
  } catch (error) { return { kind: 'infra', reason: `argv: ${error instanceof Error ? error.message : String(error)}` }; }
  const shas = [...new Set([commit, mainSha, ...extra])];
  const pushTarget = `${opts.host}:${opts.mirror.startsWith('~/') ? opts.mirror.slice(2) : opts.mirror}`;
  // HQ-GIT-FETCH-OFFLOAD ①: the host fetches what the forge has into its own mirror first; the HQ packs only the rest.
  const rest = seedGateRefsFromForge(runner, { host: opts.host, mirror: opts.mirror, shas });
  // Non-interactive and time-bounded: a stuck connection or auth prompt must end without hanging.
  const push: ExecResult = rest.length ? pushGateRefs(runner, { repo: opts.repo, host: opts.host, mirror: opts.mirror, pushTarget, shas: rest }) : { rc: 0, stdout: '', stderr: '' };
  if (push.rc !== 0 || push.error) return { kind: 'infra', stage: 'push', rc: push.rc, stderr: push.stderr || push.error || '', reason: `push-failed rc=${push.rc}: ${(push.stderr || push.error || '').trim().split('\n').slice(-2).join(' | ')}` };
  const sshTimeoutMs = opts.timeoutMs ?? 120 * 60_000;
  const script = remoteScript({ mirror: opts.mirror, commit, fetchShas: shas, mainSha, argv, installPwa: opts.installPwa ?? false, ...(opts.installPackages?.length ? { installPackages: opts.installPackages } : {}), stableCheckout: opts.stableCheckout, payloadFiles: opts.payloadFiles, repositoryIdentity, box: detached ? null : opts.box === undefined ? checkBox(loadLandChecksPolicy().slots) : opts.box, hostCap: opts.hostCap, slotDir: opts.slotDir,
    runLimitSeconds: Math.min(REMOTE_RUN_LIMIT_SECONDS, Math.max(1, Math.floor((detached ? sshTimeoutMs : sshTimeoutMs - 30_000) / 1000))) });
  return { kind: 'prepared', script, commit, sshTimeoutMs, started };
}

export function decodeRemoteRun(run: SshResult, commit: string, host: string, ms: number): RemoteRunOutcome {
  // The script prints "\n<marker><rc>\n": everything before that leading newline is the tool's own stderr, byte for byte.
  const stdoutBytes = Buffer.from(run.stdout);
  const rawStderr = Buffer.from(run.stderr);
  // Transport heartbeats may arrive after the RC marker when a short run races the supervisor's final poll.
  // Strip only complete, run-scoped heartbeat lines as bytes so arbitrary tool stderr stays byte-identical.
  const heartbeatLine = /\n__GATE_REMOTE_HEARTBEAT=\/var\/tmp\/elanous-gate-remote-[A-Za-z0-9]+\n/g;
  const heartbeatRanges = [...rawStderr.toString('latin1').matchAll(heartbeatLine)].map((match) => [match.index!, match.index! + match[0].length] as const);
  let previous = 0;
  const kept: Buffer[] = [];
  for (const [from, to] of heartbeatRanges) { kept.push(rawStderr.subarray(previous, from)); previous = to; }
  kept.push(rawStderr.subarray(previous));
  const stderrBytes = Buffer.concat(kept);
  const stderrText = stderrBytes.toString('utf8');
  // CHECK-MEMORY-BOX: a check that went over its memory measured nothing, even when a verdict was already printed.
  const over = overMemory(stderrText);
  if (over && run.rc === 125) return { kind: 'infra', stage: 'memory', rc: run.rc, stderr: stderrText, reason: over };
  const marker = stderrBytes.lastIndexOf(Buffer.from(`\n${RC}`));
  // Busy (98) and setup failure (97) are the script's own exits, each with its marker as the last stderr line. A completed
  // run exits 0 after the rc marker, and its stderr belongs to the tool — never scanned for markers.
  if (!(run.rc === 0 && marker >= 0)) {
    const last = stderrText.trimEnd().split('\n').at(-1) ?? '';
    if (run.rc === 98) {
      const busy = /^__GATE_REMOTE_BUSY(?:=(\d+))?(?:;load1=(unknown|\d+(?:\.\d+)?|))?$/.exec(last);
      if (busy) return { kind: 'busy', rc: run.rc,
        ...(busy[1] !== undefined ? { occupied: Number(busy[1]) } : {}),
        ...(busy[2] !== undefined ? { load1: busy[2] === '' || busy[2] === 'unknown' ? null : Number(busy[2]) } : {}) };
    }
    if (run.rc === 97 && last.startsWith(INFRA)) return { kind: 'infra', stage: last.slice(INFRA.length).trim(), rc: run.rc, stderr: stderrText, reason: `remote-${last.slice(INFRA.length).trim()}` };
  }
  // No marker, or ssh did not end cleanly after it (the script always exits 0 once the marker is written): output may be cut.
  if (marker < 0) return { kind: 'infra', stage: 'ssh', rc: run.rc, stderr: stderrText, reason: `ssh rc=${run.rc}${run.error ? ` ${run.error}` : ''}: ${stderrText.trim().split('\n').slice(-2).join(' | ')}` };
  if (run.rc !== 0 || run.error) return { kind: 'infra', stage: 'ssh-incomplete', rc: run.rc, stderr: stderrText, reason: `ssh-incomplete rc=${run.rc}${run.error ? ` ${run.error}` : ''}` };
  // The marker is the last thing the script writes: exactly "\n<marker><digits>\n". Anything else (empty, cut) is infra.
  const tail = /^\n__GATE_REMOTE_RC=(\d{1,3})\n$/.exec(stderrBytes.subarray(marker).toString('utf8'));
  const rc = tail ? Number(tail[1]) : NaN;
  if (!(rc >= 0 && rc <= 255)) return { kind: 'infra', stage: 'rc-unparsed', rc: run.rc, stderr: stderrText, reason: 'rc-unparsed' };
  if (over && rc === 125) return { kind: 'infra', stage: 'memory', rc, stderr: stderrText, reason: over }; // the box inside the run
  if (stepWasKilled({ exit: rc })) return { kind: 'infra', stage: 'killed', rc, stderr: stderrText, reason: `remote-killed (exit ${rc})` };
  // The tool's stderr is exactly what came before the marker line.
  return { kind: 'ran', rc, stdout: stdoutBytes, stderr: stderrBytes.subarray(0, marker), commit, host, ms };
}

/** An absolute argument outside the repo names a file the remote checkout does not have — such a run is not reproducible. */
export function outsideRepoArgs(args: readonly string[], repo: string): string[] {
  // The tool resolves file arguments against the repository root; anything that lands outside it (absolute or ../) is not
  // in the remote checkout.
  return args.filter((arg) => {
    if (arg.startsWith('-')) return false;
    const rel = relative(repo, resolve(repo, arg));
    return rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel);
  });
}

/** File arguments the remote checkout cannot reproduce: outside the repo (by string or after symlinks resolve), or not
 *  tracked at HEAD (ignored/untracked files are not in the pushed commit). `tracked` defaults to `git ls-files`. */
export function unreproducibleArgs(paths: readonly string[], repo: string, tracked: (path: string) => boolean = (path) =>
  spawnSync('git', ['ls-files', '--error-unmatch', '--', path], { cwd: repo, stdio: 'ignore', maxBuffer: 1024 * 1024 }).status === 0): string[] {
  let realRepo = repo;
  try { realRepo = realpathSync(repo); } catch { /* keep as given */ }
  return paths.filter((arg) => {
    if (outsideRepoArgs([arg], repo).length) return true;
    const abs = resolve(repo, arg);
    if (!tracked(relative(repo, abs))) return true;
    // Conservative: any symlink on the way (the file itself or a directory above it, inside the repo) means local —
    // a link's target may be untracked, outside, looped or dangling, and none of that is worth reproducing remotely.
    const parts = relative(repo, abs).split(sep);
    let walk = realRepo;
    for (const part of parts) {
      walk = join(walk, part);
      try { if (lstatSync(walk).isSymbolicLink()) return true; } catch { return false; } // missing locally: tracked() already answered
    }
    return false;
  });
}

/** Rewrite absolute paths under the repo to repo-relative so they mean the same file in the remote checkout. */
export function relativizeArgs(args: readonly string[], repo: string): string[] {
  return args.map((arg) => {
    if (!isAbsolute(arg)) return arg;
    const rel = relative(repo, arg);
    return rel && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel) ? rel : arg;
  });
}

/** For a JSON object stdout: add `host` and `remote: true` by splicing them in before the closing brace — every other byte
 *  of the tool's output (spacing, escapes, key order, trailing newline) is kept. Anything else passes through unchanged. */
export function annotateJsonStdout(stdout: string, host: string): string {
  const trimmed = stdout.trim();
  if (!trimmed.startsWith('{')) return stdout;
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return stdout;
  } catch { return stdout; }
  const close = stdout.lastIndexOf('}');
  const empty = Object.keys(JSON.parse(trimmed) as object).length === 0;
  return `${stdout.slice(0, close)}${empty ? '' : ','}"host":${JSON.stringify(host)},"remote":true${stdout.slice(close)}`;
}

export interface DispatchOptions {
  tool: GateRemoteTool;
  repo: string;
  flags: Pick<GateRemoteFlags, 'remote' | 'local'>;
  /** argv for the remote run (the tool re-invoked with `--local` so it never recurses). */
  remoteArgv: RemoteArgv;
  refs?: string[];
  /** Exact commit to run remotely instead of the repo's HEAD (RELEASE-DAILY-LIGHT-RC ① — light-rc measures origin/main,
   *  not the seat tree it was started from). */
  commit?: string;
  installPwa?: boolean;
  payloadFiles?: PayloadFile[];
  json?: boolean;
  /** Set when this invocation cannot be reproduced remotely (e.g. self gate without --base): automatic placement
   *  falls back with this reason; an explicit self gate --remote reports an unmeasured check instead. */
  localOnlyReason?: string;
  /** Explicit or caller-required remote measurement must never become a local fallback. */
  explicitRemoteOnly?: boolean;
  /** CHECK-REMOTE-HOST-VIA-PLACEMENT: ordered remote candidates from the placement door — a failed attempt moves to the next one. */
  candidates?: () => string[];
  /** CHECK-REMOTE-HOST-VIA-PLACEMENT: after every candidate failed, end unmeasured (rc 1) — never run locally (HQ shells). */
  noLocalFallback?: boolean;
  /** Keep the remote checkout and TypeScript cache per host slot across repeated checks. */
  stableCheckout?: boolean;
  /** Self gate CLI only: name the host for both automatic and explicit remote execution. */
  reportRemoteHost?: boolean;
  /** Release gate host reservations shared by every heavy remote check. */
  reservationRoot?: string;
  /** Explicit reservation alternatives override placement. */
  reservationAltHosts?: string[];
  /** Self gate only: bounded wait for the reservation release, in seconds (default: `settings.slotWaitSeconds`). */
  reservationWaitSeconds?: number;
  runLocal: () => number | Promise<number>;
  /** Called once with the final remote outcome (never on a local decision), before its output passes through or the
   *  local fallback runs — e.g. `self gate --artifact-dir` fetches (ran) or removes (infra) the host-side artifact dir.
   *  A throw is logged and swallowed: the hook never changes the check's rc. */
  onRemoteOutcome?: (outcome: RemoteRunOutcome, host: string, runner: GateRemoteRunner) => void;
}

export interface DispatchDeps {
  runner?: GateRemoteRunner;
  settings?: GateRemoteSettings;
  load1?: number;
  env?: NodeJS.ProcessEnv;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  /** Test seam for gate.remote events; production defaults to the structured debug log. */
  log?: (event: string, data: Record<string, unknown>) => void;
  /** Read-only host-resource probe; production reads Pod pool ledgers, tests inject the same measured snapshot. */
  readHostResources?: (host: string) => GateHostResourceReading;
  /** PREGATE-HOST-BALANCE seam — injected route (null = unmeasured). */
  routeHost?: () => string | null;
  /** ALLOCATION-BUDGET seam — meter the placement (who · purpose · host · duration) on the lease ledger; null = off. */
  allocMeter?: GateAllocMeter | null;
  write?: { out: (data: string | Uint8Array) => void; err: (data: string | Uint8Array) => void };
}

export function gateReservationAlternateHosts(reservedHost: string, explicit?: string[]): string[] {
  const candidates = explicit ?? placementRemoteHosts('pregate', 'reservation');
  const seen = new Set<string>([reservedHost]);
  const hosts: string[] = [];
  for (const candidate of candidates) {
    if (!candidate || seen.has(candidate) || !isValidGateHost(candidate)) continue;
    seen.add(candidate);
    hosts.push(candidate);
  }
  return hosts;
}

/** Reservation diagnostics stamp — ISO 시각 printed next to the claim owner (runId). Claims written before
 *  `reservedAt` existed fall back to the gate's own observation time. */
export function formatReservationStamp(ms: number): string {
  return new Date(ms).toISOString();
}

/** ALLOCATION-BUDGET — the remote check's host placement as a lease row (metering only: never blocks or reroutes). */
export interface GateAllocMeter { start(host: string, tool: string): string | null; end(id: string, ms: number | null): void }
function defaultAllocMeter(): GateAllocMeter {
  const a = require('../allocation/alloc.js') as typeof import('../allocation/alloc.js');
  return {
    start: (host, tool) => { const t = a.meterHost({ host: host.split('@').at(-1)!, consumer: 'pregate', purpose: 'gate', ref: tool, ttlMs: 90 * 60_000 }); return t.status === 'unrecorded' ? null : t.id; },
    end: (id, ms) => { a.release(id, ms !== null ? { cpuMin: Math.round((ms / 60_000) * 100) / 100 } : null); },
  };
}

type RemotePurpose = 'tsc' | 'pregate' | 'full-gate' | 'test-run' | 'hand-placement';

/** Policy and built-in rows can supplement a ledger host, never create a remote target. */
export function ledgerRemoteHosts(purpose: RemotePurpose): string[] {
  const { resourceFacts } = require('../kit/resource-facts/facts.js') as typeof import('../kit/resource-facts/facts.js');
  const { hostsFor } = require('../kit/resource-facts/route.js') as typeof import('../kit/resource-facts/route.js');
  const facts = resourceFacts({ fresh: true });
  const hosts = facts.hosts.filter(h => h.source === 'ledger' && !h.hq && isValidGateHost(h.host));
  return hostsFor(purpose, { facts: { ...facts, hosts } });
}

export function placementRemoteHosts(purpose: RemotePurpose, key: string): string[] {
  const hosts = ledgerRemoteHosts(purpose);
  if (!hosts.length) return [];
  try {
    const { gatePlacement } = require('../kit/gate-desk/placement.js') as typeof import('../kit/gate-desk/placement.js');
    const order = gatePlacement()({ kind: purpose, key, purpose, candidates: hosts.map(host => ({ host })) });
    return order.length ? [...order, ...hosts.filter(h => !order.includes(h))] : hosts;
  } catch { return hosts; }
}

async function loadSettings(): Promise<GateRemoteSettings> {
  try {
    const { getUserConfig } = await import('../user-config.js');
    return resolveGateRemoteSettings(getUserConfig().gateRemote);
  } catch { return resolveGateRemoteSettings(undefined); }
}

/** Decide local/remote, run, and return the tool's exit code. Self gate remote failures are never local measurements. */
export async function dispatchHeavyCheck(opts: DispatchOptions, deps: DispatchDeps = {}): Promise<number> {
  const settings = deps.settings ?? await loadSettings();
  const env = deps.env ?? process.env;
  const write = deps.write ?? { out: (d: string | Uint8Array) => process.stdout.write(d), err: (d: string | Uint8Array) => process.stderr.write(d) };
  const flags = opts.tool === 'self-gate' && !opts.flags.local ? { ...opts.flags, remote: opts.flags.remote ?? true } : opts.flags;
  const candidates = opts.candidates ?? settings.candidates ?? (() => deps.routeHost ? [deps.routeHost() ?? '']
    : placementRemoteHosts(opts.tool === 'ci-typecheck-changed' ? 'tsc' : 'pregate', opts.tool));
  const decision = decideGateDispatch({ flags, settings, candidates, load1: deps.load1 ?? loadavg()[0]!, env });
  if (decision.mode === 'unmeasured') {
    debug.log('gate.remote', 'remote-unmeasured', { tool: opts.tool, reason: decision.reason, stage: 'placement', rc: null });
    write.err(`[gate.remote] remote unmeasured (stage=placement) — ${decision.reason}\n`);
    return 1;
  }
  debug.log('gate.remote', 'decision', { tool: opts.tool, mode: decision.mode, host: decision.host, reason: decision.reason, load1: decision.load1 });
  if (decision.mode === 'local') {
    if (opts.tool === 'self-gate' && !opts.flags.local) {
      const host = typeof flags.remote === 'string' ? flags.remote : '<unplaced>';
      debug.log('gate.remote', 'remote-unmeasured', { tool: opts.tool, host, reason: decision.reason, stage: 'placement', rc: null });
      write.err(`[gate.remote] remote unmeasured on ${host} (stage=placement, rc=unknown) — ${decision.reason}\n`);
      return 1;
    }
    if (opts.explicitRemoteOnly && opts.flags.remote !== undefined && decision.reason !== 'flag-local') {
      write.err(`[gate.remote] remote unmeasured — ${decision.reason}\n`);
      return 1;
    }
    return opts.runLocal();
  }
  let host = decision.host!;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const now = deps.now ?? Date.now;
  const reservationRoot = opts.reservationRoot ?? (deps.runner ? undefined : gateHostReservationRoot());
  if (reservationRoot) {
    try { ensureGateHostReservationDirectory(reservationRoot); }
    catch (error) {
      const reason = `reservation directory initialization failed: ${String(error)}`;
      debug.log('gate.remote', 'host-reservation-unmeasured', { host, reason });
      write.err(`[gate.remote] remote unmeasured — ${reason}\n`);
      return 1;
    }
    type ReservationObservation = { status: 'free'; probeFailed: boolean; probeFailure?: string }
      | { status: 'reserved' | 'unknown'; reason: string; runId?: string; reservedAt?: number; podReservations?: number };
    const resourceStatus = (target: string) => {
      if (!deps.readHostResources && deps.runner) return null; // fake runners keep tests hermetic unless the producer is explicitly exercised
      return (deps.readHostResources ?? ((selected) => readGateHostResourcesForHost(selected, env)))(target.split('@').at(-1)!);
    };
    const inspect = (target: string): ReservationObservation => {
      const claim = inspectReleaseGateHost(reservationRoot, target);
      const resources = resourceStatus(target);
      if (!resources) return claim.status === 'free' ? { status: 'free', probeFailed: false } : claim;
      if (resources.status === 'unmeasurable') {
        // An unreadable claim ledger stays fail-closed; only a measured absence of a claim lets
        // the remote check proceed when the independent Pod resource probe fails.
        if (claim.status !== 'free') return claim;
        return { status: 'free', probeFailed: true, probeFailure: resources.reason.trim() || 'unspecified' };
      }
      if (!resources.empty) return { status: 'reserved' as const, reason: `Pod resource pool occupied (${resources.reservations} reservations)`, podReservations: resources.reservations };
      return claim.status === 'free' ? { status: 'free', probeFailed: false } : claim;
    };
    const warnProbeFailure = (target: string, reason: string) => {
      debug.log('gate.remote', 'host-reservation-probe-unavailable', { tool: opts.tool, host: target, reason, releaseClaim: 'none' });
      write.err(`[gate.remote] host reservation probe unavailable on ${target}: ${reason}; no active release claim — proceeding remotely\n`);
    };
    const reservationHost = host.split('@').at(-1)!;
    const first = inspect(reservationHost);
    if (first.status !== 'free') {
      // A reserved host is never a reason to run this check locally (반증: 예약 상태에서 --local 무거운 시험 금지).
      // Self gate first tries another remote host, then waits bounded for the release, then ends unmeasured with
      // the owner and the observation stamp.
      const observedAt = formatReservationStamp(now());
      const owner = first.runId || 'unknown';
      const podPoolReason = first.podReservations === undefined
        ? undefined : `Pod resource pool occupied (${first.podReservations} reservations) on ${reservationHost}`;
      // Owner (runId) plus 시각: the claim's own reservedAt when recorded, else the moment this gate observed it.
      const stamp = first.reservedAt !== undefined
        ? `reserved-at=${formatReservationStamp(first.reservedAt)}`
        : `observed-at=${observedAt}`;
      const alternates = opts.tool === 'self-gate'
        ? gateReservationAlternateHosts(reservationHost, opts.reservationAltHosts ?? settings.candidates?.()) : [];
      const alternate = alternates.find((candidate) => {
        const observation = inspect(candidate);
        if (observation.status !== 'free') return false;
        if (observation.probeFailed) {
          debug.log('gate.remote', 'host-reservation-probe-unavailable', { tool: opts.tool, host: candidate, reason: observation.probeFailure, releaseClaim: 'none', disposition: 'alternate-not-selected' });
          write.err(`[gate.remote] host reservation probe unavailable on ${candidate}: ${observation.probeFailure}; alternate not selected\n`);
          return false;
        }
        return true;
      });
      if (alternate) {
        const rerouted = host.includes('@') ? `${host.slice(0, host.lastIndexOf('@'))}@${alternate}` : alternate;
        debug.log('gate.remote', 'host-reserved-reroute', { tool: opts.tool, from: host, to: rerouted, ...(podPoolReason ? { reason: podPoolReason, podReservations: first.podReservations } : { owner, reason: first.reason }), reservedAt: first.reservedAt, observedAt });
        write.err(podPoolReason
          ? `[gate.remote] ${podPoolReason} — rerouting to ${rerouted}\n`
          : `[gate.remote] host-reserved: ${host} (${first.reason}) owner=${owner} ${stamp} — rerouting to ${rerouted}\n`);
        host = rerouted;
      } else {
        const waitSeconds = opts.tool === 'self-gate' ? opts.reservationWaitSeconds ?? settings.slotWaitSeconds : 0;
        const waitStart = now();
        const deadline = waitStart + Math.max(0, waitSeconds) * 1000;
        let latest = inspect(reservationHost);
        while (waitSeconds > 0 && latest.status !== 'free') {
          const left = deadline - now();
          if (left <= 0) break;
          write.err(`[gate.remote] waiting for host-reserved release on ${host} — owner=${owner} ${stamp} elapsed=${Math.floor(Math.max(0, now() - waitStart) / 1000)}s/${waitSeconds}s\n`);
          const before = now();
          await sleep(Math.min(15_000, left));
          if (now() <= before) break; // a frozen test clock must not spin past the bound
          latest = inspect(reservationHost);
        }
        const waitedMs = Math.max(0, now() - waitStart);
        if (latest.status === 'free') {
          if (latest.probeFailed) {
            warnProbeFailure(reservationHost, latest.probeFailure ?? 'unspecified');
          } else {
            debug.log('gate.remote', 'host-reserved-released', { tool: opts.tool, host, owner, waitedMs });
            write.err(`[gate.remote] host-reserved released on ${host} after ${Math.floor(waitedMs / 1000)}s — proceeding remotely\n`);
          }
        } else {
          const latestPodPoolReason = latest.podReservations === undefined
            ? undefined : `Pod resource pool occupied (${latest.podReservations} reservations) on ${reservationHost}`;
          const reason = latestPodPoolReason ?? `host-reserved: ${host} (${latest.reason})`;
          debug.log('gate.remote', 'host-reserved-unmeasured', { host, reason, ...(latestPodPoolReason ? { podReservations: latest.podReservations } : { owner }), reservedAt: latest.reservedAt ?? first.reservedAt, observedAt, waitedMs, alternates: alternates.length });
          write.err(opts.tool === 'self-gate'
            ? `[gate.remote] remote unmeasured on ${host} (stage=host-reserved, rc=unknown) — ${reason}${latestPodPoolReason ? '' : `; owner=${owner} ${stamp}`} waited=${Math.floor(waitedMs / 1000)}s\n`
            : `[gate.remote] remote unmeasured — ${reason}\n`);
          return 1;
        }
      }
    } else if (first.probeFailed) warnProbeFailure(reservationHost, first.probeFailure ?? 'unspecified');
  }
  const fallback = (reason: string, failure?: { stage?: string; rc?: number | null; stderr?: string }) => {
    const selfGateInfrastructureFailure = opts.tool === 'self-gate' && failure?.stage !== 'reproducibility';
    const { resourceFacts } = require('../kit/resource-facts/facts.js') as typeof import('../kit/resource-facts/facts.js');
    const { hqLocalHostName } = require('../hq/hq.js') as typeof import('../hq/hq.js');
    if (opts.noLocalFallback || resourceFacts().hosts.some(h => h.hq && h.host === hqLocalHostName()) || selfGateInfrastructureFailure || (opts.explicitRemoteOnly && opts.flags.remote !== undefined)) {
      debug.log('gate.remote', 'remote-unmeasured', { tool: opts.tool, host, reason, ...(opts.tool === 'self-gate' ? { stage: failure?.stage, rc: failure?.rc, stderr: failure?.stderr } : {}) });
      write.err(`[gate.remote] remote unmeasured on ${host}${opts.tool === 'self-gate' && failure?.stage ? ` (stage=${failure.stage}, rc=${failure.rc ?? 'unknown'})` : ''} — ${reason.replace(/\s+/g, ' ').trim()}\n`);
      if (opts.tool === 'self-gate' && failure?.stderr) write.err(failure.stderr.endsWith('\n') ? failure.stderr : `${failure.stderr}\n`);
      return 1;
    }
    debug.log('gate.remote', 'fallback', { tool: opts.tool, host, reason });
    write.err(`[gate.remote] fallback to local — ${reason}\n`);
    return opts.runLocal();
  };
  if (opts.localOnlyReason) return fallback(opts.localOnlyReason, { stage: 'reproducibility', rc: null });
  // CHECK-REMOTE-HOST-VIA-PLACEMENT (대표 12-21 «왜 msb1 만 쓰나 · 폴백은 다른 원격으로 · 돌리기 전에 부하 확인»): a caller that passes
  // `candidates` (the placement door's order — load · memory · slots · readiness lane · never the HQ) moves to the next candidate when a
  // remote attempt fails (fetch · ssh · busy past the slot wait); `noLocalFallback` ends unmeasured after the last one — never a local run.
  const tried: string[] = [];
  const short = (h: string) => h.split('@').at(-1)!;
  const nextHosts = (() => {
    if (!opts.candidates) return [] as string[];
    try { return opts.candidates().filter(h => isValidGateHost(h)); }
    catch (error) { debug.log('gate.remote', 'candidates-unavailable', { tool: opts.tool, error: String(error) }); return [] as string[]; }
  })();
  const attempt = async (): Promise<RemoteRunOutcome> => {
    const hostCap = gateRemoteHostCap(settings, host);
    const deadline = now() + settings.slotWaitSeconds * 1000;
    let waitStartedAt: number | undefined;
    const logWait = deps.log ?? ((event: string, data: Record<string, unknown>) => debug.log('gate.remote', event, data));
    let waitedForSlot = false;
    debug.log('gate.remote', 'dispatch', { tool: opts.tool, host, reason: decision.reason });
    const allocMeter = deps.allocMeter !== undefined ? deps.allocMeter : deps.runner ? null : (() => { try { return defaultAllocMeter(); } catch { return null; } })();
    const allocId = (() => { try { return allocMeter?.start(host, opts.tool) ?? null; } catch { return null; } })();
    let outcome: RemoteRunOutcome;
    for (;;) {
      try {
        outcome = runOnRemote({ repo: opts.repo, host, mirror: settings.mirror, argv: opts.remoteArgv, refs: opts.refs, ...(opts.commit !== undefined ? { commit: opts.commit } : {}), installPwa: opts.installPwa, payloadFiles: opts.payloadFiles, stableCheckout: opts.stableCheckout, box: null, hostCap }, deps.runner);
      } catch (error) {
        outcome = { kind: 'infra', reason: `exception: ${error instanceof Error ? error.message : String(error)}` };
      }
      if (outcome.kind !== 'busy') break;
      waitedForSlot = true;
      waitStartedAt ??= now();
      const waitData = {
        tool: opts.tool, host, reason: 'host-busy', load1: outcome.load1 ?? null, loadThreshold: settings.loadThreshold,
        occupied: outcome.occupied ?? null, cap: hostCap, elapsedMs: Math.max(0, now() - waitStartedAt),
      };
      logWait('wait-reason', waitData);
      write.err(`[gate.remote] waiting on ${host} — reason=host-busy load=${outcome.load1 ?? 'unknown'}/${settings.loadThreshold} slots=${outcome.occupied ?? 'unknown'}/${hostCap} elapsed=${Math.floor(waitData.elapsedMs / 1000)}s\n`);
      debug.log('gate.remote', 'host-busy', { tool: opts.tool, host, cap: hostCap, occupied: outcome.occupied ?? null });
      // Never start an attempt past the deadline: an expired self gate wait remains unmeasured.
      const left = deadline - now();
      if (left <= 0) break;
      await sleep(Math.min(15_000, left));
      if (now() >= deadline) break;
    }
    if (allocId) { try { allocMeter!.end(allocId, outcome.kind === 'ran' ? outcome.ms : null); } catch { /* metering never fails the check */ } }
    if (waitedForSlot) {
      const resolution = outcome.kind === 'ran' ? 'slot-open' : outcome.kind === 'busy' ? 'deadline-slot-still-busy'
        : `remote-infra: ${outcome.reason}`;
      const waitData = { tool: opts.tool, host, reason: resolution, elapsedMs: Math.max(0, now() - waitStartedAt!),
        ...(outcome.kind === 'busy' ? { occupied: outcome.occupied ?? null, cap: hostCap } : {}) };
      logWait('wait-ended', waitData);
      write.err(`[gate.remote] wait ended on ${host} — reason=${resolution} elapsed=${Math.floor(waitData.elapsedMs / 1000)}s${outcome.kind === 'busy' ? ` slots=${outcome.occupied ?? 'unknown'}/${hostCap}` : ''}\n`);
    }
    return outcome;
  };
  let outcome: RemoteRunOutcome;
  for (;;) {
    tried.push(short(host));
    outcome = await attempt();
    if (outcome.kind === 'ran') break;
    const next = nextHosts.find(h => !tried.includes(short(h))
      && (!reservationRoot || inspectReleaseGateHost(reservationRoot, short(h)).status === 'free'));
    if (!next) break;
    const why = outcome.kind === 'busy' ? `host-busy (occupied ${outcome.occupied ?? 'unknown'})` : outcome.reason;
    debug.log('gate.remote', 'remote-next-candidate', { tool: opts.tool, from: host, to: next, kind: outcome.kind, reason: why.slice(0, 300) });
    write.err(`[gate.remote] remote ${outcome.kind} on ${host} — ${why.replace(/\s+/g, ' ').slice(0, 160)} · next candidate ${next}\n`);
    host = next;
  }
  if (opts.onRemoteOutcome) {
    try { opts.onRemoteOutcome(outcome, host, deps.runner ?? realGateRemoteRunner); }
    catch (error) { debug.log('gate.remote', 'outcome-hook-failed', { tool: opts.tool, host, error: error instanceof Error ? error.message : String(error) }); }
  }
  if (outcome.kind !== 'ran' && opts.noLocalFallback && !(opts.tool === 'self-gate' && tried.length === 1)) {
    const reason = outcome.kind === 'busy' ? 'host-busy' : outcome.reason;
    debug.log('gate.remote', 'remote-unmeasured', { tool: opts.tool, hosts: tried, reason: reason.slice(0, 300), stage: 'all-candidates' });
    write.err(`[gate.remote] remote unmeasured — every placement candidate failed (${tried.join(' · ')}) · last: ${reason.replace(/\s+/g, ' ').slice(0, 160)} · no local fallback\n`);
    return 1;
  }
  if (outcome.kind === 'busy') return fallback(`host-busy (occupied ${outcome.occupied ?? 'unknown'}/${gateRemoteHostCap(settings, host)}, held for ${settings.slotWaitSeconds}s)`, { stage: 'host-busy', rc: outcome.rc });
  if (outcome.kind === 'infra') return fallback(outcome.reason, { ...outcome, stage: outcome.stage ?? 'preflight', rc: outcome.rc ?? null });
  // Parity: the tool's own stdout/stderr/rc pass through unchanged; JSON gains host · remote:true,
  // and the self gate CLI appends a host diagnostic to human-readable stderr.
  debug.log('gate.remote', 'result', { tool: opts.tool, host: outcome.host, commit: outcome.commit, rc: outcome.rc, ms: outcome.ms });
  if (outcome.rc === 0 && (opts.tool === 'ci-typecheck-changed' || opts.tool === 'self-gate')) {
    try {
      const { recordHqRemoteCheckPass } = require('../hq/push-check.js') as typeof import('../hq/push-check.js');
      recordHqRemoteCheckPass(opts.repo, outcome.commit, opts.tool, outcome.host);
    } catch { /* recording never fails the remote check */ }
  }
  // Tool bytes pass through untouched; only a JSON object stdout is re-serialised (to add host · remote:true).
  const text = opts.json ? outcome.stdout.toString('utf8') : undefined;
  const annotated = text !== undefined ? annotateJsonStdout(text, outcome.host) : undefined;
  write.out(annotated !== undefined && annotated !== text ? annotated : outcome.stdout);
  write.err(outcome.stderr);
  if (opts.reportRemoteHost && !opts.json) write.err(`[gate.remote] executed on ${outcome.host} (rc=${outcome.rc})\n`);
  return outcome.rc;
}
