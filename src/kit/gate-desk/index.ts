import { enforceReviewHold } from './review-must-hold.js';
import { carriedReds, headLacksIt, measuredRed, redWaitRule, redWaitUntil, type RedWaitRule } from './red-wait.js';
import { timeoutAttemptKeys } from './ratchet-timeout.js';
import { lightEnded } from './tests-beside.js';
import { policiesDir } from '../ops-values/reader.js';
import { isJobOverrun } from '../../nexus/supervisor/reaper.js';
import { landedCsharp } from './landed-files.js';
import { hostRetirementReason, isHqNetworkCut, isRemoteOverdue, type RemoteHostFacts } from './remote-reap.js';
// kit/gate-desk — GATE-DESK (게이트 접수처 · 수호자 산하 · LOOP-AGENT-V4-FANOUT 2a · 내부 문서 `GATE-INTAKE`).
//
// S: the judge butler ran its own evidence (E4 · sim scenes) inside its tick and WAITED on it — 12-01 06:44Z..10:30Z every tick
//    hit the 600 s recipe cap. Nine execution paths (pregate · land preflight · train gate · repair · E4 · scenes · release ·
//    review · capsules) each pick hosts, wait and write receipts their own way; none has a job id, a status or a dedupe.
// C: a requester must never wait on a heavy run; two requests for the same thing must be one run; the capacity is the
//    guardian's (room per lane · HQ never); a crashed runner or a vanished host must surface as «lost», never as a silent hang.
// Q: what is the smallest shared shape every requester can submit to and collect from?
// A: a file ledger (schema 1 · one JSON per job keyed by launchKey · an append-only events.jsonl) and four verbs — submit ·
//    status · collect · cancel — plus the desk's own reap ⊕ plan (pure). Kinds come from graphs/policies/job-kinds.yaml.
//    2b moves the ledger to the nexus (cell GATE-DESK-LEDGER-NEXUS) and wraps the dispatch in a v4 loop agent with the
//    guardian scale contract; the file shape below is that contract.
//
// 세 얼굴: 관측 = <stateRoot>/gate-desk/{jobs/<key>.json · events.jsonl · last-dispatch.json} · `eln job status` / 판단 근거 =
//   job-kinds.yaml ⊕ the guardian's room / 수복과 인계 = reap → lost (runner gone · past timeout) → the requester re-submits once
//   (max_attempts) · a requester's second attempt that fails again is its own case (the butler: one line to the cell owner).
import { createHash } from 'node:crypto';
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, truncateSync, writeFileSync, utimesSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { debug } from '../../debug/log.js';
import { isRoutePurpose } from '../resource-facts/route.js';
import { DEFAULT_HOSTS } from '../resource-facts/defaults.js';
import { formatGoalFloor, type GoalFloor, type SignDecision } from '../requirement-judge/sign-decision.js';
import { sceneTools } from '../requirement-judge/sim-evidence-scenes.js';
import { passRoom } from './pass-work.js';

export const GATE_DESK_SCHEMA = 1;
export const GATE_DESK_ACTOR = 'gate-desk';
export type JobStatus = 'queued' | 'running' | 'done' | 'failed' | 'lost' | 'cancelled';
export const TERMINAL: ReadonlySet<JobStatus> = new Set(['done', 'failed', 'lost', 'cancelled']);

export interface JobKind {
  readonly id: string;
  readonly express?: { readonly slots: number; readonly paths: readonly string[] };
  readonly dedupe: readonly string[];
  readonly lane: string;
  readonly slots: number;
  readonly timeoutMin: number;
  readonly overdueMin?: number;
  readonly priority: number;
  readonly rosterPriority?: boolean;
  /** Work nobody waits for: at most this many open at one time over all servers, and its line asks for no server (main-suite).
   *  It starts only while no other job of its lane waits for a place. */
  readonly backgroundMax?: number;
  readonly minShare: number;
  readonly retryAfterMin: number;
  /** A-SECOND-RED-WAITS-LONGER: after a second red at the same head the window doubles, for these askers. */
  readonly redWait?: RedWaitRule;
  readonly maxAttempts: number;
  /** The run's door only reaches hosts of the nexus host registry (e4-evidence) — the room is narrowed to those. */
  readonly hostRegistry: boolean;
  /** Explicit host registry tag required before placement; missing facts do not qualify. */
  readonly requiredHostTag?: string;
  readonly excludedHostTag?: string;
  /** false = a declared seat whose executor has not landed — submit is refused with the reason (never queued to fail). */
  readonly wired: boolean;
  /** GATE-DESK-INFRA-REQUEUE: a measuring kind (`infra_requeue: true`) whose infra outcome the desk re-queues itself and that
   *  never burns an attempt · absent = the requester's case (land-run · land-finisher re-decide from the PR state). */
  readonly infraRequeue?: boolean; // optional: a required exported field promotes changed-tsc to the full repo + PWA check
  /** DESK-SCENE-INSTALL-PWA: the remote checkout also installs apps/pwa deps (`install_pwa: true`) — a scene that imports a
   *  PWA module (desktop world) otherwise reads «Cannot find package 'react'» and is measured as infra-error, never run. */
  readonly installPwa?: boolean; // optional: a required exported field promotes changed-tsc to the full repo + PWA check
  /** `lane` (default) = the guardian's room for `lane` bounds the launches · `requester` = the requester already holds the
   *  capacity (the land tick counts open land-run jobs against the guardian's land slot cap) — the desk launches at once on the
   *  runner host (the job's own heavy steps go remote by themselves) and never asks the guardian to scale for it. */
  readonly room: 'lane' | 'requester';
  /** LAND-REHOME-NO-REGATE-GREEN: a requester's most share (0–1] of this kind's lane while another requester's job of the kind waits
   *  (`requester_share_max: { land-graph-rehome: 0.5 }`) — work-conserving: alone in the queue it takes every slot · absent = none. */
  readonly requesterShareMax?: Readonly<Record<string, number>>;
  /** JUDGE-RECEIPT-LANE-SHARE: the share (0–1] of this kind's lane that landed PRs (`merged=true`) get while open PRs also wait · absent = none. */
  readonly landedShareMin?: number;
  /** LANDED-CHECKS-READ-THEIR-LANDING: at most this many checks of landed PRs start in one pass · absent = no bound. */
  readonly landedStartsMax?: number;
  /** Of the places open PRs get, the part for the train's new checks while a first check waits too. Absent = the train's go first. */
  readonly trainShare?: number;
  /** PREGATE-REREQUEST-INTENT-TOKEN: the params that say WHY a requester wants a new run of a job it asked before
   *  (`reask_tokens: [regate, infra_retry]`). A re-ask carrying none of them has no stated intent — a same-head GREEN answers it. */
  readonly reaskTokens?: readonly string[];
  /** LAND-REHOME-NO-REGATE-GREEN: a queued job older than this (minutes since queuedAt) is expired by the desk (cancelled by GATE-DESK
   *  · the requester asks again if it still needs it) — a phase-held job never expires · absent = no age bound. */
  readonly queuedMaxMin?: number;
  /** PREGATE-STALE-HEAD-AUTOCANCEL: a live job of this kind (params pr ⊕ head) whose PR moved to another head or left the open set
   *  (merged · closed) is cancelled by the desk — read from the shared open-PR snapshot · unreadable = nothing cancelled. */
  readonly cancelStaleHead?: boolean;
  /** HELD-WAITS-FOR-ITS-CHECK: requesters whose job keeps its place and does not run while a land hold stands on its PR. Another one's asking makes it run. */
  readonly heldWaits?: readonly string[];
  /** Keep only the latest queued main pin per kind, PR and head; running pins finish. */
  readonly supersedeQueuedMain?: boolean;
  readonly supersedeQueuedFacts?: boolean;
  /** Runs of this kind start at least this many seconds apart on the runner host (a shared checkout's fetch) · 0 = none. */
  readonly staggerSec: number;
  /** Only a machine that reports at least this much memory in all (GB) takes this kind; one whose total is unknown does not. */
  readonly hostTotalGbMin?: number;
  /** WORKSPACE-BY-NEED (대표 12-02 13:3x): `none` (default) = the run keeps the runner's cwd and TMPDIR · `scratch` = one temp
   *  folder for this run (<hands>/_jobs/<key>-XXXXXX · TMPDIR) removed when it ends. The requester's name never makes a folder. */
  readonly workspace: 'none' | 'scratch';
}
export interface DeskPolicy {
  readonly admission?: { laneCap: number; kindCaps: Readonly<Record<string, number>>; newPerTick: number; loadPerCore: number; startsTogether?: { n: number; sec: number } };
  readonly overrunMultiplier: number; readonly lostGraceMin: number; readonly keepDoneMin: number; readonly archiveAfterDays?: number; readonly submitPerTickMax: number;
  /** GATE-DESK-LAUNCH-ZERO: a lane with room > 0 and launchable jobs queued that launches 0 for this many desk passes in a
   *  row is one incident (run doctor card) · null (absent in the yaml) = no incident. */
  readonly launchZeroTicksMax: number | null;
  /** NOBODY-TOOK-IT-IS-SAID: a kind whose free waiting work no machine really takes for this long is said once to its owner · null (absent) = never. */
  readonly nobodyTookMin?: number | null;
  /** DESK-PASS-COUNTS-RUNNERS-ONCE: the part of a pass that asking remote runs for their results may take · null (absent) = no bound. */
  readonly collectSecMax?: number | null;
  /** DESK-PASS-ENDS-IN-TIME: a pass starts nothing more after this, writes its report and leaves the rest to the next one · null (absent) = no bound. */
  readonly passSecMax?: number | null;
  /** DESK-PLACES-EVERY-PASS: what reading and collecting may not take from handing out checks · null (absent) = nothing kept. */
  readonly placeSec?: number | null;
  readonly zeroSuccess?: { readonly windowMin: number; readonly minRuns: number; readonly ownerDomain: string };
  readonly standstillMin?: number;
  readonly backgroundStandstillMin?: number;
  /** A light check that waits for its PR's file list longer than this is named in the desk's status line · absent = never. */
  readonly fileListLateMin?: number;
  /** GATE-DESK-INFRA-REQUEUE: an infra outcome (failed «infra …» · lost «runner pid … gone» — nothing was measured) goes back to
   *  the queue by the desk itself, on another host first, up to this many times per job · 0 (absent in the yaml) = off. */
  readonly infraRequeueMax?: number;
  readonly droppedGreenInfraRequeueMax?: number;
  readonly judgeBodyRetries?: number;
  /** Only infra outcomes that ended this recently are re-queued by the desk (an old head's dead job stays as it is). */
  readonly infraRequeueWindowMin?: number;
  readonly runnerLossWindowMin?: number;
  /** GATE-DESK-AVOID-SOFT: avoid_hosts is a preference — a job queued this long runs on an avoided host with room · null = hard. */
  readonly avoidSoftAfterMin?: number | null;
  /** DESK-LEAVES-A-BUSY-HOST: minutes a job is not sent again to a host that refused it as busy · null = sent again at once, as before. */
  readonly busyRestMin?: number | null;
  /** SLOW-HOST-LEFT-OUT-OF-CHECKS: hosts that start no landing check and no check after a landing. Their other work goes on. */
  readonly checksLeaveOut?: ReadonlySet<string>;
  /** …except a host this job failed on this many times (params.avoid_log) — that host stays out. */
  readonly avoidHardStrikes?: number;
  /** GB of the memory box of a check that went over it before (desk.memory_again_gb). */
  readonly memoryAgainGb?: number;
  readonly runnerLossHoldCount?: number;
  /** PREGATE-DESK-KPI-CORE-PROOF: the lookback windows (minutes) of the pregate KPI row · the first is the one the KPI tree reads · absent = no row. */
  readonly pregateKpiWindowsMin?: readonly number[];
  /** DESK-TAKES-BACK-FROM-A-SILENT-SERVER: a check whose server gives no answer this long and this often goes to another one · absent = it waits. */
  readonly hostSilent?: { readonly min: number; readonly looks: number };
}
export interface JobKinds { readonly kinds: ReadonlyMap<string, JobKind>; readonly desk: DeskPolicy }

export interface JobResult { readonly rc: number | null; readonly rejection?: 'brain-key-unavailable'; readonly why?: string; readonly outTail?: string; readonly receiptPath?: string; readonly simHead?: string; readonly disposition?: 'no-brain-road'; readonly killedChecks?: readonly string[]; /** SAME-ANSWER-TWICE-STOPS: why nothing was measured, when the server is not the reason */ readonly stoppedWhy?: string; readonly solverOutcome?: 'no-brain-road' | 'not-measured' }
export function readBrainKeyRejections(raw: string | undefined): Array<{ host: string; at: string }> {
  try {
    const rows: unknown = JSON.parse(raw ?? '[]');
    return Array.isArray(rows) ? rows.filter((r): r is { host: string; at: string } => !!r && typeof r.host === 'string' && typeof r.at === 'string' && Number.isFinite(Date.parse(r.at))) : [];
  } catch { return []; }
}
export interface JobCancellation { readonly by: string; readonly why?: string }
export interface Job {
  /** File-derived requirement for this PR/head, retained across snapshot outages. */
  readonly requiredHostTag?: string;
  readonly schema: number;
  readonly key: string;
  readonly kind: string;
  readonly by: string;
  readonly params: Readonly<Record<string, string>>;
  readonly status: JobStatus;
  readonly attempt: number;
  readonly submittedAt: string;
  readonly queuedAt: string;
  readonly updatedAt: string;
  readonly host?: string;
  readonly hostMemGb?: number;
  readonly killedMemHosts?: Readonly<Record<string, readonly string[]>>;
  /** When a host last refused this job as busy. */
  readonly busyAt?: Readonly<Record<string, string>>;
  /** Hosts that ended with the same `stoppedWhy`. */
  readonly stoppedHosts?: Readonly<Record<string, readonly string[]>>;
  readonly slot?: 'express' | 'standard';
  readonly remoteRun?: { id: string; launchingUntilMs?: number; transport?: 'ssh' | 'pull' | 'gateway'; delta: import('../../cli/receipt-delta.js').PregateDeltaLink | null; lastConfirmedAt?: string; lastPollErrorAt?: string; lastPollError?: string; hostLeaseId?: string;
    /** DESK-TAKES-BACK-FROM-A-SILENT-SERVER: since when its server gives no answer, and how often it was asked. */
    silent?: { sinceMs: number; looks: number } };
  /** Queued landed PRs whose own check runs on this job's trip, after it. */
  readonly riders?: ReadonlyArray<{ readonly key: string; readonly pr: string; readonly head: string; readonly landing?: string }>;
  /** Whether the landing commit changed C# files, as it was read once (landed-files.ts). */
  readonly landedCsharp?: { readonly landing: string; readonly csharp: boolean };
  /** Not green on another job's trip: it waits for a run of its own. */
  readonly rodeRed?: true;
  readonly runner?: { readonly host: string; readonly pid: number | null; readonly pgid?: number; readonly identity?: string; readonly born?: string; readonly askedAt?: string; readonly state?: 'cancel-pending' };
  readonly startedAt?: string;
  readonly endedAt?: string;
  readonly cancellation?: JobCancellation;
  readonly result?: JobResult;
  /** The kind's timeout_min when it was submitted — a desk that does not know the kind (version skew · a retired kind) reaps
   *  by this instead of guessing. Absent on jobs written before 12-07. */
  readonly timeoutMin?: number;
  /** GATE-DESK-INFRA-REQUEUE: attempts that ended in an infra outcome (they never count against max_attempts). */
  readonly infraAttempts?: number;
  /** Measured reds in a row before this try, the first of them, and when the job was last asked for while it waited (red-wait.ts). */
  readonly reds?: number; readonly redSince?: string; readonly askedAt?: string;
  readonly judgeBody?: boolean;
}

/** GATE-DESK-INFRA-REQUEUE: did this terminal job end without a measurement? failed «infra …» (push · checkout · invalid
 *  commit on the host) or lost «runner pid … gone» (the runner process died — not a timeout). A timeout, a red rc and a
 *  launch failure are not infra outcomes. Pure. */
/** Why of a cheap check that ran out of time. A new main is a new job, so the PR is asked again then. */
export const CHEAP_TIMED_OUT = 'cheap-check ran out of time';
/** A step was killed when it ended with a kill signal or shell kill exit (137 = SIGKILL, 143 = SIGTERM). Pure. */
export function stepWasKilled(step: { readonly exit?: number | null; readonly signal?: string | null }): boolean {
  if (typeof step.signal === 'string' && /^SIG[A-Z0-9]+$/u.test(step.signal)) return true;
  return step.exit === 137 || step.exit === 143;
}

export function isInfraOutcome(j: Pick<Job, 'status' | 'result'>): boolean {
  const why = j.result?.why ?? '';
  return (j.status === 'failed' && /^infra /u.test(why)) || (j.status === 'lost' && /^runner pid \S+ gone$/u.test(why));
}

const shareMap = (v: unknown, at: string): Record<string, number> => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error(`job-kinds.yaml: ${at} must map requester → share`);
  const out: Record<string, number> = {};
  for (const [by, n] of Object.entries(v as Record<string, unknown>)) {
    if (typeof n !== 'number' || !Number.isFinite(n) || n <= 0 || n > 1) throw new Error(`job-kinds.yaml: ${at}.${by} must be a share in (0, 1]`);
    out[by] = n;
  }
  return out;
};

/** A same-head receipt as the desk's answer check reads it (kit/receipt findSameHeadPregateReceipt · newest first). */
export interface SameHeadReceipt { readonly dir: string; readonly mtimeMs: number | null; readonly localRaw: boolean }
/** PREGATE-REREQUEST-INTENT-TOKEN: does the ask carry a reason token the kind declares (a new run on purpose)? Pure. */
export const carriesReaskToken = (params: Readonly<Record<string, string>>, tokens: readonly string[]): boolean => tokens.some((t) => !!params[t]);
/** The job was asked before: its queue time moved past the first ask (submit requeue · infra requeue) or it is past attempt 1. */
const isReAsk = (job: { readonly submittedAt: string; readonly queuedAt?: string; readonly attempt?: number }): boolean => {
  const first = Date.parse(job.submittedAt); const queued = job.queuedAt === undefined ? NaN : Date.parse(job.queuedAt);
  return (job.attempt ?? 1) > 1 || (Number.isFinite(first) && Number.isFinite(queued) && queued > first);
};
const sameHeadOf = (params: Readonly<Record<string, string>>, find: (pr: number, head: string) => SameHeadReceipt | null): SameHeadReceipt | null => {
  const pr = Number(params.pr); const head = params.head ?? '';
  if (!Number.isSafeInteger(pr) || pr <= 0 || !/^[0-9a-f]{40}$/u.test(head)) return null;
  const r = find(pr, head);
  return r && r.localRaw ? r : null; // a GREEN whose raw is not readable here (stranded twin · LAND-RECEIPT-REHOME) answers nothing
};
const receiptFile = (r: SameHeadReceipt): string => `${r.dir.replace(/\/+$/u, '')}/receipt.json`;
/**
 * LAND-REHOME-NO-REGATE-GREEN (12-15 03:18 KST: a supply re-gate for #46485 asked at 02:17 «no same-head receipt» launched on msb1
 * 23 min after a GREEN for that head landed by another path — the desk never looked again). Pure: the receipt that already answers a
 * queued pregate-light, with its focused raw beside it (readable here, not a stranded twin LAND-RECEIPT-REHOME re-gates). The security
 * re-gate always runs (RECEIPT-SOURCE-REGATE wants a new receipt with its digest). null = launch.
 *  - PREGATE-REREQUEST-INTENT-TOKEN: a RE-ASK (the job was asked before) that carries none of the kind's `reaskTokens` states no
 *    reason for a new run → a same-head GREEN answers it whatever its time, for every requester (no requester branch). A token re-ask
 *    (regate · infra_retry) keeps the r1 rule below.
 *  - r1 (first ask · token re-ask): the CURRENT ask — a GREEN written AFTER it answers it; one written before it is not an answer
 *    (the requester asked again after it, on purpose).
 */
export function answeredBySameHead(job: Pick<Job, 'kind' | 'params' | 'submittedAt'> & { readonly queuedAt?: string; readonly attempt?: number }, find: (pr: number, head: string) => SameHeadReceipt | null, reaskTokens: readonly string[] = []): { receipt: string; why: string } | null {
  if (job.kind !== 'pregate-light' || job.params.regate === 'security' || job.params.regate?.startsWith('host-environment:') || job.params.regate?.startsWith('dropped-green:')) return null;
  const r = sameHeadOf(job.params, find);
  if (!r) return null;
  const name = r.dir.split('/').pop();
  if (isReAsk(job) && !carriesReaskToken(job.params, reaskTokens)) {
    return { receipt: receiptFile(r), why: `same-head GREEN ${name} answers a re-ask with no reason token (${reaskTokens.join(' · ') || 'none declared'})` };
  }
  const askedAt = job.queuedAt ?? job.submittedAt;
  const asked = Date.parse(askedAt);
  if (r.mtimeMs === null || !Number.isFinite(asked) || r.mtimeMs <= asked) return null;
  return { receipt: receiptFile(r), why: `same-head GREEN ${name} written ${new Date(r.mtimeMs).toISOString()} after the ask ${askedAt}` };
}

/**
 * PREGATE-REREQUEST-INTENT-TOKEN (C3 · 12-16 #46480 head 2c8efc16: OP cancelled the rehome duplicate at 04:13 → COS asked the same key
 * again at 04:3x with no token → a second run of a head that already had a GREEN): the REQUESTER reads the same-head receipt before it
 * asks. A tokenless ask for a job the desk already knows (cancelled · done · lost — a re-ask) whose head has a GREEN readable here is
 * answered by that GREEN — nothing is queued. A token ask · a first ask · a head without a readable GREEN is a normal submit. Pure over the store.
 * PREGATE-REREQUEST-TOKEN-STALE-GREEN-FU (#46839 post-review must ①): the ask time is THIS request (`nowMs`), not the earlier job's
 * queuedAt — a GREEN written between the earlier ask and this token ask is not an answer (the requester asked again after it, on
 * purpose: regate · infra_retry run).
 */
export function receiptAnswersAsk(store: DeskStore, kinds: JobKinds, input: { kind: string; by: string; params: Readonly<Record<string, string>> }, find: (pr: number, head: string) => SameHeadReceipt | null, nowMs: number): { receipt: string; why: string; job: Job } | null {
  const kind = kinds.kinds.get(input.kind);
  if (!kind?.reaskTokens?.length) return null;
  const cur = store.read(launchKey(kind, input.params));
  if (!cur || !TERMINAL.has(cur.status)) return null;
  const a = answeredBySameHead({ kind: kind.id, params: input.params, submittedAt: cur.submittedAt, queuedAt: iso(nowMs), attempt: cur.attempt + 1 }, find, kind.reaskTokens);
  return a ? { ...a, job: cur } : null;
}

/** The answer record of one ask: the earlier job's key ⊕ the asker ⊕ the earlier attempt (one answer per asker per earlier result). */
export const answerKeyOf = (key: string, by: string, attempt: number): string => `${key}-ans-${by}-a${attempt}`;

/**
 * PREGATE-REREQUEST-TOKEN-STALE-GREEN-FU (#46839 post-review must ②): the requester's door records an answered ask as THE ASKER's
 * finished job — done · rc 0 · the receipt · by = the asker — so `eln job submit` never reports a cancelled / failed job as answered
 * and `eln job collect --by <asker>` returns the answer once. r1 must1: the answer is its OWN record (answerKeyOf) — the earlier job
 * stays as it is, so its requester still collects its failed / cancelled result once. The same ask again returns the same answer
 * record (idempotent · no second collect). The check runs again under the job's lock (a submit or a dispatch between the read and the
 * write wins). null = not answered → a normal submit.
 */
export function answerAskFromReceipt(store: DeskStore, kinds: JobKinds, input: { kind: string; by: string; params: Readonly<Record<string, string>> }, find: (pr: number, head: string) => SameHeadReceipt | null, nowMs: number): { receipt: string; why: string; job: Job } | null {
  const kind = kinds.kinds.get(input.kind);
  if (!kind?.reaskTokens?.length || !SAFE.test(input.by)) return null;
  if (!receiptAnswersAsk(store, kinds, input, find, nowMs)) return null;
  return store.withLock(launchKey(kind, input.params), () => {
    const a = receiptAnswersAsk(store, kinds, input, find, nowMs);
    if (!a) return null;
    enforceReviewHold(store, input, a.job.key);
    const cur = a.job; const now = iso(nowMs);
    const key = answerKeyOf(cur.key, input.by, cur.attempt);
    const known = store.read(key);
    if (known) return { receipt: known.result?.receiptPath ?? a.receipt, why: a.why, job: known };
    const job: Job = { schema: GATE_DESK_SCHEMA, key, kind: cur.kind, by: input.by, params: { ...cur.params, ...input.params }, status: 'done', attempt: 1,
      submittedAt: now, queuedAt: now, updatedAt: now, endedAt: now, result: { rc: 0, why: `answered: ${a.why}`.slice(0, 300), receiptPath: a.receipt } };
    store.write(job);
    store.event({ ev: 'answered', key, of: cur.key, kind: job.kind, by: input.by, receipt: a.receipt, why: a.why.slice(0, 200), was: cur.status, door: 'submit' });
    return { receipt: a.receipt, why: a.why, job };
  });
}

