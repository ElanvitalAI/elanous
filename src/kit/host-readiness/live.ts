import { codexAccountsProbe } from '../../secret/codex-cli-mirror.js';
import { sandboxInstall } from './resource-probes.js';
import { opsNumber } from '../ops-values/reader.js';
import { endedRunStateOn, failedCopiesOn, keptWorkOn, leftoverCopiesOn, loadRoomPolicy, rentedWorker, type RoomPolicy } from '../../guardian/host-room-table.js';
import { RUN_STATE_ENV } from '../../worker/ended-run-state.js';
import { LEFTOVER_ENV } from '../../worker/leftover-copies.js';
import { spotRoomTold } from '../resource-facts/spot-room.js';
import { debug } from '../../debug/log.js';
import { decodeProbeOutput } from '../win-ps/ps51.js';
import { isWindowsHost, readinessArgv, windowsProbe } from './windows.js';
import { isOfficePc, judgeOffice, type OfficeReport } from './office.js';
import { FAILED_COPY_ASKS_ENV, FAILED_COPY_ENV, SPOT_AUTOPSY_ENV, sweepWorkspaceGc, type WorkspaceGcPort, type GcPolicy } from '../../worker/capsule-workspace-gc.js';
import { hostPath, hostPathShell } from '../../worker/host-layout.js';
// kit/host-readiness/live — GUARDIAN's readiness sweep (HOST-READINESS-GATE · graphs/triggers/host-readiness.yaml).
// Periodic graph: probe → apply eligible repairs → remeasure → registry row.
import { authChecks, authProbeScript, restoreAuth, type AuthDoor } from './auth-restore.js';
import { gatewayHost } from '../compute-grant/spot-hq.js';
import { seenGenerationScript } from '../../hq/host-seen.js';
import { hqSeenGenerationPath, ownHqGeneration } from '../../hq/hq.js';
import { queueWork } from '../compute-grant/spot-work.js';
import { tailnetIdentity, type ServerAddresses } from './server-address.js';
import { brainProbe, isCodexMirrorTarget, usesRelay, repairs, type Apply } from './normalize.js';
import { readFileSync } from 'node:fs';
import { holderProbe, observeTabs } from './hand-tab.js';
import { homedir } from 'node:os';
import { relative, resolve } from 'node:path';
import { terminateTree, TERMINATE_TREE_KILL_WAIT_MS } from '../../shell-primitive/terminate-tree.js';
import { gitAt } from '../../git-fs/smart-run.js';
import { spawn, spawnSync } from 'node:child_process';
import { onboardKindOf, type OnboardDone } from '../onboard-done/index.js';
import { resourceKindOf } from './contract.js';
import { loadTscRadiusPolicy } from '../tsc-radius/live.js';
import { projectRail, readRailRows, spotsLeftBehind } from '../stage-ledger/rail.js';
import { liveStateRoot } from '../stage-ledger/rail-live.js';
import { loadCapacityPolicy } from '../resource-facts/capacity.js';
import type { HostFact } from '../resource-facts/types.js';
import { NOT_READY } from '../resource-facts/host-tags.js';
import type { WorldActor } from '../../resource-ledger/world-types.js';
import { capabilityGaps, handoffGaps, loadGapPolicy, type CapabilityGap } from './gap-loop.js';
import { healBundleView, healMeasurements, measuredTags } from './capability.js';
import {
  hostKindOf, judgeReadiness, notReadyNote, withDiskLine, loadReadinessPolicy, parseProbe, probeScript, readinessCurrent, readinessRowOf,
  type CheckResult, type ReadinessMoment, type ReadinessPolicy, type ReadinessRow,
} from './index.js';
import { behindMain, liveMainLine, mainCopyDue, type MainLine } from './main-copy.js';
import { ROOT_DISK_FREE_KB } from '../resource-facts/capacity.js';

export interface SshResult { readonly status: number | null; readonly stdout: string; readonly stderr: string; readonly startMs: number; readonly endMs: number }
/** input = what the script reads: a remote command is one argument, and Linux takes 128 KB of it. */
export type SshPort = (host: string, script: string, timeoutMs: number, input?: string) => Promise<SshResult>;

export function originTipEpoch(policy: ReadinessPolicy): number | null {
  try {
    const git = gitAt(resolve(import.meta.dir, '../../..'), { timeoutMs: policy.sweep.probeTimeoutS * 1000 });
    const r = git(['show', '-s', '--format=%ct', 'refs/remotes/origin/main']);
    const epoch = Number(r.stdout);
    if (r.status === 0 && Number.isSafeInteger(epoch) && epoch > 0) return epoch;
  } catch { /* report the unmeasured check */ }
  return null;
}

/** RESOURCE-READINESS-CONTRACT: what the role probes compare against — the HQ's installed elanous ⊕ the contract's patch lag. */
export interface RoleCtx { /** what the arbiter says this HQ is now · null = workers are only asked, nothing is written */ readonly hqGeneration?: number | null; readonly hqVersion: string | null; readonly maxPatchLag: number; readonly mirrorMaxMainAgeS?: number; readonly main?: MainLine | null; readonly mostFresh?: boolean; readonly missedBuilds?: ReadonlyMap<string, string> }
export function liveRoleCtx(stateRoot = liveStateRoot()): RoleCtx {
  let maxPatchLag = 0; let mirrorMaxMainAgeS: number | undefined; let hqVersion: string | null = null;
  try { const contract = (require('./contract.js') as typeof import('./contract.js')).loadReadinessContract(); maxPatchLag = contract.maxPatchLag; mirrorMaxMainAgeS = contract.mirrorMaxMainAgeS; } catch { /* lag 0 = strictest */ }
  // the sweep runs from the HQ's installed package — its own package.json IS the HQ version (no child elanous spawn)
  try { const v = (JSON.parse(readFileSync(resolve(import.meta.dir, '../../../package.json'), 'utf8')) as { version?: unknown }).version; if (typeof v === 'string' && v) hqVersion = v; } catch { /* unmeasured */ }
  let main: MainLine | null = null;
  try { main = liveMainLine(loadReadinessPolicy().sweep.probeTimeoutS * 1000); } catch { /* unmeasured: the age of a copy is not judged */ }
  return { hqGeneration: ownHqGeneration(), hqVersion, maxPatchLag, mirrorMaxMainAgeS, main, missedBuilds: spotsLeftBehind(projectRail(readRailRows(stateRoot))) };
}

