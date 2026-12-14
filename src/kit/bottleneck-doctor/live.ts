// Observation: source readings and prescription transitions. Decision: canonical targets, liaison and risk policies.
// Recovery: owner delivery, later remeasurement and a COS handoff when a stage stays red.
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parse } from 'yaml';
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
import { deskRoot } from '../gate-desk/paths.js';
import { readTailRows } from '../pipeline-check/probes.js';
import { classOf, loadAuditPolicy, refusalRows, WINDOW_MS, type AuditPolicy } from '../landing-audit/index.js';
import { situationDir } from '../liaison/live.js';
import { readLatestSnapshot } from '../../fed-observe/fed-observe-cli.js';
import { observeIdleKpi } from '../../fed-state/idle-kpi-live.js';
import { readRefusals, readTpRows } from '../kpi-drop/live.js';
import { extractSource, parseRiskPolicy, type SourceResult } from '../risk-phase/index.js';
import { readSituationReviewQueueLive } from '../stage-ledger/review-live.js';
import { reviewWaitSplitOf } from '../review-loop/index.js';
import { previousStage } from '../stage-slots/index.js';
import { trainBundleKpi } from '../../land-graph/train/plan.js';
import { isRepairParkedNote, landTrainQueuePath, parseQueue } from '../../land-graph/train/queue.js';
import { liveThroughputTargets, stageSlotsSnapshotPath } from '../stage-slots/live.js';
import { agentVoiceLlm, loopVoicePolicy } from '../../loop-agent/role-llm.js';
import { loadBrainFamilies, liveRouteLookup } from '../elan-organ/brain.js';
import { MINUTE, type Candidate, type DoctorPolicy, type Facts, type Probe } from './index.js';
import { doctorHome, type Episode, type Ports } from './cycle.js';

export const ADDRESS = 'BOTTLENECK-DOCTOR';

export function loadDoctor(root = resolve(import.meta.dir, '../../..')) {
  const path = (file: string) => join(root, 'graphs', 'policies', file);
  const read = (file: string) => parse(readFileSync(path(file), 'utf8'));
  const policy = read('cos-capacity.yaml').doctor as DoctorPolicy;
  if (!policy?.order?.length || !policy.checks || !policy.brain_grades?.length) throw new Error('Invalid cos-capacity doctor policy');
  const risk = parseRiskPolicy(read('risk-phase.yaml'));
  const map = read('liaison-map.yaml') as { rnr: { domains: Record<string, { A: string }> } };
  const owners = Object.fromEntries(Object.entries(map.rnr.domains).filter(([, row]) => typeof row.A === 'string').map(([key, row]) => [key, row.A]));
  return { policy, risk, owners, targets: liveThroughputTargets(path('throughput-targets.yaml')) };
}
export type Config = ReturnType<typeof loadDoctor>;

function readJson<T>(path: string): T | null {
  try { return JSON.parse(readFileSync(path, 'utf8')) as T; } catch { return null; }
}

export function reviewHealth(waiting: number | null, gapMin: number | null, backoff: number | null, policy: DoctorPolicy): number | null {
  if (waiting === null) return null;
  if (waiting <= policy.review.waiting_max) return 0;
  if ((gapMin !== null && gapMin >= policy.review.tick_gap_min) || (backoff !== null && backoff >= policy.review.backoff_sec)) return waiting;
  return gapMin === null && backoff === null ? null : 0;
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
    return fileDeskStore(deskRoot(root)).list().filter(job => job.kind === 'pregate-light' && job.status === 'queued').length;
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
  return parseQueue(text).filter(line => !isRepairParkedNote(line.note)).length;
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
  const empty = { train_stall_min: null, land_queue_depth: queueDepth, cars_per_landing_train: null, green_receipts_per_hour: null, land_per_green_ratio: null, landed_per_hour: null };
  const p = join(root, 'land-graph', 'train.jsonl');
  if (!land || !policy.train_tail_bytes || !existsSync(p)) return empty;
  const rows = readTailRows(p, policy.train_tail_bytes);
  const atOf = (r: Record<string, unknown>) => Date.parse(String(r.at ?? ''));
  const from = now - land.window_min * MINUTE;
  const lastLanded = rows.filter(r => r.event === 'train.landed' && atOf(r) <= now).map(atOf).filter(Number.isFinite).at(-1);
  // the tail is the ledger's newest bytes: no landed row in it = at least as old as its first row
  const firstAt = rows.map(atOf).find(Number.isFinite);
  const since = lastLanded ?? firstAt;
  const stall = queueDepth === null ? null : queueDepth === 0 ? 0 : since === undefined ? null : Math.max(0, Math.round((now - since) / MINUTE));
  const intake = new Set(rows.filter(r => r.event === 'train.green-intake' && atOf(r) >= from && atOf(r) <= now).map(r => String(r.pr)));
  const greens = Math.round(intake.size * 60 / land.window_min);
  // BOTTLENECK-DOCTOR-INCOMPLETE-NOT-CLEAR: PRs the train landed in the window — lands_per_hour when the throughput row is stale
  // a tail with no readable timestamp (empty · torn) measures nothing — null, never a measured 0
  const landed = firstAt === undefined ? null
    : Math.round(new Set(rows.filter(r => r.event === 'train.landed' && atOf(r) >= from && atOf(r) <= now).map(r => String(r.pr))).size * 60 / land.window_min);
  const lands = landsPerHour ?? landed;
  return { train_stall_min: stall, land_queue_depth: queueDepth, cars_per_landing_train: trainBundleKpi(rows.filter(r => atOf(r) <= now), from).carsPerLanding,
    green_receipts_per_hour: greens, land_per_green_ratio: lands === null || greens === 0 ? null : Math.round((lands / greens) * 100) / 100, landed_per_hour: landed };
}