// ── kinds (YAML) ─────────────────────────────────────────────────────────────────────────────────────────────────────
const posInt = (v: unknown, at: string): number => {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) throw new Error(`job-kinds.yaml: ${at} must be a non-negative number`);
  return v;
};
const hostsText = (v: unknown, at: string): string => {
  if (v !== undefined && v !== null && typeof v !== 'string') throw new Error(`job-kinds.yaml: ${at} must be host names`);
  return v ?? '';
};
const intOf = (v: unknown, at: string): number => {
  const n = posInt(v, at);
  if (!Number.isInteger(n)) throw new Error(`job-kinds.yaml: ${at} must be a whole number`);
  return n;
};
const boolFlag = (v: unknown, at: string): boolean => {
  if (v === undefined) return false;
  if (typeof v !== 'boolean') throw new Error(`job-kinds.yaml: ${at} must be true or false`);
  return v;
};
const reaskTokens = (v: unknown, at: string): readonly string[] => {
  if (!Array.isArray(v) || !v.length || !v.every((t) => typeof t === 'string' && /^[a-z][a-z0-9_]*$/u.test(t))) throw new Error(`job-kinds.yaml: ${at} must list param names`);
  return [...new Set(v as string[])];
};
const addresses = (v: unknown, at: string): readonly string[] => {
  if (!Array.isArray(v) || !v.every((a) => typeof a === 'string' && SAFE.test(a))) throw new Error(`job-kinds.yaml: ${at} must list addresses`);
  return v as string[];
};
/** DESK-SCENE-INSTALL-PWA: does a remote run of this job kind install apps/pwa deps? Read from the kinds pack only. Pure. */
export const remoteInstallPwa = (kinds: JobKinds, kind: string): boolean => kinds.kinds.get(kind)?.installPwa === true;
/** Parse graphs/policies/job-kinds.yaml — a malformed pack throws (no silent default). */
export function parseJobKinds(text: string): JobKinds {
  const doc = parseYaml(text, { merge: true }) as Record<string, unknown> | null;
  if (!doc || doc.version !== 1 || !doc.kinds || typeof doc.kinds !== 'object') throw new Error('job-kinds.yaml: version 1 with kinds: required');
  const kinds = new Map<string, JobKind>();
  for (const [id, raw] of Object.entries(doc.kinds as Record<string, Record<string, unknown>>)) {
    if (!/^[a-z][a-z0-9-]*$/u.test(id)) throw new Error(`job-kinds.yaml: kind id ${id} is not [a-z0-9-]`);
    const dedupe = raw.dedupe;
    if (!Array.isArray(dedupe) || !dedupe.length || !dedupe.every((d) => typeof d === 'string')) throw new Error(`job-kinds.yaml: ${id}.dedupe must list param names`);
    if (typeof raw.lane !== 'string' || !raw.lane) throw new Error(`job-kinds.yaml: ${id}.lane required`);
    if (raw.required_host_tag !== undefined && (typeof raw.required_host_tag !== 'string' || !raw.required_host_tag.trim())) throw new Error(`job-kinds.yaml: ${id}.required_host_tag must be a non-empty string`);
    if (raw.excluded_host_tag !== undefined && (typeof raw.excluded_host_tag !== 'string' || !raw.excluded_host_tag.trim())) throw new Error(`job-kinds.yaml: ${id}.excluded_host_tag must be a non-empty string`);
    const express = raw.express as { slots?: unknown; paths?: unknown } | undefined;
    if (express && (!Array.isArray(express.paths) || !express.paths.length || !express.paths.every((p) => typeof p === 'string' && p.length > 0))) throw new Error(`job-kinds.yaml: ${id}.express.paths must list prefixes`);
    kinds.set(id, { id, ...(typeof raw.required_host_tag === 'string' ? { requiredHostTag: raw.required_host_tag } : {}), ...(typeof raw.excluded_host_tag === 'string' ? { excludedHostTag: raw.excluded_host_tag } : {}), ...(express ? { express: { slots: intOf(express.slots, `${id}.express.slots`), paths: express.paths as string[] } } : {}), dedupe, lane: raw.lane, slots: Math.max(1, posInt(raw.slots, `${id}.slots`)), timeoutMin: posInt(raw.timeout_min, `${id}.timeout_min`),
      ...(boolFlag(raw.roster_priority, `${id}.roster_priority`) ? { rosterPriority: true } : {}),
      ...(raw.background_max === undefined ? {} : { backgroundMax: Math.max(1, intOf(raw.background_max, `${id}.background_max`)) }),
      priority: posInt(raw.priority, `${id}.priority`), minShare: posInt(raw.min_share, `${id}.min_share`), retryAfterMin: posInt(raw.retry_after_min, `${id}.retry_after_min`),
      maxAttempts: Math.max(1, posInt(raw.max_attempts, `${id}.max_attempts`)), hostRegistry: raw.host_registry === true, wired: raw.wired !== false, installPwa: boolFlag(raw.install_pwa, `${id}.install_pwa`), infraRequeue: boolFlag(raw.infra_requeue, `${id}.infra_requeue`),
      staggerSec: raw.stagger_sec === undefined ? 0 : posInt(raw.stagger_sec, `${id}.stagger_sec`),
      ...(raw.host_total_gb_min === undefined ? {} : { hostTotalGbMin: Math.max(1, posInt(raw.host_total_gb_min, `${id}.host_total_gb_min`)) }),
      ...(raw.requester_share_max === undefined ? {} : { requesterShareMax: shareMap(raw.requester_share_max, `${id}.requester_share_max`) }),
      ...(raw.landed_share_min === undefined ? {} : { landedShareMin: shareMap({ landed: raw.landed_share_min }, `${id}.landed_share_min`).landed }),
      ...(raw.landed_starts_max === undefined ? {} : { landedStartsMax: Math.max(1, posInt(raw.landed_starts_max, `${id}.landed_starts_max`)) }),
      ...(raw.train_share === undefined ? {} : { trainShare: shareMap({ train: raw.train_share }, `${id}.train_share`).train }),
      ...(raw.red_wait === undefined ? {} : { redWait: redWaitRule(raw.red_wait, `${id}.red_wait`) }),
      ...(raw.reask_tokens === undefined ? {} : { reaskTokens: reaskTokens(raw.reask_tokens, `${id}.reask_tokens`) }),
      ...(boolFlag(raw.cancel_stale_head, `${id}.cancel_stale_head`) ? { cancelStaleHead: true } : {}),
      ...(raw.held_waits === undefined ? {} : { heldWaits: addresses(raw.held_waits, `${id}.held_waits`) }),
      ...(boolFlag(raw.supersede_queued_main, `${id}.supersede_queued_main`) ? { supersedeQueuedMain: true } : {}),
      ...(boolFlag(raw.supersede_queued_facts, `${id}.supersede_queued_facts`) ? { supersedeQueuedFacts: true } : {}),
      ...(raw.queued_max_min === undefined ? {} : { queuedMaxMin: Math.max(1, intOf(raw.queued_max_min, `${id}.queued_max_min`)) }),
      ...(raw.overdue_min === undefined ? {} : { overdueMin: posInt(raw.overdue_min, `${id}.overdue_min`) }),
      room: raw.room === undefined || raw.room === 'lane' ? 'lane' : raw.room === 'requester' ? 'requester' : (() => { throw new Error(`job-kinds.yaml: ${id}.room must be lane | requester`); })(),
      workspace: raw.workspace === undefined || raw.workspace === 'none' ? 'none' : raw.workspace === 'scratch' ? 'scratch' : (() => { throw new Error(`job-kinds.yaml: ${id}.workspace must be none | scratch`); })() });
  }
  const d = (doc.desk ?? {}) as Record<string, unknown>;
  let zeroSuccess: DeskPolicy['zeroSuccess'];
  if (['zero_success_window_min', 'zero_success_min_runs', 'zero_success_owner_domain'].some(key => d[key] !== undefined)) {
    const windowMin = intOf(d.zero_success_window_min, 'desk.zero_success_window_min');
    const minRuns = intOf(d.zero_success_min_runs, 'desk.zero_success_min_runs');
    const ownerDomain = d.zero_success_owner_domain;
    if (!windowMin || !minRuns || typeof ownerDomain !== 'string' || !ownerDomain.trim()) {
      throw new Error('job-kinds.yaml: desk zero-success needs a positive window, a positive run count and a liaison domain');
    }
    zeroSuccess = { windowMin, minRuns, ownerDomain };
  }
  if (typeof d.overrun_multiplier !== 'number' || !Number.isFinite(d.overrun_multiplier) || d.overrun_multiplier < 1) throw new Error('job-kinds.yaml: desk.overrun_multiplier must be a finite number >= 1');
  return { kinds, desk: { overrunMultiplier: d.overrun_multiplier, ...(zeroSuccess ? { zeroSuccess } : {}), lostGraceMin: posInt(d.lost_grace_min, 'desk.lost_grace_min'), keepDoneMin: posInt(d.keep_done_min, 'desk.keep_done_min'), ...(d.archive_after_days === undefined ? {} : { archiveAfterDays: Math.max(1, intOf(d.archive_after_days, 'desk.archive_after_days')) }), submitPerTickMax: posInt(d.submit_per_tick_max, 'desk.submit_per_tick_max'),
    ...(d.admission === undefined ? {} : { admission: (() => {
      const a = d.admission as Record<string, unknown>;
      const clamp = (n: unknown, name: string) => Math.max(1, Math.min(256, intOf(n, `desk.admission.${name}`)));
      return { laneCap: clamp(a.lane_cap, 'lane_cap'), newPerTick: clamp(a.new_per_tick, 'new_per_tick'),
        ...(a.starts_together === undefined ? {} : { startsTogether: { n: clamp(a.starts_together, 'starts_together'), sec: posInt(a.starts_together_sec, 'desk.admission.starts_together_sec') } }),
        loadPerCore: Math.max(0.1, Math.min(8, posInt(a.load_per_core, 'load_per_core'))),
        kindCaps: Object.fromEntries(Object.entries((a.kind_caps ?? {}) as Record<string, unknown>).map(([k, v]) => [k, clamp(v, k)])) };
    })() }),
    ...(d.standstill_min === undefined ? {} : { standstillMin: Math.max(1, posInt(d.standstill_min, 'desk.standstill_min')) }),
    ...(d.file_list_late_min === undefined ? {} : { fileListLateMin: Math.max(1, posInt(d.file_list_late_min, 'desk.file_list_late_min')) }),
    ...(d.background_standstill_min === undefined ? {} : { backgroundStandstillMin: Math.max(1, posInt(d.background_standstill_min, 'desk.background_standstill_min')) }),
    launchZeroTicksMax: d.launch_zero_ticks_max === undefined ? null : Math.max(1, posInt(d.launch_zero_ticks_max, 'desk.launch_zero_ticks_max')),
    nobodyTookMin: d.nobody_took_min === undefined ? null : Math.max(1, posInt(d.nobody_took_min, 'desk.nobody_took_min')),
    collectSecMax: d.collect_sec_max === undefined ? null : posInt(d.collect_sec_max, 'desk.collect_sec_max'),
    ...(d.host_silent_min === undefined ? {} : { hostSilent: { min: Math.max(1, posInt(d.host_silent_min, 'desk.host_silent_min')), looks: Math.max(2, posInt(d.host_silent_looks, 'desk.host_silent_looks')) } }), // one lost connection is never enough
    placeSec: d.place_sec === undefined ? null : posInt(d.place_sec, 'desk.place_sec'),
    passSecMax: d.pass_sec_max === undefined ? null : posInt(d.pass_sec_max, 'desk.pass_sec_max'),
    judgeBodyRetries: d.judge_body_retries === undefined ? undefined : intOf(d.judge_body_retries, 'desk.judge_body_retries'),
    infraRequeueMax: d.infra_requeue_max === undefined ? 0 : intOf(d.infra_requeue_max, 'desk.infra_requeue_max'),
    droppedGreenInfraRequeueMax: d.dropped_green_infra_requeue_max === undefined ? 0 : intOf(d.dropped_green_infra_requeue_max, 'desk.dropped_green_infra_requeue_max'),
    infraRequeueWindowMin: d.infra_requeue_window_min === undefined ? 0 : intOf(d.infra_requeue_window_min, 'desk.infra_requeue_window_min'),
    runnerLossWindowMin: d.runner_loss_window_min === undefined ? 0 : intOf(d.runner_loss_window_min, 'desk.runner_loss_window_min'),
    busyRestMin: d.busy_rest_min === undefined ? null : intOf(d.busy_rest_min, 'desk.busy_rest_min'),
    checksLeaveOut: new Set(hostsText(d.checks_leave_out, 'desk.checks_leave_out').toLowerCase().split(/[\s,]+/u).filter(Boolean)),
    avoidSoftAfterMin: d.avoid_soft_after_min === undefined ? null : intOf(d.avoid_soft_after_min, 'desk.avoid_soft_after_min'),
    ...(d.memory_again_gb === undefined ? {} : { memoryAgainGb: Math.max(1, intOf(d.memory_again_gb, 'desk.memory_again_gb')) }),
    avoidHardStrikes: d.avoid_hard_strikes === undefined ? 2 : Math.max(1, intOf(d.avoid_hard_strikes, 'desk.avoid_hard_strikes')),
    runnerLossHoldCount: d.runner_loss_hold_count === undefined ? 0 : intOf(d.runner_loss_hold_count, 'desk.runner_loss_hold_count'),
    ...(d.pregate_kpi_windows_min === undefined ? {} : { pregateKpiWindowsMin: (() => {
      const w = d.pregate_kpi_windows_min;
      if (!Array.isArray(w) || !w.length) throw new Error('job-kinds.yaml: desk.pregate_kpi_windows_min must list window minutes');
      return w.map((m, i) => Math.max(1, intOf(m, `desk.pregate_kpi_windows_min[${i}]`)));
    })() }) } };
}