export interface SweepDeps {
  /** Wall-clock start of the process, including lock and setup. */
  readonly began?: number;
  readonly report?: (report: SweepReport) => void;
  /** Called synchronously when a host's sweep starts, before any outside work. */
  readonly onStart?: () => void;
  /** OFFICE-PC-READINESS: ask an office PC over the relay · null = no answer. Absent = not connected, and the PC stays unmeasured. */
  readonly office?: (host: string) => Promise<OfficeReport | null>;
  /** Servers the last sweep had no time for. They go first, before the ones whose verdict is about to run out. */
  readonly first?: readonly string[];
  /** A server that did not answer is asked once more in the same sweep, this long after its first try. Absent = asked in the next sweep. */
  readonly again?: { readonly afterS: number; readonly wait: (ms: number) => Promise<void> };
  readonly workspaceGc?: { port: (host: string) => WorkspaceGcPort; policy: GcPolicy; missionRoots?: (host: string) => readonly string[] };
  readonly inboxRoot?: string;
  readonly authDoor?: AuthDoor;
  readonly apply?: Apply;
  readonly gapRepairs?: (host: string) => readonly string[];
  readonly skipGapHandoff?: boolean;
  /** role-probe context (HQ version · patch lag) · absent = role checks that need it stay unmeasured (held) */
  readonly role?: RoleCtx;
  /** The address each rented server is recorded under · absent or not listed = the name check decides `tailnet_name`. */
  readonly addresses?: ServerAddresses;
  readonly tabRoots?: { root: string; seatRoot: string };
  readonly tipEpoch?: number | null;
  /** Absent = the running sweep. A new worker is asked more: `start`. */
  readonly moment?: ReadinessMoment;
  readonly policy: ReadinessPolicy;
  readonly done: OnboardDone | null;
  readonly hosts: readonly HostFact[];
  readonly ssh: SshPort;
  readonly now: () => Date;
  /** append the readiness rows (world-actor meta.readiness) · returns how many were written */
  readonly writeRows: (rows: readonly { host: string; row: ReadinessRow }[]) => number;
}

export interface HostSweepResult {
  readonly capabilityGaps?: { before: CapabilityGap[]; after: CapabilityGap[] };
  readonly staleMissionScratchKiB?: number;
  /** A work folder that is not fully moved to the data disk: its path, and why. */
  readonly workLeft?: string;
  /** The type-check slot lock: `none`, or its age in seconds and its holder. */
  readonly tscLock?: string;
  readonly mirrorFailure?: 'expired' | 'revoked' | 'invalid';
  readonly brainCopyWatch?: boolean;
  /** Why the native login must stay: a plain `codex` call or a running process signs in with it. */
  readonly brainCopyUsed?: string;
  /** Selected mirror only; this does not establish that it matches the native login. */
  readonly brainLease?: 'ready' | 'none' | 'unverified';
  readonly brainAuth?: 'ok' | 'missing';
  /** Its copy of main is due to be brought up to date. */
  readonly mainOld?: boolean;
  readonly actions?: string[];
  readonly diskPercent?: number;
  readonly host: string;
  readonly kind: 'relay' | 'permanent';
  readonly outcome: 'ready' | 'not-ready' | 'unreachable';
  readonly failed: readonly string[];
  /** the programs the scenes and tests name, and whether this server has each */
  readonly toolchain?: ReadinessRow['toolchain'];
  /** every check id that passed (base ⊕ role) — the row a lane reads (RESOURCE-READINESS-CONTRACT) */
  readonly passed?: readonly string[];
  readonly checks: readonly CheckResult[];
  readonly why: string;
  /** when the probe STARTED (ISO) — the measurement time the health-transition rule compares (r1d · OP 12-19) */
  readonly repoLagH?: number;
  readonly hqGeneration?: number;
  readonly measuredAt: string;
}
/** TSC-SLOT-DEAD-LOCK: hosts whose type-check slot lock is older than any normal hold. */
export interface TscLockCount { readonly read: number; readonly stale: readonly string[] }
export function countTscLocks(results: readonly HostSweepResult[], staleSec: number): TscLockCount {
  const read = results.filter(r => r.tscLock);
  return { read: read.length, stale: read.filter(r => parseInt(r.tscLock!, 10) > staleSec).map(r => `${r.host} (${r.tscLock!.replace(' ', 's, holder ').trim()})`) };
}
export interface SweepReport { readonly started?: number; /** not started in time, first in the next sweep */ readonly left?: readonly string[]; readonly tscLocks?: TscLockCount; readonly capabilityTagDrift?: number; readonly at: string; /** failed beside a row that was written: the failure inbox or a gap hand-over, each with its reason */ readonly sideFailed?: readonly string[]; readonly measured: number; readonly results: readonly HostSweepResult[]; readonly written: number; readonly changed: readonly string[]; readonly writeFailed: readonly string[] }

/** Registry tag of a server that nobody repairs: it is measured, its row is written, no repair is applied to it. */
export const KEPT_TAG = 'repair:kept-as-it-is';
const WORKER = new Set(['gate', 'test', 'test-shard', 'hand', 'review', 'browser', 'service']);
/** DOWN-SERVER-COMES-BACK: a row in the registry can say «down» while the server answers: a failed preparation closes it that way. Nobody measured it
 *  any more, so it stayed closed for good (12-28 17:41 to 12-29: a paid server with nothing to do). Its own load reading, taken after the closing, shows it lives. */
const downButAnswers = (h: HostFact, now: number, maxAgeMin: number): boolean => h.registryHealth === 'down'
  && now - Date.parse(h.loadAt ?? '') <= maxAgeMin * 60_000;
/** Pure: the hosts a sweep measures — active, non-HQ workers the liveness pulse does not call unreachable. */
export function sweepTargets(hosts: readonly HostFact[], policy?: ReadinessPolicy, now = Date.now()): HostFact[] {
  const target = (role: string) => WORKER.has(role) || !!policy?.roleChecks?.[role]?.length;
  return hosts.filter(h => !h.hq && (h.state ?? 'active') === 'active' && (h.health !== 'unhealthy' || downButAnswers(h, now, loadCapacityPolicy().maxFactAgeMin)) && (isOfficePc(h.tags, policy?.office) || h.roles.some(target)
    || h.tags?.some(t => t.startsWith('role:') && target(t.slice('role:'.length)))));
}

/** ssh's own transport failure (never a remote program's answer). */
const transport = (r: SshResult): boolean => r.status === null || r.status === 255;
/** Untagged Windows fallback: retry with PS5.1 only when the POSIX probe failed or yielded no valid probe lines. */
const posixProbeFailed = (r: SshResult): boolean =>
  !transport(r) && (r.status !== 0 || !Object.keys(parseProbe(r.stdout)).length || parseProbe(r.stdout).os === '$(uname -s)');

