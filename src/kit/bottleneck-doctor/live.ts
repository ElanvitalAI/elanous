import { gitLandCount } from '../../fed-state/kpi.js';
import { sendRx } from './rx-order.js';
// Observation: source readings and prescription transitions. Decision: canonical targets, liaison and risk policies.
// Recovery: owner delivery, later remeasurement and a COS handoff when a stage stays red.
import { judgeStageKpi } from './judge-kpi.js';
export { judgeStageKpi };
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { stateDirSourceForChild } from '../../instance/state-dir-source.js';
import { acquireLockSync } from '../../storage/file-lock.js';
import { loadElanLedgerPolicy, rxRow, rxStatusOf } from '../elan-ledger/index.js';
import { CommitmentLedger } from '../../commitment/ledger.js';
import { appendOnce } from '../../msg/append-once.js';
import { openMsgStore } from '../../msg/msg-store.js';
import { liveCyclePorts, loadHomeostasisPolicy, msgStoreOf } from '../coord-homeostasis/live.js';
import { Database } from 'bun:sqlite';
import { listFires, triggerRegistryPath } from '../../loops/trigger-ledger-read.js';
import { loadIncidentPolicy, readIncidents } from '../incident/index.js';
import { fileDeskStore, JOB_KIND_ZERO_SUCCESS } from '../gate-desk/index.js';
import { fedStatePath, readFacts } from '../../fed-state/ledger.js';
import type { ScaleTickReport } from '../gate-desk/live.js';
import { readLaunchZero } from '../gate-desk/live.js';
import { isFreshFact } from '../pipeline-council/index.js';
import { deskRoot } from '../gate-desk/paths.js';
import { readTailRows } from '../pipeline-check/probes.js';
import { candidateRows, classOf, loadAuditPolicy, refusalRows, WINDOW_MS, type AuditPolicy, type RefusalRow } from '../landing-audit/index.js';
import { situationDir } from '../liaison/live.js';
import { readLatestSnapshot } from '../../fed-observe/fed-observe-cli.js';
import { observeIdleKpi } from '../../fed-state/idle-kpi-live.js';
import { readRefusals, readTpRows } from '../kpi-drop/live.js';
import { extractSource, getPath, type SourceResult } from '../risk-phase/index.js';
import { readSituationReviewQueueLive } from '../stage-ledger/review-live.js';
import { reviewWaitSplitOf } from '../review-loop/index.js';
import { previousStage } from '../stage-slots/index.js';
import { trainBundleKpi } from '../../land-graph/train/plan.js';
import { isRepairParkedNote, landTrainQueuePath, parseQueue } from '../../land-graph/train/queue.js';
import { parkedNow } from '../stage-capacity/causes.js';
import { stageSlotsSnapshotPath } from '../stage-slots/live.js';
import { MINUTE, organStallMetric, readyBinding, recovered, stageThroughputMetric, verification, type DoctorPolicy, type Facts, type Probe } from './index.js';
import { organTargetInForce } from '../op-phase/live.js';
import { acquireTickLock } from '../tick-lock/index.js';
import { doctorHome, type Episode, type Ports } from './cycle.js';
import { stageCapacityTick, systemLandsPerHourFromRows, tailSince } from '../stage-capacity/live.js';
import type { StageTable } from '../stage-capacity/index.js';

export const ADDRESS = 'BOTTLENECK-DOCTOR';

import { loadDoctor, type Config } from './live-policy.js';
export { loadDoctor, type Config } from './live-policy.js';
export { brain } from './live-brain.js';

function readJson<T>(path: string): T | null {
  try { return JSON.parse(readFileSync(path, 'utf8')) as T; } catch { return null; }
}

export function reviewHealth(waiting: number | null, gapMin: number | null, backoff: number | null, policy: DoctorPolicy): number | null {
  const gapMeasured = gapMin !== null && Number.isFinite(gapMin);
  const backoffMeasured = backoff !== null && Number.isFinite(backoff);
  if (!gapMeasured && !backoffMeasured) return null;
  if (backoffMeasured && backoff >= policy.review.backoff_sec) return 1;
  // A late tick only blocks throughput when the review loop has actionable work.
  if (!gapMeasured || gapMin <= policy.review.tick_gap_min) return 0;
  return waiting === null || !Number.isFinite(waiting) ? null : Number(waiting > policy.review.waiting_max);
}

const unmeasuredTestRun = { test_run_queued: null, test_run_running: null,
  test_run_oldest_wait: null, test_run_queued_not_running: null };

function testRunFacts(root: string, now: number, maxAgeMin: number, scale: ScaleTickReport | null) {
  const lane = 'test-run';
  const fresh = (at: unknown) => isFreshFact(at, now, maxAgeMin);
  const row = scale && fresh(scale.at) ? scale.lanes.find(item => item.lane === lane) : undefined;
  if (!row) return unmeasuredTestRun;
  const measured = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? value : null;
  const queued = measured(row.queued);
  const running = measured(row.running);
  const oldest = queued === 0 ? 0 : measured(row.oldestAgeMin);
  const zero = readLaunchZero(root)[lane];
  // Require a fresh dispatch streak as well as the capacity snapshot; queue age alone cannot prove zero execution.
  const stalledMin = oldest !== null && zero && fresh(zero.lastAt) && Date.parse(zero.since) <= Date.parse(zero.lastAt)
    ? Math.min(oldest, (Date.parse(zero.lastAt) - Date.parse(zero.since)) / MINUTE) : null;
  return {
    test_run_queued: queued, test_run_running: running,
    test_run_oldest_wait: oldest,
    test_run_queued_not_running: queued === null ? null : queued === 0 ? 0
      : running === null ? null : running > 0 ? 0 : stalledMin,
  };
}

function unansweredClaims(root: string, now: number, windowMin: number): number | null {
  const path = fedStatePath(root);
  if (!existsSync(path)) return null;
  const { facts } = readFacts({ path, since: new Date(now - windowMin * MINUTE), until: new Date(now + 1) });
  const latest = new Map<string, { ts: string; state: string }>();
  for (const row of facts) {
    if (!row.seat || row.type !== 'work' || (row.state !== 'empty' && row.state !== 'claimed' && row.state !== 'continue')) continue;
    if (row.ts >= (latest.get(row.seat)?.ts ?? '')) latest.set(row.seat, { ts: row.ts, state: row.state });
  }
  return [...latest.values()].filter(row => row.state === 'empty').length;
}