const stable = (v: unknown): string => {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`;
  return `{${Object.keys(v as object).sort().map((k) => `${JSON.stringify(k)}:${stable((v as Record<string, unknown>)[k])}`).join(',')}}`;
};
/** launchKey = <kind>-<sha256(kind ⊕ the dedupe params)[0..16]> — the same request is the same job, across processes and restarts. */
export function launchKey(kind: JobKind, params: Readonly<Record<string, string>>): string {
  const picked: Record<string, string> = {};
  for (const field of kind.dedupe) {
    const optional = field.endsWith('?');
    const name = optional ? field.slice(0, -1) : field;
    const v = params[name];
    if (optional && !v) continue;
    if (typeof v !== 'string' || !v) throw new Error(`job ${kind.id}: param ${name} is required (dedupe)`);
    picked[name] = v;
  }
  return `${kind.id}-${createHash('sha256').update(`${kind.id}\0${stable(picked)}`).digest('hex').slice(0, 16)}`;
}

// ── store (file ledger · schema 1) ─────────────────────────────────────────────────────────────────────────────────────
export interface DeskStore {
  readonly root: string;
  read(key: string): Job | null;
  write(job: Job): void;
  list(prefix?: string): Job[];
  /** Whether the most recent scan skipped a job it could not read. */
  unreadJobs?(): boolean;
  /** Queued and running jobs only. Reads the open index, not the thousands of finished files. */
  open(prefix?: string): Job[];
  remove(key: string): void;
  /** Move old terminal jobs out of jobs/ into archive/ while keeping receipts readable via read(). */
  archive?(jobs: readonly Job[]): number;
  /** Archived terminal jobs (optional filter by requester and kind). */
  archived?(by?: string, kind?: string): Job[];
  event(row: Record<string, unknown>): void;
  collected(by: string): Record<string, number>;
  setCollected(by: string, marks: Record<string, number>): void;
  /** One mutation at a time per key (O_EXCL lock file · a holder dead for > 30 s is broken). */
  /** Waits up to 10 s (longer on a busy machine) and then throws. `tries` = how many more looks after the first, 5 ms apart. */
  withLock<T>(key: string, fn: () => T, tries?: number): T;
}
const SAFE = /^[A-Za-z0-9._-]+$/u;
/** DESK-PASS-UNCHANGED-JOB-REREAD (12-22 live: 12,000 job files read 10 times in one pass — each launch added one more full read — so
 *  passes hit their 120 s limit and launched nothing): the text of a job file is kept per process and read again only when the file
 *  changed. Every write is a rename onto the name, so inode, time and size identify the text. Parsed anew on each read: callers never
 *  share an object. A full list drops the names that are gone. */
interface JobText { readonly ino: number; readonly mtimeMs: number; readonly size: number; readonly text: string }
const jobTexts = new Map<string, Map<string, JobText>>();
const reportedUnreadJobs = new Map<string, Set<string>>();
interface ArchiveIndex { readonly ino: number; readonly mtimeMs: number; readonly size: number; readonly byKey: ReadonlyMap<string, string> }
const archiveIndex = new Map<string, ArchiveIndex>();
const archiveEntryId = (j: Pick<Job, 'key' | 'attempt' | 'updatedAt'>): string => `${j.key}\0${j.attempt}\0${j.updatedAt}`;

function readArchiveMap(archiveFile: string): ReadonlyMap<string, string> {
  if (!existsSync(archiveFile)) { archiveIndex.delete(archiveFile); return new Map(); }
  const { ino, mtimeMs, size } = statSync(archiveFile);
  const cached = archiveIndex.get(archiveFile);
  if (cached && cached.ino === ino && cached.mtimeMs === mtimeMs && cached.size === size) return cached.byKey;
  const byKey = new Map<string, string>();
  for (const line of readFileSync(archiveFile, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      const row = JSON.parse(line) as { key?: unknown };
      if (typeof row?.key === 'string') byKey.set(row.key, line);
    } catch { /* ignore torn trailing line */ }
  }
  archiveIndex.set(archiveFile, { ino, mtimeMs, size, byKey });
  return byKey;
}

function readArchivedJob(archiveFile: string, key: string): Job | null {
  const raw = readArchiveMap(archiveFile).get(key);
  if (!raw) return null;
  try { return JSON.parse(raw) as Job; } catch { return null; }
}

function repairTornArchiveTail(archiveFile: string): void {
  if (!existsSync(archiveFile)) return;
  const buf = readFileSync(archiveFile);
  if (buf.length === 0 || buf[buf.length - 1] === 0x0a) return;
  const lastNl = buf.lastIndexOf(0x0a);
  truncateSync(archiveFile, lastNl >= 0 ? lastNl + 1 : 0);
  archiveIndex.delete(archiveFile);
}

export function fileDeskStore(root: string, nowMs: () => number = Date.now): DeskStore {
  const jobs = join(root, 'jobs'); const locks = join(root, 'locks'); const coll = join(root, 'collected');
  const archiveDir = join(root, 'archive'); const archiveFile = join(archiveDir, 'jobs.jsonl'); const pendingFile = join(archiveDir, 'pending.jsonl');
  // DESK-OPEN-INDEX: one empty file per open job. `.ready` = seeded from a full scan. The job file stays the only truth, so a leftover
  // mark is ignored on read. An older build writes open jobs without a mark: `.ready` carries the start of the last full scan, and a reader
  // of the open jobs also reads every unmarked file written since (12-23), so both builds see the same jobs while they run side by side.
  const marks = join(root, 'open'), ready = join(marks, '.ready');
  const ensure = (d: string) => { mkdirSync(d, { recursive: true }); };
  const atomic = (path: string, text: string) => { const tmp = `${path}.${process.pid}.tmp`; writeFileSync(tmp, text); renameSync(tmp, path); };
  const safe = (k: string) => { if (!SAFE.test(k)) throw new Error(`gate-desk: unsafe key ${k}`); return k; };
  const mark = (key: string) => { ensure(marks); writeFileSync(join(marks, safe(key)), ''); };
  const readAll = (names: readonly string[], full = false): Job[] => {
    const out: Job[] = [];
    const texts = jobTexts.get(jobs) ?? new Map<string, JobText>();
    jobTexts.set(jobs, texts);
    const reported = reportedUnreadJobs.get(jobs) ?? new Set<string>();
    reportedUnreadJobs.set(jobs, reported);
    if (full) {
      const live = new Set(names);
      for (const f of texts.keys()) if (!live.has(f)) texts.delete(f);
      for (const f of reported) if (!live.has(f)) reported.delete(f);
    }
    for (const f of names) {
      try {
        const path = join(jobs, f), { ino, mtimeMs, size } = statSync(path); // before the read: a write in between only costs a re-read
        let row = texts.get(f);
        if (!row || row.ino !== ino || row.mtimeMs !== mtimeMs || row.size !== size) texts.set(f, row = { ino, mtimeMs, size, text: readFileSync(path, 'utf8') });
        const job: unknown = JSON.parse(row.text);
        if (!job || typeof job !== 'object' || Array.isArray(job)) throw new Error('invalid job');
        const j = job as Job;
        if (typeof j.key !== 'string' || !j.key || typeof j.kind !== 'string' || !j.kind || typeof j.queuedAt !== 'string' || !j.queuedAt ||
            !['queued', 'running', 'done', 'failed', 'lost', 'cancelled'].includes(j.status) ||
            !j.params || typeof j.params !== 'object' || Array.isArray(j.params) ||
            (j.status === 'running' && (typeof j.host !== 'string' || !j.host.trim()))) throw new Error('invalid job');
        reported.delete(f);
        out.push(j);
      } catch (error) {
        if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
          texts.delete(f);
          reported.delete(f);
          continue;
        }
        if (!reported.has(f)) {
          reported.add(f);
          store.event({ ev: 'job-unreadable', file: f, why: (error instanceof Error ? error.message : String(error)).slice(0, 200) });
        }
      }
    }
    return out.sort((a, b) => a.queuedAt.localeCompare(b.queuedAt) || a.key.localeCompare(b.key));
  };
  const isOpen = (j: Job) => !TERMINAL.has(j.status);
  const readLive = (key: string): Job | null => { try { return JSON.parse(readFileSync(join(jobs, `${safe(key)}.json`), 'utf8')) as Job; } catch { return null; } };
  const scanned = (startMs: number) => { const at = new Date(startMs - 1000); utimesSync(ready, at, at); }; // not-policy: file times are coarser than the clock
  const store: DeskStore = {
    root,
    unreadJobs: () => false,
    read(key) { return readLive(key) ?? readArchivedJob(archiveFile, safe(key)); },
    archived(by, kind) {
      const out: Job[] = [];
      for (const raw of readArchiveMap(archiveFile).values()) {
        if (kind && !raw.includes(`"kind":"${kind}"`)) continue; // the archive only grows: parse no more of it than is asked for
        try {
          const j = JSON.parse(raw) as Job;
          if ((!by || j.by === by) && (!kind || j.kind === kind)) out.push(j);
        } catch { /* ignore invalid archived line */ }
      }
      return out.sort((a, b) => a.queuedAt.localeCompare(b.queuedAt) || a.key.localeCompare(b.key));
    },
    write(job) {
      ensure(jobs);
      if (isOpen(job)) mark(job.key); // before the job, so a crash leaves a spare mark and never an unmarked open job
      atomic(join(jobs, `${safe(job.key)}.json`), JSON.stringify(job, null, 1));
      if (!isOpen(job)) rmSync(join(marks, job.key), { force: true });
    },
    list(prefix = '') {
      if (!existsSync(jobs)) return [];
      const startMs = Date.now();
      const out = readAll(readdirSync(jobs).filter(f => f.startsWith(prefix) && f.endsWith('.json')), !prefix);
      if (!prefix && existsSync(ready)) {
        const known = new Set(readdirSync(marks));
        for (const j of out) if (isOpen(j) && !known.has(j.key)) mark(j.key);
        scanned(startMs);
      }
      return out;
    },
    open(prefix = '') {
      if (!existsSync(jobs)) return []; // a reader leaves no folder behind
      if (!existsSync(ready)) {
        const startMs = Date.now(), all = store.list().filter(isOpen);
        for (const j of all) mark(j.key);
        ensure(marks); writeFileSync(ready, ''); scanned(startMs);
        return all.filter(j => j.key.startsWith(prefix));
      }
      const since = statSync(ready).mtimeMs, marked = new Set(readdirSync(marks).filter(f => f !== '.ready' && f.startsWith(prefix)).map(f => `${f}.json`));
      const recent = readdirSync(jobs).filter(f => f.startsWith(prefix) && f.endsWith('.json') && !marked.has(f) && (statSync(join(jobs, f), { throwIfNoEntry: false })?.mtimeMs ?? 0) >= since);
      return readAll([...marked, ...recent]).filter(isOpen);
    },
    remove(key) { rmSync(join(marks, safe(key)), { force: true }); rmSync(join(jobs, `${safe(key)}.json`), { force: true }); rmSync(join(root, 'receipts', safe(key)), { recursive: true, force: true }); },
    archive(batch) {
      if (!batch.length && !existsSync(pendingFile)) return 0;
      return store.withLock('archive', () => {
        ensure(archiveDir);
        repairTornArchiveTail(archiveFile);
        const existingIds = (): Set<string> => {
          const ids = new Set<string>();
          for (const raw of readArchiveMap(archiveFile).values()) {
            try { ids.add(archiveEntryId(JSON.parse(raw) as Job)); } catch { /* skip */ }
          }
          return ids;
        };
        const unlinkArchived = (rows: readonly Job[]) => {
          for (const j of rows) {
            const live = readLive(j.key);
            if (!live || !TERMINAL.has(live.status) || (live.endedAt ?? live.updatedAt) !== (j.endedAt ?? j.updatedAt)) continue;
            rmSync(join(marks, safe(j.key)), { force: true });
            rmSync(join(jobs, `${safe(j.key)}.json`), { force: true });
          }
        };
        if (existsSync(pendingFile)) {
          const pendingRows: Job[] = [];
          for (const line of readFileSync(pendingFile, 'utf8').split('\n')) {
            if (!line.trim()) continue;
            try { pendingRows.push(JSON.parse(line) as Job); } catch { /* skip torn */ }
          }
          const seen = existingIds();
          const missing = pendingRows.filter((j) => !seen.has(archiveEntryId(j)));
          if (missing.length) {
            appendFileSync(archiveFile, `${missing.map((j) => JSON.stringify(j)).join('\n')}\n`);
            archiveIndex.delete(archiveFile);
          }
          unlinkArchived(pendingRows);
          rmSync(pendingFile, { force: true });
          store.event({ ev: 'archive-recovered', count: pendingRows.length, appended: missing.length });
        }
        const verified = batch.filter((j) => {
          const live = readLive(j.key);
          return !!live && TERMINAL.has(live.status) && (live.endedAt ?? live.updatedAt) === (j.endedAt ?? j.updatedAt);
        });
        if (!verified.length) return 0;
        const seen = existingIds();
        const toAppend = verified.filter((j) => !seen.has(archiveEntryId(j)));
        store.event({ ev: 'archive-start', count: verified.length });
        atomic(pendingFile, `${verified.map((j) => JSON.stringify(j)).join('\n')}\n`);
        if (toAppend.length) {
          appendFileSync(archiveFile, `${toAppend.map((j) => JSON.stringify(j)).join('\n')}\n`);
          archiveIndex.delete(archiveFile);
        }
        unlinkArchived(verified);
        rmSync(pendingFile, { force: true });
        store.event({ ev: 'archived', count: verified.length, appended: toAppend.length });
        return verified.length;
      });
    },
    event(row) { ensure(root); appendFileSync(join(root, 'events.jsonl'), `${JSON.stringify({ schema: GATE_DESK_SCHEMA, at: new Date(nowMs()).toISOString(), ...row })}\n`); },
    collected(by) { try { return JSON.parse(readFileSync(join(coll, `${safe(by)}.json`), 'utf8')) as Record<string, number>; } catch { return {}; } },
    setCollected(by, marks) { ensure(coll); atomic(join(coll, `${safe(by)}.json`), JSON.stringify(marks)); },
    withLock(key, fn, tries = 2000) {   // not-policy: the wait every caller had, 2,000 looks
      ensure(locks);
      const path = join(locks, `${safe(key)}.lock`);
      for (let i = 0; ; i++) {
        try { writeFileSync(path, JSON.stringify({ pid: process.pid, at: nowMs() }), { flag: 'wx' }); break; }
        catch {
          let stale = false;
          try { const h = JSON.parse(readFileSync(path, 'utf8')) as { at: number }; stale = nowMs() - h.at > 30_000; } catch {
            // A competing creator can still be writing the lock. Never unlink a fresh or already replaced file.
            try { stale = Date.now() - statSync(path).mtimeMs > 30_000; } catch { /* raced an unlock, retry below */ } // not-policy: same lock break age
          }
          if (stale) { rmSync(path, { force: true }); continue; }
          if (i > tries) throw new Error(`gate-desk: lock ${key} busy`);
          Bun.sleepSync(5);
        }
      }
      try { return fn(); } finally { rmSync(path, { force: true }); }
    },
  };
  return store;
}

// ── verbs ──────────────────────────────────────────────────────────────────────────────────────────────────────────
const iso = (ms: number) => new Date(ms).toISOString();
const minutes = (n: number) => n * 60_000; // not-policy: unit conversion
export const archiveKeepMs = (desk: Pick<DeskPolicy, 'archiveAfterDays' | 'keepDoneMin'>): number =>
  desk.archiveAfterDays !== undefined ? desk.archiveAfterDays * 24 * 60 * 60_000 : minutes(desk.keepDoneMin); // not-policy: unit conversion
/** GATE-DESK-AVOID-SOFT: the failure log of a job — one host per failure the desk saw (a host twice = two strikes). */
const avoidLog = (log: string | undefined, host: string | undefined): Record<string, string> =>
  host ? { avoid_log: [...(log ?? '').split(',').map((h) => h.trim()).filter(Boolean), host].join(',') } : {};
const KILLED_HIGH_MEM_GB = 16;
const mergeKilledMemHosts = (cur: Job): Readonly<Record<string, readonly string[]>> | undefined => {
  const checks = cur.result?.killedChecks;
  if (!cur.host || typeof cur.hostMemGb !== 'number' || !Number.isFinite(cur.hostMemGb) || cur.hostMemGb < KILLED_HIGH_MEM_GB || !checks?.length) {
    return cur.killedMemHosts;
  }
  const next: Record<string, readonly string[]> = { ...cur.killedMemHosts };
  for (const check of checks) {
    next[check] = [...new Set([...(next[check] ?? []), cur.host])];
  }
  return next;
};
const mergeStoppedHosts = (cur: Job): Job['stoppedHosts'] => {
  const why = cur.result?.stoppedWhy;
  const keys = [...(why ? [why] : []), ...timeoutAttemptKeys(cur.result?.why ?? '')];
  if (!cur.host || !keys.length) return cur.stoppedHosts;
  const next = { ...cur.stoppedHosts };
  for (const key of keys) next[key] = [...new Set([...(next[key] ?? []), cur.host])];
  return next;
};

/** MEMORY-AGAIN-LARGER: the next try after «over N GB» gets a larger box; a landing check also does the step it stopped in a smaller way. */
function memoryRetryParams(cur: Pick<Job, 'kind' | 'result'>, desk: JobKinds['desk']): Record<string, string> {
  const over = (cur.kind === 'cheap-check' || cur.kind === 'pregate-light') && /^infra (?:cheap-check )?memory: .*\bover \d+ GB/u.test(cur.result?.why ?? '');
  return { ...(over && desk.memoryAgainGb ? { box_gb: String(desk.memoryAgainGb) } : {}), ...cheapMemoryRetryParams(cur) };
}
function cheapMemoryRetryParams(cur: Pick<Job, 'kind' | 'result'>): Record<string, string> {
  if (cur.kind !== 'cheap-check') return {};
  const step = /^infra cheap-check memory: ([a-z-]+) /u.exec(cur.result?.why ?? '')?.[1];
  if (!step) return {};
  if (step === 'coverage') return { skip_coverage: '1' };
  if (step === 'fixed' || step === 'affected' || step === 'baseline' || step === 'unsteady') return { group_size: '1' };
  return {};
}
/** Hosts a job still avoids after its soft window: the ones it failed on at least `strikes` times. Pure. */
export function hardAvoidHosts(log: string | undefined, strikes: number): Set<string> {
  const n = new Map<string, number>();
  for (const h of (log ?? '').split(',').map((x) => x.trim()).filter(Boolean)) n.set(h, (n.get(h) ?? 0) + 1);
  return new Set([...n].filter(([, c]) => c >= strikes).map(([h]) => h));
}
const avoidHosts = (...lists: (string | undefined)[]): string[] => [...new Set(lists.flatMap((list) => (list ?? '').split(',').map((h) => h.trim()).filter(Boolean)))];
/** GATE-DESK-AVOID-SOFT ⊕ DESK-ROOM-AVOID-HONEST: the hosts one queued job may not take now — its avoid_hosts until the soft
 *  window, after it only the hosts it failed on avoid_hard_strikes times. Pure · the one rule dispatch (take) and the scale tick read. */
export function jobAvoidNow(job: Pick<Job, 'params' | 'queuedAt'>, desk: Pick<JobKinds['desk'], 'avoidSoftAfterMin' | 'avoidHardStrikes'>, nowMs: number): { avoid: Set<string>; soft: boolean } {
  const listed = new Set(avoidHosts(job.params.avoid_hosts));
  const softAfter = desk.avoidSoftAfterMin;
  const soft = listed.size > 0 && typeof softAfter === 'number' && nowMs - Date.parse(job.queuedAt) >= minutes(softAfter);
  return { avoid: soft && job.params.head_move_not_measured !== '1' ? new Set([...listed].filter((h) => hardAvoidHosts(job.params.avoid_log, desk.avoidHardStrikes ?? 2).has(h))) : listed, soft };
}

/** The reason of a job that waits for a new head. */
export const HEAD_WAIT = 'red-wait: the head lacks it';
export interface SubmitOutcome { readonly job: Job; readonly reused: boolean; readonly requeued: boolean; readonly reason?: string }
/** Submit (idempotent by launchKey): an open job → that job · a done rc 0 job → its receipt · a done rc ≠ 0 job → again after
 *  retry_after_min · lost / failed (timeout · infra) → again while attempt < max_attempts · cancelled → again. */
/** Placement exclusions a requester may change on a still-queued job (they decide WHERE it runs, never WHAT it is — not in the dedupe key). */
const ROUTING_PARAMS = ['exclude_hq', 'exclude_fleet', 'exclude_roles', 'front', 'p0'] as const; // `front` = a PR that would board now waits for it alone

/** GATE-DESK-PLATFORM-AWARE-DISPATCH-1: normalize legacy `params.avoid` into `avoid_hosts` so jobs store `avoid_hosts` exclusively. */
function normalizeAvoidParams(params: Readonly<Record<string, string>>): Readonly<Record<string, string>> {
  if (!('avoid' in params)) return params;
  const { avoid: legacyAvoid, avoid_hosts: rawAvoidHosts, ...rest } = params;
  const merged = avoidHosts(rawAvoidHosts, legacyAvoid).join(',');
  return merged || rawAvoidHosts !== undefined ? { ...rest, avoid_hosts: merged } : rest;
}

export function submit(store: DeskStore, kinds: JobKinds, input: { kind: string; by: string; params: Readonly<Record<string, string>> }, nowMs: number, refuseExisting?: (job: Job) => string | undefined): SubmitOutcome {
  const normalized = 'avoid' in input.params ? { ...input, params: normalizeAvoidParams(input.params) } : input;
  const kind = kinds.kinds.get(normalized.kind);
  const heads = normalized.kind === 'pregate-light' && !!normalized.params.pr && !!normalized.params.head;
  const facts = !!kind?.supersedeQueuedFacts && !!normalized.params.factsToken && !!normalized.params.version;
  if (!heads && !facts && (!kind?.supersedeQueuedMain || !normalized.params.pr || !normalized.params.head || !normalized.params.main))
    return submitPin(store, kinds, normalized, nowMs, refuseExisting);
  // Main SHAs are opaque: a newly submitted pin advances the queue. Replaying a known
  // superseded pin must not revive it. Serialize competing pins, then use each job's
  // lock to fence dispatch (a queued snapshot may already be running when we reach it).
  const family = launchKey({ ...kind!, dedupe: heads ? ['pr'] : facts ? ['pr', 'version'] : ['pr', 'head'] }, normalized.params);
  return store.withLock(`supersede-${family}`, () => {
    const result = submitPin(store, kinds, normalized, nowMs, refuseExisting);
    if (result.job.status !== 'queued' || (!heads && !facts && result.reused)) return result;
    for (const old of store.open()) {
      const matches = (j: Job) => j.key !== result.job.key && j.kind === normalized.kind
        && j.status === 'queued' && j.params.pr === normalized.params.pr
        && (heads && j.params.head !== normalized.params.head ? true : facts ? !!j.params.factsToken && j.params.version === normalized.params.version
          : j.params.head === normalized.params.head && !!normalized.params.main && !!j.params.main && j.params.main !== normalized.params.main);
      if (matches(old)) cancel(store, old.key, nowMs, undefined, { by: GATE_DESK_ACTOR, why: heads && old.params.head !== normalized.params.head ? `superseded:${normalized.params.head}` : 'superseded' }, matches);
    }
    return result;
  });
}

function submitPin(store: DeskStore, kinds: JobKinds, input: { kind: string; by: string; params: Readonly<Record<string, string>> }, nowMs: number, refuseExisting?: (job: Job) => string | undefined): SubmitOutcome {
  const kind = kinds.kinds.get(input.kind);
  if (!kind) throw new Error(`job kind ${input.kind} is not declared in graphs/policies/job-kinds.yaml`);
  if (!kind.wired) throw new Error(`job kind ${input.kind} is declared but its executor is not wired yet (graphs/policies/job-kinds.yaml wired: false)`);
  if (!SAFE.test(input.by)) throw new Error(`job submit: by ${input.by} is not a safe address`);
  const key = launchKey(kind, input.params);
  return store.withLock(key, () => {
    const cur = store.read(key);
    enforceReviewHold(store, input, key);
    const refusal = cur && refuseExisting?.(cur);
    if (cur && refusal) return { job: cur, reused: true, requeued: false, reason: refusal };
    const now = iso(nowMs);
    if ((kind.supersedeQueuedMain || kind.supersedeQueuedFacts) && cur?.status === 'cancelled' && (cur.cancellation?.why === 'superseded' || (kind.id === 'pregate-light' && cur.cancellation?.why?.startsWith('superseded:'))))
      return { job: cur, reused: true, requeued: false, reason: 'superseded' };
    if (cur) {
      // An omitted list leaves placement alone. An explicit list (including empty) replaces
      // the requester's preferences, never the desk's own infra failures or registry checks.
      const requested = input.params.avoid_hosts;
      const previous = cur.params.avoid_hosts ?? '';
      const sameHead = kind.dedupe.includes('pr') && kind.dedupe.includes('head');
      const avoid = requested === undefined || requested === previous ? previous
        : sameHead ? avoidHosts(requested, cur.params.avoid_log).join(',')
        : avoidHosts(previous, requested).join(',');
      const avoidMoved = avoid !== previous;
      const recordAvoid = (effective = avoid) => {
        if (avoidMoved) store.event({ ev: 'avoid-updated', key, by: input.by, before: previous, avoid: effective,
          why: input.params.avoid_reason?.trim() || 'resubmit: explicit avoid_hosts' });
      };
      const reuse = (): SubmitOutcome => {
        // LAND-FACTS-HQ-ONLY: a QUEUED job takes the requester's current placement exclusions (a policy that widened the eligible hosts
        // must not leave the jobs queued under the old one waiting forever — 12-10 82 land-facts sat 154 min on exclude_roles hand).
        // `p0` moves with them: asked again as urgent, it kept its old place (12-23: a receipt four cells waited for stood 134th).
        const routing = cur.status === 'queued'
          ? Object.fromEntries(ROUTING_PARAMS.filter((k) => input.params[k] !== undefined && input.params[k] !== cur.params[k]).map((k) => [k, input.params[k]!]))
          : {};
        if (cur.status === 'queued' && kind.heldWaits?.includes(cur.by) && !kind.heldWaits.includes(input.by) && !cur.params.asked_by) routing.asked_by = input.by;
        // The PR landed while its check waited: from here on it is a landed head's check, that neither a hold nor «the PR is closed» stops.
        if (cur.status === 'queued' && input.params.merged === 'true' && cur.params.merged !== 'true') routing.merged = 'true';
        if (!avoidMoved && !Object.keys(routing).length) return { job: cur, reused: true, requeued: false };
        const job = { ...cur, params: { ...cur.params, ...routing, ...(avoidMoved ? { avoid_hosts: avoid } : {}) }, updatedAt: now };
        store.write(job);
        recordAvoid();
        if (Object.keys(routing).length) store.event({ ev: 'routing-updated', key, routing });
        return { job, reused: true, requeued: false };
      };
      const hostRetry = kind.id === 'pregate-light' && (input.params.regate?.startsWith('host-environment:') || input.params.regate?.startsWith('dropped-green:'))
        && input.params.regate !== cur.params.regate;
      if (cur.status === 'queued' && hostRetry) {
        const job = { ...cur, params: { ...cur.params, ...input.params }, updatedAt: now };
        store.write(job);
        store.event({ ev: 'routing-updated', key, host: input.params.failed_host, action: 'retry-other-host' });
        return { job, reused: true, requeued: false };
      }
      if (!TERMINAL.has(cur.status)) return reuse();
      // No requester may undo the finite server-failure budget for this check.
      // Keep the terminal row, including the last server's reason, for the next tick.
      if (kind.id === 'pregate-light'
          && (isInfraOutcome(cur) || (cur.status === 'lost' && cur.result?.why?.startsWith('past timeout ')))
          && (cur.infraAttempts ?? 0) >= (kinds.desk.infraRequeueMax ?? 0)
          && !(input.by === 'JUDGE-BUTLER' && input.params.landing && cur.params.landing === input.params.landing && input.params.regate?.startsWith(`landing-${input.params.landing.slice(0, 12)}-retry-`) && input.params.regate !== cur.params.regate && /infra (?:memory|server)\b/i.test(cur.result?.why ?? ''))) return reuse();
      // A missing canonical repository is configuration, not host loss. Repair it before explicit retry.
      const identityRefused = cur.status === 'failed' && cur.result?.why === 'repository-identity-missing';
      const identityRetry = identityRefused && !!input.params.infra_retry && input.params.infra_retry !== cur.params.infra_retry;
      if (identityRefused && !identityRetry) return reuse();
      if (cur.status === 'failed' && (cur.result?.why?.startsWith(CHEAP_TIMED_OUT) || lightEnded(cur.result?.why))) return reuse();
      const exhaustedPregate = cur.status === 'failed' && cur.result?.why?.startsWith('pregate infra-red exhausted');
      const explicitExhaustedRetry = !!exhaustedPregate && !!input.params.infra_retry && input.params.infra_retry !== cur.params.infra_retry;
      if (exhaustedPregate && !explicitExhaustedRetry) return reuse();
      if (bodyExhausted(cur, kinds) && (!input.params.infra_retry || input.params.infra_retry === cur.params.infra_retry)) return reuse();
      const ended = Date.parse(cur.endedAt ?? cur.updatedAt);
      const unmeasuredRed = kind.id === 'pregate-light' && cur.status === 'done' && cur.result?.rc != null && cur.result.rc !== 0
        && (!cur.result.outTail?.trim() || (!!cur.host && hostLossState(store, nowMs, kinds).has(cur.host)));
      const finishedRed = !!kind.redWait && cur.status === 'done' && cur.result?.rc !== 0;
      const noResult = finishedRed && !measuredRed(cur) && cur.attempt < kind.maxAttempts;
      const byName = finishedRed && !kind.redWait!.by.includes(input.by);
      const promiseMoved = finishedRed && !!input.params.contract_hash && !!cur.params.contract_hash && input.params.contract_hash !== cur.params.contract_hash;
      const waitUntil = redWaitUntil(cur, kind);
      const again = identityRetry || noResult || byName || promiseMoved || explicitExhaustedRetry || hostRetry || unmeasuredRed || cur.status === 'cancelled'
        // GATE-DESK-INFRA-REQUEUE: an infra outcome of a measuring kind never burns an attempt (12-07 #43640: two dead runners left it
        // lost at max) — the requester bounds its own re-submits (the desk's own re-queue is bounded by infra_requeue_max)
        || ((cur.status === 'lost' || cur.status === 'failed') && (kind.infraRequeue === true
          ? (isInfraOutcome(cur) || cur.attempt - (cur.infraAttempts ?? 0) < kind.maxAttempts)
          : cur.attempt < kind.maxAttempts))
        || (cur.status === 'done' && cur.result?.rc !== 0 && nowMs - ended >= minutes(kind.retryAfterMin) && nowMs >= (waitUntil ?? 0))
        // JUDGE-SIM-INFRA-ERROR-NOT-REFUSAL: a requester's NEW infra retry (params.infra_retry moved) of a failed run goes now — the
        // runner failed (no measurement), so the retry window meant for a real red does not apply; the requester bounds the count
        || (cur.status === 'done' && cur.result?.rc !== 0 && !!input.params.infra_retry && input.params.infra_retry !== cur.params.infra_retry)
        // RECEIPT-SOURCE-REGATE: a requester's NEW regate token re-runs a finished job once even when it passed — its output was
        // refused downstream (a receipt written before its source digest existed). The requester bounds the count (one token per reason).
        || (cur.status === 'done' && !!input.params.regate && input.params.regate !== cur.params.regate);
      if (!again && waitUntil !== null) {
        // Once in half an hour the job notes that it is still wanted: redWaits leaves out what nobody asks about any more.
        if (nowMs - Date.parse(cur.askedAt ?? cur.queuedAt) >= minutes(30)) store.write({ ...cur, askedAt: now }); // not-policy: how often a waiting job is written
        return { job: cur, reused: true, requeued: false, reason: headLacksIt(cur) ? HEAD_WAIT : 'red-wait' };
      }
      if (!again) return reuse();
      // an infra retry / a regate is a new run the requester must collect (collect marks per attempt) — it counts as one
      const infraRetry = cur.status === 'done' && !!input.params.infra_retry && input.params.infra_retry !== cur.params.infra_retry;
      const regate = cur.status === 'done' && !!input.params.regate && input.params.regate !== cur.params.regate;
      const attempt = cur.status === 'done' && !infraRetry && !regate && !unmeasuredRed && !noResult ? cur.attempt : cur.attempt + 1;
      const infra = kind.infraRequeue === true && (isInfraOutcome(cur) || (kind.id === 'pregate-light' && cur.status === 'lost' && !!cur.result?.why?.startsWith('past timeout ')));
      const infraAttempts = (cur.infraAttempts ?? 0) + (infra ? 1 : 0);
      // Keep all requested exclusions and avoid the host of an infra outcome or unmeasured red.
      const retryAvoid = avoidHosts(avoid, infra || unmeasuredRed ? cur.host : undefined).join(',');
      const params = { ...input.params, ...memoryRetryParams(cur, kinds.desk), ...(retryAvoid ? { avoid_hosts: retryAvoid } : {}), ...(cur.params.avoid_log ? { avoid_log: cur.params.avoid_log } : {}), ...avoidLog(cur.params.avoid_log, infra || unmeasuredRed ? cur.host : undefined), ...((kind.id === 'pregate-light' || input.by === 'land-graph-rehome') && infra && cur.host ? { failed_host: cur.host } : {}) };
      const killedMemHosts = infra ? mergeKilledMemHosts(cur) : cur.killedMemHosts;
      const stoppedHosts = mergeStoppedHosts(cur);
      const next: Job = { schema: GATE_DESK_SCHEMA, key, kind: kind.id, by: input.by, params, ...(cur.requiredHostTag ? { requiredHostTag: cur.requiredHostTag } : {}), status: 'queued', attempt, submittedAt: cur.submittedAt, queuedAt: now, updatedAt: now, ...(infraAttempts ? { infraAttempts } : {}), ...(killedMemHosts ? { killedMemHosts } : {}), ...(stoppedHosts ? { stoppedHosts } : {}), ...(kind.redWait ? carriedReds(cur) : {}), timeoutMin: kind.timeoutMin };
      const reason = unmeasuredRed ? (!cur.result?.outTail?.trim() ? 'outputless-red' : 'host-held-red') : undefined;
      store.write(next); recordAvoid(retryAvoid); store.event({ ev: 'requeued', key, kind: kind.id, by: input.by, attempt, was: cur.status, ...(reason ? { reason, host: cur.host, action: 'retry-other-host' } : {}) });
      return { job: next, reused: false, requeued: true, ...(reason ? { reason } : {}) };
    }
    const job: Job = { schema: GATE_DESK_SCHEMA, key, kind: kind.id, by: input.by, params: { ...input.params }, status: 'queued', attempt: 1, submittedAt: now, queuedAt: now, updatedAt: now, timeoutMin: kind.timeoutMin };
    store.write(job); store.event({ ev: 'submitted', key, kind: kind.id, by: input.by });
    return { job, reused: false, requeued: false };
  });
}

/** Terminal jobs of `by` not yet collected at their attempt → marked collected (per requester · a second collector gets none). */
export function collect(store: DeskStore, by: string, beforeAck?: (jobs: readonly Job[]) => void): Job[] {
  return store.withLock(`collect-${by}`, () => {
    const marks = { ...store.collected(by) };
    const live = store.list();
    const liveKeys = new Set(live.map((j) => j.key));
    const archived = store.archived ? store.archived(by).filter((j) => !liveKeys.has(j.key)) : [];
    const candidates = [...live, ...archived].sort((a, b) => a.queuedAt.localeCompare(b.queuedAt) || a.key.localeCompare(b.key));
    const out: Job[] = [];
    for (const j of candidates) {
      if (j.by !== by || !TERMINAL.has(j.status) || marks[j.key] === j.attempt) continue;
      marks[j.key] = j.attempt; out.push(j);
    }
    if (out.length) {
      beforeAck?.(out);
      store.setCollected(by, marks);
    }
    return out;
  });
}

// Called under the job lock. Keep cancellation terminal so a new ask gets a fresh attempt immediately.
function cancelLocked(store: DeskStore, cur: Job, nowMs: number, kill?: (pid: number) => void, cancellation?: JobCancellation): Job {
  const pending = cur.status === 'running' && cur.runner?.pid === null;
  if (cur.status === 'running' && cur.runner?.pid && kill) { try { kill(cur.runner.pid); } catch { /* already gone */ } }
  const next: Job = { ...cur, status: 'cancelled', updatedAt: iso(nowMs), endedAt: iso(nowMs), ...(cancellation ? { cancellation } : {}),
    ...(pending ? { runner: { ...cur.runner!, state: 'cancel-pending' } } : {}) };
  store.write(next);
  store.event({ ev: 'cancelled', key: cur.key, kind: cur.kind, attempt: cur.attempt, was: cur.status, ...cancellation, ...(pending ? { runner: 'cancel-pending' } : {}) });
  return next;
}

export function cancel(store: DeskStore, key: string, nowMs: number, kill?: (pid: number) => void, cancellation?: JobCancellation, guard?: (job: Job) => boolean): Job | null {
  return store.withLock(key, () => {
    const cur = store.read(key);
    if (!cur || TERMINAL.has(cur.status)) return cur;
    if (guard && !guard(cur)) return null;
    return cancelLocked(store, cur, nowMs, kill, cancellation);
  });
}

/** Runner side: the run ended — done with its rc, or failed with why (timeout · infra · busy). Only the attempt it ran. */
export function finish(store: DeskStore, key: string, attempt: number, result: JobResult & { failed?: boolean }, nowMs: number, publish?: () => string | null): Job | null {
  return store.withLock(key, () => {
    const cur = store.read(key);
    if (!cur || cur.attempt !== attempt || cur.status !== 'running' || cur.runner?.state === 'cancel-pending') return cur; // reaped (lost) or cancelled meanwhile — the late result is dropped
    // Receipt acceptance takes this same job lock, so an arrival racing the timeout wins if stored first.
    if (result.why === 'infra pull receipt timeout' && cur.remoteRun?.transport === 'pull'
      && existsSync(join(store.root, 'pull', 'receipts', `${cur.remoteRun.id}.json`))) return cur;
    if (publish) {
      try {
        const receiptPath = publish();
        if (receiptPath === null) return cancelLocked(store, cur, nowMs, undefined, { by: GATE_DESK_ACTOR, why: 'superseded' });
        result = { ...result, receiptPath };
      }
      catch { result = { rc: null, why: 'infra could not publish job receipt', failed: true }; }
    }
    const { failed, ...res } = result;
    const next: Job = { ...cur, status: failed ? 'failed' : 'done', result: res, updatedAt: iso(nowMs), endedAt: iso(nowMs) };
    store.write(next); recordAttemptOutcome(store, next);
    if (cur.startedAt && !isInfraOutcome(next)) store.event({ ev: 'confirmed-start', key, kind: cur.kind, startedAt: cur.startedAt });
    return next;
  });
}
/** Busy host (the remote slot was taken first): back to the queue, same attempt — not a failure. */
export function requeueBusy(store: DeskStore, key: string, attempt: number, why: string, nowMs: number, result?: JobResult | null): void {
  store.withLock(key, () => {
    const cur = store.read(key);
    if (!cur || cur.attempt !== attempt || cur.status !== 'running') return;
    const { host: _h, hostMemGb: _hm, runner: _r, remoteRun: _remote, startedAt: _s, slot: _slot, ...rest } = cur;
    store.write({ ...rest, ...(result !== undefined ? { result: result ?? undefined } : {}), ...(cur.host ? { busyAt: { ...cur.busyAt, [cur.host]: iso(nowMs) } } : {}), status: 'queued', updatedAt: iso(nowMs) }); store.event({ ev: 'busy', key, host: cur.host, why });
  });
}

// ── desk: reap ⊕ plan ⊕ launch ⊕ gc ─────────────────────────────────────────────────────────────────────────────────
/** `free` = the host's room for this lane. GATE-DESK-UNDERFILL-1209: when `slotCap` is set, `free` is the MEASURED room (free cores
 *  from load1 — the desk's own runs there are already in that load) and `slotCap` the host's gate-remote flock pool; the desk's
 *  own runs are subtracted from the pool only. Absent = `free` is a slot count (a leased room row) and the runs come off it. */
export interface ToolRequirementRule { readonly pattern: string; readonly tools: readonly string[] }

let cachedToolRequirements: { readonly path: string; readonly rules: readonly ToolRequirementRule[] } | null = null;
export function loadToolRequirements(policyPath = join(policiesDir(), 'pregate-light.yaml')): readonly ToolRequirementRule[] {
  if (cachedToolRequirements && cachedToolRequirements.path === policyPath) return cachedToolRequirements.rules;
  try {
    if (!existsSync(policyPath)) return [];
    const doc = parseYaml(readFileSync(policyPath, 'utf8')) as { tool_requirements?: unknown } | null;
    const raw = Array.isArray(doc?.tool_requirements) ? doc.tool_requirements : [];
    const rules: ToolRequirementRule[] = [];
    for (const item of raw) {
      if (!item || typeof item !== 'object') continue;
      const r = item as { pattern?: unknown; tools?: unknown };
      if (typeof r.pattern === 'string' && r.pattern.length > 0 && Array.isArray(r.tools)) {
        const tools = r.tools.filter((t): t is string => typeof t === 'string' && t.length > 0);
        if (tools.length) rules.push({ pattern: r.pattern, tools });
      }
    }
    cachedToolRequirements = { path: policyPath, rules };
    return rules;
  } catch { return []; }
}

export function jobRequiredTools(job: Pick<Job, 'kind' | 'params'>, rules: readonly ToolRequirementRule[] = loadToolRequirements()): string[] {
  const out = new Set<string>();
  for (const t of (job.params.required_tools ?? '').split(',').map(s => s.trim()).filter(Boolean)) out.add(t);
  // SCENE-TOOL-ROUTED-BEFORE-RUN: a scene job queued before its tools were written still routes on the pack row.
  // null (the pack could not be read) is not «no tools» — the caller must not place the job.
  if (job.kind === 'sim-scene' && job.params.world && job.params.scene && job.params.required_tools === undefined) {
    const tools = sceneTools(job.params.world, job.params.scene);
    if (tools) for (const t of tools) out.add(t);
  }
  if (job.kind === 'pregate-light' && job.params.changed_files) {
    const files = job.params.changed_files.replace(/\n$/u, '').split(/[,\n]/u).map(f => f.trim()).filter(Boolean);
    for (const file of files) {
      for (const rule of rules) {
        if (file.startsWith(rule.pattern)) for (const t of rule.tools) out.add(t);
      }
    }
  }
  return [...out].sort();
}

export interface RoomHost { readonly judgeRoute?: 'hand-placement' | 'pregate'; readonly tscSlots?: number; readonly memAvailGb?: number; readonly memTotalGb?: number; readonly host: string; readonly free: number; readonly slotCap?: number; readonly hq?: boolean; readonly fleet?: boolean; readonly roles?: readonly string[]; readonly tags?: readonly string[]; readonly toolchain?: Readonly<Record<string, boolean>> }
const bodyRetries = (k: JobKinds) => Math.min(k.desk.infraRequeueMax ?? 0, k.desk.judgeBodyRetries ?? Infinity);
const bodyExhausted = (j: Job, kinds: JobKinds) => j.judgeBody && isInfraOutcome(j) && (j.infraAttempts ?? 0) >= bodyRetries(kinds);
export const sceneTransportPending = (j: Job, kinds: JobKinds) => bodyExhausted(j, kinds)
  || ((j.status === 'queued' || j.status === 'running') && !!j.infraAttempts);
export const judgeKind = (kind: string) => ['sim-scene', 'e4-evidence', 'pr-facts'].includes(kind);
const judgeWork = (job: Job) => judgeKind(job.kind);
export interface DeskDeps {
  /** A durably uploaded result must be collected before reclaiming the attempt. Called under its job lock. */
  completedRemote?(job: Job): boolean;
  loadPerCore?(): number;
  readonly detachedRunner?: boolean;
  runnerIdentity?(pid: number): string | null;
  /** When the process with this pid started, as one opaque text · null = could not be read. */
  processBorn?(pid: number): string | null;
  /** the running clock of a pass (`nowMs` stands still) · absent = the machine's */
  clockMs?(): number;
  /** when the pass began, on `clockMs` (its reads before this call spend its time too) · absent = now */
  passStartedMs?: number;
  spotSignal?(host: string): import('../../worker/spot-park.js').SpotSignal | undefined;
  revoke?(job: Job): void;
  /** Desk placement candidates always carry their measured free slots. */
  place?: (request: Parameters<ReturnType<typeof import('./placement.js').gatePlacement>>[0] & {
    candidates: Array<import('./placement.js').Candidate & { free: number }>;
  }) => string[];
  /** Scene declarations at the build that will run; errors prevent placement. */
  sceneTools?(job: Job): import('../../ux-sim/sim-world/scene-tools.js').SceneToolsAt | readonly string[];
  judgeFleet?(): { cap: number; factsCap?: number; bodies: readonly RoomHost[] };
  /** Read once per pass, only when a kind with roster ordering is queued. */
  readonly rosterRoot?: string;
  /** Interactive claims plan higher-priority work but leave it queued for the desk runner. */
  readonly claimKey?: string;
  readonly nowMs: number;
  readonly runnerHost: string;
  /** Is the runner process still alive? (same runner host only — another host's runner is judged by time alone) */
  alive(pid: number): boolean;
  kill(pid: number): void;
  /** The guardian's room for a lane (route purpose) — hosts with free slots · HQ never · unreadable → []. */
  room(lane: string): readonly RoomHost[];
  /** Hosts whose room reader could not retrieve seat information. */
  unreadRoomHosts?(lane: string): readonly string[];
  /** The lane's room source failed or could not be interpreted during this pass. */
  roomUnread?(lane: string): boolean;
  /** Per-host lane closures; evidence only, never scheduling capacity. */
  roomClosed?(lane: string): Readonly<Record<string, string>>;
  /** Hosts of the nexus host registry (kinds with host_registry: true run only there) — absent = no narrowing. */
  registryHosts?(): ReadonlySet<string>;
  /** Ready servers of the pull road. They stand in no room list; a check goes there only when nothing in the room took it. */
  pullSeats?(): readonly import('./pull-seats.js').PullSeat[];
  /** Optional host exclusion predicate (e.g. excluding HQ/fleet hosts for decide fanout jobs). */
  hostEligible?(host: string, job: Job, kind: JobKind): boolean;
  /** Start the runner for one job (detached · never awaited) → its pid. */
  launch(job: Job): number | null;
  /** DESK-STARTS-IN-GROUPS: waits this long · absent = starts are not spread. */
  pause?(ms: number): void;
  /** Short collector, only on desk ticks (never inline dispatchClaim). */
  poll?(job: Job): number | null;
  /** DESK-ASKS-RUNNING-ONCE: the jobs whose remote run is surely at work or surely ended, by key, all asked together · one not named is not known · absent = one collector each. */
  runStates?(jobs: readonly Job[]): ReadonlyMap<string, 'running' | 'ended'>;
  /** OP-PHASE RECOVERY: why this queued job waits (a kind / cell / PR of the cause in force) · null = it may launch. Absent = none held. */
  held?(job: Job): string | null;
  /** STAGE-SLOTS-BY-PRESSURE: optional total concurrent slot cap per lane (null/undefined = host room alone bounds it). */
  laneCap?(lane: string): number | null;
  /** STAGE-SLOTS-BY-PRESSURE: optional host priority order per lane for tie-breaking among equally loaded hosts. */
  laneHostOrder?(lane: string): readonly string[] | null;
  /** HOST-HEALTH-ONE-WRITER-GUARDIAN: report one transport observation of a host (an infra push-failed / ssh failure) to the
   *  guardian's observation stream — the desk never writes host health itself · absent = not reported (sims). */
  observeHost?(o: { host: string; signal: 'push' | 'ssh'; ok: boolean; rc: number | null; detail: string }): void;
  /** LAND-REHOME-NO-REGATE-GREEN: the receipt that already answers this queued job (a same-head GREEN written after it was asked) —
   *  the desk closes it done without a run · null / absent = launch as usual. */
  answered?(job: Job): { receipt: string; why: string } | null;
  /** PREGATE-STALE-HEAD-AUTOCANCEL: the open PRs' heads (shared snapshot · no GitHub call) · null / absent = unknown (cancel nothing). */
  prHeads?(): PrHeadFacts | null;
  /** LANDED-CHECKS-READ-THEIR-LANDING: the files a landed commit changed · throws with the reason when unreadable. */
  landedFiles?(landing: string): readonly string[];
  /** DESK-RETIRED-HOST-JOB-REAP: readable host lifecycle view (world registry ⊕ machine-lifecycle ⊕ spot fleet) · null/absent = unreadable (interrupt nothing). */
  remoteHostFacts?(): RemoteHostFacts | null;
  /** Policy fraction from host-availability.yaml for HQ network cut suppression (clamped on read). */
  readonly commonFailureFraction?: number;
  /** Record one merged incident when HQ network cut suppresses mass remote-run requeues. */
  recordHqNetworkCut?(detail: { readonly hosts: readonly string[]; readonly jobs: readonly string[] }): void;
}
/** Pure: the host transport observation an infra outcome carries (push-failed / ssh) · null = not a transport failure. */
export function infraHostObservation(j: Pick<Job, 'status' | 'result' | 'host'>): { host: string; signal: 'push' | 'ssh'; ok: false; rc: number | null; detail: string } | null {
  const why = j.result?.why ?? '';
  if (!j.host || j.status !== 'failed' || !/^infra /u.test(why)) return null;
  // a refused push (permission · non-fast-forward · base drift) reached the host — not a transport failure
  if (/permission|denied|non-fast-forward|rejected|base[- ]env/iu.test(why)) return null;
  // DESK-RUN-TIMEOUT-NOT-TRANSPORT (12-19 P0): the run's own budget ran out ON the host (gate-remote's run-timeout marker ·
  // spawnSync ETIMEDOUT of the whole remote command) — the host answered and ran; slowness is load, not transport. Reporting it
  // as an ssh failure let 3 parallel timeouts in one second mark msb1 health down → pregate room 0 · running 0 for the whole lane.
  if (/__GATE_REMOTE_INFRA=run-timeout\b/u.test(why)) return null;
  const signal = /push-failed|push failed/u.test(why) ? 'push' as const : /\bssh\b|unreachable|timed out|connection (refused|closed)/iu.test(why) ? 'ssh' as const : null;
  if (!signal) return null;
  const m = /\brc[=: ]?(\d{1,3})\b/u.exec(why);
  return { host: j.host, signal, ok: false, rc: m ? Number(m[1]) : (typeof j.result?.rc === 'number' ? j.result.rc : null), detail: why.slice(0, 300) };
}
export interface LaneCapDiagnostic {
  readonly lane: string;
  readonly cap: number;
  readonly occupiedSlots: number;
  readonly remainingBudget: number;
  readonly requiredSlots: number;
}

export interface DispatchReport {
  readonly at: string;
  /** what the cloud said about the spots with work before this pass (absent = no spot had work) */
  readonly leavingAsk?: import('../../res-graphs/spot-leaving-ask.js').LeavingAsk;
  readonly reaped: Array<{ key: string; why: string }>;
  /** GATE-DESK-INFRA-REQUEUE: infra outcomes the desk put back in the queue this pass (avoid = hosts tried) · absent = none. */
  readonly infraRequeued?: Array<{ key: string; avoid: string }>;
  readonly launched: Array<{ key: string; kind: string; host: string }>;
  readonly queued: Record<string, { count: number; oldestMin: number }>;
  readonly running: number;
  readonly room: Record<string, number>;
  /** Positive pregate room observed by this pass; empty or absent means the room is unknown for loss attribution. */
  readonly pregateRoom?: readonly RoomHost[];
  /** Completed pregate attempts requeued during this pass, before the retry erases their result. */
  readonly pregateRequeued?: readonly Pick<Job, 'key' | 'kind' | 'status' | 'endedAt' | 'result' | 'host'>[];
  readonly removed: number;
  /** DESK-PASS-ENDS-IN-TIME: queued jobs this pass had no time to look at (absent = it looked at all). */
  readonly left?: number;
  /** Another pass was running, so this one did nothing (absent = this pass ran). */
  readonly skipped?: string;
  /** Light checks that waited for their PR's file list longer than desk.file_list_late_min (absent = none). */
  readonly fileListLate?: { readonly count: number; readonly oldestMin: number; readonly why: string };
  readonly waiting?: Array<{ key: string; kind: string; why: string; code?: string; lane?: string; laneCap?: LaneCapDiagnostic }>;
  /** OP-PHASE RECOVERY: queued jobs left waiting this pass by kind (absent = none held). */
  readonly held?: Record<string, number>;
  readonly avoidOnlyRoom?: Array<{ key: string; why: string }>;
  readonly capabilityWaiting?: Array<{ key: string; why: string; hosts: Array<{ host: string; tags: readonly string[] }> }>;
  /** GATE-DESK-LAUNCH-ZERO: lanes that had room > 0 and launchable (not held) jobs queued yet launched 0 this pass — with the
   *  reason read from the plan (12-03: an empty host registry on the new HQ narrowed every host away · room 9 · launched []). */
  readonly stalled?: Record<string, LaneStall>;
  /** LAND-REHOME-NO-REGATE-GREEN: queued jobs closed done this pass because a same-head receipt already answers them (absent = none). */
  readonly answered?: Array<{ key: string; receipt: string }>;
  /** LAND-REHOME-NO-REGATE-GREEN: queued jobs left waiting this pass because their requester holds its share (kind:by → n · absent = none). */
  readonly yielded?: Record<string, number>;
  /** LAND-REHOME-NO-REGATE-GREEN: queued jobs expired this pass (past their kind's queued_max_min · absent = none). */
  readonly expired?: Array<{ key: string; ageMin: number }>;
  /** PREGATE-STALE-HEAD-AUTOCANCEL: live jobs cancelled this pass because their PR moved head or closed (absent = none). */
  readonly staleCancelled?: Array<{ key: string; why: string }>;
  /** DESK-RETIRED-HOST-JOB-REAP: overdue remote runs held because HQ's network is cut (absent = none). */
  readonly hqNetworkHold?: { readonly hosts: readonly string[]; readonly jobs: readonly string[] };
}
export interface LaneStall { readonly queued: number; readonly room: number; readonly why: string }

export function matchesHostTags(kind: Pick<JobKind, 'requiredHostTag' | 'excludedHostTag'>, tags?: readonly string[]): boolean {
  return (!kind.requiredHostTag || tags?.includes(kind.requiredHostTag) === true)
    && (!kind.excludedHostTag || !tags?.includes(kind.excludedHostTag));
}

/** One room calculation for dispatch and autoscaling: host free less desk runners, bounded by the lane cap. */
export function dispatchLaneRoom(lane: string, hosts: readonly RoomHost[], running: readonly Job[], kinds: JobKinds, cap?: number | null): { free: Map<string, number>; budget?: number; occupiedSlots: number; total: number } {
  const free = new Map<string, number>();
  for (const h of hosts) {
    const mine = running.filter((r) => r.host === h.host).reduce((s, r) => s + (kinds.kinds.get(r.kind)?.slots ?? 1), 0);
    // GATE-DESK-UNDERFILL-1209 (12-09 22:1x: pregate room 9 · running 2 · queue 39 — a sawtooth 12 → 2 → 12): the measured room
    // already pays for the desk's runs through load1, so subtracting them again closed a busy host twice (msb1 load 16.6 with 6
    // runs → measured 7 − 6 = 1). The runs come off the slot pool only; the measured room bounds the rest.
    free.set(h.host, !Number.isFinite(h.free) || (h.slotCap !== undefined && !Number.isFinite(h.slotCap)) ? 0
      : typeof h.slotCap === 'number' ? Math.max(0, Math.min(h.free, h.slotCap - mine)) : Math.max(0, h.free - mine));
  }
  let total = [...free.values()].reduce((a, b) => a + b, 0);
  const occupiedSlots = running.filter((r) => kinds.kinds.get(r.kind)?.room !== 'requester' && kinds.kinds.get(r.kind)?.lane === lane)
    .reduce((s, r) => s + (kinds.kinds.get(r.kind)?.slots ?? 1), 0);
  let budget: number | undefined;
  if (typeof cap === 'number' && Number.isFinite(cap) && cap >= 0) {
    budget = Math.max(0, Math.floor(cap) - occupiedSlots);
    total = Math.min(total, budget);
  }
  return { free, budget, occupiedSlots, total };
}

// A burst of three runner deaths in 30 minutes quarantines the execution host for 30 minutes. Persist separately from
// jobs: infra requeue clears their host and result, and desk processes restart between ticks. Each loss is recorded once
// while holding the job lock; the shared state lock serializes bursts across dispatchers.
type HostLossState = Record<string, { losses: number[]; holdUntil: number }>;
function hostLossState(store: DeskStore, now: number, kinds: JobKinds, lossHost?: string): Set<string> {
  const window = minutes(kinds.desk.runnerLossWindowMin ?? 0);
  const threshold = kinds.desk.runnerLossHoldCount ?? 0;
  if (!window || !threshold) return new Set();
  return store.withLock('runner-loss-holds', () => {
    const path = join(store.root, 'runner-loss-holds.json');
    let state: HostLossState = {};
    try { state = JSON.parse(readFileSync(path, 'utf8')) as HostLossState; } catch { /* first tick */ }
    for (const [host, entry] of Object.entries(state)) {
      entry.losses = entry.losses.filter((at) => at <= now && now - at < window);
      if (entry.holdUntil <= now && !entry.losses.length) delete state[host];
    }
    if (lossHost) {
      const entry = state[lossHost] ??= { losses: [], holdUntil: 0 };
      entry.losses.push(now);
      if (entry.losses.length >= threshold && entry.holdUntil <= now) {
        entry.holdUntil = now + window;
        entry.losses = [];
        store.event({ ev: 'runner-loss-host-hold', host: lossHost, until: iso(entry.holdUntil), losses: threshold });
      }
    }
    mkdirSync(store.root, { recursive: true });
    const tmp = `${path}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(state)); renameSync(tmp, path);
    return new Set(Object.entries(state).filter(([, entry]) => entry.holdUntil > now).map(([host]) => host));
  });
}