/** Capsule folder cleanup sizes every folder and can take minutes. It must not spend the probe's time limit (12-22 msb1: the cleanup
 *  ran past 40 s, every measured value was thrown away and the host read «unreachable» for 55 minutes). It starts after the last
 *  measurement, outlives the ssh call, and a second one does not start while the first still runs.
 *  It has its own limit (perl alarm: macOS has no `timeout`), so a hung cleanup ends and the next sweep starts it again. */
/** What a spot is told with its clean-up: its disk line, and how long a failed body's copy stays under it. A rented server that the policy names is told
 *  that the logs of an ended run are no work (ended-run-state.ts). Every other server is told nothing. */
export const cleanupTold = (h: Pick<HostFact, 'preemptible' | 'tags'> & Partial<Pick<HostFact, 'host' | 'hq' | 'paid' | 'roles'>>, policy: RoomPolicy = loadRoomPolicy()): string[] => {
  const room = spotRoomTold(h, policy.classes.spot.act_gb), server = { ...h, host: h.host ?? '', hq: h.hq ?? false, paid: h.paid ?? false, roles: h.roles ?? [] };
  const day = opsNumber('capsule-workspace-gc.yaml#short_disk_autopsy_ms');
  return [...room, ...(room.length ? [`${SPOT_AUTOPSY_ENV}=${day}`] : []), ...(endedRunStateOn(policy, server) ? [`${RUN_STATE_ENV}=1`] : []), ...(failedCopiesOn(policy, server) ? [`${FAILED_COPY_ENV}=${day}`] : rentedWorker(server) && keptWorkOn(policy, server) ? [`${FAILED_COPY_ASKS_ENV}=1`] : []), ...(leftoverCopiesOn(policy, server) ? [`${LEFTOVER_ENV}=1`] : [])];
};
export const workspaceCleanup = (limitS: number, told: readonly string[]) => `(
  pidfile="$HOME/.elanous/capsule-ws-sweep.pid"
  running=$(cat "$pidfile" 2>/dev/null)
  if [ -z "$running" ] || ! ps -p "$running" -o command= 2>/dev/null | grep -q "ws sweep"; then
    mkdir -p "$HOME/.elanous"
    nohup perl -e 'alarm shift; exec @ARGV or exit 127' ${Math.ceil(limitS)} ${told.length ? `env ${told.join(' ')} ` : ''}eln capsule ws sweep --json </dev/null >/dev/null 2>&1 &
    echo $! > "$pidfile"
  fi
)
`;

/** Only a server that takes implementation work is told; every other one is asked. */
const tellGeneration = (d: Pick<SweepDeps, 'role'>, h: HostFact): string => seenGenerationScript(h.roles.includes('hand') || h.tags?.includes('role:hand') ? d.role?.hqGeneration ?? null : null, relative(homedir(), hqSeenGenerationPath({})));

/** No answer is no verdict: the row keeps its age and runs out by itself. */
const officeSilent = (h: HostFact, measuredAt: string, why: string): HostSweepResult =>
  ({ host: h.host, kind: 'permanent', measuredAt, outcome: 'unreachable', failed: [], checks: [], why: `office PC: ${why}` });

/** One host: probe → judge (no ledger write here · transient mirror ref and worktree are cleaned up). */
export async function sweepHost(d: SweepDeps, h: HostFact): Promise<HostSweepResult> {
  const measuredAt = d.now().toISOString();
  if (d.policy.office && isOfficePc(h.tags, d.policy.office)) {   // never ssh: HQ has no login on an office PC
    const report = await d.office?.(h.host).catch(() => null);
    if (!report) return officeSilent(h, measuredAt, d.office ? 'no answer over the relay' : 'the relay check is not connected');
    const j = judgeOffice(report, d.policy.office);
    return { host: h.host, kind: 'permanent', measuredAt, outcome: j.verdict, failed: j.failed, passed: j.passed, checks: j.checks,
      why: j.checks.map(c => `${c.id} ${c.value}`).join(' · ') };
  }
  const auth = d.apply && !usesRelay(h) ? '\n' + brainProbe(h) : '';
  if (d.workspaceGc) {
    const port = d.workspaceGc.port(h.host);
    for (const root of d.workspaceGc.missionRoots?.(h.host) ?? []) port.registerRoot?.(root, 'mission-workdir');
    sweepWorkspaceGc(port, d.workspaceGc.policy, d.now().getTime());
  }
  // Only a server that takes implementation work is changed; every other one (a customer's relay, a check lane) is only measured.
  const works = h.roles.includes('hand') || !!h.tags?.includes('role:hand');
  const cleanup = (works ? sandboxInstall : '') + (d.workspaceGc ? '' : workspaceCleanup(d.policy.sweep.cleanupTimeoutS, cleanupTold(h)));
  const script = isWindowsHost(h.tags) ? windowsProbe(d.policy) : probeScript(d.policy, h.tags, usesRelay(h) ? [brainProbe(h)] : []) + '\n' + `echo "root_free_kb=$(${ROOT_DISK_FREE_KB})"` + '\n' + tellGeneration(d, h) + '\n' + codexAccountsProbe + '\n' + authProbeScript(h, d.policy) + auth + (d.tabRoots ? '\n' + holderProbe : '') + '\n' + cleanup;
  let r = await d.ssh(h.host, script, d.policy.sweep.probeTimeoutS * 1000);
  if (!isWindowsHost(h.tags) && posixProbeFailed(r)) {
    const remaining = d.policy.sweep.probeTimeoutS * 1000 - (r.endMs - r.startMs);
    if (remaining > 0) {
      const retry = await d.ssh(h.host, windowsProbe(d.policy), remaining);
      if (!transport(retry) && parseProbe(retry.stdout).os === 'Windows') r = retry;
    }
  }
  if (d.tabRoots && !transport(r)) observeTabs(h.host, r.stdout, d.tabRoots.root, d.tabRoots.seatRoot);
  return judgeHost(d, h, measuredAt, r);
}

// The guardian pulse is synchronous. Share the periodic sweep's probe, verdict and row rules.
export function sweepHostSync(d: Pick<SweepDeps, 'policy' | 'done' | 'now' | 'tipEpoch' | 'role' | 'addresses'>, h: HostFact, ssh = liveSshSync): HostSweepResult {
  const measuredAt = d.now().toISOString();
  if (isOfficePc(h.tags, d.policy.office)) return officeSilent(h, measuredAt, 'measured by the periodic sweep');
  const probe = isWindowsHost(h.tags) ? windowsProbe(d.policy) : probeScript(d.policy, h.tags, usesRelay(h) ? [brainProbe(h)] : []) + '\n' + `echo "root_free_kb=$(${ROOT_DISK_FREE_KB})"` + '\n' + tellGeneration(d, h) + '\n' + codexAccountsProbe;
  let r = ssh(h.host, probe, d.policy.sweep.probeTimeoutS * 1000);
  if (!isWindowsHost(h.tags) && posixProbeFailed(r)) {
    const remaining = d.policy.sweep.probeTimeoutS * 1000 - (r.endMs - r.startMs);
    if (remaining > 0) {
      const retry = ssh(h.host, windowsProbe(d.policy), remaining);
      if (!transport(retry) && parseProbe(retry.stdout).os === 'Windows') r = retry;
    }
  }
  return judgeHost(d, h, measuredAt, r);
}