function reviewTiming(root: string, now: number) {
  const tick = readJson<{ at?: string }>(join(root, 'loop-agents', 'review-loop', 'last-tick.json'));
  let last = tick?.at;
  let backoff: number | null = null;
  const path = triggerRegistryPath(root);
  if (existsSync(path)) {
    const db = new Database(path, { readonly: true });
    try {
      const [fire] = listFires(db, 'review-loop-agent', 1);
      last ??= fire?.dispatchedAt ?? undefined;
      if (fire?.nextRetryAt && fire.checkAt) backoff = Math.max(0, (Date.parse(fire.nextRetryAt) - Date.parse(fire.checkAt)) / 1000);
    } finally { db.close(); }
  }
  return { gap: last ? (now - Date.parse(last)) / MINUTE : null, backoff };
}

/** pregate jobs queued at the gate desk now — the direct source when the situation file is stale (12-09: situation.json 5 h old). */
export function deskPregateWaiting(root: string): number | null {
  try {
    return fileDeskStore(deskRoot(root)).open().filter(job => job.kind === 'pregate-light' && job.status === 'queued').length;
  } catch { return null; }
}

/** Red that is not the car in the window (train classify «hold») ⊕ 1 when the latest main probe is red. Null = no train ledger. */
export function mainRedNotCar(root: string, now: number, policy: DoctorPolicy): number | null {
  const p = join(root, 'land-graph', 'train.jsonl');
  if (!existsSync(p) || !policy.main_red_window_min || !policy.train_tail_bytes) return null;
  const from = now - policy.main_red_window_min * MINUTE;
  const rows = readTailRows(p, policy.train_tail_bytes);
  const inWin = (r: Record<string, unknown>) => { const t = Date.parse(String(r.at ?? '')); return t >= from && t <= now; };
  const holds = rows.filter(r => r.event === 'train.classify' && r.choice === 'hold' && inWin(r)).length;
  const probe = rows.filter(r => r.event === 'train.main-probe').at(-1);
  return holds + (probe?.verdict === 'red' ? 1 : 0);
}

/** The cars the train can board now: the train's own queue file (`hq-lane.queue`) minus repair-lane parked lines · null = no file.
 *  Live replay 12-10: the stage-slots land `waiting` flaps to 0 on land-tick rows (13:11Z · 13:46Z…) while 20~35 cars waited, so the
 *  snapshot alone opened and closed the stall every few ticks — the queue file is the train's own truth (read-only, no lock). */