/** PREGATE-STALE-HEAD-AUTOCANCEL: the open PRs → head (null = open, head unknown) read at fetchedAtMs · a PR absent = not open. */
export interface PrHeadFacts {
  readonly fetchedAtMs: number;
  readonly heads: ReadonlyMap<number, string | null>;
  readonly files?: ReadonlyMap<number, readonly { path: string }[]>;
}

const FILE_LIST_WAIT = 'waiting for same-head PR file list', LANDING_READ_LATER = 'its landing commit is read in a later pass';

function pregateNeedsDotnet(job: Job, facts: PrHeadFacts | null | undefined): boolean | null {
  const csharp = (path: string) => /\.(cs|csproj)$/iu.test(path.trim());
  if (job.params.changed_files?.split(/[,\n]/u).some(csharp)) return true;
  // Most callers submit only pr/head. Never borrow the file list from a different revision, and do not
  // treat an unreadable snapshot or omitted file list as proof that this head has no C# work.
  const pr = Number(job.params.pr);
  const head = job.params.head?.trim().toLowerCase();
  // No reader means a legacy caller: preserve its prior admission behavior. A configured reader that
  // cannot produce a snapshot must wait; same-head snapshots with missing file facts wait as well.
  if (!head || facts === undefined) return false;
  if (!facts || facts.heads.get(pr)?.toLowerCase() !== head) return null;
  const files = facts.files?.get(pr);
  if (!Array.isArray(files) || files.some(file => !file || typeof file.path !== 'string' || !file.path.trim())) return null;
  return files.some(file => csharp(file.path));
}

export const HAND_COMPARE_BY = 'hand-line';
/** A check asked only to compare the system's verdict with the hand line's. No PR waits for it. */
export const handCompare = (job: Pick<Job, 'kind'> & { by?: string }): boolean => job.kind === 'cheap-check' && job.by === HAND_COMPARE_BY;

/** Pure: why this live job is stale against the facts · null = keep it. Only a kind with cancel_stale_head · a job asked before the
 *  facts were read (a head pushed after the read is not judged) · an intentional landed-head run (params.merged=true) is never stale. */
export function staleHeadWhy(job: Pick<Job, 'kind' | 'params' | 'status' | 'submittedAt' | 'queuedAt' | 'runner'> & { by?: string }, kinds: JobKinds, facts: PrHeadFacts | null): string | null {
  if (!facts || TERMINAL.has(job.status) || kinds.kinds.get(job.kind)?.cancelStaleHead !== true || job.params.merged === 'true') return null;
  // HAND-COMPARE-KEPT: this job answers «what would the system have said about that head», so the hand landing itself must not end it.
  if (handCompare(job)) return null;
  // LANDED-QUESTION-STAYS: landed-red-live.ts asks about a pull request that landed, so «not open» is what it is, not a reason to end it.
  if (job.by === 'landed-red' || job.by === 'known-red') return null;
  const pr = Number(job.params.pr);
  const head = (job.params.head ?? '').trim().toLowerCase();
  const asked = Math.max(Date.parse(job.submittedAt), Date.parse(job.queuedAt));
  if (!Number.isInteger(pr) || pr <= 0 || !/^[0-9a-f]{7,40}$/u.test(head) || !Number.isFinite(asked) || asked > facts.fetchedAtMs) return null;
  if (!facts.heads.has(pr)) return `pr-closed: #${pr} is not open (merged or closed)`;
  const cur = facts.heads.get(pr);
  if (!cur) return null; // open, head unknown (moved mid-read) — never judged blind
  return cur.toLowerCase().startsWith(head) ? null : `stale-head: #${pr} head is now ${cur.slice(0, 12)} (job ${head.slice(0, 12)})`;
}

/** HELD-WAITS-FOR-ITS-CHECK (12-24 14:28: 21 of the 58 checks in line were of held PRs, all asked by a machine, while 24 PRs that could land waited).
 *  Pure: why this queued job waits, or null. The job keeps its place: when the hold ends it runs in its turn. A landed PR's check never waits. */
export const heldWaitsWhy = (job: Pick<Job, 'kind' | 'params' | 'by'>, kinds: JobKinds, held: ReadonlySet<number>): string | null =>
  kinds.kinds.get(job.kind)?.heldWaits?.includes(job.by) && !job.params.asked_by && job.params.merged !== 'true' && held.has(Number(job.params.pr))
    ? `land hold on #${job.params.pr}: its check waits in its place` : null;

/** Cancel every live job the facts call stale (queued → cancelled · running → its runner signalled when it runs here, then cancelled —
 *  a late result is dropped by finish). Idempotent · facts unreadable → nothing. One `cancelled` event per job (by gate-desk · why). */
export function cancelStaleHeadJobs(store: DeskStore, kinds: JobKinds, read: (() => PrHeadFacts | null) | undefined, nowMs: number, runnerHost: string, kill: (pid: number) => void, pr?: number): Array<{ key: string; why: string }> {
  const live = store.open().filter((j) => kinds.kinds.get(j.kind)?.cancelStaleHead === true && !handCompare(j) && (pr === undefined || Number(j.params.pr) === pr));
  if (!live.length || !read) return [];
  let facts: PrHeadFacts | null = null;
  try { facts = read(); } catch { facts = null; }
  if (!facts) return [];
  const out: Array<{ key: string; why: string }> = [];
  for (const j of live) {
    if (!staleHeadWhy(j, kinds, facts)) continue;
    store.withLock(j.key, () => {
      const cur = store.read(j.key);
      const why = cur && staleHeadWhy(cur, kinds, facts);
      if (!cur || !why) return;
      cancelLocked(store, cur, nowMs, cur.runner?.host === runnerHost ? kill : undefined, { by: GATE_DESK_ACTOR, why });
      out.push({ key: j.key, why });
    });
  }
  return out;
}