const sshArgs = (host: string, script: string) => ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', host, script];
const queueRecipe = (host: string, script: string, budget: number) => queueWork({
  host, kind: 'heal-recipe', repo: process.cwd(), budget, steps: [{ argv: readinessArgv(script) }],
});
function liveSshSync(host: string, script: string, timeout: number): SshResult {
  const startMs = Date.now();
  try {
    const result = queueRecipe(host, script, timeout)?.waitSync();
    if (result) return { status: result.rc, stdout: decodeProbeOutput(result.stdout) ?? '', stderr: decodeProbeOutput(result.stderr) ?? '', startMs, endMs: Date.now() };
  } catch { return { status: null, stdout: '', stderr: 'Gateway unavailable', startMs, endMs: Date.now() }; }
  const r = spawnSync('ssh', sshArgs(host, script), { timeout });
  return { status: r.status, stdout: decodeProbeOutput(r.stdout ?? Buffer.alloc(0)) ?? '', stderr: r.error?.message ?? decodeProbeOutput(r.stderr ?? Buffer.alloc(0)) ?? '', startMs, endMs: Date.now() };
}

function judgeHost(d: Pick<SweepDeps, 'moment' | 'policy' | 'done' | 'tipEpoch' | 'role' | 'addresses'>, h: HostFact, measuredAt: string, r: SshResult): HostSweepResult {
  try { debug.log('codex-credit-source', 'probe', { host: h.host, at: measuredAt, accounts: transport(r) ? null : JSON.parse(parseProbe(r.stdout).codex_cli_accounts || '[]'), autoPaid: h.hq ? {} : transport(r) ? null : JSON.parse(parseProbe(r.stdout).auto_paid || '{}') }); } catch { /* unavailable observation */ }
  const kind = d.done ? onboardKindOf(h, d.done).kind : (usesRelay(h) ? 'relay' : 'permanent');
  if (transport(r)) return { host: h.host, kind, measuredAt, outcome: 'unreachable', failed: [], checks: [], why: `ssh ${r.status === null ? 'timeout' : 'rc=255'}: ${r.stderr.trim().split('\n').pop()?.slice(0, 160) ?? ''}` };
  const lines = parseProbe(r.stdout);
  const tagged = (role: 'gate' | 'hand') => (h.tags?.length ? h.tags.includes('role:' + role) : h.roles.includes(role)) ? 'ok' : 'missing';
  lines.gate_role = tagged('gate');
  lines.impl_role = tagged('hand');
  // Its own earlier verdict is not a hold: the host could never pass again.
  lines.unheld = h.health === 'reserved' && h.registryHealth !== 'onboarding' && !h.note?.includes(NOT_READY) ? 'held' : 'ok';
  lines.worker_identity = !h.hq && !h.tags?.includes('role:hq') && lines.remote_peer === 'ok' ? 'ok' : 'unverified';
  lines.tailnet_name = tailnetIdentity(d.addresses?.get(h.host), lines.tailnet_name, lines.tailnet_addrs);
  lines.relay_status = (usesRelay(h) ? lines.brain_auth : lines.relay_session) === 'ok' ? 'ok' : 'missing';
  const epoch = Number(lines.epoch);
  const skewS = Number.isFinite(epoch) && lines.epoch ? Math.abs(epoch - (r.startMs + r.endMs) / 2000) : null;
  // READINESS-ROLE-LANE-NOT-VERDICT (12-21): role checks (role_checks · gh · codex · git identity) are measured and kept in `passed`, never
  // folded into the base verdict — a gap closes only that role's lanes (readinessBlocks), not pregate/tsc/test-run (12-21 08:56: every
  // gate spot with role:hand but no gh read «not-ready» and the land train had 0 hosts).
  const qualified = Object.keys(authChecks).filter(id => id.includes(':') && lines[id] === 'ok');
  lines.platform_tag = isWindowsHost(h.tags) ? 'ok' : 'missing';
  const policy = withDiskLine((isWindowsHost(h.tags) || lines.os === 'Windows') && d.policy.windows ? { ...d.policy, required: d.policy.windows.required } : d.policy, h);
  // Batch capacity keeps the work-disk `disk_free_kb`; readiness's minimum-free-space check is root-only.
  const readinessLines = { ...lines, disk_free_kb: (isWindowsHost(h.tags) || lines.os === 'Windows') ? lines.disk_free_kb : lines.root_free_kb ?? '' };
  const j = judgeReadiness(readinessLines, policy, skewS, d.tipEpoch, { ...(d.role ?? { hqVersion: null, maxPatchLag: 0 }), missedBuild: d.role?.missedBuilds?.get(h.host) }, d.moment);
  j.passed.push(...qualified);
  const status = lines.brain_mirror;
  // Relay workers authenticate through HQ; an unused local mirror cannot invalidate that session.
  const mirrorFailure = !usesRelay(h) && (status === 'expired' || status === 'revoked' || status === 'invalid') ? status : undefined;
  const brainCopyWatch = lines.brain_copy === 'present' && !usesRelay(h) && (h.paid || status === 'ready' || !!mirrorFailure);
  const brainLease = r.status === 0 && status === 'ready' && (lines.brain_lease === 'ready' || lines.brain_lease === 'none') ? lines.brain_lease : 'unverified';
  const brainAuth = mirrorFailure ? 'missing' : lines.brain_auth;
  const kb = Number(lines.mission_scratch_kb);
  const overLimit = Number.isSafeInteger(kb) && kb > d.policy.scratchMaxMiB * 1024;
  const mainOld = mainCopyDue(behindMain(lines, d.role?.main), d.policy.mainCopy);
  const seenHq = /^\d+$/.test(lines.hq_generation ?? '') ? Number(lines.hq_generation) : undefined;
  return { host: h.host, kind, measuredAt, ...(seenHq !== undefined && Number.isSafeInteger(seenHq) && { hqGeneration: seenHq }), ...(mainOld && { mainOld }), ...(lines.tsc_lock && { tscLock: lines.tsc_lock }), ...(overLimit && { staleMissionScratchKiB: kb }), ...(lines.work_left && { workLeft: lines.work_left }), ...(mirrorFailure && { mirrorFailure }), ...(brainCopyWatch && { brainCopyWatch, brainLease, ...(lines.brain_copy_used && { brainCopyUsed: lines.brain_copy_used }) }), ...(brainAuth === 'ok' || brainAuth === 'missing' ? { brainAuth } : {}), diskPercent: Number(lines.disk_percent), outcome: j.verdict, repoLagH: j.repoLagH, ...(j.toolchain && { toolchain: j.toolchain }), failed: j.failed, passed: brainAuth === 'ok' ? [...j.passed, 'brain_auth'] : j.passed, checks: j.checks, why: j.verdict === 'ready' ? 'all required checks passed' : `failed: ${j.failed.join(',')}${j.failed.includes('server_bun') ? ` (${j.checks.find(c => c.id === 'server_bun')?.value})` : ''}` };
}