export function boardableQueue(root: string, env: NodeJS.ProcessEnv = process.env): number | null {
  let text: string;
  // only a missing file falls back (null) — a permission/I/O error throws: the caller reads it as unmeasured, never the flapping snapshot
  try { text = readFileSync(landTrainQueuePath(root, env), 'utf8'); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error; }
  let trainRows: Record<string, unknown>[] = [];
  try { trainRows = readTailRows(join(root, 'land-graph', 'train.jsonl'), 3_000_000); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  const parked = parkedNow(trainRows, []);
  return parseQueue(text).filter(line => {
    if (isRepairParkedNote(line.note)) return false;
    const p = parked.get(line.pr);
    if (!p) return true;
    const noteHead = /(?:^|\s)head=([0-9a-f]{12,40})(?=\s|$)/u.exec(line.note)?.[1];
    return !!noteHead && !!p.head && !p.head.startsWith(noteHead) && !noteHead.startsWith(p.head);
  }).length;
}

/** The land queue the stall reads: the train queue file · no file → the stage-slots snapshot · unreadable file → null (unmeasured). */
export function landQueueOf(root: string, snapshotQueue: unknown, env?: NodeJS.ProcessEnv): number | null {
  try { return boardableQueue(root, env) ?? (typeof snapshotQueue === 'number' && Number.isFinite(snapshotQueue) ? snapshotQueue : null); }
  catch { return null; }
}

/** BOTTLENECK-DOCTOR-TRAIN-STALL-INPUT: the land stage from the sources the train already writes — the train ledger tail (last
 *  `train.landed` age · GREEN intake per window · cars per landing train via trainBundleKpi) and the stage-slots land queue.
 *  `train_stall_min` = minutes since the last landed row while cars wait (queue > 0) · 0 when nothing waits · null when unmeasured.
 *  12-10 20:18~23:02 KST: landed 0 for 2 h+ · queue 42~54 · GREEN intake ~25/h — and the doctor, blind to all of it, said «supply». */
export function landStageFacts(root: string, now: number, policy: DoctorPolicy, queueDepth: number | null, landsPerHour: number | null) {
  const land = policy.land_stage;
  const empty = { train_since_landed_min: null, train_stall_min: null, land_queue_depth: queueDepth, cars_per_landing_train: null, green_receipts_per_hour: null, land_per_green_ratio: null, landed_per_hour: landsPerHour, system_lands_per_hour: null as number | null };
  const p = join(root, 'land-graph', 'train.jsonl');
  if (!land || !policy.train_tail_bytes || !existsSync(p)) return empty;
  const from = now - land.window_min * MINUTE;
  const tail = tailSince(p, policy.train_tail_bytes, from);
  const rows = tail?.rows ?? [];
  const atOf = (r: Record<string, unknown>) => Date.parse(String(r.at ?? ''));
  const lastLanded = rows.filter(r => r.event === 'train.landed' && atOf(r) <= now).map(atOf).filter(Number.isFinite).at(-1);
  // the tail is the ledger's newest bytes: no landed row in it = at least as old as its first row
  const firstAt = rows.map(atOf).find(Number.isFinite);
  const age = (at: number | undefined) => at === undefined ? null : Math.max(0, Math.round((now - at) / MINUTE));
  const stall = queueDepth === null ? null : queueDepth === 0 ? 0 : age(lastLanded ?? firstAt);
  const intake = new Set(rows.filter(r => r.event === 'train.green-intake' && atOf(r) >= from && atOf(r) <= now).map(r => String(r.pr)));
  const greens = Math.round(intake.size * 60 / land.window_min);
  const systemLands = systemLandsPerHourFromRows(rows, now, land.window_min, tail?.covers ?? false);
  return { train_since_landed_min: age(lastLanded), train_stall_min: stall, land_queue_depth: queueDepth, cars_per_landing_train: trainBundleKpi(rows.filter(r => atOf(r) <= now), from).carsPerLanding,
    green_receipts_per_hour: greens, land_per_green_ratio: landsPerHour === null || greens === 0 ? null : Math.round((landsPerHour / greens) * 100) / 100, landed_per_hour: landsPerHour, system_lands_per_hour: systemLands };
}

/** BOTTLENECK-DOCTOR-FRONT-RED-ORDER: distinct PRs the land door held for review in the landing audit's window — the audit's own row
 *  reader and classifier (op-landing-audit.yaml · class `review_hold.audit_class`) over the same two ledger tails, so the doctor and
 *  the audit count one thing. 12-13 15:20 KST: review-hold #1 at the land door (32 · 18 PRs) while review_tick_health (liveness) read 0
 *  and the doctor prescribed greens. Null = either land ledger missing (the train holds and the land-graph refusals are each half of
 *  the reading — a partial count is never a measured value) · no policy class · an unknown class throws (a named probe failure). */
export function reviewHeldPrs(root: string, now: number, policy: DoctorPolicy, audit: AuditPolicy = loadAuditPolicy()): number | null {
  return auditReviewHolds(root, now, policy, audit)?.size ?? null;
}

function auditReviewHolds(root: string, now: number, policy: DoctorPolicy, audit: AuditPolicy) {
  const cls = policy.review_hold?.audit_class;
  if (cls && !audit.classes.some(rule => rule.id === cls)) throw new Error(`review_hold.audit_class ${cls} is not an op-landing-audit class`);
  const trainPath = join(root, 'land-graph', 'train.jsonl');
  const ledgerPath = join(root, 'land-graph', 'ledger.jsonl');
  if (!cls || !existsSync(trainPath) || !existsSync(ledgerPath)) return null;
  const train = readTailRows(trainPath, audit.tail_bytes);
  const ledger = readTailRows(ledgerPath, audit.tail_bytes);

  // LANDING-AUDIT-CANDIDATES-ONLY: the same candidate filter as the audit (a draft · merged · single-PR-claimed PR is no review hold)
  return new Set(candidateRows(refusalRows(train, ledger, now - WINDOW_MS(audit), now + 1), train, ledger, audit).rows
    .flatMap(row => row.pr !== null && classOf(row, audit) === cls ? [row.pr] : []));
}

function reviewBlocks(root: string, now: number, policy: DoctorPolicy, audit: AuditPolicy = loadAuditPolicy()) {
  const held = auditReviewHolds(root, now, policy, audit);
  const trainPath = join(root, 'land-graph', 'train.jsonl');
  if (!existsSync(trainPath)) return { held: null, trainWaiting: null, parks: null };
  const waiting = new Set<number>();
  // BOTTLENECK-DOCTOR-PARK-INPUT: every car standing parked now (its newest park row · gone on landed · unpark · drop) — the why
  // distribution the land door actually refuses with (12-16: review core FAIL · Windows receipt waits), beside the ledger refusals
  const parked = new Map<number, { at: number; head: string | null; why: string }>();
  // Standing holds can outlive both the refusal window and the audit's byte tail.
  const rows = readTailRows(trainPath, Infinity);
  for (const row of rows) {
    const at = Date.parse(String(row.at ?? ''));
    if (!Number.isFinite(at) || at > now || typeof row.pr !== 'number') continue;
    if (row.event === 'train.parked' || row.event === 'train.park-renew') {
      if (String(row.why).startsWith('review hold (queued): review pending before boarding')) waiting.add(row.pr);
      else waiting.delete(row.pr);
      parked.set(row.pr, { at, head: typeof row.head === 'string' ? row.head : null, why: String(row.why ?? '') });
    }
    if (row.event === 'train.landed' || row.event === 'train.unpark' || row.event === 'train.unpark-drop' || row.event === 'train.queue-drop') {
      waiting.delete(row.pr); parked.delete(row.pr);
    }
  }
  // a train ledger silent past park_fresh_min (stopped for days) cannot tell live parks from zombies: parks are unmeasured (null) —
  // never counted, never closing a land-park-* case, never ranking a new cause
  const newest = trainNewest(rows, now);
  const silent = policy.park_fresh_min !== undefined && now - newest > policy.park_fresh_min * MINUTE;
  return { held: held?.size ?? null, trainWaiting: waiting.size,
    parks: silent ? null : parkClasses(freshParks(parked, now, policy.park_fresh_min), rows.filter(r => { const t = Date.parse(String(r.at ?? '')); return !Number.isFinite(t) || t <= now; }), audit) };
}

/** BOTTLENECK-DOCTOR-STALE-CAUSE-FU ②: the parks the train still renews — a park whose newest park/park-renew row is older than
 *  `freshMin` now is a car the train no longer serves (its PR closed or merged outside the train), not a live refusal. A ledger
 *  silent past `freshMin` makes the whole dist unmeasured instead (reviewBlocks) — a stopped train is not «no parks». */
export function freshParks<T extends { at: number }>(parked: ReadonlyMap<number, T>, anchor: number, freshMin: number | undefined): ReadonlyMap<number, T> {
  if (freshMin === undefined) return parked;
  return new Map([...parked].filter(([, park]) => anchor - park.at <= freshMin * MINUTE));
}

/** the train ledger's newest row time at or before `now` (no row = `now`) */
function trainNewest(rows: readonly Record<string, unknown>[], now: number): number {
  let newest = -Infinity;
  for (const row of rows) { const at = Date.parse(String(row.at ?? '')); if (Number.isFinite(at) && at <= now && at > newest) newest = at; }
  return Number.isFinite(newest) ? newest : now;
}

/** BOTTLENECK-DOCTOR-PARK-INPUT: standing parks → audit class → count (the audit's own classifier and candidate filter — the doctor and
 *  the landing audit name one thing). The `land.parks` dist of the risk snapshot (risk-phase.yaml `land-park-*` rows rank on it). */
export function parkClasses(parked: ReadonlyMap<number, { at: number; head: string | null; why: string }>, train: readonly Record<string, unknown>[],
  audit: AuditPolicy): Record<string, number> {
  const rows: RefusalRow[] = [...parked].map(([pr, p]) => ({ at: p.at, pr, head: p.head, source: 'train', cls: null, text: p.why, host: null, shardRed: false, ownerlessCard: false }));
  const counts: Record<string, number> = {};
  for (const row of candidateRows(rows, train, [], audit).rows) { const id = classOf(row, audit); counts[id] = (counts[id] ?? 0) + 1; }
  return counts;
}

function receiverTickAge(root: string, tick: string, now: number): number | null {
  try { return (now - statSync(join(root, 'loop-agents', tick)).mtimeMs) / MINUTE; }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

/** The live receiver of a prescription: the owner when its tick is fresh, else the stand-in (ELAN-DETOUR-BY-ROLE minimum). */
export function liveReceiver(root: string, owner: string, policy: DoctorPolicy, now: number): { to: string; detour: string | null } {
  const r = policy.receivers?.[owner];
  if (!r || !policy.stand_in) return { to: owner, detour: null };
  let age: number | null = null;
  try { age = receiverTickAge(root, r.tick, now); } catch { /* detour when the source cannot be read */ }
  return age !== null && age <= r.fresh_min ? { to: owner, detour: null }
    : { to: policy.stand_in, detour: `${owner} tick ${age === null ? 'missing' : `${Math.round(age)} min old`} > ${r.fresh_min} min` };
}

/** REVIEW-WAIT-COUNT-MISMATCH ③: the review waiting the doctor judges = the review loop's own supply (its fresh wait split —
 *  current heads of live PRs it can review), the same number stage-slots reads · no fresh split → the review ledger's count. A
 *  `requested` ledger row on a closed/landed/superseded head, or a head the loop holds (capped · over-cap), is not review supply. */
export function reviewWaitingOf(root: string, now: number, ledgerWaiting: number | null, maxAgeMin: number): number | null {
  const split = reviewWaitSplitOf(readJson(join(root, 'loop-agents', 'review-loop', 'review-loop.json')), now, maxAgeMin);
  return split ? split.supply : ledgerWaiting;
}

/** The incident is the input of record. Re-reading it avoids a second delivery or a stale copy after recovery. */
function deskZeroSuccessInput(stateRoot: string) {
  const { policy } = loadIncidentPolicy();
  if (!policy) throw new Error('incident policy unavailable');
  return readIncidents({ stateRoot, policy }).filter(row => row.state !== 'resolved' && row.key.startsWith(`${JOB_KIND_ZERO_SUCCESS}:`));
}

interface FollowUp {
  episode: string;
  value: number;
  misses: number;
  after: number;
  at: number;
}

/** Update from the previous completed prescription and today's reading under the cycle's state lock. */
function prescriptionFollowUps(root: string, facts: Facts, policy: DoctorPolicy): Facts['ineffective'] {
  const selection = policy.selection;
  if (!selection) return undefined;
  const home = doctorHome(root);
  const path = join(home, 'state.json');
  if (!existsSync(path)) return undefined;
  const lock = acquireTickLock(home);
  if (lock.held) throw new Error('Doctor state is locked by another tick');
  try {
    const state = JSON.parse(readFileSync(path, 'utf8')) as { episodes: Episode[]; followUps?: Record<string, FollowUp> };
    const previous = readTailRows(join(home, 'observations.jsonl'), selection.observation_tail_bytes).at(-1);
    if (!previous || typeof previous.at !== 'string') return undefined;
    const priorAt = Date.parse(previous.at);
    if (!Number.isFinite(priorAt) || priorAt >= facts.at) return undefined;
    const priorMetrics = previous.metrics as Facts['metrics'] | undefined;
    const selected = previous.outcome === 'prescribed' || previous.outcome === 'ongoing' ? previous.cause : null;
    const next: Record<string, FollowUp> = {};
    const ineffective: Record<string, number> = {};
    for (const stored of state.episodes) {
      const episode = { ...stored, ...verification(stored, policy, facts) };
      const metric = episode.metric;
      if (episode.state === 'verified' || recovered(episode, facts)) continue;
      const past = state.followUps?.[metric];
      const value = facts.metrics[metric];
      const prior = priorMetrics?.[metric];
      const wasExhausted = past?.episode === episode.id && past.misses >= selection.no_improvement_after;
      if (value == null || !Number.isFinite(value)) {
        if (wasExhausted) next[metric] = past;
        continue;
      }
      if (past?.episode === episode.id && (past.at >= facts.at || past.after === priorAt)) {
        next[metric] = past;
      } else if (wasExhausted) {
        const improved = episode.below ? value > past.value : value < past.value;
        if (!improved) next[metric] = { ...past, value, after: priorAt, at: facts.at };
      } else if (episode.cause_key === selected && prior != null && Number.isFinite(prior) && priorAt >= episode.opened
        && facts.at - priorAt <= policy.max_fact_age_min * MINUTE) {
        const improved = episode.below ? value > prior : value < prior;
        const consecutive = past?.episode === episode.id && past.after < priorAt ? past.misses : 0;
        next[metric] = { episode: episode.id, value, misses: improved ? 0 : consecutive + 1, after: priorAt, at: facts.at };
      }
      const misses = next[metric]?.misses ?? 0;
      if (misses >= selection.no_improvement_after) ineffective[metric] = misses;
    }
    if (Object.keys(next).length || state.followUps) {
      const tmp = `${path}.${process.pid}.tmp`;
      writeFileSync(tmp, JSON.stringify({ ...state, followUps: next }));
      renameSync(tmp, path);
    }
    return ineffective;
  } finally { lock.release(); }
}

type SlowProbe = 'idle' | 'job_kind_zero_success' | 'green_outside_queue';
type ProbeValue = {
  green_outside_queue: number;
  idle: Awaited<ReturnType<typeof observeIdleKpi>>;
  job_kind_zero_success: ReturnType<typeof deskZeroSuccessInput>;
};

/** Give synchronous ledger reads a process boundary so a timeout can interrupt them too. */
async function readSlowProbe<K extends SlowProbe>(name: K, root: string, now: number, signal: AbortSignal, env?: NodeJS.ProcessEnv): Promise<ProbeValue[K]> {
  // KILL, not TERM: an import of this file installs a TERM handler, so a child stuck in a synchronous open retries it and never ends
  // (12-22: nine such children on the HQ, about 29 h old). The probe only reads, so nothing is lost.
  const child = Bun.spawn([process.execPath, import.meta.path, name, root, String(now)], {
    killSignal: 'SIGKILL',
    env: { ...process.env, ...env, ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: stateDirSourceForChild(root) }, stdout: 'pipe', stderr: 'ignore', signal,
  });
  const [output, code] = await Promise.all([new Response(child.stdout).text(), child.exited]);
  if (code !== 0) throw new Error(`${name} probe process exited ${code}`);
  return JSON.parse(output) as ProbeValue[K];
}

if (import.meta.main) {
  const [, , name, root, at] = process.argv;
  if (!root || !Number.isFinite(Number(at))) throw new Error('Doctor probe requires state root and observation time');
  switch (name) {
    case 'green_outside_queue': {
      const { readGreenOutsideQueue } = await import('../../land-graph/train/green-status.js');
      console.log(JSON.stringify(await readGreenOutsideQueue({ stateRoot: root, now: () => Number(at) })));
      break;
    }
    case 'idle':
      console.log(JSON.stringify(await observeIdleKpi(new Date(Number(at)))));
      break;
    case 'job_kind_zero_success':
      console.log(JSON.stringify(deskZeroSuccessInput(root)));
      break;
    default:
      throw new Error('Unknown doctor probe');
  }
}

export interface ObserveIo {
  gitLog?: Parameters<typeof gitLandCount>[2];
  output?: import('../stage-capacity/output.js').OutputIo;
  greenOutsideQueue?: (signal: AbortSignal) => Promise<number>;
  idle?: typeof observeIdleKpi;
  jobKindZeroSuccess?: (root: string) => Promise<ProbeValue['job_kind_zero_success']>;
  env?: NodeJS.ProcessEnv;
  clock?: () => number;
  /** false = measure only (TC stage meter): no doctor prescription follow-up under the doctor's state lock */
  followUps?: boolean;
}

export async function observe(root: string, now: number, config: Config, io: ObserveIo = {}): Promise<Facts> {
  const { policy, risk, targets } = config;
  const landTarget = organTargetInForce('TRAIN-MANAGER', 'lands_per_hour_min',
    { lands_per_hour_min: targets.landsPerHour }, root, now) ?? targets.landsPerHour;
  const fresh = (at: string | undefined) => at !== undefined && now >= Date.parse(at) && now - Date.parse(at) <= policy.max_fact_age_min * MINUTE;
  // BOTTLENECK-DOCTOR-INCOMPLETE-NOT-CLEAR ②: every source read is one probe row (ms · ok · error) — a source that throws becomes its
  // fallback (null) and a named failure instead of killing the observe node, and a slow source is visible by name in observations.jsonl
  const clock = io.clock ?? (() => performance.now());
  const probes: Record<string, Probe> = {};
  const probe = <T>(name: string, fallback: T, read: () => T): T => {
    const t0 = clock();
    try { const value = read(); probes[name] = { ms: Math.round(clock() - t0), ok: true }; return value; }
    catch (error) { probes[name] = { ms: Math.round(clock() - t0), ok: false, error: String(error).slice(0, 200) }; return fallback; }
  };
  const boundedProbe = async <T>(name: SlowProbe, read: (signal: AbortSignal) => Promise<T | null>): Promise<T | null> => {
    const started = clock();
    const elapsed = () => Math.round(clock() - started);
    const limit = policy.probe_limits?.[name];
    const cache = join(doctorHome(root), `probe-${name}.json`);
    const prior = limit ? readJson<{ at: string; value?: T; failed?: string }>(cache) : null;
    if (prior?.value != null && limit && isFreshFact(prior.at, now, limit.ttl_min)) {
      probes[name] = { ms: elapsed(), ok: true, cached_at: prior.at };
      return prior.value;
    }
    // BOTTLENECK-DOCTOR-PROBE-FAIL-CACHE (12-16): a source that failed inside ttl_min is not asked again — 12-16 the idle reader timed
    // out at 8 s on every tick for hours, stretching each tick (and the «tick-incomplete» stamp readers see) for no reading at all
    if (prior?.failed && limit?.fail_ttl_min && isFreshFact(prior.at, now, limit.fail_ttl_min)) {
      probes[name] = { ms: elapsed(), ok: false, error: `cached failure: ${prior.failed}`.slice(0, 200), cached_at: prior.at };
      return null;
    }
    const remember = (failed: string) => {
      if (!limit?.fail_ttl_min) return;
      const tmp = `${cache}.${crypto.randomUUID()}.tmp`;
      try { mkdirSync(doctorHome(root), { recursive: true }); writeFileSync(tmp, JSON.stringify({ at: new Date(now).toISOString(), failed })); renameSync(tmp, cache); }
      catch { try { unlinkSync(tmp); } catch { /* no temp file */ } }
    };
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const pending = Promise.resolve().then(() => read(controller.signal));
      const value = limit ? await Promise.race([pending, new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error(`timed out after ${limit.timeout_ms} ms`));
          controller.abort();
        }, limit.timeout_ms);
      })]) : await pending;
      if (value === null) {
        probes[name] = { ms: elapsed(), ok: false, error: 'source unmeasured' };
        remember('source unmeasured');
        return null;
      }
      if (name === 'idle' && typeof value === 'object' && value !== null &&
          'unmeasuredSeats' in value && Array.isArray(value.unmeasuredSeats) && value.unmeasuredSeats.length) {
        probes[name] = { ms: elapsed(), ok: false, error: `partial idle observation: ${value.unmeasuredSeats.join(',')}`.slice(0, 200) };
        return value; // Keep measured holders, but do not cache a partial sample as complete.
      }
      probes[name] = { ms: elapsed(), ok: true };
      if (limit) {
        const tmp = `${cache}.${crypto.randomUUID()}.tmp`;
        try {
          mkdirSync(doctorHome(root), { recursive: true });
          writeFileSync(tmp, JSON.stringify({ at: new Date(now).toISOString(), value }));
          renameSync(tmp, cache);
        } catch (error) {
          try { unlinkSync(tmp); } catch { /* no cache temp file to clean up */ }
          probes[name].error = `cache write: ${String(error).slice(0, 200)}`;
        }
      }
      return value;
    } catch (error) {
      probes[name] = { ms: elapsed(), ok: false, error: String(error).slice(0, 200) };
      remember(String(error).slice(0, 160));
      return null;
    } finally {
      clearTimeout(timer);
    }
  };
  // A replay with a stubbed network reader must supply its own receipts or count to avoid reading the live HQ.
  const replay = io.idle && !io.env?.ELANOUS_PREGATE_GREEN_DIR && !io.env?.ELANOUS_HQ_ROOT;
  const greenRead = io.greenOutsideQueue || !replay ? boundedProbe('green_outside_queue', io.greenOutsideQueue ??
    (signal => readSlowProbe('green_outside_queue', root, now, signal, io.env))) : null;
  const idleRead = boundedProbe('idle', signal => io.idle ? io.idle(new Date(now)) : readSlowProbe('idle', root, now, signal));
  const zeroRead = boundedProbe('job_kind_zero_success', signal => io.jobKindZeroSuccess
    ? io.jobKindZeroSuccess(root) : readSlowProbe('job_kind_zero_success', root, now, signal));
  const history = policy.selection?.landing_baseline;
  const throughput = probe('throughput', [], () => readTpRows(root, history?.samples ?? 1));
  const latest = throughput.at(-1);
  const tp = fresh(latest?.at) ? latest : undefined;
  const baseline = tp && history ? throughput.find(row => row.lands != null
    && Date.parse(row.at) < Date.parse(tp.at) && isFreshFact(row.at, now, history.window_min))?.lands ?? null : null;
  const [idle, zeroSuccess, greenOutsideQueue] = await Promise.all([idleRead, zeroRead, greenRead]);
  const snapshot = probe('stage_slots', null, () => readJson<{ at?: string }>(stageSlotsSnapshotPath(root)));
  const slots = fresh(snapshot?.at) ? snapshot : null;
  const landQueue = (slots as { stages?: { land?: { queueDepth?: unknown } } } | null)?.stages?.land?.queueDepth;
  const cap = previousStage(slots, 'review').cap;
  const queue = probe('review_queue', null, () => readSituationReviewQueueLive(root, cap, now));
  const { gap, backoff } = probe('review_timing', { gap: null, backoff: null }, () => reviewTiming(root, now));
  const world = probe('world', { ok: false as const, why: 'probe failed' }, () => liveCyclePorts(root).infra());
  const hosts = world.ok && fresh(world.at) ? world.rows.flatMap(row =>
    row.kind === 'host' && typeof row.facts?.ratio === 'number' && Number.isFinite(row.facts.ratio)
      ? [{ id: row.id, ratio: row.facts.ratio }] : []) : [];
  const situation = probe('situation', null, () => readJson<{ at?: string; readyToClaimPerH?: number; awaitingPregate?: number }>(
    join(situationDir(root), 'situation.json')));
  const fed = fresh(situation?.at) ? situation : null;
  const federation = probe('federation', null, () => readLatestSnapshot(situationDir(root)));
  const handsWorking = federation && fresh(federation.at) ? federation.totals.hands?.working ?? null : null;
  const judge = probe('judge', null, () => readJson<{ at?: string; notSigned?: { why: string }[] }>(join(root, 'loop-agents', 'judge-butler', 'last-tick.json')));
  const notSigned = fresh(judge?.at) ? judge?.notSigned?.map(item => ({ reason: item.why })) : undefined;
  const judgeKpi = probe('judge_kpi', { greens: null, queueWaitMin: null }, () => judgeStageKpi(root, now, policy.max_fact_age_min));
  const refusals = probe('refusals', null, () => readRefusals(root, now, policy.max_fact_age_min));
  // Train receipts miss direct squash merges. Keep a failed main read distinct from a measured zero.
  const landsSource = 'git:origin/main --first-parent';
  const lands = probe('git_lands', null, () => {
    const minutes = policy.land_stage?.window_min ?? 60;
    const count = gitLandCount(new Date(now - minutes * MINUTE), new Date(now), io.gitLog);
    if (count === null) throw new Error(`${landsSource} unmeasured`);
    return count * 60 / minutes;
  });
  const rawSources: Record<string, unknown> = {
    throughput: { ...tp, lands, verdict: { judgeVerdictSummary: { notSigned } } },
    land: { refused: refusals },
  };
  const sources: Record<string, SourceResult> = Object.fromEntries(risk.sources.filter(spec => spec.id in rawSources)
    .map(spec => [spec.id, extractSource(spec, { ok: true, out: JSON.stringify(rawSources[spec.id]) })]));
  // BOTTLENECK-DOCTOR-STALE-CAUSE-FU: extractSource fills a dist with {} even when none of its lists was in the document — an unread
  // dist (ledger missing · judge tick stale) must stay absent, or a live cause reads «0 evidence» and closes as symptom-gone
  for (const spec of risk.sources) {
    const extracted = sources[spec.id];
    if (!extracted) continue;
    const dists: Record<string, SourceResult['dists'][string]> = { ...extracted.dists };
    for (const [name, dist] of Object.entries(spec.dists))
      if (!dist.lists.some(path => Array.isArray(getPath(rawSources[spec.id], path)))) delete dists[name];
    sources[spec.id] = { ...extracted, dists };
  }
  const source = (fields: SourceResult['fields']): SourceResult => ({ ok: true, error: null, fields, dists: {}, raw: null });
  sources.kpi = source({ idle_with_work: idle?.idleWithWork.length ?? null });
  sources.federation = source({ hands_working: handsWorking });
  const counts: Record<string, number> = {};
  for (const row of refusals ?? []) counts[row.cls] = (counts[row.cls] ?? 0) + 1;
  const refusalMetrics: Facts['metrics'] = {};
  for (const cause of risk.bottlenecks) {
    if (policy.refusal_at_least?.[cause.id] !== undefined && cause.key)
      refusalMetrics[cause.id] = refusals ? counts[cause.key] ?? 0 : null;
  }
  if (refusals) {
    sources.land = { ...source({}), dists: { refusals: counts } };
  }
  if (zeroSuccess?.length) {
    sources.job_kind_zero_success = { ...source({ kinds: zeroSuccess.length }), raw: JSON.stringify(zeroSuccess.map(row =>
      ({ kind: row.key.slice(JOB_KIND_ZERO_SUCCESS.length + 1), owner: row.owner, detail: row.meta.detail, evidence: row.meta.evidence, since: row.detectedAt }))) };
  }
  const pregate = fed?.awaitingPregate ?? probe('pregate_desk', null, () => deskPregateWaiting(root));
  const mainRed = probe('main_red', null, () => mainRedNotCar(root, now, policy));
  // the queue file read itself is the probe — an unreadable file is a failed probe (null · unmeasured), a missing one the snapshot
  const landQueueDepth = probe('land_queue', null, () => boardableQueue(root, io.env) ?? (typeof landQueue === 'number' && Number.isFinite(landQueue) ? landQueue : null));
  const landStage = probe('land_stage', landStageFacts(root, now, { ...policy, land_stage: undefined }, landQueueDepth, lands),
    () => landStageFacts(root, now, policy, landQueueDepth, lands));
  const review = probe<{ held: number | null; trainWaiting: number | null; parks: Record<string, number> | null }>('review_hold',
    { held: null, trainWaiting: null, parks: null }, () => reviewBlocks(root, now, policy));
  // an empty distribution is a reading (0 parks of every class) — it lets a land-park-* case see its symptom gone
  if (review.parks) {
    sources.land = { ...(sources.land ?? source({})), dists: { ...(sources.land?.dists ?? {}), parks: review.parks } };
  }
  const production = readJson<{ kpi?: { at?: string; review_production_zero?: number } }>(
    join(root, 'loop-agents', 'review-loop', 'review-loop.json'))?.kpi;
  const waiting = probe('review_waiting', queue?.waiting ?? null, () => reviewWaitingOf(root, now, queue?.waiting ?? null, policy.max_fact_age_min));
  const testRunMaxAge = policy.checks.test_run_oldest_wait?.signal?.all[0]?.measure.freshness?.max_age_min ?? policy.max_fact_age_min;
  const streaks = probe('capacity_refusals', null, () => {
    const desk = require('../gate-desk/live.js') as typeof import('../gate-desk/live.js');
    const { parseCapLedger } = require('../gate-desk/capacity.js') as typeof import('../gate-desk/capacity.js');
    const path = desk.capacityLedgerPath(root);
    return desk.activeRefusals(existsSync(path) ? parseCapLedger(readFileSync(path, 'utf8')) : [], now);
  });
  const capacity = probe('capacity_desk', null, () => readJson<ScaleTickReport>(join(deskRoot(root), 'last-scale.json')));
  const pregateLane = fresh(capacity?.at) ? capacity?.lanes?.find(row => row.lane === 'pregate') : undefined;
  const testRun = probe('test_run', unmeasuredTestRun, () => testRunFacts(root, now, testRunMaxAge, capacity));
  const claimWindow = policy.selection?.claim_window_min;
  const claimUnanswered = claimWindow === undefined ? null : probe('claim_requests', null, () => unansweredClaims(root, now, claimWindow));
  const organAges: Facts['metrics'] = {};
  for (const [organ, receiver] of Object.entries(policy.receivers ?? {})) {
    if (receiver.stalled_after_min === undefined) continue;
    const metric = organStallMetric(organ);
    organAges[metric] = probe(metric, null, () => receiverTickAge(root, receiver.tick, now));
  }
  const facts: Facts = {
    at: now, landsSource, throughputAt: tp?.at ?? null, probes,
    overloadedHosts: hosts.filter(host => host.ratio > (policy.checks.host_load_per_cpu?.max ?? Infinity)).map(host => host.id),
    risk: { at: new Date(now).toISOString(), schema: risk.schema, phase: 'doctor', sources },
    metrics: {
      idle_with_work: idle?.idleWithWork.length ?? null, stalled_hands: idle?.stalledHolders.length ?? null,
      ready_to_claim_per_hour: fed?.readyToClaimPerH ?? null, pregate_waiting: pregate,
      pregate_desk_steady: pregateLane ? Number(pregateLane.action === 'steady') : null,
      pregate_desk_room: pregateLane?.room ?? null, pregate_desk_need: pregateLane?.needSlots ?? null,
      lands_per_hour_recent_baseline: baseline,
      main_red_not_car: mainRed,
      job_kind_zero_success: zeroSuccess?.length ?? null,
      claim_requests_unanswered: claimUnanswered,
      ready_binding: readyBinding({ idle_with_work: idle?.idleWithWork.length ?? null,
        claim_requests_unanswered: claimUnanswered }, policy, now),
      ...organAges,
      review_production_zero: fresh(production?.at) ? production?.review_production_zero ?? null : null,
      review_tick_health: reviewHealth(waiting, gap, backoff, policy),
      review_held_prs: review.held, review_train_waiting: review.trainWaiting, review_waiting: waiting,
      review_tick_gap_min: gap, review_backoff_sec: backoff,
      ...testRun,
      greens_per_hour: tp?.greens ?? judgeKpi.greens, judge_queue_median_wait: judgeKpi.queueWaitMin, lands_per_hour: lands,
      'target:greens_per_hour': targets.greensPerHour, 'target:lands_per_hour': landTarget,
      ...refusalMetrics,
      consecutive_capacity_refusals: streaks ? streaks[0]?.refused ?? 0 : null,
      infra_red_ratio: refusals?.length ? (counts.infra ?? 0) / refusals.length : null,
      host_load_per_cpu: hosts.length ? Math.max(...hosts.map(host => host.ratio)) : null,
      ...landStage, green_outside_queue: greenOutsideQueue,
    },
  };
  if (streaks?.length) facts.refusalPurpose = streaks[0]!.purpose;
  // PIPELINE-STAGE-CAPACITY-OWNER (대표 12-18 13:0x): the stage throughput table (kit/stage-capacity · TC flow owner) — targets back-solved
  // from the land target by measured conversion rates · written as the desired row every tick · its front red drives decide()
  const stageTable = probe<StageTable | null>('stage_capacity', null, () => stageCapacityTick(root, now, landTarget, {
    output: io.output,
    idleWithWork: facts.metrics.idle_with_work ?? null, idleWithWorkSeats: idle?.idleWithWork.map(h => h.seat) ?? [],
    pregateWaiting: facts.metrics.pregate_waiting ?? null, pregateRoom: facts.metrics.pregate_desk_room ?? null,
    landsPerHour: lands, landsSource, trainQueue: landQueueDepth,
    reviewWaiting: [facts.metrics.review_waiting ?? null, facts.metrics.review_train_waiting ?? null, facts.metrics.review_held_prs ?? null],
    refusalTop: Object.entries(sources.land?.dists?.refusals ?? {}).map(([cls, n]) => ({ cls, n })).sort((x, y) => y.n - x.n),
  }));
  if (stageTable) {
    facts.capacity = stageTable;
    facts.metrics.lands_per_hour = stageTable.stages.find(s => s.id === 'land')?.value ?? null;
    const blocked = stageTable.aux.checks_unmeasured;
    facts.metrics.gate_checks_front = typeof blocked === 'number' ? (stageTable.verdict.front === 'pregate' ? blocked : 0) : null;
    facts.metrics.pregate_overload = stageTable.stages.find(s => s.id === 'pregate')?.overload ?? null;
    for (const row of stageTable.stages) facts.metrics[stageThroughputMetric(row.id)] = row.value;
  }
  const ineffective = io.followUps === false ? undefined : probe<Facts['ineffective']>('prescription_follow_up', undefined, () => prescriptionFollowUps(root, facts, policy));
  return { ...facts, ...(ineffective ? { ineffective } : {}) };
}