/** A caller cannot spend a slot the desk would give to a higher-priority lane job. */
export function dispatchClaim(store: DeskStore, kinds: JobKinds, deps: DeskDeps, key: string): DispatchReport {
  const target = store.read(key);
  const priority = target && kinds.kinds.get(target.kind)?.priority;
  const seen = (j: Job): boolean => {
    if (j.status === 'running' || j.key === key) return true;
    const k = kinds.kinds.get(j.kind);
    return j.status === 'queued' && k?.room === 'lane' && priority != null && k.priority < priority;
  };
  const view: DeskStore = { ...store, list: () => store.list().filter(seen), open: () => store.open().filter(seen) };
  return dispatchOnce(view, kinds, { ...deps, claimKey: key });
}

/** DESK-COLLECT-FINISHED: a pid alone is not a runner. The system gives the pid of an ended runner to another process. */
export function sameRunnerAlive(r: Job['runner'], deps: Pick<DeskDeps, 'runnerHost' | 'alive' | 'processBorn'>): boolean {
  if (r?.host !== deps.runnerHost || !r.pid || !deps.alive(r.pid)) return false;
  const born = r.born ? deps.processBorn?.(r.pid) : null;
  return !born || born === r.born; // no record, or unreadable now: the pid decides, as before
}

/** The batch answer said «running»: kept on the job, so a later pass that gets no answer counts its silence from here. */
function confirmRemoteRun(store: DeskStore, j: Job, now: number): void {
  try {
    store.withLock(j.key, () => {
      const cur = store.read(j.key);
      if (cur?.status !== 'running' || cur.attempt !== j.attempt || !cur.remoteRun || cur.remoteRun.id !== j.remoteRun?.id) return;
      const { lastPollError: _e, lastPollErrorAt: _a, ...run } = cur.remoteRun;
      store.write({ ...cur, remoteRun: { ...run, lastConfirmedAt: iso(now) } });
    }, 0);
  } catch { /* its collector holds the job now and writes its own answer */ }
}

// Both the watcher and the next dispatch can see a notice. Only the locked owner advances the attempt.
export function interruptAttempt(
  store: DeskStore,
  j: Job,
  deps: Pick<DeskDeps, 'nowMs' | 'runnerHost' | 'alive' | 'processBorn' | 'kill' | 'revoke' | 'completedRemote'>,
  options: 'spot-reclaimed' | 'host-silent' | { readonly maxAttempts?: number; readonly why?: string; readonly guard?: (cur: Job) => boolean } = {},
  reason: 'spot-reclaimed' | 'host-silent' = 'spot-reclaimed',
): 'requeued' | 'failed' | 'noop' {
  if (typeof options === 'string') reason = options;
  const opts: { readonly maxAttempts?: number; readonly why?: string; readonly guard?: (cur: Job) => boolean } = typeof options === 'string' ? {} : options;
  const now = deps.nowMs;
  return store.withLock(j.key, () => {
    const cur = store.read(j.key);
    if (cur?.status !== 'running' || cur.attempt !== j.attempt || cur.host !== j.host) return 'noop';
    if (opts.guard && !opts.guard(cur)) return 'noop';
    if (deps.completedRemote?.(cur)) return 'noop';
    const { host, hostMemGb: _hm, runner, remoteRun, startedAt, slot, judgeBody, ...rest } = cur;
    const avoid_hosts = avoidHosts(cur.params.avoid_hosts, host).join(',');
    // A successful retry will reuse receipt.json. Preserve only evidence uploaded for this attempt.
    const dir = join(store.root, 'receipts', cur.key);
    const receipt = join(dir, 'receipt.json');
    let receiptPath: string | undefined;
    // receipt.json is reused across attempts. Never attach another attempt's evidence to this interruption.
    try {
      const saved = JSON.parse(readFileSync(receipt, 'utf8')) as { key?: unknown; kind?: unknown; attempt?: unknown };
      if (saved.key === cur.key && saved.kind === cur.kind && saved.attempt === cur.attempt) {
        const preserved = join(dir, 'interrupted-' + cur.attempt + '.json');
        copyFileSync(receipt, preserved);
        receiptPath = preserved;
      }
    } catch { /* missing or unreadable evidence is not this attempt's receipt */ }
    mkdirSync(dir, { recursive: true });
    const exhausted = opts.maxAttempts !== undefined && cur.attempt >= opts.maxAttempts;
    const outcome = exhausted ? 'exhausted' : 'infra-retry';
    const partial = join(dir, cur.attempt + '.partial.json');
    writeFileSync(partial + '.tmp', JSON.stringify({ key: cur.key, kind: cur.kind, host, attempt: cur.attempt,
      startedAt, endedAt: iso(now), head: cur.params.head, run: remoteRun?.id, partial: true, outcome, reason, ...(opts.why ? { why: opts.why } : {}), receiptPath }));
    renameSync(partial + '.tmp', partial);
    receiptPath ??= partial;
    if (exhausted) {
      const why = opts.why ? `${opts.why} (max attempts ${opts.maxAttempts} reached)` : `max attempts ${opts.maxAttempts} reached`;
      const failed: Job = { ...rest, host, status: 'failed', params: { ...cur.params, avoid_hosts }, result: { rc: null, why, receiptPath }, updatedAt: iso(now), endedAt: iso(now) };
      store.write(failed); recordAttemptOutcome(store, failed);
      store.event({ ev: 'infra_interrupted', at: iso(now), outcome, reason, why, receiptPath, runId: remoteRun?.id, key: j.key, kind: j.kind, host, attempt: j.attempt });
    } else {
      store.write({ ...rest, status: 'queued', attempt: cur.attempt + 1, params: { ...cur.params, avoid_hosts }, queuedAt: iso(now), updatedAt: iso(now) });
      store.event({ ev: 'infra_interrupted', at: iso(now), outcome: 'infra-retry', reason, ...(opts.why ? { why: opts.why } : {}), receiptPath, runId: remoteRun?.id, key: j.key, kind: j.kind, host, attempt: j.attempt });
    }
    deps.revoke?.(cur);
    if (runner?.pid && sameRunnerAlive(runner, deps)) {
      try { deps.kill(runner.pid); } catch { /* already exited, late receipts are fenced by attempt */ }
    }
    return exhausted ? 'failed' : 'requeued';
  });
}

/** DESK-TAKES-BACK-FROM-A-SILENT-SERVER (12-28 22:23: two checks waited 64 minutes for a server that did not answer, until it was called gone). HQ asks
 *  first in this same pass, so a server that is back keeps its check. On the silent one nothing is ended or removed; its late result is of an old attempt. */
function takeBackIfSilent(store: DeskStore, j: Job, state: 'running' | 'ended' | undefined, kinds: JobKinds, deps: DeskDeps): boolean {
  const cur = store.read(j.key), silent = cur?.remoteRun?.silent, bound = kinds.desk.hostSilent;
  if (!cur || !silent || cur.status !== 'running' || cur.attempt !== j.attempt || sameRunnerAlive(cur.runner, deps)) return false;
  if (state) {
    store.withLock(j.key, () => {
      const row = store.read(j.key);
      if (row?.attempt !== j.attempt || !row.remoteRun) return;
      const { silent: _, ...remoteRun } = row.remoteRun;
      store.write({ ...row, remoteRun });
    });
    return false;
  }
  if (!bound || silent.looks < bound.looks || deps.nowMs - silent.sinceMs < minutes(bound.min)) return false;
  interruptAttempt(store, cur, deps, 'host-silent');
  return store.read(j.key)?.attempt !== j.attempt;
}