// Renew on the last scheduled probe at or before half-life. If the window is shorter
// than a sweep, every successful measurement must land. Never renew a transport failure.
export function rowFor(r: HostSweepResult, fact: Partial<HostFact> | undefined,
  policy: ReadinessPolicy, force = false): ReadinessRow | null {
  const at = r.measuredAt;
  if (r.outcome === 'unreachable') return null;
  const prev = fact ? readinessCurrent(fact) : undefined;
  if (prev?.verdict === 'not-ready' && prev.failed.includes('repo_fresh')
    && !r.checks.some(c => c.id === 'repo_fresh' && c.ok)) {
    r = { ...r, outcome: 'not-ready', failed: [...new Set([...r.failed, 'repo_fresh'])], why: 'failed: repo_fresh (no fresh measurement)' };
  }
  // Reassignment widens the outcome type; transport failures never produce rows.
  if (r.outcome === 'unreachable') return null;
  const notReadySince = r.outcome === 'not-ready'
    ? (prev?.verdict === 'not-ready' ? (prev.notReadySince ?? prev.at) : at)
    : undefined;
  const bunFailures = r.failed.includes('server_bun')
    ? (prev?.serverBunRepairFailures ?? 0) + (r.actions?.some(a => a.startsWith('server-bun:')) ? 1 : 0) : 0;
  const row: ReadinessRow = { verdict: r.outcome, at, ...(bunFailures > 0 && { serverBunRepairFailures: bunFailures }), ...(notReadySince !== undefined && { notReadySince }), ...(r.repoLagH !== undefined && { repoLagH: r.repoLagH }), ...(r.hqGeneration !== undefined && { hqGeneration: r.hqGeneration }), failed: [...r.failed], ...(r.passed ? { passed: [...r.passed] } : {}), ...(r.toolchain && { toolchain: r.toolchain }), kind: r.kind, reason: r.why.slice(0, 300) };
  const kind = resourceKindOf(r.kind === 'relay', fact?.paid);
  const tierAge = policy.lifecycle?.get(kind)?.verdictMaxAgeS;
  // OFFICE-PC-READINESS: placement drops an office row at its own max age, so its half-life counts here too.
  const ages = [tierAge ?? 0, ...(policy.capabilityAge?.values() ?? []), ...(isOfficePc(fact?.tags, policy.office) ? [policy.office!.maxAgeS] : [])];
  const maxAgeS = Math.min(...ages);   // no lifecycle: 0, every measurement lands
  const ageMs = prev ? Date.parse(at) - Date.parse(prev.at) : Infinity;
  const halfMs = maxAgeS * 1000 / 2;
  const tools = (x: ReadinessRow): string => JSON.stringify(Object.entries(x.toolchain?.tools ?? {}).sort(([a], [b]) => a.localeCompare(b)));
  if (!force && prev && tools(prev) === tools(row) && prev.serverBunRepairFailures === row.serverBunRepairFailures && prev.repoLagH === row.repoLagH && prev.hqGeneration === row.hqGeneration && prev.verdict === row.verdict && prev.failed.join(',') === row.failed.join(',') && (prev.passed ?? []).join(',') === (row.passed ?? []).join(',')
    && ageMs < halfMs && ageMs + (policy.sweepIntervalMs ?? 0) <= halfMs) return null;
  return row;
}

async function pool<T, R>(items: readonly T[], n: number, fn: (x: T) => Promise<R>, more: () => boolean): Promise<R[]> {
  const out: R[] = []; let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (i < items.length && more()) { const k = i++; out[k] = await fn(items[k]!); } }));
  return out; // the first `out.length` items were started, in order
}

/** The sweep: every target probed and its verdict row written THE MOMENT that host finishes (r1d · OP 12-19) — a run cut by the
 *  graph's clock keeps every verdict already measured; a changed verdict · a void row · a due refresh writes, an unchanged one not. */
