import { mainPackScenes } from '../../land-graph/main-pack-scenes.js';
import type { MainReceiptFields } from '../../land-graph/receipt-rules.js';
import { tryAdvisoryFileLock } from '../../storage/advisory-file-lock.js';
import { spawnDeskRunner, processBorn, processIdentity } from './runner.js';
import { receiptProbePolicy, spotReceiptRoom } from '../host-readiness/receipt-roundtrip.js';
import { answeredByCheapCheck, noteCopies, cheapResult, cheapScript, cheapUnmeasured, noteWideCheck, coverageRepair, testJob } from './cheap-check.js';
import { runtimeRoot } from '../../instance/cli-bin.js';
import { MAIN_HOURLY, mainHourlyPass } from './main-hourly.js';
import { landedPrs, MAIN_SUITE, mainSuitePass, mainSuiteResult, mainSuiteScript, parseMainSuitePolicy, type MainSuitePorts } from './main-suite.js';
import { goalOfPr, redTestOf } from './main-repair-proof.js';
// kit/gate-desk live — the desk's IO: the kinds file, the guardian's room, the detached runner, and the executors
// (pregate-light · e4-evidence · sim-scene). Every heavy run goes to a remote host the desk picked from the guardian's room
// (gate-remote checkout · isolated test universe) — the HQ host only pushes the commit and reads the result (no local tests).
import { filesOfLanding, landedCsharp } from './landed-files.js';
import { reportTests } from '../../land-graph/train/known-tests.js';
import { reportBrokenMain } from '../../land-graph/train/parse-before-land.js';
import { judgeFleet } from './judge-fleet.js';
import { greenPregateSteps, loadReceiptDeltaPolicy, type PregateDeltaLink } from '../../cli/receipt-delta.js';
export type { PregateDeltaLink } from '../../cli/receipt-delta.js';
import { selectPregateDelta } from '../../cli/receipt-cli.js';
import type { SpawnSyncReturns } from 'node:child_process';
import { launchRemote, markCollected, pollRemote, runStates, type Pending, type RemoteHandle } from './detached.js';
import { activeHostLeaseId, readRemoteHostFacts, recordDeskHqNetworkCutIncident } from './remote-reap.js';
import { liveAvailabilityPolicy } from '../resource-facts/availability.js';
import { noLazyFetchEnv } from '../../git-fs/no-lazy-fetch.js';
import { loadPregateStepCheckpoints, packStepCheckpoints, parseStepCheckpointsFromStdout, changedUnderSteps, markPregateStopped, pregateStoppedAt, resumedMain, savePregateStepCheckpoints, STEP_CHECKPOINT_PREFIX, type PregateStep, type PregateStepCheckpoint } from './pregate-step-checkpoints.js';
export { loadPregateStepCheckpoints, parseStepCheckpointsFromStdout, savePregateStepCheckpoints, type PregateStepCheckpoint };
import { spotSignalOf } from './gone-host.js';
import { livePullSeats } from './pull-seats.js';
import { risks } from '../compute-grant/spot-risk.js';
import { gatewayHost, hqGateway } from '../compute-grant/spot-hq.js';
import { acceptPullReceipt, readPullReceipt, removePullEnvelope as revokeEnvelope, isPullHostActive, pollPullRun, stagePullEnvelope } from './pull.js';
import type { GateRemoteRunner } from '../../self-implement/gate-remote.js';
import { randomUUID, createHash } from 'node:crypto';
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { eventsSince } from './events-since.js';
import { hostname, cpus, loadavg } from 'node:os';
import { debug } from '../../debug/log.js';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { compareFailures } from './failure-compare.js';
import { besideBudgetSec, besideSelection, lightTimedOut, ownTestMaxSec, TESTS_BESIDE_JS } from './tests-beside.js';
import { ratchetTimeoutEvidence, RATCHET_TIMEOUT_JS, twoHostRatchetTimeout } from './ratchet-timeout.js';
import { observeJobQueue } from './queue-observation.js';
import { loadAlwaysRatchetPatterns } from '../../../scripts/ratchets/always-ratchets.js';
import { basename, dirname, join, resolve } from 'node:path';
import { gateTestBaseline } from '../../../scripts/lib/gate-test-env.js';
import { classifyGateEnvDeficit } from '../../self-implement/gate-env-retry.js';
import { spawnElanous, spawnElanousSync } from '../../instance/spawn-elanous.js';
import { makeJobScratch, removeJobScratch } from '../hand-workspace/index.js';
import { findSameHeadPregateReceipt, freshPregateReceiptIndex, listPregateReceiptDirs, readPregateReceipt, pregateLaneDir, pregateEvidenceDir, writePregateReceipt, type indexPregateReceiptDirs, type PregateLane } from '../receipt/index.js';
import { dispatchClaim, dispatchLaneRoom, handCompare, interruptAttempt, sameRunnerAlive, dispatchOnce, fileDeskStore, finish, isInfraOutcome, jobKindOutcomes, GATE_DESK_ACTOR, JOB_KIND_ZERO_SUCCESS, answerAskFromReceipt, answeredBySameHead, cancel, cancelStaleHeadJobs, heldWaitsWhy, launchZeroIncidents, matchesHostTags, nextLaunchZero, parseJobKinds, remoteInstallPwa, requeueBusy, stepWasKilled, submit, type SameHeadReceipt, type DeskStore, type LaunchZeroState, type RepeatedWhy, type DispatchReport, type Job, type JobKind, type JobKinds, type JobResult, type RoomHost, type PrHeadFacts } from './index.js';
export { stepWasKilled };
import { decideCapacity, latestRoom, leasedRoom, parseCapacityPolicy, parseCapLedger, planScale, unanswered, type CapacityDecision, type CapacityInput, type CapacityPorts, type CapacityPolicy, type CapRow, type LeaseCandidate, type ScalePlan, type ScaleState } from './capacity.js';

import { fileAgentMemory, readJsonl, type AgentCase } from '../../loop-agent/memory.js';
import { appendJournal, readJournal } from '../../loop-agent/journal.js';
import { butlerHome } from '../../judge-butler/memory.js';
import { makeInputFp, prFactsJobInput, prFactsJobParams, prFactsPolicyHash, validPrFactsResult, writeEnvelope, type PrFactsEnvelope } from '../pr-facts/envelope.js';
import { PR_FACTS_BEGIN, PR_FACTS_END } from '../pr-facts/worker.js';
import { factsToken, snapshotSources, publishFleetFacts } from '../pr-facts/fleet.js';
import { SHA40 } from '../smart-merge/delta.js';
import type { RemoteRunOutcome } from '../../self-implement/gate-remote.js';

import { withOpsValues, withOpsValuesText } from '../ops-values/reader.js';

const repoRoot = (): string => resolve(import.meta.dir, '../../..');
export const jobKindsPath = (root = repoRoot()): string => join(root, 'graphs', 'policies', 'job-kinds.yaml');
export const loadJobKinds = (path = jobKindsPath(), stateRoot?: string): JobKinds => {
  const raw = withOpsValuesText('job-kinds.yaml', readFileSync(path, 'utf8'), { stateRoot }); // DESK-LANE-CAP-FROM-LEDGER
  const kinds = parseJobKinds(raw);
  if (!kinds.desk.admission) throw new Error('Desk admission policy is required');
  return kinds;
};

/** HOST-HEALTH-ONE-WRITER-GUARDIAN: the desk's transport observations go to the guardian's one stream (never a health write). */
function observeHostLive(o: { host: string; signal: 'push' | 'ssh'; ok: boolean; rc: number | null; detail: string }): void {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const ob = require('../host-liveness/observations.js') as typeof import('../host-liveness/observations.js');
  ob.recordHostObservations([ob.hostObservation({ ...o, source: 'gate-desk', by: 'gate-desk' })]);
}
import { withPoolSplits, type PoolSplits } from '../resource-facts/check-pool.js';
import { gatePlacement, routeSkipReason } from './placement.js';
import { deskRoot } from './paths.js';
import '../ops-values/reader.js';
import { pregateKpiRow, type PregateKpiReceipt, type PregateKpiRow } from './index.js';
import { nobodyTook, type NobodyTookState } from './nobody-took.js';
import { loadCapacityPolicy as loadHostCapacity, type CapacityFact } from '../resource-facts/capacity.js';
import { loadTscRadiusPolicy, TYPE_CHECKER_FALLBACK } from '../tsc-radius/live.js';
import { effectiveReserveGb } from '../tsc-radius/slot-ledger.js';
import { hostRoom, type LaneHost } from '../stage-slots/index.js';
import { KNOB, resolveKnob, type KnobCarrier } from '../resource-facts/cap-knobs.js';
import { passRoom } from './pass-work.js';
export { deskRoot } from './paths.js';
export const liveDeskStore = (stateRoot: string): DeskStore => fileDeskStore(deskRoot(stateRoot));

/** Persist a mailbox disposition before acknowledging it; a retry repairs each ledger independently. */
export function recordDeskMailCase(stateRoot: string, address: string, id: number, sender: string, replied: boolean, nowMs: number): void {
  const memory = fileAgentMemory(stateRoot, 'gate-desk', 'TC');
  const ref = `msg:${id}`;
  const cases = readJsonl<AgentCase>(join(memory.root, 'cases.jsonl'), Number.MAX_SAFE_INTEGER);
  if (!cases.some(c => c.refs?.includes(ref) && c.subject === 'mailbox')) {
    memory.appendCase({ at: new Date(nowMs).toISOString(), kind: replied ? 'act' : 'folded', subject: 'mailbox',
      why: replied ? 'mail reply sent' : 'nonrequest folded', refs: [ref], decidedBy: address, supervisedBy: 'TC' });
  }
  if (replied && !readJournal(memory.root, 0, nowMs).some(row => row.action === 'mail-reply' && row.evidence.includes(ref))) {
    appendJournal(memory.root, [{ v: 1, at: new Date(nowMs).toISOString(), agent: 'gate-desk', status: 'acted', action: 'mail-reply',
      target: sender, what: 'mail reply sent', why: 'mailbox request', before: null, after: null, evidence: [ref], undo: null, source: 'case', by: address }]);
  }
}

// The radius is unknown until checkout. Budget the ordinary affected tsc, including
// fallback from tsgo. The remote ledger still decides admission for wider programs.
function freshMemAvailGb(fact: { readonly memAvailGb?: number | null; readonly loadAt?: string | null } | undefined, nowMs: number, maxAgeMs: number): number | undefined {
  const availableGb = fact?.memAvailGb;
  const age = nowMs - Date.parse(fact?.loadAt ?? '');
  if (!(age >= 0 && age <= maxAgeMs) || availableGb == null || !Number.isFinite(availableGb) || availableGb < 0) return undefined;
  return availableGb;
}

export function pregateTscRoom(room: readonly RoomHost[], facts: ReadonlyMap<string, CapacityFact>, nowMs: number, store?: DeskStore): RoomHost[] {
  const { slots } = loadTscRadiusPolicy();
  const maxAgeMs = loadHostCapacity().maxFactAgeMin * 60_000;
  return room.map(h => {
    const fact = facts.get(h.host.toLowerCase()) ?? facts.get(h.host);
    const availableGb = freshMemAvailGb(fact, nowMs, maxAgeMs);
    if (availableGb === undefined) return h;
    const total = (fact?.guardian?.capacity as { memGb?: unknown } | undefined)?.memGb;
    // Without a measured total, keep the full reserve.
    const reserveGb = typeof total === 'number' && Number.isFinite(total) && total > 0 && total >= availableGb
      ? effectiveReserveGb({ totalGb: total, availableGb }, slots) : slots.memReserveGb;
    const tscSlots = Math.max(0, Math.floor((availableGb - reserveGb) / slots.gb.affected));
    if (!tscSlots) store?.event({ ev: 'pregate-tsc-memory-short', host: h.host, availableGb, reserveGb, needGb: slots.gb.affected });
    return { ...h, tscSlots, memAvailGb: availableGb };
  });
}

import type { HostFact } from '../resource-facts/types.js';
import { hqNetworkDegraded } from '../resource-facts/availability.js';
import type { GateRemoteSettings } from '../../self-implement/gate-remote.js';
import { deskHostSlots } from './host-slots.js';
import { capabilityView, measuredTags } from '../host-readiness/capability.js';
import { NO_TYPE_ROOM, toolMissingWhy } from '../../ux-sim/sim-world/scene-tools.js';
import { NO_BRAIN_ROAD } from '../../land-graph/smart-merge/head-move-receipt.js';
import { readLargeJson } from '../large-json.js';

function remoteSlotCap(settings: GateRemoteSettings, stateRoot: string, host: string) {
  return deskHostSlots(settings, Date.now(), liveDeskStore(stateRoot)).capOf(host);
}

const tagsOf = (f: HostFact, nowMs: number): string[] => measuredTags(f.tags ?? [], capabilityView(f, nowMs).capabilities);

function roomWithFacts(room: readonly RoomHost[], nowMs: number, lane?: string, store?: DeskStore, stateRoot?: string, facts?: readonly HostFact[]): RoomHost[] {
  const rf = require('../resource-facts/index.js') as typeof import('../resource-facts/index.js');
  const byHost = new Map((facts ?? rf.resourceFacts({ now: new Date(nowMs) }).hosts).map((f) => [f.host.toLowerCase(), f] as const));
  const maxAgeMs = loadHostCapacity().maxFactAgeMin * 60_000;
  const admitted = lane === 'pregate' ? spotReceiptRoom(room, byHost, stateRoot ?? effectiveStateRoot(), nowMs) : room;
  const rows = lane === 'pregate' ? pregateTscRoom(admitted, byHost, nowMs, store) : admitted;
  return rows.map((h) => {
    const f = byHost.get(h.host.toLowerCase());
    const memAvailGb = freshMemAvailGb(f, nowMs, maxAgeMs) ?? h.memAvailGb;
    const capacity = f?.guardian?.capacity as { memGb?: unknown; memTotalGb?: unknown } | undefined;
    const total = f?.spotProfile?.ramGiB ?? capacity?.memTotalGb ?? capacity?.memGb;
    const memTotalGb = typeof total === 'number' && Number.isFinite(total) && total > 0 ? total : undefined;
    const toolchain = f?.readiness?.toolchain?.tools;
    return f ? { ...h, memTotalGb, hq: f.hq, fleet: f.roles.includes('hand'), roles: f.roles, tags: tagsOf(f, nowMs), ...(memAvailGb !== undefined ? { memAvailGb } : {}), ...(toolchain ? { toolchain } : {}) } : { ...h, memTotalGb: undefined, tags: undefined };
  });
}

/** The last look at one host's prescription: how far the shared ledger was read, and the newest row of this host in it. */
interface OverloadMark { readonly size: number; readonly latest?: Record<string, unknown> }

/**
 * One open prescription for an overloaded host in the guardian's ledger, closed when the host cools. This stands on the way of every
 * placement, so it never waits and never throws: a held lock, an unreadable row or a full disk leaves the room as it was measured,
 * with one event row. The mark keeps the read short: only what the ledger gained since the last look is read, so a prescription
 * that somebody else closed is seen too.
 */
function noteOverload(store: DeskStore, host: string, overloaded: boolean, why: string): void {
  let release: (() => void) | null = null;
  try {
    const hash = createHash('sha256').update(host).digest('hex');
    const marker = join(store.root, 'overload-prescriptions', `${hash}.json`);
    if (!overloaded && !existsSync(marker)) return;
    mkdirSync(dirname(marker), { recursive: true });
    release = tryAdvisoryFileLock(`${marker}.lock`);
    if (!release) return; // another pass writes it now
    const policy = (require('../coord-homeostasis/live.js') as typeof import('../coord-homeostasis/live.js')).loadHomeostasisPolicy();
    const ledger = join(dirname(store.root), policy.ledger);
    const key = `gate-desk:${host}:load`;
    let mark: OverloadMark = { size: 0 };
    try { const m = JSON.parse(readFileSync(marker, 'utf8')) as OverloadMark; if (Number.isSafeInteger(m?.size) && m.size >= 0) mark = m; } catch { /* no mark yet, or a torn one: read from the start */ }
    const size = statSync(ledger, { throwIfNoEntry: false })?.size ?? 0;
    if (size < mark.size) mark = { size: 0 }; // the ledger was replaced
    let { latest } = mark, torn = false, read = mark.size;
    if (size > mark.size) {
      const bytes = Buffer.alloc(size - mark.size), fd = openSync(ledger, 'r');
      try { readSync(fd, bytes, 0, bytes.length, mark.size); } finally { closeSync(fd); }
      read += bytes.lastIndexOf(10) + 1; // a last row without its end is read again next time
      torn = read < size;
      const text = bytes.toString('utf8');
      for (const line of text.split('\n')) {
        if (!line.includes(key)) continue;
        try { const row = JSON.parse(line) as Record<string, unknown>; if (row?.key === key) latest = row; } catch { /* a half-written row says nothing */ }
      }
    }
    const at = new Date().toISOString(), open = latest?.state === 'open';
    let row: Record<string, unknown> | undefined;
    if (overloaded && !open) {
      const load = policy.infra.classes.load;
      row = { v: 1, finding: `${key}@${at}-${randomUUID()}`, key, kind: 'infra', agent: '-', address: '-', host, sign: 'load', why,
        action: load.prescribe, restorer: policy.restorer, deputy: policy.deputy, openedAt: at,
        deadline: new Date(Date.parse(at) + load.deadlineMin * 60_000).toISOString(), state: 'open', at };
    } else if (!overloaded && open) row = { ...latest, state: 'self-healed', at, verifyWhy: 'host load returned below load_line' };
    if (row) {
      mkdirSync(dirname(ledger), { recursive: true });
      appendFileSync(ledger, `${torn ? '\n' : ''}${JSON.stringify(row)}\n`); // never glued to a half-written row
      latest = row;
    }
    if (!overloaded) rmSync(marker, { force: true });
    else if (row || read !== mark.size) writeFileSync(marker, JSON.stringify({ size: read, latest } satisfies OverloadMark)); // our own row is read again next time and says the same
  } catch (error) {
    try { store.event({ ev: 'overload-prescription-failed', host, why: String(error).slice(0, 200) }); } catch { /* the disk that failed may be the one for events */ }
  } finally { try { release?.(); } catch { /* the lock goes with the process */ } }
}

/**
 * Pure: one lane's room per host — hostRoom under the host's own headroom, bounded by its gate-remote slot cap (flock slots ON the
 * host · shared with the land / pregate runs) · hosts without room dropped. GUARDIAN-CAPACITY-KNOBS-IN-LEDGER: a host's ledger
 * load_line overrides the YAML overload line. The YAML scale_headroom sets the capacity share below that line.
 */
export function laneRoomByHost(laneHosts: readonly LaneHost[], headroom: number, overloadLine: number, slotCapOf: (host: string) => number,
  knobs: (host: string) => KnobCarrier | undefined, pregateStore?: DeskStore, skipped?: Record<string, string>, lane?: string): { host: string; free: number; slotCap: number }[] {
  // GATE-DESK-UNDERFILL-1209: measured room and slot pool travel apart — dispatchLaneRoom takes the desk's runs off the pool only
  return laneHosts.map((h) => {
    const slotCap = slotCapOf(h.host);
    if (h.seatsReadable === false || !Number.isFinite(h.active) || h.active < 0 || (h.capacity !== null && (!Number.isFinite(h.capacity) || h.capacity < 0)) || !Number.isFinite(slotCap) || slotCap < 0) {
      if (skipped) skipped[h.host] = 'seats unread';
      return { host: h.host, free: 0, slotCap: 0 };
    }
    const line = resolveKnob(knobs(h.host), KNOB.loadLine, overloadLine).value;
    const overloaded = h.ncpu && h.ncpu > 0 && h.load1 != null && h.load1 / h.ncpu > line;
    if (overloaded) {
      pregateStore?.event({ ev: 'host-overload', host: h.host, lane: 'pregate', room: 0, load1: h.load1, ncpu: h.ncpu, load_line: line, why: 'load per CPU exceeds load_line' });
    }
    if (pregateStore && h.ok && h.ncpu != null && h.ncpu > 0 && h.load1 != null && Number.isFinite(h.load1))
      noteOverload(pregateStore, h.host, !!overloaded, `load per CPU exceeds load_line (${h.load1}/${h.ncpu} > ${line})`);
    const free = Math.min(hostRoom({ ...h, overloadLine: line }, { slotsPerHost: null, headroom, roomBasis: 'capacity', overloadLine: line, testReserve: lane === 'test-run' }), slotCap);
    if (skipped && free <= 0) skipped[h.host] = !h.ok ? routeSkipReason(h.why) : overloaded ? 'overloaded' : !Number.isFinite(h.load1) || !Number.isFinite(h.ncpu) ? 'stale facts' : h.capacity !== null && h.active >= h.capacity ? (h.ncpu! * headroom - h.load1! >= 1 ? 'lease-held' : 'overloaded') : 'room-0';
    return { host: h.host, free, slotCap: lane === 'test-run' ? Math.min(slotCap, free) : slotCap };
  }).filter((h) => h.free > 0);
}

/** The guardian's room for one lane: route-purpose hosts × hostRoom (measured load · RES host-slot leases · scale_headroom). */
export function liveRoom(lane: string, nowMs = Date.now(), stateRoot?: string, store?: DeskStore, skipped?: Record<string, string>, inputs?: {
  laneHosts: readonly LaneHost[];
  facts?: readonly HostFact[];
  settings: GateRemoteSettings;
}, unread?: { value: boolean }): RoomHost[] {
  let laneHosts: readonly LaneHost[] | undefined;
  try {
    const sl = require('../stage-slots/live.js') as typeof import('../stage-slots/live.js');
    const g = require('../../guardian-agent/def.js') as typeof import('../../guardian-agent/def.js');
    const gr = require('../../self-implement/gate-remote.js') as typeof import('../../self-implement/gate-remote.js');
    const { getUserConfig } = require('../../user-config/reader.js') as typeof import('../../user-config/reader.js');
    const settings = inputs?.settings ?? (() => { try { return gr.resolveGateRemoteSettings(getUserConfig().gateRemote); } catch { return gr.resolveGateRemoteSettings(undefined); } })();
    const headroom = g.gp('scale_headroom');
    const overloadLine = g.gp('host_load_per_cpu_max');
    laneHosts = inputs?.laneHosts ?? sl.liveLaneHosts(lane, nowMs);
    const rf = require('../resource-facts/index.js') as typeof import('../resource-facts/index.js');
    const facts = inputs?.facts ?? rf.resourceFacts({ now: new Date(nowMs), fresh: true }).hosts;
    const { capOf, factOf } = deskHostSlots(settings, nowMs, store ?? liveDeskStore(stateRoot ?? effectiveStateRoot()), facts);
    const base = passRoom(laneRoomByHost(laneHosts, headroom, overloadLine, capOf, factOf, lane === 'pregate' ? store : undefined, skipped, lane));
    // GATE-DESK 2b: active hosts the guardian leased for this lane (room row) that the stage-slots room does not list yet
    const known = new Set(laneHosts.map((h) => h.host));
    const ledgerPath = capacityLedgerPath(stateRoot ?? effectiveStateRoot());
    const capRows = unread
      ? readSeatCapRows(ledgerPath, lane, (bad) => reportBadCapLine(store, ledgerPath, bad.line, bad.why))
      : readCapRows(ledgerPath);
    const leased = leasedRoom(latestRoom(capRows), lane, known)
      .map((h) => { const cap = capOf(h.host); return { ...h, free: Math.min(h.free, cap), slotCap: Math.min(h.free, cap) }; });
    return roomWithFacts([...base, ...leased], nowMs, lane, store, stateRoot, facts);
  } catch {
    if (unread) unread.value = true;
    if (skipped) for (const h of laneHosts ?? inputs?.laneHosts ?? []) skipped[h.host] = 'seats unread';
    return [];
  }
}
const effectiveStateRoot = (): string => (require('../../instance/resolve.js') as typeof import('../../instance/resolve.js')).effectiveInstanceRoot();

const cliEntry = (): string => process.argv[1] ?? join(repoRoot(), 'bin', 'elanous.mjs');

/** Read the guardian's fresh `test` stage cap & host order (null when stale/absent). */
function readLiveTestSlots(nowMs: number, stateRoot: string): { cap: number; hostOrder: string[] } | null {
  try {
    const sl = require('../stage-slots/live.js') as typeof import('../stage-slots/live.js');
    return sl.liveTestSlots({ now: nowMs, stateRoot });
  } catch { return null; }
}

/** A pull result is durable at HQ even when the worker has since disappeared. */
function completedPullResult(stateRoot: string, job: Job): boolean {
  if (!job.remoteRun || (job.remoteRun.transport !== 'pull' && job.remoteRun.transport !== 'gateway')) return false;
  const receipt = readPullReceipt(stateRoot, job.remoteRun.id);
  return !!receipt && receipt.jobKey === job.key && receipt.attempt === job.attempt
    && receipt.host === job.host && receipt.head === job.params.head;
}

export function interruptSpotJobs(stateRoot: string, host: string, nowMs: number) {
  const store = liveDeskStore(stateRoot);
  const runnerHost = hostname();
  for (const job of store.open()) {
    if (job.status !== 'running' || job.host !== host) continue;
    interruptAttempt(store, job, {
      nowMs, runnerHost, alive: pid => pidAliveHere(pid, runnerHost), processBorn,
      completedRemote: current => completedPullResult(stateRoot, current),
      kill: pid => { if (pid !== process.pid) process.kill(pid, 'SIGTERM'); },
      revoke: current => { if (current.remoteRun) revokeEnvelope(stateRoot, current.remoteRun.id); },
    });
  }
}

const countWhys = (whys: readonly string[]) => whys.reduce<Record<string, number>>((out, why) => { out[why] = (out[why] ?? 0) + 1; return out; }, {});

export function liveDispatchRoom(stateRoot: string, nowMs: number, store?: DeskStore, inputs?: Parameters<typeof liveRoom>[5],
  /** performance.now() at the moment `nowMs` was read: a pass asks the clouds and waits for its lock before it comes here */ started?: number) {
  const poolSplits: PoolSplits = new Map();
  const testSlots = readLiveTestSlots(nowMs, stateRoot);
  const cheapSlots = (require('../stage-slots/live.js') as typeof import('../stage-slots/live.js')).liveDeskStageSlots('cheap-check', { now: nowMs, stateRoot });
  const place = gatePlacement(nowMs, store ?? liveDeskStore(stateRoot), stateRoot, undefined, undefined, started);
  // Keep closed hosts out of scheduling (including avoid relaxation), but retain their lane's evidence.
  const closed = new Map<string, Record<string, string>>();
  const offered = new Map<string, ReadonlySet<string>>();
  const unreadRooms = new Set<string>();
  return {
    spotSignal: (host: string) => spotSignalOf(stateRoot, host),
    pullSeats: () => livePullSeats(nowMs),
    completedRemote: (job: Job) => completedPullResult(stateRoot, job),
    revoke: (job: Job) => { if (job.remoteRun) revokeEnvelope(stateRoot, job.remoteRun.id); },
    place: (request: Parameters<typeof place>[0]) => {
      const skipped = { ...closed.get(request.purpose), ...request.skipped };
      // A judge can also offer a host through its separate fleet pool.
      for (const { host } of request.candidates) delete skipped[host];
      return withPoolSplits(poolSplits, () => place({ ...request, skipped }));
    },
    room: (lane: string) => {
      const skipped: Record<string, string> = {};
      closed.set(lane, skipped);
      const unread = { value: false };
      const room = withPoolSplits(poolSplits, () => liveRoom(lane, nowMs, stateRoot, store, skipped, inputs, unread));
      if (unread.value) unreadRooms.add(lane); else unreadRooms.delete(lane);
      offered.set(lane, new Set(room.map(h => h.host)));
      return room;
    },
    // Every machine that has what the kind needs and that the lane did not offer. Lane-wide reasons say nothing about this kind's wait.
    closedTo: (lane: string, kind: Pick<JobKind, 'requiredHostTag' | 'excludedHostTag'>) => {
      const rf = require('../resource-facts/index.js') as typeof import('../resource-facts/index.js');
      const { busyWhy, loadCapacityPolicy } = require('../resource-facts/capacity.js') as typeof import('../resource-facts/capacity.js');
      const policy = loadCapacityPolicy(), why = closed.get(lane) ?? {}, given = offered.get(lane) ?? new Set<string>();
      return countWhys(rf.resourceFacts({ now: new Date(nowMs) }).hosts.filter(f => !f.hq && !given.has(f.host) && matchesHostTags(kind, measuredTags(f.tags ?? [], capabilityView(f, nowMs).capabilities)))
        .map(f => f.health !== 'healthy' ? f.health : busyWhy(f, policy) ? 'overloaded' : why[f.host] ?? 'not in this lane'));
    },
    unreadRoomHosts: (lane: string) => Object.entries(closed.get(lane) ?? {}).filter(([, why]) => why === 'seats unread').map(([host]) => host),
    roomUnread: (lane: string) => unreadRooms.has(lane),
    roomClosed: (lane: string) => unreadRooms.has(lane) ? {} : closed.get(lane) ?? {},
    /** Why the lane's hosts are closed; with `kind`, only the hosts that carry the tags the kind needs. */
    roomZero: (lane: string, kind?: JobKind) => {
      const shut = Object.entries(closed.get(lane) ?? {});
      const capable = kind && shut.length ? new Set((require('../resource-facts/index.js') as typeof import('../resource-facts/index.js')).resourceFacts({ now: new Date(nowMs) }).hosts
        .filter(f => matchesHostTags(kind, tagsOf(f, nowMs))).map(f => f.host.toLowerCase())) : null;
      return shut.filter(([host]) => !capable || capable.has(host.toLowerCase())).reduce<Record<string, number>>((out, [, why]) => { out[why] = (out[why] ?? 0) + 1; return out; }, {});
    },
    laneCap: (lane: string) => lane === 'cheap-check' ? cheapSlots?.cap ?? 0 : lane === 'pregate' ? testSlots?.cap ?? null : null,
    laneHostOrder: (lane: string) => lane === 'pregate' ? testSlots?.hostOrder ?? null : null,
  };
}

export { eventsSince };

/** STAGE-SLOTS-BY-PRESSURE (`test` stage): emit one `test` signal row per desk pass (fail-open). */
export function recordTestStageSignal(store: DeskStore, report: DispatchReport, stateRoot: string, nowMs: number, capOverride: number | null, hostRoom: Readonly<Record<string, number | string>> = {}): boolean {
  try {
    const sl = require('../stage-slots/live.js') as typeof import('../stage-slots/live.js');
    const si = require('../stage-slots/index.js') as typeof import('../stage-slots/index.js');
    const sigPath = sl.stageSignalsPath(stateRoot);
    const prevRows = si.stageSignals(sl.readStageSignals(sigPath), 'test');
    const sinceMs = prevRows.at(-1)?.at ?? nowMs - 5 * 60_000;
    const jobs = store.list();
    let done = 0;
    let timeouts = 0;
    let overloads = 0;
    const reportedRoom = report.pregateRoom ?? [];
    const hasReportedRoom = reportedRoom.length > 0;
    const knownHosts = new Set((hasReportedRoom ? reportedRoom.map(h => h.host) : Object.keys(hostRoom)).map(h => h.toLowerCase()));
    const openHosts = new Set((hasReportedRoom ? reportedRoom : Object.entries(hostRoom).map(([host, value]) => ({ host, free: typeof value === 'number' ? value : value === 'overloaded' ? 0 : 1 })))
      .filter(h => Number.isFinite(h.free) && h.free > 0).map(h => h.host.toLowerCase()));
    const hostLoss: Record<string, number> = {};
    const closedHostLoss = (host: string | undefined): boolean => {
      if (!host || knownHosts.size === 0 || openHosts.has(host.toLowerCase()) || (!hasReportedRoom && !knownHosts.has(host.toLowerCase()))) return false;
      hostLoss[host] = (hostLoss[host] ?? 0) + 1;
      return true;
    };
    // STAGE-SLOTS-TICK-TIMEOUT-BUSY: a desk `busy` (the remote flock was full · the job requeued · nothing measured or lost) is the desk's own
    // over-launch signal — counted apart (`desk-busy` is no conflict class) and never a global test conflict.
    let deskBusy = 0;
    const seenSignalJobs = new Set<string>();
    for (const j of [...(report.pregateRequeued ?? []), ...jobs]) {
      if (seenSignalJobs.has(j.key)) continue;
      seenSignalJobs.add(j.key);
      if (j.kind !== 'pregate-light') continue;
      const endedMs = j.endedAt ? Date.parse(j.endedAt) : NaN;
      if (!Number.isFinite(endedMs) || endedMs <= sinceMs || endedMs > nowMs) continue;
      if (j.status === 'done' && j.result?.rc === 0) { done++; continue; }
      const why = `${j.result?.why ?? ''} ${j.result?.outTail ?? ''}`;
      // GATE-DESK-INFRA-REQUEUE: an infra outcome (push to a host without a mirror · a dead runner) is a host-setup defect the
      // desk retries elsewhere — not load. 12-07 it read as host-overload and held the test cap at 1 with room 24.
      if (isInfraOutcome(j)) continue;
      const timeout = j.status === 'lost' || /\b(?:timeout|etimedout)\b|timed\s*out|changed-tsc=124\b/iu.test(why);
      const overload = !timeout && j.status === 'failed' && /overload/iu.test(why);
      if (timeout) { if (!closedHostLoss(j.host)) timeouts++; }
      else if (overload) { if (!closedHostLoss(j.host)) overloads++; }
      else if (j.status === 'failed' && /busy/iu.test(why)) deskBusy++;
    }
    try {
      const evPath = join(deskRoot(stateRoot), 'events.jsonl');
      if (existsSync(evPath)) {
        for (const line of eventsSince(evPath, sinceMs, undefined, 'placement').split('\n')) {
          if (!line.trim()) continue;
          try {
            const ev = JSON.parse(line) as { ev?: string; key?: string; at?: string };
            const atMs = ev.at ? Date.parse(ev.at) : NaN;
            if (!Number.isFinite(atMs) || atMs <= sinceMs || atMs > nowMs) continue;
            // GUARDIAN-SLOT-STALE-GH-BUDGET (12-18 13:54 KST: test cap pinned at floor 6 «충돌 거절 81% (13/16)» with 22 waiting and host
            // room 22): `host-overload` events are a host STATE the room read writes on every desk pass (laneRoomByHost · minih 18–30/14 ·
            // minim5 — both already reserved, outside the lane) — that host already gives room 0. Counting each pass as a lost pregate
            // was a loss with no run behind it (one hot host = 1–3 «losses» per pass) → the down rule held the floor. A real overload
            // loss is a pregate job that FAILED on overload (the job loop above); the state stays in the desk events only.
            if (ev.ev === 'busy' && typeof ev.key === 'string' && /^pregate-light-/.test(ev.key)) deskBusy++;
          } catch { /* ignore torn events.jsonl line */ }
        }
      }
    } catch { /* ignore unreadable events.jsonl */ }
    const refused: Record<string, number> = {};
    if (timeouts > 0) refused['pregate-timeout'] = timeouts;
    if (overloads > 0) refused['host-overload'] = overloads;
    if (deskBusy > 0) refused['desk-busy'] = deskBusy;
    const waiting = report.queued['pregate-light']?.count ?? 0;
    const runningPregate = jobs.filter((j) => j.kind === 'pregate-light' && j.status === 'running').length;
    const launchedPregate = report.launched.filter((l) => l.kind === 'pregate-light').length;
    const priorRunningPregate = Math.max(0, runningPregate - launchedPregate);
    const cap = capOverride ?? (typeof report.room.pregate === 'number' ? report.room.pregate + priorRunningPregate : Math.max(runningPregate, liveRoom('pregate', nowMs, stateRoot).reduce((s, h) => s + h.free, 0)));
    const waitMinutes = jobs.filter(j => j.kind === 'pregate-light' && j.status === 'queued')
      .flatMap(j => si.queueAgeMinutes(nowMs, j.queuedAt));
    return sl.recordStageSignal(si.testSignalOf({ waiting, cap, done, refused, waitMinutes, hostLoss }, new Date(nowMs)), { path: sigPath });
  } catch { return false; }
}

/** LAND-REHOME-NO-REGATE-GREEN: the seat-state same-head GREEN read (kit/receipt) for the desk's answer check · unreadable → none. */
export function liveSameHeadGreen(io: { seatState?: string; list?: typeof indexPregateReceiptDirs } = {}): (pr: number, head: string) => SameHeadReceipt | null {
  let seatState: string | null = null;
  try { seatState = (require('../../loop-agent/bodies/run-lifecycle-shared.js') as typeof import('../../loop-agent/bodies/run-lifecycle-shared.js')).seatStateRoot(); } catch { seatState = null; }
  if (io.seatState) seatState = io.seatState;
  // A pass asks once per queued job. Listing the whole receipt folder each time took 7.5 of the 11 s of a pass with 390 jobs (12-23).
  const dirs = freshPregateReceiptIndex(() => seatState!, io.list ? { list: io.list } : {});
  return (pr, head) => {
    if (!seatState) return null;
    try {
      const r = findSameHeadPregateReceipt(seatState, pr, head, { dirs });
      return r ? { dir: r.dir, mtimeMs: typeof r.mtimeMs === 'number' ? r.mtimeMs : null, localRaw: [r.dir, r.rawDir].some((d) => !!d && existsSync(join(d, 'focused.raw'))) } : null;
    } catch { return null; }
  };
}

/** PREGATE-STALE-HEAD-AUTOCANCEL: the shared open-PR snapshot (gh-governor · file only, no GitHub call) as desk facts · older than
 *  the governor's snapshot.stale_max_sec, or unreadable → null (the desk cancels nothing). `target` defaults to the land repo. */
export function liveDeskPrHeads(stateRoot: string, nowMs: number, target?: { slug: string | null }, accept?: (p: import('../gh-governor/open-pr-snapshot.js').OpenPrRecord) => boolean): PrHeadFacts | null {
  try {
    const g = require('../gh-governor/index.js') as typeof import('../gh-governor/index.js');
    const snap = require('../gh-governor/open-pr-snapshot.js') as typeof import('../gh-governor/open-pr-snapshot.js');
    const pol = g.liveGhGovernorPolicy();
    if (!pol) return null;
    const slug = target ? target.slug : ((require('../../loop-agent/v3/scale-dispatch.js') as typeof import('../../loop-agent/v3/scale-dispatch.js')).capsuleRepoContext().env?.GH_REPO ?? null);
    const f = snap.readOpenPrSnapshotFile(stateRoot, { slug });
    if (!f || f.fetchedAt > nowMs || nowMs - f.fetchedAt > pol.snapshot.staleMaxSec * 1000) return null; // not-policy: unit conversion
    const heads = new Map<number, string | null>();
    for (const p of f.prs) if (Number.isInteger(p.number) && (!accept || accept(p))) heads.set(p.number, typeof p.headRefOid === 'string' && /^[a-f0-9]{40}$/iu.test(p.headRefOid) ? p.headRefOid : null);
    for (const k of f.skipped ?? []) if (!heads.has(k.number)) heads.set(k.number, null);
    const files = new Map<number, readonly { path: string }[]>();
    for (const p of f.prs) if ((!accept || accept(p)) && Array.isArray(p.files)
      && (p.changedFiles === undefined || (Number.isInteger(p.changedFiles) && p.changedFiles === p.files.length))) files.set(p.number, p.files);
    return { fetchedAtMs: Math.min(f.askedAt ?? f.fetchedAt, f.fetchedAt), heads, files };
  } catch { return null; }
}