const PASS_TIME_UP = 'pass time is up';
/** One desk pass: reap lost runs → plan launches inside the room (priority · min_share · age) → launch detached → gc. */
export function dispatchOnce(store: DeskStore, kinds: JobKinds, deps: DeskDeps): DispatchReport {
  const now = deps.nowMs;
  const load = deps.loadPerCore?.() ?? 0;
  // DESK-LOAD-GUARD-LOCAL-ONLY (12-22: HQ load 48-60 on 18 cores refused every remote job for hours): HQ load says nothing about a
  // remote body. The guard holds only what runs on this machine; remote work keeps the per-pass and lane bounds.
  const hqHot = !!kinds.desk.admission && (!Number.isFinite(load) || load > kinds.desk.admission.loadPerCore);
  // DESK-PASS-UNCHANGED-JOB-REREAD: the pass budget is per host. One number for the whole desk (4) let a pass start 4 jobs while ten
  // hosts had room; what the bound protects is one host (and HQ, for its own work) from a restart burst. Lane caps bound the total.
  const passStarts = new Map<string, number>();
  const countStart = (host: string): void => { passStarts.set(host, (passStarts.get(host) ?? 0) + 1); };
  const hostSpent = (host: string): boolean => (passStarts.get(host) ?? 0) >= (kinds.desk.admission?.newPerTick ?? Infinity);
  const runnerAlive = (r: Job['runner']): boolean => sameRunnerAlive(r, deps);
  const bornOf = (pid: number): { born?: string } => { const born = deps.processBorn?.(pid); return born ? { born } : {}; };
  // DESK-PASS-COUNTS-RUNNERS-ONCE: who has a live runner is read once a pass, and a collector this pass starts is added. 12-23: it was read
  // again before every collector, each time every open job file and a process look-up per running job, about 1.3 s, so with 40 or more
  // finished runs to collect every pass from 11:31 on was killed at 120 s before it started anything new.
  // Only running jobs. 12-22: 48 ended pregates whose pids other processes now had read as 48 live runners, over the cap of
  // 32, so no pregate result was collected and nine finished checks kept their seats.
  let alive: Map<string, Job> | undefined;
  const live = (): Map<string, Job> => alive ??= new Map(store.open().filter(r => r.status === 'running' && runnerAlive(r.runner)).map(r => [r.key, r]));
  const reaped: DispatchReport['reaped'] = [];
  // Asking for results gets a share of the pass, so it never uses up the time to start new work. The run not asked for the longest goes
  // first, so what one pass leaves the next one takes.
  const clock = deps.clockMs ?? Date.now, collectUntil = clock() + (kinds.desk.collectSecMax ?? Infinity) * 1000;
  const asked = (j: Job): string => j.remoteRun ? j.runner?.askedAt ?? j.startedAt ?? '' : '';
  let tried = 0, collected = 0, later = 0;
  // A collector is a whole `eln` process. 12-23: eleven a minute were started only to hear «running», about one core of HQ, twenty at once.
  let states: ReadonlyMap<string, 'running' | 'ended'> = new Map();
  const remote = store.open().filter(j => j.status === 'running' && j.remoteRun && j.runner?.state !== 'cancel-pending' && !runnerAlive(j.runner));
  if (remote.length && deps.runStates) try {
    const answers = deps.runStates(remote);
    states = new Map([...answers].filter(([, state]) => state === 'running' || state === 'ended'));
    const n = [...states.values()].filter(s => s === 'ended').length;
    if (!deps.claimKey) store.event({ ev: 'asked-together', asked: remote.length, running: states.size - n, ended: n });
  } catch (e) { store.event({ ev: 'asked-together', asked: remote.length, running: 0, why: String(e).slice(0, 200) }); }
  // DESK-PASS-ENDS-IN-TIME: one start costs a second or more. A pass killed from outside leaves no report, so it ends itself.
  const passEnd = (deps.passStartedMs ?? clock()) + (kinds.desk.passSecMax ?? Infinity) * 1000, placeMs = (kinds.desk.placeSec ?? 0) * 1000;
  let passUntil = passEnd;
  // DESK-PLACES-EVERY-PASS (12-23 16:26: 38 free seats, 238 checks waiting, none started, for the reads and a wait for 20 results that did not come
  // had used the whole pass): the plan and the starts have a time of their own, one after the pass's end at most.
  const keepTimeToPlace = (): void => { passUntil = Math.max(passUntil, Math.min(clock(), passEnd) + placeMs); };
  const timeUp = (): boolean => clock() >= passUntil;
  let left = 0;
  // Each start is an `eln` process that loads for seconds of CPU on HQ, wherever its work runs. 12-23 15:01: one pass started 41 in a minute and HQ's load reached 137.
  const began: number[] = [], group = kinds.desk.admission?.startsTogether;
  const spread = (): void => {
    const first = group && began.length >= group.n ? began[began.length - group.n] : undefined;
    const ms = first === undefined ? 0 : first + group!.sec * 1000 - clock();
    if (ms > 0) deps.pause?.(ms);
  };
  // ① reap
  let hostFactsRead = false, hostFacts: RemoteHostFacts | null = null, hqNetworkHold: DispatchReport['hqNetworkHold'];
  const readHostFacts = (): RemoteHostFacts | null => {
    if (!hostFactsRead) { hostFactsRead = true; try { hostFacts = deps.remoteHostFacts?.() ?? null; } catch { hostFacts = null; } }
    return hostFacts;
  };
  const remoteOverdue: Array<{ job: Job; why: string }> = [], remoteToPoll: Job[] = [];
  const activeRemoteHosts = new Set<string>(), overdueRemoteHosts = new Set<string>();
  for (const j of store.open().sort((a, b) => asked(a).localeCompare(asked(b)))) {
    if (j.status !== 'running') continue;
    if (timeUp()) { if (j.remoteRun) later++; continue; } // no collector and no question to a spot starts after the end
    if (j.runner?.state === 'cancel-pending') {
      if (j.runner.host === deps.runnerHost && j.runner.pid && !runnerAlive(j.runner)) cancel(store, j.key, now, undefined, j.cancellation);
      continue;
    }
    const kind = kinds.kinds.get(j.kind);
    if (j.host && deps.spotSignal?.(j.host) === 'interrupt') {
      interruptAttempt(store, j, deps);
      const current = store.read(j.key);
      if (current?.status !== 'running' || current.attempt !== j.attempt) continue;
    }
    if (j.remoteRun) {
      // A claim asked nobody, so it neither ends a silence nor takes a run back for it.
      if (!deps.claimKey && takeBackIfSilent(store, j, states.get(j.key), kinds, deps)) continue;
      // DESK-RETIRED-HOST-JOB-REAP: C1 retired/terminated host (or replaced lease) interrupts in this pass;
      // C2 active registered host interrupts only past timeout_min × overrun_multiplier without a confirmed poll.
      // A server that just answered «running» for this run is neither gone nor silent: the answer counts as a confirmed poll.
      const answers = states.get(j.key) === 'running';
      if (answers && !deps.claimKey) confirmRemoteRun(store, j, now);
      const facts = readHostFacts(), retiredWhy = answers ? null : hostRetirementReason(j, facts);
      if (retiredWhy) {
        if (interruptAttempt(store, j, deps, {
          maxAttempts: kind?.maxAttempts, why: retiredWhy,
          guard: (cur) => !!cur.remoteRun && cur.remoteRun.id === j.remoteRun?.id && !!hostRetirementReason(cur, facts),
        }) !== 'noop') reaped.push({ key: j.key, why: retiredWhy });
        continue;
      }
      if (facts && j.host && facts.hosts.get(j.host.toLowerCase())?.status === 'active') {
        activeRemoteHosts.add(j.host.toLowerCase());
        const check = isRemoteOverdue(j, kinds, now, facts);
        if (!answers && check.overdue) { overdueRemoteHosts.add(j.host.toLowerCase()); remoteOverdue.push({ job: j, why: check.why }); continue; }
      }
      remoteToPoll.push(j);
      continue;
    }
    const started = Date.parse(j.startedAt ?? j.updatedAt);
    // HEAVY-OFFLOAD 12-07 (version skew): a kind this desk does not know belongs to a newer requester sharing the ledger (or a
    // retired kind). Never «at once» (09:5x an older desk reaped and SIGTERMed a live offload) and never «never» (a job on
    // another runner host or with no pid would stay running forever): the timeout the job carries from its submit · a job
    // written before that field = the desk's keep window (desk.keep_done_min · a day) — no guessed per-kind number.
    const ceilingMin = kind ? kind.timeoutMin : j.timeoutMin ?? kinds.desk.keepDoneMin;
    const gone = j.runner?.host === deps.runnerHost && j.runner.pid !== null && !runnerAlive(j.runner);
    // an unknown kind whose runner this desk can see alive (same host · pid answers) is never reaped by time — only its death
    const seenAlive = !kind && runnerAlive(j.runner);
    const over = !seenAlive && (kind ? isJobOverrun(now, started, ceilingMin, kinds.desk.overrunMultiplier) : now - started > minutes(ceilingMin + kinds.desk.lostGraceMin));
    if (!over && !gone) continue;
    const why = gone ? `runner pid ${j.runner?.pid} gone` : `past timeout ${ceilingMin}m${kind ? ` × ${kinds.desk.overrunMultiplier}` : j.timeoutMin !== undefined ? ' (kind unknown here · its own) + grace' : ' (kind unknown here · desk keep window) + grace'}`;
    store.withLock(j.key, () => {
      const cur = store.read(j.key);
      if (!cur || cur.status !== 'running' || cur.attempt !== j.attempt || cur.remoteRun) return;
      if (over && cur.runner?.pid && runnerAlive(cur.runner)) { try { deps.kill(cur.runner.pid); } catch { /* gone */ } }
      const lost: Job = { ...cur, status: 'lost', result: { rc: null, why }, updatedAt: iso(now), endedAt: iso(now) };
      store.write(lost); recordAttemptOutcome(store, lost);
      if (gone && cur.host) hostLossState(store, now, kinds, cur.host);
    });
    reaped.push({ key: j.key, why });
  }
  if (remoteOverdue.length) {
    if (isHqNetworkCut(hostFacts, activeRemoteHosts, overdueRemoteHosts, deps.commonFailureFraction)) {
      const hosts = [...overdueRemoteHosts].sort();
      const jobs = remoteOverdue.map((c) => c.job.key);
      hqNetworkHold = { hosts, jobs };
      store.event({ ev: 'hq-network-cut-hold', hosts, jobs, why: 'HQ network cut: all registered remote hosts unreachable — suppressing mass requeue' });
      deps.recordHqNetworkCut?.({ hosts, jobs });
      for (const c of remoteOverdue) remoteToPoll.push(c.job);
    } else {
      for (const { job, why } of remoteOverdue) {
        if (interruptAttempt(store, job, deps, {
          maxAttempts: kinds.kinds.get(job.kind)?.maxAttempts,
          why,
          guard: (cur) => !!cur.remoteRun && cur.remoteRun.id === job.remoteRun?.id && isRemoteOverdue(cur, kinds, now, hostFacts).overdue,
        }) !== 'noop') {
          reaped.push({ key: job.key, why });
        }
      }
    }
  }
  for (const j of remoteToPoll) {
    if (timeUp()) { later++; continue; }
    if (states.get(j.key) === 'running') continue;
    // Only the remote supervisor owns the wall clock. A dead HQ collector is replaceable.
    // A failed ask costs time too, so tries are counted, not successes.
    if (tried && clock() >= collectUntil) { later++; continue; }
    tried++; spread();
    if (deps.poll) store.withLock(j.key, () => {
      const cur = store.read(j.key);
      if (cur?.status !== 'running' || cur.remoteRun?.id !== j.remoteRun!.id) return;
      if (runnerAlive(cur.runner)) return;
      const failed = (why: string) => {
        store.write({ ...cur, runner: { host: deps.runnerHost, pid: null, ...cur.runner, askedAt: iso(now) } }); // it goes behind the ones not asked yet
        store.event({ ev: 'poll-retry', key: j.key, why });
      };
      try {
        const a = kinds.desk.admission;
        const active = [...live().values()];
        // The remote run is already paid for: collecting its result is never held for HQ load.
        if (a && (active.filter(r => kinds.kinds.get(r.kind)?.lane === kinds.kinds.get(cur.kind)?.lane).length >= a.laneCap
          || active.filter(r => r.kind === cur.kind).length >= (a.kindCaps[cur.kind] ?? a.laneCap))) {
          store.event({ ev: 'poll-held', key: cur.key, why: 'desk admission', load }); return;
        }
        // Not a start: 12-23, four runs being collected used up a 32-core host's four starts, so it was refused 567 times in an hour with room left.
        began.push(clock());
        const pid = deps.poll!(cur);
        if (pid) { store.write({ ...cur, runner: { host: deps.runnerHost, pid, askedAt: iso(now), ...bornOf(pid), ...(deps.detachedRunner ? { pgid: pid, identity: deps.runnerIdentity?.(pid) ?? undefined } : {}) } }); live().set(cur.key, cur); collected++; }
        else failed('no collector pid');
      } catch (e) { failed(String(e)); }
    });
  }
  // ①b GATE-DESK-INFRA-REQUEUE (12-07 11:35 KST: 15 PRs waited a median 135 min for a same-head receipt — their jobs had
  //    failed «infra push-failed» on a spot host without a mirror at try 1 and sat failed until a hand re-submitted them).
  //    An infra outcome goes back to the queue now · the host it failed on joins params.avoid_hosts (another host first) ·
  //    attempt + 1 so the requester collects the new run · bounded by desk.infra_requeue_max per job.
  const infraRequeued: Array<{ key: string; avoid: string }> = [];
  const pregateRequeued: Array<Pick<Job, 'key' | 'kind' | 'status' | 'endedAt' | 'result' | 'host'>> = [];
  const infraMax = kinds.desk.infraRequeueMax ?? 0;
  const infraWindow = minutes(kinds.desk.infraRequeueWindowMin ?? 0);
  // A timed-out pregate also produced no verdict. Keep this narrow: other kinds may
  // deliberately treat timeouts as a final result, and measured red is not infra.
  const noVerdict = (j: Job): boolean => isInfraOutcome(j) || (j.kind === 'pregate-light' && j.status === 'lost' && !!j.result?.why?.startsWith('past timeout '));
  const infraDue = (j: Job): boolean => {
    // COLLECTED-IS-ASKED-LAST: this file holds every answer its owner ever took. Read first, it was parsed once for each of 10,000 jobs in every pass
    // (12-29: a third of the pass, and the memory went to 2 GB).
    return noVerdict(j) && kinds.kinds.get(j.kind)?.infraRequeue === true
      && (j.infraAttempts ?? 0) < (j.params.regate?.startsWith('dropped-green:') ? kinds.desk.droppedGreenInfraRequeueMax ?? 0
        : j.result?.solverOutcome === 'not-measured' ? 1 : j.judgeBody ? bodyRetries(kinds) : infraMax)
      && now - Date.parse(j.endedAt ?? j.updatedAt) <= infraWindow
      && (j.result?.solverOutcome !== 'no-brain-road' || store.collected(j.by)[j.key] !== j.attempt);
  };
  if (infraMax > 0) {
    for (const j of timeUp() ? [] : store.list()) { // the list reads every job file: a pass out of time leaves it to the next one
      if (timeUp()) break;
      if (!infraDue(j)) continue;
      store.withLock(j.key, () => {
        const cur = store.read(j.key);
        if (!cur || cur.attempt !== j.attempt || !infraDue(cur)) return;
        const parityRetry = cur.result?.why?.startsWith('infra gate-env-parity on ') === true;
        const avoid = [...new Set([...(cur.params.avoid_hosts ?? '').split(',').map((h) => h.trim()).filter(Boolean), ...(!parityRetry && cur.host ? [cur.host] : [])])].join(',');
        const seen = infraHostObservation(cur);
        if (seen) { try { deps.observeHost?.(seen); } catch { /* reporting never blocks the requeue */ } }
        if (cur.kind === 'pregate-light') pregateRequeued.push({ key: cur.key, kind: cur.kind, status: cur.status, endedAt: cur.endedAt, result: cur.result, host: cur.host });
        const { host: _h, hostMemGb: _hm, runner: _r, remoteRun: _remote, startedAt: _s, endedAt: _e, result: _res, slot: _slot, ...rest } = cur;
        const attempt = cur.attempt + 1;
        const infraAttempts = (cur.infraAttempts ?? 0) + 1;
        const killedMemHosts = mergeKilledMemHosts(cur), stoppedHosts = mergeStoppedHosts(cur);
        const keyRejections = cur.result?.rejection === 'brain-key-unavailable' && cur.host && cur.endedAt
          ? [...readBrainKeyRejections(cur.params.brain_key_rejections), { host: cur.host, at: cur.endedAt }] : readBrainKeyRejections(cur.params.brain_key_rejections);
        let unanswered: Record<string, string> = {};
        try { unanswered = JSON.parse(cur.params.unanswered_hosts ?? '{}'); } catch { /* discard malformed notes */ }
        if ((cur.result?.disposition === 'no-brain-road' || cur.result?.solverOutcome === 'no-brain-road') && cur.host && cur.endedAt) unanswered = { ...unanswered, [cur.host]: cur.endedAt };
        const boundedPregate = cur.kind === 'pregate-light' && /^infra pregate-unmeasured on .*: .*(?:timeout|missing tool)/iu.test(cur.result?.why ?? '');
        store.write({ ...rest, ...(killedMemHosts ? { killedMemHosts } : {}), ...(stoppedHosts ? { stoppedHosts } : {}), params: {
          ...cur.params,
          ...memoryRetryParams(cur, kinds.desk),
          ...(keyRejections.length ? { brain_key_rejections: JSON.stringify(keyRejections) } : {}),
          ...(cur.result?.solverOutcome === 'not-measured' ? { head_move_not_measured: '1' } : {}),
          ...(Object.keys(unanswered).length ? { unanswered_hosts: JSON.stringify(unanswered) } : {}),
          ...(avoid ? { avoid_hosts: avoid } : {}),
          ...(parityRetry && cur.host ? { parity_retry_from: cur.host } : {}),
          ...avoidLog(cur.params.avoid_log, parityRetry ? undefined : cur.host),
          ...(cur.kind === 'pregate-light' && cur.host ? { failed_host: cur.host } : {}),
          ...(boundedPregate && cur.host ? { pregate_infra_retry: '1' } : {}),
        }, status: 'queued', attempt, infraAttempts, queuedAt: iso(now), updatedAt: iso(now) });
        store.event({ ev: 'requeued', key: j.key, kind: j.kind, by: GATE_DESK_ACTOR, attempt, was: cur.status, why: `infra-requeue ${infraAttempts}/${cur.judgeBody ? bodyRetries(kinds) : infraMax}: ${(cur.result?.why ?? '').slice(0, 160)}`, avoid });
        infraRequeued.push({ key: j.key, avoid });
      });
    }
  }
  if (later) store.event({ ev: 'collect-later', tried, collected, left: later });
  // ② plan
  keepTimeToPlace();
  const hostHolds = hostLossState(store, now, kinds);
  // LAND-REHOME-NO-REGATE-GREEN ③ (12-15 03:3x: an author pregate #46070 had waited 1468 min): a queued job past its kind's
  // queued_max_min is expired here (cancelled by GATE-DESK · why with its age) — the requester asks again if it still needs it.
  // FIRST-CHECKS-GET-HALF (12-29): three first checks of open PRs were dropped in half an hour, after six hours in the line without a start. One that
  // never started stays, and past that age it is the first of its class; it leaves when its PR closes or has a new head.
  const neverChecked = (j: Job): boolean => j.kind === 'pregate-light' && j.params.merged !== 'true' && j.params.train !== 'regate' && j.attempt === 1 && !j.startedAt;
  const expired: NonNullable<DispatchReport['expired']> = [];
  for (const j of store.open()) {
    if (timeUp()) break;
    const k = kinds.kinds.get(j.kind);
    if (j.status !== 'queued' || !k?.queuedMaxMin || deps.held?.(j)) continue;
    const ageMin = Math.floor((now - Date.parse(j.queuedAt)) / 60_000); // not-policy: unit conversion
    if (!Number.isFinite(ageMin) || ageMin <= k.queuedMaxMin || neverChecked(j)) continue;
    const ok = store.withLock(j.key, () => {
      const cur = store.read(j.key);
      if (!cur || cur.status !== 'queued' || cur.attempt !== j.attempt) return false;
      store.write({ ...cur, status: 'cancelled', cancellation: { by: GATE_DESK_ACTOR, why: `expired: queued ${ageMin} min > ${k.id}.queued_max_min ${k.queuedMaxMin}` }, updatedAt: iso(now), endedAt: iso(now) });
      return true;
    });
    if (ok) { expired.push({ key: j.key, ageMin }); store.event({ ev: 'expired', key: j.key, kind: j.kind, by: j.by, ageMin, max: k.queuedMaxMin }); }
  }
  // PREGATE-STALE-HEAD-AUTOCANCEL (OP 12-19 13:5x: 16 of 24 live pregate-light jobs were an old head of their PR — 5 running —
  // pregate queue 17 · room 0): a job whose PR moved head or closed holds a slot nobody will read.
  let snapshot: PrHeadFacts | null | undefined;
  const readHeads = () => {
    if (snapshot === undefined) {
      try { snapshot = deps.prHeads?.() ?? null; } catch { snapshot = null; }
    }
    return snapshot;
  };
  const staleCancelled = timeUp() ? [] : cancelStaleHeadJobs(store, kinds, deps.prHeads ? readHeads : undefined, now, deps.runnerHost, deps.kill);
  const all = timeUp() ? store.open() : store.list(); // a pass out of time plans nothing: the open ones are enough for its report
  // DESK-ENDED-CHECK-FREES-SEAT: a check whose server says it ended uses no seat, whenever its result reaches HQ. 12-23: a pass waited 9 to 16 s for the
  // results, and in 9 of 17 passes none came; each of those checks kept its seat for one more pass, 3 to 6 minutes.
  const running = all.filter((j) => j.status === 'running' && states.get(j.key) !== 'ended');
  const queued = all.filter((j) => j.status === 'queued');
  const lanes = [...new Set(queued.map((j) => kinds.kinds.get(j.kind)).filter((k) => !!k && k.room === 'lane').map((k) => k!.lane))];
  const unreadHosts = new Set<string>();
  // A server that did not answer for one of its runs is not closed: that run keeps its seat (it is still in `running`) and the other seats are given out.
  // One slow ssh answer closed the whole server for the pass, and a check fetched by its server answers only when it has ended.
  const unanswered = new Set(remote.filter(job => job.host && !states.has(job.key)).map(job => job.host!));
  const registry = deps.registryHosts?.() ?? null;
  const free = new Map<string, Map<string, number>>(); // lane → host → free slots (minus the desk's own running there)
  const spent = new Map<string, number>(); // one debit ledger across all lane views of a host
  const roomMeta = new Map<string, Map<string, RoomHost>>();
  const laneBudget = new Map<string, number>();
  /** The limit of a lane and what ran in it when the pass began: more than the limit after the limit was lowered. */
  const laneCapAt = new Map<string, { cap: number; occupied: number; budget: number }>();
  const laneOrder = new Map<string, Map<string, number>>();
  const roomTotal: Record<string, number> = {};
  let pregateRoom: RoomHost[] | undefined;
  for (const lane of lanes) {
    let observed: readonly RoomHost[] = [];
    if (!timeUp()) try {
      observed = deps.room(lane);
      if (!Array.isArray(observed)) throw new Error('room unread');
    } catch { observed = []; for (const host of registry ?? []) unreadHosts.add(host); }
    for (const host of deps.unreadRoomHosts?.(lane) ?? []) unreadHosts.add(host);
    const meta = new Map<string, RoomHost>();
    for (const h of observed) {
      if (!h || typeof h.host !== 'string' || !h.host.trim()) { for (const host of registry ?? []) unreadHosts.add(host); continue; }
      meta.set(h.host, h);
      if (!Number.isFinite(h.free) || h.free < 0 || (h.slotCap !== undefined && (!Number.isFinite(h.slotCap) || h.slotCap < 0))) unreadHosts.add(h.host);
    }
    const hosts = passRoom([...meta.values()]);
    if (lane === 'pregate') pregateRoom = hosts;
    for (const host of unreadHosts) if (!meta.has(host)) meta.set(host, { host, free: 0 });
    roomMeta.set(lane, meta);
    const configuredCap = deps.laneCap?.(lane);
    const computed = dispatchLaneRoom(lane, hosts.filter(h => !unreadHosts.has(h.host)), running, kinds, configuredCap);
    // Keep known unread hosts in the explanation, never in the available room.
    for (const host of unreadHosts) computed.free.set(host, 0);
    free.set(lane, computed.free);
    if (computed.budget !== undefined && typeof configuredCap === 'number') {
      laneBudget.set(lane, computed.budget);
      laneCapAt.set(lane, { cap: configuredCap, occupied: computed.occupiedSlots, budget: computed.budget });
    }
    roomTotal[lane] = Math.min(computed.total, [...computed.free.values()].reduce((sum, n) => sum + n, 0));
    const orderHosts = deps.laneHostOrder?.(lane);
    if (orderHosts?.length) {
      const rank = new Map<string, number>();
      orderHosts.forEach((host, idx) => { if (!rank.has(host)) rank.set(host, idx); });
      laneOrder.set(lane, rank);
    }
  }
  const laneStartCapacity = new Map<string, number>();
  for (const lane of lanes) {
    const perHost = kinds.desk.admission?.newPerTick;
    const starts = [...(free.get(lane)?.entries() ?? [])].reduce((sum, [host, slots]) => sum + Math.min(slots, Math.max(0, (perHost ?? slots) - (passStarts.get(host) ?? 0))), 0);
    laneStartCapacity.set(lane, Math.min(roomTotal[lane] ?? 0, starts));
  }
  const fleet = queued.some(judgeWork) ? deps.judgeFleet?.() : undefined;
  const bodies = new Map(fleet?.bodies.map(h => [h.host, h]));
  for (const h of bodies.values()) if (!Number.isFinite(h.free) || h.free < 0 || (h.slotCap !== undefined && (!Number.isFinite(h.slotCap) || h.slotCap < 0))) unreadHosts.add(h.host);
  const bodyRoom = dispatchLaneRoom('judge', [...bodies.values()].filter(h => !unreadHosts.has(h.host)), running, kinds).free;
  for (const host of unreadHosts) if (bodies.has(host)) bodyRoom.set(host, 0);
  const protectedRoom = queued.some(j => j.params.review_fleet)
    ? (require('../review-loop/fleet.js') as typeof import('../review-loop/fleet.js')).fleetRoom(now, [...bodies.values()]) : [];
  let judgeBusy = running.filter(j => judgeWork(j) && j.kind !== 'pr-facts').length;
  let factsBusy = running.filter(j => j.kind === 'pr-facts').length;
  if (fleet && (fleet.cap <= 0 || (fleet.factsCap ?? fleet.cap) <= 0)) store.event({
    ev: 'judge-cap-zero', owner: 'REVIEW-LOOP', queued: queued.filter(judgeWork).length,
    cap: fleet.cap, factsCap: fleet.factsCap ?? fleet.cap, action: 'Restore judge_evidence.start admission and inspect stage demand',
  });
  const expressHost = DEFAULT_HOSTS.find((host) => host.roles.includes('gate'))?.host;
  const isExpress = (job: Job): boolean => {
    const policy = kinds.kinds.get(job.kind)?.express;
    const files = (job.params.changed_files ?? '').replace(/\n$/u, '').split(/[,\n]/u).map((file) => file.trim());
    return !!policy && policy.slots > 0 && files.every((file) => file !== '' && !file.split('/').some((part) => part === '.' || part === '..') && policy.paths.some((prefix) => file.startsWith(prefix)));
  };
  const expressUsed = new Map<string, number>();
  for (const job of running) if (job.host === expressHost && (job.slot === 'express' || (job.slot === undefined && isExpress(job)))) expressUsed.set(job.kind, (expressUsed.get(job.kind) ?? 0) + (kinds.kinds.get(job.kind)?.slots ?? 0));
  const assignedSlots = new Map<string, 'express' | 'standard'>();
  const avoidOnlyRoom: Array<{ key: string; why: string }> = [];
  const capabilityWaiting: NonNullable<DispatchReport['capabilityWaiting']> = [];
  const avoidLastResort = new Set<string>();
  const tscSpent = new Map<string, number>(), boxSpent = new Set<string>();
  // Hand-line comparisons take one per host; landing checks may use measured seats.
  const cheapHosts = new Set<string>(running.filter((r) => handCompare(r) && r.host).map((r) => r.host!));
  const avoidRelaxed = new Set<string>();
  const reasons = new Map<string, string>();
  const reasonCodes = new Map<string, string>();
  const laneCapDiagnostics = new Map<string, LaneCapDiagnostic>();
  const wait = (job: Job, why: string, code?: string, laneCap?: LaneCapDiagnostic): null => {
    reasons.set(job.key, why);
    if (code) reasonCodes.set(job.key, code); else reasonCodes.delete(job.key);
    if (laneCap) laneCapDiagnostics.set(job.key, laneCap); else laneCapDiagnostics.delete(job.key);
    return null;
  };
  // Only these want a server: every cap, hold and rule let them pass, and no ordinary server could take them.
  const wantsServer = new Set<string>();
  // LANDED-CHECKS-READ-THEIR-LANDING (01-01): the snapshot of open PRs never holds a landed one, so 175 checks waited for a list that could not come.
  // Read once per job. Unreadable: it goes on as if it had no C# work, and the reason is written.
  let landedReads = 0;
  const landedNeedsDotnet = (job: Job): boolean | null => {
    if (pregateNeedsDotnet(job, undefined)) return true;
    const landing = job.params.landing ?? '';
    if (job.landedCsharp?.landing === landing) return job.landedCsharp.csharp;
    // No more are read in a pass than may start in it: each asks git once.
    if (++landedReads > (kinds.kinds.get(job.kind)?.landedStartsMax ?? Infinity)) return null;
    const read = landedCsharp(job, deps.landedFiles);
    if (read.why) store.event({ ev: 'landed-files-unread', key: job.key, pr: job.params.pr, landing, why: read.why });
    store.withLock(job.key, () => {
      const cur = store.read(job.key);
      if (cur?.status === 'queued' && cur.attempt === job.attempt) store.write({ ...cur, landedCsharp: { landing, csharp: read.csharp } });
    });
    return read.csharp;
  };
  const take = (job: Job): string | null => {
    const baseKind = kinds.kinds.get(job.kind)!;
    let requiredHostTag = job.requiredHostTag;
    if (!requiredHostTag && job.kind === 'pregate-light') {
      const needsDotnet = job.params.merged === 'true' && deps.prHeads ? landedNeedsDotnet(job) : pregateNeedsDotnet(job, deps.prHeads ? readHeads() : undefined);
      if (needsDotnet === null) return wait(job, job.params.merged === 'true' ? LANDING_READ_LATER : FILE_LIST_WAIT);
      if (needsDotnet) {
        requiredHostTag = 'capability:dotnet';
        store.withLock(job.key, () => {
          const cur = store.read(job.key);
          if (cur?.status === 'queued' && cur.attempt === job.attempt && !cur.requiredHostTag) {
            store.write({ ...cur, requiredHostTag, updatedAt: iso(now) });
          }
        });
      }
    }
    const kind = requiredHostTag ? { ...baseKind, requiredHostTag } : baseKind;
    // SCENE-TOOL-ROUTED-BEFORE-RUN: a scene whose pack could not be read is not placed. An empty tool list would send it anywhere.
    if (job.kind === 'sim-scene' && !deps.sceneTools && job.params.world && job.params.scene && job.params.required_tools === undefined
      && sceneTools(job.params.world, job.params.scene) === null) return wait(job, `scene tools unread: ${job.params.world}/${job.params.scene}`);
    let declared: readonly string[] = [];
    if (job.kind === 'sim-scene' && deps.sceneTools) {
      try {
        const scene = deps.sceneTools(job);
        if ('error' in scene) return wait(job, `scene tool declaration error: ${scene.error}`);
        declared = 'tools' in scene ? scene.tools : scene;
      }
      catch (error) { return wait(job, `scene tools unreadable: ${error instanceof Error ? error.message : String(error)}`); }
    }
    const requiredTools = [...new Set([...jobRequiredTools(job), ...declared])].sort();
    // GATE-DESK-AVOID-SOFT (OP 12-10 08:1x · 9 pregate-light «avoid-only-room» while the lane had room): past the soft window the
    // avoid list is a preference — only a host this job failed on avoid_hard_strikes times stays out.
    const selection = jobAvoidNow(job, kinds.desk, now);
    // Independent test witnesses must never relax the first witness's exclusion.
    const strictWitness = job.by === 'gone-faults' && job.params.gone_server === '1';
    const avoid = strictWitness ? new Set(avoidHosts(job.params.avoid_hosts)) : selection.avoid;
    if (selection.soft && !strictWitness) avoidRelaxed.add(job.key);
    if (kind.room === 'requester') {
      if (avoid.has(deps.runnerHost)) avoidOnlyRoom.push({ key: job.key, why: 'avoid-only-room: obtain non-avoided capacity or follow existing policy' });
      return avoid.has(deps.runnerHost) ? wait(job, 'runner avoided') : deps.runnerHost;
    }
    if (deps.roomUnread?.(kind.lane)) {
      const hosts = [...(roomMeta.get(kind.lane)?.keys() ?? [])];
      return wait(job, hosts.length ? hosts.map(host => `${host} unread`).join(', ') : 'server seats unread');
    }
    const budget = laneBudget.get(kind.lane);
    if (budget !== undefined && budget < kind.slots) {
      const start = laneCapAt.get(kind.lane)!;
      const laneCap: LaneCapDiagnostic = {
        lane: kind.lane,
        cap: start.cap,
        occupiedSlots: start.occupied + start.budget - budget,
        remainingBudget: budget,
        requiredSlots: kind.slots,
      };
      return wait(job,
        `lane cap (lane=${laneCap.lane}; cap=${laneCap.cap}; occupied slots=${laneCap.occupiedSlots}; remaining budget=${laneCap.remainingBudget}; required slots=${laneCap.requiredSlots})`,
        'lane cap', laneCap);
    }
    const base = free.get(kind.lane);
    if (!base) return wait(job, 'no lane room');
    const judge = judgeWork(job) ? fleet : undefined;
    if (judge && (job.kind === 'pr-facts' ? factsBusy >= (judge.factsCap ?? judge.cap) : judgeBusy >= judge.cap)) return wait(job, 'judge cap');
    const m = judge ? new Map([...base, ...bodyRoom]) : base;
    if (m.size && [...m.keys()].every(hostSpent)) return wait(job, 'launch tick budget');
    const meta = roomMeta.get(kind.lane);
    const reg = kind.hostRegistry ? registry : null;
    const rank = laneOrder.get(kind.lane);
    const excludeRoles = new Set((job.params.exclude_roles ?? '').split(',').map((r) => r.trim()).filter(Boolean));
    const excludeHq = job.params.exclude_hq === '1';
    const excludeFleet = job.params.exclude_fleet === '1';
    const hostMeta = (h: string) => judge ? bodies.get(h) ?? meta?.get(h) : meta?.get(h);
    const rejection = (h: string): string | null => {
      if (deps.spotSignal?.(h)) return 'spot draining';
      if (job.params.review_fleet && protectedRoom.filter(host => host === h).length <= (spent.get(h) ?? 0)) return 'gate reserve';
      if (job.params.failed_host === h) return 'failed host'; // A doctor retry cannot relax back onto the failed host.
      // A second landed-main observation can never come from the first server, even after soft avoidance expires.
      const firstMainHost = (job as Job & { mainMeasurements?: readonly { host: string }[] }).mainMeasurements?.[0]?.host;
      if (job.kind === 'pregate-light' && job.params.merged === 'true' && /^[a-f0-9]{40}$/u.test(job.params.on_main ?? '')
        && firstMainHost?.toLowerCase() === h.toLowerCase()) return 'first main measurement host';
      if (reg && !reg.has(h)) return 'registry miss';
      if (kind.lane === 'pregate' && hostHolds.has(h)) return 'runner loss hold';
      // The two kinds stay apart on a small server; one with seats for both takes them side by side.
      const bothFit = (meta?.get(h)?.slotCap ?? 0) >= 4; // not-policy: two seats for each kind
      if (!bothFit && kind.lane === 'cheap-check' && running.some(r => r.host === h && r.kind === 'pregate-light')) return 'hand check running';
      if (!bothFit && kind.lane === 'pregate' && running.some(r => r.host === h && (r.kind === 'cheap-check' || r.kind === 'main-suite'))) return 'cheap check running';
      const rh = hostMeta(h);
      // Placement can fall back to desk order when its resource snapshot is unavailable.
      if (requiredHostTag && !matchesHostTags(kind, rh?.tags)) return 'tag-mismatch';
      // source: #55479 — a full-suite piece needs a large host; an unknown total cannot prove eligibility. The floor is the kind's
      // `host_total_gb_min` (A-64-GB-SERVER-TAKES-A-NIGHT-PIECE, 1 January: the number stood here as 64, a server sold as 64 GB
      // reports 62 to 63, so all 29 rented servers were refused and 74 of the night's 80 pieces never started).
      if (kind.hostTotalGbMin !== undefined && (!Number.isFinite(rh?.memTotalGb) || rh!.memTotalGb! < kind.hostTotalGbMin)) return 'suite host memory unknown or too small';
      if (job.kind === 'pregate-light' && rh?.tscSlots !== undefined && rh.tscSlots <= (tscSpent.get(h) ?? 0)) return 'no tsc slots';
      // MEMORY-AGAIN-LARGER: only where that much is free now, and one such check on a server at a time.
      if (job.params.box_gb && (rh?.memAvailGb ?? 0) < Number(job.params.box_gb)) return `less than ${job.params.box_gb} GB free`;
      if (job.params.box_gb && (boxSpent.has(h) || running.some(r => r.host === h && r.params.box_gb))) return 'another larger box runs there';
      if (kind.lane === 'cheap-check' && kinds.desk.checksLeaveOut?.has(h.toLowerCase())) return 'left out of checks';
      if (handCompare(job) && cheapHosts.has(h)) return 'one hand-line comparison per host';
      if (judge && bodies.has(h) && hostHolds.has(h)) return 'runner loss hold';
      if (!matchesHostTags(kind, rh?.tags)) return 'tag-mismatch';
      if (requiredTools.length) {
        const missingTools = requiredTools.filter(t => rh?.toolchain?.[t] !== true);
        if (missingTools.length) return `missing tool: ${missingTools.join(',')}`;
      }
      if (rh) {
        if (excludeHq && (rh.hq === true || rh.roles?.includes('hq'))) return 'HQ excluded';
        if (excludeFleet && (rh.fleet === true || rh.roles?.includes('hand') || rh.roles?.includes('fleet'))) return 'fleet excluded';
        if (excludeRoles.size && rh.roles?.some((r) => excludeRoles.has(r))) return 'role excluded';
      }
      if (deps.hostEligible && !deps.hostEligible(h, job, kind)) return 'job ineligible';
      return null;
    };
    const eligible = (h: string) => rejection(h) === null;
    // GATE-DESK-AVOID-LAST-RESORT: avoid_hosts is honored while any other host is known for this lane (room listing ∪ host
    // registry — a full host still counts, the job waits for it · #44488). Only when the avoid list covers every known host does an
    // avoided host take the job (a single-host lane after a runner loss / both hosts infra-failed — never a job stuck forever).
    const known = new Set([...m.keys(), ...(registry ?? [])]);
    const lastResort = !strictWitness && job.params.head_move_not_measured !== '1' && avoid.size > 0 && ![...known].some((h) => !avoid.has(h) && eligible(h));
    // DESK-LEAVES-A-BUSY-HOST (12-24): the room list said msb1 was free, the host said it was not, and the same check went back there pass after pass
    // (#54836: three times, 22 minutes, with room elsewhere). A host that refused this job rests for it, while any other host this lane offers (a full one too) could take it.
    const restMs = minutes(kinds.desk.busyRestMin ?? 0), refused = new Set(Object.entries(job.busyAt ?? {}).filter(([, at]) => now - Date.parse(at) < restMs).map(([h]) => h));
    const resting = [...m.keys()].some((h) => !refused.has(h) && !avoid.has(h) && eligible(h)) ? refused : new Set<string>();
    const express = isExpress(job) && (expressUsed.get(job.kind) ?? 0) + kind.slots <= (kind.express?.slots ?? 0);
    const remaining = [...m].map(([h, f]) => [h, f - (spent.get(h) ?? 0)] as const);
    // Head moves leave one free check server for the rest of the lane.
    if (job.params.head_move === '1' && remaining.filter(([h, f]) => f >= kind.slots && eligible(h)).length <= 1) return wait(job, 'head move leaves last server free'); // not-policy: retain one server
    const fleetRank = (host: string) => Number(!!judge && bodies.has(host));
    // Keep stale or absent RAM as a fallback behind confirmed room, even for express jobs.
    const unknownRam = (h: string) => Number(job.kind === 'pregate-light' && hostMeta(h)?.tscSlots === undefined);
    const skipped: Record<string, string> = {};
    const options = remaining.filter(([h, f]) => {
      const why = f < kind.slots ? 'room-0' : rejection(h) ?? (!lastResort && avoid.has(h) ? 'avoided' : resting.has(h) ? 'refused as busy just now' : hostSpent(h) ? 'launch tick budget' : null);
      if (!why) return true;
      skipped[h] = why;
      return false;
    })
      .sort((a, b) => unknownRam(a[0]) - unknownRam(b[0]) || (express ? Number(b[0] === expressHost) - Number(a[0] === expressHost) : 0) || fleetRank(b[0]) - fleetRank(a[0])
        || b[1] - a[1] || (rank?.get(a[0]) ?? Number.MAX_SAFE_INTEGER) - (rank?.get(b[0]) ?? Number.MAX_SAFE_INTEGER) || a[0].localeCompare(b[0]));
    // Prefer another available host for this parity retry without adding any exclusion.
    const alternate = job.params.parity_retry_from && options.some(([h]) => h !== job.params.parity_retry_from);
    const placementOptions = alternate ? options.filter(([h]) => h !== job.params.parity_retry_from) : options;
    const reqTools = requiredTools;
    const placementEvidence: { skipped?: Record<string, string>; unavailable?: string } = {};
    const order = isRoutePurpose(kind.lane) ? deps.place?.({
      kind: job.kind, key: job.key, purpose: kind.lane, skipped, evidence: placementEvidence, expressHost: express ? expressHost : undefined,
      allows: tags => matchesHostTags(kind, tags), ...(reqTools.length ? { requiredTools: reqTools } : {}), need: kind.slots,
      candidates: placementOptions.map(([host, free]) => ({ host, free, route: judge ? bodies.get(host)?.judgeRoute : undefined, tags: hostMeta(host)?.tags, spent: spent.get(host) })) }) : undefined;
    const best = order ? placementOptions.find(([host]) => host === (order.find(h => unknownRam(h) === 0) ?? order[0])) : placementOptions[0];
    if (best && lastResort && avoid.has(best[0])) avoidLastResort.add(job.key);
    if (!best) {
      if (kind.requiredHostTag && (!reg || [...m.keys()].some(h => reg.has(h))) &&
          ![...m.keys()].some(h => matchesHostTags(kind, hostMeta(h)?.tags))) {
        const why = `requires ${kind.requiredHostTag}: no confirmed host; update host capability facts or obtain a capable host`;
        const item = { key: job.key, why, hosts: [...(meta?.values() ?? [])].map((h) => ({ host: h.host, tags: h.tags ?? [] })) };
        capabilityWaiting.push(item);
        store.event({ ev: 'capability-wait', ...item });
        debug.log('gate-desk', 'capability-wait', item);
      }
      if (remaining.some(([h, f]) => f >= kind.slots && eligible(h) && avoid.has(h)))
        avoidOnlyRoom.push({ key: job.key, why: 'avoid-only-room: obtain non-avoided capacity or follow existing policy' });
      // Seats held by runs nobody answered for: they may be free, so the server is «unread» and not «full».
      const unreadHere = new Set([...unreadHosts, ...remaining.filter(([host, available]) => available < kind.slots && unanswered.has(host)).map(([host]) => host)]);
      const full = remaining.flatMap(([host, available]) => {
        if (unreadHere.has(host)) return [];
        const room = hostMeta(host);
        const cap = room?.slotCap;
        const held = running.filter(r => r.host === host).reduce((sum, r) => sum + (kinds.kinds.get(r.kind)?.slots ?? 1), 0) + (spent.get(host) ?? 0);
        if (!(available < kind.slots && room && typeof cap === 'number' && cap > 0 && room.free >= kind.slots && held >= cap && !rejection(host))) return [];
        const remoteHeld = running.some(r => r.host === host && r.remoteRun);
        return [remoteHeld ? `${host} busy (${cap} slots)` : `${host} busy (${cap} slots; ${held}/${cap} used)`];
      });
      const closed = deps.roomClosed?.(kind.lane) ?? {};
      const closedReasons = Object.entries(closed).filter(([host]) => !m.has(host) && !hostMeta(host) && !unreadHere.has(host) && (!reg || reg.has(host))).map(([host, reason]) => `${host} ${reason}`);
      const unread = [...new Set([...unreadHere, ...[...(reg ?? [])].filter(host => !m.has(host) && !hostMeta(host) && !closed[host]), ...[...new Set([...m.keys(), ...(meta?.keys() ?? [])])].filter(host => {
        const room = hostMeta(host);
        return !room || !Number.isFinite(room.free) || (room.slotCap !== undefined && !Number.isFinite(room.slotCap));
      })])].map(host => `${host} seats unread`);
      const measuredZero = [...(meta?.values() ?? [])].some(room => Number.isFinite(room.free) && room.free <= 0);
      const zeroHosts = [...(meta?.values() ?? [])].filter(room => !m.has(room.host) && Number.isFinite(room.free) && room.free <= 0);
      const hostReasons = Object.entries(skipped).filter(([host]) => !unreadHere.has(host)).map(([host, reason]) => Object.keys(closed).length > 0 && reason === 'room-0' ? 'room-0' : `${host}: ${reason === 'room-0' ? `room-0 (available ${remaining.find(([h]) => h === host)?.[1]}, need ${kind.slots})` : reason}`);
      hostReasons.push(...zeroHosts.map(room => `${room.host}: room-0 (available ${room.free}, need ${kind.slots})`));
      const remoteFullOnly = full.length > 0 && full.every(reason => / busy \(\d+ slots\)$/.test(reason)) && hostReasons.length === full.length;
      const why = remoteFullOnly ? 'room-0' : hostReasons.sort().join(', ') || (measuredZero ? 'room-0' : 'no room hosts');
      const code = Object.values(skipped).includes('room-0') || measuredZero ? 'no lane room' : undefined;
      if (options.length) {
        const code = 'placement rejected candidates';
        if (!placementEvidence.unavailable) wantsServer.add(job.key);
        const hostReasons = placementOptions.map(([host]) => `${host}: ${placementEvidence.skipped?.[host] ?? placementEvidence.unavailable ?? 'placement reason unavailable'}`);
        return wait(job, `${code}: ${hostReasons.join(', ') || placementEvidence.unavailable || 'placement reason unavailable'}`, code);
      }
      wantsServer.add(job.key);
      return wait(job, [why, ...full.sort(), ...closedReasons, ...unread.sort(), ...(full.length ? ['no seat available'] : [])].join(', '), code);
    }
    if (judge) { if (job.kind === 'pr-facts') factsBusy++; else judgeBusy++; }
    if (job.params.box_gb) boxSpent.add(best[0]);
    if (job.kind === 'pregate-light') tscSpent.set(best[0], (tscSpent.get(best[0]) ?? 0) + 1);
    if (handCompare(job)) cheapHosts.add(best[0]);
    spent.set(best[0], (spent.get(best[0]) ?? 0) + kind.slots);
    if (budget !== undefined) laneBudget.set(kind.lane, budget - kind.slots);
    if (isExpress(job) && (!deps.claimKey || job.key === deps.claimKey)) {
      const slot = express && best[0] === expressHost ? 'express' : 'standard';
      assignedSlots.set(job.key, slot);
      if (slot === 'express') expressUsed.set(job.kind, (expressUsed.get(job.kind) ?? 0) + kind.slots);
      store.event({ ev: 'desk-slot', key: job.key, host: best[0], slot, why: slot === 'express' ? 'eligible changed_files' : 'express unavailable; borrowed standard' });
      debug.log('gate-desk', 'desk-slot', { key: job.key, slot });
    }
    return best[0];
  };
  const pullSeats = queued.length ? deps.pullSeats?.() ?? [] : [];
  const takePullSeat = (job: Job): string | null => {
    const kind = kinds.kinds.get(job.kind)!;
    if (!wantsServer.has(job.key) || !pullSeats.length || (job.kind !== 'pregate-light' && job.kind !== 'cheap-check') || handCompare(job) || job.params.box_gb || job.params.exclude_roles
      || kind.requiredHostTag || jobRequiredTools(job).length) return null;
    const first = (job as Job & { mainMeasurements?: readonly { host: string }[] }).mainMeasurements?.[0]?.host;
    const not = new Set(avoidHosts(job.params.avoid_hosts, job.params.failed_host, first));
    const seat = pullSeats.find(s => (s.types || job.kind === 'cheap-check') && !not.has(s.host) && !spent.get(s.host) && !running.some(r => r.host === s.host) && !deps.spotSignal?.(s.host));
    if (!seat) return null;
    spent.set(seat.host, kind.slots); reasons.delete(job.key); reasonCodes.delete(job.key); laneCapDiagnostics.delete(job.key);
    const budget = laneBudget.get(kind.lane); // it counts in the same cap
    if (budget !== undefined) laneBudget.set(kind.lane, budget - kind.slots);
    return seat.host;
  };
  const ranked = queued.filter(j => kinds.kinds.get(j.kind)?.rosterPriority);
  let priorities: ReadonlyMap<string, import('./roster-priority.js').DeskPriority> = new Map();
  if (deps.rosterRoot && ranked.length) {
    try {
      const { deskPriorities } = require('./roster-priority.js') as typeof import('./roster-priority.js');
      priorities = deskPriorities(deps.rosterRoot, now, ranked);
    } catch (error) { store.event({ ev: 'roster-unavailable', why: String(error) }); }
  }
  // A queued hint can outlive an edit to the board. Prefer the current release tier.
  const tier = (j: Job) => priorities.get(j.key)?.tier ?? (j.params.p0 === '1' ? 2 : 0);
  // JUDGE-LANDED-RECEIPT-STARVED: a landed PR's receipt only lets a cell be signed; a PR that still has to land goes first.
  // A red of main that waits for its second server (known-red-second.ts) stands behind them too.
  const landed = (j: Job): number => Number((j.kind === 'pregate-light' && j.params.merged === 'true') || j.by === 'known-red');
  // REGATE-BEFORE-DRAFTS (12-29 00:24Z): the new check of a PR the train has in its line waited 188 min (median), 105 asks of the PR triage 72. It is the last
  // thing between that PR and main, so the requester's share does not hold it. Landed ones keep their own share.
  const trainWaits = (j: Job): boolean => j.kind === 'pregate-light' && j.params.train === 'regate' && landed(j) === 0;
  // Kept in its own file: a job that queues again or is cleaned up takes its start time with it.
  const sinceFile = join(store.root, 'open-since-landed.json');
  /** by kind: open starts since the last landed one · `<kind>:train`: 1 when the last open start was the train's */
  const sinceLanded: Record<string, number> = (() => { try { return JSON.parse(readFileSync(sinceFile, 'utf8')) as Record<string, number>; } catch { return {}; } })();
  // FIRST-CHECKS-GET-HALF (12-29 11:02-11:33 KST): the train's went before all others, 16 of them ran and no first check did while 188 waited; some left the
  // line after six hours without one. While both wait the open places are shared out by `train_share`, counting what runs. In a class the order stays.
  const classTurn = new Map<string, number>();
  const overdue = (j: Job): boolean => neverChecked(j) && now - Date.parse(j.queuedAt) > (kinds.kinds.get(j.kind)?.queuedMaxMin ?? Infinity) * 60_000;
  const priorityOrder = (a: Job, b: Job) => {
    const x = priorities.get(a.key), y = priorities.get(b.key);
    // Within a tier the one asked for by name goes first: 12-23, 40 of them stood behind 89 roster cells of the same tier.
    return landed(a) - landed(b) || (classTurn.get(a.key) ?? 0) - (classTurn.get(b.key) ?? 0) || Number(trainWaits(b)) - Number(trainWaits(a)) || Number(overdue(b)) - Number(overdue(a)) || tier(b) - tier(a) || Number(b.params.p0 === '1') - Number(a.params.p0 === '1') || (x?.cut ?? Infinity) - (y?.cut ?? Infinity) || (x?.rank ?? Infinity) - (y?.rank ?? Infinity) || 0;
  };
  const fifo = (a: Job, b: Job) => a.queuedAt.localeCompare(b.queuedAt) || a.key.localeCompare(b.key);
  const age = (a: Job, b: Job) => priorityOrder(a, b) || fifo(a, b);
  // Express entitlement breaks ties within the same release priority.
  const expressFirst = new Set<string>();
  for (const [id, kind] of kinds.kinds) {
    const remaining = Math.max(0, Math.floor(((kind.express?.slots ?? 0) - (expressUsed.get(id) ?? 0)) / kind.slots));
    for (const job of queued.filter((j) => j.kind === id && isExpress(j) && !deps.held?.(j)).sort(age).slice(0, remaining)) expressFirst.add(job.key);
  }
  const byAge = (a: Job, b: Job) => priorityOrder(a, b) ||
    (a.kind === b.kind ? Number(b.params.front === '1') - Number(a.params.front === '1') || Number(expressFirst.has(b.key)) - Number(expressFirst.has(a.key)) : 0) || fifo(a, b);
  for (const [id, { trainShare }] of kinds.kinds) {
    if (trainShare === undefined) continue;
    const open = queued.filter((j) => j.kind === id && !landed(j) && !deps.held?.(j)).sort(byAge), lines = [open.filter((j) => !trainWaits(j)), open.filter(trainWaits)];
    if (!lines[0]!.length || !lines[1]!.length) continue;
    const runs = running.filter((j) => j.kind === id && !landed(j)), taken = [runs.filter((j) => !trainWaits(j)).length, runs.filter(trainWaits).length];
    if (!runs.length && sinceLanded[`${id}:train`] !== undefined) taken[sinceLanded[`${id}:train`]!]!++; // one place at a time: they take turns
    const turns: Array<[string, number]> = [];
    for (let n = 1; n <= open.length; n++) {
      const cls = !lines[0]!.length ? 1 : !lines[1]!.length ? 0 : Number(taken[1]! < trainShare * (taken[0]! + taken[1]! + 1));
      turns.push([lines[cls]!.shift()!.key, n]); taken[cls]!++;
    }
    for (const [key, n] of turns) classTurn.set(key, n);
    for (const j of queued) if (j.kind === id && !landed(j) && !classTurn.has(j.key)) classTurn.set(j.key, open.length + 1); // held: it has no turn now
  }
  const order: Job[] = [];
  const kindsQueued = [...new Set(queued.map((j) => j.kind))].filter((k) => kinds.kinds.has(k))
    .sort((a, b) => kinds.kinds.get(a)!.priority - kinds.kinds.get(b)!.priority || a.localeCompare(b));
  // min_share first (priority order), then everything by priority → age
  const picked = new Set<string>();
  for (const k of kindsQueued) for (const j of queued.filter((q) => q.kind === k && !handCompare(q)).sort(byAge).slice(0, kinds.kinds.get(k)!.minShare)) { order.push(j); picked.add(j.key); }
  // Comparison checks take only the room every waiting PR leaves. One may run at a time, or a queue that never empties gives no comparison:
  // the first of them that can start now, so one that is held or fits no host does not keep the others waiting.
  const compareAt = order.length, compare = queued.filter(handCompare).sort(byAge);
  for (const j of queued.filter((q) => !handCompare(q)).sort((a, b) => (kinds.kinds.get(a.kind)?.priority ?? 99) - (kinds.kinds.get(b.kind)?.priority ?? 99) || byAge(a, b))) if (!picked.has(j.key)) order.push(j);
  const launched: DispatchReport['launched'] = [];
  const held: Record<string, number> = {};
  const answered: NonNullable<DispatchReport['answered']> = [];
  const yielded: Record<string, number> = {};
  // LAND-REHOME-NO-REGATE-GREEN ②: a requester's running share of a kind (desk runs now ⊕ this pass's placements) and the kind's lane
  // size (its runs ⊕ the lane's room at the pass start) — the share bound applies only while another requester's job of the kind waits.
  const runningBy = new Map<string, number>();
  for (const r of running) runningBy.set(`${r.kind}\u0000${r.by}`, (runningBy.get(`${r.kind}\u0000${r.by}`) ?? 0) + 1);
  const laneSize = (k: JobKind): number => running.filter((r) => r.kind === k.id).length + (laneStartCapacity.get(k.lane) ?? roomTotal[k.lane] ?? 0);
  // JUDGE-RECEIPT-LANE-SHARE: open PRs go first, but their queue never empties, so landed ones are owed a share of the lane.
  const countTurn = (j: Job): void => {
    if (!kinds.kinds.get(j.kind)?.landedShareMin) return;
    if (landed(j) === 0) sinceLanded[`${j.kind}:train`] = Number(trainWaits(j));
    sinceLanded[j.kind] = landed(j) === 1 ? 0 : (sinceLanded[j.kind] ?? 0) + 1;
    writeFileSync(`${sinceFile}.${process.pid}.tmp`, JSON.stringify(sinceLanded)); renameSync(`${sinceFile}.${process.pid}.tmp`, sinceFile);
  };
  const landedOwed = [...kinds.kinds.values()].flatMap((kind) => {
    if (!kind.landedShareMin) return [];
    const isLanded = (j: Job): boolean => j.kind === kind.id && landed(j) === 1;
    const share = Math.floor(laneSize(kind) * kind.landedShareMin);
    // A lane too small for a whole slot takes turns: one landed after as many open ones as the share allows.
    const turnDue = (sinceLanded[kind.id] ?? 0) >= Math.ceil(1 / kind.landedShareMin) - 1;
    return [{ kind, owed: share > 0 ? share - running.filter(isLanded).length : Number(turnDue), jobs: order.filter((j) => isLanded(j) && !deps.held?.(j)) }];
  });
  // handled = placed (including virtual claims) or answered this pass — no longer a waiter (r1: counting them held slots idle · supply 8 ⊕ author 1 · room 8 → 5)
  const handled = new Set<string>();
  const inlineReservations = new Map<string, string>();
  const recordPlacement = (j: Job): void => {
    handled.add(j.key);
    runningBy.set(`${j.kind}\u0000${j.by}`, (runningBy.get(`${j.kind}\u0000${j.by}`) ?? 0) + 1);
  };
  const othersWaiting = (j: Job): boolean => queued.some((q) => q.kind === j.kind && q.by !== j.by && !handled.has(q.key) && !deps.held?.(q));
  const shareFull = (j: Job, k: JobKind): boolean => {
    const share = k.requesterShareMax?.[j.by];
    if (share === undefined || trainWaits(j) || !othersWaiting(j)) return false;
    return (runningBy.get(`${j.kind}\u0000${j.by}`) ?? 0) >= Math.max(1, Math.floor(laneSize(k) * share));
  };
  // RIDERS-TAKE-NO-PLACE (12-29 08:16Z): of 9 places of a pass 6 went to receipts that already travelled with a running check. None of them started,
  // and 457 others were told that the lane was full. A trip names its riders once, so only trips without any are read again.
  const ridersOf = new Map<string, ReadonlySet<string>>();
  const travels = (j: Job): boolean => j.kind === 'pregate-light' && landed(j) === 1 && [...running, ...launched].some(({ key, kind }) => {
    if (kind !== j.kind) return false;
    let riders = ridersOf.get(key);
    if (!riders) {
      const trip = store.read(key);
      riders = new Set((trip?.status === 'running' ? trip.riders : undefined)?.map((r) => r.key));
      if (riders.size) ridersOf.set(key, riders);
    }
    return riders.has(j.key);
  });
  // BACKGROUND-STARTS-LAST: 12-30 01:47, 21 checks nobody waits for held places of a full lane while 71 landing checks waited. The limit was on asking only.
  // One that is held, or travels with a running check, waits for no place.
  const resting = new Set<string>();
  const backgroundWaits = (j: Job, k: JobKind): string | null => {
    if (k.backgroundMax === undefined) return null;
    if ([...running, ...launched].filter((r) => r.kind === j.kind).length >= k.backgroundMax) return 'background: enough of its kind run';
    return queued.some((q) => { const o = kinds.kinds.get(q.kind); return o?.lane === k.lane && o.backgroundMax === undefined && !handled.has(q.key) && !deps.held?.(q) && !travels(q); })
      ? 'background: another job of its lane waits' : null;
  };
  let landedStarts = 0;
  const yieldedJobs: Job[] = [];
  keepTimeToPlace(); // reading each lane's room takes seconds too
  const place = (j: Job, firstPass: boolean): void => {
    const k = kinds.kinds.get(j.kind);
    if (!k) return;
    const hold = firstPass && deps.held?.(j);
    if (hold) { wait(j, hold); held[j.kind] = (held[j.kind] ?? 0) + 1; return; } // stays queued · launches once the phase ends
    if (timeUp()) { if (!reasons.has(j.key)) left++; wait(j, PASS_TIME_UP); return; } // the next pass begins with it
    // LAND-REHOME-NO-REGATE-GREEN ①: a same-head receipt written after the ask already answers it → done without a run (12-15 03:18
    // a supply re-gate for #46485 launched 23 min after its GREEN landed by another path)
    let ans: { receipt: string; why: string } | null = null;
    try { ans = deps.answered?.(j) ?? null; } catch { ans = null; }
    if (ans) {
      const a = ans;
      const closed = store.withLock(j.key, () => {
        const cur = store.read(j.key);
        if (!cur) { wait(j, 'answered check failed: job missing'); return false; }
        if (cur.status !== 'queued') { wait(j, `answered check failed: job status ${cur.status}`); return false; }
        if (cur.attempt !== j.attempt) { wait(j, 'answered check failed: attempt changed'); return false; }
        const done: Job = { ...cur, status: 'done', result: { rc: 0, why: `answered: ${a.why}`.slice(0, 300), receiptPath: a.receipt }, updatedAt: iso(now), endedAt: iso(now) };
        store.write(done);
        return true;
      });
      if (closed) { handled.add(j.key); answered.push({ key: j.key, receipt: a.receipt }); store.event({ ev: 'answered', key: j.key, kind: j.kind, by: j.by, receipt: a.receipt, why: a.why.slice(0, 200) }); }
      return;
    }
    const rest = backgroundWaits(j, k);
    if (rest) { resting.add(j.key); wait(j, rest); return; }
    const a = kinds.desk.admission;
    if (a) {
      // A completed payload may still have descendants being drained by its supervisor.
      const draining = all.filter(r => r.status !== 'running' && r.runner?.host === deps.runnerHost && r.runner.identity
        && r.runner.pgid && deps.runnerIdentity?.(r.runner.pgid) === r.runner.identity);
      const occupied = [...running, ...draining, ...launched.map(l => ({ kind: l.kind }))];
      const reason = hqHot && k.room === 'requester' ? 'HQ load guard'
        : k.room === 'requester' && hostSpent(deps.runnerHost) ? 'launch tick budget'
        : occupied.filter(r => kinds.kinds.get(r.kind)?.lane === k.lane).length >= a.laneCap ? 'lane concurrency cap'
        : occupied.filter(r => r.kind === j.kind).length >= (a.kindCaps[j.kind] ?? a.laneCap) ? 'kind concurrency cap' : null;
      if (reason) { wait(j, reason); return; }
    }
    if (firstPass && shareFull(j, k)) { yieldedJobs.push(j); return; } // ② others of the kind go first · the second pass gives it what they left
    if (travels(j)) { wait(j, 'travels with a running check'); return; }
    const isLanded = j.kind === 'pregate-light' && j.params.merged === 'true';
    if (isLanded && k.landedStartsMax !== undefined && landedStarts >= k.landedStartsMax) { wait(j, 'enough checks of landed PRs start in this pass'); return; }
    const host = take(j) ?? takePullSeat(j);
    if (!host) return;
    if (hqHot && host === deps.runnerHost) { wait(j, 'HQ load guard'); return; } // a lane that offered this very machine
    if (deps.claimKey && j.key !== deps.claimKey) {
      // take reserved this slot. Count the peer for this pass only, leaving its real job queued.
      inlineReservations.set(j.key, JSON.stringify(j));
      recordPlacement(j);
      return;
    }
    spread();
    // A running trip owns its queued riders until it records them. Serialize this check with
    // claimRiders, otherwise the ordinary dispatcher can start the same PR while it is riding.
    const claim = () => store.withLock(j.key, () => {
      const cur = store.read(j.key);
      const reason = !cur ? 'job missing'
        : cur.status !== 'queued' ? `job status ${cur.status}`
        : cur.attempt !== j.attempt ? 'attempt changed'
        : deps.spotSignal?.(host) ? 'host has spot signal'
        : cur.params.failed_host !== j.params.failed_host ? 'failed host changed'
        : cur.params.regate !== j.params.regate ? 'regate changed'
        : avoidHosts(cur.params.avoid_hosts).includes(host) && !((avoidLastResort.has(j.key) || avoidRelaxed.has(j.key)) && cur.params.avoid_hosts === j.params.avoid_hosts) ? 'host avoided' : null;
      if (reason) { wait(j, `claim check failed: ${reason}`); return false; }
      if (!cur) return false;
      const { hostMemGb: _hm, ...cleanCur } = cur;
      const hostMemGb = roomMeta.get(k.lane)?.get(host)?.memAvailGb;
      store.write({ ...cleanCur, status: 'running', host, ...(typeof hostMemGb === 'number' && Number.isFinite(hostMemGb) ? { hostMemGb } : {}), judgeBody: (judgeWork(cur) && bodies.has(host)) || undefined, ...(assignedSlots.has(j.key) ? { slot: assignedSlots.get(j.key)! } : {}), runner: { host: deps.runnerHost, pid: null }, startedAt: iso(now), updatedAt: iso(now) });
      return true;
    });
    const ok = j.kind === 'pregate-light' && j.params.merged === 'true'
      ? store.withLock('landed-batch', () => store.open().some(r => r.status === 'running' && r.riders?.some(rider => rider.key === j.key)) ? (wait(j, 'claim check failed: job is a rider'), false) : claim())
      : claim();
    if (!ok) return;
    countStart(host); began.push(clock());
    if (isLanded) landedStarts++;
    let pid: number | null = null;
    // WORKSPACE-BY-NEED ④: the cause rides in the record (12-02 07:03 — 81 «launch failed» with no reason hid a spawn ENOENT).
    let launchWhy = 'launch failed: runner gave no pid';
    try { pid = deps.launch({ ...j, status: 'running', host }); } catch (e) { pid = null; launchWhy = `launch failed: ${(e instanceof Error ? e.message : String(e)).slice(0, 300)}`; }
    const started = store.withLock(j.key, () => {
      const cur = store.read(j.key);
      // A child can finish before launch returns. Only signal an abandoned launch.
      if (cur?.attempt === j.attempt && (cur.status === 'done' || cur.status === 'failed')) return pid !== null;
      if (pid !== null && (!cur || cur.attempt !== j.attempt || cur.status !== 'running')) { try { deps.kill(pid); } catch { /* already gone */ } return false; } // launch-orphan-kill
      if (!cur || cur.status !== 'running' || cur.attempt !== j.attempt) return false;
      if (pid === null) {
        const failed: Job = { ...cur, status: 'failed', result: { rc: null, why: launchWhy }, updatedAt: iso(now), endedAt: iso(now) };
        store.write(failed); recordAttemptOutcome(store, failed);
        return false;
      }
      if (!cur.remoteRun && cur.runner?.pid === null) store.write({ ...cur, runner: { host: deps.runnerHost, pid, ...bornOf(pid), ...(deps.detachedRunner ? { pgid: pid, identity: deps.runnerIdentity?.(pid) ?? undefined } : {}) } });
      return true;
    });
    if (started) countTurn(j); // a run that never started is nobody's turn
    store.event({ ev: 'launched', ...(priorities.has(j.key) ? { roster: priorities.get(j.key) } : {}), key: j.key, kind: j.kind, host, pid, attempt: j.attempt });
    launched.push({ key: j.key, kind: j.kind, host });
    recordPlacement(j);
  };
  // A requester yielding to peers of its own kind still precedes lower-priority borrowers.
  const retried = new Set<string>();
  const turn = (j: Job): void => {
    const kind = kinds.kinds.get(j.kind);
    if (kind?.minShare === 0) for (const y of yieldedJobs) {
      if (!retried.has(y.key) && kinds.kinds.get(y.kind)!.priority < kind.priority && !othersWaiting(y)) {
        place(y, false);
        retried.add(y.key);
      }
    }
    place(j, true);
  };
  // The share counts what was placed: a landed one that fits no host leaves its place to the next. Room only shrinks in a pass, so each is tried once.
  const triedLanded = new Set<string>();
  const landedTurn = (l: (typeof landedOwed)[number], max: number): void => {
    for (const j of l.jobs) {
      if (l.owed <= 0 || max <= 0) return;
      if (triedLanded.has(j.key) || handled.has(j.key)) continue;
      triedLanded.add(j.key); turn(j);
      if (handled.has(j.key) && !answered.some((a) => a.key === j.key)) { l.owed--; max--; }
    }
  };
  // One at its kind's own turn, because a pass with one free slot would hand it to an open PR every time; the others after every min_share.
  // That one takes one place of the kind's own min_share, unless it was the pick for it.
  let turnsLeft = landedOwed;
  const ownMin: Job[] = [], tookMin = new Set<string>();
  for (const j of order.slice(0, compareAt)) {
    const due = turnsLeft.filter((l) => l.kind.priority <= (kinds.kinds.get(j.kind)?.priority ?? 99));
    for (const l of due) { const owed = l.owed; landedTurn(l, 1); if (l.owed < owed && !l.jobs.some((x) => handled.has(x.key) && picked.has(x.key))) tookMin.add(l.kind.id); }
    turnsLeft = turnsLeft.filter((l) => !due.includes(l));
    if (!triedLanded.has(j.key) && tookMin.delete(j.kind)) ownMin.push(j);
    else if (!triedLanded.has(j.key)) turn(j);
  }
  landedOwed.forEach((l) => landedTurn(l, Infinity));
  ownMin.filter((j) => !triedLanded.has(j.key)).forEach(turn);
  if (!running.some(handCompare)) {
    for (let j = compare.shift(); j; j = compare.shift()) {
      turn(j);
      if (handled.has(j.key) && !answered.some((a) => a.key === j!.key)) break; // it took a place
    }
  }
  [...order.slice(compareAt), ...compare].filter((j) => !triedLanded.has(j.key)).forEach(turn);
  // work-conserving: every other requester had its turn in the first pass — the slots it left go to the yielded jobs (FIFO)
  for (const j of yieldedJobs) if (!retried.has(j.key)) place(j, false);
  for (const j of yieldedJobs) if (!handled.has(j.key)) { const yk = `${j.kind}:${j.by}`; yielded[yk] = (yielded[yk] ?? 0) + 1; }
  // ②b GATE-DESK-LAUNCH-ZERO: room > 0 ⊕ launchable jobs queued ⊕ launched 0 = a stall with its reason (never silent)
  const stalled: Record<string, LaneStall> = {};
  for (const lane of lanes) {
    const room = roomTotal[lane] ?? 0;
    // r1: a job answered this pass is no longer waiting (all answered ⊕ launched 0 is not a launch-zero stall)
    const waiting = queued.filter((j) => { const k = kinds.kinds.get(j.kind); return !!k && k.room === 'lane' && k.lane === lane && !deps.held?.(j) && !handled.has(j.key) && !resting.has(j.key); });
    const late = waiting.some((j) => reasons.get(j.key) === PASS_TIME_UP); // a pass out of time did not read the rooms either
    if ((room <= 0 && !late) || !waiting.length || launched.some((l) => kinds.kinds.get(l.kind)?.lane === lane)) continue;
    stalled[lane] = { queued: waiting.length, room, why: late ? PASS_TIME_UP : capabilityWaiting.find((entry) => waiting.some((j) => j.key === entry.key))?.why ?? avoidOnlyRoom.find((entry) => waiting.some((j) => j.key === entry.key))?.why ?? laneStallWhy(lane, waiting.map((j) => kinds.kinds.get(j.kind)!), [...(free.get(lane)?.keys() ?? [])], registry, laneBudget.get(lane)) };
  }
  for (const item of avoidOnlyRoom) {
    store.event({ ev: 'avoid-only-room', key: item.key, why: item.why });
    debug.log('gate-desk', 'avoid-only-room', item);
  }
  // ③ trim — move terminal jobs older than archive_after_days from jobs/ to archive/ (receipts kept)
  const keepMs = archiveKeepMs(kinds.desk);
  const settled = timeUp() ? [] : store.list();
  const toArchive = settled.filter((j) => {
    if (!TERMINAL.has(j.status)) return false;
    const endedMs = Date.parse(j.endedAt ?? j.updatedAt);
    return Number.isFinite(endedMs) && now - endedMs >= keepMs;
  });
  let removed = 0;
  if (store.archive) {
    removed = store.archive(toArchive);
  } else {
    const collectedBy = new Map<string, Record<string, number>>();
    for (const j of toArchive) {
      if (!collectedBy.has(j.by)) collectedBy.set(j.by, store.collected(j.by));
      if (collectedBy.get(j.by)![j.key] !== j.attempt) continue;
      store.remove(j.key); removed++;
    }
  }
  const after = store.open();
  const q: DispatchReport['queued'] = {};
  const waiting: NonNullable<DispatchReport['waiting']> = [];
  let listLate = 0, listOldest = 0, listWhy = '';
  for (const j of after.filter((x) => x.status === 'queued')) {
    const why = reasons.get(j.key) ?? (!kinds.kinds.has(j.kind) ? 'unknown kind'
      : inlineReservations.get(j.key) === JSON.stringify(j) ? 'reserved by inline claim'
      : !handled.has(j.key) ? 'dispatch outcome unknown'
      : handled.has(j.key) && !inlineReservations.has(j.key) && !j.host && !j.runner ? 'queue changed during dispatch' : 'queue cause unknown');
    const code = reasonCodes.get(j.key), laneCap = laneCapDiagnostics.get(j.key);
    const lane = kinds.kinds.get(j.kind)?.lane;
    waiting.push({ key: j.key, kind: j.kind, why, ...(code ? { code } : {}), ...(lane ? { lane } : {}), ...(laneCap ? { laneCap } : {}) });
    const age = (now - Date.parse(j.queuedAt)) / 60_000; // not-policy: unit conversion
    if ((why === FILE_LIST_WAIT || why === LANDING_READ_LATER) && age > (kinds.desk.fileListLateMin ?? Infinity)) { listLate++; if (age > listOldest) { listOldest = Math.round(age); listWhy = why; } }
    const row = q[j.kind] ?? { count: 0, oldestMin: 0 };
    q[j.kind] = { count: row.count + 1, oldestMin: Math.max(row.oldestMin, Math.round(age * 10) / 10) };
  }
  return { at: iso(now), reaped, ...(hqNetworkHold ? { hqNetworkHold } : {}), ...(infraRequeued.length ? { infraRequeued } : {}), launched, queued: q, ...(listLate ? { fileListLate: { count: listLate, oldestMin: listOldest, why: listWhy } } : {}), ...(waiting.length ? { waiting } : {}), running: after.filter((x) => x.status === 'running').length, room: roomTotal, ...(pregateRoom ? { pregateRoom } : {}), ...(pregateRequeued.length ? { pregateRequeued } : {}), removed, ...(left ? { left } : {}), ...(Object.keys(held).length ? { held } : {}), ...(avoidOnlyRoom.length ? { avoidOnlyRoom } : {}), ...(capabilityWaiting.length ? { capabilityWaiting } : {}), ...(Object.keys(stalled).length ? { stalled } : {}), ...(answered.length ? { answered } : {}), ...(Object.keys(yielded).length ? { yielded } : {}), ...(expired.length ? { expired } : {}), ...(staleCancelled.length ? { staleCancelled } : {}) };
}