export async function sweepReadiness(d: SweepDeps): Promise<SweepReport> {
  // Stable partition preserves the guardian cursor within each wave. Already expired
  // rows cannot lose admission again, so leave them in the normal retry rotation.
  const now = d.now().getTime();
  const gapPolicy = loadGapPolicy(d.inboxRoot);
  const urgent: HostFact[] = []; const regular: HostFact[] = [];
  for (const h of sweepTargets(d.hosts, d.policy)) {
    const row = readinessCurrent(h);
    const life = d.policy.lifecycle?.get(hostKindOf(h, d.done));
    const maxAgeS = Math.min(life?.verdictMaxAgeS ?? Infinity, isOfficePc(h.tags, d.policy.office) ? d.policy.office!.maxAgeS : Infinity);
    const remaining = row?.verdict === 'ready' && maxAgeS < Infinity ? Date.parse(row.at) + maxAgeS * 1000 - now : NaN;
    (remaining >= 0 && remaining <= (d.policy.sweepIntervalMs ?? 0) ? urgent : regular).push(h);
  }
  const all = [...urgent, ...regular], owedTurn = (d.first ?? []).flatMap(name => all.find(h => h.host === name) ?? []);
  const targets = [...new Set([...owedTurn, ...all])];
  const tscStaleSec = loadTscRadiusPolicy().slots.lockStaleSec;
  const inbox = d.inboxRoot ? await import('../failure-inbox/index.js') : null;
  let written = 0; const changed: string[] = []; const writeFailed: string[] = [];
  // READINESS-ONE-SERVER-IS-NOT-THE-ROUND: what failed beside a server's row (the failure inbox, the hand-over of a gap). The row itself was written, so
  // this is said with its own reason and does not call the round's rows «not written».
  const sideFailed: string[] = []; const said = (e: unknown): string => (e instanceof Error ? e.message : String(e)).slice(0, 120);
  // Servers that have not started when `startWithinS` is up wait for the next sweep, which starts with them. `endsWithinS` ends the ones still
  // being read: each ssh gets only the time that is left, and a server cut short is «left» too, not called unreachable.
  const began = d.began ?? Date.now(), spent = () => Date.now() - began, endMs = d.policy.sweep.endsWithinS * 1000;
  const inTime = () => spent() < Math.min(d.policy.sweep.startWithinS * 1000, endMs), probeMs = d.policy.sweep.probeTimeoutS * 1000;
  const lags = d.hosts.flatMap(h => { const lag = readinessCurrent(h)?.repoLagH; return lag === undefined ? [] : [lag]; }), stopH = (d.policy.mainCopy?.stopMin ?? Infinity) / 60;
  const mostFresh = lags.filter(lag => lag > stopH).length * 2 <= lags.length;
  const timed: SweepDeps = { ...d, ...(d.role && { role: { mostFresh, ...d.role } }), ssh: async (host, script, ms) => { const leftMs = endMs - spent();
    if (leftMs <= 0) throw Error('the sweep is over');
    const answer = await d.ssh(host, script, Math.min(ms, leftMs));
    // The report has already said «left»: a late answer goes nowhere. No tab, verdict, sign-in, failure or row is written from it.
    if (closed) throw Error('the sweep is over');
    return answer; } };
  let closed = false; const judged = new Map<string, HostSweepResult>();
  const sweepOne = async (h: HostFact) => {
    let r = await sweepHost(timed, h);
    const initialR = r;
    const measuredFact = (result: HostSweepResult): HostFact => {
      const row = rowFor(result, undefined, d.policy);
      return { ...h, readiness: row ?? undefined, capability: row ? healMeasurements(row, h.capability) : undefined };
    };
    const initialFact = measuredFact(r);
    const before = capabilityGaps(initialFact, d.now().getTime(), gapPolicy);
    let verificationLost = false;
    const gapChecks = d.gapRepairs?.(h.host) ?? [];
    const pulled = d.ssh === liveSsh && !!gatewayHost(h.host);
    // A server its keeper marked «kept as it is» (registry tag KEPT_TAG) is measured and never repaired: its row says so, once, without a failed check of the repair.
    const kept = h.tags?.includes(KEPT_TAG) === true;
    if (kept && repairs(h, r, pulled, gapChecks).length) r = { ...r, actions: ['kept-as-it-is'] };
    if (d.apply && !kept && !isWindowsHost(h.tags) && !r.failed.includes('platform')) {
      const actions: string[] = [];
      for (const action of repairs(h, r, pulled, gapChecks)) {
        if (endMs - spent() < 2 * probeMs) break; // no time for the repair and the check after it: the next sweep does both
        let ok = false;
        try { ok = await d.apply(action, h, r.checks.filter(c => !c.ok).map(c => c.id)); }
        catch { /* Keep the other repair and the rest of the fleet running. */ }
        actions.push(action + (ok ? ':applied' : ':failed'));
      }
      if (actions.length) {
        const next = await sweepHost(timed, h);
        verificationLost = next.outcome === 'unreachable';
        r = { ...(next.outcome === 'unreachable' ? r : next), actions };
        if (next.outcome === 'unreachable' || repairs(h, r, pulled, gapChecks).length || (actions.some(a => a.startsWith('brain-auth:')) && r.brainAuth !== 'ok')) actions.push('verification:failed');
      }
    }
    if (!closed && d.inboxRoot && d.authDoor && !isWindowsHost(h.tags) && !r.failed.includes('platform')) r = await restoreAuth(d.inboxRoot, h, d.policy, r, () => sweepHost(timed, h), d.now,
      async (provider, host) => closed ? { result: 'deferred' } : d.authDoor!(provider, host)); // no new sign-in after the end
    if (closed) return undefined; // last look: from here to the row nothing waits, so the end cannot come in between
    // A failed verification cannot reuse the pre-repair evidence as restored capability.
    const current = verificationLost
      ? { ...h, readiness: undefined, capability: undefined }
      : r === initialR ? initialFact : measuredFact(r);
    const after = !verificationLost && r === initialR ? before : capabilityGaps(current, d.now().getTime(), gapPolicy);
    r = { ...r, capabilityGaps: { before, after } };
    judged.set(h.host, r); // it writes now, so the report counts it
    const stuck = countTscLocks([r], tscStaleSec).stale[0];
    const workLeftLine = 'Needs attention: a work folder is not fully moved to the data disk. Compare it before you remove it.';
    const watchLine = 'WATCH: native Codex login present on worker. Verify lease before removing hand copy.';
    if (d.inboxRoot && inbox && (r.mirrorFailure || r.brainCopyWatch || r.staleMissionScratchKiB || r.workLeft || stuck)) try {
      const { recordFailure } = inbox;
      const report = { kind: 'host' as const, ref: h.host, by: 'WATCH' };
      if (r.staleMissionScratchKiB) recordFailure('Stale mission scratch exceeds policy. Verify ownership before cleanup.',
        { ...report, by: 'HEAL', evidence: `${r.staleMissionScratchKiB} KiB older than ${d.policy.scratchHours} h, limit ${d.policy.scratchMaxMiB} MiB` }, d.inboxRoot, now);
      // Every sweep says it again: one open row, not a new failure each time.
      if (r.workLeft) recordFailure(workLeftLine, { ...report, by: 'HEAL', evidence: r.workLeft }, d.inboxRoot, now, 'observe');
      if (stuck) recordFailure('Type-check slot lock is stuck. Every type check on this host fails until its holder ends.', { ...report, by: 'HEAL', evidence: stuck }, d.inboxRoot, now);
      if (r.mirrorFailure) {
        if (isCodexMirrorTarget(h, d.ssh === liveSsh && !!gatewayHost(h.host))) {
          if (r.mirrorFailure) recordFailure('Codex CLI mirror ' + r.mirrorFailure + '. Renew on the owner host.',
            { ...report, signature: 'mirror-' + r.mirrorFailure }, d.inboxRoot, now); // its own row: an expired mirror is not one more «WATCH»
        } else {
          recordFailure(
            isCodexMirrorTarget(h, d.ssh === liveSsh && !!gatewayHost(h.host))
              ? 'Codex CLI mirror ' + r.mirrorFailure + '. Renew on the owner host.'
              : 'Codex CLI mirror ' + r.mirrorFailure + ' on non-mirror host. Remove stale mirror.',
            { ...report, signature: 'mirror-' + r.mirrorFailure }, d.inboxRoot, now); // its own row: an expired mirror is not one more «WATCH»
        }
      }
      if (r.brainCopyWatch) recordFailure(watchLine,
        { ...report, signature: 'brain-copy-watch', handoff: 'resource-lease', evidence: `Selected Codex mirror lease: ${r.brainLease ?? 'unverified'} (local check only); native account equivalence and active users not verified.${r.brainCopyUsed ? ` Kept: ${r.brainCopyUsed}.` : ''}` },
        d.inboxRoot, now, r.brainCopyUsed ? 'observe' : 'occurrence'); // kept on purpose: one open row, not a new failure each sweep
    } catch (e) { sideFailed.push(`${r.host}: failure inbox unavailable (${said(e)})`); }
    const tags = [...h.tags ?? []].sort();
    const drift = Boolean(h.tags && r.passed && JSON.stringify(tags) !== JSON.stringify(measuredTags(tags, r.passed)));
    const verdict = rowFor(r, h, d.policy, drift);
    const row = verdict && h.registryHealthRevision !== undefined
      ? { ...verdict, probeHealthRevision: h.registryHealthRevision } : verdict;
    // a failed write is this host's only (the others still land) · not counted as written → the next sweep writes it again
    if (row) { try { const n = d.writeRows([{ host: r.host, row }]); if (n > 0) { written += n; changed.push(r.host); } else writeFailed.push(`${r.host}: refused`); } catch (e) { writeFailed.push(`${r.host}: ${(e as Error).message.slice(0, 120)}`); } }
    const mirrorRenewed = !r.mirrorFailure && r.brainAuth === 'ok' && r.passed?.includes('codex_mirror');
    if (d.inboxRoot && inbox && r.outcome !== 'unreachable' && (!r.brainCopyWatch || mirrorRenewed || !r.workLeft)) try {
      const { closeFailure, failures } = inbox;
      for (const open of failures(d.inboxRoot)) {
        if (open.closed !== undefined || open.kind !== 'host' || open.ref !== h.host) continue;
        if ((!r.brainCopyWatch && open.line === watchLine)
          || (!r.workLeft && open.line === workLeftLine)
          || (mirrorRenewed && /^Codex CLI mirror (?:expired|revoked|invalid)\. Renew on the owner host\.$/u.test(open.line))) {
          await closeFailure(open.id, `host ready ${h.host}`, d.inboxRoot, now).catch(() => {}); // needs a host that is ready; else the row waits
        }
      }
    } catch { /* failure inbox unavailable */ }
    if (d.inboxRoot && !d.skipGapHandoff) try {
      const restored = !row || changed.includes(r.host) ? healBundleView(current, d.now().getTime()).bundles : [];
      await handoffGaps(d.inboxRoot, h.host, after, restored, d.now().getTime());
    } catch (e) { sideFailed.push(`${r.host}: capability gap handoff unavailable (${said(e)})`); }
    return r;
  };
  // An error while one host is judged is that host's alone. It has no result, so nothing counts it as unreachable or replaces it: its last
  // verdict stands and the next sweep reads it again. Before, one error ended the sweep, and every other verdict aged out.
  let stop = (): void => {};
  const over = new Promise<undefined>(res => { stop = () => { closed = true; res(undefined); }; });
  // The sweep writes what it has at this moment, so its node is never cut without a report.
  const end = setTimeout(stop, Math.max(0, endMs - spent()));
  const one = (h: HostFact) => Promise.race([over, sweepOne(h).catch((e: unknown) => {
    if (closed || spent() >= endMs) return undefined;
    writeFailed.push(`${h.host}: check error ${(e instanceof Error ? e.message : String(e)).slice(0, 160)}`);
    return null;
  })]).then(r => r === undefined ? judged.get(h.host) : r);
  const started = await pool(targets, d.policy.sweep.concurrency, h => { d.onStart?.(); return one(h); }, inTime);
  const silent = started.flatMap((r, i) => r?.outcome === 'unreachable' ? [i] : []);
  if (d.again && silent.length) {
    // One lost answer costs a healthy server its work until the next sweep. The second try starts inside the sweep's own time as well.
    // The time is read again before each one starts: the wait, or a blocked process, may have used it up.
    if (spent() + d.again.afterS * 1000 < Math.min(d.policy.sweep.startWithinS * 1000, endMs)) {
      await d.again.wait(d.again.afterS * 1000);
      const second = await pool(silent, d.policy.sweep.concurrency, i => one(targets[i]!), inTime);
      second.forEach((r, k) => { if (r) started[silent[k]!] = r; });
    }
  }
  clearTimeout(end);
  const results = started.filter(r => r != null), left = targets.filter((_, i) => i >= started.length || started[i] === undefined).map(h => h.host);
  // Report a shared newly failing required check separately from host-specific gaps.
  // Count against the entire previously ready fleet, not just the hosts that answered.
  const previouslyReady = targets.filter(h => readinessCurrent(h)?.verdict === 'ready');
  const shared = new Map<string, string[]>();
  for (const r of results) {
    const previous = previouslyReady.find(h => h.host === r.host);
    if (!previous || r.outcome !== 'not-ready' || r.failed.length !== 1 || !readinessCurrent(previous)?.passed?.includes(r.failed[0]!)) continue;
    const hosts = shared.get(r.failed[0]!) ?? [];
    hosts.push(r.host); shared.set(r.failed[0]!, hosts);
  }
  const capabilityTagDrift = results.filter(r => {
    const tags = [...targets.find(h => h.host === r.host)?.tags ?? []].sort();
    return r.passed && !changed.includes(r.host) && JSON.stringify(tags) !== JSON.stringify(measuredTags(tags, r.passed));
  }).length;
  const tscLocks = countTscLocks(results, tscStaleSec);
  console.error(`TSC locks: ${tscLocks.read} hosts read, ${tscLocks.stale.length} stale${tscLocks.stale.length ? ': ' + tscLocks.stale.join('; ') : ''}`);
  const report: SweepReport = { started: started.length, tscLocks, capabilityTagDrift, at: d.now().toISOString(), measured: results.filter(r => r.outcome !== 'unreachable').length, results, written, changed, writeFailed, ...(sideFailed.length ? { sideFailed: [...sideFailed] } : {}), ...(left.length ? { left } : {}) };
  d.report?.(report);
  if (d.inboxRoot) for (const [check, hosts] of shared) {
    if (hosts.length < 3 || hosts.length * 2 < previouslyReady.length) continue;
    try {
      const { recordFailure } = await import('../failure-inbox/index.js');
      recordFailure('A readiness check newly failed across the fleet. Investigate the check and remeasure affected hosts.',
        { kind: 'loop', ref: `host-readiness:${check}`, by: 'GUARDIAN', evidence: `Check ${check}; affected: ${hosts.join(', ')}` }, d.inboxRoot, now, 'observe');
    } catch (e) { sideFailed.push(`shared check ${check}: failure inbox unavailable (${said(e)})`); }
  }
  return sideFailed.length ? { ...report, sideFailed } : report;
}