/** BOTTLENECK-DOCTOR-FRONT-RED-ORDER: distinct PRs the land door held for review in the landing audit's window — the audit's own row
 *  reader and classifier (op-landing-audit.yaml · class `review_hold.audit_class`) over the same two ledger tails, so the doctor and
 *  the audit count one thing. 12-13 15:20 KST: review-hold #1 at the land door (32 · 18 PRs) while review_tick_health (liveness) read 0
 *  and the doctor prescribed greens. Null = either land ledger missing (the train holds and the land-graph refusals are each half of
 *  the reading — a partial count is never a measured value) · no policy class · an unknown class throws (a named probe failure). */
export function reviewHeldPrs(root: string, now: number, policy: DoctorPolicy, audit: AuditPolicy = loadAuditPolicy()): number | null {
  const cls = policy.review_hold?.audit_class;
  if (!cls) return null;
  if (!audit.classes.some(rule => rule.id === cls)) throw new Error(`review_hold.audit_class ${cls} is not an op-landing-audit class`);
  const paths = ['train.jsonl', 'ledger.jsonl'].map(file => join(root, 'land-graph', file));
  if (!paths.every(path => existsSync(path))) return null;
  const [train, ledger] = paths.map(path => readTailRows(path, audit.tail_bytes));
  const rows = refusalRows(train!, ledger!, now - WINDOW_MS(audit), now + 1);
  return new Set(rows.flatMap(row => (row.pr !== null && classOf(row, audit) === cls ? [row.pr] : []))).size;
}

/** The live receiver of a prescription: the owner when its tick is fresh, else the stand-in (ELAN-DETOUR-BY-ROLE minimum). */
export function liveReceiver(root: string, owner: string, policy: DoctorPolicy, now: number): { to: string; detour: string | null } {
  const r = policy.receivers?.[owner];
  if (!r || !policy.stand_in) return { to: owner, detour: null };
  const p = join(root, 'loop-agents', r.tick);
  let age: number | null = null;
  try { age = (now - statSync(p).mtimeMs) / MINUTE; } catch { age = null; }
  return age !== null && age <= r.fresh_min ? { to: owner, detour: null }
    : { to: policy.stand_in, detour: `${owner} tick ${age === null ? 'missing' : `${Math.round(age)} min old`} > ${r.fresh_min} min` };
}

/** JUDGE-GREEN-ZERO-1209: the judge stage read from the judge butler's own tick (kpi) — the throughput-controller row the doctor
 *  read greens from went stale at 07:06Z and its last row carries no `greens`, so greens_per_hour was null and the doctor said
 *  «clear» at greens 0/h · queue 772 min. Null = no fresh judge tick. */