function appendRow(path: string, row: unknown) {
  mkdirSync(dirname(path), { recursive: true });
  appendFileSync(path, JSON.stringify(row) + '\n');
}
/** The COS tracker rewrites its snapshot under this same lock. Preserve its history and deputy state.
 *  ELAN-V2 RX-LEDGER: the opened row is one kit/elan-ledger Rx (actor · door · due · verify · succession · status) on top of the
 *  doctor's own fields (its readers keep `owner · due_at · state · history`); every state change moves `status` with `state`. */
/** what closed a verified case: its KPI check, or (BOTTLENECK-DOCTOR-STALE-CAUSE-FU) its own evidence reading 0 for N ticks */
const closeEvidence = (row: Episode): string => row.closed_by === 'symptom-gone'
  ? `symptom-gone: ${row.cause_key} evidence 0 for ${row.symptom_absent ?? 0} ticks (KPI ${row.verify} not required)` : row.verify;

function persistCos(path: string, episode: Episode, now: number, standIn?: string) {
  const release = acquireLockSync(`${path}.lock`, { breakDeadHolder: true });
  try {
    const rows = readFileSync(path, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line) as {
      id: string; issued_by: string; state: string; status?: string; history: { at: number; event: string; to?: string; evidence?: string }[];
    });
    const { owner, action, due_at, verify, cause_key, id, state } = episode;
    const current = rows.find(row => row.id === id);
    if (!current && state !== 'open') return;
    if (current) {
      if (current.state === state || current.state === 'verified') return;
      if (state === 'ongoing' && current.state !== 'open') return;
      if (state === 'failed' && (current.state === 'handed' || current.state === 'escalated')) return;
      current.state = state; current.status = rxStatusOf(state);
      if (state !== 'failed') current.history.push({ at: now, event: state, ...(state === 'verified' ? { evidence: closeEvidence(episode) } : {}) });
    } else {
      const rx = rxRow({ id, elan: ADDRESS, kpi: episode.metric, symptom: cause_key, actor: owner, door: action, due: due_at, verify: `kpi:${verify}`,
        succession: standIn ? [standIn] : [] }, new Date(now), loadElanLedgerPolicy());
      const opened = { ...rx, id, issued_by: ADDRESS, owner, action, due_at, verify: `kpi:${verify}`, cause_key, state,
        reminders: 0, history: [{ at: now, event: 'open', to: owner }] };
      rows.push(opened);
    }
    const tmp = `${path}.${process.pid}.tmp`;
    writeFileSync(tmp, rows.map(row => JSON.stringify(row) + '\n').join(''));
    renameSync(tmp, path);
  } finally { release(); }
}