// ── live ports ──────────────────────────────────────────────────────────────────────────────────────────────────────────
const LATE_MS = 250; // not-policy: more than timer jitter
/** One ssh (BatchMode · the remote user's own shell runs the script, as the pregate does). Never throws. */
export const liveSsh: SshPort = (host, script, timeoutMs, input) => new Promise(res => { runSsh(host, script, timeoutMs, res, input); });

function runSsh(host: string, script: string, timeoutMs: number, res: (r: Awaited<ReturnType<SshPort>>) => void, input?: string): void {
  const startMs = Date.now();
  const failed = () => res({ status: null, stdout: '', stderr: 'Gateway unavailable', startMs, endMs: Date.now() });
  try {
    const job = queueRecipe(host, script, timeoutMs);
    if (job) {
      if (input !== undefined) { failed(); return; }   // the gateway carries a script only
      void job.wait().then(job.outcome).then(r => res({ status: r.rc, stdout: decodeProbeOutput(r.stdout) ?? '',
        stderr: decodeProbeOutput(r.stderr) ?? '', startMs, endMs: Date.now() })).catch(failed);
      return;
    }
  } catch { failed(); return; }
  const out: Buffer[] = []; const err: Buffer[] = []; let done = false;
  const decoded = () => ({ stdout: decodeProbeOutput(Buffer.concat(out)) ?? '', stderr: decodeProbeOutput(Buffer.concat(err)) ?? '' });
  // The recipe can be killed mid-wave. On Linux keep an independent group deadline
  // even if this process disappears before its own timer runs.
  const watchdog = process.platform === 'linux' && typeof Bun !== 'undefined' ? Bun.which('timeout') : null;
  const args = sshArgs(host, script);
  const limitS = (timeoutMs + TERMINATE_TREE_KILL_WAIT_MS) / 1000;
  if (watchdog) args.unshift('--signal=KILL', String(limitS), 'ssh');
  const child = input === undefined
    ? spawn(watchdog ?? 'ssh', args, { detached: true, stdio: ['ignore', 'pipe', 'pipe'] })
    : spawn(watchdog ?? 'ssh', args, { detached: true, stdio: ['pipe', 'pipe', 'pipe'] });
  child.stdin?.on('error', () => { /* the machine hung up: its exit code says so */ });
  child.stdin?.end(input);
  // One check ends here, however long its server stays silent.
  let t = setTimeout(expire, timeoutMs);
  let due = startMs + timeoutMs, waited = false;
  async function expire() {
    if (done) return;
    // A blocked process fires this late, and before it reads what already arrived: 12-23 09:37 eleven servers had answered in 6 to 15 s and
    // were all written down as «timeout». Give the time that was lost back once, so the answer is read first.
    const late = Date.now() - due;
    if (!waited && late >= LATE_MS) { waited = true; due = Date.now() + Math.min(late, timeoutMs); t = setTimeout(expire, due - Date.now()); return; }   // HQ itself was late: the check gets the lost time back once
    done = true;
    const stopped = await terminateTree(child, { group: true, firstSignal: 'SIGKILL' });
    res({ status: null, ...decoded(), stderr: `${decoded().stderr}\ntimeout ${timeoutMs} ms ${stopped.errors.join(' ')}`, startMs, endMs: Date.now() });
  }
  child.stdout.on('data', b => { out.push(Buffer.from(b)); });
  child.stderr.on('data', b => { err.push(Buffer.from(b)); });
  child.on('error', e => { if (!done) { done = true; clearTimeout(t); res({ status: null, ...decoded(), stderr: e.message, startMs, endMs: Date.now() }); } });
  // Who ended it: a code cannot say (a remote check may end with 124 or 137 as well). The watchdog kills its whole group, itself included, so
  // the system reports a signal for it. An ssh that ended by itself comes back as a plain code, however late it ended or is read.
  child.on('close', (code, signal) => { if (!done) { done = true; clearTimeout(t);
    res({ status: signal ? null : code, ...decoded(), ...(signal ? { stderr: `${decoded().stderr}\ntimeout ${timeoutMs} ms (ended by ${signal})` } : {}), startMs, endMs: Date.now() }); } });
}