export function judgeStageKpi(root: string, now: number, maxAgeMin: number): { greens: number | null; queueWaitMin: number | null } {
  const tick = readJson<{ at?: string; kpi?: { greensLastHour?: unknown; judgeQueueMedianWaitMin?: unknown } }>(
    join(root, 'loop-agents', 'judge-butler', 'last-tick.json'));
  const at = tick?.at ? Date.parse(tick.at) : NaN;
  if (!Number.isFinite(at) || now < at || now - at > maxAgeMin * MINUTE) return { greens: null, queueWaitMin: null };
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  return { greens: num(tick?.kpi?.greensLastHour), queueWaitMin: num(tick?.kpi?.judgeQueueMedianWaitMin) };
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

/** `io.idle` is the federation idle reader (a network call) — a sim passes a stub; `io.env` names the train queue override
 *  (LAND_TRAIN_QUEUE · default process.env); every other source is a file under `root`. */
export async function observe(root: string, now: number, config: Config, io: { idle?: typeof observeIdleKpi; env?: NodeJS.ProcessEnv; clock?: () => number } = {}): Promise<Facts> {
  const { policy, risk, targets } = config;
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
  const throughput = probe('throughput', undefined, () => readTpRows(root, 1).at(-1));
  const tp = fresh(throughput?.at) ? throughput : undefined;
  const t0 = clock();
  const idle = await (io.idle ?? observeIdleKpi)(new Date(now)).then(value => { probes.idle = { ms: Math.round(clock() - t0), ok: true }; return value; },
    error => { probes.idle = { ms: Math.round(clock() - t0), ok: false, error: String(error).slice(0, 200) }; return null; });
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
  const rawSources: Record<string, unknown> = {
    throughput: { ...tp, verdict: { judgeVerdictSummary: { notSigned } } },
    land: { refused: refusals },
  };
  const sources: Record<string, SourceResult> = Object.fromEntries(risk.sources.filter(spec => spec.id in rawSources)
    .map(spec => [spec.id, extractSource(spec, { ok: true, out: JSON.stringify(rawSources[spec.id]) })]));
  const source = (fields: SourceResult['fields']): SourceResult => ({ ok: true, error: null, fields, dists: {}, raw: null });
  sources.kpi = source({ idle_with_work: idle?.idleWithWork.length ?? null });
  sources.federation = source({ hands_working: handsWorking });
  if (refusals) {
    const counts: Record<string, number> = {};
    for (const row of refusals) counts[row.cls] = (counts[row.cls] ?? 0) + 1;
    sources.land = { ...source({}), dists: { refusals: counts } };
  }
  const zeroSuccess = probe('job_kind_zero_success', null, () => deskZeroSuccessInput(root));
  if (zeroSuccess?.length) {
    sources.job_kind_zero_success = { ...source({ kinds: zeroSuccess.length }), raw: JSON.stringify(zeroSuccess.map(row =>
      ({ kind: row.key.slice(JOB_KIND_ZERO_SUCCESS.length + 1), owner: row.owner, detail: row.meta.detail, evidence: row.meta.evidence, since: row.detectedAt }))) };
  }
  const pregate = fed?.awaitingPregate ?? probe('pregate_desk', null, () => deskPregateWaiting(root));
  const mainRed = probe('main_red', null, () => mainRedNotCar(root, now, policy));
  // the queue file read itself is the probe — an unreadable file is a failed probe (null · unmeasured), a missing one the snapshot
  const landQueueDepth = probe('land_queue', null, () => boardableQueue(root, io.env) ?? (typeof landQueue === 'number' && Number.isFinite(landQueue) ? landQueue : null));
  const landStage = probe('land_stage', landStageFacts(root, now, { ...policy, land_stage: undefined }, landQueueDepth, null),
    () => landStageFacts(root, now, policy, landQueueDepth, tp?.lands ?? null));
  const reviewHeld = probe('review_hold', null, () => reviewHeldPrs(root, now, policy));
  return {
    at: now, throughputAt: tp?.at ?? null, probes,
    overloadedHosts: hosts.filter(host => host.ratio > (policy.checks.host_load_per_cpu?.max ?? Infinity)).map(host => host.id),
    risk: { at: new Date(now).toISOString(), schema: risk.schema, phase: 'doctor', sources },
    metrics: {
      idle_with_work: idle?.idleWithWork.length ?? null, stalled_hands: idle?.stalledHolders.length ?? null,
      ready_to_claim_per_hour: fed?.readyToClaimPerH ?? null, pregate_waiting: pregate,
      main_red_not_car: mainRed,
      ...(zeroSuccess?.length ? { job_kind_zero_success: zeroSuccess.length } : {}),
      review_tick_health: reviewHealth(probe('review_waiting', queue?.waiting ?? null, () => reviewWaitingOf(root, now, queue?.waiting ?? null, policy.max_fact_age_min)), gap, backoff, policy),
      review_held_prs: reviewHeld,
      // the throughput row first · stale → the train ledger's own landed count (BOTTLENECK-DOCTOR-INCOMPLETE-NOT-CLEAR: 12-11 02:00~ the
      // throughput controller stopped writing at 14:54Z, lands read null and the doctor said «clear» at 10/h)
      greens_per_hour: tp?.greens ?? judgeKpi.greens, judge_queue_median_wait: judgeKpi.queueWaitMin, lands_per_hour: tp?.lands ?? landStage.landed_per_hour,
      'target:greens_per_hour': targets.greensPerHour, 'target:lands_per_hour': targets.landsPerHour,
      host_load_per_cpu: hosts.length ? Math.max(...hosts.map(host => host.ratio)) : null,
      ...landStage,
    },
  };
}

export async function brain(config: Config, grade: string, options: readonly Candidate[]): Promise<string | null> {
  const policy = loopVoicePolicy();
  const families = loadBrainFamilies();
  const routeOf = liveRouteLookup();
  const steps = (policy.grades[grade] ?? []).filter(step => {
    const route = routeOf(step.replace(/^route:/u, '').split('@')[0] ?? '');
    return route && Object.hasOwn(families, route.provider);
  });
  if (!steps.length) return null;
  const { llm } = agentVoiceLlm({ id: 'bottleneck-doctor', voice: { model: grade, role: 'coordinator' } },
    { site: 'bottleneck-doctor', purpose: 'brain', declaredModelOnly: true, timeoutMs: config.policy.brain_timeout_ms },
    undefined, { ...policy, brainGradeOverrides: {}, grades: { [grade]: steps }, steps: [] });
  const reply = await llm?.complete('Choose the best supported cause. Return only its cause_key. The supplied options are the only permitted choices.', JSON.stringify(options));
  return reply?.text.trim() ?? null;
}

function appendRow(path: string, row: unknown) {
  mkdirSync(dirname(path), { recursive: true });
  appendFileSync(path, JSON.stringify(row) + '\n');
}
/** The COS tracker rewrites its snapshot under this same lock. Preserve its history and deputy state.
 *  ELAN-V2 RX-LEDGER: the opened row is one kit/elan-ledger Rx (actor · door · due · verify · succession · status) on top of the
 *  doctor's own fields (its readers keep `owner · due_at · state · history`); every state change moves `status` with `state`. */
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
      if (state !== 'failed') current.history.push({ at: now, event: state, ...(state === 'verified' ? { evidence: verify } : {}) });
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
  const post = (key: string, to: string, body: string, intent: 'request' | 'info', priority?: number) => {
    mkdirSync(dirname(msgStoreOf(root)), { recursive: true });
    const store = openMsgStore(msgStoreOf(root));
    try { appendOnce(store, key, () => ({ from: ADDRESS, to, body, intent, refs: [key], ...(priority === undefined ? {} : { priority }) })); }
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
      if (state === 'verified' && commitment.status === 'open') commitments.markDone('COS', commitment.id, verify);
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
    prescribe(row) {
      persist(row);
      const { to, detour } = liveReceiver(root, row.owner, policyOf(), now);
      const head = detour ? `[detour · ${detour} · stand-in for ${row.owner}]\n` : '';
      post(`doctor:prescription:${row.id}`, to, `${head}${row.action}\nDue ${row.due_at}\nVerify ${row.verify}\nCause ${row.cause_key}`, 'request', row.mail_priority);
      if (detour) post(`doctor:detour:${row.id}`, 'COS', `Detour · ${row.cause_key} prescription for ${row.owner} went to ${to} — ${detour}`, 'info');
    },
    settle: persist,
    succeed(row) {
      const p = policyOf();
      const to = p.stand_in ?? 'COS';
      post(`doctor:succession:${row.id}`, to, `[succession · due ${row.due_at} passed · ${row.owner} did not close it]\n${row.action}\nVerify ${row.verify}\nCause ${row.cause_key}`, 'request', row.mail_priority);
      post(`doctor:succession-note:${row.id}`, 'COS', `Succession · ${row.cause_key}: ${row.owner} missed the due ${row.due_at} → ${to}`, 'info');
    },
    notice(key, to, body) {
      writeOnce(join(doctorHome(root), 'notices.jsonl'), { to, body, reason: to === 'ORG-SENSOR' ? 'ownerless' : key.split(':')[1] }, key);
      post(key, to, body, 'info');
    },
  };
}