/** Why a lane with room launched nothing — stable words (no counts) so the same cause is the same incident. Pure. */
export function laneStallWhy(lane: string, waiting: readonly JobKind[], roomHosts: readonly string[], registry: ReadonlySet<string> | null, budget: number | undefined): string {
  const needsRegistry = waiting.some((k) => k.hostRegistry);
  if (needsRegistry && registry !== null && registry.size === 0) return `registry-empty: lane ${lane} — the world host registry lists no eligible host (eln world host ls --all)`;
  if (needsRegistry && registry !== null && !roomHosts.some((h) => registry.has(h))) return `registry-miss: lane ${lane} — room hosts ${[...roomHosts].sort().join(',')} have no eligible entry in the world host registry`;
  if (budget !== undefined && budget < Math.min(...waiting.map((k) => k.slots))) return `lane-cap: lane ${lane} — the stage slot cap leaves no budget`;
  return `slots: lane ${lane} — no room host has the slots the queued kinds need`;
}

/** GATE-DESK-LAUNCH-ZERO streak per lane (consecutive stalled desk passes). A lane that launches or is not stalled drops out. Pure. */
export interface LaunchZeroRow { readonly since: string; readonly lastAt: string; readonly ticks: number; readonly why: string; readonly queued: number; readonly room: number }
export type LaunchZeroState = Readonly<Record<string, LaunchZeroRow>>;
export function nextLaunchZero(prev: LaunchZeroState, report: Pick<DispatchReport, 'at' | 'stalled'>): LaunchZeroState {
  const out: Record<string, LaunchZeroRow> = {};
  for (const [lane, s] of Object.entries(report.stalled ?? {})) {
    const p = prev[lane];
    const same = p && p.why === s.why;
    out[lane] = { since: same ? p.since : report.at, lastAt: report.at, ticks: same ? p.ticks + 1 : 1, why: s.why, queued: s.queued, room: s.room };
  }
  return out;
}
/** Lanes stalled for ≥ ticksMax passes, as run-doctor incidents (RepeatedWhy shape · why stable → one card per cause). Pure. */
export function launchZeroIncidents(state: LaunchZeroState, ticksMax: number | null): RepeatedWhy[] {
  if (ticksMax === null) return [];
  return Object.entries(state).filter(([, r]) => r.ticks >= ticksMax)
    .map(([lane, r]) => ({ why: `launch-zero ${r.why}`, count: r.ticks, kinds: [lane], lastAt: r.lastAt }))
    .sort((a, b) => b.count - a.count || a.why.localeCompare(b.why));
}