const policyOf = (): DoctorPolicy => loadDoctor().policy; // the repo's policy (never the state root)

export function livePorts(root: string, now: number): Ports {
  const cos = join(root, 'cos', 'prescriptions.jsonl');
  const homeostasis = loadHomeostasisPolicy();
  const guardian = join(root, homeostasis.ledger);
  const commitments = new CommitmentLedger({ root: join(root, 'commitments'), now: () => new Date(now) });
  const receiver = (owner: string, policy = policyOf()) => liveReceiver(root, owner, policy, now);
  const notify: Ports['notice'] = (key, to, body, note) => {
    mkdirSync(dirname(msgStoreOf(root)), { recursive: true });
    const store = openMsgStore(msgStoreOf(root));
    try { return appendOnce(store, key, () => ({ from: ADDRESS, to, body, ...note, intent: note?.intent ?? 'info', refs: [key, ...(note?.refs ?? [])] })).mail.to; }
    finally { store.close(); }
  };
  const writeOnce = (path: string, row: Record<string, unknown>, key: string) => {
    if (existsSync(path) && readFileSync(path, 'utf8').split('\n').some(line => line && JSON.parse(line).doctor_event === key)) return;
    appendRow(path, { ...row, doctor_event: key });
  };
  const persist = (row: Episode) => {
    const { owner, action, due_at, verify, cause_key, id, state } = row;
    const at = new Date(now).toISOString();
    const commitment = commitments.list('COS', { sessionId: id })[0];
    if (commitment) {
      if (state === 'verified' && commitment.status === 'open') commitments.markDone('COS', commitment.id, closeEvidence(row));
    } else if (existsSync(cos)) {
      persistCos(cos, row, now, policyOf().stand_in);
    } else if (state === 'open') {
      commitments.add({ seat: 'COS', assignee: owner, sessionId: id, text: action, evidence: cause_key, checkAt: due_at, doneWhen: verify });
    }
    if (row.metric === 'host_load_per_cpu' && state !== 'ongoing') {
      for (const host of row.hosts) {
        const finding = `doctor:${host}:${id}`;
        writeOnce(guardian, { v: 1, finding, key: `doctor:${host}:load`, kind: 'infra', agent: '-', address: '-',
          host, sign: 'load', why: verify, action: homeostasis.infra.classes.load.prescribe,
          restorer: owner, deputy: homeostasis.deputy, openedAt: new Date(row.opened).toISOString(), deadline: due_at, at,
          state: state === 'failed' ? 'escalated' : state, verifyWhy: verify }, `${finding}:${state}`);
      }
    }
  };
  return {
    receiver,
    prescribe(row, policy = policyOf()) {
      persist(row);
      if (!policy.escalation) throw new Error('Missing doctor escalation policy');
      return sendRx(row, policy.escalation, { notice: notify, receiver: owner => receiver(owner, policy) },
        `doctor:prescription:${row.id}`, row.due_at);
    },
    settle: persist,
    // ORG-SUPPLY-UNDER-TC (지시 12-18 13:3x): the TC rung's lever — one TC Rx row (stage-jam family · rx-levers.yaml) addressed to the
    // stage's sub-coordinator; its shared tick door pulls the lever on its next tick (rx-sub-hook) · once per rung episode
    // #47893 r1t m4: a failure is returned with its reason and recorded (tc-lever-failures.jsonl) — the cycle keeps it and retries
    tcLever(row, lever) {
      let r: { ok: true; id: string } | { ok: false; why: string };
      try { const id = writeTcLeverRow(root, row, lever, new Date(now)); r = id ? { ok: true, id } : { ok: false, why: `verify «${row.verify}» is not a machine predicate` }; }
      catch (e) { r = { ok: false, why: (e instanceof Error ? e.message : String(e)).slice(0, 300) }; }
      if (!r.ok) { try { appendFileSync(join(doctorHome(root), 'tc-lever-failures.jsonl'), JSON.stringify({ at: new Date(now).toISOString(), episode: row.id, lever, why: r.why }) + '\n'); } catch { /* the cycle still keeps it pending */ } }
      return r;
    },
    succeed(row) {
      const p = policyOf();
      const to = p.stand_in ?? 'COS';
      notify(`doctor:succession:${row.id}`, to, `[succession · due ${row.due_at} passed · ${row.owner} did not close it]\n${row.action}\nVerify ${row.verify}\nCause ${row.cause_key}${row.cause_reason ? ` · ${row.cause_reason}` : ''}`, { intent: 'request', priority: row.mail_priority });
      notify(`doctor:succession-note:${row.id}`, 'COS', `Succession · ${row.cause_key}: ${row.owner} missed the due ${row.due_at} → ${to}`, { intent: 'info' });
    },
    notice(key, to, body, note) {
      writeOnce(join(doctorHome(root), 'notices.jsonl'), { to, body, reason: to === 'ORG-SENSOR' ? 'ownerless' : key.split(':')[1] }, key);
      return notify(key, to, body, note);
    },
  };
}