/** The `eln job submit` door: a same-head receipt answers a tokenless re-ask (PREGATE-REREQUEST-INTENT-TOKEN), else the desk submit ·
 *  either way an ask for a PR then cancels that PR's live jobs the open-PR snapshot calls stale (PREGATE-STALE-HEAD-AUTOCANCEL ·
 *  idempotent · unreadable facts = nothing). `find` / `target` / `kill` are the boundaries (defaults = live). */
export function liveSubmitAsk(store: DeskStore, kinds: JobKinds, stateRoot: string, input: { kind: string; by: string; params: Readonly<Record<string, string>> }, nowMs: number,
  o: { find?: (pr: number, head: string) => SameHeadReceipt | null; target?: { slug: string | null }; kill?: (pid: number) => void } = {}):
  { answered: { receipt: string; why: string; job: Job } | null; submitted: ReturnType<typeof submit> | null; staleCancelled: Array<{ key: string; why: string }> } {
  const answered = input.kind === 'pregate-light' && input.params.merged === 'true' && SHA40.test(input.params.on_main ?? '') ? null : answerAskFromReceipt(store, kinds, input, o.find ?? liveSameHeadGreen(), nowMs);
  const submitted = answered ? null : submit(store, kinds, input, nowMs);
  const pr = Number(input.params.pr);
  let staleCancelled: Array<{ key: string; why: string }> = [];
  if (kinds.kinds.get(input.kind)?.cancelStaleHead && Number.isInteger(pr) && pr > 0) {
    try { staleCancelled = cancelStaleHeadJobs(store, kinds, () => liveDeskPrHeads(stateRoot, nowMs, o.target), nowMs, hostname(), o.kill ?? ((pid) => { process.kill(pid, 'SIGTERM'); }), pr); } catch { staleCancelled = []; }
  }
  return { answered, submitted, staleCancelled };
}

export function deskRegistryHosts(nowMs: number): ReadonlySet<string> {
  try {
    const rf = require('../resource-facts/index.js') as typeof import('../resource-facts/index.js');
    const schema = rf.loadHostTagSchema();
    const selector = schema.topics['gate-desk']?.select.trim();
    if (!selector) return new Set<string>();
    const hosts = rf.resourceFacts({ now: new Date(nowMs) }).hosts
      .filter((host) => host.source === 'ledger')
      .map((host) => ({ ...host, tags: host.tags ?? [], state: host.state ?? 'active', registryHealth: host.registryHealth ?? schema.defaultSelectorHealth }));
    return new Set(rf.selectFrom(hosts, selector, schema).map((host) => host.host));
  } catch { return new Set<string>(); }
}

/** One desk pass in this process (the gate-desk trigger graph's node · `eln job dispatch`). Never waits on a run. */
export function liveDispatch(stateRoot: string, nowMs = Date.now(), boundary?: { room?(lane: string): readonly RoomHost[]; launch(job: Job): number | null; laneCap?(lane: string): number | null; sameHead?: typeof liveSameHeadGreen; mainSuite?: MainSuitePorts; sceneTools?(job: Job): readonly string[]; spotSignal?: ReturnType<typeof liveDispatchRoom>['spotSignal'] }): DispatchReport {
  const startedMs = Date.now();
  return onePass(stateRoot, () => {
    // Before the lock: a slow cloud answer delays this pass only, up to its limit, and never blocks a claim.
    const leavingAsk = boundary ? null : (require('../../res-graphs/spot-leaving-ask.js') as typeof import('../../res-graphs/spot-leaving-ask.js'))
      .askLeavingSpots(stateRoot, nowMs, liveDeskStore(stateRoot).open());
    // The servers with running checks are asked here too: one that does not answer costs 15 s, and every claim waited for them.
    const answers = ((): RunAnswers | Error => { try { return boundary ? {} : askRuns(stateRoot); } catch (e) { return e instanceof Error ? e : new Error(String(e)); } })();
    // Serialize the agent, reflex trigger and CLI across the room read and claims.
    return liveDeskStore(stateRoot).withLock('dispatch-pass', () => dispatchPass(stateRoot, nowMs, boundary, leavingAsk, answers, startedMs));
  }) ?? { at: new Date(nowMs).toISOString(), skipped: 'another pass is running', reaped: [], launched: [], queued: {}, running: 0, room: {}, removed: 0 };
}

type RunAnswers = Readonly<Record<string, 'running' | 'ended'>>;
const askedRunsPath = (stateRoot: string): string => join(deskRoot(stateRoot), 'asked-runs.json');

/** One question to every server with a running remote check, all at once. One that does not answer takes 15 s, so nobody asks under the lock every claim
 *  waits for. The answers stand under the id of the run, and a new start has a new id: what ended or began again meanwhile has no answer here. */
function askRuns(stateRoot: string): RunAnswers {
  const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch { return false; } };
  const byHost = new Map<string, string[]>();
  for (const j of liveDeskStore(stateRoot).open()) {
    if (j.status !== 'running' || !j.host || !j.remoteRun || j.remoteRun.transport || j.runner?.state === 'cancel-pending') continue;
    if (sameRunnerAlive(j.runner, { runnerHost: hostname(), alive, processBorn })) continue;
    byHost.set(j.host, [...byHost.get(j.host) ?? [], j.remoteRun.id]);
  }
  if (!byHost.size) return {};
  const sec = Number((parseYaml(readFileSync(pregateLightPolicyPath(), 'utf8')) as { detached_ssh_seconds?: unknown }).detached_ssh_seconds);
  if (!(sec > 0)) throw new Error('pregate-light.yaml: detached_ssh_seconds');
  const answers = Object.fromEntries(runStates(byHost, sec));
  try {
    const file = askedRunsPath(stateRoot), tmp = `${file}.${process.pid}.tmp`;
    mkdirSync(dirname(file), { recursive: true }); writeFileSync(tmp, JSON.stringify(answers)); renameSync(tmp, file);
  } catch { /* a claim then knows no answers, and every run keeps its seat */ }
  return answers;
}

/** The answers for the jobs as the ledger has them now. A run whose result comes to HQ by itself (pull, gateway) is read from its file. */
function answeredStates(stateRoot: string, jobs: readonly Job[], answers: RunAnswers): ReadonlyMap<string, 'running' | 'ended'> {
  const states = new Map<string, 'running' | 'ended'>();
  for (const { key, remoteRun: run } of jobs) {
    if (!run) continue;
    const state = run.transport === 'pull' || run.transport === 'gateway' ? readPullReceipt(stateRoot, run.id) ? 'ended' : undefined : answers[run.id];
    if (state) states.set(key, state);
  }
  return states;
}

/** What a claim knows without asking: the answers of the last pass. A run that ended stays ended, however old the answer is, and one said to be running
 *  keeps its seat, as a run without an answer does. */
export function knownRunStates(stateRoot: string, jobs: readonly Job[]): ReadonlyMap<string, 'running' | 'ended'> {
  let last: RunAnswers = {};
  try { last = JSON.parse(readFileSync(askedRunsPath(stateRoot), 'utf8')) as RunAnswers; } catch { /* no pass has asked yet */ }
  return answeredStates(stateRoot, jobs, last);
}

/** DESK-PASS-ENDS-IN-TIME: the agent and the reflex trigger both run the pass. The second waited 30 s, broke the lock of the first, and both went
 *  over the same jobs (12-23). Now it ends at once. The system holds this lock for the process and drops it when the process ends, however it
 *  ends, so nobody ever takes it over. Null = another pass runs. */
export function onePass<T>(stateRoot: string, fn: () => T): T | null {
  const release = tryAdvisoryFileLock(join(deskRoot(stateRoot), 'locks', 'one-pass.lock'));
  if (!release) return null;
  try { return fn(); } finally { release(); }
}

function dispatchPass(stateRoot: string, nowMs: number, boundary: Parameters<typeof liveDispatch>[2], leavingAsk: DispatchReport['leavingAsk'] | null, answers: RunAnswers | Error, startedMs: number): DispatchReport {
  const store = fileDeskStore(deskRoot(stateRoot), () => nowMs);
  const passMs = (loadJobKinds().desk.passSecMax ?? Infinity) * 1000, passOver = (): boolean => Date.now() - startedMs >= passMs;
  dropSupersededFacts(store, stateRoot, nowMs, undefined, passOver);
  const phase = liveDeskPhase(stateRoot, nowMs);
  const kinds = phase.kinds(loadJobKinds());
  const suitePorts = boundary ? boundary.mainSuite : mainSuitePorts(kinds, stateRoot, nowMs);
  const suitePolicy = () => parseMainSuitePolicy(readFileSync(join(runtimeRoot(), 'graphs/policies/main-suite.yaml'), 'utf8'));
  try { if (suitePorts) mainSuitePass(store, kinds, suitePolicy(), suitePorts, stateRoot, nowMs); }
  catch (error) { store.event({ ev: 'main-suite-error', why: String(error).slice(0, 300) }); }
  try { if (suitePorts?.tell) mainHourlyPass(store, kinds, suitePolicy(), { main: suitePorts.main, tell: suitePorts.tell }, nowMs); }
  catch (error) { store.event({ ev: 'main-hourly-error', why: String(error).slice(0, 300) }); }
  const capacity = liveDispatchRoom(stateRoot, nowMs, store, undefined, performance.now() - (Date.now() - startedMs));
  // JOB-OVERRUN-REAPER E2/E3: a host the reaper could not measure is out of the room until a pass measures it · a cell whose evidence
  // runs overran again and again is held (fail-open: no reaper files = nothing changes).
  const overrun = (() => { try { return require('../job-overrun/live.js') as typeof import('../job-overrun/live.js'); } catch { return null; } })();
  const unmeasured = overrun ? overrun.unmeasuredHosts(stateRoot, nowMs) : new Set<string>();
  const holds = liveHeldPrs(stateRoot);
  const held = (job: Job): string | null => phase.held(job) ?? heldWaitsWhy(job, kinds, holds) ?? repairWaitHeld(job, stateRoot, nowMs) ?? (overrun ? overrun.heldCellReason(stateRoot, job.params.cell, nowMs) : null);
  const measuredRoom = (rows: readonly RoomHost[]): readonly RoomHost[] => (unmeasured.size ? rows.filter((h) => !unmeasured.has(h.host)) : rows);
  let pregateHostRoom: Record<string, number> = {};
  const room = (lane: string) => {
    const rows = measuredRoom(boundary?.room ? roomWithFacts(boundary.room(lane), nowMs) : capacity.room(lane));
    if (lane === 'pregate') {
      // Empty or unread room is unknown, not proof that any host closed.
      pregateHostRoom = boundary?.room || !capacity.roomUnread(lane)
        ? Object.fromEntries([...(!boundary?.room ? Object.keys(capacity.roomClosed(lane)).map(host => [host, 0] as const) : []), ...rows.map(h => [h.host, h.free] as const)]) : {};
    }
    return rows;
  };
  const registry = deskRegistryHosts(nowMs);
  const sameHead = (boundary?.sameHead ?? liveSameHeadGreen)(); // one per pass: it holds the list of the receipt folder
  // Read the current base once per pass; unreadable base cannot authorize reuse.
  const main = (require('../../git-fs/smart-run.js') as typeof import('../../git-fs/smart-run.js')).gitAt(repoRoot())(['rev-parse', 'origin/main']);
  const report: DispatchReport = { ...(leavingAsk ? { leavingAsk } : {}), ...dispatchOnce(store, kinds, {
    detachedRunner: true, runnerIdentity: processIdentity, processBorn, loadPerCore: () => loadavg()[0] / cpus().length,
    rosterRoot: stateRoot, passStartedMs: startedMs,
    nowMs, runnerHost: hostname(), observeHost: observeHostLive, held,
    alive: (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } },
    kill: (pid) => { if (Number.isSafeInteger(pid) && pid > 0 && pid !== process.pid) process.kill(pid, 'SIGTERM'); },
    ...capacity,
    spotSignal: boundary?.spotSignal ?? capacity.spotSignal,
    room, laneCap: boundary?.laneCap ?? capacity.laneCap, registryHosts: () => registry,
    sceneTools: boundary?.sceneTools ?? liveSceneTools,
    remoteHostFacts: () => readRemoteHostFacts(stateRoot, nowMs),
    commonFailureFraction: liveAvailabilityPolicy().network?.commonFailureFraction,
    recordHqNetworkCut: (detail) => recordDeskHqNetworkCutIncident(stateRoot, detail, nowMs),
    judgeFleet: () => judgeFleet(stateRoot, nowMs, room, registry),
    ...(boundary ? {} : { pause: (ms: number) => { Bun.sleepSync(ms); } }), // policy: job-kinds.yaml desk.admission.starts_together_sec
    poll: boundary?.launch ?? ((job) => liveLaunch(job)),
    runStates: (jobs) => { if (answers instanceof Error) throw answers; return answeredStates(stateRoot, jobs, answers); },
    launch: boundary?.launch ?? ((job) => liveLaunch(job)),
    answered: (job) => job.kind === 'pregate-light' && job.params.merged === 'true' && SHA40.test(job.params.on_main ?? '') ? null : answeredByCheapCheck(store, kinds, job, main.status === 0 ? main.stdout.trim() : '') ?? answeredBySameHead(job, sameHead, kinds.kinds.get(job.kind)?.reaskTokens ?? []),
    prHeads: () => liveDeskPrHeads(stateRoot, nowMs),
    landedFiles: liveLandedFiles,
  }) };
  // DESK-PASS-ENDS-IN-TIME: the report first. What follows reads the whole ledger, and a pass stopped there still leaves its report.
  mkdirSync(deskRoot(stateRoot), { recursive: true });
  observeJobQueue(stateRoot, store.root, readFileSync(jobKindsPath(), 'utf8'), nowMs, () => store.list());
  const tmp = join(deskRoot(stateRoot), `last-dispatch.json.${process.pid}.tmp`);
  writeFileSync(tmp, JSON.stringify(report)); renameSync(tmp, join(deskRoot(stateRoot), 'last-dispatch.json'));
  (require('../watchdog-plane/index.js') as typeof import('../watchdog-plane/index.js'))
    .recordCoreLoopBeatSafe('gate-desk', { stateRoot, at: new Date(nowMs), saw: report.launched.length });
  recordLaunchZero(store, report, stateRoot, kinds.desk.launchZeroTicksMax);
  recordKindStandstill(store, kinds, report, stateRoot, nowMs, held);
  recordNobodyTook(store, kinds, report, stateRoot, nowMs, held);
  // Also after a long pass: without this row the guardian reads «no signal» and plans spots for no waiting check (12-23: three rows in 80 minutes).
  const pregateRoom = report.pregateRoom ?? (!passOver() ? passRoom(room('pregate')) : undefined);
  recordTestStageSignal(store, pregateRoom && !report.pregateRoom ? { ...report, pregateRoom } : report, stateRoot, nowMs, (boundary?.laneCap ?? capacity.laneCap)('pregate'), pregateHostRoom);
  if (!passOver()) recordJobKindZeroSuccess(store, kinds, stateRoot, nowMs);
  return report;
}

/** The nightly run of every test of main: its commit, its files, the board, and the call when a night did not finish. */
export function mainSuitePorts(kinds: JobKinds, stateRoot: string, nowMs: number): MainSuitePorts {
  const git = (args: string[]) => {
    const { HQ_REPO_DIR } = require('../../release-loop/green-triage.js') as typeof import('../../release-loop/green-triage.js');
    return (require('../../git-fs/smart-run.js') as typeof import('../../git-fs/smart-run.js')).gitAt(HQ_REPO_DIR, { timeoutMs: 60_000 })(args);
  };
  return {
    main: () => { const r = git(['rev-parse', 'origin/main']), sha = r.stdout.trim(); return r.status === 0 && SHA40.test(sha) ? sha : null; },
    files: main => { const r = git(['ls-tree', '-r', '--name-only', main]); if (r.status !== 0) throw Error(`main-suite: the files of ${main.slice(0, 12)} cannot be read`); return r.stdout.split('\n'); },
    landed: main => { const r = git(['log', '--first-parent', '--format=%s', main]); if (r.status !== 0) throw Error(`main-suite: the landings of ${main.slice(0, 12)} cannot be read`); return landedPrs(r.stdout); },
    board: () => (require('../../ux-sim/elan-sim/sweep/board.js') as typeof import('../../ux-sim/elan-sim/sweep/board.js')).liveBoard(),
    unfinished: detail => incidentOf('main-suite-unfinished', detail, 'a nightly run of every test and scene of main finished'),
    tell: (file, detail) => incidentOf(`${MAIN_HOURLY}:${file}`, detail && `${file} · ${detail}`, 'it was measured on main without a failure', 'OP'),
  };
  function incidentOf(key: string, detail: string | null, over: string, to?: string): void {
      const incident = require('../incident/index.js') as typeof import('../incident/index.js');
      const { policy } = incident.loadIncidentPolicy();
      const { loadLiaisonMap } = require('../liaison/index.js') as typeof import('../liaison/index.js');
      const { accountableOf } = require('../liaison/rnr.js') as typeof import('../liaison/rnr.js');
      const liaison = loadLiaisonMap(), domain = kinds.desk.zeroSuccess?.ownerDomain, owner = to ?? (liaison && domain && accountableOf(liaison.rnr, domain));
      if (!policy || !owner) throw Error('main-suite: incident policy or owner unavailable');
      const io = { stateRoot, policy }, by = GATE_DESK_ACTOR.toUpperCase(), now = new Date(nowMs);
      if (!detail) { incident.resolve(io, key, { by, why: over }, now); return; }
      const raised = incident.raise(io, { key, owner, by, detail, evidence: { detail } }, now);
      if (!raised.incident || (to && raised.outcome !== 'opened')) return; // once an hour the same red is no news
      const { openMsgStore } = require('../../msg/msg-store.js') as typeof import('../../msg/msg-store.js');
      const { postIncidentMail } = require('../incident/live.js') as typeof import('../incident/live.js');
      const mail = openMsgStore(join(stateRoot, 'msg', 'messages.db'));
      try { postIncidentMail(mail, { from: by, to: owner, key: `incident:${key}:${now.toISOString()}`, body: `[사건 ${key}] ${detail}`, meta: { incidentKey: key } }); }
      finally { mail.close(); }
  }
}

/** Prune dead generations before room/dispatch; queued cancellation never signals a process. */
export function dropSupersededFacts(store: DeskStore, stateRoot: string, nowMs: number,
  read = (version: string) => (require('../pr-facts/live-sources.js') as typeof import('../pr-facts/live-sources.js')).liveFactsSources(stateRoot, version).cache, over: () => boolean = () => false) {
  const caches = new Map<string, ReturnType<typeof read>>();
  for (const job of store.open()) {
    if (over()) break;
    if (job.kind !== 'pr-facts' || job.status !== 'queued' || !job.params.factsToken || !job.params.version) continue;
    const version = job.params.version;
    const cache = caches.get(version) ?? read(version); caches.set(version, cache);
    if (factsToken(cache, Number(job.params.pr)) !== job.params.factsToken)
      cancel(store, job.key, nowMs, undefined, { by: GATE_DESK_ACTOR, why: 'superseded' }, j => j.status === 'queued');
  }
}

/** NOBODY-TOOK-IT-IS-SAID: keeps since when no machine took a kind (nobody-took.json) and raises one incident for its owner; a job
 *  of the kind that runs or ends well resolves it. Never stops a pass: a failure here is one debug line. */
export const nobodyTookPath = (stateRoot: string): string => join(deskRoot(stateRoot), 'nobody-took.json');
function recordNobodyTook(store: DeskStore, kinds: JobKinds, report: DispatchReport, stateRoot: string, nowMs: number, held: (job: Job) => string | null): void {
  const minutes = kinds.desk.nobodyTookMin ?? null, domain = kinds.desk.zeroSuccess?.ownerDomain;
  if (!minutes || !domain) return;
  try {
    store.withLock('nobody-took', () => {
      let prev: NobodyTookState = {};
      try { prev = JSON.parse(readFileSync(nobodyTookPath(stateRoot), 'utf8')) as NobodyTookState; } catch { prev = {}; }
      const jobs = store.list(), heldKeys = new Set(jobs.filter(j => j.status === 'queued' && held(j)).map(j => j.key));
      const said = nobodyTook(prev, (report.waiting ?? []).filter(w => !heldKeys.has(w.key)), jobs, nowMs, minutes);
      if (said.tell.length || said.over.length) {
        const incident = require('../incident/index.js') as typeof import('../incident/index.js');
        const { policy } = incident.loadIncidentPolicy();
        const { loadLiaisonMap } = require('../liaison/index.js') as typeof import('../liaison/index.js');
        const { accountableOf } = require('../liaison/rnr.js') as typeof import('../liaison/rnr.js');
        const liaison = loadLiaisonMap(), owner = liaison && accountableOf(liaison.rnr, domain);
        if (!policy || !owner) throw new Error(`nobody-took incident policy or owner unavailable: ${domain}`);
        const io = { stateRoot, policy }, by = GATE_DESK_ACTOR.toUpperCase(), now = new Date(nowMs);
        for (const t of said.tell) {
          incident.raise(io, { key: 'job-kind-nobody-took:' + t.kind, owner, by, detail: t.line, evidence: { since: t.since, waiting: t.waiting } }, now);
          store.event({ ev: 'nobody-took', kind: t.kind, since: t.since, waiting: t.waiting, why: t.line });
        }
        for (const kind of said.over) incident.resolve(io, 'job-kind-nobody-took:' + kind, { by, why: `a job of ${kind} runs or ended well` }, now);
      }
      const tmp = `${nobodyTookPath(stateRoot)}.${process.pid}.tmp`;
      writeFileSync(tmp, JSON.stringify(said.state)); renameSync(tmp, nobodyTookPath(stateRoot));
    });
  } catch (e) { debug.log('gate-desk', 'nobody-took-failed', { error: String(e) }); }
}

/** A kind's eligible queue may stand still even while other kinds fill every lane. A spawn is not a start: the
 * executor records confirmed-start only when it can distinguish a real run from a busy return. */
function recordKindStandstill(store: DeskStore, kinds: JobKinds, report: DispatchReport, stateRoot: string, nowMs: number,
  held: (job: Job) => string | null): void {
  const domain = kinds.desk.zeroSuccess?.ownerDomain;
  // A background kind waits by design while others wait: only a day without a start says that something is wrong.
  const minutesOf = (kind: string): number => kinds.kinds.get(kind)?.backgroundMax ? kinds.desk.backgroundStandstillMin ?? 0 : kinds.desk.standstillMin ?? 0;
  const longest = Math.max(kinds.desk.standstillMin ?? 0, ...[...kinds.kinds.keys()].map(minutesOf));
  if (!longest || !domain) return;
  try {
    store.withLock('kind-standstill', () => {
      const incident = require('../incident/index.js') as typeof import('../incident/index.js');
      const { policy } = incident.loadIncidentPolicy();
      const { loadLiaisonMap } = require('../liaison/index.js') as typeof import('../liaison/index.js');
      const { accountableOf } = require('../liaison/rnr.js') as typeof import('../liaison/rnr.js');
      const liaison = loadLiaisonMap(), owner = liaison && accountableOf(liaison.rnr, domain);
      if (!policy || !owner) throw new Error(`standstill incident policy or owner unavailable: ${domain}`);
      const io = { stateRoot, policy }, by = GATE_DESK_ACTOR.toUpperCase(), now = new Date(nowMs);
      const prefix = 'job-kind-standstill:', cases = incident.readIncidents(io).filter(row => row.key.startsWith(prefix));
      const starts = new Map<string, number>(), path = join(store.root, 'events.jsonl');
      if (existsSync(path)) for (const line of eventsSince(path, nowMs - longest * 60_000, undefined, 'placement').split('\n')) {
        try {
          const e = JSON.parse(line) as { ev?: string; kind?: string; startedAt?: string };
          const at = Date.parse(e.startedAt ?? '');
          if (e.ev === 'confirmed-start' && e.kind && Number.isFinite(at) && at <= nowMs)
            starts.set(e.kind, Math.max(starts.get(e.kind) ?? 0, at));
        } catch { /* ignore torn rows */ }
      }
      const open = store.open();
      for (const j of open) {
        if (j.status !== 'running' || !j.startedAt) continue;
        const at = Date.parse(j.startedAt);
        if (Number.isFinite(at) && at <= nowMs) starts.set(j.kind, Math.max(starts.get(j.kind) ?? 0, at));
      }
      const waiting = open.filter(j => j.status === 'queued' && !held(j));
      const names = new Set([...waiting.map(j => j.kind), ...cases.filter(c => c.state !== 'resolved').map(c => c.key.slice(prefix.length))]);
      for (const kind of names) {
        const key = prefix + kind, row = cases.find(c => c.key === key), start = starts.get(kind) ?? 0, minutes = minutesOf(kind);
        if (!minutes) continue;
        if (row && row.state !== 'resolved' && start >= Date.parse(row.detectedAt)) {
          incident.resolve(io, key, { by, why: `${kind} started at ${new Date(start).toISOString()}` }, now);
          continue;
        }
        const jobs = waiting.filter(j => j.kind === kind);
        let active = row?.state !== 'resolved' ? row : undefined;
        if (!active) {
          if (!jobs.length || start > nowMs - minutes * 60_000) continue;
          const oldest = Math.max(...jobs.map(j => (nowMs - Date.parse(j.queuedAt)) / 60_000));
          if (!(oldest >= minutes)) continue;
          const eligible = new Set(jobs.map(j => j.key)), reasons = new Map<string, number>();
          for (const w of report.waiting ?? []) if (eligible.has(w.key)) reasons.set(w.why, (reasons.get(w.why) ?? 0) + 1);
          const [why, count] = [...reasons].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0] ?? ['unknown', 0];
          const detail = `${kind}: ${jobs.length} waiting, oldest ${Math.floor(oldest)} min, ${why} ×${count}`;
          const raised = incident.raise(io, { key, owner, by, detail, evidence: { kind, waiting: jobs.length, oldestMin: Math.floor(oldest), why, count } }, now);
          if (!raised.incident || raised.incident.key !== key) continue;
          active = raised.incident;
        }
        const { openMsgStore } = require('../../msg/msg-store.js') as typeof import('../../msg/msg-store.js');
        const { postIncidentMail } = require('../incident/live.js') as typeof import('../incident/live.js');
        const mail = openMsgStore(join(stateRoot, 'msg', 'messages.db'));
        try { postIncidentMail(mail, { from: by, to: active.owner, key: `incident:${key}:${active.detectedAt}:0`, body: `[사건 ${key}] ${active.meta.detail}`, meta: { incidentKey: key } }); }
        finally { mail.close(); }
      }
    });
  } catch (error) { debug.log('gate-desk', 'standstill-alarm-failed', { error: String(error) }); }
}

/** Observe completed attempts · decide from job-kinds.yaml and liaison R&R · hand off one case and close it on success. */
function recordJobKindZeroSuccess(store: DeskStore, kinds: JobKinds, stateRoot: string, nowMs: number): void {
  const alarm = kinds.desk.zeroSuccess;
  const eventsPath = join(store.root, 'events.jsonl');
  if (!alarm || !existsSync(eventsPath)) return;
  try {
    store.withLock(JOB_KIND_ZERO_SUCCESS, () => {
      const incident = require('../incident/index.js') as typeof import('../incident/index.js');
      const { policy } = incident.loadIncidentPolicy();
      if (!policy) throw new Error('incident policy unavailable');
      const { loadLiaisonMap } = require('../liaison/index.js') as typeof import('../liaison/index.js');
      const { accountableOf } = require('../liaison/rnr.js') as typeof import('../liaison/rnr.js');
      const liaison = loadLiaisonMap();
      const owner = liaison && accountableOf(liaison.rnr, alarm.ownerDomain);
      if (!owner) throw new Error(`no liaison owner for ${alarm.ownerDomain}`);
      const io = { stateRoot, policy };
      const by = GATE_DESK_ACTOR.toUpperCase();
      const now = new Date(nowMs);
      const since = nowMs - alarm.windowMin * 60_000; // not-policy: unit conversion
      // A success closes a case within the window it was written in: this runs on every pass, and without passes no job succeeds.
      const outcomes = jobKindOutcomes(eventsSince(eventsPath, since, undefined, 'placement'), kinds, nowMs, alarm.windowMin);
      const cases = new Map(incident.readIncidents(io).map(row => [row.key, row]));
      for (const [kind, { lastSuccess, failures }] of outcomes) {
        const key = `${JOB_KIND_ZERO_SUCCESS}:${kind}`;
        let row = cases.get(key);
        if (!row || row.state === 'resolved') {
          const closedAt = row ? Date.parse(row.updatedAt) : -Infinity;
          const recent = failures.filter(event => event.at > closedAt);
          if (lastSuccess >= since || recent.length < alarm.minRuns) continue;
          const counts = (values: string[]) => {
            const groups = new Map<string, number>();
            for (const value of values) groups.set(value, (groups.get(value) ?? 0) + 1);
            return Object.fromEntries([...groups].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])));
          };
          const hosts = counts(recent.map(event => event.host));
          const reasons = counts(recent.map(event => event.why));
          const format = (groups: Record<string, number>) => Object.entries(groups).map(([value, count]) => `${value} ×${count}`).join(', ');
          const detail = `${kind}: ${recent.length} failed, 0 successful in ${alarm.windowMin} min · hosts: ${format(hosts)} · reasons: ${format(reasons)}`;
          const raised = incident.raise(io, { key, owner, by, detail,
            evidence: { kind, windowMin: alarm.windowMin, failed: recent.length, hosts, reasons } }, now);
          if (!raised.incident || raised.incident.key !== key) {
            debug.log('gate-desk', 'zero-success-case-failed', { key, error: raised.error ?? raised.outcome });
            continue;
          }
          row = raised.incident;
        }
        // Retry delivery from the case on each pass. A committed mail survives a crash before the next dispatch.
        const { openMsgStore } = require('../../msg/msg-store.js') as typeof import('../../msg/msg-store.js');
        const { postIncidentMail } = require('../incident/live.js') as typeof import('../incident/live.js');
        try {
          const mail = openMsgStore(join(stateRoot, 'msg', 'messages.db'));
          try {
            postIncidentMail(mail, { from: by, to: row.owner, key: `incident:${key}:${row.detectedAt}:0`,
              body: `[사건 ${key}] ${row.meta.detail}`, meta: { incidentKey: key } });
          } finally { mail.close(); }
        } catch (error) {
          debug.log('gate-desk', 'zero-success-mail-failed', { key, error: String(error) });
          continue;
        }
        if (lastSuccess >= Date.parse(row.detectedAt)) {
          incident.resolve(io, key, { by, why: `${kind} succeeded at ${new Date(lastSuccess).toISOString()}` }, now);
        }
      }
    });
  } catch (error) {
    debug.log('gate-desk', 'zero-success-alarm-failed', { error: String(error) });
  }
}