/** The health word of the same row follows the verdict at once. A hold of another kind keeps its own word and note. */
function healthBy(meta: WorldActor['meta'] | undefined, readiness: ReadinessRow): Record<string, unknown> {
  const note = notReadyNote({ ...meta, readiness }), mine = String(meta?.healthNote ?? '').startsWith(NOT_READY);
  if (note) return meta?.health === 'healthy' || (meta?.health === 'reserved' && mine) ? { health: 'reserved', healthNote: note } : {};
  return meta?.health === 'reserved' && mine ? { health: 'healthy', healthNote: null } : {};
}

/** The readiness rows onto the live world registry (owner rows · meta merge · one lock). */
export function liveWriteRows(rows: readonly { host: string; row: ReadinessRow }[], ledgerPath?: string, now = new Date()): number {
  const r = require('../../resource-ledger/resource-ledger.js') as typeof import('../../resource-ledger/resource-ledger.js');
  const wr = require('../../resource-ledger/world-registry.js') as typeof import('../../resource-ledger/world-registry.js');
  const path = ledgerPath ?? r.resourceLedgerPath();
  return r.decideWorldEvents(path, events => {
    const actors = wr.foldWorld(events, now).actors;
    return rows.flatMap(({ host, row }) => {
      const own = actors.filter(a => (a.kind === 'host' || a.kind === 'vm') && (a.host === host || a.id === `host:${host}` || a.id === `vm:${host}`));
      const a = own.find(x => x.kind === 'host') ?? own[0];
      const previous = readinessRowOf(a?.meta.readiness);
      if (previous && previous.probeHealthRevision === row.probeHealthRevision
        && Date.parse(previous.at) > Date.parse(row.at)) return [];
      // A periodic probe can straddle onboarding. Never replace a verdict from the new incarnation.
      if (row.probeHealthRevision !== undefined && a?.meta.registryHealthRevision !== undefined
        && row.probeHealthRevision !== a.meta.registryHealthRevision
        && previous?.probeHealthRevision === a.meta.registryHealthRevision) return [];
      const kind = (a?.kind ?? (row.kind === 'relay' ? 'vm' : 'host')) as 'host' | 'vm';
      const tags = Array.isArray(a?.meta.tags) ? a.meta.tags.filter((t): t is string => typeof t === 'string') : [];
      return { event: 'world-actor' as const, at: now.toISOString(), by: 'loop:heal/readiness',
        actor: { id: a?.id ?? `${kind}:${host}`, kind, mode: 'owner' as const, host, meta: { readiness: row, ...healthBy(a?.meta, row), ...(row.passed && { tags: measuredTags(tags, row.passed), capability: healMeasurements(row, a?.meta.capability) }) } } };
    });
  });
}