/** ORG-SUPPLY-UNDER-TC: one TC Rx row for a TC rung (stage-jam family · the sub's lever answers `cause`) · null = the verify is not a
 *  machine predicate (never a text row). The id carries the rung episode so a retried tick writes no second row. */
export function writeTcLeverRow(root: string, row: Episode, lever: { actor: string; cause: string }, now: Date): string | null {
  const m = /^\s*([a-z0-9_:.-]+)\s*(<=|>=|<|>|==)\s*(-?[0-9.]+)\s*$/iu.exec(row.verify);
  if (!m) return null;
  const el = require('../elan-ledger/index.js') as typeof import('../elan-ledger/index.js');
  const p = el.loadElanLedgerPolicy();
  const id = `tc:stage-jam:${row.stage}:${lever.cause}@${row.id.replace(/[@:]/gu, '_')}`;
  const rx = el.rxRow({ id, elan: 'TC', kpi: m[1]!, symptom: `[bottleneck-doctor rung ${row.rung ?? '?'} → TC lever] ${row.cause_key} at ${row.stage}: ${row.action}`.slice(0, 600),
    actor: lever.actor.toUpperCase(), door: `rx-levers ${lever.actor.toUpperCase()}.${lever.cause}`, due: row.due_at,
    verify: `${m[1]} ${m[2]} ${m[3]}`, succession: ['TC'] }, now, p);
  const path = el.rxPath(root, 'organ', { organ: 'tc' }, p);
  el.appendRxOnce(path, [rx], () => ({ organ: 'tc', unit: `doctor:${row.cause_key}`, since: rx.at, owner: rx.actor }));
  return id;
}