// ── GATE-DESK-LAUNCH-ZERO (12-03: room 9 · queued 185 · launched [] for a day — an empty host registry on the new HQ) ──────
export const launchZeroPath = (stateRoot: string): string => join(deskRoot(stateRoot), 'launch-zero.json');
export function readLaunchZero(stateRoot: string): LaunchZeroState {
  try { const v = JSON.parse(readFileSync(launchZeroPath(stateRoot), 'utf8')) as unknown; return v && typeof v === 'object' && !Array.isArray(v) ? v as LaunchZeroState : {}; } catch { return {}; }
}
/** Carry the per-lane stall streak across passes · the pass that reaches ticksMax writes one `launch-zero` event (fail-open). */
export function recordLaunchZero(store: DeskStore, report: DispatchReport, stateRoot: string, ticksMax: number | null): LaunchZeroState {
  try {
    const next = nextLaunchZero(readLaunchZero(stateRoot), report);
    for (const [lane, r] of Object.entries(next)) if (ticksMax !== null && r.ticks === ticksMax) store.event({ ev: 'launch-zero', lane, ticks: r.ticks, since: r.since, queued: r.queued, room: r.room, why: r.why });
    const tmp = `${launchZeroPath(stateRoot)}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(next)); renameSync(tmp, launchZeroPath(stateRoot));
    return next;
  } catch { return {}; }
}
/** The run doctor's read: lanes stalled ≥ job-kinds.yaml desk.launch_zero_ticks_max passes (RepeatedWhy rows). */
export function liveLaunchZeroIncidents(stateRoot: string): RepeatedWhy[] {
  return launchZeroIncidents(readLaunchZero(stateRoot), loadJobKinds().desk.launchZeroTicksMax);
}

/** Start `eln job run <key>` detached. ELANOUS_TRACK = the requester (attribution only — WORKSPACE-BY-NEED: a requester's name
 *  never moves the cwd or makes a folder). A spawn that yields no pid throws with the cause (cwd · errno) so the job record says
 *  why; the async spawn error is caught (an unheard 'error' event would take the desk process down). */
export function liveLaunch(job: Job, spawnFn: typeof spawnElanous = spawnElanous, entry: string = cliEntry()): number {
  const cwd = process.cwd();
  if ((job.kind === 'land-run' || job.kind === 'land-finisher') && job.infraAttempts) {
    entry = currentLandEntry(entry);
  }
  // JOB-RUN-ATTEMPT-FENCE: the runner carries the attempt it was launched for (same-tree cliEntry → same CLI version).
  const args = ['job', 'run', job.key, '--attempt', String(job.attempt)];
  const options = { bin: entry, detached: true, stdio: 'ignore' as const, env: { ...process.env, ELANOUS_TRACK: job.by } };
  const child = spawnFn === spawnElanous ? spawnDeskRunner(args, options, loadRunnerGrace()) : spawnFn(args, options);
  child.on('error', () => { /* the pid check below reports it */ });
  if (child.pid === undefined || child.pid === null) {
    throw new Error(`spawn ${entry} job run gave no pid (cwd ${cwd}${existsSync(cwd) ? '' : ' — missing'} · TMPDIR ${process.env.TMPDIR ?? '-'}${process.env.TMPDIR && !existsSync(process.env.TMPDIR) ? ' — missing' : ''})`);
  }
  child.unref();
  return child.pid;
}

/** The PRs with a land hold. An unreadable book holds nobody. */
const liveHeldPrs = (stateRoot: string): ReadonlySet<number> => {
  try { return (require('../../land-graph/train/live.js') as typeof import('../../land-graph/train/live.js')).heldPrs(stateRoot); } catch { return new Set(); }
};

/** OP-PHASE (구독 확장): the desk pass follows the phase — kind order = job-kinds.yaml priority + the GATE-DESK phase knob
 *  prio_shift_<kind> (agent.yaml phase: · lower = earlier) · RECOVERY holds only jobs matching the cause's cell or PR.
 *  A kind describes the incident, not a safe scope for stopping every job of that kind. Fail-open on unreadable ledger. */
export function liveDeskPhase(stateRoot: string, nowMs = Date.now()): { scaleSlotsMax?: number; kinds(k: JobKinds): JobKinds; held(job: Job): string | null } {
  if (process.env.ELANOUS_PHASE_OFF === '1') return { kinds: (k) => k, held: () => null };
  try {
    const op = require('../op-phase/live.js') as typeof import('../op-phase/live.js');
    const pol = op.phasePolicies('GATE-DESK', null, stateRoot, nowMs);
    const hold = op.liveRecoveryHold(stateRoot, nowMs);
    const { recoveryCovers } = require('../op-phase/index.js') as typeof import('../op-phase/index.js');
    return {
      scaleSlotsMax: pol.scale_slots_max,
      kinds: (k) => deskKindsShifted(k, pol),
      held: (job) => {
        if (!hold) return null;
        const pr = Number(job.params.pr);
        return recoveryCovers(hold, job.params.cell ?? null, Number.isSafeInteger(pr) && pr > 0 ? [pr] : []);
      },
    };
  } catch { return { kinds: (k) => k, held: () => null }; }
}
/** Pure: job kinds with priority += policies[prio_shift_<kind id, - → _>] (absent = 0 · the yaml number stays the base). */
export function deskKindsShifted(k: JobKinds, policies: Readonly<Record<string, number>>): JobKinds {
  const out = new Map<string, JobKind>();
  for (const [id, kind] of k.kinds) {
    const shift = policies[`prio_shift_${id.replaceAll('-', '_')}`];
    out.set(id, typeof shift === 'number' && Number.isFinite(shift) && shift !== 0 ? { ...kind, priority: kind.priority + shift } : kind);
  }
  return { ...k, kinds: out };
}

// ── executors ──────────────────────────────────────────────────────────────────────────────────────────────────────
export type ExecOutcome = (JobResult & { failed?: boolean; receipt?: Record<string, unknown> }) | { busy: string };
const tail = (s: string, n = 600) => s.trim().slice(-n);
const receiptPathOf = (stateRoot: string, key: string) => join(deskRoot(stateRoot), 'receipts', key, 'receipt.json');
const writeReceipt = (path: string, body: unknown) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, JSON.stringify(body, null, 1)); };

/** The evidence door's «reached no registered test host» refusal (release-checklist-read-cli dispatchChecklistEvidence). */
export const E4_NO_HOST_REACHED = /Reserved test host unavailable|등록 시험 호스트 어디에도 닿지 않았다/u;
/** Pure: when every skipped host at the evidence door answered «busy», nothing was tried there — requeue without an infra attempt. */
export function e4BusyWhy(out: string): string | null {
  const line = out.split('\n').find((l) => /등록 시험 호스트 어디에도 닿지 않았다/u.test(l));
  if (!line) return null;
  const colon = line.indexOf(':');
  if (colon < 0) return null;
  const entries = line.slice(colon + 1).split(' · ').map((s) => s.trim()).filter(Boolean);
  if (!entries.length || !entries.every((e) => /\(busy(?:\s*\(\d+\s*slots\))?\)$/u.test(e))) return null;
  return `host busy: ${entries.join(' · ').slice(0, 200)}`;
}
/** Pure: the why of an e4 run that printed no receipt — «infra …» when it reached no test host (nothing measured), else no receipt. */
export function e4NoReceiptWhy(out: string, status: number | null): string {
  return E4_NO_HOST_REACHED.test(out) ? `infra no test host reached (exit ${status ?? 'signal'})` : `no receipt (exit ${status ?? 'signal'})`;
}
/** Pure: the outcome of an e4 run that printed its receipt. SCENE-TOOL-MISSING: a host without a tool the scene runs measured nothing. */
export function e4Measured(parsed: Record<string, unknown>, out: string, status: number | null): JobResult & { failed?: boolean; receipt: Record<string, unknown> } {
  const rc = typeof parsed.rc === 'number' ? parsed.rc : status;
  const lacking = toolMissingWhy(rc, out);
  return { ...(lacking ? { rc: null, why: lacking, failed: true } : { rc }), outTail: tail(out, 300), receipt: parsed };
}
/** e4-evidence: the one evidence door (`release checklist evidence run <cell> --host <h>`) — it dispatches to the host over
 *  gate-remote, logs the receipt event and appends the E4 line to the cell (snapshot write). */
function execE4(job: Job, stateRoot: string, timeoutMs: number, bin?: string): ExecOutcome {
  const { cell, version } = job.params;
  if (!cell || !version) return { rc: null, why: 'params cell · version required', failed: true };
  if (job.params.review_fleet) {
    const board = require('../../release-loop/checklist.js') as typeof import('../../release-loop/checklist.js');
    const row = board.listChecklist(version).items.find(i => i.id === cell);
    if (!row || !job.params.expected_command || board.evidenceCommandOf(row) !== job.params.expected_command)
      return { rc: null, why: 'Synthetic proof changed', failed: true };
  }
  const reservation = JSON.stringify({ root: deskRoot(stateRoot), key: job.key, attempt: job.attempt });
  const r = spawnElanousSync(['release', 'checklist', 'evidence', 'run', cell, '--version', version, '--host', job.host ?? '', '--desk-reserved', reservation, '--json'],
    { encoding: 'utf8', timeout: timeoutMs, ...(bin ? { bin } : {}), env: { ...process.env, ELANOUS_TRACK: job.by } }) as SpawnSyncReturns<string>;
  const out = `${r.stdout ?? ''}${r.stderr ?? ''}`;
  if (r.error && /ETIMEDOUT|timed out/u.test(String(r.error))) return { rc: null, why: `timeout ${Math.round(timeoutMs / 60_000)}m`, outTail: tail(out), failed: true };
  let parsed: Record<string, unknown> | null = null;
  for (const line of (r.stdout ?? '').trim().split('\n').reverse()) { try { parsed = JSON.parse(line) as Record<string, unknown>; break; } catch { /* next */ } }
  // SPOT-USERNS-JOB-MIRROR-ACCESS-FAIL: «no test host reached» = nothing measured (push-failed · unreachable) — an infra outcome
  // (isInfraOutcome «infra …»), so the desk re-queues it elsewhere without burning a cell attempt. «busy» means nothing was tried
  // on the host, so it requeues without using an infra attempt either.
  if (!parsed) {
    const busy = e4BusyWhy(out);
    if (busy) return { busy };
    return { rc: null, why: e4NoReceiptWhy(out, r.status), outTail: tail(out), failed: true };
  }
  return e4Measured(parsed, out, r.status);
}

const shq = (s: string) => `'${s.replaceAll("'", `'\\''`)}'`;
export function liveSceneTools(job: Job, gitOverride?: import('../../ux-sim/sim-world/scene-packages.js').GitRead): import('../../ux-sim/sim-world/scene-tools.js').SceneToolsAt {
  const { sceneToolsAtCommit } = require('../../ux-sim/sim-world/scene-tools.js') as typeof import('../../ux-sim/sim-world/scene-tools.js');
  const { HQ_REPO_DIR } = require('../../release-loop/green-triage.js') as typeof import('../../release-loop/green-triage.js');
  const { installedBuildSha } = require('../../fed-observe/sources-live.js') as typeof import('../../fed-observe/sources-live.js');
  const { gitAt } = require('../../git-fs/smart-run.js') as typeof import('../../git-fs/smart-run.js');
  const build = job.params.version && job.params.cell ? job.params.head : installedBuildSha(repoRoot());
  if (!build) return { error: 'build commit unknown' };
  const { headRepo } = require('./scene-tool-routing.js') as typeof import('./scene-tool-routing.js');
  const git = gitOverride ?? gitAt(headRepo(repoRoot(), HQ_REPO_DIR), { timeoutMs: 60_000 });
  if (job.params.version && job.params.cell && /^[a-f0-9]{40}$/u.test(build) && git(['cat-file', '-e', `${build}^{commit}`]).status !== 0) {
    const pr = job.params.pr ?? '';
    if (!/^[1-9][0-9]*$/u.test(pr)) return { error: 'PR number unavailable' };
    if (git(['fetch', '-q', 'origin', `pull/${pr}/head`]).status !== 0) return { error: `fetch PR ${pr} head failed` };
  }
  return sceneToolsAtCommit(args => git(args), build, `${job.params.world ?? ''}/${job.params.scene ?? ''}`);
}

/** sim-scene: runNamedScene (every seed · build must carry #pr@head) with each seed run on the job's remote host at the
 *  build commit; the summary comes back to the local sim-evidence root so the judge reads it like before. */
export interface SceneExecutionDevices {
  readonly repo: string;
  readonly runRoot: string;
  readonly policy: import('../requirement-judge/sim-evidence-policy.js').SimEvidencePolicy;
  readonly runRemote: typeof import('../../self-implement/gate-remote.js').runOnRemote;
}

function execScene(job: Job, stateRoot: string, timeoutMs: number, publish: Array<() => void>, devices?: SceneExecutionDevices): ExecOutcome {
  const { world, scene, pr, head } = job.params;
  if (!world || !scene || !pr || !head || !job.host) return { rc: null, why: 'params world · scene · pr · head and a host required', failed: true };
  const se = require('../requirement-judge/sim-evidence.js') as typeof import('../requirement-judge/sim-evidence.js');
  const sr = require('../requirement-judge/sim-run.js') as typeof import('../requirement-judge/sim-run.js');
  const gr = require('../../self-implement/gate-remote.js') as typeof import('../../self-implement/gate-remote.js');
  const { HQ_REPO_DIR } = require('../../release-loop/green-triage.js') as typeof import('../../release-loop/green-triage.js');
  const { installedBuildSha } = require('../../fed-observe/sources-live.js') as typeof import('../../fed-observe/sources-live.js');
  const { gitAt } = require('../../git-fs/smart-run.js') as typeof import('../../git-fs/smart-run.js');
  const { getUserConfig } = require('../../user-config/reader.js') as typeof import('../../user-config/reader.js');
  const policy = devices?.policy ?? se.loadSimEvidencePolicy();
  const runRoot = devices?.runRoot ?? se.simEvidenceRunRoot(policy);
  const repo = devices?.repo ?? HQ_REPO_DIR;
  const git = gitAt(repo, { timeoutMs: 60_000 });
  const scoped = !!job.params.version && !!job.params.cell;
  if (scoped && !/^[a-f0-9]{40}$/u.test(head)) return { rc: null, why: 'scoped sim requires a full head', failed: true };
  const buildSha = scoped ? head : installedBuildSha(repoRoot());
  const settings = (() => { try { return gr.resolveGateRemoteSettings(devices ? undefined : getUserConfig().gateRemote); } catch { return gr.resolveGateRemoteSettings(undefined); } })();
  const deadline = Date.now() + timeoutMs;
  const installPwa = remoteInstallPwa(loadJobKinds(), job.kind); // DESK-SCENE-INSTALL-PWA
  // E4-SCENE-DESKTOP-DEPS: the packages this scene declares, read at the build on the first run — after fetchHead brought a PR head in
  const sp = require('../../ux-sim/sim-world/scene-packages.js') as typeof import('../../ux-sim/sim-world/scene-packages.js');
  let transport: string | undefined;
  let busy: string | null = null;
  const passing = new Map<string, string>();
  const failing = new Map<string, string>(); // JUDGE-SCENE-FAIL-REASON: bound summaries of seeds that ran and did not pass
  const staged = new Map<string, string>();
  const moved = new Set<string>();
  const res = sr.runNamedScene({
    policy, git, runRoot, buildSha, exists: p => staged.has(p) || (!scoped && !moved.has(dirname(p)) && existsSync(p)),
    fetchHead: (n) => { git(['fetch', '-q', 'origin', `pull/${n}/head`]); },
    read: (p) => { try { return readFileSync(p, 'utf8'); } catch { return null; } },
    moveAside: (from, to) => {
      moved.add(from);
      publish.push(() => { mkdirSync(dirname(to), { recursive: true }); renameSync(from, existsSync(to) ? `${to}.${Date.now()}` : to); });
    },
    ...(scoped ? {} : { write: (p: string, text: string) => { staged.set(p, text); } }),
    run: sp.withScenePackages((args) => git(args), buildSha, `${world}/${scene}`, (argv, installPackages) => {
      const runId = argv.includes('--run-id') ? argv[argv.indexOf('--run-id') + 1] ?? '' : '';
      const args = argv.filter((a) => !a.startsWith('--test')).map(shq).join(' ');
      const script = [
        'T="$(mktemp -d)/.elanous-test"',
        `bun bin/elanous.mjs "--test=$T" ${args}; rc=$?`,
        `f="$T/sim-world/${runId.replace(/[^A-Za-z0-9._-]/gu, '')}/summary.json"`,
        'echo __GATE_DESK_SUMMARY_BEGIN__; [ -f "$f" ] && cat "$f"; echo; echo __GATE_DESK_SUMMARY_END__',
        'rm -rf "$(dirname "$T")"; exit $rc',
      ].join('\n');
      const left = Math.max(30_000, deadline - Date.now()); // not-policy: floor of one remote call
      const { queueWork } = require('../compute-grant/spot-work.js') as typeof import('../compute-grant/spot-work.js');
      const setup = ['set -e', 'bun install --frozen-lockfile', ...(installPwa ? ['(cd apps/pwa && bun install)'] : []),
        'W=$(mktemp -d)', `trap 'rm -rf "$W"' EXIT`, 'infra() { exit 1; }', ...installPackages.map(sp.scenePackageInstallLine)];
      const queued = devices ? null : queueWork({ host: job.host!, repo, kind: 'judge', head: buildSha ?? undefined, budget: left,
        steps: [{ argv: ['sh', '-c', setup.join('\n')] }, { argv: ['sh', '-c', script] }] });
      const o = queued?.waitSync() ?? (devices ? devices.runRemote({ repo, host: job.host!, mirror: settings.mirror, commit: buildSha ?? undefined, argv: ['sh', '-c', script], hostCap: remoteSlotCap(settings, stateRoot, job.host!), timeoutMs: left, installPwa, ...(installPackages.length ? { installPackages } : {}) })
        : gr.runOnRemote({ repo: HQ_REPO_DIR, host: job.host!, mirror: settings.mirror, commit: buildSha ?? undefined, argv: ['sh', '-c', script], hostCap: remoteSlotCap(settings, stateRoot, job.host!), timeoutMs: left, installPwa, ...(installPackages.length ? { installPackages } : {}) }));
      if (o.kind === 'busy') { busy = `host ${job.host} busy (${o.occupied ?? '?'} slots)`; return { rc: 98, out: busy }; }
      if (o.kind === 'infra') {
        transport = `infra ${o.reason}${o.stage ? ` @${o.stage}` : ''}`;
        return { rc: 1, out: transport };
      }
      const stdout = o.stdout.toString('utf8');
      const m = /__GATE_DESK_SUMMARY_BEGIN__\n([\s\S]*?)\n?__GATE_DESK_SUMMARY_END__/u.exec(stdout);
      const summary = m?.[1]?.trim();
      if (scoped) {
        const seed = Number(argv[argv.indexOf('--seed') + 1]);
        // JUDGE-SCENE-FAIL-REASON: say WHY the pinned seed did not pass, and keep a bound failing summary for the judge (a real
        // verdict → unmet → the writer) instead of «no receipt» → the same head re-run every retry window.
        const v = se.scopedSeedVerdict(summary, { runId, head, scene, world, seed }, policy);
        if (o.rc !== 0 || !v.pass) {
          if (!v.pass && v.bound && summary) failing.set(runId, summary);
          const why = v.pass ? `run rc ${o.rc} · ${tail(o.stderr.toString('utf8'), 120)}` : `${o.rc !== 0 ? `run rc ${o.rc} · ` : ''}${v.why}`;
          return { rc: o.rc || 1, out: `sim receipt not passing for the pinned checkout — ${why}` };
        }
        passing.set(runId, summary!);
        return { rc: 0, out: '' };
      }
      if (runId && summary) staged.set(join(runRoot, 'sim-world', runId, 'summary.json'), summary);
      return { rc: o.rc, out: `${stdout.replace(m?.[0] ?? '', '')}${o.stderr.toString('utf8')}` };
    }, (why) => ({ rc: 1, out: why })),
  }, world, scene, Number(pr), head);
  if (busy) return { busy };
  if (transport) return { rc: null, why: transport, failed: true };
  if (scoped && res.rc === 0 && passing.size !== policy.minSeeds) return { rc: 1, why: 'sim receipt did not cover all required seeds' };
  for (const [id, summary] of res.rc === 0 ? passing : failing) staged.set(join(runRoot, 'sim-world', id, 'summary.json'), summary);
  publish.push(() => {
    for (const [path, text] of staged) { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text); }
  });
  if (scoped && res.rc === 0) return { rc: 0, simHead: head, outTail: tail(res.out, 400) };
  return { rc: res.rc, outTail: tail(res.out, 400) };
}

/** risk-dryrun (RISK-PHASE-PROTOCOL · COS requests · GUARDIAN's room): the land · judge · review decision commands once with the
 *  settings in force, inside the observe-only guard (git push · gh merge refused and counted) — kit/risk-phase/live runDryrunStages. */
function execRiskDryrun(job: Job, stateRoot: string, timeoutMs: number): ExecOutcome {
  const rl = require('../risk-phase/live.js') as typeof import('../risk-phase/live.js');
  const result = rl.runDryrunStages(stateRoot, { deadlineMs: Date.now() + timeoutMs });
  const path = receiptPathOf(stateRoot, job.key);
  writeReceipt(path, { kind: job.kind, key: job.key, attempt: job.attempt, params: job.params, host: job.host, result });
  return { rc: 0, why: `막힘 ${result.firstBlocked ?? '없음'} · 원격 쓰기 거부 ${result.refused.length}`, receiptPath: path }; // a refusal is an observation (the guard held), not a failed run
}

/** Wait until the previous run of `kind` started at least `sec` ago, then stamp this start (an O_EXCL lock around the stamp ·
 *  a holder dead for > 60 s is broken). Bounded: never waits longer than `sec` × 30. */
export function staggerStart(stateRoot: string, kind: string, sec: number, nowMs: () => number = Date.now): void {
  if (sec <= 0) return;
  const dir = join(deskRoot(stateRoot), 'stagger'); mkdirSync(dir, { recursive: true });
  const lock = join(dir, `${kind}.lock`); const stamp = join(dir, `${kind}.at`);
  const deadline = nowMs() + sec * 30_000; // not-policy: a bounded wait (30 starts' worth)
  for (;;) {
    let held = false;
    try { writeFileSync(lock, String(nowMs()), { flag: 'wx' }); held = true; } catch {
      try { if (nowMs() - Number(readFileSync(lock, 'utf8')) > 60_000) { rmSync(lock, { force: true }); continue; } } catch { /* raced */ } // not-policy: lock break age
    }
    if (held) {
      try {
        let last = 0; try { last = Number(readFileSync(stamp, 'utf8')) || 0; } catch { last = 0; }
        const wait = last + sec * 1000 - nowMs();
        if (wait <= 0 || nowMs() > deadline) { writeFileSync(stamp, String(nowMs())); return; }
      } finally { rmSync(lock, { force: true }); }
    }
    if (nowMs() > deadline) return;
    Bun.sleepSync(250); // not-policy: poll step
  }
}

/** Resolve a retry through the install pointer even when the desk itself started on the retired version. */
function currentLandEntry(entry: string): string {
  return entry.replace(/([\\/])versions[\\/][^\\/]+([\\/]node_modules[\\/]elanous[\\/]bin[\\/]elanous\.mjs)$/u, '$1current$2');
}

function missingLandReceipt(bin: string, why: string, output: string): ExecOutcome {
  const lost = currentLandEntry(bin) !== bin && !existsSync(bin);
  return { rc: null, why: lost ? 'infra version-swap' : why, outTail: tail(output), failed: true };
}

/** land-run (TRAIN-MANAGER v4): `eln land graph land-one <pr> <head>` — the golden-path land command for a land the tick
 *  reserved. The child prints one JSON line {rc, text}; the receipt keeps the text (the tick classifies it on collect). */
function execLand(job: Job, stateRoot: string, timeoutMs: number, staggerSec: number, bin: string): ExecOutcome {
  const { pr, head, why, lane, tsc, ratchet } = job.params;
  if (!pr || !head) return { rc: null, why: 'params pr · head required', failed: true };
  staggerStart(stateRoot, job.kind, staggerSec);
  const r = spawnElanousSync(['land', 'graph', 'land-one', pr, head, '--why', why ?? '', ...(lane ? ['--lane', lane] : []), '--tsc-attempt', tsc ?? '0', '--ratchet-attempt', ratchet ?? '0', '--json'],
    { bin, encoding: 'utf8', timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024, env: { ...process.env, ELANOUS_TRACK: job.by } }) as SpawnSyncReturns<string>; // not-policy: pipe buffer size
  const out = `${r.stdout ?? ''}${r.stderr ?? ''}`;
  if (r.error && /ETIMEDOUT|timed out/u.test(String(r.error))) return { rc: null, why: `timeout ${Math.round(timeoutMs / 60_000)}m`, outTail: tail(out), failed: true };
  let parsed: { rc?: unknown; text?: unknown } | null = null;
  for (const line of (r.stdout ?? '').trim().split('\n').reverse()) { try { const j = JSON.parse(line) as { rc?: unknown }; if (typeof j?.rc === 'number') { parsed = j; break; } } catch { /* next */ } }
  if (!parsed) return missingLandReceipt(bin, `no land result (exit ${r.status ?? 'signal'})`, out);
  const path = receiptPathOf(stateRoot, job.key);
  writeReceipt(path, { kind: job.kind, key: job.key, attempt: job.attempt, params: job.params, rc: parsed.rc, text: typeof parsed.text === 'string' ? parsed.text : '' });
  return { rc: parsed.rc as number, outTail: tail(typeof parsed.text === 'string' ? parsed.text : out, 300), receiptPath: path };
}

/** Run the bounded finisher batch outside the land tick, keeping its book delta in the desk receipt. */
function execLandFinisher(job: Job, stateRoot: string, timeoutMs: number, bin: string): ExecOutcome {
  const r = spawnElanousSync(['land', 'graph', 'finish-batch', job.key, String(job.attempt)], { bin, stateDir: stateRoot, encoding: 'utf8', timeout: timeoutMs }) as SpawnSyncReturns<string>;
  const raw = (r.stdout ?? '').trim().split('\n').at(-1);
  if (r.status !== 0 || !raw) {
    const output = `${r.stdout ?? ''}${r.stderr ?? ''}`;
    if (r.error && /ETIMEDOUT|timed out/u.test(String(r.error))) return { rc: null, failed: true, why: String(r.error), outTail: tail(output) };
    return missingLandReceipt(bin, r.error ? String(r.error) : `No finisher receipt (exit ${r.status ?? 'signal'})`, output);
  }
  const { result } = JSON.parse(raw) as { result?: unknown };
  if (!result) return { rc: null, failed: true, why: 'No finisher result in worker output' };
  const path = receiptPathOf(stateRoot, job.key);
  writeReceipt(path, { kind: job.kind, key: job.key, attempt: job.attempt, result });
  return { rc: 0, receiptPath: path };
}

/** The requester's «a job of yours ended» bell: `<desk>/done/<by>.bell` — its trigger watches this file (no poll · no mail). */
export const doneBellPath = (stateRoot: string, by: string): string => join(deskRoot(stateRoot), 'done', `${by}.bell`);
function ringDone(stateRoot: string, by: string): void {
  try { mkdirSync(join(deskRoot(stateRoot), 'done'), { recursive: true }); writeFileSync(doneBellPath(stateRoot, by), new Date().toISOString()); } catch { /* the requester's max_wait still collects */ }
}

export type PregateLightRemoteResult =
  | { readonly kind: 'busy'; readonly occupied?: number | null }
  | { readonly kind: 'infra'; readonly reason: string; readonly stage?: string }
  | { readonly kind: 'done'; readonly rc: number; readonly stdout: string; readonly stderr: string; readonly ms?: number };

export interface PregateLightDeps {
  readonly stateRoot: string;
  readonly seatState: string;
  readonly timeoutMs: number;
  ensureCommit(pr: number, head: string): { ok: boolean; why?: string };
  runRemote(head: string, script: string, timeoutMs: number): PregateLightRemoteResult;
  readonly now?: () => number;
  /** TRAIN-RATCHET-BEFORE-BOARD: the ratchet step · undefined = graphs/policies/pregate-light.yaml · null = none */
  readonly ratchet?: PregateRatchet | null;
  /** Optional policy file for an isolated desk. */
  readonly pregatePolicyPath?: string;
  delta?(pr: number, head: string): PregateDeltaLink | null;
  /** RECEIPT-WRITE-IDENTITY: the identity fields the receipt records for this head (kit/receipt/write-identity pregateIdentityFields ·
   *  measured at HQ by the one identity door) · undefined = none (the switch is off, or a test without git). */
  identity?(pr: number, head: string): Record<string, unknown>;
  /** RECEIPT-WRITE-IDENTITY: put one `pregate` row for the written lane into the receipt ledger (fail-open · a note for the job receipt). */
  ledgerRow?(laneDir: string): string | undefined;
  readonly hostMemAvailGb?: number;
  readonly hostKind?: (host: string) => 'spot' | 'fixed' | undefined;
}

interface RemotePregatePayload extends Partial<Omit<MainReceiptFields, 'pr' | 'head'>> {
  readonly landingMeasured?: { readonly commit?: unknown };
  readonly head?: string;
  readonly measuredMain?: string;
  readonly deltaParent?: string;
  readonly grade?: string;
  readonly focused?: readonly string[];
  readonly requiredScenes?: readonly string[];
  readonly policySceneReport?: unknown;
  readonly steps?: readonly PregateStep[];
  readonly notMeasured?: readonly string[];
  readonly focusedRaw?: string;
  readonly focusedJunit?: string;
  readonly failureTail?: string;
  readonly changedTscRaw?: string;
  readonly failure?: string | null;
  readonly focusedBaseline?: unknown;
  readonly ratchetBaseline?: unknown;
  readonly baselineFocusedRaw?: unknown;
  /** Why the tests that import the changed files could not be chosen; the other tests ran. */
  readonly neighborsNotChosen?: unknown;
}

/**
 * PREGATE-INFRA-ERROR-NOT-RED (OP 12-16 11:0x KST · #46892 · #46929 · #46933 · #46913): a pregate whose only failing step measured nothing
 * about the head is an infra outcome, not a RED verdict. 12-15 13:42 → 12-16 11:00 an orphan minim5 slot ledger lock (holder pid gone)
 * made every changed-tsc there wait 601 s → «no-free-slot: ledger lock busy» → RED sealed under the job's dedupe key, and #46913's
 * ratchet step was SIGKILLed at its 300 s cap (30 lines of output) → RED on a head that later landed. Sealed REDs blocked the same-key
 * re-ask and the land graph read them as code failures. Unmeasured = (a) changed-tsc failed with a «TSC_SLOT refused … no-free-slot»
 * line or a kill signal and printed no `error TS…` line, or (b) the ratchet runner was killed (signal · its time cap).
 * Any other failing step (a real focused failure, a TS error, a ratchet assertion) keeps the RED. Pure.
 */
const hasNamedFailedTest = (raw: string): boolean => /^\(fail\)\s+\S/mu.test(raw) || /\bAssertionError\b/u.test(raw);
const changedTscRawSignal = (raw: string): string | undefined =>
  /^\[tsc-gate\] ⛔ 실행 판정 실패 — tsc 실행 실패 \(signal=(SIG[A-Z]+)\b/mu.exec(raw)?.[1];

/** GATE-HOST-TOOLCHAIN-PARITY: detect missing or unreadable spawned binary (node, ffmpeg, etc.) so a host toolchain gap is infra, never RED. */
export function missingToolWhy(raw: string): string | null {
  if (!raw) return null;
  const executable = /(?:^|\n)(?:error:\s*)?Executable not found in \$PATH:\s*["']?([A-Za-z0-9_.-]+)/iu.exec(raw);
  if (executable) return `missing tool ${executable[1]} (Executable not found)`;
  const module = /(?:^|\n)(?:error:|Error:)\s*Cannot find module ['"]((?:@[^/'"\s]+\/)?[^./'"\s][^'"\s]*)['"]/u.exec(raw);
  if (module) return `missing tool module ${module[1]} (Cannot find module)`;
  let m = /\/usr\/bin\/env:\s*['"]?([A-Za-z0-9_.-]+)['"]?:\s*No such file or directory/u.exec(raw);
  if (m) return `missing tool ${m[1]} (env: No such file or directory)`;
  m = /\b(?:spawn|posix_spawn)(?:Sync)?\s+['"]?([A-Za-z0-9_.-]+)['"]?[^\n]*\bENOENT\b/u.exec(raw)
    ?? /\bENOENT\b[^\n]*(?:spawn|posix_spawn)\s+['"]?([A-Za-z0-9_.-]+)['"]?/u.exec(raw);
  if (m) return `missing tool ${m[1]} (ENOENT)`;
  m = /\b(?:spawn|posix_spawn)(?:Sync)?\s+['"]?([A-Za-z0-9_.-]+)['"]?[^\n]*\b(?:EACCES|Permission denied)\b/iu.exec(raw)
    ?? /\bEACCES\b[^\n]*(?:spawn|posix_spawn)\s+['"]?([A-Za-z0-9_.-]+)['"]?/u.exec(raw);
  if (m) return `unreadable tool ${m[1]} (EACCES)`;
  m = /(?:^|\n)(?:(?:sh|bash|zsh):\s*(?:\d+:\s*)?)?zsh:\s*command not found:\s*([A-Za-z0-9_.-]+)\b/u.exec(raw)
    ?? /(?:^|\n)(?:(?:sh|bash|zsh):\s*(?:\d+:\s*)?)?([A-Za-z0-9_.-]+):\s*(?:command )?not found\b/u.exec(raw);
  if (m) return `missing tool ${m[1]} (command not found)`;
  m = /(?:^|\n)(?:(?:sh|bash|zsh):\s*(?:\d+:\s*)?)?([A-Za-z0-9_.-]+):\s*Permission denied\b/iu.exec(raw);
  if (m) return `unreadable tool ${m[1]} (Permission denied)`;
  return null;
}

function stepUnmeasuredWhy(
  step: PregateStep,
  changedTscRaw: string | undefined,
  ratchetTimeoutSec: number | null,
  outputRaw: string | undefined,
): string | null {
  if (step.name === 'changed-tsc') {
    const raw = changedTscRaw ?? '';
    if (/\berror TS\d+/u.test(raw)) return null;
    if (step.exit === 124) return 'changed-tsc timeout (exit 124)';
    if (/\btimed out\b/iu.test(raw)) return 'changed-tsc timeout (timed out)';
    // pr.pregate-infra-red: only concrete host diagnostics from the sole failed
    // compiler step qualify. A timeout mentioned in a test or TS error stays RED.
    if (/^(?:error: |Error: )?(?:ENOSPC: no space left on device\b|[^\n]*: No space left on device$)/imu.test(raw))
      return 'changed-tsc host disk full';
    if (/^ssh: connect to host \S+ port \d+: (?:No route to host|Connection timed out|Connection refused|Network is unreachable)\s*$/mu.test(raw))
      return 'changed-tsc SSH connection failed';
    const toolWhy = missingToolWhy(raw);
    if (toolWhy && !toolWhy.startsWith('missing tool module ')) return `changed-tsc ${toolWhy}`;
    // ci-typecheck-changed can survive its compiler. Match its final execution failure,
    // excluding a failed fast compiler followed by a successful fallback.
    const rawSignal = changedTscRawSignal(raw);
    if (stepWasKilled({ ...step, signal: step.signal ?? rawSignal })) {
      return `changed-tsc killed (${step.signal ?? rawSignal ?? `exit ${step.exit}`}) before any TS diagnostic`;
    }
    const refused = /TSC_SLOT refused [^\n]*reason=(?:no-free-slot|never-fits)\b[^\n]*/u.exec(raw);
    return refused ? `changed-tsc not measured: no room for a type check · ${refused[0].slice(0, 160)}` : null;
  }
  if (step.name === 'public-imports' && (stepWasKilled(step) || step.exit !== 1)) {
    return `public-imports not measured (${step.signal ?? `exit ${step.exit}`})`;
  }
  if (step.noTypeRoom === true && step.exit === 2) return `${step.name} ${NO_TYPE_ROOM}`;
  if (step.name === 'focused') {
    const toolWhy = missingToolWhy(outputRaw ?? '');
    if (toolWhy?.startsWith('missing tool module ')) return null;
    if (toolWhy) return `focused ${toolWhy}`;
    if (hasNamedFailedTest(outputRaw ?? '')) return null;
    if (step.exit === 124) return 'focused timeout';
    if (stepWasKilled(step)) return `focused runner killed (${step.signal ?? `exit ${step.exit}`}) — output cut`;
  }
  if (step.name === 'ratchet') {
    const toolWhy = missingToolWhy(outputRaw ?? '');
    if (toolWhy && !toolWhy.startsWith('missing tool module ')) return `ratchet ${toolWhy}`;
    const timeoutTests = Array.isArray(step.timeoutTests) && step.timeoutTests.length && step.timeoutTests.every(t => typeof t === 'string') ? step.timeoutTests : ratchetTimeoutEvidence(outputRaw ?? '');
    if (timeoutTests.length) return `ratchet test timed out: ${timeoutTests.join(', ')}`;
    if (hasNamedFailedTest(outputRaw ?? '')) return null;
    if (step.exit === 124) return 'ratchet timeout';
    // A rounded duration can also be an assertion just before the cap (#46939).
    if (step.timedOut === true) return `ratchet runner timed out after ${step.sec ?? '?'}s — output cut`;
    if (stepWasKilled(step)) return `ratchet runner killed (${step.signal ?? `exit ${step.exit}`}) after ${step.sec ?? '?'}s${ratchetTimeoutSec !== null ? ` (cap ${ratchetTimeoutSec}s)` : ''} — output cut`;
  }
  return null;
}

export function pregateUnmeasuredWhy(
  steps: readonly PregateStep[],
  failure: string | null,
  changedTscRaw: string | undefined,
  ratchetTimeoutSec: number | null,
  outputRaw?: string,
): string | null {
  if (!failure) return null;
  const failing = steps.filter((s) => s.exit !== 0);
  if (failing.length === 0) return null;
  const reasons: string[] = [];
  for (const step of failing) {
    const why = stepUnmeasuredWhy(step, changedTscRaw, ratchetTimeoutSec, outputRaw);
    if (!why) return null;
    reasons.push(why);
  }
  return reasons.join('; ');
}

const prDigitsRe = /^\d+$/u;
const hexHeadRe = /^[0-9a-f]{7,40}$/iu;
const headPrefixLen = 12; // 출처: 내부 문서 `YAML-SYSTEM` §3 (12-hex pregate receipt dir prefix)

/** TRAIN-RATCHET-BEFORE-BOARD: the ratchet step of the light pregate (graphs/policies/pregate-light.yaml · absent = no ratchet step). */
export interface PregateRatchet { readonly tests: readonly string[]; readonly timeoutSec: number; /** optional bun test per-test ceiling in seconds (--timeout); absent = bun default */ readonly perTestTimeoutSec?: number; /** cheap check: no new group of affected tests starts this many seconds after it began; absent = no limit */ readonly affectedBudgetSec?: number; /** cheap check: a group of affected tests still running then is stopped and named as not measured; absent = no limit */ readonly affectedEndSec?: number; /** cheap check: fixed test files that run at the same time, each in its own process; absent = one */ readonly atOnce?: number; /** a listed test absent from the checkout: fail (default) · record */ readonly onMissing?: 'fail' | 'record' }
export function parsePregateLightPolicy(src: string): { ratchet: PregateRatchet | null } {
  const d = parseYaml(src) as Record<string, any> | null;
  if (!d || d.schema !== 1) throw new Error('pregate-light policy: schema 1 required');
  const r = d.ratchet;
  if (r === undefined || r === null) return { ratchet: null };
  if (!Array.isArray(r.tests) || !r.tests.length || r.tests.some((t: unknown) => typeof t !== 'string' || !/^[A-Za-z0-9_./*@%+-]+$/u.test(t) || t.includes('..'))) throw new Error('pregate-light policy: ratchet.tests must be a list of plain paths / globs');
  if (typeof r.timeout_sec !== 'number' || !Number.isInteger(r.timeout_sec) || r.timeout_sec < 1) throw new Error('pregate-light policy: ratchet.timeout_sec must be a positive integer');
  if (r.per_test_timeout_sec !== undefined && (typeof r.per_test_timeout_sec !== 'number' || !Number.isInteger(r.per_test_timeout_sec) || r.per_test_timeout_sec < 1)) throw new Error('pregate-light policy: ratchet.per_test_timeout_sec must be a positive integer');
  if (r.affected_budget_sec !== undefined && (!Number.isInteger(r.affected_budget_sec) || r.affected_budget_sec < 1)) throw new Error('pregate-light policy: ratchet.affected_budget_sec must be a positive integer');
  if (r.affected_end_sec !== undefined && (!Number.isInteger(r.affected_end_sec) || r.affected_budget_sec === undefined || r.affected_end_sec <= r.affected_budget_sec)) throw new Error('pregate-light policy: ratchet.affected_end_sec must be an integer above affected_budget_sec');
  if (r.at_once !== undefined && (!Number.isInteger(r.at_once) || r.at_once < 1)) throw new Error('pregate-light policy: ratchet.at_once must be a positive integer');
  if (r.on_missing !== undefined && r.on_missing !== 'fail' && r.on_missing !== 'record') throw new Error('pregate-light policy: ratchet.on_missing must be fail or record');
  return { ratchet: { tests: r.tests as string[], timeoutSec: r.timeout_sec, ...(r.per_test_timeout_sec !== undefined ? { perTestTimeoutSec: r.per_test_timeout_sec } : {}), ...(r.affected_budget_sec !== undefined ? { affectedBudgetSec: r.affected_budget_sec } : {}), ...(r.affected_end_sec !== undefined ? { affectedEndSec: r.affected_end_sec } : {}), ...(r.at_once !== undefined ? { atOnce: r.at_once } : {}), onMissing: r.on_missing === 'record' ? 'record' : 'fail' } };
}
const pregateLightPolicyPath = () => resolve(import.meta.dir, '../../../graphs/policies/pregate-light.yaml');
/** JUDGE-RECEIPT-SKIPS-RATCHET: the steps a landed PR's receipt leaves to main's own regular check (pregate-light.yaml
 *  landed_not_measured). The receipt names them as not measured; an open PR still runs every step. */
export const landedNotMeasured = (merged: boolean, path = pregateLightPolicyPath()): readonly string[] => {
  if (!merged || !existsSync(path)) return [];
  const steps: unknown = parseYaml(readFileSync(path, 'utf8'))?.landed_not_measured ?? [];
  // the ratchet (refreshMain) and the types (main-types-check) have a regular check on main: any other name would be a step nobody measures
  if (!Array.isArray(steps) || steps.some((s) => s !== 'ratchet' && s !== 'changed-tsc')) throw new Error('pregate-light policy: landed_not_measured may name only ratchet and changed-tsc');
  return steps;
};
export const loadPregateRatchet = (path = pregateLightPolicyPath(), root = repoRoot()): PregateRatchet | null => {
  if (!existsSync(path)) return null; // the file is the switch: absent = the old three steps
  return parsePregateLightPolicy(withSharedRatchetTests(withOpsValuesText('pregate-light.yaml', readFileSync(path, 'utf8')), root)).ratchet;
};
/** PREGATE-TRAIN-RATCHET-PARITY: `ratchet.tests_from: always-ratchets` = the test list is graphs/policies/always-ratchets.yaml (the set
 *  the RES pregate and the train's RATCHET_PREFLIGHT run) — read through its one resolver, never copied. A list here as well = refused
 *  (two sources drift: 12-09 this file lacked ci-isolation-hardcode-gate). No tests_from = the policy text unchanged. */
export function withSharedRatchetTests(src: string, root: string): string {
  const d = parseYaml(src) as Record<string, any> | null;
  const from = d?.ratchet?.tests_from;
  if (from === undefined) return src;
  if (from !== 'always-ratchets') throw new Error(`pregate-light policy: ratchet.tests_from must be always-ratchets (got ${JSON.stringify(from)})`);
  if (d!.ratchet.tests !== undefined) throw new Error('pregate-light policy: ratchet.tests and ratchet.tests_from both set — one source only');
  const { tests_from: _shared, ...ratchet } = d!.ratchet;
  return stringifyYaml({ ...d, ratchet: { ...ratchet, tests: loadAlwaysRatchetPatterns(root) } });
}

/** A244 compares the same Bun selection on both trees, including fixes on head.
 * Keep the legacy name lists for reporting and the main log separately for receipt hashing. */
/** Runs test files side by side, each in its own process group, and ends all of them at the limit. Its own program, because the check itself waits for each step. */
const BESIDE_RUNNER_JS = String.raw`
const { spawn } = require('node:child_process'), fs = require('node:fs');
const { args, list, lanes, ms, each, at } = JSON.parse(process.env.PREGATE_BESIDE), live = new Set();
const { PREGATE_BESIDE: _own, ...env } = process.env;
let next = 0, over = false;
const kill = pid => { try { process.kill(-pid, 'SIGKILL'); } catch {} };
const start = () => {
  if (over || next >= list.length) return;
  const i = next++, out = fs.openSync(at + i + '.out', 'w'), err = fs.openSync(at + i + '.err', 'w');
  const child = spawn('bun', [...args, '--reporter=junit', '--reporter-outfile=' + at + i + '.xml', list[i]], { detached: true, stdio: ['ignore', out, err], env });
  fs.closeSync(out); fs.closeSync(err); live.add(child.pid);
  const limit = each && setTimeout(() => done(null, null, true), each); // OWN-TEST-HAS-A-LIMIT
  const done = (code, signal, late) => {
    clearTimeout(limit);
    if (child.pid) kill(child.pid); // what the test left running
    if (!live.delete(child.pid)) return;
    if (!over) fs.writeFileSync(at + i + '.end', JSON.stringify({ code, signal, late }));
    start();
  };
  child.on('error', () => done(127, null)); child.on('exit', done);
};
setTimeout(() => { over = true; for (const pid of live) kill(pid); process.exit(0); }, ms).unref();
for (let n = 0; n < lanes; n++) start();`;

export const FOCUSED_BASELINE_JS = 'const compareFailures = ' + compareFailures.toString() + ';const besideRunner = ' + JSON.stringify(BESIDE_RUNNER_JS) + ';' + String.raw`
/* Runner invocation belongs inside testRunBeside:
if (ms > 0) spawnSync(process.execPath, ['-e', besideRunner], { stdio: 'ignore', env: { ...env, PREGATE_BESIDE: JSON.stringify({ args, list, lanes, ms, each: options.each, at: join(dir, tag) }) } });
*/
let baselineFocusedRaw;
/** One run of bun's tests, with the junit file it writes at its end: compareFailures reads which tests failed from there. */
const testRun = (args, files, options) => {
  const fs = require('node:fs');
  const dir = fs.mkdtempSync(join(require('node:os').tmpdir(), 'pregate-junit-'));
  try {
    const out = join(dir, 'junit.xml');
    const r = spawnSync('bun', [...args, '--reporter=junit', '--reporter-outfile=' + out, ...files], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, ...options, env: { ...process.env, ...(options?.env || {}), ...gateBaselineEnv } });
    return Object.assign(r, { files, log: (r.stdout || '') + (r.stderr || ''), junit: fs.existsSync(out) ? fs.readFileSync(out, 'utf8') : null });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
};
// LIGHT-RULES-SIDE-BY-SIDE: each file in a process of its own, atOnce of them at a time, all inside one time limit. A file that fails beside others has
// not answered yet: it runs again alone, and only that run counts. A file without an answer at the end makes the whole run unmeasured, as before.
/* The runner reads the per-file limit along with the shared run configuration:
const { args, list, lanes, ms, each, at } = JSON.parse(process.env.PREGATE_BESIDE), live = new Set();
*/
const testRunBeside = (args, files, options, atOnce) => {
  const fs = require('node:fs'), began = Date.now();
  const dir = fs.mkdtempSync(join(require('node:os').tmpdir(), 'pregate-beside-'));
  const text = f => fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '';
  try {
    const go = (list, lanes, tag) => {
      const env = { ...process.env, ...(options.env || {}), ...gateBaselineEnv };
      const ms = options.timeout - (Date.now() - began), at = i => join(dir, tag + i);
if (ms > 0) spawnSync(process.execPath, ['-e', besideRunner], { stdio: 'ignore', env: { ...env, PREGATE_BESIDE: JSON.stringify({ args, list, lanes, ms, each: options.each, at: join(dir, tag) }) } });
      return list.map((file, i) => {
        const end = text(at(i) + '.end') ? JSON.parse(text(at(i) + '.end')) : { late: true };
        return { file, status: end.late ? null : end.code, signal: end.signal || undefined, late: !!end.late, stdout: text(at(i) + '.out'), stderr: text(at(i) + '.err'), junit: text(at(i) + '.xml') || null };
      });
    };
    const bad = p => p.status !== 0 || !p.junit, parts = go(files, atOnce, 'a');
    const again = atOnce > 1 ? parts.filter(p => bad(p) && !p.late).map(p => p.file) : [];
    for (const p of again.length ? go(again, 1, 'b') : []) parts[files.indexOf(p.file)] = p;
    const late = parts.some(p => p.late), last = parts.find(p => p.signal || !p.junit) || parts.find(bad) || parts[0];
    const all = key => parts.map(p => p[key] || '').join('\n');
    return { status: late ? null : last.status, signal: last.signal, ...(late ? { error: Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' }) } : {}), stdout: all('stdout'), stderr: all('stderr'),
      log: parts.map(p => p.stdout + p.stderr).join('\n'), files, stood: parts.filter(p => p.late).map(p => p.file), parts: parts.map(p => ({ log: p.stdout + p.stderr, junit: p.junit, files: [p.file] })), junit: parts.every(p => p.junit) ? all('junit') : null };
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
};
// ratchet = { args, env } of the ratchet step: only its failing files run again, on the main it was merged with
const measureFocusedBaseline = (headRun, files, ratchet) => {
  try {
    const fbFs = require('node:fs');
    if (headRun.stood?.length) return { error: 'stood longer than its limit: ' + headRun.stood.join(', ').slice(0, 300) };
    if (headRun.error || headRun.signal || (headRun.status !== 0 && headRun.status !== 1)) return { error: 'head focused run interrupted' };
    // bun writes its report file last: exit 0 without one is a run that something ended early, its later files never ran
    if (!headRun.junit) return { error: 'head focused run did not reach its end' };
    const mine = headRun.status === 0 ? [] : compareFailures(headRun).all;
    if (headRun.status !== 0 && !mine.length) return { error: 'head focused failed without a named failure' };
    const mainSha = main.status === 0 ? main.stdout.trim() : '';
    if (!mainSha) return { error: 'origin/main unavailable' };
    const listed = run('git', ['--literal-pathspecs', 'ls-tree', '-rz', '--name-only', mainSha, '--', ...files]);
    if (listed.status !== 0 || listed.error) return { error: 'main test listing failed' };
    const tracked = new Set(listed.stdout.split('\0'));
    // GREEN-NEEDS-NO-MAIN-RUN: main is asked whether a failure is its own. A run without one has nothing to ask, whatever main would say.
    // MAIN-IS-ASKED-WHAT-FAILED (12-29): main ran every test of the check again, also when all had passed here. Over 30 hours 224 of 349 checks had no failure
    // to compare; with one, main's run took up to 290 s, and checks that ended at 15 min had spent 560 to 650 s before types and rules began. Main now runs
    // the files that failed here and the ones they ran beside. A failure that names no file of this check asks main for all of them.
    const failedIn = f => mine.some(k => k.startsWith(f + ' > ')), beside = new Set((headRun.parts || []).filter(p => p.files.some(failedIn)).flatMap(p => p.files));
    const asked = f => failedIn(f) || (!ratchet && (beside.has(f) || mine.some(k => !files.some(x => k.startsWith(x + ' > ')))));
    const mainFiles = files.filter(f => mine.length && tracked.has(f) && asked(f)).sort();
    let baseFails = [], bRun = { log: '', junit: '<testsuites></testsuites>' }; // nothing to compare, or none of these files is on main
    if (mainFiles.length) {
      const tmp = fbFs.mkdtempSync(join(require('node:os').tmpdir(), 'pregate-main-'));
      try {
        const add = run('git', ['worktree', 'add', '--detach', tmp, mainSha]);
        if (add.status !== 0) return { error: 'main worktree add failed: ' + ((add.stderr || '') + (add.stdout || '')).trim().slice(-200) };
        const dirs = new Set(['.']);
        for (const f of mainFiles) for (let d = dirname(f); d && d !== '.' && d !== '/'; d = dirname(d)) dirs.add(d);
        for (const d of dirs) {
          const src = join(process.cwd(), d, 'node_modules');
          const dst = join(tmp, d, 'node_modules');
          if (fbFs.existsSync(src) && fbFs.existsSync(join(tmp, d)) && !fbFs.existsSync(dst)) fbFs.symlinkSync(src, dst);
        }
        bRun = testRun(ratchet ? ratchet.args : ['test'], mainFiles, { cwd: tmp, timeout: baselineTimeoutMs, ...(ratchet ? { env: ratchet.env } : {}) });
        if (!ratchet) baselineFocusedRaw = bRun.log;
        if (bRun.status === 124 || bRun.error?.code === 'ETIMEDOUT') return { error: 'baseline-focused TIMEOUT' };
        if (bRun.error || (bRun.status !== 0 && bRun.status !== 1)) return { error: 'main focused run did not finish: ' + String(bRun.error || bRun.signal || 'exit ' + bRun.status).slice(0, 200) };
        if (!bRun.junit) return { error: 'main focused run did not reach its end' };
        if (bRun.status !== 0) baseFails = compareFailures(bRun).all;
        if (bRun.status !== 0 && !baseFails.length) return { error: 'main focused failed without a named failure' };
      } finally {
        run('git', ['worktree', 'remove', '--force', tmp]);
        try { fbFs.rmSync(tmp, { recursive: true, force: true }); } catch {}
      }
    }
    const { fresh: newRed, preexisting, unknown, grown, differs } = headRun.status === 0
      ? { fresh: [], preexisting: [], unknown: [], grown: {}, differs: [] } : compareFailures(headRun, bRun, !!ratchet);
    // a new failure stops the PR whatever else is unclear; without one, an unclear failure is measured again
    if (unknown.length && !newRed.length) return { error: 'could not be judged: ' + unknown.slice(0, 5).join(' · ').slice(0, 300) };
    return { mine: mine.length, onMain: baseFails.length, newFailures: newRed, newRed, preexisting, ...(unknown.length ? { unknown } : {}), mainSha, mainFiles, ...(mine.length ? {} : { mainNotRun: true }), baseFailures: baseFails, ...(ratchet ? { grown, differs } : {}) };
  } catch (e) {
    return { error: 'baseline threw: ' + String(e && e.message || e).slice(0, 200) };
  }
};`;

/** PREGATE-PUBLIC-IMPORTS (12-22 #51064 · #51065): the hand line stopped two heads the light pregate had passed, because a published file
 *  imported one the public copy leaves out. The gate's own script judges the PR as it would land, against that same main: only what the
 *  PR adds stops it. Exit 2 = not measured (pregateUnmeasuredWhy). A head that cannot merge and is older than the check says so. */
const PUBLIC_IMPORTS_JS = String.raw`const publicImportsStep = () => {
  const gate = 'scripts/ci-public-export-import-gate.ts';
  const { readFileSync } = require('node:fs');
  const mainSha = main.status === 0 ? main.stdout.trim() : '';
  const merged = onMainMerge();
  try {
    const step = { name: 'public-imports', exit: 0, tree: merged ? 'main-merge' : 'head' };
    if (!existsSync(gate) || !readFileSync(gate, 'utf8').includes('--new-since')) {
      const known = !!mainSha && run('git', ['grep', '-q', '-e', '--new-since', mainSha, '--', gate]).status === 0;
      if (known && (merged || mainSha === base)) return { step: { ...step, exit: 1 }, said: gate + ' lost its --new-since check' };
      return { step: { ...step, skipped: known ? 'the head cannot merge and is older than this check' : 'main has no such check' }, said: '' };
    }
    const r = run('bun', [gate, '--new-since', merged ? mainSha : base]);
    return { step: { ...step, exit: r.status ?? 2, ...(r.signal ? { signal: r.signal } : {}) }, said: outputTail(r) };
  } finally { if (merged) run('git', ['checkout', '-q', '--detach', head]); }
};`;

/** LANDED-COMMIT-IS-THE-PROOF (12-29): the head of a landed PR often no longer merges with today's main, and its check then ended without a test. What landed
 *  was the landing commit: it is checked out and measured against the main it landed on. Only for a merge that conflicts, and only for a commit that is on
 *  main; anything else keeps the conflict. */
export const LANDING_WHY = 'landing commit, because the head conflicts with main';
function landingCommitScript(landings: Readonly<Record<string, string>>): string[] {
  if (!Object.keys(landings).length) return ['const onLandingCommit = () => false;'];
  return [
    `const landing = ${JSON.stringify(landings)}[head];`,
    "const onLandingCommit = () => {",
    "  if (!landing || !mergeConflict || run('git', ['merge-base', '--is-ancestor', landing, mainShaStr]).status !== 0) return false;",
    "  const parents = run('git', ['rev-list', '--parents', '-n', '1', landing]);",
    "  const before = (parents.stdout || '').trim().split(' ');",
    "  if (parents.status !== 0 || before[0] !== landing || before.length !== 2) return false;",
    "  if (run('git', ['checkout', '-q', '--detach', landing]).status !== 0) { run('git', ['checkout', '-q', '-f', '--detach', head]); return false; }",
    `  landingMeasured = { commit: landing, why: ${JSON.stringify(LANDING_WHY)} };`,
    "  main = { ...main, stdout: before[1] }; mainShaStr = before[1]; mergeMainError = '';",
    "  return true;",
    "};",
  ];
}

/** Remote script in the isolated checkout: focused and changed-tsc check clean main ⊕ head when available. */
function failureTailLimit(): number {
  const policy = parseYaml(readFileSync(pregateLightPolicyPath(), 'utf8')) as { failure_tail_chars?: unknown };
  if (!Number.isSafeInteger(policy.failure_tail_chars) || (policy.failure_tail_chars as number) < 1) throw new Error('pregate-light policy: positive failure_tail_chars required');
  return policy.failure_tail_chars as number;
}

/** MEASURED-RED-IS-TOLD: after this many seconds a light check whose own test is red starts no further step. */
function redEndsSec(): number {
  const n = (withOpsValues('pregate-light.yaml', parseYaml(readFileSync(pregateLightPolicyPath(), 'utf8'))) as { red_ends_sec?: unknown } | null)?.red_ends_sec;
  if (!Number.isSafeInteger(n) || (n as number) < 0) throw new Error('pregate-light policy: red_ends_sec must be a whole number of seconds');
  return n as number;
}

function baselineTimeoutMs(): number {
  const policy = parseYaml(readFileSync(pregateLightPolicyPath(), 'utf8')) as { baseline_timeout_sec: number };
  const seconds = policy.baseline_timeout_sec;
  if (!Number.isSafeInteger(seconds)) throw new Error('pregate-light policy: baseline_timeout_sec required');
  return Math.max(1, seconds) * 1000; // not-policy: seconds to milliseconds
}

// One finder ships in both the single check and a main trip. Unknown scope always fails closed.
const REQUIRED_SCENES_JS = String.raw`const findRequiredScenes = range => {
  const fs = require('node:fs'), path = require('node:path');
  const resolver = 'scripts/ratchets/path-required-scenes.ts';
  if (!fs.existsSync(resolver)) throw new Error('required scenes unknown: finder absent');
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'pregate-scenes-'));
  try {
    const file = path.join(dir, 'changed');
    const diff = run('git', ['diff', '-z', '--no-renames', '--name-only', range]);
    if (diff.status !== 0) throw diff.error || new Error(diff.stderr || 'required scene diff failed');
    fs.writeFileSync(file, diff.stdout);
    const list = run('bun', [resolver, '--json', '--changed-from', file]);
    if (list.status !== 0) throw list.error || new Error(list.stderr || 'required scene finder failed');
    const result = JSON.parse(list.stdout), paths = result.tests;
    if (!Array.isArray(paths) || paths.some(p => typeof p !== 'string' || !/^[A-Za-z0-9_./-]+\.test\.ts$/u.test(p) || !fs.existsSync(p))) throw new Error('invalid required scenes');
    const policy = result.policyScenes;
    if (policy !== undefined) {
      const valid = a => Array.isArray(a) && a.every(p => typeof p === 'string' && /^src\/ux-sim\/sim-world\/[A-Za-z0-9_./-]+\.ts$/u.test(p) && !p.split('/').includes('..'));
      if (!valid(policy.selected) || !valid(policy.omitted) || !Number.isSafeInteger(policy.timeoutSec) || policy.timeoutSec < 1 || !policy.references || typeof policy.references !== 'object') throw new Error('invalid policy scenes');
      for (const p of policy.selected) if (!fs.existsSync(p) || !p.endsWith('.test.ts') && (!Array.isArray(policy.references[p]) || !policy.references[p].length || policy.references[p].some(r => typeof r !== 'string' || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u.test(r)))) throw new Error('unregistered policy scene: ' + p);
      paths.policyScenes = policy;
    }
    return paths;
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
};`;

export function buildPregateLightScript(ratchet: PregateRatchet | null = null, delta: PregateDeltaLink | null = null, notMeasured: readonly string[] = [], stepCheckpoints: readonly PregateStepCheckpoint[] = [], landings: Readonly<Record<string, string>> = {}, /** the PR's branch: names its own review record among several */ branch = ''): string {
  const atOnce = ratchet?.atOnce ?? 1;
  if (notMeasured.includes('ratchet')) ratchet = null;
  const maxAffected = (parseYaml(readFileSync(pregateLightPolicyPath(), 'utf8')) as { max_affected_tests?: unknown }).max_affected_tests;
  const steps = '__FINISHED_STEPS__', script = [
    "const { spawnSync } = require('node:child_process');",
    "const { createHash } = require('node:crypto');",
    "const { existsSync } = require('node:fs');",
    "const { basename, dirname, join } = require('node:path');",
    `const gateBaselineEnv = ${JSON.stringify(gateTestBaseline(process.env))};`,
    "const run = (cmd, args, env, timeout) => spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, env: { ...process.env, ELANOUS_HEAVY_WORK_LANE: 'gate-desk', ...(env || {}), ...gateBaselineEnv }, ...(timeout ? { timeout } : {}) });",
    "const head = run('git', ['rev-parse', 'HEAD']).stdout.trim();",
    "let main = run('git', ['rev-parse', '--verify', 'refs/remotes/origin/main^{commit}']);",
    "let mainShaStr = main.status === 0 ? main.stdout.trim() : '';",
    "let base = mainShaStr ? run('git', ['merge-base', head, mainShaStr]).stdout.trim() : '';",
    "if (!base || base === head) base = run('git', ['rev-parse', 'HEAD~1']).stdout.trim();",
    `const notMeasured = ${JSON.stringify(notMeasured)};`,
    `const tailLimit = ${failureTailLimit()}, beganAt = Date.now(), redEndsMs = ${redEndsSec() * 1000};`,
    `const savedCheckpoints = new Map(${stepCheckpoints.length ? `JSON.parse(require('node:zlib').brotliDecompressSync(Buffer.from('${steps}', 'base64')).toString('utf8'))` : '[]'});`,
    "const stepInputHash = (obj) => createHash('sha256').update(JSON.stringify(obj)).digest('hex');",
    "const reusableCheckpoint = (name, inputHash) => {",
    "  const cp = savedCheckpoints.get(name);",
    "  if (!cp || cp.inputHash !== inputHash || !cp.step || cp.step.name !== name || typeof cp.step.exit !== 'number') return null;",
    "  if (cp.step.exit !== 0 || cp.step.signal || cp.step.timedOut) return null;",
    "  return cp;",
    "};",
    `const emitStepCheckpoint = (cp) => { if (cp && cp.step && !cp.step.signal && !cp.step.timedOut) console.log(${JSON.stringify(STEP_CHECKPOINT_PREFIX)} + JSON.stringify({ ...cp, main: mainShaStr, at: Date.now() })); };`,
    "const outputTail = r => ((r.stdout || '') + (r.stderr || '')).slice(-tailLimit);",
    `const baselineTimeoutMs = ${baselineTimeoutMs()};`,
    FOCUSED_BASELINE_JS,
    RATCHET_TIMEOUT_JS,
    "const range = base ? `${base}..${head}` : 'HEAD~1..HEAD';",
    // Resolve the whole PR before delta can return. Preserve deleted rename sources and NUL delimiters.
    REQUIRED_SCENES_JS,
    String.raw`let requiredScenes;
try { if (existsSync('scripts/ratchets/path-required-scenes.ts')) requiredScenes = findRequiredScenes(range); }
catch (error) {
  const failure = 'required-scenes';
  console.log('__GATE_DESK_PREGATE_BEGIN__');
  console.log(JSON.stringify({ head, base, requiredScenes: [], focused: [], steps: [{ name: failure, exit: 1 }], notMeasured, failure, failureTail: String(error).slice(-tailLimit) }));
  console.log('__GATE_DESK_PREGATE_END__');
  process.exit(1);
}`,
    // The PR as it would land; a failed merge must never silently fall back to head.
    "let mergeMainError = '', mergeConflict = false, landingMeasured;",
    "const onMainMerge = () => {",
    "  if (landingMeasured) return run('git', ['checkout', '-q', '--detach', landingMeasured.commit]).status === 0;",
    "  const mainSha = main.status === 0 ? main.stdout.trim() : '';",
    "  if (!mainSha) { mergeMainError = 'could not read origin/main'; return false; }",
    "  if (mainSha === base || run('git', ['merge-base', '--is-ancestor', head, mainSha]).status === 0) return false;",
    "  const mt = run('git', ['merge-tree', '--write-tree', mainSha, head]);",
    "  if (mt.status !== 0) { mergeConflict = mt.status === 1; mergeMainError = outputTail(mt) || 'merge-tree failed'; return false; }",
    "  const tree = (mt.stdout || '').split('\\n')[0].trim();",
    "  const ident = { GIT_AUTHOR_NAME: 'pregate', GIT_AUTHOR_EMAIL: 'pregate@invalid', GIT_COMMITTER_NAME: 'pregate', GIT_COMMITTER_EMAIL: 'pregate@invalid' };",
    "  const mc = /^[0-9a-f]{40,64}$/u.test(tree) ? run('git', ['commit-tree', tree, '-p', mainSha, '-p', head, '-m', 'pregate main+head'], ident) : null;",
    "  const merged = mc && mc.status === 0 ? mc.stdout.trim() : '';",
    "  if (!merged) { mergeMainError = mc ? outputTail(mc) || 'commit-tree failed' : 'merge-tree returned no tree'; return false; }",
    "  const checkout = run('git', ['checkout', '-q', '--detach', merged]);",
    "  if (checkout.status !== 0) { mergeMainError = outputTail(checkout) || 'merge checkout failed'; return false; }",
    "  return true;",
    "};",
    PUBLIC_IMPORTS_JS,
    // Both full and receipt-delta checks must select the same tests beside the change. A landed PR's receipt proves its own tests only (landed_not_measured).
    TESTS_BESIDE_JS,
    `const besideMs = ${besideBudgetSec() * 1000}, ownMs = ${ownTestMaxSec() * 1000}, atOnce = ${atOnce}, landedOnly = ${notMeasured.includes('ratchet')};`,
    ...deltaPregateScript(delta),
    // Discover neighbors on the same main-merged tree that runs them.
    ...landingCommitScript(landings),
    "const focusedMerged = onMainMerge() || onLandingCommit();",
    "const files = (run('git', ['diff', '--name-only', range]).stdout || '').split('\\n').map(s => s.trim()).filter(Boolean);",

    "const outputs = {};",
    "const steps = [];",
    "const diffInputHash = stepInputHash({ step: 'diff-check', head, base, range });",
    "const savedDiff = reusableCheckpoint('diff-check', diffInputHash);",
    "if (savedDiff) {",
    "  steps.push(savedDiff.step);",
    "  outputs['diff-check'] = savedDiff.output || '';",
    "} else {",
    "  const diffChk = run('git', ['diff', '--check', range]);",
    "  const diffStep = { name: 'diff-check', exit: diffChk.status ?? 1, ...(diffChk.signal ? { signal: diffChk.signal } : {}) };",
    "  steps.push(diffStep);",
    "  outputs['diff-check'] = outputTail(diffChk);",
    "  if (!diffChk.error && !diffChk.signal) emitStepCheckpoint({ name: 'diff-check', inputHash: diffInputHash, step: diffStep, output: outputs['diff-check'] });",
    "}",
    "const isCode = f => /\\.(ts|tsx|js|mjs|cjs)$/u.test(f) && !/^(docs|evidence|graphs)\\//u.test(f);",
    "const codeFiles = files.filter(isCode);",
    "const grade = codeFiles.length === 0 ? 'L0' : 'L2';",
    "const focusedSet = new Set(requiredScenes || []);",
    "for (const f of ownTests(codeFiles)) focusedSet.add(f);",
    // LIGHT-CHECK-RUNS-FROM-THE-INSTALL (12-25 17:15: an installed app has no seat-state/, and every light check ended before it began): the manual
    // lane's resolver is read in the checkout under test. These tests come on top of the others: when they cannot be chosen the receipt says so and
    // the rest of the check runs.
    `const affectedLimit = ${Number.isSafeInteger(maxAffected) && (maxAffected as number) > 0 ? maxAffected as number : 0};`,
    String.raw`let neighborsNotChosen, chosen = [];
if (grade === 'L2') {
 try {
  if (!affectedLimit) throw new Error('pregate-light policy: positive max_affected_tests required');
  const lane = require('node:fs').readFileSync('seat-state/RES/tools/pregate.py', 'utf8');
  const part = ['ts_code_string_spans', 'ts_import_specifiers', '_relative_import_targets', 'resolve_import_candidates', 'resolve_import_in', 'import_neighbor_tests', 'import_neighbor_tests_direct'].map(name => {
   const found = new RegExp('^def ' + name + '\\([\\s\\S]*?(?=^def |^class |(?![\\s\\S]))', 'm').exec(lane);
   if (!found) throw new Error('affected test selector function missing: ' + name);
   return found[0];
  });
  const source = "import os,re,subprocess\nfrom pathlib import PurePosixPath\nTEST_SUFFIXES = ('.test.ts', '.test.tsx', '.spec.ts', '.spec.tsx')\nIMPORT_SPECIFIER_TAIL = re.compile(r'(?:\\bfrom\\s|\\bimport\\s|\\brequire\\s*\\()\\s*[(\\s]*$')\n" + part.join('\n');
  const program = "import json,pathlib,sys\nm={'__file__':'pregate.py','__name__':'affected_selector'}\nexec(compile(sys.stdin.read(),'pregate.py','exec'),m)\nprint(json.dumps(m['import_neighbor_tests'](pathlib.Path('.'),json.loads(sys.argv[1]))))";
  const selected = spawnSync('python3', ['-c', program, JSON.stringify(codeFiles)], { encoding: 'utf8', input: source, timeout: 30000, maxBuffer: 64 * 1024 * 1024 });
  if (selected.status !== 0) throw new Error('affected test selection failed: ' + (selected.error ? String(selected.error) : outputTail(selected)));
  const neighbors = JSON.parse(selected.stdout);
  if (!Array.isArray(neighbors) || neighbors.some(f => typeof f !== 'string' || f.startsWith('/') || f.split('/').some(p => p === '..' || p === '.git' || p === 'node_modules') || !/\.(?:test|spec)\.tsx?$/u.test(f))) throw new Error('invalid affected test selection');
  chosen = neighbors.filter(f => !focusedSet.has(f) && existsSync(f)).slice(0, affectedLimit);
 } catch (error) { neighborsNotChosen = '이웃 시험: 못 고름 · ' + String(error).slice(-600); }
}`,
    // #47666: a body-only edit need not mention a scene ID. Resolve the matching SimKit shard
    // only when every changed code file is a scene. Never cover unrelated code with a scene.
    // SCENE-PR-FINDS-ITS-PACK: the pack that names the file, whatever either is called. A capital letter in the name, or a pack of
    // another name, used to leave a PR of scenes without one focused stage.
    String.raw`const packs = codeFiles.map(f => /^src\/ux-sim\/sim-world\/.+\.ts$/u.test(f) && existsSync(f)
  ? (run('git', ['grep', '-lF', '-e', f, 'HEAD', '--', 'src/ux-sim/worlds/packs/']).stdout || '').split('\n').map(l => /packs\/([\w.-]+\/[\w.-]+)\.yaml$/u.exec(l)?.[1]).filter(Boolean) : []);
const sceneRefs = [...new Set(packs.flat())];
const sceneOnly = codeFiles.length > 0 && packs.every(p => p.length > 0);
const bunTests = [...focusedSet].sort();
let focusedBeside = [];
try { focusedBeside = [...new Set([...(landedOnly ? [] : testsBeside()), ...chosen])].filter(f => !focusedSet.has(f)); } catch (error) { focusedBeside = chosen; neighborsNotChosen = ['이웃 시험: 못 고름 · ' + String(error).slice(-300), neighborsNotChosen].filter(Boolean).join(' · '); }
let focused = sceneOnly ? [...sceneRefs, ...bunTests].sort() : [...bunTests, ...focusedBeside].sort();
// POLICY-FILE-RUNS-THE-KEY-TEST (12-29): a PR took three settable values out of a policy file; no import leads from a .yaml to a test, so main stood red
// for over an hour. Counted after hasOwnStage: this test never stands for the missing test of the changed code.
const ownStage = [...focused], hasOwnStage = ownStage.length > 0;
// PACKAGE-LIST-IS-CHECKED (12-31): the same for package.json. One line taken out of its files list, and for four hours the release step refused the package of main.
for (const [changed, keyTest] of [[/^graphs\/policies\/.+\.ya?ml$/u, 'src/kit/ops-values/ops-values.test.ts'], [/^package\.json$/u, 'src/version/customer-package-files.test.ts']]) {
  if (files.some(f => changed.test(f)) && existsSync(keyTest) && !focused.includes(keyTest)) { bunTests.push(keyTest); focused = [...focused, keyTest].sort(); }
}
// EMPTY-TEST-IS-NO-TEST (12-30): bun ends with exit 0 for a file without a test, and for a test that compares nothing, so either one stood for the test
// of the change. The run says what each file did. A test that was skipped here, or that uses anything of ours or an assert of its own, counts: 1 of the
// 269 test files of 200 landed changes makes no expect() call, and it judges through its scene.
const didNothing = (file, junit) => {
  const suite = junit.split('<testsuite ').find(part => part.includes(' file="' + file + '"')), n = key => Number(new RegExp(' ' + key + '="([0-9]+)"', 'u').exec(suite || '')?.[1] ?? 0);
  if (n('assertions') || n('skipped')) return false;
  return !n('tests') || !/assert|throw|['"\x60](?:\.{1,2}|@|src|apps)\//u.test(require('node:fs').readFileSync(file, 'utf8'));
};
const onlyEmptyTests = junit => !sceneRefs.length && ownStage.length > 0 && ownStage.every(file => /\.(?:test|spec)\./u.test(file) && existsSync(file) && didNothing(file, junit));`,
    "let focusedRaw = '';",
    "let focusedJunit;",
    "let changedTscRaw;",
    "let failure = steps[0].exit !== 0 ? 'diff-check' : null;",
    "let focusedBaseline, ratchetBaseline;",
    // AUTOPSY-LAND-NO-FOCUSED-STAGE: a code diff with no runnable focused test used to stay grade L2 and skip the
    // focused step (empty set → land refuses «no-focused-stage» after a green light receipt, seven repeats). The
    // stage is missing here, before changed-tsc, so the receipt is RED no-focused-stage instead of a skipped stage.
    "if (grade !== 'L0' && !hasOwnStage) { steps.push({ name: 'no-focused-stage', exit: 1 }); if (!failure) failure = 'no-focused-stage'; }",
    // Focused and changed-tsc must observe the same main-merged checkout.
    // onMainMerge already ran before discovery so tests added on main are included.
    "if (mergeMainError) { steps.push({ name: 'merge-main', exit: 1 }); outputs['merge-main'] = mergeMainError; failure = 'merge-main'; }",
    String.raw`const policySceneReport = requiredScenes?.policyScenes ? { selected: requiredScenes.policyScenes.selected, omitted: [...requiredScenes.policyScenes.omitted], omittedCount: requiredScenes.policyScenes.omitted.length, results: [] } : undefined;
if (policySceneReport && policySceneReport.selected.length && !mergeMainError) {
  const fs = require('node:fs'), os = require('node:os'), limitAt = Date.now() + requiredScenes.policyScenes.timeoutSec * 1000;
  const remaining = () => Math.max(0, limitAt - Date.now());
  const temp = fs.mkdtempSync(join(os.tmpdir(), 'policy-scene-base-'));
  let added = false, bad = false;
  const baseline = () => {
    if (added) return true;
    if (!base || run('git', ['worktree', 'add', '--detach', temp, base], undefined, remaining()).status !== 0) return false;
    added = true;
    if (fs.existsSync('node_modules') && !fs.existsSync(join(temp, 'node_modules'))) fs.symlinkSync(require('node:path').resolve('node_modules'), join(temp, 'node_modules'));
    return true;
  };
  const sim = (ref, cwd) => {
    if (!remaining()) return { error: 'time limit' };
    const stateDir = fs.mkdtempSync(join(os.tmpdir(), 'policy-scene-state-'));
    let r;
    try {
      const { spawnElanousSync } = require(join(process.cwd(), 'src/instance/spawn-elanous.ts'));
      r = spawnElanousSync(['sim', 'run', ref, '--json'], { bin: join(cwd, 'bin/elanous.mjs'), cwd, stateDir, encoding: 'utf8', timeout: remaining(), maxBuffer: 64 * 1024 * 1024, env: { ...process.env, ...gateBaselineEnv } });
    } catch { return { error: 'scene could not start: ' + ref }; }
    finally { fs.rmSync(stateDir, { recursive: true, force: true }); }
    let receipt; try { receipt = JSON.parse(r.stdout); } catch {}
    if (r.error || r.signal || !receipt || receipt.schema !== 'simkit-receipt@1' || !Array.isArray(receipt.runs) || !receipt.runs.length || !receipt.totals || !Number.isSafeInteger(receipt.totals.failures)) return { error: 'scene did not finish: ' + ref };
    if (r.status === 0 && receipt.verdict === 'green' && receipt.totals.pass > 0 && receipt.totals.failures === 0) return { failures: [] };
    if (r.status !== 1 || receipt.verdict !== 'red' || receipt.totals.failures < 1) return { error: 'scene did not report a measured red: ' + ref };
    const failures = receipt.runs.filter(x => x.ok === false).map(x => JSON.stringify([x.scene, x.seed]));
    return failures.length ? { failures } : { error: 'scene red without named runs: ' + ref };
  };
  try {
    for (let i = 0; i < policySceneReport.selected.length; i++) {
      const file = policySceneReport.selected[i];
      if (!remaining()) { policySceneReport.omitted.push(...policySceneReport.selected.slice(i)); break; }
      const refs = file.endsWith('.test.ts') ? [file] : requiredScenes.policyScenes.references[file];
      let incomplete = false;
      for (const ref of refs) {
        if (!remaining()) { incomplete = true; break; }
        let outcome = 'green', detail = '';
        if (file.endsWith('.test.ts')) {
          const headTest = testRun(['test'], [file], { timeout: remaining() });
          if (headTest.error || headTest.signal || !headTest.junit || (headTest.status !== 0 && headTest.status !== 1)) { outcome = 'unmeasured'; detail = 'test did not finish'; }
          else if (headTest.status !== 0) {
            if (!remaining() || !baseline() || !remaining()) { outcome = 'unmeasured'; detail = 'base unavailable'; }
            else {
              const baseTest = testRun(['test'], [file], { cwd: temp, timeout: remaining() });
              if (baseTest.error || baseTest.signal || !baseTest.junit || (baseTest.status !== 0 && baseTest.status !== 1)) { outcome = 'unmeasured'; detail = 'base test did not finish'; }
              else { const diff = compareFailures(headTest, baseTest), baseNames = baseTest.status === 0 ? [] : compareFailures(baseTest).all; outcome = !diff.all.length || baseTest.status !== 0 && !baseNames.length || diff.unknown.length ? 'unmeasured' : diff.fresh.length ? 'red' : 'preexisting'; detail = diff.fresh.join(' · '); }
            }
          }
        } else {
          const headSim = sim(ref, process.cwd());
          if (headSim.error) { outcome = 'unmeasured'; detail = headSim.error; }
          else if (headSim.failures.length) {
            if (!remaining() || !baseline()) { outcome = 'unmeasured'; detail = 'base unavailable'; }
            else {
              const baseSim = sim(ref, temp);
              if (baseSim.error) { outcome = 'unmeasured'; detail = baseSim.error; }
              else { const fresh = headSim.failures.filter(x => !baseSim.failures.includes(x)); outcome = fresh.length ? 'red' : 'preexisting'; detail = fresh.join(' · '); }
            }
          }
        }
        policySceneReport.results.push({ file, ref, outcome, detail });
        if (outcome === 'red') bad = true;   // what could not be measured is named and counted; it says nothing against the change
        if (!remaining()) { incomplete = true; break; }
      }
      if (incomplete) { policySceneReport.omitted.push(...policySceneReport.selected.slice(i)); break; }
    }
  } finally {
    if (added) run('git', ['worktree', 'remove', '--force', temp]);
    fs.rmSync(temp, { recursive: true, force: true });
  }
  policySceneReport.omitted = [...new Set(policySceneReport.omitted)];
  policySceneReport.omittedCount = policySceneReport.omitted.length;
  policySceneReport.unmeasured = policySceneReport.results.filter(x => x.outcome === 'unmeasured').map(x => x.ref);
  steps.push({ name: 'policy-scenes', exit: bad ? 1 : 0 });
  outputs['policy-scenes'] = JSON.stringify(policySceneReport);
  if (bad && !failure) failure = 'policy-scenes';
}`,
    // Keep the raw pass/fail summary readable by land's parseFocused. A missing or malformed
    // receipt fails closed, and a sim failure is never waived by the Bun baseline comparison.
    String.raw`if (sceneOnly && !mergeMainError) {
  const simStepName = bunTests.length ? 'focused-sim' : 'focused';
  const simInputHash = stepInputHash({ step: simStepName, head, mainSha: focusedMerged ? mainShaStr : '', focusedMerged, sceneRefs: [...sceneRefs].sort() });
  const savedSim = reusableCheckpoint(simStepName, simInputHash);
  if (savedSim) {
    focusedRaw += savedSim.focusedRaw || '';
    outputs.focused = savedSim.output || '';
    if (bunTests.length) outputs['focused-sim'] = outputs.focused;
    steps.push(savedSim.step);
    if (savedSim.step.exit !== 0 && !failure) failure = simStepName;
  } else {
    let pass = 0, fail = 0, noRoom = 0, simChunk = '';
    for (const ref of sceneRefs.sort()) {
      const sim = run('bun', ['bin/elanous.mjs', 'sim', 'run', ref, '--json']);
      simChunk += (sim.stdout || '') + (sim.stderr || '') + '\n';
      let receipt;
      try { receipt = JSON.parse(sim.stdout); } catch {}
      const totals = receipt?.schema === 'simkit-receipt@1' ? receipt.totals : null;
      const passed = Number.isSafeInteger(totals?.pass) && totals.pass > 0 ? totals.pass : 0;
      pass += passed;
      // No place for its type check: this server measured nothing, and that is no failure of the change.
      if (receipt?.verdict === 'not-measured' && totals?.failures === 0) { noRoom++; continue; }
      if (!passed || sim.status !== 0 || receipt.verdict !== 'green' || totals.failures !== 0) {
        fail += Number.isSafeInteger(totals?.failures) && totals.failures > 0 ? totals.failures : 1;
      }
    }
    simChunk += pass + ' pass\n' + fail + ' fail\n';
    focusedRaw += simChunk;
    outputs.focused = focusedRaw.slice(-tailLimit);
    if (bunTests.length) outputs['focused-sim'] = outputs.focused;
    const simStep = { name: simStepName, exit: fail ? 1 : noRoom ? 2 : 0, ...(!fail && noRoom ? { noTypeRoom: true } : {}) };
    steps.push(simStep);
    if (simStep.exit && !failure) failure = simStepName;
    emitStepCheckpoint({ name: simStepName, inputHash: simInputHash, step: simStep, output: outputs.focused, focusedRaw: simChunk });
  }
}
if (bunTests.length + focusedBeside.length > 0 && !mergeMainError) {`,
    "  const focusedInputHash = stepInputHash({ step: 'focused', head, mainSha: mainShaStr, focusedMerged, bunTests, focusedBeside, besideMs, baselineTimeoutMs });",
    "  const savedFocused = reusableCheckpoint('focused', focusedInputHash);",
    "  if (savedFocused) {",
    "    focusedRaw += savedFocused.focusedRaw || '';",
    "    if (savedFocused.baselineFocusedRaw !== undefined) baselineFocusedRaw = savedFocused.baselineFocusedRaw;",
    "    if (savedFocused.focusedBaseline !== undefined) focusedBaseline = savedFocused.focusedBaseline;",
    "    if (failure !== 'focused-sim') outputs.focused = savedFocused.output || '';",
    "    steps.push(savedFocused.step);",
    "    if (savedFocused.step.exit !== 0 && !failure) failure = 'focused';",
    "  } else {",
    "    const fRun = testRunWithin(bunTests, focusedBeside, besideMs, ownMs, atOnce);",
    "    focusedJunit = fRun.junit ?? undefined;",
    "    const fChunk = `${fRun.stdout || ''}${fRun.stderr || ''}`;",
    "    focusedRaw += fChunk;",
    "    if (failure !== 'focused-sim') outputs.focused = outputTail(fRun);",
    "    steps.push({ name: 'focused', exit: fRun.status ?? 1, ...(fRun.signal ? { signal: fRun.signal } : {}) });",
    "    // PREGATE-FOCUSED-BASELINE-SUBTRACT: a red the same tests already have on origin/main is not this PR's red (pregate.py focused_vs_main)",
    "    if (!failure) {",
    "      focusedBaseline = measureFocusedBaseline(fRun, fRun.files);",
    "      if (fRun.status !== 0 && focusedBaseline.newRed && focusedBaseline.newRed.length === 0) steps[steps.length - 1] = { name: 'focused', exit: 0, rawExit: fRun.status ?? 1, baseline: 'preexisting-only' };",
    "      else if (focusedBaseline.error || fRun.status !== 0) failure = 'focused';",
    "    }",
    "    if (fRun.beside.of) steps[steps.length - 1].beside = fRun.beside;",
    "    if (fRun.status === 0 && fRun.junit && onlyEmptyTests(fRun.junit)) steps[steps.length - 1].emptyTests = true;",
    "    if (!fRun.error && !fRun.signal && fRun.junit && !focusedBaseline?.error) {",
    "      emitStepCheckpoint({ name: 'focused', inputHash: focusedInputHash, step: steps[steps.length - 1], output: outputTail(fRun), focusedRaw: fChunk, ...(baselineFocusedRaw !== undefined ? { baselineFocusedRaw } : {}), ...(focusedBaseline !== undefined ? { focusedBaseline } : {}) });",
    "    }",

    "  }",
    "  if (!failure && steps[steps.length - 1].emptyTests) { steps.push({ name: 'no-focused-stage', exit: 1 }); failure = 'no-focused-stage'; }",
    "}",
    "const besideLeft = new Set(steps.find(s => s.name === 'focused')?.beside?.left || []);",
    "focused = focused.filter(f => !besideLeft.has(f));",
    // MEASURED-RED-IS-TOLD: the PR's own test is red here and passes on main. No later step turns that around, and a check that the desk stops
    // before its last step tells nobody. So once `red_ends_sec` are over, the steps still to come are named as not measured and the red is told.
    // CONFLICT-ENDS-THE-CHECK (12-29: in a day 111 of 477 light checks found a conflict with main and then read the public imports and all rules of a tree that
    // cannot land, 687 of 4,316 minutes on the servers). Only a new head helps, and that one is measured whole.
    "const redIsEnough = name => { if (!mergeMainError && (failure !== 'focused' || !focusedBaseline?.newRed?.length || Date.now() - beganAt < redEndsMs)) return false; if (!notMeasured.includes(name)) notMeasured.push(name); return true; };",
    // Keep the exact focused checkout for changed-tsc, then restore head once.
    "if (grade !== 'L0' && failure !== 'no-focused-stage' && !mergeMainError && !notMeasured.includes('changed-tsc') && !redIsEnough('changed-tsc')) {",
    "  const tscTree = focusedMerged ? 'main-merge' : 'head';",
    "  const tscBase = tscTree === 'main-merge' ? mainShaStr : base;",
    "  const tscInputHash = stepInputHash({ step: 'changed-tsc', head, tscTree, tscBase });",
    "  const savedTsc = reusableCheckpoint('changed-tsc', tscInputHash);",
    "  if (savedTsc) {",
    "    changedTscRaw = savedTsc.changedTscRaw || '';",
    "    steps.push(savedTsc.step);",
    "    outputs['changed-tsc'] = savedTsc.output || '';",
    "    if (savedTsc.step.exit !== 0 && !failure) failure = 'changed-tsc';",
    "  } else {",
    "    const tRun = run('bun', ['run', 'scripts/ci-typecheck-changed.ts', '--local'], tscBase ? { TSC_BASE_REF: tscBase } : undefined, 900000);",
    "    changedTscRaw = (tRun.stdout || '') + (tRun.stderr || '');",
    "    const tscStep = { name: 'changed-tsc', exit: tRun.status ?? 1, tree: tscTree, ...(tRun.error?.code === 'ETIMEDOUT' ? { timedOut: true } : {}), ...(tRun.signal ? { signal: tRun.signal } : {}) };",
    "    steps.push(tscStep);",
    "    outputs['changed-tsc'] = outputTail(tRun);",
    "    if ((tRun.status ?? 1) !== 0 && !failure) failure = 'changed-tsc';",
    "    if (!tRun.error && !tRun.signal && tRun.status !== null && tRun.status !== 137 && tRun.status !== 143 && !/^\\[tsc-gate\\] ⛔ 실행 판정 실패 — tsc 실행 실패 \\(signal=SIG[A-Z]+\\b/mu.test(changedTscRaw) && !(tRun.status !== 0 && !/\\berror TS\\d+/u.test(changedTscRaw) && /TSC_SLOT refused [^\\n]*reason=(?:no-free-slot|never-fits)\\b/u.test(changedTscRaw))) {",
    "      emitStepCheckpoint({ name: 'changed-tsc', inputHash: tscInputHash, step: tscStep, output: outputs['changed-tsc'], changedTscRaw });",
    "    }",
    "  }",
    "}",
    "if (focusedMerged && run('git', ['checkout', '-q', '--detach', head]).status !== 0) throw new Error('focused checkout restore failed');",
    "const pubInputHash = stepInputHash({ step: 'public-imports', head, base, mainSha: mainShaStr });",
    "const savedPub = reusableCheckpoint('public-imports', pubInputHash);",
    "if (savedPub) {",
    "  steps.push(savedPub.step);",
    "  outputs['public-imports'] = savedPub.output || '';",
    "  if (savedPub.step.exit !== 0 && !failure) failure = 'public-imports';",
    "} else if (!redIsEnough('public-imports')) {",
    "  const publicImports = publicImportsStep();",
    "  steps.push(publicImports.step);",
    "  outputs['public-imports'] = publicImports.said;",
    "  if (publicImports.step.exit !== 0 && !failure) failure = 'public-imports';",
    "  if (!publicImports.step.signal && publicImports.step.exit !== 2) emitStepCheckpoint({ name: 'public-imports', inputHash: pubInputHash, step: publicImports.step, output: publicImports.said });",
    "}",
    // TRAIN-RATCHET-BEFORE-BOARD: every grade (an .md under .rules/ tripped refactor-radius on 12-08) · globs expanded here (no shell)
    ...(ratchet ? [
      `const ratchetPatterns = ${JSON.stringify(ratchet.tests)};`,
      `const ratchetMissingFails = ${JSON.stringify((ratchet.onMissing ?? 'fail') === 'fail')};`,
      `const ratchetInputHash = stepInputHash({ step: 'ratchet', head, base, mainSha: mainShaStr, ratchetPatterns, timeoutSec: ${ratchet.timeoutSec}, perTestTimeoutSec: ${JSON.stringify(ratchet.perTestTimeoutSec ?? null)}, onMissing: ${JSON.stringify(ratchet.onMissing ?? 'fail')} });`,
      "const savedRatchet = reusableCheckpoint('ratchet', ratchetInputHash);",
      "if (savedRatchet) {",
      "  steps.push(savedRatchet.step);",
      "  if (savedRatchet.focusedRaw) focusedRaw += savedRatchet.focusedRaw;",
      "  if (savedRatchet.ratchetBaseline !== undefined) ratchetBaseline = savedRatchet.ratchetBaseline;",
      "  if (savedRatchet.step.missing?.length && ratchetMissingFails) { outputs['ratchet-missing'] = savedRatchet.output || ''; if (!failure) failure = 'ratchet-missing'; }",
      "  else { outputs.ratchet = savedRatchet.output || ''; if (savedRatchet.step.exit !== 0 && !failure) failure = 'ratchet'; }",
      "} else if (!redIsEnough('ratchet')) {",
      "  const { readdirSync } = require('node:fs');",
      "  const globMatch = (pat, f) => { const parts = pat.split('*'); if (!f.startsWith(parts[0]) || !f.endsWith(parts[parts.length - 1])) return false;",
      "    let i = parts[0].length; for (const part of parts.slice(1, -1)) { const j = f.indexOf(part, i); if (j < 0) return false; i = j + part.length; }",
      "    return i <= f.length - parts[parts.length - 1].length; };",
      "  const expand = (p) => { if (!p.includes('*')) return existsSync(p) ? [p] : []; const d = dirname(p); if (!existsSync(d)) return [];",
      "    return readdirSync(d).filter((f) => globMatch(basename(p), f)).sort().map((f) => join(d, f)); };",
      "  // MAIN-RED-NO-STALL: judged where the PR lands, against that same main — 12-20~22 most RED light receipts were main's own ratchet",
      "  const ratchetMerged = onMainMerge();",
      "  const ratchetBase = ratchetMerged ? main.stdout.trim() : base;",
      "  const ratchetTests = ratchetPatterns.flatMap(expand);",
      "  const ratchetMissing = ratchetPatterns.filter((p) => !expand(p).length);",
      "  // fail closed: the policy asks for a ratchet and nothing of it is in this checkout → never a silent GREEN without the step",
      "  if (!ratchetTests.length || (ratchetMissingFails && ratchetMissing.length)) {",
      "    const rStep = { name: 'ratchet', exit: 1, sec: 0, missing: ratchetMissing };",
      "    steps.push(rStep); outputs['ratchet-missing'] = ('Missing ratchet tests: ' + ratchetMissing.join(', ')).slice(-tailLimit); if (!failure) failure = 'ratchet-missing';",
      "    emitStepCheckpoint({ name: 'ratchet', inputHash: ratchetInputHash, step: rStep, output: outputs['ratchet-missing'] });",
      "  } else {",
      "    const fragments = files.map((f) => /^\\.rules\\/reviews\\/(.+)\\.md$/u.exec(f)).filter(Boolean);",
      "    let workItem = '';",
      // Of several records the one of the PR's own branch counts, as in the cheap check.
      `    try { const names = fragments.map((r) => decodeURIComponent(r[1])); workItem = names.length === 1 ? names[0] : names.find((n) => n === ${JSON.stringify(branch)}) ?? ''; } catch { workItem = ''; }`,
      "    const t0 = Date.now();",
      `    const ratchetRun = { args: ${JSON.stringify(['run', 'test:deterministic', ...(typeof ratchet.perTestTimeoutSec === 'number' && Number.isInteger(ratchet.perTestTimeoutSec) && ratchet.perTestTimeoutSec >= 1 ? [`--timeout=${ratchet.perTestTimeoutSec * 1000}`] : [])])}, env: { ...process.env, ...(ratchetBase ? { ELANOUS_GATE_BASE_SHA: ratchetBase } : {}), ...(workItem && !process.env.ELANOUS_REVIEW_WORK_ITEM ? { ELANOUS_REVIEW_WORK_ITEM: workItem } : {}) } };`,
      `    const rRun = testRunBeside(ratchetRun.args, ratchetTests, { timeout: ${ratchet.timeoutSec * 1000}, env: ratchetRun.env }, ${ratchet.atOnce ?? 1});`,
      "    outputs.ratchet = outputTail(rRun);",
      "    const timeoutTests = rRun.junit && rRun.status === 1 ? ratchetTimeoutEvidence(rRun.log, compareFailures(rRun).all, rRun.junit) : [];",
      "    steps.push({ name: 'ratchet', exit: rRun.status ?? 1, sec: Math.round((Date.now() - t0) / 1000), ...(timeoutTests.length ? { timeoutTests } : {}), ...(rRun.error?.code === 'ETIMEDOUT' ? { timedOut: true } : {}), ...(rRun.signal ? { signal: rRun.signal } : {}), ...(ratchetMissing.length ? { missing: ratchetMissing } : {}) });",
      "    let rChunk = '';",
      "    if ((rRun.status ?? 1) !== 0) { rChunk = '\\n--- ratchet ---\\n' + (rRun.stdout || '').slice(-20000) + (rRun.stderr || '').slice(-8000); focusedRaw += rChunk; }",
      "    if ((rRun.status ?? 1) !== 0 && !failure) {",
      "      failure = 'ratchet';",
      "      if (rRun.status !== null && !rRun.error && rRun.junit && compareFailures(rRun).all.length) {",
      "        ratchetBaseline = measureFocusedBaseline(rRun, ratchetTests, ratchetRun);",
      "        if (ratchetBaseline.newRed && ratchetBaseline.newRed.length === 0) { failure = null; Object.assign(steps[steps.length - 1], { exit: 0, rawExit: rRun.status, baseline: 'preexisting-only' }); }",
      "      }",
      "    }",
      "    if (!rRun.error && !rRun.signal && rRun.junit && !ratchetBaseline?.error) {",
      "      emitStepCheckpoint({ name: 'ratchet', inputHash: ratchetInputHash, step: steps[steps.length - 1], output: outputs.ratchet, ...(rChunk ? { focusedRaw: rChunk } : {}), ...(ratchetBaseline !== undefined ? { ratchetBaseline } : {}) });",
      "    }",
      "  }",
      "  if (ratchetMerged) run('git', ['checkout', '-q', '--detach', head]);",
      "}",
    ] : []),
    "console.log('__GATE_DESK_PREGATE_BEGIN__');",
    "console.log(JSON.stringify({ head, base, measuredMain: main.status === 0 && (focusedMerged || main.stdout.trim() === base) ? main.stdout.trim() : null, landingMeasured, grade, files, focused, requiredScenes, policySceneReport, steps, notMeasured, focusedRaw, focusedJunit, changedTscRaw, failure, failureTail: failure ? outputs[failure] : undefined, focusedBaseline, ratchetBaseline, baselineFocusedRaw, neighborsNotChosen }));",

    "console.log('__GATE_DESK_PREGATE_END__');",
    "process.exit(failure ? 1 : 0);",
  ].join('\n');
  return stepCheckpoints.length ? script.replace(steps, () => packStepCheckpoints(stepCheckpoints, script).data) : script;
}

function deltaPregateScript(delta: PregateDeltaLink | null): string[] {
  if (!delta) return [];
  return [
    `const candidate = ${JSON.stringify(delta)};`,
    `const maxAffected = ${loadReceiptDeltaPolicy().max_affected};`,
    "let besideFound; const besideOf = () => besideFound ??= landedOnly ? [] : testsBeside();",
    "const scope = () => {",
    "  try {",
    "    if (requiredScenes?.policyScenes?.selected?.length || requiredScenes?.policyScenes?.omitted?.length) return null;",
    "    if (main.status !== 0 || main.stdout.trim() !== candidate.measuredMain || base !== candidate.measuredMain ||",
    "        run('git', ['merge-base', '--is-ancestor', candidate.parentHead, head]).status !== 0) return null;",
    "    const { reverseImportAffectedRoots } = require('./src/self-implement/pwa-import-graph.ts');",
    "    const scan = reverseImportAffectedRoots(process.cwd(), new Set(candidate.files), { receiptScope: true });",
    "    if (!scan.receiptScope || !scan.roots || scan.roots.size > maxAffected) return null;",
    "    const affected = scan.roots;",
    "    const tests = new Set([...candidate.focused, ...(requiredScenes || []), ...besideOf()]);",
    "    const { readFileSync } = require('node:fs');",
    "    for (const file of affected) {",
    "      if (/\\b(?:import|require)\\s*\\(\\s*(?!['\"])/u.test(readFileSync(file, 'utf8'))) return null;",
    "      if (/\\.test\\.tsx?$/u.test(file)) tests.add(file);",
    "      const sibling = file.replace(/(\\.tsx?)$/u, '.test$1');",
    "      if (existsSync(sibling)) tests.add(sibling);",
    "    }",
    "    for (const file of candidate.files) {",
    "      const stem = basename(file).replace(/\\.tsx?$/u, '');",
    "      const named = run('git', ['grep', '-lzF', '-e', stem, 'HEAD', '--', ':(glob)**/*.test.ts', ':(glob)**/*.test.tsx']);",
    "      if (named.status !== 0 && named.status !== 1) return null;",
    "      for (const hit of named.stdout.split('\\0').filter(Boolean)) tests.add(hit.slice('HEAD:'.length));",
    "    }",
    "    return tests.size && tests.size <= maxAffected && [...tests].every(f => /^[\\w./-]+\\.(?:test|spec)\\.[cm]?[jt]sx?$/u.test(f) && existsSync(f)) ? [...tests].sort() : null;",
    "  } catch { return null; }",
    "};",
    "const deltaFocused = scope();",
    "if (deltaFocused) {",
    "  const steps = [];",
    "  const diff = run('git', ['diff', '--check', candidate.parentHead, head]);",
    "  steps.push({ name: 'diff-check', exit: diff.status ?? 1 });",
    "  const own = new Set([...(requiredScenes || []), ...ownTests((run('git', ['diff', '--name-only', range]).stdout || '').split('\\n'))]);",
    "  const besideSet = new Set(besideOf().filter(f => !own.has(f)));",
    "  const fRun = testRunWithin(deltaFocused.filter(f => !besideSet.has(f)), deltaFocused.filter(f => besideSet.has(f)), besideMs, ownMs, atOnce);",
    "  let focusedBaseline;",
    "  if (steps[0].exit === 0) focusedBaseline = measureFocusedBaseline(fRun, fRun.files);",
    "  steps.push(fRun.status !== 0 && focusedBaseline && focusedBaseline.newRed && focusedBaseline.newRed.length === 0 ? { name: 'focused', exit: 0, rawExit: fRun.status ?? 1, baseline: 'preexisting-only' } : { name: 'focused', exit: fRun.status ?? 1, ...(fRun.signal ? { signal: fRun.signal } : {}) });",
    "  if (fRun.beside.of) steps[steps.length - 1].beside = fRun.beside;",
    "  const tRun = notMeasured.includes('changed-tsc') ? {} : run('bun', ['run', 'scripts/ci-typecheck-changed.ts', '--local'], { TSC_BASE_REF: candidate.parentHead }, 900000);",
    "  if (!notMeasured.includes('changed-tsc')) steps.push({ name: 'changed-tsc', exit: tRun.status ?? 1, ...(tRun.error?.code === 'ETIMEDOUT' ? { timedOut: true } : {}), ...(tRun.signal ? { signal: tRun.signal } : {}) });",
    "  const publicImports = publicImportsStep();",
    "  steps.push(publicImports.step);",
    "  const failure = focusedBaseline?.error ? 'focused' : steps.find(step => step.exit !== 0)?.name ?? null;",
    "  console.log('__GATE_DESK_PREGATE_BEGIN__');",
    "  console.log(JSON.stringify({ head, measuredMain: base, grade: 'L2', focused: fRun.files.sort(), requiredScenes, steps, notMeasured, focusedRaw: (fRun.stdout || '') + (fRun.stderr || ''), focusedJunit: fRun.junit ?? undefined, changedTscRaw: (tRun.stdout || '') + (tRun.stderr || ''), failure, failureTail: failure === 'public-imports' ? publicImports.said : failure ? outputTail(failure === 'diff-check' ? diff : failure === 'focused' ? fRun : tRun) : undefined, deltaParent: candidate.parentHead, focusedBaseline, baselineFocusedRaw }));",

    "  console.log('__GATE_DESK_PREGATE_END__');",
    "  process.exit(failure ? 1 : 0);",
    "}",
  ];
}

/** GATE-DESK-PREGATE-LIGHT-KIND: run light pregate for any PR head (including already-merged PRs) in remote isolation and
 *  write the canonical `<seatState>/RES/evidence/PREGATE-{GREEN,RED}/<pr>-<head12>-<host>/receipt.json` + `SUMMARY.json`. */
export function runPregateLightJob(job: Job, deps: PregateLightDeps): ExecOutcome {
  const { pr, head } = job.params;
  if (!pr || !prDigitsRe.test(pr) || !head || !hexHeadRe.test(head) || !job.host) {
    return { rc: null, why: 'params pr (digits) · head (hex) and a host required', failed: true };
  }
  const prNum = Number(pr);
  const now = deps.now ?? Date.now;
  const startedAtMs = now();
  const ensured = deps.ensureCommit(prNum, head);
  if (!ensured.ok) return { rc: null, why: ensured.why ?? `commit ${head.slice(0, headPrefixLen)} unavailable`, failed: true };
  const delta = job.params.regate === 'ratchet-missing' ? null : deps.delta?.(prNum, head) ?? null;
  const ratchetPolicy = deps.ratchet === undefined ? loadPregateRatchet() : deps.ratchet;
  const stepCheckpoints = loadPregateStepCheckpoints(deps.stateRoot, pr, head);
  const remote = deps.runRemote(head, buildPregateLightScript(ratchetPolicy, delta, landedNotMeasured(job.params.merged === 'true', deps.pregatePolicyPath), stepCheckpoints, landingsOf([job.params]), branchOfPr(deps.stateRoot, prNum, startedAtMs)), deps.timeoutMs);
  if (remote.kind === 'done') {
    const extracted = parseStepCheckpointsFromStdout(remote.stdout);
    if (extracted.length) savePregateStepCheckpoints(deps.stateRoot, pr, head, extracted);
  }
  return publishPregate(job, deps, remote, delta, ratchetPolicy, startedAtMs);
}

function liveHostKind(host: string): 'spot' | 'fixed' | undefined {
  try {
    const { resourceFacts } = require('../resource-facts/index.js') as typeof import('../resource-facts/index.js');
    const { isSpotFact } = require('../resource-facts/spot-fact.js') as typeof import('../resource-facts/spot-fact.js');
    const fact = resourceFacts({ fresh: true }).hosts.find(f => f.host === host);
    return fact ? (isSpotFact(fact) ? 'spot' : 'fixed') : undefined;
  } catch { return undefined; }
}

/** Require an actual fixed-host green for the same full head and the same focused test set. */
function fixedPeerGreen(seatState: string, pr: number, head: string, host: string, focused: readonly string[], kind: (host: string) => 'spot' | 'fixed' | undefined): boolean {
  if (!focused.length) return false;
  try {
    const prefix = `${pr}-${head.slice(0, headPrefixLen)}-`;
    const matching = (dir: string, red: boolean) => {
      if (!basename(dir).startsWith(prefix)) return null;
      const r = readPregateReceipt(dir, { expectedPr: pr, red });
      return r && r.head === head && !!r.host && r.host !== host && kind(r.host) === 'fixed'
        && r.focused.length === focused.length && focused.every(f => r.focused.includes(f)) ? r : null;
    };
    // Contradictory fixed-host evidence is not a peer-green verdict.
    if (listPregateReceiptDirs(pr, 'PREGATE-RED', seatState).some(dir => matching(dir, true))) return false;
    return listPregateReceiptDirs(pr, 'PREGATE-GREEN', seatState).some(dir => {
      const r = matching(dir, false);
      return r?.status === 'LIGHT_PASS_NOT_FULL_GATE' && r.passedSteps?.includes('focused') === true;
    });
  } catch { return false; }
}

function publishPregate(job: Job, deps: Pick<PregateLightDeps, 'seatState' | 'stateRoot' | 'now' | 'identity' | 'ledgerRow' | 'hostMemAvailGb' | 'hostKind'>,
  remote: PregateLightRemoteResult, delta: PregateDeltaLink | null, ratchetPolicy: PregateRatchet | null, startedAtMs: number): ExecOutcome {
  const prNum = Number(job.params.pr);
  const head = job.params.head!;
  const now = deps.now ?? Date.now;
  if (remote.kind === 'busy') return { busy: `host ${job.host} busy (${remote.occupied ?? '?'} slots)` };
  if (remote.kind === 'infra' && remote.reason === 'remote-run-timeout') return { rc: null, failed: true, ...lightTimedOut(job, `infra ${remote.reason}${remote.stage ? ` @${remote.stage}` : ''}`) };
  if (remote.kind === 'infra') return { rc: null, why: `infra ${remote.reason}${remote.stage ? ` @${remote.stage}` : ''}`, failed: true };
  const m = /__GATE_DESK_PREGATE_BEGIN__\r?\n([\s\S]*?)\r?\n__GATE_DESK_PREGATE_END__/u.exec(remote.stdout);
  if (!m?.[1]) return { rc: remote.rc || 1, why: 'pregate-light output missing structured receipt', outTail: tail(`${remote.stdout}${remote.stderr}`, 400), failed: true };
  let parsed: RemotePregatePayload;
  try { parsed = JSON.parse(m[1].trim()) as RemotePregatePayload; } catch {
    return { rc: remote.rc || 1, why: 'pregate-light output JSON malformed', outTail: tail(`${remote.stdout}${remote.stderr}`, 400), failed: true };
  }
  const resolvedHead = typeof parsed.head === 'string' && hexHeadRe.test(parsed.head) ? parsed.head : head;
  if (parsed.landingMeasured && (job.params.merged !== 'true' || !SHA40.test(job.params.landing ?? '') || parsed.landingMeasured.commit !== job.params.landing || parsed.head !== head)) {
    return { rc: 1, why: 'the check measured another landing commit than the one asked for', failed: true };
  }
  const steps = Array.isArray(parsed.steps) ? parsed.steps.filter((s): s is PregateStep => !!s && typeof s.name === 'string' && typeof s.exit === 'number') : [];
  const focused = Array.isArray(parsed.focused) ? parsed.focused.filter((f): f is string => typeof f === 'string') : [];
  const grade = typeof parsed.grade === 'string' && parsed.grade ? parsed.grade : (focused.length ? 'L2' : 'L0');
  const fb = parsed.focusedBaseline as { error?: unknown; newRed?: unknown; preexisting?: unknown; baseFailures?: unknown; mainSha?: unknown } | undefined;
  const rb = parsed.ratchetBaseline as { error?: unknown; newRed?: unknown } | undefined;
  const baselineError = typeof fb?.error === 'string' ? 'FOCUSED_BASELINE_UNMEASURED_' + fb.error
    : typeof rb?.error === 'string' ? 'RATCHET_BASELINE_UNMEASURED_' + rb.error : null;
  // SAME-ANSWER-TWICE-STOPS: #49665 and four more ran 27 times on ever new servers, each time with this same answer. A run that stops at the
  // same place on a second server says something about the code, so it goes back to its author as RED. Time and load stay the server's.
  const stoppedWhy = baselineError && /did not reach its end|without a named failure|stood longer than its limit/u.test(baselineError) ? baselineError : undefined;
  const stoppedOn = stoppedWhy && job.stoppedHosts?.[stoppedWhy]?.find((h) => h !== job.host);
  const stoppedStep = typeof fb?.error === 'string' ? 'focused' : 'ratchet';
  if (stoppedOn) for (const [i, s] of steps.entries()) if (s.name === stoppedStep) steps[i] = { ...s, exit: 1 };
  const failure = stoppedOn ? stoppedStep : baselineError ?? (typeof parsed.failure === 'string' && parsed.failure ? parsed.failure : null);
  if (parsed.deltaParent !== undefined && (!delta || resolvedHead !== head || parsed.deltaParent !== delta.parentHead ||
      parsed.measuredMain !== delta.measuredMain || !focused.length || (!failure && (!greenPregateSteps(steps) || remote.rc !== 0)))) {
    return { rc: 1, why: 'delta pregate evidence does not bind to its parent and head', failed: true };
  }
  const deltaLink = parsed.deltaParent ? delta : null;
  // PREGATE-INFRA-ERROR-NOT-RED: nothing measured about the head → an infra outcome (the desk re-queues it on another host · no attempt
  // burnt · no RED lane dir sealed under this pr/head).
  const changedTscRaw = typeof parsed.changedTscRaw === 'string' ? parsed.changedTscRaw : undefined;
  const outputRaw = [typeof parsed.focusedRaw === 'string' ? parsed.focusedRaw : '', typeof parsed.failureTail === 'string' ? parsed.failureTail : ''].filter(Boolean).join('\n');
  const unmeasured = pregateUnmeasuredWhy(steps, failure, changedTscRaw, ratchetPolicy?.timeoutSec ?? null, outputRaw);
  let twoHostKillReason: string | undefined = stoppedOn ? `the same answer on two hosts (${stoppedOn}, ${job.host}): ${stoppedWhy}` : undefined;
  if (unmeasured && !stoppedOn) {
    const timeoutStep = steps.find(s => s.name === 'ratchet' && s.exit !== 0);
    const newRatchetFailures = rb?.newRed;
    if (resolvedHead === head && failure === 'ratchet' && unmeasured.startsWith('ratchet test timed out: ') && timeoutStep && Array.isArray(newRatchetFailures)) {
      const evidence = Array.isArray(timeoutStep.timeoutTests) ? timeoutStep.timeoutTests : ratchetTimeoutEvidence(outputRaw);
      twoHostKillReason = twoHostRatchetTimeout(job, evidence.filter(s => newRatchetFailures.includes(s.slice(0, s.lastIndexOf(' (')))));
    }
    const rawSig = changedTscRaw ? changedTscRawSignal(changedTscRaw) : undefined;
    const killedChecks = steps
      .filter((s) => s.exit !== 0 && stepWasKilled(s.name === 'changed-tsc' ? { ...s, signal: s.signal ?? rawSig } : s))
      .map((s) => s.name);
    const memGb = job.hostMemGb ?? deps.hostMemAvailGb;
    const highMem = typeof memGb === 'number' && Number.isFinite(memGb) && memGb >= 16;
    if (highMem && job.host) {
      for (const check of killedChecks) {
        const prev = job.killedMemHosts?.[check]?.find((h) => h !== job.host);
        if (prev) {
          twoHostKillReason = `${check} killed on two hosts with >= 16 GB free (${prev}, ${job.host}): ${unmeasured}`;
          break;
        }
      }
    }
    if (!twoHostKillReason) {
      // Keep host-only evidence outside the RED lane, whose readers route failures to authors.
      const infraDir = join(pregateEvidenceDir(deps.seatState), 'PREGATE-INFRA', `${prNum}-${resolvedHead.slice(0, headPrefixLen)}-${job.host}`);
      const receiptPath = writePregateReceipt(infraDir, { pr: prNum, head: resolvedHead, host: job.host, status: 'RED', infra_red: true, reason: unmeasured, steps });
      const bounded = /timeout|missing tool/iu.test(unmeasured);
      return {
        rc: bounded && job.params.pregate_infra_retry === '1' ? 1 : null,
        why: bounded && job.params.pregate_infra_retry === '1' ? `pregate infra-red exhausted on ${job.host}: ${unmeasured}` : `infra pregate-unmeasured on ${job.host}: ${unmeasured}`,
        receiptPath,
        outTail: tail(typeof parsed.failureTail === 'string' ? parsed.failureTail : '', 400),
        failed: true,
        ...(highMem && killedChecks.length ? { killedChecks } : {}),
      };
    }
  }
  const passed = !failure && steps.length > 0 && steps.every((s) => s.exit === 0);
  const kindOf = deps.hostKind ?? liveHostKind;
  const hostKind = job.host ? kindOf(job.host) : undefined;
  const parity = !passed && !baselineError && !twoHostKillReason && resolvedHead === head && failure === 'focused' && hostKind === 'spot' && job.host
    ? classifyGateEnvDeficit({ passed: false, log: outputRaw,
        reflectGateFacts: { ...(Array.isArray(fb?.newRed) ? { introduced: fb.newRed.length } : {}) },
        hostParity: { hostKind, peerPassed: fixedPeerGreen(deps.seatState, prNum, head, job.host, focused, kindOf) } })
    : null;
  if (parity?.envDeficit && parity.kind === 'infrastructure-failure') {
    const infraDir = join(pregateEvidenceDir(deps.seatState), 'PREGATE-INFRA', `${prNum}-${head.slice(0, headPrefixLen)}-${job.host}`);
    const receiptPath = writePregateReceipt(infraDir, { pr: prNum, head, host: job.host, status: 'RED', infra_red: true, reason: 'fixed peer green', steps, focused });
    return { rc: null, failed: true, why: `infra gate-env-parity on ${job.host}: fixed peer green`, receiptPath, outTail: tail(outputRaw, 400) };
  }
  if (Array.isArray(fb?.newRed)) reportTests(deps.stateRoot, 'pregate:' + job.key, new Date(now()), fb.baseFailures ?? fb.preexisting, undefined, undefined, job.host ?? '', fb.mainSha);
  const preexistingOnly = passed && Array.isArray(fb?.newRed) && fb.newRed.length === 0 && Array.isArray(fb.preexisting) && fb.preexisting.length > 0;
  const lane: PregateLane = passed ? 'PREGATE-GREEN' : 'PREGATE-RED';
  const status = twoHostKillReason ? 'RED' : baselineError ? 'ERROR' : passed ? 'LIGHT_PASS_NOT_FULL_GATE' : 'RED';
  const dirName = `${prNum}-${resolvedHead.slice(0, headPrefixLen)}-${job.host}`;
  const pregateDir = join(pregateLaneDir(lane, deps.seatState), dirName);
  const rawSha256: Record<string, string> = {};
  for (const [name, raw] of [
    ['focused.raw', parsed.focusedRaw],
    ['focused.junit.xml', parsed.focusedJunit],
    ['baseline-focused.raw', parsed.baselineFocusedRaw],
    ['changed-tsc.raw', parsed.changedTscRaw],
  ] as const) {
    if (typeof raw !== 'string' || (name === 'focused.raw' && !raw)) continue;
    mkdirSync(pregateDir, { recursive: true });
    const rawFile = join(pregateDir, name);
    const tmpRaw = `${rawFile}.${process.pid}.tmp`;
    writeFileSync(tmpRaw, raw, 'utf8');
    renameSync(tmpRaw, rawFile);
    rawSha256[name] = createHash('sha256').update(raw, 'utf8').digest('hex');
  }
  const failureTail = failure && typeof parsed.failureTail === 'string' ? parsed.failureTail.slice(-failureTailLimit()) : undefined;
  // Keep full stage logs alongside the bounded failure tail when both are available.
  if (failureTail !== undefined && failure && steps.some(s => s.name === (failure === 'ratchet-missing' ? 'ratchet' : failure) && s.exit !== 0) && /^[a-z0-9-]+$/u.test(failure)) {
    mkdirSync(pregateDir, { recursive: true });
    const name = failure === 'focused' || (failure === 'changed-tsc' && typeof parsed.changedTscRaw === 'string')
      ? `${failure}.failure.raw` : `${failure}.raw`;
    const path = join(pregateDir, name);
    const tmp = `${path}.${process.pid}.tmp`;
    writeFileSync(tmp, failureTail, 'utf8');
    renameSync(tmp, path);
    rawSha256[name] = createHash('sha256').update(failureTail, 'utf8').digest('hex');
  }
  const finishedAtMs = now();
  const minutes = Math.round(((remote.ms ?? (finishedAtMs - startedAtMs)) / 60_000) * 100) / 100; // not-policy: unit conversion
  // CHANGED-TSC-FULL-FALLBACK-IMPORT: why changed-tsc ran the radius it ran (a whole-program fallback names its reason ⊕ file)
  const changedTscPlan = (() => {
    if (typeof parsed.changedTscRaw !== 'string') return null;
    try { return (require('../tsc-radius/plan-evidence.js') as typeof import('../tsc-radius/plan-evidence.js')).changedTscPlanOf(parsed.changedTscRaw); }
    catch { return null; }
  })();
  const notMeasured = parsed.notMeasured?.length ? { notMeasured: parsed.notMeasured } : {};
  const typesLine = job.params.merged === 'true' && parsed.notMeasured?.includes('changed-tsc')
    ? 'types: checked after landing' : undefined;
  // A server that checks with the earlier, bigger checker says so where people look, not only in the raw file.
  const oldChecker = new RegExp(`^${TYPE_CHECKER_FALLBACK} .*$`, 'mu').exec(changedTscRaw ?? '')?.[0];
  if (oldChecker) liveDeskStore(deps.stateRoot).event({ ev: 'old-type-checker', key: job.key, host: job.host, why: oldChecker });
  const selection = besideSelection(steps, focused.length);
  const payload: Record<string, unknown> = {
    pr: prNum,
    head: resolvedHead,
    host: job.host,
    mode: 'light',
    mergedOk: true,
    status,
    ...(twoHostKillReason ? { reason: twoHostKillReason } : preexistingOnly ? { reason: 'FOCUSED_PREEXISTING_ONLY' } : {}),
    grade,
    focused,
    ...(Array.isArray(parsed.requiredScenes) ? { requiredScenes: parsed.requiredScenes } : {}),
    ...(parsed.policySceneReport ? { policySceneReport: parsed.policySceneReport } : {}),
    rawDir: pregateDir,
    steps,
    ...(ratchetPolicy && steps.some(s => s.name === 'ratchet') ? { ratchetFingerprint: createHash('sha256').update(JSON.stringify([...ratchetPolicy.tests].sort())).digest('hex') } : {}),
    ...notMeasured,
    ...(typesLine ? { typesLine } : {}),
    ...(selection ? { selection } : {}),
    rawSha256,
    // This runner does not scan security candidates. Always require review of its receipt.
    security: { status: 'REVIEW_REQUIRED', candidates: [], scanned: false },
    ...(parsed.measuredMain ? { measuredMain: parsed.measuredMain } : {}),
    ...(parsed.landingMeasured ? { landingMeasured: { commit: parsed.landingMeasured.commit, why: LANDING_WHY } } : {}),
    ...(deltaLink ? { delta: deltaLink } : {}),
    ...(failure ? { failure } : {}),
    ...(failureTail !== undefined ? { failureTail } : {}),
    ...(changedTscPlan ? { changedTscPlan } : {}),
    ...(parsed.focusedBaseline && typeof parsed.focusedBaseline === 'object' ? { focusedBaseline: parsed.focusedBaseline } : {}),
    ...(typeof parsed.neighborsNotChosen === 'string' ? { neighborsNotChosen: parsed.neighborsNotChosen } : {}),
    ...(rb && typeof rb === 'object' ? { ratchetBaseline: rb } : {}),
    // RECEIPT-WRITE-IDENTITY: base ⊕ the PR-own patch-id — without `base` no reader may carry this GREEN to a main-merge head.
    ...(() => { try { return deps.identity?.(prNum, resolvedHead) ?? {}; } catch (e) { return { identityError: String(e).slice(0, 120) }; } })(),
    ...(parsed.measuredOn ? { measuredOn: parsed.measuredOn, servers: parsed.servers, tests: parsed.tests, scenes: parsed.scenes } : {}),
    by: job.by,
    jobKey: job.key,
    ...(job.params.regate?.startsWith('host-environment:') || job.params.regate?.startsWith('dropped-green:') ? { retryOfHost: job.params.failed_host } : {}),
    generatedAt: new Date(finishedAtMs).toISOString(),
  };
  const summary: Record<string, unknown> = {
    pr: prNum,
    head: resolvedHead,
    host: job.host,
    mode: 'light',
    status,
    ...(twoHostKillReason ? { reason: twoHostKillReason } : {}),
    grade,
    minutes,
    stages: steps.map((s) => `${s.name}:${s.exit}`),
    ...notMeasured,
    ...(typesLine ? { typesLine } : {}),
    ...(failure ? { failure } : {}),
    ...(failureTail !== undefined ? { failureTail } : {}),
    ...(changedTscPlan ? { changedTscPlan } : {}),
  };
  const receiptPath = writePregateReceipt(pregateDir, payload, summary);
  const ledgerNote = (() => { try { return deps.ledgerRow?.(pregateDir); } catch (e) { return `ledger-row error: ${String(e).slice(0, 120)}`; } })();
  writeReceipt(receiptPathOf(deps.stateRoot, job.key), {
    kind: job.kind,
    key: job.key,
    attempt: job.attempt,
    params: job.params,
    host: job.host,
    lane,
    status,
    grade,
    pregateDir,
    receiptPath,
    steps,
    ...(typesLine ? { typesLine } : {}),
    ...(ledgerNote ? { ledgerRow: ledgerNote } : {}),
  });
  if (selection && parsed.measuredMain) noteWideCheck(liveDeskStore(deps.stateRoot), deps.stateRoot, { params: { ...job.params, main: parsed.measuredMain } }, { selection }, finishedAtMs);
  return {
    ...(baselineError && !twoHostKillReason ? { rc: null, failed: true, why: `infra pregate-unmeasured on ${job.host}: ${baselineError}`, ...(stoppedWhy ? { stoppedWhy } : {}) } : { rc: passed ? 0 : 1 }),
    outTail: `${lane}/${dirName} · ${status} · ${grade} · ${steps.map((s) => `${s.name}=${s.exit}`).join(' ')}${twoHostKillReason ? ` · ${twoHostKillReason}` : ''}${ledgerNote ? ` · ${ledgerNote}` : ''}${typesLine ? `\n${typesLine}` : ''}${oldChecker ? `\n${oldChecker} · ${job.host}` : ''}`,
    receiptPath,
  };
}

/** RECEIPT-WRITE-IDENTITY live: the identity door over the HQ repo (shared disk identity store) ⊕ the receipt ledger's one write door,
 *  both behind graphs/policies/receipt-ledger.yaml `pregate_identity` (an unreadable switch = off · the receipt keeps its old shape). */
export function pregateIdentityWriter(
  stateRoot: string,
  git: import('../../git-fs/smart-run.js').GitRun,
  hqWrite?: import('../../self-implement/run-checkpoint.js').PregateHqWriteOptions,
): Pick<PregateLightDeps, 'identity' | 'ledgerRow'> {
  const wi = require('../receipt/write-identity.js') as typeof import('../receipt/write-identity.js');
  const ri = require('../receipt-identity/index.js') as typeof import('../receipt-identity/index.js');
  const lp = require('../receipt/ledger-policy.js') as typeof import('../receipt/ledger-policy.js');
  let sw: import('../receipt/write-identity.js').PregateIdentitySwitch;
  try { sw = wi.loadPregateIdentitySwitch(); } catch { return {}; }
  let door: ReturnType<typeof ri.createReceiptIdentity> | undefined;
  const of = (head: string) => (door ??= ri.createReceiptIdentity({ git, policy: ri.loadReceiptIdentityPolicy, store: ri.sharedIdentityStore(stateRoot),
    ensure: (h) => { if (git(['cat-file', '-e', `${h}^{commit}`]).status !== 0) git(['fetch', '-q', 'origin', h]); } })).of(head);
  const ws = (): boolean => { try { return ri.loadReceiptIdentityPolicy().whitespaceCounts; } catch { return true; } };
  return {
    ...(sw.record ? { identity: (pr: number, head: string) => wi.pregateIdentityFields(of, ws(), head, pr) } : {}),
    ...(sw.ledgerRow ? { ledgerRow: (laneDir: string) => {
      // The author pregate reaches this same HQ door by local sync or remote delivery.
      try {
        const receipt = JSON.parse(readFileSync(join(laneDir, 'receipt.json'), 'utf8'));
        const report = receipt.mainTestReport;
        if (report && Number.isSafeInteger(report.atMs) && receipt.focusedBaseline?.baseRed > 0)
          reportTests(stateRoot, 'pregate:' + receipt.pr, new Date(report.atMs), report.tests, undefined, undefined, typeof receipt.host === 'string' ? receipt.host : '', receipt.originMain, report.said);
      } catch (error) { console.error('LAND baseline report unavailable', error); }
      const shape = lp.loadReceiptLedgerShape();
      const { writePregateReceiptAtHq } = require('../../self-implement/run-checkpoint.js') as typeof import('../../self-implement/run-checkpoint.js');
      const r = wi.putPregateLedgerRow(laneDir, {
        ledgerPath: lp.receiptLedgerPath(stateRoot, shape), shape, whitespaceCounts: ws(), of,
        put: (path, row) => writePregateReceiptAtHq(stateRoot, row, shape, hqWrite, path),
      });
      return r.put ? `ledger ${r.id}${r.twin ? ' (twin)' : ''}` : `ledger skipped: ${r.why}`;
    } } : {}),
  };
}

/** LANDED-RECEIPTS-RIDE-TOGETHER (12-23): a landed PR's receipt held a slot for 328 s while its tests ran 9 s; the rest was the trip. */
interface Rider { readonly key: string; readonly pr: string; readonly head: string; readonly scenes?: string; readonly landing?: string }
/** head → the commit it landed with, as the asker of a landed PR's receipt named it. */
const landingsOf = (asks: readonly { readonly head?: string; readonly landing?: string; readonly merged?: string }[]): Record<string, string> =>
  Object.fromEntries(asks.flatMap(a => a.merged !== 'true' || !SHA40.test(a.head ?? '') || !SHA40.test(a.landing ?? '') ? [] : [[a.head!, a.landing!]]));
export interface LandedBatchPolicy { /** trips that carry riders at the same time · 0 = every receipt travels alone */ readonly tripsAtOnce: number; readonly max: number; /** no further PR starts this long after the first one began */ readonly startWithinSec: number; readonly eachSec: number }
export function loadLandedBatchPolicy(path = pregateLightPolicyPath()): LandedBatchPolicy {
  const { withOpsValues } = require('../ops-values/reader.js') as typeof import('../ops-values/reader.js');
  const b = (withOpsValues('pregate-light.yaml', parseYaml(readFileSync(path, 'utf8'))) as { landed_batch?: Record<string, unknown> } | null)?.landed_batch;
  const n = (k: string, least = 1): number => { const v = b?.[k]; if (!Number.isSafeInteger(v) || (v as number) < least) throw new Error(`pregate-light policy: landed_batch.${k} must be an integer of at least ${least}`); return v as number; };
  return { tripsAtOnce: n('trips_at_once', 0), max: n('max'), startWithinSec: n('start_within_sec'), eachSec: n('each_sec') };
}

/** The queued landed receipts that go along with this one, oldest ask first. An ask that says why it wants its own run, that avoids
 *  this host or that did not pass as a rider waits for its own; so does a head a running job already carries. */
export function landedRiders(job: Job, open: readonly Job[], p: Pick<LandedBatchPolicy, 'tripsAtOnce' | 'max'>): Rider[] {
  const landed = (j: Job): boolean => j.kind === 'pregate-light' && j.params.merged === 'true';
  const running = open.filter(j => j.status === 'running');
  if (!landed(job) || (job as MainJob).mainShareRetry || running.filter(j => j.key !== job.key && j.riders?.length).length >= p.tripsAtOnce) return [];
  const taken = new Set([job, ...running].flatMap(j => [j.params.head, ...(j.key === job.key ? [] : j.riders ?? []).map(r => r.head)]));
  return open.filter(j => landed(j) && j.status === 'queued' && !(j as MainJob).mainShareRetry && !j.rodeRed && !j.params.regate && !j.params.infra_retry && !j.params.risk
      && (j.params.on_main ?? '') === (job.params.on_main ?? '')
      && prDigitsRe.test(j.params.pr ?? '') && SHA40.test(j.params.head ?? '') && !(j.params.avoid_hosts ?? '').split(',').includes(job.host!))
    .sort((a, b) => a.queuedAt.localeCompare(b.queuedAt))
    .filter(j => !taken.has(j.params.head!) && taken.add(j.params.head!)).slice(0, p.max - 1)
    .map(j => ({ key: j.key, pr: j.params.pr!, head: j.params.head!, scenes: j.params.scenes, ...(j.params.landing ? { landing: j.params.landing } : {}) }));
}

/** LANDED-CHECKS-READ-THEIR-LANDING: HQ's own copy only, nothing is fetched for it. */
function liveLandedFiles(landing: string): readonly string[] {
  const { HQ_REPO_DIR } = require('../../release-loop/green-triage.js') as typeof import('../../release-loop/green-triage.js');
  const { gitAt } = require('../../git-fs/smart-run.js') as typeof import('../../git-fs/smart-run.js');
  const git = gitAt(HQ_REPO_DIR, { timeoutMs: 20_000 }); // not-policy: one local read
  return filesOfLanding((args) => git(args, { env: { GIT_NO_LAZY_FETCH: '1' } }), landing);
}

/** Chosen and written down under one lock: two trips that start in the same pass never take the same PR or go over the number of trips. */
function claimRiders(job: Job, store: DeskStore, p: LandedBatchPolicy): readonly Rider[] {
  if (job.kind !== 'pregate-light' || job.params.merged !== 'true') return [];
  return store.withLock('landed-batch', () => {
    // One with C# work goes only where the kit is, so it never rides along.
    const riders = landedRiders(job, store.open(), p).filter((r) => !landedCsharp({ params: { landing: r.landing ?? '' } }, liveLandedFiles).csharp);
    return store.withLock(job.key, () => {
      const cur = store.read(job.key);
      if (cur?.status !== 'running' || cur.attempt !== job.attempt || cur.remoteRun) return [];
      store.write({ ...cur, riders });
      return riders;
    });
  });
}

/** The first PR's run as before, then the same script at each rider's own head in the same checkout. Of one that is not green only that is sent back. */
export function landedBatchScript(script: string, riders: readonly Rider[], p: LandedBatchPolicy, leader?: Job, limits?: { ratchet: PregateRatchet | null; timeoutMin: number; shortMs?: number }): string {
  if (leader?.params.merged === 'true' && SHA40.test(leader.params.on_main ?? '')) {
    // ONE-MAIN-TRIP-RECEIPTS: one checkout and one union; the PR's landed head remains its receipt identity.
    const policy = limits ?? { ratchet: loadPregateRatchet(), timeoutMin: loadJobKinds().kinds.get('pregate-light')!.timeoutMin };
    if (!policy.ratchet) throw new Error('pregate-light policy: ratchet required for main measurement');
    const jobs = [{ pr: leader.params.pr, head: leader.params.head, scenes: leader.params.scenes }, ...riders];
    return `const { spawnSync } = require('node:child_process');
const { existsSync, readFileSync } = require('node:fs');
const packScenes = ${mainPackScenes.toString()};
${RATCHET_TIMEOUT_JS}
const main = ${JSON.stringify(leader.params.on_main)};
const began = Date.now();
const deadline = began + ${policy.timeoutMin * 60000} - 60000;
const run = (cmd, args, timeout = ${policy.shortMs ?? 60000}) => spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout, killSignal: 'SIGKILL' });
let shareBlocker = null;
const measure = (cmd, args, shares = 1, name) => {
  const remaining = deadline - Date.now();
  const share = Math.floor(remaining / shares);
  const timeout = Math.min(${policy.ratchet.timeoutSec * 1000}, share);
  if (timeout <= 0) return { status: null, timedOutSeconds: 0, notStarted: true, ...(shareBlocker ? { shareBlockedBy: shareBlocker } : {}) };
  const r = run(cmd, args, timeout);
  if (r.error?.code === 'ETIMEDOUT') {
    r.timedOutSeconds = Math.floor(timeout / 1000);
    if (shares > 1 && share < ${policy.ratchet.timeoutSec * 1000}) r.shareBlockedBy = shareBlocker = name;
    else if (shareBlocker && remaining < ${policy.ratchet.timeoutSec * 1000}) r.shareBlockedBy = shareBlocker;
  }
  return r;
};
const checkout = run('git', ['checkout', '-q', '--detach', main]);
const installation = checkout.status === 0 ? run('bun', ['install', '--frozen-lockfile']) : checkout;
if (installation.status !== 0) checkout.status = installation.status ?? 125;
${REQUIRED_SCENES_JS}
const jobs = ${JSON.stringify(jobs)}.map(j => {
  const base = run('git', ['merge-base', j.head, main]);
  const ancestor = base.status === 0 && /^[0-9a-f]{40}$/u.test((base.stdout || '').trim()) ? base.stdout.trim() : null;
  let ownBase = ancestor === j.head ? j.head + '^1' : ancestor;
  let scopeOk = true;
  if (ancestor === j.head && j.head !== main) {
    // For a merge landing the PR head is a second parent. Recover its branch base, including earlier PR commits.
    const descendants = run('git', ['rev-list', '--first-parent', '--ancestry-path', '--reverse', j.head + '..' + main]);
    const first = (descendants.stdout || '').trim().split('\\n')[0];
    if (descendants.status !== 0 || !/^[0-9a-f]{40}$/u.test(first || '')) scopeOk = false;
    else {
      const parents = run('git', ['rev-list', '--parents', '-n', '1', first]);
      const ids = (parents.stdout || '').trim().split(/\\s+/u);
      if (parents.status !== 0 || ids.some(id => !/^[0-9a-f]{40}$/u.test(id))) scopeOk = false;
      else if (ids[1] !== j.head && ids.slice(2).includes(j.head)) {
        const branchBase = run('git', ['merge-base', j.head, ids[1]]);
        ownBase = (branchBase.stdout || '').trim();
        if (branchBase.status !== 0 || !/^[0-9a-f]{40}$/u.test(ownBase)) scopeOk = false;
      }
    }
  }
  const diff = ownBase && scopeOk ? run('git', ['diff', '--no-renames', '--name-only', '--diff-filter=AM', ownBase, j.head]) : { status: null, stdout: '' };
  let requiredScenes = [], requiredUnknown = false;
  try { if (!ownBase || !scopeOk) throw new Error('unknown PR scope'); requiredScenes = findRequiredScenes(ownBase + '..' + j.head); } catch { requiredUnknown = true; }
  const tests = [...new Set([...requiredScenes, ...(diff.stdout || '').split('\\n').filter(f => /\\.test\\.[cm]?[jt]sx?$/u.test(f) && existsSync(f))])].sort();
  let listed = diff.status === 0 && !requiredUnknown;
  const ownScenes = [];
  for (const path of (diff.stdout || '').split('\\n').filter(f => /^src\\/ux-sim\\/worlds\\/packs\\/.*\\.yaml$/u.test(f))) {
    const own = run('git', ['show', j.head + ':' + path]);
    const before = run('git', ['show', ownBase + ':' + path]);
    if (own.status !== 0 || before.status !== 0 && !/fatal: path .* (?:does not exist in|exists on disk, but not in)/u.test(before.stderr || '')) { listed = false; continue; }
    try {
      const present = new Set(existsSync(path) ? packScenes(readFileSync(path, 'utf8')) : []);
      ownScenes.push(...packScenes(own.stdout, before.status === 0 ? before.stdout : undefined).filter(id => present.has(id)));
    } catch { listed = false; }
  }
  const scenes = [...new Set([...(j.scenes || '').split(',').map(s => s.trim()).filter(Boolean), ...ownScenes])];
  return { pr: j.pr, head: j.head, tests, scenes, listed, requiredUnknown };
});
const tests = new Map(), scenes = new Map();
// Reserve a share for every PR whose own work has not yet been attempted; shared files run once.
const shares = () => Math.max(1, jobs.filter(j => j.tests.some(f => !tests.has(f)) || j.scenes.some(s => !scenes.has(s))).length);
for (const file of checkout.status === 0 ? [...new Set(jobs.flatMap(j => j.tests))].sort() : []) tests.set(file, measure('bun', ['test', './' + file${policy.ratchet.perTestTimeoutSec !== undefined ? `, '--timeout', '${policy.ratchet.perTestTimeoutSec * 1000}'` : ''}], shares(), file));
for (const scene of checkout.status === 0 ? [...new Set(jobs.flatMap(j => j.scenes))].sort() : []) scenes.set(scene, measure('bun', ['bin/elanous.mjs', 'sim', 'run', scene, '--json'], shares(), scene));
const result = (r, scene) => {
  if (!r || r.error || r.signal || (r.status !== 0 && r.status !== 1)) return null;
  if (/Cannot find package|no run was measured/iu.test((r.stdout || '') + (r.stderr || ''))) return null;
  if (scene) {
    let receipt; try { receipt = JSON.parse(r.stdout); } catch { return null; }
    if (receipt?.schema !== 'simkit-receipt@1' || !Number.isSafeInteger(receipt.totals?.pass) || !Number.isSafeInteger(receipt.totals?.failures) || receipt.totals.pass < 0 || receipt.totals.failures < 0 || receipt.totals.pass + receipt.totals.failures <= 0) return null;
    if (r.status === 0 && receipt.verdict === 'green' && receipt.totals.pass > 0 && receipt.totals.failures === 0) return 0;
    if (r.status === 1 && receipt.verdict === 'red' && receipt.totals.failures > 0) return 1;
    return null;
  }
  if (r.status === 1 && ratchetTimeoutEvidence((r.stdout || '') + '\\n' + (r.stderr || '')).length) return null;
  return r.status === 0 ? 0 : r.status === 1 ? 1 : null;
};
for (const j of jobs) {
  const entry = (name, r, scene) => {
    const timeout = !scene && r?.status === 1 ? ratchetTimeoutEvidence((r.stdout || '') + '\\n' + (r.stderr || '')) : [];
    return { name, exit: result(r, scene), ...(r?.notStarted ? { notStarted: true } : {}), ...(r?.shareBlockedBy ? { shareBlockedBy: r.shareBlockedBy } : {}), ...(timeout.length ? { why: 'test timed out: ' + timeout.join(', ') } : r?.timedOutSeconds !== undefined ? { why: 'ran past ' + r.timedOutSeconds + ' s' } : {}) };
  };
  const results = [...j.tests.map(f => entry(f, tests.get(f), false)), ...j.scenes.map(f => entry(f, scenes.get(f), true))];
  const timedOut = results.find(r => r.why);
  const measured = checkout.status === 0 && j.listed && results.length > 0 && results.every(r => r.exit !== null);
  const verdict = results.some(r => r.exit === 1) && checkout.status === 0 && j.listed ? 'red' : measured ? 'green' : 'unmeasured';
  console.log('__GATE_DESK_MAIN__ ' + JSON.stringify({ ...j, measuredOn: main, results, verdict, why: j.requiredUnknown ? 'required scenes unknown' : !results.length ? 'no test file or named scene on this commit' : timedOut ? timedOut.name + ': ' + timedOut.why : verdict }));
}
`;
  }
  return `const { spawnSync } = require('node:child_process');
const { mkdirSync } = require('node:fs');
const script = ${JSON.stringify(script)};
const began = Date.now();
const first = spawnSync('bun', ['-e', script], { stdio: ['ignore', 'inherit', 'inherit'] });
const quiet = (cmd, args) => spawnSync(cmd, args, { stdio: 'ignore', timeout: ${p.eachSec * 1000}, killSignal: 'SIGKILL' }).status === 0;
for (const { pr, head } of ${JSON.stringify(riders.map(({ pr, head }) => ({ pr, head })))}) {
  if (Date.now() - began > ${p.startWithinSec * 1000}) break;
  const tell = said => console.log('__GATE_DESK_RIDER__ ' + pr + ' ' + head + ' ' + said);
  if (!quiet('git', ['checkout', '-q', '-f', '--detach', head]) || !quiet('git', ['clean', '-ffdq']) || !quiet('bun', ['install', '--frozen-lockfile'])) { tell('-'); continue; }
  // its own state folder: what one PR's tests leave behind is not there for the next
  const state = process.env.ELANOUS_STATE_DIR + '-' + pr;
  mkdirSync(state, { recursive: true });
  const r = spawnSync('bun', ['-e', script], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: ${p.eachSec * 1000}, killSignal: 'SIGKILL', env: { ...process.env, ELANOUS_STATE_DIR: state, ELANOUS_STATE_DIR_SOURCE: 'explicit' } });
  tell(r.status === 0 ? Buffer.from(r.stdout).toString('base64') : '-');
}
process.exitCode = first.status ?? 137;
`;
}

interface MainMeasurement {
  readonly host: string;
  readonly head: string;
  readonly measuredOn: string;
  readonly tests: string[];
  readonly scenes: string[];
  readonly verdict: 'green' | 'red' | 'unmeasured';
  readonly results: { name: string; exit: number | null; why?: string; shareBlockedBy?: string; notStarted?: boolean }[];
  readonly why: string;
}
type MainJob = Job & { readonly mainMeasurements?: readonly MainMeasurement[]; readonly mainShareRetry?: { trip: string; attempt: number; why: string; observation: MainMeasurement } };

/** Observation stays in the ask itself. A second trip must use another server and the same scope and main. */
function publishMainTrip(job: Job, deps: Parameters<typeof publishPregate>[1], stdout: string, rc: number, store: DeskStore, remoteWhy?: string): ExecOutcome | Pending {
  const rows: Record<string, unknown>[] = [];
  for (const line of stdout.split('\n')) if (line.startsWith('__GATE_DESK_MAIN__ ')) {
    try { rows.push(JSON.parse(line.slice('__GATE_DESK_MAIN__ '.length))); } catch { /* a cut line measured nothing */ }
  }
  let leader: ExecOutcome | Pending = { kind: 'pending', why: 'main trip recorded' };
  // Keep the leader running, with its remote receipt reachable, until all riders are recorded.
  // If collection is interrupted, replay skips already-recorded riders and resumes the rest.
  for (const ref of [...(job.riders ?? []), { key: job.key, pr: job.params.pr!, head: job.params.head! }]) {
    store.withLock(ref.key, () => {
      const cur = store.read(ref.key) as MainJob | null;
      if (!cur || cur.params.head !== ref.head || cur.params.on_main !== job.params.on_main ||
        (ref.key === job.key ? cur.status !== 'running' || cur.attempt !== job.attempt : cur.status !== 'queued')) return;
      if ((job.riders?.length ?? 0) > 0 && cur.mainShareRetry?.trip === job.key && cur.mainShareRetry.attempt === job.attempt) return; // replay of the same trip
      const matches = rows.filter(r => r.pr === ref.pr && r.head === ref.head && r.measuredOn === job.params.on_main);
      const row = matches.length === 1 ? matches[0] : undefined;
      const strings = (v: unknown): v is string[] => Array.isArray(v) && v.every(x => typeof x === 'string' && !!x.trim());
      const valid = rc === 0 && row?.listed === true && strings(row.tests) && strings(row.scenes) && Array.isArray(row.results)
        && row.results.length === row.tests.length + row.scenes.length
        && row.results.every((r, i) => r && r.name === [...row.tests as string[], ...row.scenes as string[]][i] && (r.exit === 0 || r.exit === 1 || r.exit === null));
      const tests = valid ? row.tests as string[] : [], scenes = valid ? row.scenes as string[] : [];
      const results = valid ? row.results as MainMeasurement['results'] : [];
      const verdict = valid && results.some(r => r.exit === 1) ? 'red' : valid && results.length && results.every(r => r.exit === 0) ? 'green' : 'unmeasured';
      const timedOut = results.find(r => r.exit === null && typeof r.why === 'string' && /^(?:ran past \d+ s|test timed out: .+)$/u.test(r.why));
      const measurement: MainMeasurement = { host: job.host!, head: ref.head, measuredOn: job.params.on_main!, tests, scenes, results, verdict,
        why: row?.why === 'required scenes unknown' ? 'required scenes unknown' : valid && !results.length ? 'no test file or named scene on this commit' : timedOut ? `${timedOut.name}: ${timedOut.why}` : remoteWhy ?? verdict };
      const first = cur.mainMeasurements?.[0];
      const blocked = valid && verdict !== 'red' && (job.riders?.length ?? 0) > 0 && results.find(r => r.exit === null && typeof r.shareBlockedBy === 'string' && r.shareBlockedBy.length > 0);
      if (blocked) {
        const at = new Date().toISOString();
        const why = `main measurement time share exhausted by ${blocked.shareBlockedBy}`;
        const { host: _host, runner: _runner, remoteRun: _remote, riders: _riders, startedAt: _start, result: _result, ...rest } = cur;
        const retry: MainJob = { ...rest, status: 'queued', queuedAt: at, updatedAt: at, mainShareRetry: { trip: job.key, attempt: job.attempt, why, observation: measurement } };
        store.write(retry);
        store.event({ ev: 'main-share-retry', key: cur.key, pr: ref.pr, why });
        return;
      }
      if (first?.host.toLowerCase() === job.host?.toLowerCase()) return; // never count the same server twice
      const mainMeasurements = first ? [first, measurement] : [measurement];
      const measured = { ...cur, mainMeasurements };
      const at = new Date().toISOString();
      if (measurement.why === 'required scenes unknown' || valid && !results.length) {
        store.write({ ...measured, status: 'done', result: { rc: null, why: measurement.why }, updatedAt: at, endedAt: at });
        store.event({ ev: 'main-uncovered', key: cur.key, pr: ref.pr, why: measurement.why });
        return; // no receipt, including the desk's generic job receipt, when this commit has no runnable scope
      }
      if (!first) {
        const { host: _host, runner: _runner, remoteRun: _remote, riders: _riders, startedAt: _start, result: _result, ...rest } = measured;
        const avoid_hosts = [...new Set([...(cur.params.avoid_hosts ?? '').split(',').filter(Boolean), job.host!])].join(',');
        store.write({ ...rest, status: 'queued', params: { ...cur.params, avoid_hosts }, queuedAt: at, updatedAt: at });
        store.event({ ev: 'main-first-result', key: cur.key, ...measurement });
        return;
      }
      store.write(measured);
      let out: ExecOutcome = { rc: verdict === 'red' || first?.verdict === 'red' ? 1 : null, failed: true,
        why: first && first.verdict !== verdict ? `servers disagree: ${first.host}=${first.verdict} (${first.why}), ${job.host}=${verdict} (${measurement.why})` : measurement.why === 'unmeasured' && first?.why ? first.why : measurement.why };
      const sameScope = first && JSON.stringify(first.tests) === JSON.stringify(tests) && JSON.stringify(first.scenes) === JSON.stringify(scenes);
      if (first?.verdict === 'green' && verdict === 'green' && first.measuredOn === measurement.measuredOn && first.head === ref.head && sameScope) {
        const payload = { head: ref.head, measuredMain: measurement.measuredOn, focused: [...tests, ...scenes], requiredScenes: scenes,
          grade: 'L2', steps: [{ name: 'focused', exit: 0 }], failure: null,
          measuredOn: measurement.measuredOn, servers: [first.host, job.host], tests, scenes };
        out = publishPregate({ ...job, key: cur.key, by: cur.by, params: cur.params }, deps,
          { kind: 'done', rc: 0, stdout: '__GATE_DESK_PREGATE_BEGIN__\n' + JSON.stringify(payload) + '\n__GATE_DESK_PREGATE_END__', stderr: '' }, null, null, Date.now());
      }
      if (ref.key === job.key) leader = out;
      else {
        const { failed: _failed, ...result } = out as Exclude<ExecOutcome, { busy: string }>;
        store.write({ ...measured, status: 'done', result, updatedAt: at, endedAt: at });
      }
      store.event({ ev: 'main-second-result', key: cur.key, ...measurement, receipt: 'receiptPath' in out ? out.receiptPath : undefined });
    });
  }
  return leader;
}

/** Live wiring for `pregate-light`: fetches the PR head if missing (open or merged) and runs isolated remote light pregate via gate-remote. */
interface PregateBoundary {
  seatState: string;
  runner: GateRemoteRunner;
  /** Force pull or ssh transport in isolated tests/sims; omitted = live active-puller detection. */
  pull?: boolean;
  gateway?: Pick<ReturnType<typeof hqGateway>, 'enqueue' | 'result'> & Partial<Pick<ReturnType<typeof hqGateway>, 'cancel'>>;
}

/** The branch of an open PR, out of the shared snapshot · '' when it is not there. */
function branchOfPr(stateRoot: string, pr: number, nowMs: number): string {
  let branch = '';
  liveDeskPrHeads(stateRoot, nowMs, undefined, p => { if (p.number === pr) branch = p.headRefName ?? ''; return true; });
  return branch;
}

/** A listed customer name in an open PR's title or added lines ends its check before a server is asked: the scan and the words of the landing
 *  line. No receipt is written, so a corrected title is checked anew. Whatever cannot be read here never stops a check. */
function customerNameOf(stateRoot: string, pr: number, head: string, git: import('../../git-fs/smart-run.js').GitRun, nowMs: number): string | null {
  try {
    const { cachedNameGuard, notFoundOut } = require('../customer-name-guard/index.js') as typeof import('../customer-name-guard/index.js');
    const { nameGuardAdded } = require('../customer-name-guard/added.js') as typeof import('../customer-name-guard/added.js');
    let title: string | undefined;
    liveDeskPrHeads(stateRoot, nowMs, undefined, p => { if (p.number === pr) title = p.title; return true; });
    const land = join(stateRoot, 'land-graph'), cacheDir = join(land, 'name-guard'), note = (event: string, data: Record<string, string>) => debug.log('customer-name-guard', event, data);
    if (title === undefined) notFoundOut(cacheDir, { number: pr, head }, 'title', note);   // the landing line reads it again
    // The environment of each question goes along: without «fetch nothing», asking for a commit that is not here starts a fetch of its own (12-31: 20 s each).
    return cachedNameGuard({ listPath: join(land, 'customer-names.txt'), cacheDir, note,
      read: car => nameGuardAdded((args, timeoutMs, env) => args[0] === 'fetch' ? { status: 1 } : git(args, { timeoutMs, ...(env ? { env: { GIT_NO_LAZY_FETCH: '1' } } : {}) }), car) })({ number: pr, head, title: title ?? '' });
  } catch (error) { debug.log('gate-desk', 'customer-names-not-checked', { pr, error: String(error) }); return null; }
}

function execPregateLight(job: Job, stateRoot: string, timeoutMs: number, boundary: PregateBoundary | undefined,
  nowMs: () => number, onReceipt: (handle: RemoteHandle) => void): ExecOutcome | Pending {
  const gr = require('../../self-implement/gate-remote.js') as typeof import('../../self-implement/gate-remote.js');
  const { HQ_REPO_DIR } = require('../../release-loop/green-triage.js') as typeof import('../../release-loop/green-triage.js');
  const { gitAt } = require('../../git-fs/smart-run.js') as typeof import('../../git-fs/smart-run.js');
  const { getUserConfig } = require('../../user-config/reader.js') as typeof import('../../user-config/reader.js');
  const { seatStateRoot } = require('../../loop-agent/bodies/run-lifecycle-shared.js') as typeof import('../../loop-agent/bodies/run-lifecycle-shared.js');
  const git = gitAt(HQ_REPO_DIR, { timeoutMs: 60_000 });
  const { pr, head } = job.params;
  if (!pr || !prDigitsRe.test(pr) || !head || !hexHeadRe.test(head) || !job.host) {
    return { rc: null, why: 'Invalid pregate parameters', failed: true };
  }
  const firstMain = (job as MainJob).mainMeasurements?.[0];
  if (job.params.merged === 'true' && SHA40.test(job.params.on_main ?? '') && firstMain?.host.toLowerCase() === job.host?.toLowerCase()) return { busy: 'main measurement needs a different server' };
  const seatState = boundary?.seatState ?? seatStateRoot();
  const runner = boundary?.runner ?? gr.realGateRemoteRunner;
  const policy = parseYaml(readFileSync(pregateLightPolicyPath(), 'utf8'));
  const bounded = (n: number, max: number) => Number.isSafeInteger(n) ? Math.max(1, Math.min(max, n)) : 1;
  const id = job.remoteRun?.id ?? randomUUID().replaceAll('-', '');
  const handle = { id, host: job.host, ssh: runner.ssh.bind(runner), timeoutMs: bounded(policy.detached_ssh_seconds, 60) * 1000 };
  if (!job.remoteRun) {
    const probe = job.kind === 'receipt-probe';
    const fork = !probe && !boundary && liveDeskPrHeads(stateRoot, nowMs(), undefined,
      p => p.isCrossRepository === true)?.heads.get(Number(pr)) === head;
    const risk = fork ? 'external-pr' : risks.find(value => value === job.params.risk);
    if (job.params.risk && !risk) return { rc: null, failed: true, why: 'Unknown spot risk' };
    // Isolated work is queued before supply exists. Only a verified pool seat can claim it.
    const target = risk ? 'high-risk' : boundary ? (boundary.gateway ? job.host : null) : gatewayHost(job.host, seatState);
    const usePull = boundary?.pull ?? isPullHostActive(stateRoot, job.host, nowMs());
    const settings = (() => { try { return gr.resolveGateRemoteSettings(getUserConfig().gateRemote); } catch { return gr.resolveGateRemoteSettings(undefined); } })();
    if (!probe && !boundary && git(['cat-file', '-e', `${head}^{commit}`], { env: { GIT_NO_LAZY_FETCH: '1' } }).status !== 0) git(['fetch', '-q', 'origin', `pull/${pr}/head`]);
    // Its worker does one job at a time. A check cancelled here meanwhile (its PR has a new head) is ended at the relay first; until the relay
    // said so, or its time is over, nothing new goes there.
    if (target && !risk) for (const old of liveDeskStore(stateRoot).list()) if (old.status === 'cancelled' && old.host === job.host && old.remoteRun?.transport === 'gateway' && nowMs() - Date.parse(old.endedAt ?? old.updatedAt) < timeoutMs) {
      try { (boundary?.gateway ?? hqGateway()).cancel?.(old.remoteRun.id); } catch (error) {
        debug.log('gate-desk', 'gateway-cancel-failed', { key: old.key, error: String(error) });
        return { busy: 'a cancelled check may still run there' };
      }
    }
    const named = job.kind === 'pregate-light' && job.params.merged !== 'true' ? customerNameOf(stateRoot, Number(pr), head, git, nowMs()) : null;
    if (named) return { rc: 1, failed: true, why: named };
    const suite = job.kind === MAIN_SUITE || job.kind === MAIN_HOURLY, cheap = job.kind === 'cheap-check' || job.kind === 'wide-check' || suite || probe;
    if (suite && target) return { busy: 'a server of another cloud gets the commits of one PR and no more' };
    // Both gate-desk and manual-tool checks inherit the same host heavy-work lock.
    const heavyLane = job.by === 'hand-line' ? 'manual-tool' : 'gate-desk';
    // Another cloud's pool seat gets one PR's commits and no more.
    const batch = loadLandedBatchPolicy();
    let riders = target || suite ? [] : claimRiders(job, liveDeskStore(stateRoot), batch);
    const here = (r: Rider): boolean => runner.local('git', ['cat-file', '-e', `${r.head}^{commit}`], HQ_REPO_DIR).rc === 0;
    const missing = boundary ? [] : riders.filter(r => !here(r));
    if (missing.length) git(['fetch', '-q', 'origin', ...missing.map(r => `pull/${r.pr}/head`)]);
    riders = riders.filter(here);
    const delta = boundary || cheap || riders.length || job.params.regate === 'ratchet-missing' || job.params.regate?.startsWith('host-environment:') ? null : selectPregateDelta(HQ_REPO_DIR, seatState, Number(pr), head);
    const cheapRatchet = job.kind === 'wide-check' ? { ...loadPregateRatchet()!, affectedBudgetSec: undefined, affectedEndSec: undefined } : loadPregateRatchet()!;
    const stepCheckpoints = cheap ? [] : loadPregateStepCheckpoints(stateRoot, pr, head);
    // A stopped check waits up to twice its time for the next attempt. Main may move meanwhile, but not in what the finished steps measured.
    const resumed = riders.length || delta ? undefined : resumedMain(stepCheckpoints, job, nowMs(), 2 * timeoutMs, pregateStoppedAt(stateRoot, pr, head),
      (from, steps) => changedUnderSteps(args => { const r = runner.local('git', args, HQ_REPO_DIR, { env: noLazyFetchEnv() }); return { status: r.rc, stdout: r.stdout }; }, from, head, steps)?.length !== 0);
    const ratchet = loadPregateRatchet()!;
    const branch = suite || probe || boundary ? '' : branchOfPr(stateRoot, Number(pr), nowMs());
    const light = suite ? mainSuiteScript(job.params) : cheap ? cheapScript({ ...job.params, branch }, cheapRatchet, probe, probe || job.kind === 'wide-check' || job.params.only?.startsWith('landed ') ? null : redTestOf(goalOfPr(stateRoot, Number(pr))), job.kind === 'wide-check', heavyLane) : buildPregateLightScript(ratchet, delta, landedNotMeasured(job.params.merged === 'true'), stepCheckpoints, landingsOf([job.params, ...riders.map(r => ({ ...r, merged: 'true' }))]), branch);
    const script = !cheap && job.params.merged === 'true' && SHA40.test(job.params.on_main ?? '') ? landedBatchScript(light, riders, batch, job) : riders.length ? landedBatchScript(light, riders, batch) : light;
    const main = !cheap && job.params.merged === 'true' && SHA40.test(job.params.on_main ?? '') ? job.params.on_main! : cheap ? job.params.main : target ? runner.local('git', ['rev-parse', 'origin/main'], HQ_REPO_DIR).stdout.trim() : '';
    if (cheap && !SHA40.test(main ?? '')) return { rc: null, failed: true, why: 'infra invalid cheap-check main' };
    if (target && !SHA40.test(main)) return { rc: null, failed: true, why: 'infra gateway main missing' };
    const probeScript = `PATH="$HOME/.bun/bin:/opt/homebrew/bin:$PATH"; export PATH\nbun -e '${script.replaceAll("'", "'\\''")}'\nrc=$?; printf '\\n__GATE_REMOTE_RC=%s\\n' "$rc" >&2; exit 0\n`;
    let executionHead = head;
    if (usePull && !/^[a-f0-9]{40}$/u.test(head)) {
      const resolved = runner.local('git', ['rev-parse', '--verify', '--quiet', `${head.toLowerCase()}^{commit}`], HQ_REPO_DIR);
      executionHead = resolved.stdout.trim();
      if (resolved.rc !== 0 || !/^[a-f0-9]{40}$/u.test(executionHead) || !executionHead.startsWith(head.toLowerCase())) return { rc: null, failed: true, why: 'infra invalid-commit' };
    }
    const prepared = probe ? { kind: 'prepared', script: probeScript } as const : target ? { kind: 'prepared', script: gr.remoteScript({
      mirror: '~/.cache/elanous/spot/' + id, commit: head, mainSha: main, fetchShas: [...new Set([head, main])],
      argv: ['bun', '-e', script],
      installPwa: remoteInstallPwa(loadJobKinds(), job.kind), hostCap: remoteSlotCap(settings, stateRoot, job.host),
      runLimitSeconds: Math.ceil(timeoutMs / 1000),
    }) } as const : gr.prepareRemoteRun({
      repo: HQ_REPO_DIR, host: job.host, mirror: settings.mirror, commit: executionHead,
      ...(cheap || SHA40.test(job.params.on_main ?? '') ? { mainCommit: main || job.params.on_main } : resumed ? { mainCommit: resumed } : {}),
      argv: ['bun', '-e', script],
      refs: [...riders.map(r => r.head), ...(SHA40.test(job.params.on_main ?? '') ? [job.params.on_main!] : [])],
      hostCap: remoteSlotCap(settings, stateRoot, job.host), timeoutMs,
      installPwa: remoteInstallPwa(loadJobKinds(), job.kind),
    }, runner, true);
    if (prepared.kind === 'infra') return { rc: null, why: `infra ${prepared.reason}`, failed: true };
    const keepDays = bounded(policy.detached_keep_days, 30);
    const store = liveDeskStore(stateRoot);
    const saved = store.withLock(job.key, () => {
      const cur = store.read(job.key);
      if (cur?.status !== 'running' || cur.attempt !== job.attempt || cur.remoteRun) return false;
      const launchingUntilMs = nowMs() + bounded(policy.detached_launch_grace_seconds, timeoutMs / 1000) * 1000;
      const hostLeaseId = cur.params.host_lease_id || (cur.host ? activeHostLeaseId(stateRoot, cur.host, nowMs()) : undefined);
      store.write({ ...cur, remoteRun: { id, delta, launchingUntilMs, ...(hostLeaseId ? { hostLeaseId } : {}), ...(target ? { transport: 'gateway' as const } : usePull ? { transport: 'pull' as const } : {}) } });
      return launchingUntilMs;
    });
    if (!saved) return { kind: 'pending', why: 'superseded' };
    if (target) {
      const step = { schema: 1, id, jobKey: job.key, attempt: job.attempt, host: job.host, pr: Number(pr), head,
        script: prepared.script, timeoutMs, keepDays, issuedAt: new Date(nowMs()).toISOString() };
      (boundary?.gateway ?? hqGateway()).enqueue(HQ_REPO_DIR, { id, host: job.host, target, risk, kind: 'pregate',
        ref: 'refs/pull/' + pr + '/head', head, steps: [step], budget: timeoutMs }, main);
      return { kind: 'pending', why: 'gateway-enqueued' };
    }
    const boxGb = Number(job.params.box_gb) || undefined;
    if (usePull) {
      stagePullEnvelope(stateRoot, {
        schema: 1,
        id,
        jobKey: job.key,
        attempt: job.attempt,
        host: job.host,
        pr: Number(pr),
        head,
        script: prepared.script,
        timeoutMs,
        receiptGraceMs: 30_000, // not-policy: local receipt creation and upload
        keepDays, ...(boxGb ? { boxGb } : {}),
        issuedAt: new Date(nowMs()).toISOString(),
      });
      return { kind: 'pending', why: 'pull-envelope-staged' };
    }
    const launch = launchRemote(handle, prepared.script, { keepDays, deadlineMs: saved, boxGb });
    return launch.kind === 'pending' ? launch : { rc: null, failed: true, why: `infra ${launch.reason}` };
  }
  const gateway = job.remoteRun.transport === 'gateway';
  if (gateway) {
    try {
      const row = (boundary?.gateway ?? hqGateway()).result(id);
      if (!row.result) return row.expired ? { rc: null, failed: true, why: 'infra gateway deadline' }
        : { kind: 'pending', why: 'gateway-running', confirmed: true };
      const stored = acceptPullReceipt(stateRoot, row.result.receipt);
      if (!stored.ok) return { rc: null, failed: true, why: 'infra gateway ' + stored.code };
    } catch {
      return { kind: 'pending', why: 'infra gateway result unavailable' };
    }
  }
  const isPull = gateway || job.remoteRun.transport === 'pull';
  // A pre-deadline SSH poll may return after grace. Decide once before polling.
  const pollAt = nowMs();
  const launching = pollAt < (job.remoteRun.launchingUntilMs ?? 0);
  const o = isPull
    ? pollPullRun(stateRoot, id, head, job.host, job.remoteRun.launchingUntilMs, timeoutMs, pollAt)
    : pollRemote({ ...handle, retireMissing: !launching }, head);
  if (o.kind !== 'pending' && 'stepCheckpoints' in o && Array.isArray(o.stepCheckpoints) && o.stepCheckpoints.length && job.kind === 'pregate-light') {
    savePregateStepCheckpoints(stateRoot, pr, head, o.stepCheckpoints);
    if (o.kind === 'infra' || o.kind === 'missing') liveDeskStore(stateRoot).event({ ev: 'pregate-stopped-checkpoints', key: job.key, attempt: job.attempt, stop: o.kind === 'missing' ? 'missing' : o.stage ?? 'infra', saved: o.stepCheckpoints.length });
  }
  if (job.kind === 'pregate-light' && (o.kind === 'infra' || (o.kind === 'missing' && !launching))) markPregateStopped(stateRoot, pr, head, pollAt);
  if (o.kind === 'missing') {
    if (launching) return { kind: 'pending', why: 'launching' };
    return { rc: null, failed: true, why: 'infra remote run missing' };
  }
  if (o.kind === 'pending') {
    if ('stepCheckpoints' in o && o.stepCheckpoints?.length) savePregateStepCheckpoints(stateRoot, pr, head, o.stepCheckpoints);
    return o;
  }
  if (o.kind === 'ran') {
    const extracted = parseStepCheckpointsFromStdout(o.stdout.toString());
    if (extracted.length) savePregateStepCheckpoints(stateRoot, pr, head, extracted);
  }
  const store = liveDeskStore(stateRoot);
  const cur = store.read(job.key);
  if (cur?.status !== 'running' || cur.remoteRun?.id !== id) return { kind: 'pending', why: 'superseded' };
  if (!isPull) onReceipt(handle);
  if (job.kind === MAIN_SUITE || job.kind === MAIN_HOURLY) return mainSuiteResult(job, o);
  if (job.kind === 'cheap-check' || job.kind === 'wide-check' || job.kind === 'receipt-probe') return o.kind === 'ran' ? cheapResult(job, o.rc, o.stdout.toString(), tail(o.stderr.toString(), policy.failure_tail_chars))
    : o.kind === 'busy' ? { busy: job.host } : cheapUnmeasured(o.reason);
  const to = { stateRoot, seatState, ...(boundary ? {} : pregateIdentityWriter(stateRoot, git)) };
  if (job.params.merged === 'true' && SHA40.test(job.params.on_main ?? '') && o.kind !== 'busy') return publishMainTrip(job, to, o.kind === 'ran' ? o.stdout.toString() : '', o.kind === 'ran' ? o.rc : 125, store, o.kind === 'infra' ? o.reason : undefined);
  if (o.kind === 'ran' && job.riders?.length) publishRiders(job, to, o.stdout.toString(), store);
  return publishPregate(job, to,
    o.kind === 'ran' ? { kind: 'done', rc: o.rc, stdout: o.stdout.toString(), stderr: o.stderr.toString(), ms: o.ms } : o,
    job.remoteRun.delta, loadPregateRatchet(), Date.now());
}

/** Writes the GREEN receipt of every rider that passed at its own head and ends its queued ask with it. A rider that
 *  was not green leaves no receipt and stays queued for a run of its own; one the trip did not reach may ride again. */
function publishRiders(job: Job, deps: Parameters<typeof publishPregate>[1], stdout: string, store: DeskStore): void {
  const green: string[] = [];
  for (const [, pr, head, body] of stdout.matchAll(/^__GATE_DESK_RIDER__ (\d+) ([0-9a-f]{40}) (-|[A-Za-z0-9+/=]+)$/gmu)) {
    const rider = job.riders?.find(r => r.pr === pr && r.head === head);
    if (!rider) continue;
    let ok = false, receipt = '';
    if (body !== '-') try {
      const said = Buffer.from(body!, 'base64').toString();
      const payload = JSON.parse(/__GATE_DESK_PREGATE_BEGIN__\r?\n([\s\S]*?)\r?\n__GATE_DESK_PREGATE_END__/u.exec(said)?.[1] ?? 'null') as { head?: unknown; failure?: unknown } | null;
      if (payload?.head === head && !payload.failure) {
        const out = publishPregate({ ...job, key: rider.key, params: { pr: pr!, head: head!, merged: 'true', ...(rider.landing ? { landing: rider.landing } : {}) } }, deps, { kind: 'done', rc: 0, stdout: said, stderr: '' }, null, loadPregateRatchet(), Date.now());
        ok = 'receiptPath' in out && !!out.receiptPath && out.rc === 0;
        if (ok && 'receiptPath' in out) receipt = out.receiptPath!;
      }
    } catch (e) { store.event({ ev: 'rider-unreadable', key: job.key, pr, why: String(e).slice(0, 200) }); }
    if (ok) green.push(pr!);
    // RIDER-ANSWERED-AT-LANDING: the ask ends here, not in the next pass. 12-23: the second trip left before that pass closed the asks and
    // carried the same ten PRs again, and a green without tests has no test output to read, so its ask was never closed.
    store.withLock(rider.key, () => {
      const cur = store.read(rider.key); if (cur?.status !== 'queued') return;
      if (!ok) { store.write({ ...cur, rodeRed: true }); return; }
      const at = new Date().toISOString(), why = `answered: rode with #${job.params.pr}`;
      store.write({ ...cur, status: 'done', result: { rc: 0, why, receiptPath: receipt }, updatedAt: at, endedAt: at });
      store.event({ ev: 'answered', key: rider.key, kind: cur.kind, by: cur.by, receipt, why });
    });
  }
  store.event({ ev: 'landed-batch', key: job.key, host: job.host, riders: job.riders?.length ?? 0, green });
}

/** Settle a pull-transport detached pregate job immediately once its uploaded receipt is stored on HQ. */
export function settlePullPregateJob(
  stateRoot: string,
  jobKey: string,
  expectedAttempt: number,
  opts: Pick<RunJobOnceOpts, 'pregateBoundary' | 'onPregateLightDone'> = {},
): Job | null {
  return runJobOnce(stateRoot, jobKey, Date.now, { expectedAttempt, ...opts });
}

// ── offload-run (HEAVY-OFFLOAD · GATE-INTAKE §11) ─────────────────────────────────────────────────────────────────────
export interface OffloadJobDeps {
  readonly stateRoot: string;
  readonly timeoutMs: number;
  runRemote(o: { repo: string; host: string; commit: string; argv: string[]; timeoutMs: number; refs?: string[]; mainCommit?: string }): import('../../self-implement/gate-remote.js').RemoteRunOutcome;
  /** Proof-only. Absent = the shipped classifier. A disabling mutation returns the remote rc with no reason. */
  classifyRemote?(ran: { rc: number; output: string }): { rc: number | null; reason?: string };
}
/** Where an offload run keeps the command's full output (the requester reads and removes it · the receipt keeps the tails). */
export const offloadOutPaths = (stateRoot: string, key: string): { stdout: string; stderr: string } =>
  ({ stdout: join(deskRoot(stateRoot), 'receipts', key, 'stdout'), stderr: join(deskRoot(stateRoot), 'receipts', key, 'stderr') });
/** HEAVY-OFFLOAD: one command at a snapshot commit on the job's remote host — rc ⊕ stdout ⊕ stderr come back byte for byte. */
export function runOffloadJob(job: Job, deps: OffloadJobDeps): ExecOutcome {
  const { repo, snapshot, cwd, cmd, env, timeout_sec: timeoutSec } = job.params;
  if (!repo || !snapshot || !/^[0-9a-f]{40}$/u.test(snapshot) || !cmd || !job.host) return { rc: null, why: 'params repo · snapshot (40-hex) · cmd and a host required', failed: true };
  let argv: string[]; let envPairs: Record<string, string>;
  try {
    argv = JSON.parse(cmd) as string[]; envPairs = env ? JSON.parse(env) as Record<string, string> : {};
    if (!Array.isArray(argv) || !argv.length || !argv.every((a) => typeof a === 'string')) throw new Error('cmd');
  } catch { return { rc: null, why: 'params cmd (JSON argv) · env (JSON object) malformed', failed: true }; }
  const mainCommit = job.params.pinned_main;
  const head = job.params.pinned_head;
  if ((mainCommit || head) && (!mainCommit || !head || !/^[0-9a-f]{40}$/u.test(mainCommit) || !/^[0-9a-f]{40}$/u.test(head))) return { rc: null, why: 'invalid pinned commits', failed: true };
  const { remoteArgv } = require('../heavy-offload/index.js') as typeof import('../heavy-offload/index.js');
  const ms = Math.min(deps.timeoutMs, Number(timeoutSec) > 0 ? Number(timeoutSec) * 1000 : deps.timeoutMs); // not-policy: unit conversion
  const o = deps.runRemote({ repo, host: job.host, commit: snapshot, argv: remoteArgv(cwd ?? '.', envPairs, argv), timeoutMs: ms,
    ...(mainCommit && head ? { mainCommit, refs: [head] } : {}) });
  if (o.kind === 'busy') return { busy: `host ${job.host} busy (${o.occupied ?? '?'} slots)` };
  if (o.kind === 'infra') return { rc: null, why: `infra ${o.reason}${o.stage ? ` @${o.stage}` : ''}`, outTail: tail(o.stderr ?? '', 300), failed: true };
  const out = offloadOutPaths(deps.stateRoot, job.key);
  mkdirSync(dirname(out.stdout), { recursive: true });
  writeFileSync(out.stdout, o.stdout); writeFileSync(out.stderr, o.stderr);
  const path = receiptPathOf(deps.stateRoot, job.key);
  const output = `${o.stdout.toString('utf8')}\n${o.stderr.toString('utf8')}`;
  // A completed remote command can report a slot refusal; it is not an SSH exit.
  // Do not hide a compiler diagnostic or a ledger-lock refusal as a memory shortage.
  const shipped = o.rc !== 0 && !/\berror TS\d+/u.test(output) &&
    /TSC_SLOT refused [^\n]*reason=no-free-slot[^\n]*why="mem available [^"\n]*"/iu.test(output);
  const classified = deps.classifyRemote?.({ rc: o.rc, output }) ?? (shipped ? { rc: null, reason: 'remote-mem-wait' } : { rc: o.rc });
  const memWait = classified.reason === 'remote-mem-wait';
  // The server has no road to a brain: the clash was not measured there, so the desk asks another one.
  let noRoad = false, keyRejected = false, notMeasured = false;
  if (job.params.head_move === '1' && o.rc === 75) try {
    const answer = JSON.parse(o.stdout.toString('utf8').trim().split('\n').at(-1) ?? '');
    noRoad = answer?.disposition === NO_BRAIN_ROAD || answer?.outcome === NO_BRAIN_ROAD;
    keyRejected = answer?.rejection === 'brain-key-unavailable';
    notMeasured = answer?.outcome === 'not-measured';
  } catch { /* a broken receipt is not a discriminator */ }
  writeReceipt(path, { kind: job.kind, key: job.key, attempt: job.attempt, host: job.host, commit: o.commit, rc: classified.rc, ms: o.ms, stdout: out.stdout, stderr: out.stderr,
    ...(classified.reason ? { reason: classified.reason } : {}),
    stdoutTail: tail(o.stdout.toString('utf8'), 400), stderrTail: tail(o.stderr.toString('utf8'), 400) });
  if (memWait) return { rc: null, why: 'infra remote-mem-wait', failed: true, outTail: tail(output, 300), receiptPath: path };
  if (keyRejected) return { rc: null, rejection: 'brain-key-unavailable', why: 'infra brain-key-unavailable', disposition: NO_BRAIN_ROAD, solverOutcome: NO_BRAIN_ROAD, failed: true, outTail: tail(output, 300), receiptPath: path };
  if (noRoad) return { rc: null, why: 'infra no-brain-road', disposition: NO_BRAIN_ROAD, solverOutcome: NO_BRAIN_ROAD, failed: true, outTail: tail(output, 300), receiptPath: path };
  if (notMeasured) return { rc: null, why: 'infra not measured', solverOutcome: 'not-measured', failed: true, outTail: tail(output, 300), receiptPath: path };
  return { rc: classified.rc, outTail: tail(output, 300), receiptPath: path };
}
function execOffload(job: Job, stateRoot: string, timeoutMs: number): ExecOutcome {
  const gr = require('../../self-implement/gate-remote.js') as typeof import('../../self-implement/gate-remote.js');
  const { getUserConfig } = require('../../user-config/reader.js') as typeof import('../../user-config/reader.js');
  const { loadOffloadPolicy } = require('../heavy-offload/live.js') as typeof import('../heavy-offload/live.js');
  const settings = (() => { try { return gr.resolveGateRemoteSettings(getUserConfig().gateRemote); } catch { return gr.resolveGateRemoteSettings(undefined); } })();
  const stable = loadOffloadPolicy().stableCheckout;
  return runOffloadJob(job, { stateRoot, timeoutMs,
    runRemote: (o) => gr.runOnRemote({ repo: o.repo, host: o.host, mirror: settings.mirror, commit: o.commit, argv: o.argv, hostCap: remoteSlotCap(settings, stateRoot, o.host), timeoutMs: o.timeoutMs, stableCheckout: stable, ...(o.refs ? { refs: o.refs, mainCommit: o.mainCommit } : {}) }) });
}

/** HEAVY-OFFLOAD: a desk pass for ONE queued job whose requester runs it itself (an interactive caller waits on it): the same
 *  room · lane cap · host order · registry as `liveDispatch`, but only this job launches, in this process
 *  (runner pid = ours · the reaper sees it alive while we wait on the remote). Other queued jobs stay for the desk's own pass. */
export function liveClaim(stateRoot: string, key: string, nowMs = Date.now()): DispatchReport {
  const store = liveDeskStore(stateRoot);
  const phase = liveDeskPhase(stateRoot, nowMs);
  const kinds = phase.kinds(loadJobKinds());
  return store.withLock('dispatch-pass', () => dispatchClaim(store, kinds, {
    loadPerCore: () => loadavg()[0] / cpus().length,
    rosterRoot: stateRoot,
    held: phase.held, registryHosts: () => deskRegistryHosts(nowMs), sceneTools: liveSceneTools,
    nowMs, runnerHost: hostname(), observeHost: observeHostLive,
    processBorn, alive: (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } },
    kill: (pid) => { if (pid !== process.pid) process.kill(pid, 'SIGTERM'); },
    ...liveDispatchRoom(stateRoot, nowMs),
    runStates: (jobs) => knownRunStates(stateRoot, jobs), // a check that ended frees its seat for this caller too; it asks no server under the lock
    launch: () => process.pid,
  }, key));
}

export function runPrFactsJob(job: Job, runRemote: (build: string, argv: string[]) => RemoteRunOutcome, now: () => number = Date.now):
    ExecOutcome | { envelope: PrFactsEnvelope } | { legacyInput: NonNullable<ReturnType<typeof prFactsJobInput>> } | { superseded: true } {
  const input = prFactsJobInput(job.params);
  if (!input && job.host) {
    const { policy, policyHash, main } = job.params;
    // Before #46090, the token hashed the judging-policy hash and measurement basis.
    const legacyToken = createHash('sha256').update(JSON.stringify([policyHash, main])).digest('hex');
    const legacyInput = policy === legacyToken && policyHash && prFactsJobInput({ ...job.params, policy: policyHash });
    if (legacyInput) return { legacyInput };
  }
  if (!input || !job.host) return { rc: null, why: 'Invalid PR facts job inputs or missing host', failed: true };
  const remote = runRemote(input.build, ['bun', 'src/kit/pr-facts/worker.ts', JSON.stringify(job.params)]);
  if (remote.kind === 'busy') return { busy: `Host ${job.host} busy` };
  if (remote.kind === 'infra') return { rc: null, why: remote.reason === 'repository-identity-missing' ? remote.reason : `infra ${remote.reason}`, failed: true };
  if (remote.rc !== 0) return { rc: remote.rc, why: `infra PR facts worker: ${tail(remote.stderr.toString(), 400)}`, failed: true };
  const [begin, block, end] = remote.stdout.toString().split(/\r?\n/u).slice(-4);
  try {
    if (begin?.trimEnd() !== PR_FACTS_BEGIN || end !== PR_FACTS_END) throw new Error('missing markers');
    const { inputFp, reasons, result } = JSON.parse(block!);
    if (inputFp !== makeInputFp(input) || !Array.isArray(reasons) || !reasons.length ||
        !reasons.every(r => typeof r === 'string' && r.trim()) || !validPrFactsResult(result, input.old !== null) ||
        (input.factsToken && (result.signing?.facts?.pr !== input.pr || result.signing?.facts?.ledgerHead !== input.head || result.signing?.meta?.head !== input.head ||
          result.signing.facts.landedHead !== input.head || result.signing.facts.carried || result.signing.facts.diffReadFailed ||
          !Array.isArray(result.signing.facts.files) || result.signing.facts.merged !== true))) {
      throw new Error('invalid result');
    }
    return { envelope: { ...input, schema: 1, kind: 'pr-facts', inputFp, reasons, result, host: job.host,
      jobKey: job.key, attempt: job.attempt, at: new Date(now()).toISOString() } };
  } catch { return { rc: null, why: 'infra PR facts output missing or invalid', failed: true }; }
}

/** The commits a facts worker reads, for the push that goes to its host anyway. A host's own copy of the repository holds main and the
 *  commits sent to it, no pull request heads: 9 of 21 facts jobs ended «Commit … unavailable» (2026-12-28). One this computer does not
 *  hold is left out, so the worker still tries to fetch it. */
export function commitsToSend(shas: readonly (string | undefined)[], holds: (sha: string) => boolean): string[] {
  return [...new Set(shas.filter((sha): sha is string => /^[0-9a-f]{40}$/u.test(sha ?? '') && holds(sha!)))];
}

function execPrFacts(job: Job, stateRoot: string, timeoutMs: number, now: () => number): ReturnType<typeof runPrFactsJob> {
  const gr = require('../../self-implement/gate-remote.js') as typeof import('../../self-implement/gate-remote.js');
  const { HQ_REPO_DIR } = require('../../release-loop/green-triage.js') as typeof import('../../release-loop/green-triage.js');
  const { getUserConfig } = require('../../user-config/reader.js') as typeof import('../../user-config/reader.js');
  const settings = (() => { try { return gr.resolveGateRemoteSettings(getUserConfig().gateRemote); } catch { return gr.resolveGateRemoteSettings(undefined); } })();
  if (job.params.factsToken) {
    const { liveFactsSources } = require('../pr-facts/live-sources.js') as typeof import('../pr-facts/live-sources.js');
    const p = liveFactsSources(stateRoot, job.params.version!);
    if (factsToken(p.cache, Number(job.params.pr)) !== job.params.factsToken)
      return { superseded: true };
    const snapshot = p.cache.capture(() => snapshotSources(p.sources, Number(job.params.pr), job.params.head!));
    job = { ...job, params: { ...job.params, sources: JSON.stringify({ ...snapshot.value, ruleReads: snapshot.rules }) } };
  }
  const holds = (sha: string) => gr.realGateRemoteRunner.local('git', ['cat-file', '-e', `${sha}^{commit}`], HQ_REPO_DIR).rc === 0;
  return runPrFactsJob(job, (commit, argv) => gr.runOnRemote({
    repo: HQ_REPO_DIR, host: job.host!, mirror: settings.mirror, commit, argv, timeoutMs, requireRepositoryIdentity: true,
    refs: commitsToSend([job.params.head, job.params.old], holds),
    hostCap: remoteSlotCap(settings, stateRoot, job.host!),
  }), now);
}

export function runLandFactsJob(
  job: Job,
  stateRoot: string,
  runRemote: (commit: string | undefined, argv: string[]) => RemoteRunOutcome,
): ExecOutcome {
  const { pr, head, fp } = job.params;
  if (!pr || !head || !fp || !job.host) return { rc: null, why: 'Invalid land-facts job inputs or missing host', failed: true };
  const df = require('../../land-graph/decide-fanout.js') as typeof import('../../land-graph/decide-fanout.js');
  // LAND-FACTS-MAIN-COMMIT (12-10 10:2x: every land-facts run since #44382 failed «infra invalid-commit» — the literal ref 'HEAD'
  // was handed to runOnRemote, which takes an exact sha only): the worker runs on the main commit the facts were asked against
  // (params.main · the submit's main sha) · no sha recorded → undefined = the remote run's own HQ checkout resolution.
  const main = job.params.main;
  const remote = runRemote(main && /^[0-9a-f]{40}$/iu.test(main) ? main : undefined, ['bun', 'src/land-graph/decide-facts-worker.ts', JSON.stringify(job.params)]);
  if (remote.kind === 'busy') return { busy: `Host ${job.host} busy` };
  if (remote.kind === 'infra') return { rc: null, why: remote.reason === 'repository-identity-missing' ? remote.reason : `infra ${remote.reason}`, failed: true };
  if (remote.rc !== 0) return { rc: remote.rc, why: `land-facts worker rc=${remote.rc}: ${tail(remote.stderr.toString(), 400)}`, failed: true };
  const lines = remote.stdout.toString().split(/\r?\n/u);
  const beginIdx = lines.lastIndexOf(df.LAND_FACTS_BEGIN);
  const endIdx = lines.lastIndexOf(df.LAND_FACTS_END);
  if (beginIdx < 0 || endIdx !== beginIdx + 2) return { rc: null, why: 'land-facts output markers missing', failed: true };
  try {
    const parsed = JSON.parse(lines[beginIdx + 1]!) as unknown;
    if (!df.validCollectedPrFacts(parsed, Number(pr), head, fp)) return { rc: null, why: 'land-facts output schema invalid', failed: true };
    const receiptPath = df.writeLandFactsEnvelope(stateRoot, { ...parsed, host: job.host, jobKey: job.key });
    return { rc: 0, receiptPath };
  } catch {
    return { rc: null, why: 'land-facts output unreadable', failed: true };
  }
}

function execLandFacts(job: Job, stateRoot: string, timeoutMs: number): ExecOutcome {
  const gr = require('../../self-implement/gate-remote.js') as typeof import('../../self-implement/gate-remote.js');
  const { HQ_REPO_DIR } = require('../../release-loop/green-triage.js') as typeof import('../../release-loop/green-triage.js');
  const { getUserConfig } = require('../../user-config/reader.js') as typeof import('../../user-config/reader.js');
  const settings = (() => { try { return gr.resolveGateRemoteSettings(getUserConfig().gateRemote); } catch { return gr.resolveGateRemoteSettings(undefined); } })();
  return runLandFactsJob(job, stateRoot, (commit, argv) => gr.runOnRemote({
    repo: HQ_REPO_DIR, host: job.host!, mirror: settings.mirror, commit, argv, timeoutMs, requireRepositoryIdentity: true,
    hostCap: remoteSlotCap(settings, stateRoot, job.host!),
  }));
}

// The detached desk runner only deposits a repair goal. The conductor owns placement and the branch.
// A busy repair carries its observed fact in the existing job result. Unknown or unreadable facts never hold a job.
type RepairWait = { snapshot: number | null } | { owner: string; head: string };
const repairWaitPrefix = 'repair-wait:';
function snapshotMark(root: string): number | null | undefined {
  try {
    const snap = require('../gh-governor/open-pr-snapshot.js') as typeof import('../gh-governor/open-pr-snapshot.js');
    const slug = (require('../../loop-agent/v3/scale-dispatch.js') as typeof import('../../loop-agent/v3/scale-dispatch.js')).capsuleRepoContext().env?.GH_REPO ?? null;
    const path = snap.snapshotPath(root, { slug });
    try {
      readFileSync(path, 'utf8');
      return snap.readOpenPrSnapshotFile(root, { slug }) ? statSync(path).mtimeMs : undefined;
    } catch (e) { return (e as NodeJS.ErrnoException).code === 'ENOENT' ? null : undefined; }
  } catch { return undefined; }
}
function repairOwner(root: string, id: string): { status: string; repairHead?: string } | undefined {
  try {
    const ledger = readLargeJson(join(root, 'loop-agents', 'fleet-conductor', 'ledger.json'));
    const row = ledger.goals?.[id];
    return row && typeof row.status === 'string' ? row : undefined;
  } catch { return undefined; }
}
function repairWait(job: Job, root: string, why: string): JobResult | undefined {
  if (job.kind !== 'pr-repair') return undefined;
  let fact: RepairWait;
  if (why === 'Waiting for an open PR snapshot') {
    const snapshot = snapshotMark(root);
    if (snapshot === undefined) return undefined;
    fact = { snapshot };
  } else {
    const id = /^busy: (\S+) does not cover head /u.exec(why)?.[1];
    const row = id && repairOwner(root, id);
    if (!id || !row || !['placed', 'ship'].includes(row.status) || !row.repairHead) return undefined;
    fact = { owner: id, head: row.repairHead };
  }
  return { rc: null, why: repairWaitPrefix + JSON.stringify(fact) };
}
function repairWaitHeld(job: Job, root: string, now: number): string | null {
  if (job.kind !== 'pr-repair' || !job.result?.why?.startsWith(repairWaitPrefix)) return null;
  try {
    const fact = JSON.parse(job.result.why.slice(repairWaitPrefix.length)) as RepairWait;
    if ('snapshot' in fact) {
      const mark = snapshotMark(root);
      if (mark === undefined || (fact.snapshot !== null && mark === null)) return null;
      return mark === null || (fact.snapshot !== null && mark <= fact.snapshot) ? 'waiting for a newer PR snapshot' : null;
    }
    const row = repairOwner(root, fact.owner);
    if (!row || !['placed', 'ship'].includes(row.status) || !row.repairHead || row.repairHead !== fact.head) return null;
    const snapshot = liveDeskPrHeads(root, now);
    const head = snapshot?.heads.get(Number(job.params.pr));
    return head && head !== job.params.head ? null : 'waiting for the preceding repair';
  } catch { return null; }
}

function routeRepair(job: Job, root: string, now: number): ExecOutcome {
  const { security4Hits } = require('../../judge-butler/done-when.js') as typeof import('../../judge-butler/done-when.js');
  const { landRepairUnitGoal } = require('../elan-organ/form-source.js') as typeof import('../elan-organ/form-source.js');
  const { liveRepairConductorFleet } = require('../elan-implement/live.js') as typeof import('../elan-implement/live.js');
  const { head, branch } = job.params;
  const pr = Number(job.params.pr);
  const snapshot = liveDeskPrHeads(root, now, undefined, p => p.headRefName === branch && p.baseRefName === 'main'
    && !p.isCrossRepository && !!p.files?.length && !security4Hits(p.files.map(f => f.path)).length
    && !p.labels?.some(l => /security|sec-?4/i.test(l.name)));
  if (!snapshot) return { busy: 'Waiting for an open PR snapshot' };
  if (!head || !branch || snapshot.heads.get(pr) !== head || job.by !== 'PR-LEAD')
    return { rc: 1, failed: true, why: 'Repair head, branch or review scope changed' };
  const goal = landRepairUnitGoal(pr, head, 'land-repair', 'Repair this PR on its existing branch');
  const result = liveRepairConductorFleet(root).enqueue({ goal, owner: job.by, target: 'conductor' });
  return result.ok ? { rc: 0, why: result.workerId } : { busy: result.refused };
}

export interface RunJobOnceOpts {
  /** JOB-RUN-ATTEMPT-FENCE: the attempt the desk launched this runner for (`eln job run --attempt`). */
  readonly expectedAttempt?: number;
  /** Installed land child entry for isolated simulations. */
  readonly landBin?: string;
  /** Installed e4 evidence child entry for isolated simulations. */
  readonly e4Bin?: string;
  /** Override pregate-light execution in offline tests / sims. */
  readonly pregateBoundary?: PregateBoundary;
  readonly execPregateLight?: (job: Job, stateRoot: string, timeoutMs: number) => ExecOutcome;
  /** Override land-graph re-decide when a `pregate-light` job finishes with a new receipt. */
  readonly onPregateLightDone?: (job: Job, stateRoot: string, nowMs: number) => void;
  /** Isolated repository and remote host devices for sim-scene execution. */
  readonly sceneDevices?: SceneExecutionDevices;
}

/** JOB-RUN-ATTEMPT-FENCE: the `eln job run --attempt <n>` value. Absent = an unfenced manual run (undefined); anything that is not a
 *  positive safe integer is refused so a malformed fence can never silently run unfenced. */
export function parseJobRunAttempt(raw: string | undefined): number | undefined {
  if (raw === undefined) return undefined;
  const attempt = Number(raw);
  if (!Number.isSafeInteger(attempt) || attempt < 1) throw new Error('Invalid job attempt');
  return attempt;
}

/** `eln job run <key>` — the detached runner the desk launched: run the job once on its host, write the receipt, finish. */
/** JOB-RUN-ATTEMPT-FENCE: `opts.expectedAttempt` = the attempt the desk launched this runner for. A late runner whose row was
 *  re-dispatched (attempt+1) leaves the new attempt's row alone. Undefined = an unfenced manual run. */
export function runJobOnce(stateRoot: string, key: string, nowMs: () => number = Date.now, opts: RunJobOnceOpts = {}): Job | null {
  const expectedAttempt = opts.expectedAttempt;
  const store = liveDeskStore(stateRoot);
  const claim = store.withLock(key, () => {
    const cur = store.read(key);
    if (!cur || cur.status !== 'running' || cur.runner?.state === 'cancel-pending' || (expectedAttempt !== undefined && cur.attempt !== expectedAttempt)) {
      store.event({ ev: 'stale-attempt', key, expectedAttempt, attempt: cur?.attempt, status: cur?.status, pid: process.pid });
      return { refused: cur };
    }
    if (!cur.host && cur.kind !== 'pr-facts') return { refused: cur };
    const pgid = Number(process.env.ELANOUS_DESK_PGID);
    const identity = Number.isSafeInteger(pgid) && pgid > 1 ? processIdentity(pgid) : null;
    const pid = identity ? pgid : process.pid;
    const job = { ...cur, runner: { host: hostname(), pid, born: processBorn(pid) ?? undefined, ...(identity ? { pgid, identity } : {}) } };
    store.write(job);
    return { job };
  });
  if (!claim.job) return claim.refused;
  const { job } = claim;
  const kinds = loadJobKinds();
  const kind = kinds.kinds.get(job.kind);
  if (!kind) { return finish(store, key, job.attempt, { rc: null, why: `kind ${job.kind} not declared`, failed: true }, nowMs()); }
  const timeoutMs = job.kind === 'receipt-probe' ? receiptProbePolicy().timeout : kind.timeoutMin * 60_000; // not-policy: unit conversion of job-kinds.yaml timeout_min
  // The reaper owns only the short HQ launcher/collector. Remote supervision owns the pregate wall.
  try { (require('../job-overrun/live.js') as typeof import('../job-overrun/live.js')).registerJob({ kind: job.kind, job: `${key}#${job.attempt}`, ...(job.params.cell ? { cell: job.params.cell } : {}), by: 'gate-desk', root: stateRoot }); } catch { /* fail-open */ }
  const landBin = opts.landBin ?? join(repoRoot(), 'bin', 'elanous.mjs');
  const scratch = kind.workspace === 'scratch' ? openJobScratch(store, key, opts.landBin ? { hqRoot: stateRoot } : {}) : null;
  let collected: RemoteHandle | undefined;
  const publish: Array<() => void> = [];
  let out: ReturnType<typeof runPrFactsJob> | Pending;
  try {
    out = (testJob(job.kind) || job.kind === 'receipt-probe') ? (opts.execPregateLight ?? execPregateLight)(job, stateRoot, timeoutMs, opts.pregateBoundary, nowMs, handle => { collected = handle; })
      : job.kind === 'pr-repair' ? routeRepair(job, stateRoot, nowMs())
      : job.kind === 'pr-facts' ? execPrFacts(job, stateRoot, timeoutMs, nowMs)
      : job.kind === 'land-facts' ? execLandFacts(job, stateRoot, timeoutMs)
      : job.kind === 'e4-evidence' ? execE4(job, stateRoot, timeoutMs, opts.e4Bin)
      : job.kind === 'sim-scene' ? execScene(job, stateRoot, timeoutMs, publish, opts.sceneDevices)
      : job.kind === 'land-run' ? execLand(job, stateRoot, timeoutMs, kind.staggerSec, landBin)
      : job.kind === 'land-finisher' ? execLandFinisher(job, stateRoot, timeoutMs, landBin)
      : job.kind === 'risk-dryrun' ? execRiskDryrun(job, stateRoot, timeoutMs)
      : job.kind === 'offload-run' ? execOffload(job, stateRoot, timeoutMs)
      : { rc: null, why: `no executor for kind ${job.kind} (wired: pregate-light · pr-facts · land-facts · e4-evidence · sim-scene · land-run · land-finisher · risk-dryrun · offload-run)`, failed: true };
  } catch (e) { out = { rc: null, why: `executor threw: ${(e instanceof Error ? e.message : String(e)).slice(0, 200)}`, failed: true }; }
  finally { scratch?.close(); }
  if ('kind' in out) {
    const { why, confirmed, silent } = out;
    return store.withLock(key, () => {
      const cur = store.read(key);
      if (cur?.status !== 'running' || cur.attempt !== job.attempt || cur.runner?.pid !== job.runner.pid) return cur;
      const { runner, ...waiting } = cur;
      const pollIso = new Date(nowMs()).toISOString();
      if (waiting.remoteRun && (confirmed || !silent)) {
        if (confirmed && cur.startedAt) store.event({ ev: 'confirmed-start', key, kind: cur.kind, startedAt: cur.startedAt });
        const { id, delta, transport, hostLeaseId } = waiting.remoteRun;
        waiting.remoteRun = confirmed
          ? { id, delta, ...(transport ? { transport } : {}), ...(hostLeaseId ? { hostLeaseId } : {}), lastConfirmedAt: pollIso }
          : { ...waiting.remoteRun, lastPollErrorAt: pollIso, lastPollError: why.slice(0, 160) };
      } else if (silent && waiting.remoteRun) {
        // While HQ itself is cut off, no answer says nothing about the server.
        const { silent: before, ...run } = waiting.remoteRun;
        waiting.remoteRun = hqNetworkDegraded(stateRoot) ? run : { ...run, silent: { sinceMs: before?.sinceMs ?? nowMs(), looks: (before?.looks ?? 0) + 1 } };
        waiting.remoteRun = { ...waiting.remoteRun, lastPollErrorAt: pollIso, lastPollError: why.slice(0, 160) };
      }
      store.write(waiting);
      store.event({ ev: 'remote-pending', key, attempt: job.attempt, id: cur.remoteRun?.id, why, ...(confirmed ? { confirmed: true } : {}) });
      return waiting;
    });
  }
  if ('superseded' in out) return finish(store, key, job.attempt, { rc: null }, nowMs(), () => null);
  if ('legacyInput' in out) {
    const { installedBuildSha } = require('../../fed-observe/sources-live.js') as typeof import('../../fed-observe/sources-live.js');
    const root = repoRoot();
    const build = installedBuildSha(root);
    if (!build || !SHA40.test(build)) {
      requeueBusy(store, key, job.attempt, 'PR facts token migration is waiting for the installed build', nowMs());
      return store.read(key);
    }
    // The old build can still require the old token. Pair the replacement with the installed worker and its rules.
    const params = { ...job.params, ...prFactsJobParams({ ...out.legacyInput, build, policyHash: prFactsPolicyHash(root) }) };
    const now = nowMs();
    const replacement = store.withLock(key, () => {
      const cur = store.read(key);
      if (!cur || cur.status !== 'running' || cur.attempt !== job.attempt) return cur;
      const { job: next } = submit(store, kinds, { kind: job.kind, by: job.by, params }, now);
      const at = new Date(now).toISOString();
      const superseded = { ...cur, status: 'cancelled' as const, updatedAt: at, endedAt: at };
      store.write(superseded);
      store.event({ ev: 'cancelled', key, why: 'pr-facts-token-superseded', replacementKey: next.key });
      return superseded;
    });
    ringDone(stateRoot, job.by);
    return replacement;
  }
  if ('envelope' in out) {
    const { envelope } = out;
    const done = finish(store, key, job.attempt, { rc: 0 }, nowMs(), () => {
      if (envelope.factsToken) return store.withLock('sign-cache', () => {
        const { liveFactsSources } = require('../pr-facts/live-sources.js') as typeof import('../pr-facts/live-sources.js');
        const p = liveFactsSources(stateRoot, job.params.version!);
        const published = publishFleetFacts(p.cache, p.sources, envelope);
        store.event({ ev: 'facts-publication', key, pr: envelope.pr, published });
        if (!published) return null; // terminal cancellation; the next butler tick asks for the current generation
        return p.cache.path() ?? join(butlerHome(stateRoot), 'sign-cache.json');
      });
      return writeEnvelope(butlerHome(stateRoot), envelope);
    });
    ringDone(stateRoot, job.by);
    return done;
  }
  if ('busy' in out) { requeueBusy(store, key, job.attempt, out.busy, nowMs(), job.kind === 'pr-repair' ? repairWait(job, stateRoot, out.busy) ?? null : undefined); return store.read(key); }
  // A missing installed worker with no receipt is infrastructure loss. Never expose a transient
  // failed job to the land tick (it would release the reservation), or replay a measured refusal.
  if ((job.kind === 'land-run' || job.kind === 'land-finisher') && out.failed && out.why === 'infra version-swap') {
    const why = out.why;
    const infraAttempts = (job.infraAttempts ?? 0) + 1;
    if (infraAttempts <= (kinds.desk.infraRequeueMax ?? 0)) {
      return store.withLock(key, () => {
        const cur = store.read(key);
        if (!cur || cur.status !== 'running' || cur.attempt !== job.attempt) return cur;
        const { host: _h, runner: _r, startedAt: _s, slot: _slot, ...rest } = cur;
        const at = new Date(nowMs()).toISOString();
        const next: Job = { ...rest, status: 'queued', attempt: cur.attempt + 1, infraAttempts, queuedAt: at, updatedAt: at };
        store.write(next);
        store.event({ ev: 'requeued', key, kind: cur.kind, attempt: next.attempt, why });
        return next;
      });
    }
  }
  const { receipt, ...result } = out;
  const done = finish(store, key, job.attempt, result, nowMs(), result.receiptPath || result.failed ? undefined : () => {
    for (const commit of publish) commit();
    const path = receiptPathOf(stateRoot, key);
    writeReceipt(path, { kind: job.kind, key, attempt: job.attempt, params: job.params, host: job.host, rc: result.rc, outTail: result.outTail ?? '', ...receipt });
    // RED-RUNS-TWICE: a test that was red and then passed on the same tree goes on the list of unsteady tests.
    if (job.kind === 'cheap-check') reportTests(stateRoot, 'unsteady', new Date(), (receipt as { unsteady?: unknown } | undefined)?.unsteady, undefined, undefined, job.host ?? '');
    // MERGED-FILES-PARSE: a file main cannot parse is a red of main, said with the PR that brought it, and it gets a repair goal.
    if (job.kind === 'cheap-check' && job.params.main) {
      const { HQ_REPO_DIR } = require('../../release-loop/green-triage.js') as typeof import('../../release-loop/green-triage.js');
      const { gitAt } = require('../../git-fs/smart-run.js') as typeof import('../../git-fs/smart-run.js');
      reportBrokenMain(stateRoot, gitAt(HQ_REPO_DIR), job.params.main, receipt);
    }
    if (job.kind === 'cheap-check') noteWideCheck(store, stateRoot, job, receipt, nowMs());
    return path;
  });
  if (job.kind === 'cheap-check' && done?.status === 'done') try { noteCopies(store, stateRoot, job, receipt, nowMs()); }
  catch (error) { debug.log('gate-desk', 'copies-follow-up-unwritten', { key, error: String(error) }); }   // advisory: the answer of the check stands, its receipt names them
  if (job.kind === 'cheap-check' && done?.status === 'done') {
    try {
      coverageRepair(job, receipt, goal => {
        const { liveRepairConductorFleet } = require('../elan-implement/live.js') as typeof import('../elan-implement/live.js');
        return liveRepairConductorFleet(stateRoot).enqueue({ goal, owner: 'changed-lines-tested', target: 'conductor' });
      });
    } catch { /* advisory: a repair routing failure cannot hold a landing */ }
  }
  if (job.kind === 'wide-check' && done?.status === 'done') {
    try {
      const { consumeWideCheckJobResult, liveWideCheckPorts } = require('./wide-check.js') as typeof import('./wide-check.js');
      const { HQ_REPO_DIR } = require('../../release-loop/green-triage.js') as typeof import('../../release-loop/green-triage.js');
      void Promise.resolve(consumeWideCheckJobResult({
        stateRoot,
        store,
        job: done,
        receipt,
        now: nowMs(),
        ports: liveWideCheckPorts(stateRoot, HQ_REPO_DIR),
      })).catch(e => store.event({ ev: 'wide-check-consume-failed', key, why: String(e).slice(0, 200) }));
    } catch (e) { store.event({ ev: 'wide-check-consume-failed', key, why: String(e).slice(0, 200) }); }
  }
  if (collected && done?.remoteRun?.id === collected.id && (done.status === 'done' || done.status === 'failed')) {
    if (!markCollected(collected)) store.event({ ev: 'remote-ack-lost', key, id: collected.id });
  }
  if (job.kind === 'pregate-light' && done?.status === 'done') {
    try {
      if (opts.onPregateLightDone) opts.onPregateLightDone(done, stateRoot, nowMs());
      else if (existsSync(join(stateRoot, 'land-graph', 'ledger.jsonl'))) {
        (require('../../cli/land-graph-cli.js') as typeof import('../../cli/land-graph-cli.js'))
          .redecideLandPrSync(stateRoot, Number(job.params.pr), job.params.head ?? '', 'gate-desk-pregate-light', nowMs());
      }
    } catch { /* fail-open: the next land tick still picks up the replacement receipt */ }
  }
  ringDone(stateRoot, job.by);
  return done;
}

/** WORKSPACE-BY-NEED: one temp folder for this run (kind `workspace: scratch`) — TMPDIR ⊕ ELANOUS_SCRATCH_ROOT point at it for the
 *  executor's children, and close() puts them back and removes it. A folder that cannot be made is never a stop: the run keeps the
 *  inherited TMPDIR and the desk ledger gets a `scratch-failed` event with the reason. `eln job run` is a one-job process. */
export function openJobScratch(store: { event(e: Record<string, unknown>): void }, key: string, opts: { hqRoot?: string; homeDir?: string } = {}): { readonly path: string | null; close(): void } {
  let path: string | null = null;
  try { path = makeJobScratch(key, opts); } catch (e) { store.event({ ev: 'scratch-failed', key, why: (e instanceof Error ? e.message : String(e)).slice(0, 300) }); }
  if (!path) return { path: null, close: () => {} };
  const prev = { TMPDIR: process.env.TMPDIR, ELANOUS_SCRATCH_ROOT: process.env.ELANOUS_SCRATCH_ROOT };
  process.env.TMPDIR = path; process.env.ELANOUS_SCRATCH_ROOT = path;
  const made = path;
  return {
    path: made,
    close: () => {
      for (const [k, v] of Object.entries(prev)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
      try { removeJobScratch(made, opts); } catch (e) { store.event({ ev: 'scratch-left', key, path: made, why: (e instanceof Error ? e.message : String(e)).slice(0, 300) }); }
    },
  };
}

// ── GATE-DESK 2b: the scale contract (desk tick ⊕ guardian pulse) ──────────────────────────────────────────────────────────
export const capacityLedgerPath = (stateRoot: string): string => join(deskRoot(stateRoot), 'capacity.jsonl');
export const loadCapacityPolicy = (path = jobKindsPath()): CapacityPolicy => parseCapacityPolicy(readFileSync(path, 'utf8'));
export function readCapRows(path: string): CapRow[] { try { return parseCapLedger(readFileSync(path, 'utf8')); } catch { return []; } }
const reportedCapLines = new Map<string, Set<string>>();
function reportBadCapLine(store: DeskStore | undefined, ledgerPath: string, line: number, why: string): void {
  if (!store) return;
  let seen = reportedCapLines.get(ledgerPath);
  if (!seen) reportedCapLines.set(ledgerPath, seen = new Set());
  const tag = `${line}:${why}`;
  if (seen.has(tag)) return;
  seen.add(tag);
  store.event({ ev: 'capacity-line-unreadable', path: ledgerPath, line, why });
}
/** Dispatch must distinguish an absent optional ledger from an unreadable or damaged one,
 *  and skip individual damaged lines/rows when at least one room row for the lane is readable. */
function readSeatCapRows(path: string, lane: string, onBadLine?: (info: { line: number; why: string }) => void): CapRow[] {
  let text: string;
  try { text = readFileSync(path, 'utf8'); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') { reportedCapLines.delete(path); return []; } throw error; }
  const out: CapRow[] = [];
  let bad = 0;
  let roomRowsForLane = 0;
  const badTags = new Set<string>();
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]!;
    if (!raw.trim()) continue;
    let parsed: CapRow;
    try {
      const r = JSON.parse(raw) as CapRow;
      if (!r || r.v !== 1 || typeof r.type !== 'string' || typeof r.at !== 'string') throw new Error('capacity ledger unread');
      parsed = r;
    } catch (error) {
      bad++;
      const why = (error instanceof Error ? error.message : String(error)).slice(0, 200);
      badTags.add(`${i + 1}:${why}`);
      onBadLine?.({ line: i + 1, why });
      continue;
    }
    if (parsed.type === 'room') {
      if (!parsed.lanes || typeof parsed.lanes !== 'object' || Array.isArray(parsed.lanes)) {
        bad++;
        badTags.add(`${i + 1}:capacity room unread`);
        onBadLine?.({ line: i + 1, why: 'capacity room unread' });
        continue;
      }
      const entries = (parsed.lanes as Record<string, unknown>)[lane];
      if (entries !== undefined) {
        const valid = Array.isArray(entries) && entries.every((entry) =>
          !!entry && typeof entry === 'object' && !Array.isArray(entry) &&
          typeof (entry as { host?: unknown }).host === 'string' && ((entry as { host: string }).host).trim().length > 0 &&
          Number.isSafeInteger((entry as { slots?: unknown }).slots) && (entry as { slots: number }).slots >= 0 &&
          Number.isSafeInteger((entry as { freeSlots?: unknown }).freeSlots) && (entry as { freeSlots: number }).freeSlots >= 0 &&
          (entry as { freeSlots: number }).freeSlots <= (entry as { slots: number }).slots);
        if (!valid) {
          bad++;
          badTags.add(`${i + 1}:capacity seat unread`);
          onBadLine?.({ line: i + 1, why: 'capacity seat unread' });
          continue;
        }
      }
      roomRowsForLane++;
    }
    out.push(parsed);
  }
  const seen = reportedCapLines.get(path);
  if (seen) for (const tag of seen) if (!badTags.has(tag)) seen.delete(tag);
  if (bad > 0 && roomRowsForLane === 0) throw new Error('capacity ledger unread');
  return out;
}
function appendCapRows(stateRoot: string, rows: readonly CapRow[]): void {
  if (!rows.length) return;
  mkdirSync(deskRoot(stateRoot), { recursive: true });
  appendFileSync(capacityLedgerPath(stateRoot), rows.map((r) => `${JSON.stringify(r)}\n`).join(''));
}
const atomicJson = (path: string, v: unknown) => { mkdirSync(dirname(path), { recursive: true }); const tmp = `${path}.${process.pid}.tmp`; writeFileSync(tmp, JSON.stringify(v)); renameSync(tmp, path); };

export interface ScaleTickReport { readonly at: string; readonly lanes: ScalePlan['lanes']; readonly requested: Array<{ id: string; kind: string; lane: string; slots: number }>; readonly pending: number; readonly budget: { limitSec: number; usedSec: number; phasesSec?: Readonly<Partial<Record<ScaleTickPhase, number>>> } }
/** GATE-DESK-TICK-SUBTHREAD-TIMEOUT: the tick's own steps, timed into last-scale.json (`budget.phasesSec`) — the next over-budget tick
 *  names its slow step instead of «sub-thread timed out». */
export type ScaleTickPhase = 'jobs' | 'room' | 'plan';
/**
 * GATE-DESK-TICK-SUBTHREAD-TIMEOUT r1: the tick writes `<desk>/tick-progress.json` on every step entry and exit — a tick the 120 s
 * watchdog kills (SIGKILL · nothing after it runs) still leaves the step it was in and when it entered it. The next tick (and
 * `eln job capacity`) reads it: an unfinished record whose process is gone is an abandoned tick → one `tick-diag.jsonl` row.
 */
export interface TickProgress {
  readonly v: 1; readonly pid: number; readonly host: string; readonly startedAt: string;
  readonly phase: ScaleTickPhase | 'done' | 'failed'; readonly phaseStartedAt: string;
  readonly phasesSec: Partial<Record<ScaleTickPhase, number>>; readonly error?: string; readonly failedIn?: ScaleTickPhase;
}
export interface TickDiagRow {
  readonly at: string; readonly kind: 'tick-abandoned' | 'tick-failed'; readonly startedAt: string; readonly phase: ScaleTickPhase;
  /** seconds from entering the step to the moment this row was written (a killed tick: an upper bound · its kill time is unknown) */
  readonly phaseSec: number; readonly tickSec: number; readonly phasesSec: Partial<Record<ScaleTickPhase, number>>; readonly pid: number; readonly error?: string;
}
export const tickProgressPath = (stateRoot: string): string => join(deskRoot(stateRoot), 'tick-progress.json');
export const tickDiagPath = (stateRoot: string): string => join(deskRoot(stateRoot), 'tick-diag.jsonl');
export function readTickProgress(stateRoot: string): TickProgress | null {
  try { return JSON.parse(readFileSync(tickProgressPath(stateRoot), 'utf8')) as TickProgress; } catch { return null; }
}
const secBetween = (fromIso: string, toMs: number): number => Math.max(0, Math.round((toMs - Date.parse(fromIso)) / 100) / 10); // not-policy: ms → 0.1 s
/** Pure: where a progress record stands now — null = done (or none) · running = its process is alive · abandoned = its process is gone
 *  mid-step (killed) · failed = it threw (the record says so). `alive(pid, host)` decides liveness. */
export function tickProgressState(p: TickProgress | null, nowMs: number, alive: (pid: number, host: string) => boolean):
  { state: 'running' | 'abandoned' | 'failed'; phase: ScaleTickPhase; phaseSec: number; tickSec: number } | null {
  if (!p || p.phase === 'done') return null;
  const phase = p.phase === 'failed' ? p.failedIn ?? 'jobs' : p.phase;
  const state = p.phase === 'failed' ? 'failed' : alive(p.pid, p.host) ? 'running' : 'abandoned';
  return { state, phase, phaseSec: secBetween(p.phaseStartedAt, nowMs), tickSec: secBetween(p.startedAt, nowMs) };
}
/** Pure: the diagnostic row for a progress record that did not finish (null = finished · still running · not a desk record). */
export function tickDiagRow(p: TickProgress | null, nowMs: number, alive: (pid: number, host: string) => boolean): TickDiagRow | null {
  const st = tickProgressState(p, nowMs, alive);
  if (!p || !st || st.state === 'running') return null;
  return { at: new Date(nowMs).toISOString(), kind: st.state === 'failed' ? 'tick-failed' : 'tick-abandoned', startedAt: p.startedAt, phase: st.phase,
    phaseSec: st.phaseSec, tickSec: st.tickSec, phasesSec: p.phasesSec, pid: p.pid, ...(p.error ? { error: p.error } : {}) };
}
const pidAliveHere = (pid: number, host: string): boolean => {
  if (host !== hostname()) return true; // another host's run: never judged dead from here
  try { process.kill(pid, 0); return true; } catch { return false; }
};
/** One-line note for an unfinished tick (`eln job capacity`) · '' = nothing unfinished. */
export function tickProgressNote(p: TickProgress | null, nowMs: number, alive: (pid: number, host: string) => boolean = pidAliveHere): string {
  const st = tickProgressState(p, nowMs, alive);
  if (!st) return '';
  const word = st.state === 'running' ? '틱 진행 중' : st.state === 'failed' ? '마지막 틱 실패' : '마지막 틱 끊김';
  return `${word}: ${st.phase} 단계 (단계 진입 후 ${st.phaseSec}s · 틱 시작 후 ${st.tickSec}s${p?.error ? ` · ${p.error.slice(0, 120)}` : ''})`; // not-policy: display truncation
}

/**
 * GATE-DESK-TICK-SUBTHREAD-TIMEOUT · GATE-DESK-CAPACITY-LINE-STALE (12-18: «room 1» stood for 30+ min while 13 pregates ran — the
 * line carried no age, so a dead tick read as the present). Pure: the `eln job capacity` desk line — the tick time, its age in
 * minutes and the tick's step timings, then the lanes. A null `last` = no tick yet.
 */
export function deskCapacityLine(last: Pick<ScaleTickReport, 'at' | 'lanes'> & { budget?: Partial<ScaleTickReport['budget']> } | null, nowMs: number, progressNote = ''): string {
  if (!last) return progressNote ? `desk: no tick yet · ${progressNote}` : 'desk: no tick yet';
  const atMs = Date.parse(last.at);
  const age = Number.isFinite(atMs) ? `${Math.max(0, Math.round((nowMs - atMs) / 60_000))}분 전` : '시각 불명'; // not-policy: ms → min
  const b = last.budget;
  const tick = b && typeof b.usedSec === 'number' ? ` · 틱 ${b.usedSec}s/${b.limitSec ?? '-'}s${b.phasesSec ? ` (${Object.entries(b.phasesSec).map(([k, v]) => `${k} ${v}s`).join(' · ')})` : ''}` : '';
  return `desk ${last.at} (${age}${tick})${progressNote ? ` · ${progressNote}` : ''}: ${last.lanes.map((l) => `${l.lane} 줄 ${l.queued}${l.heldWaiting ? ` (+ 보류 ${l.heldWaiting})` : ''}${l.backgroundWaiting ? ` (+ 뒷일 ${l.backgroundWaiting})` : ''} · room ${l.room} · 실행 ${l.running} · 임대 ${l.held} · need ${l.needSlots} · room-0 ${['lease-held', 'overloaded', 'stale facts'].map(c => `${c}=${l.roomZero?.[c] ?? 0}`).join(',')} → ${l.action}`).join(' | ')}`;
}
/** The gate-desk loop agent's main tick (node kind gate-desk.scale): demand → request rows only — never a lease, never a run. */
export function liveScaleTick(stateRoot: string, o: { nowMs?: number; tickBudgetSec?: number; scaleSlotsMax?: number } = {},
  boundary?: { room(lane: string): readonly RoomHost[]; laneCap(lane: string): number | null; roomZero?(lane: string, kind?: JobKind): Record<string, number>; closedTo?(lane: string, kind: Pick<JobKind, 'requiredHostTag' | 'excludedHostTag'>): Record<string, number> }): ScaleTickReport {
  const t0 = Date.now(); const now = o.nowMs ?? t0;
  // r1: an earlier tick that never finished (killed at the watchdog · threw) → one diagnostic row naming its step, before this tick
  // overwrites the progress record
  try {
    const row = tickDiagRow(readTickProgress(stateRoot), t0, pidAliveHere);
    if (row) { mkdirSync(deskRoot(stateRoot), { recursive: true }); appendFileSync(tickDiagPath(stateRoot), `${JSON.stringify(row)}\n`); }
  } catch { /* the diagnostic is a side channel — the tick goes on */ }
  const phasesSec: Partial<Record<ScaleTickPhase, number>> = {};
  const startedAt = new Date(t0).toISOString();
  let mark = t0;
  let current: ScaleTickPhase = 'jobs';
  const progress = (phase: TickProgress['phase'], error?: string) => {
    try { atomicJson(tickProgressPath(stateRoot), { v: 1, pid: process.pid, host: hostname(), startedAt, phase, phaseStartedAt: new Date(mark).toISOString(), phasesSec, ...(error ? { error, failedIn: current } : {}) } satisfies TickProgress); }
    catch { /* progress is observation only */ }
  };
  const enter = (phase: ScaleTickPhase) => { current = phase; progress(phase); };
  const lap = (phase: ScaleTickPhase, next: ScaleTickPhase | 'done') => {
    const at = Date.now(); phasesSec[phase] = Math.round((at - mark) / 100) / 10; mark = at; // not-policy: ms → 0.1 s
    if (next === 'done') progress('done'); else enter(next);
  };
  enter('jobs');
  try {
  // same kinds as dispatch (the phase may change a kind's slots / lane) — else the «one room» drifts apart again
  const phase = liveDeskPhase(stateRoot, now);
  const kinds = phase.kinds(loadJobKinds()); const policy = loadCapacityPolicy();
  // same running set as dispatch after its reap: a running job whose runner on this host is gone holds no slot
  const runnerHost = hostname();
  const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
  const jobs = liveDeskStore(stateRoot).list().filter((j) => !(j.status === 'running' && !j.remoteRun && j.runner?.host === runnerHost && j.runner.pid !== null && !alive(j.runner.pid)));
  const rows = readCapRows(capacityLedgerPath(stateRoot));
  lap('jobs', 'room');
  const lanes = [...new Set([...kinds.kinds.values()].filter((k) => k.room !== 'requester').map((k) => k.lane))];
  const room: Record<string, number> = {}; const hostRoom: Record<string, number> = {}; const capRoom: Record<string, number | null> = {};
  const capacity = boundary ?? liveDispatchRoom(stateRoot, now);
  const roomZero: Record<string, Record<string, number>> = {};
  const kindRoomZero: Record<string, Record<string, number>> = {};
  const kindHostRoom: Record<string, number> = {};
  const kindZero: Record<string, Record<string, number>> = {};
  const kindHostFree: Record<string, Record<string, number>> = {};
  const laneHostFree: Record<string, Record<string, number>> = {}; // DESK-ROOM-AVOID-HONEST: per-host room so avoided hosts are not room
  const running = jobs.filter((j) => j.status === 'running');
  for (const lane of lanes) {
    const hosts = capacity.room(lane).map((h) => ({ ...h, tags: h.tags && [...h.tags] }));
    roomZero[lane] = capacity.roomZero?.(lane) ?? {};
    const r = dispatchLaneRoom(lane, hosts, running, kinds, capacity.laneCap(lane));
    for (const kind of kinds.kinds.values()) {
      if (kind.lane !== lane || kind.room !== 'lane' || !kind.wired || (!kind.requiredHostTag && !kind.excludedHostTag)) continue;
      kindHostFree[kind.id] = {};
      const zero = capacity.closedTo?.(lane, kind);
      if (zero) kindZero[kind.id] = zero;
      kindRoomZero[kind.id] = capacity.roomZero?.(lane, kind) ?? {};
      kindHostRoom[kind.id] = hosts.reduce((sum, h) => {
        const free = r.free.get(h.host) ?? 0;
        if (free >= kind.slots && matchesHostTags(kind, h.tags)) kindHostFree[kind.id]![h.host] = free;
        else if (zero && matchesHostTags(kind, h.tags)) zero['no free slot'] = (zero['no free slot'] ?? 0) + 1;
        return sum + (kindHostFree[kind.id]![h.host] ?? 0);
      }, 0);
    }
    room[lane] = r.total;
    hostRoom[lane] = [...r.free.values()].reduce((a, b) => a + b, 0);
    capRoom[lane] = r.budget ?? null;
    laneHostFree[lane] = Object.fromEntries(r.free);
  }
  lap('room', 'plan');
  const statePath = join(deskRoot(stateRoot), 'scale-state.json');
  let state: ScaleState = { lanes: {} };
  try { state = JSON.parse(readFileSync(statePath, 'utf8')) as ScaleState; } catch { /* first tick */ }
  const plan = planScale({ scaleSlotsMax: o.scaleSlotsMax ?? phase.scaleSlotsMax, jobs, kinds, policy, room, roomZero, kindRoomZero, hostRoom, kindHostRoom, kindZero, kindHostFree, capRoom, laneHostFree, rows, state, nowMs: now, held: liveHeldPrs(stateRoot) });
  appendCapRows(stateRoot, plan.requests);
  atomicJson(statePath, plan.state);
  // RECEIPTS-KEEP-A-SERVER: what each server of the lane runs and can still take. The split of the moved check servers reads it.
  const checksByHost = (lane: string) => {
    const out: Record<string, { running: number; free: number }> = Object.fromEntries(Object.entries(laneHostFree[lane] ?? {}).map(([h, free]) => [h, { running: 0, free }]));
    for (const j of running) if (j.host && kinds.kinds.get(j.kind)?.lane === lane) (out[j.host] ??= { running: 0, free: 0 }).running += 1;
    return out;
  };
  const comparing = jobs.filter((j) => j.status === 'queued' && handCompare(j)).length; // they start one at a time: the split must not keep a server for each
  const report: ScaleTickReport = { at: new Date(now).toISOString(), lanes: plan.lanes.map(l => l.jobKind ? l : { ...l, hosts: checksByHost(l.lane), ...(l.lane === 'cheap-check' ? { comparing } : {}) }), requested: plan.requests.map((r) => ({ id: r.id, kind: r.kind, lane: r.lane, slots: r.slots })),
    pending: unanswered([...rows, ...plan.requests]).filter((r) => Date.parse(r.expiresAt) > now).length, budget: { limitSec: o.tickBudgetSec ?? 0, usedSec: 0, phasesSec } };
  lap('plan', 'done');
  const done: ScaleTickReport = { ...report, budget: { ...report.budget, usedSec: Math.round((Date.now() - t0) / 100) / 10 } }; // not-policy: ms → 0.1 s
  atomicJson(join(deskRoot(stateRoot), 'last-scale.json'), done);
  return done;
  } catch (error) {
    // a thrown step: the record names it at once (a killed one is found by the next tick through its dead pid)
    phasesSec[current] = Math.round((Date.now() - mark) / 100) / 10; // not-policy: ms → 0.1 s
    progress('failed', String(error).slice(0, 300)); // not-policy: display truncation
    throw error;
  }
}

/**
 * GUARDIAN-SCALE-CANDIDATES-LEDGER (12-09 21:39–23:0x KST: the guardian refused «scale-up test-run +4 · 빈 후보 호스트 없음» every
 * 10 min for 80 min while pr-facts sat 135–140 queued — every refusal was a row nobody read). Pure: the lanes whose refused scale-ups
 * inside the window reached the count → one incident each (owner GUARDIAN · the incident ladder's deadline) — never silent.
 * 세 얼굴: 관측 = capacity.jsonl response rows / 판단 근거 = job-kinds.yaml capacity.refusal_incident / 수복과 인계 = the incident
 * ladder (GUARDIAN → its coordinator) · the key is per lane per KST day so a fresh refusal run the next day is a new case.
 */
export interface RefusalIncidentPolicy { readonly count: number; readonly windowMin: number }
export function parseRefusalIncidentPolicy(text: string): RefusalIncidentPolicy | null {
  const c = (parseYaml(text) as { capacity?: { refusal_incident?: { count?: unknown; window_min?: unknown } } } | null)?.capacity?.refusal_incident;
  const count = Number(c?.count); const windowMin = Number(c?.window_min);
  return Number.isFinite(count) && count >= 1 && Number.isFinite(windowMin) && windowMin > 0 ? { count: Math.max(2, Math.floor(count)), windowMin: Math.max(1, Math.floor(windowMin)) } : null;
}
export function refusalStreaks(rows: readonly CapRow[], nowMs: number, p: RefusalIncidentPolicy): Array<{ lane: string; key: string; refused: number; asked?: string; whys: string[] }> {
  const { capacityRefusalStreaks } = require('../capacity-door/live.js') as typeof import('../capacity-door/live.js');
  const day = new Date(nowMs + 9 * 3_600_000).toISOString().slice(0, 10); // KST day
  return capacityRefusalStreaks(rows, nowMs, p).map(s => ({ lane: s.lane,
    key: `gate-desk-scale-refused:${s.purpose}:${day}`, refused: s.refused, asked: s.asked?.slice(0, 200), whys: s.whys.map(w => w.slice(0, 120)) }));
}

export function activeRefusals(rows: readonly CapRow[], nowMs: number) {
  const rp = parseRefusalIncidentPolicy(readFileSync(jobKindsPath(), 'utf8'));
  if (!rp) throw new Error('Invalid capacity refusal policy');
  const door = require('../capacity-door/live.js') as typeof import('../capacity-door/live.js');
  return door.capacityRefusalStreaks(rows, nowMs, rp);
}

/** The guardian pulse's answer pass: every unanswered desk request → one response (signed plan · budget · flap cooldown · lease). */
export function raiseGuardianBudgetCard(
  stateRoot: string,
  key: string,
  detail: string,
  nowMs: number,
  postMail?: (from: string, key: string, to: string, body: string) => unknown,
): string {
  return (require('../op-phase/live.js') as typeof import('../op-phase/live.js'))
    .raiseCard(stateRoot, key, 'OP', 'GUARDIAN', detail, new Date(nowMs), postMail, 'OP');
}

export function recordCapacityDecision(stateRoot: string, input: CapacityInput, ports: CapacityPorts): CapacityDecision {
  const decision = decideCapacity(input, ports);
  const prev = latestRoom(input.rows);
  appendCapRows(stateRoot, decision.rows.filter(r => r.type !== 'room' || JSON.stringify(r.lanes) !== JSON.stringify(prev?.lanes ?? {})));
  return decision;
}

export function liveGuardianCapacity(stateRoot: string, nowMs = Date.now()): CapacityDecision | null {
  const rows = readCapRows(capacityLedgerPath(stateRoot));
  if (!rows.length) return null;
  const policy = loadCapacityPolicy();
  const burst = require('../../res-graphs/burst.js') as typeof import('../../res-graphs/burst.js');
  const spendKit = require('../../res-graphs/spend.js') as typeof import('../../res-graphs/spend.js');
  const route = require('../resource-facts/route.js') as typeof import('../resource-facts/route.js');
  const { seatStateRoot } = require('../../loop-agent/bodies/run-lifecycle-shared.js') as typeof import('../../loop-agent/bodies/run-lifecycle-shared.js');
  const root = burst.resRoot(seatStateRoot());
  const leases = burst.loadLeases(root);
  const lanes = [...new Set([...loadJobKinds().kinds.values()].map((k) => k.lane))];
  // GUARDIAN-FULL-ELAN: a host the guardian holds (flapping · a start that failed for a known reason) is no lease candidate
  const held = (() => { try { return (require('../res-organs/index.js') as typeof import('../res-organs/index.js')).activeHolds(root, nowMs); } catch { return new Map(); } })();
  // GUARDIAN-SCALE-CANDIDATES-LEDGER-1209 · HOST-SOURCE-ONE-LEDGER: candidates come from the ONE host door (host@1 rows of the world
  // ledger) — never the RES catalog's code list (DEFAULT_HOSTS · a sold host stayed there) ∩ resource-facts code seeds (12-09: the
  // intersection was one provider-absent VM → «빈 후보 0» for 80 min). The catalog is a price sheet behind the door, not membership.
  const hs = require('../host-source/index.js') as typeof import('../host-source/index.js');
  const hostRows = (() => { try { return hs.hostList(); } catch { return []; } })();
  const dropped = new Map<string, Record<string, number>>();
  const byHost = new Map<string, LeaseCandidate>();
  for (const l of lanes) {
    if (!route.isRoutePurpose(l)) continue;
    const r = hs.leaseCandidatesFor(hostRows, route.PURPOSE_ROLE[l], new Set(held.keys()));
    dropped.set(l, r.dropped);
    for (const h of r.candidates) byHost.set(h.id, { host: h.id, ratePerHourUsd: h.costPerHourUsd!, lanes: [...(byHost.get(h.id)?.lanes ?? []), l] });
  }
  const candidates: LeaseCandidate[] = unanswered(rows).some((r) => r.requiredHostTag || r.excludedHostTag)
    ? roomWithFacts([...byHost.keys()].map((host) => ({ host, free: 0 })), nowMs)
      .map(({ host, tags }) => ({ ...byHost.get(host)!, tags }))
    : [...byHost.values()];
  const catalog = candidates.map((c) => ({ host: c.host, ratePerHourUsd: c.ratePerHourUsd }));
  const ready = burst.loadReady(root);
  const failures = [...leases.filter((l) => l.state === 'failed').map((l) => ({ host: l.host, at: l.stoppedAt ?? l.startedAt ?? l.requestedAt })),
    ...Object.values(ready).filter((r) => r.state === 'failed').map((r) => ({ host: r.host, at: r.verifiedAt }))];
  const budget = spendKit.readResBudget(undefined, stateRoot);
  const month = spendKit.monthSpend(leases, new Date(nowMs), budget);
  let planCapSlots: number | null = null;
  try {
    const op = require('../op-phase/live.js') as typeof import('../op-phase/live.js');
    const opi = require('../op-phase/index.js') as typeof import('../op-phase/index.js');
    const { active, rows: prow } = op.liveActive(stateRoot, nowMs, { write: false });
    const plan = opi.signedResourcePlan(prow);
    const v = plan?.plans[active.phase]?.['GATE-DESK']?.scale_slots_max;
    planCapSlots = typeof v === 'number' ? v : null;
  } catch { planCapSlots = null; }
  const paidHostCounts = new Map(lanes.map((l) => [l, Object.values(dropped.get(l) ?? {}).reduce((a, b) => a + b, 0) + candidates.filter((c) => c.lanes.includes(l)).length]));
  const roles = new Map(lanes.filter(route.isRoutePurpose).map(l => [l, route.PURPOSE_ROLE[l]]));
  const rf = require('../resource-facts/index.js') as typeof import('../resource-facts/index.js');
  const readiness = require('../host-readiness/index.js') as typeof import('../host-readiness/index.js');
  const spots = unanswered(rows).some(r => r.kind === 'scale-up')
    ? { roles, hosts: rf.resourceFacts({ now: new Date(nowMs), fresh: true }).hosts, gate: readiness.liveReadinessGate(nowMs) }
    : undefined;
  const decision = recordCapacityDecision(stateRoot, { rows, policy, nowMs, candidates, paidHostCounts, spots, failures, planCapSlots,
    leases: leases.map((l) => ({ id: l.id, host: l.host, state: l.state, at: l.stoppedAt ?? l.startedAt ?? l.requestedAt, endsAt: l.endsAt ?? null })),
    spend: { estKrw: month.estKrw, capKrw: month.capKrw, usdKrw: month.usdKrw } }, {
    requestLease: (host, ttlMin, reason) => burst.requestLease(root, { host, ttlMin, reason, requester: 'GATE-DESK', ratePerHourUsd: catalog.find((h) => h.host === host)?.ratePerHourUsd ?? null }, new Date(nowMs)).id,
    releaseLease: (id) => { burst.markRequesterDone(root, id, new Date(nowMs)); },
    card: (key, detail) => raiseGuardianBudgetCard(stateRoot, key, detail, nowMs),
  });
  // the room row only when it changed (the pulse runs every minute)
  const prev = latestRoom(rows);
  const keep = decision.rows.filter((r) => r.type !== 'room' || JSON.stringify(r.lanes) !== JSON.stringify(prev?.lanes ?? {}));
  // ASK-ANSWERS-WHEN-READY: what is being made for the asks that got no lease, and by when
  try {
    const supply = require('../capacity-door/spot-supply.js') as typeof import('../capacity-door/spot-supply.js');
    appendCapRows(stateRoot, supply.supplyRows([...rows, ...keep], policy.slotsPerHost, supply.readSupplyInput(root, nowMs, supply.parseSupplyPolicy(readFileSync(jobKindsPath(), 'utf8')))));
  } catch (e) { (require('../../debug/log.js') as typeof import('../../debug/log.js')).debug.log('gate-desk.supply', 'unread', { why: String(e).slice(0, 200) }); }
  // repeated refusals → one incident to GUARDIAN (deduped by the incident kit on its key) — the spot fleet reads the same ask (deskAsk)
  try {
    const rp = parseRefusalIncidentPolicy(readFileSync(jobKindsPath(), 'utf8'));
    if (rp && decision.responses.some((r) => r.decision === 'refused')) {
      const op = require('../op-phase/live.js') as typeof import('../op-phase/live.js');
      for (const s of refusalStreaks([...rows, ...keep], nowMs, rp)) {
        op.raiseCard(stateRoot, s.key, 'GUARDIAN', 'GATE-DESK', `[작업대 · 증설 거부 반복] ${s.lane} 증설 요청 ${s.refused}회 거부(${rp.windowMin}분 안) — ${s.whys.join(' | ')}${s.asked ? ` · 요청 내용: ${s.asked}` : ''} · 확인: eln job capacity --json · 스팟 함대(guardian-spot-workers) deskAsk 거부 사유 · 원장 후보(eln world host ls)`, new Date(nowMs));
      }
    }
  } catch { /* the incident is a side channel — the answer rows are already written */ }
  return decision;
}

/**
 * PREGATE-DESK-KPI-CORE-PROOF: every receipt.json of PREGATE-GREEN ⊕ PREGATE-RED younger than `maxAgeMs` (file mtime). null = a lane dir
 * exists but cannot be listed, so nothing can be said (the row then reads null, never 0). A lane dir that is absent holds no receipt.
 * A receipt.json that does not parse still counts as a receipt (its core proof and ratchet are then unmeasured).
 */
export function readPregateKpiReceipts(seatState: string, nowMs: number, maxAgeMs: number): PregateKpiReceipt[] | null {
  const out: PregateKpiReceipt[] = [];
  for (const lane of ['PREGATE-GREEN', 'PREGATE-RED'] as const) {
    const root = pregateLaneDir(lane, seatState);
    let names: string[];
    try { names = readdirSync(root); } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') continue; return null; }
    for (const name of names) {
      const file = join(root, name, 'receipt.json');
      let atMs: number;
      try { atMs = statSync(file).mtimeMs; } catch { continue; }
      if (nowMs - atMs >= maxAgeMs) continue;
      let receipt: unknown = null;
      try { receipt = JSON.parse(readFileSync(file, 'utf8')); } catch { /* counted as an unparsed receipt */ }
      out.push({ atMs, receipt });
    }
  }
  return out;
}

/** The desk's pregate KPI row (job-kinds.yaml desk.pregate_kpi_windows_min) over the seat's receipts · fail-open to an all-null row. */
export function livePregateKpiRow(nowMs: number, kinds: JobKinds = loadJobKinds()): PregateKpiRow {
  const windows = kinds.desk.pregateKpiWindowsMin ?? [];
  let receipts: PregateKpiReceipt[] | null = null;
  try {
    const { seatStateRoot } = require('../../loop-agent/bodies/run-lifecycle-shared.js') as typeof import('../../loop-agent/bodies/run-lifecycle-shared.js');
    if (windows.length) receipts = readPregateKpiReceipts(seatStateRoot(), nowMs, Math.max(...windows) * 60_000); // not-policy: unit conversion
  } catch { receipts = null; }
  return pregateKpiRow(receipts, windows, nowMs);
}

export function loadRunnerGrace(): number {
  const raw = (parseYaml(readFileSync(jobKindsPath(), 'utf8')) as { desk: { cancel_grace_sec: number } }).desk.cancel_grace_sec;
  if (!Number.isFinite(raw)) throw new Error('desk.cancel_grace_sec must be finite');
  return Math.max(1, Math.min(30, raw));
}