// ── WORKSPACE-BY-NEED ④: the same failure reason, repeated (the run doctor's incident) ─────────────────────────────────
export interface RepeatedWhy { readonly why: string; readonly count: number; readonly kinds: readonly string[]; readonly lastAt: string }
/** The reason with its volatile parts folded (hex ids · numbers · temp suffixes) — two ENOENTs on two jobs read as one. */
export const foldWhy = (why: string, foldScratchSuffix = true): string => {
  const withoutIds = why.replace(/[0-9a-f]{8,}/giu, '<id>');
  const reason = foldScratchSuffix ? withoutIds.replace(/-[A-Za-z0-9]{6}(?=\b|\/)/gu, '-<tmp>') : withoutIds;
  return reason.replace(/\d+/gu, '<n>').trim();
};
/** Failed / lost jobs ended at or after `sinceMs`, grouped by folded reason · groups of `minRepeat` or more, most first. Pure. */
export function repeatedFailureWhys(jobs: readonly Job[], sinceMs: number, minRepeat: number): RepeatedWhy[] {
  const groups = new Map<string, { count: number; kinds: Set<string>; lastAt: string }>();
  for (const j of jobs) {
    if ((j.status !== 'failed' && j.status !== 'lost') || !j.result?.why) continue;
    const at = j.endedAt ?? j.updatedAt;
    if (Date.parse(at) < sinceMs) continue;
    const key = foldWhy(j.result.why);
    const g = groups.get(key) ?? { count: 0, kinds: new Set<string>(), lastAt: at };
    g.count++; g.kinds.add(j.kind); if (at > g.lastAt) g.lastAt = at;
    groups.set(key, g);
  }
  return [...groups].filter(([, g]) => g.count >= Math.max(1, minRepeat))
    .map(([why, g]) => ({ why, count: g.count, kinds: [...g.kinds].sort(), lastAt: g.lastAt }))
    .sort((a, b) => b.count - a.count || a.why.localeCompare(b.why));
}

/** The run doctor's diagnosis card for one repeating reason (shape = run-doctor Diagnosis): a missing folder / spawn error is
 *  infra (fix who makes the path — the workspace declaration), anything else is read from the reason itself. */
export function deskRepeatDiagnosis(r: Pick<RepeatedWhy, 'why' | 'count'>): { cls: string; kind: 'infra' | 'unknown'; rx: string } {
  if (r.why.startsWith('launch-zero ')) return { cls: 'desk-launch-zero', kind: 'infra', rx: `방이 있는데 ${r.count}틱 연속 발사 0 — ${r.why.slice(12, 200)} · 원인(호스트 원장·상한·슬롯)을 고친다` };
  if (/ENOENT|no such file|gave no pid|missing/iu.test(r.why)) return { cls: 'desk-launch-enoent', kind: 'infra', rx: `발사 경로(cwd·TMPDIR·작업 폴더)가 없다 ×${r.count} — 그 폴더를 누가 만드는지(작업 공간 선언) 고친다` };
  return { cls: 'desk-repeat', kind: 'unknown', rx: `같은 이유 ×${r.count} — 원문 확인 뒤 뿌리 수리` };
}

/** Record the completed attempt before an infra retry can erase its result from the job snapshot. */
function recordAttemptOutcome(store: DeskStore, job: Job): void {
  store.event({ ev: job.status, at: job.endedAt, key: job.key, kind: job.kind, attempt: job.attempt,
    rc: job.result?.rc, why: job.result?.why, host: job.host });
}

export const JOB_KIND_ZERO_SUCCESS = 'job-kind-zero-success';
export interface JobKindOutcomes {
  readonly lastSuccess: number;
  readonly failures: readonly { at: number; why: string; host: string }[];
}

/** Busy, cancelled and in-flight attempts have no completed outcome. Include legacy rows using the stable launch key. */
export function jobKindOutcomes(events: string, kinds: JobKinds, now: number, windowMin: number): Map<string, JobKindOutcomes> {
  const results = new Map<string, { lastSuccess: number; failures: JobKindOutcomes['failures'][number][] }>();
  const seen = new Set<string>();
  for (const line of events.split('\n')) {
    let event: Record<string, unknown>;
    try { event = JSON.parse(line); } catch { continue; }
    if (!event || (event.ev !== 'done' && event.ev !== 'failed' && event.ev !== 'lost')) continue;
    const at = typeof event.at === 'string' ? Date.parse(event.at) : NaN;
    if (!Number.isFinite(at) || at > now) continue;
    const success = event.ev === 'done' && event.rc === 0;
    if (!success && at < now - minutes(windowMin)) continue;
    const key = typeof event.key === 'string' ? event.key : '';
    const kind = typeof event.kind === 'string' ? event.kind : key.replace(/-[a-f0-9]{16}$/u, '');
    if (!kinds.kinds.has(kind)) continue;
    if (!success && key && typeof event.attempt === 'number') {
      const id = `${key}:${event.attempt}:${at}`;
      if (seen.has(id)) continue;
      seen.add(id);
    }
    const result = results.get(kind) ?? { lastSuccess: -Infinity, failures: [] };
    if (success) result.lastSuccess = Math.max(result.lastSuccess, at);
    else result.failures.push({ at,
      why: typeof event.why === 'string' && event.why.trim() ? foldWhy(event.why, false) : event.rc == null ? String(event.ev) : `exit ${event.rc}`,
      host: typeof event.host === 'string' ? event.host : 'unknown' });
    results.set(kind, result);
  }
  return results;
}

/**
 * PREGATE-DESK-KPI-CORE-PROOF (0.4.18 · P1 · OP-KPI-TREE-HONEST · accountable GATE-DESK): the pregate KPI row — per lookback window the
 * number of receipts whose core proof is RED · whose core proof was NOT measured (receipt `coreProof` absent or neither green nor red)
 * · whose ratchet step is RED. A count that cannot be measured is null — a window with no receipt, an unreadable receipt store, or
 * receipts that never ran a ratchet step — never a made-up 0. A measurement line only: no ceiling, nothing here gates a PR.
 * 세 얼굴: 관측 = PREGATE-GREEN ⊕ PREGATE-RED receipt.json (`coreProof.status` · `steps[]` · `failure`) / 판단 근거 = this pure fold / 수복과
 * 인계 = last-tick kpi → situation board → liaison-map kpi_tree (null = the tree's «unmeasured» Rx to GATE-DESK, one per day).
 */
export const PREGATE_KPI_TREE = {
  tree: 'OP-KPI-TREE-HONEST', accountable: 'GATE-DESK',
  /** liaison-map kpi_tree stages (one KPI each) → the row's count they read (first window) */
  kpis: { pregate_core_proof_red: 'coreProofRed', pregate_core_proof_unmeasured: 'coreProofUnmeasured', pregate_ratchet_red: 'ratchetRed' },
} as const;
/** The receipt step names that are the ratchet: the light pregate's `ratchet` · the full pregate's `rules-and-ratchets`. */
/** The names under which a pregate runs the always-ratchets: the desk's light check and the full gate name the step differently. */
export const PREGATE_RATCHET_STEPS: ReadonlySet<string> = new Set(['ratchet', 'rules-and-ratchets']);
export interface PregateKpiReceipt { readonly atMs: number; /** parsed receipt.json · null = the file could not be parsed */ readonly receipt: unknown }
export interface PregateKpiWindow {
  readonly windowMin: number;
  /** receipts seen in the window · null = the store was not readable */
  readonly receipts: number | null;
  readonly coreProofRed: number | null;
  readonly coreProofUnmeasured: number | null;
  readonly ratchetRed: number | null;
}
export interface PregateKpiRow { readonly tree: string; readonly accountable: string; readonly kpis: Readonly<Record<string, string>>; readonly windows: readonly PregateKpiWindow[] }

const objOf = (v: unknown): Record<string, unknown> | null => (v !== null && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null);
/** The receipt's core-proof verdict: green · red · null = not measured (no `coreProof.status` of either). */
function coreProofOf(receipt: unknown): 'green' | 'red' | null {
  const status = objOf(objOf(receipt)?.coreProof)?.status;
  return status === 'green' || status === 'red' ? status : null;
}
/** The receipt's ratchet verdict: red · ok · null = the receipt carries no ratchet measurement (no ratchet step with an exit · no ratchet failure). */
function ratchetOf(receipt: unknown): 'red' | 'ok' | null {
  const r = objOf(receipt);
  if (!r) return null;
  if (typeof r.failure === 'string' && r.failure.startsWith('ratchet')) return 'red';
  const step = (Array.isArray(r.steps) ? r.steps : []).map(objOf).find((s) => s && typeof s.name === 'string' && PREGATE_RATCHET_STEPS.has(s.name) && typeof s.exit === 'number');
  return step ? (step.exit === 0 ? 'ok' : 'red') : null;
}
/** Pure: the row. `receipts` null = the store could not be read. A window holds the receipts with atMs in (now − window, now]. */
export function pregateKpiRow(receipts: readonly PregateKpiReceipt[] | null, windowsMin: readonly number[], nowMs: number): PregateKpiRow {
  const windows = windowsMin.map((windowMin): PregateKpiWindow => {
    const inWindow = receipts?.filter((r) => r.atMs <= nowMs && nowMs - r.atMs < minutes(windowMin)) ?? null;
    if (!inWindow?.length) return { windowMin, receipts: inWindow ? 0 : null, coreProofRed: null, coreProofUnmeasured: null, ratchetRed: null };
    const ratchet = inWindow.map((r) => ratchetOf(r.receipt)).filter((v) => v !== null);
    return {
      windowMin, receipts: inWindow.length,
      coreProofRed: inWindow.filter((r) => coreProofOf(r.receipt) === 'red').length,
      coreProofUnmeasured: inWindow.filter((r) => coreProofOf(r.receipt) === null).length,
      ratchetRed: ratchet.length ? ratchet.filter((v) => v === 'red').length : null,
    };
  });
  return { ...PREGATE_KPI_TREE, windows };
}
/** Pure: the three numbers the KPI tree reads = the row's FIRST window (null stays null) · no window = all null. */
export function pregateKpiPrimary(row: PregateKpiRow): { pregateCoreProofRed: number | null; pregateCoreProofUnmeasured: number | null; pregateRatchetRed: number | null } {
  const w = row.windows[0];
  return { pregateCoreProofRed: w?.coreProofRed ?? null, pregateCoreProofUnmeasured: w?.coreProofUnmeasured ?? null, pregateRatchetRed: w?.ratchetRed ?? null };
}

export interface GoalFloorRelaunchRow {
  readonly key: string;
  readonly cellId: string;
  readonly pr: number;
  readonly head: string;
  readonly by: string;
  readonly missing: readonly string[];
  readonly floor: GoalFloor;
  readonly goalWithFloor: string;
  readonly status: 'relaunched';
  readonly relaunchedAt: string;
  readonly runId?: string;
}

export interface GoalFloorMissInput {
  readonly cellId: string;
  readonly goal: string;
  readonly pr: number;
  readonly head: string;
  readonly decision: SignDecision;
  readonly floor: GoalFloor;
  readonly by?: string;
}

export interface GoalFloorRelaunchDispatch {
  (req: { readonly cellId: string; readonly pr: number; readonly head: string; readonly goalWithFloor: string; readonly floor: GoalFloor; readonly missing: readonly string[] }): { readonly ok: boolean; readonly runId?: string; readonly error?: string };
}

export type GoalFloorMissOutcome =
  | { readonly action: 'not-floor-miss'; readonly keepDraft: false; readonly landAllowed: boolean; readonly relaunchKey: '' }
  | { readonly action: 'relaunched'; readonly keepDraft: true; readonly landAllowed: false; readonly relaunchKey: string; readonly goalWithFloor: string; readonly missing: readonly string[]; readonly row: GoalFloorRelaunchRow }
  | { readonly action: 'already-relaunched'; readonly keepDraft: true; readonly landAllowed: false; readonly relaunchKey: string; readonly row: GoalFloorRelaunchRow }
  | { readonly action: 'relaunch-failed'; readonly keepDraft: true; readonly landAllowed: false; readonly relaunchKey: string; readonly error: string };

const floorRelaunchKey = (cellId: string, pr: number): string => {
  const safeCell = cellId.replace(/[^A-Za-z0-9._-]/gu, '_').slice(0, 64) || 'cell';
  const digest = createHash('sha256').update(`${cellId}\0${pr}`).digest('hex').slice(0, 8);
  return `goal-floor-relaunch-${safeCell}-pr${pr}-${digest}`;
};

export function readGoalFloorRelaunch(store: DeskStore, cellId: string, pr: number): GoalFloorRelaunchRow | null {
  const key = floorRelaunchKey(cellId, pr);
  try {
    const parsed = JSON.parse(readFileSync(join(store.root, 'goal-floor-relaunch', `${key}.json`), 'utf8')) as GoalFloorRelaunchRow;
    return parsed?.status === 'relaunched' ? parsed : null;
  } catch {
    return null;
  }
}

/** Handle a goal-floor-miss refusal: keep the PR in draft (unlanded) and relaunch the same goal once with its floor attached. */
export function handleGoalFloorMissRefusal(
  store: DeskStore,
  input: GoalFloorMissInput,
  nowMs: number,
  dispatch?: GoalFloorRelaunchDispatch,
): GoalFloorMissOutcome {
  const isFloorMiss = !input.decision.sign && (input.decision.refusalCode === 'goal-floor-miss' || input.decision.why.startsWith('goal-floor-miss'));
  if (!isFloorMiss) {
    return { action: 'not-floor-miss', keepDraft: false, landAllowed: input.decision.sign, relaunchKey: '' };
  }
  const relaunchKey = floorRelaunchKey(input.cellId, input.pr);
  const missing = input.decision.missingFloor ?? [];
  return store.withLock(relaunchKey, () => {
    const dir = join(store.root, 'goal-floor-relaunch');
    const filePath = join(dir, `${relaunchKey}.json`);
    const existing = readGoalFloorRelaunch(store, input.cellId, input.pr);
    if (existing) {
      return { action: 'already-relaunched', keepDraft: true, landAllowed: false, relaunchKey, row: existing };
    }
    const floorBlock = formatGoalFloor(input.floor);
    const goalWithFloor = input.goal.includes('## 골 하한 (Goal Floor)') ? input.goal : `${input.goal.trimEnd()}\n\n${floorBlock}`;
    let runId: string | undefined;
    if (dispatch) {
      try {
        const res = dispatch({ cellId: input.cellId, pr: input.pr, head: input.head, goalWithFloor, floor: input.floor, missing });
        if (!res.ok) {
          const error = res.error ?? 'relaunch dispatch failed';
          store.event({ ev: 'goal-floor-relaunch-failed', key: relaunchKey, cellId: input.cellId, pr: input.pr, head: input.head, error, at: iso(nowMs) });
          return { action: 'relaunch-failed', keepDraft: true, landAllowed: false, relaunchKey, error };
        }
        runId = res.runId;
      } catch (e) {
        const error = e instanceof Error ? e.message : String(e);
        store.event({ ev: 'goal-floor-relaunch-failed', key: relaunchKey, cellId: input.cellId, pr: input.pr, head: input.head, error, at: iso(nowMs) });
        return { action: 'relaunch-failed', keepDraft: true, landAllowed: false, relaunchKey, error };
      }
    }
    const row: GoalFloorRelaunchRow = {
      key: relaunchKey,
      cellId: input.cellId,
      pr: input.pr,
      head: input.head,
      by: input.by ?? GATE_DESK_ACTOR,
      missing,
      floor: input.floor,
      goalWithFloor,
      status: 'relaunched',
      relaunchedAt: iso(nowMs),
      ...(runId ? { runId } : {}),
    };
    mkdirSync(dir, { recursive: true });
    const tmp = `${filePath}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(row, null, 2));
    renameSync(tmp, filePath);
    store.event({ ev: 'goal-floor-relaunch', key: relaunchKey, cellId: input.cellId, pr: input.pr, head: input.head, missing, keepDraft: true, landAllowed: false, at: iso(nowMs) });
    return { action: 'relaunched', keepDraft: true, landAllowed: false, relaunchKey, goalWithFloor, missing, row };
  });
}
