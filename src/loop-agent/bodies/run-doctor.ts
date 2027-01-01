import { readTurnHold } from '../../kit/hand-stall/turn-hold.js';
import { handReadFacts } from '../../kit/remote-hand/read-facts.js';
import { budget, tickHasTime, tickRead, tickTimeoutMs, withTickBudget, TickBudgetExpired } from '../../kit/tick-clock/index.js';
import { doctorDesk, doctorDoors, repairQueue, type DoctorDesk } from '../../kit/elan-organ/run-repair.js';
import { postedMsgRef } from '../posted-ref.js';
import type { FleetFailure, FleetReading } from '../../kit/fleet-conductor/doctor-triage.js';
import type { Report } from '../../kit/failure-inbox/index.js';
// run-doctor (런 닥터 · L0 TC) — LOOP-AGENT v2 body. Stage 2 of the run lifecycle (detect → diagnose → autopsy).
//
// 세 얼굴:
//   관측 = RED pregates (RES evidence/PREGATE-RED/<pr>-<head12>-<host>/SUMMARY.json · last stage = the failed stage ·
//          red.tar receipt.json `failure` ⊕ last step exit, 124 = timeout) ⊕ failed TA/graph runs (run-ledger stop /
//          run-status failed). KPI re_success_ratio = of PRs with a settled RED in the window or still open, the share
//          that later got a PREGATE-GREEN (null for incomplete census or evidence; no RED = 1).
//   판단 근거 = LANDING-KNOWHOW L5 (기반 RED → 다른 호스트) · L7 (main 도 실패 = 기존 간섭) · L9 (규칙 RED = 작성자) ·
//          OPS-RULES 11-27 ④ (기준선 실패는 착지 차단 아님) — encoded in `diagnoseRed`. The old run-doctor supervisor
//          definition (src/supervision/definitions/run-doctor.supervisor.yaml: diagnose ⊕ propose-repair on run.failed /
//          gate.verdict) is reattached here to the pregate/TA subject; failed runs are also recorded as DOCTOR-VISITs
//          (src/self-implement/doctor-visit.ts) so the existing doctor ledger sees them.
//   수복과 인계 = a diagnosis card per failure (own ledger · undo = remove the row) ⊕ ONE automatic repair per PR head:
//          infra-class REDs (timeouts · fetch/checkout/install) are re-run on another admitted host. Content REDs go to
//          the author through the card; if the ratio stays low the KPI breach is carded to TC. Repeated classes
//          (`changed-tsc-timeout@minim5`, `interference-ratchet`) become candidate lessons.
import { executableActions } from '../../kit/action-routing/executable.js';
import { classifyRunFailure, runFailureEvidence } from '../../kit/failure-class/run.js';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { BodyEnv } from '../registry.js';
import type { StallSummary } from '../../els/pane-stall.js';
import { spawnSync, type SpawnSyncOptionsWithStringEncoding, type SpawnSyncReturns } from 'node:child_process';
import type { ActionResult, AgentBody, BodyCtx, Observation, PlannedAction, Subject } from '../runtime.js';
import { agentHome } from '../memory.js';
import { admittedPregateHosts, pregateLane, readJsonlFile, scanPregateLane, scanRunLedgers, seatStateRoot } from './run-lifecycle-shared.js';
import { pregateFailedStage } from '../../kit/failure-class/pregate.js';
import { tryLoadPipelineCheckPolicy } from '../../kit/pipeline-check/index.js';
import { readPipelineReading, type PipelineReading } from '../../kit/pipeline-check/owner-contract.js';
import { readTailRows } from '../../kit/pipeline-check/probes.js';
import { opsNumber } from '../../kit/ops-values/reader.js';
import { pn } from '../policy-context.js';
import { restartHold } from '../../kit/stall-elan/restart-hold.js';
import { deskRepeatDiagnosis, type RepeatedWhy } from '../../kit/gate-desk/index.js';
import { LOOP_CASE_DOMAIN, liveLoopDeps, loopCardBody, loopCardKey, loopDecision, loopFactLine, loopTarget, reconcileLoopCases, type LoopExceptionDeps, type LoopFault, type LoopScan } from './loop-exceptions.js';
import { attemptsOf, moveCase, noteCase, readCases, type Case } from '../../kit/case-ledger/index.js';
import { DEPUTY_PREFIX, deputyDue, escalatedPeer } from '../../kit/case-ledger/episode.js';
import { questionIncidentKey, questionVerdict, repromptIncidentKey, repromptVerdict, type HandQuestion, type HandReprompt, type InFlightWork } from '../../kit/stuck-hands/index.js';
import { routeDecisionLive } from '../../kit/decision-routing/index.js';
import { alertRow, appendHotRow, doctorAlerts, hotRecords, readHotRows, type HotRow, type OverlapAlert } from '../../kit/feature-overlap/hot-record.js';
import { approvalVerdict, classifyHand, duplicateTabReading, deadlineCardBody, handStallSummary, readHandStallPolicy, stallCardKey, stallMarkKey, idleNudgeKey, nextIdleNudge, stallStep, retargetTextFor, type ApprovalRequest, type HandStall, type HandStallPolicy, type HandView } from '../../kit/hand-stall/index.js';
import {
  evaluateDoctorCoachingAndRecovery,
  type CoachKnowledge,
  type DoctorCoachingPorts,
  type RunDoctorHintsPolicy,
  type StructuredFailureEvent,
  type StuckHandContext,
} from '../../kit/run-doctor-hints/index.js';
import { elanHandRows, stallElanFacet, stallKpis, trackResolve, EMPTY_RESOLVE, type ElanHandRow, type HandInput, type ResolveState, type StallElanPolicy } from '../../kit/stall-elan/index.js';
import { zombieStep } from '../../kit/stall-elan/zombie.js';
import { quarantineZombie, releaseStalledCell } from '../../kit/stall-elan/zombie-live.js';
import { accountKpis, accountLine, type AccountRow, type KpiReading } from '../../kit/stall-elan/contract.js';
import { ageHandTui, checkMigrateMinInterval, type SeatRelaunchEvent } from '../../kit/stall-elan/relaunch-age.js';
import type { ElanObservation } from '../../kit/elan-resident/index.js';
import { withHandActionLease } from '../../kit/elan-resident/hand-action-lease.js';
import { quotation } from '../../worker/goal-quotation.js';


export interface RedGate {
  readonly id: string; readonly pr: number | null; readonly head: string; readonly host: string; readonly at: number;
  readonly stage: string; readonly exit: number | null; readonly failure: string | null; readonly mode: string | null; readonly focused: readonly string[];
}
export interface FailedRun { readonly runId: string; readonly graphId: string; readonly at: string; readonly cls: string; readonly site?: string; readonly stage: string | null }
export type DiagKind = 'infra' | 'content' | 'baseline' | 'unknown';
export interface Diagnosis { readonly cls: string; readonly kind: DiagKind; readonly rx: string }
export interface DiagnosisRow { readonly id: string; readonly at: string; readonly subject: string; readonly cls: string; readonly kind: DiagKind; readonly rx: string; readonly removed?: boolean }
export interface RetryRow { readonly key: string; readonly at: string; readonly host: string; readonly pid?: number }

const CAPSULE_OUTAGE = 'pipeline:capsules-zero';

type ReadHandScreens = (addresses: readonly string[], concurrency?: number) => Promise<ReadonlyMap<string, string | null>>;

interface EvidenceScan {
  remainingMs(): number;
  marks: Record<string, string>;
}

type SpawnReceipt = (command: string, args: string[], options: SpawnSyncOptionsWithStringEncoding) =>
  Pick<SpawnSyncReturns<string>, 'status' | 'stdout' | 'error'>;

const RUN_PENDING = 'pending:run-ledgers';
const RED_PENDING = 'pending:red-receipts';
const RED_FACTS = 'red:receipt-facts';
const STALL_PENDING = 'pending:stall-screens';
export interface RunDoctorDeps {
  desk?(): DoctorDesk;
  /** RUN-DOCTOR-HEALS-THE-FLEET: the fleet's failed goals (kit/fleet-conductor/doctor-triage) · null = the ledger could not be read. */
  fleet?(now: Date): FleetReading | null;
  /** One way on for a goal the conductor gave up, left in the conductor's goal queue. */
  sendGoal?(f: FleetFailure, now: Date): void;
  /** «It is on main already»: the claim goes on the cell for the judge · false = it could not be written, so the goal stays open. */
  claimDone?(f: FleetFailure): boolean;
  /** The failure inbox: one record per cause, and its sweep opens one repair goal for it. */
  openRepair?(line: string, report: Report, now: Date): void;
  /** The inbox's own sweep, in its own process. It runs after the acts of the tick, never before them. */
  sweepInbox?(): Promise<unknown>;
  pipeline?(now: Date): PipelineReading | null;
  monotonicNow?(): number;
  readHandScreen?(address: string): Promise<string | null>;
  redGates(now: Date, scan: EvidenceScan): RedGate[] | null;
  /** PRs with any PREGATE-GREEN, with the newest GREEN time (null = unknown). */
  greens(now: Date): Map<number, number> | null;
  failedRuns(now: Date, scan?: EvidenceScan): FailedRun[] | null;
  hosts(): string[];
  planningHosts?(now: Date): readonly string[];
  /** A pregate for this head is running now (inflight lock with a live pid). */
  inflight(head12: string): boolean;
  diagnoses(): DiagnosisRow[];
  writeDiagnosis(row: DiagnosisRow): void;
  /** Mirror a failed run into the DOCTOR-VISIT ledger (fail-soft). */
  recordRunVisit(run: FailedRun, d: Diagnosis): void;
  retries(): RetryRow[];
  retry(g: RedGate, host: string): { ok: boolean; pid?: number; line: string };
  recordRetry(r: RetryRow): void;
  /** LOOP-EXCEPTION-WATCH (순찰대 · loop-exceptions.ts): trigger exceptions — retry once · card the owner. Absent = lane off. */
  loops?: LoopExceptionDeps | null;
  /** HAND-QUESTION-AUTO-CONTINUE + STUCK-HAND-REPROMPT: hands whose turn ended on a question or reprompt request
   *  (kit/stuck-hands live · local and remote panes) ⊕ the policy minutes before safe auto-continue. Absent = lane off. */
  handQuestions?(now: Date, readScreens?: ReadHandScreens): Promise<{
    questions: readonly HandQuestion[];
    afterMin: number;
    reprompts?: readonly HandReprompt[];
    repromptAfterMin?: number;
  } | null>;
  /** Type one line into the hand's pane (els federation do · local or remote host) — the result line. */
  continueHand?(address: string, text: string): Promise<{ ok: boolean; line: string }>;
  /** STATUS-BOARD-STALL-VISIBLE: exact shared status-board verdict, read-only. */
  stalledHands?(now: Date): Promise<StallSummary | null>;
  /** LAND-SMART-MERGE-NOT-REFUSE ③(b) (kit/feature-overlap/hot-record): the ONE overlap record DSP wrote at assignment ⊕ the
   *  land graph's actual files — a hand whose real files overlap an earlier in-flight PR gets one line. Absent = lane off. */
  hot?: { rows(): HotRow[]; append(row: HotRow): void; post(seat: string, body: string): number | string | null | false } | null;
  /** WORKSPACE-BY-NEED ④ (대표 12-02 13:3x): GATE-DESK jobs that failed for the same folded reason ≥ desk_why_repeat_min times in
   *  the window (12-02 07:03: 81 «launch failed» — one spawn ENOENT nobody saw). Absent = lane off · null = unreadable. */
  deskRepeats?(now: Date): readonly RepeatedWhy[] | null;
  /** COS-LOOP-V4 (kit/loop-threads): loop agents whose declared main tick stopped past their stall_after_min
   *  (COS · steward-mail first) → one incident each (`loop-stalled:<agent>` · owner = the declaration's incident_owner). Absent = lane off. */
  loopStalls?(now: Date): readonly import('../../kit/loop-threads/index.js').LoopStall[] | null;
  /** ELS-ORPHAN-HOLDER-REAP-REST (parent ELS-ORPHAN-HOLDER-REAP C1): orphan els holders on tmp test roots that the els
   *  journal no longer knows → exact-PID SIGTERM + one audit row each (res/reaper/audit.jsonl), live holders preserved.
   *  null = the process table was unreadable (unknown) · receipt.unknownJournal = the els journal was unreadable →
   *  no read, no reap (fail closed). Absent = lane off · live level only (fresh orphans wait one grace window). */
  holderReap?(now: Date): import('../../kit/reap/index.js').HolderReapReceipt | null | Promise<import('../../kit/reap/index.js').HolderReapReceipt | null>;
  /** RUN-DOCTOR-BLOCKS-SELF-HEAL (kit/block-heal · graphs/policies/block-heal.yaml): every open cell block classified by what it waits
   *  for → its healer once (disk → hand-wt-age · judge wait → JUDGE-BUTLER · author handover → owner · missing party → re-point ·
   *  money/security/irreversible → one bundled decision card) → one step up → COS. null = unreadable (unknown). Absent = lane off. */
  blockHeal?(now: Date): { readonly line: string; readonly acted: number } | null;
  /** RUN-DOCTOR-HAND-STALL-OWNER (대표 12-01 «손이 멈춰 있는 것은 누가 확인? 런닥터»): every hand's view (kit/hand-stall/live) ⊕ the
   *  policy · the approval door (OP receipt on the seat TUI's request mail — never keys) · the deadline card post · the ledger.
   *  Absent = lane off. */
  handStall?: {
    reap?: typeof import('../../kit/stall-elan/hand-reap-live.js').liveReap;
    holderConflicts?: ReadonlyMap<string, readonly string[]>;
    duplicates?(): string[];
    policy(): HandStallPolicy;
    views(now: Date, readScreens?: ReadHandScreens): Promise<readonly HandView[] | null>;
    recheck(req: ApprovalRequest): Promise<{ ok: boolean; why: string }>;
    approve(req: ApprovalRequest, rule: string): Promise<{ ok: boolean; line: string }>;
    post(key: string, to: string, body: string): number | string | null | false;
    record(row: HandStallRow): void;
    /** Atomic snapshot consumed by agent.yaml kpi.from.file (missing/unwritable remains unknown, never a false zero). */
    recordKpi?(row: { readonly at: string; readonly p50Min: number | null; readonly over10: number | null; readonly total: number | null; readonly byKind: Readonly<Record<string, number>>;
      /** RUN-DOCTOR-FULL-ELAN KPIs (kit/stall-elan stallKpis) — null = the hand views were unreadable this tick */
      readonly handsStalledMin?: number | null; readonly stallToResolveP50?: number | null; readonly handsIdleWithWork?: number | null; readonly build?: string | null }): { readonly ok: boolean; readonly line: string };
  } | null;
  /** RUN-DOCTOR-FULL-ELAN (대표 12-03 16:2x «런닥터 풀 엘란으로»): the ports the resident Elan's ladder adds on top of handStall —
   *  hosts the worker census could not list (census.unobserved · the same read as handStall.views) · the tab-health screen
   *  signatures (stale build · provider error) · the same-session restart door (hand-tab-health's) · the release ritual
   *  (kit/hand-release · `eln work release`) · the build sha (activation proof) · the contract ledger. Absent = lane off. */
  elan?: {
    unobserved?(now: Date): Promise<readonly { readonly seat: string; readonly host: string; readonly heldCells?: readonly string[] }[] | null>;
    signatures?(): import('../../kit/tab-health/index.js').ScreenSignatures | null;
    restart(seat: string, address: string, now: Date): Promise<{ ok: boolean; line: string }>;
    restartZombie?(seat: string, address: string): Promise<{ ok: boolean; line: string }>;
    /** Why this hand must not be restarted now (kit/stall-elan/restart-hold) · null = it may · absent = no such guard. */
    restartHold?(facts: { nowMs: number; working: boolean; personAtMs?: number | null }): string | null;
    release(seat: string, cell: string): { ok: boolean; line: string };
    releaseZombie?(seat: string, cell: string, now: Date): { ok: boolean; line: string };
    quarantine?(seat: string, now: Date): boolean;
    build?(): string | null;
    relaunchEvents?(now: Date): readonly SeatRelaunchEvent[] | Promise<readonly SeatRelaunchEvent[]>;
    account?(row: { readonly at: string } & AccountRow): void;
  } | null;
  /** RUN-DOCTOR-HINTS: implementation coach hints + same-cause failure burst clustering -> op-phase RECOVERY. Absent = lane off. */
  coaching?: {
    stuckHands(now: Date): readonly StuckHandContext[];
    failures(now: Date): readonly StructuredFailureEvent[];
    knowledge(): CoachKnowledge;
    resolvedCauses?(now: Date): readonly { readonly cause: string; readonly retro: string }[];
    policy?(): RunDoctorHintsPolicy;
    ports: DoctorCoachingPorts;
  } | null;
}

/** One hand-stall ledger row (<stateRoot>/loop-agents/run-doctor/hand-stall.jsonl): every action, and its outcome. */
export interface HandStallRow { readonly at: string; readonly seat: string; readonly kind: string; readonly action: string; readonly ok: boolean; readonly line: string; readonly owner?: string; readonly mailId?: number; readonly minIntervalMin?: number; readonly desiredSha?: string | null; readonly lastMigrateAt?: string }

const INFRA_STAGES = new Set(['fetch-main', 'fetch-head', 'fetch-base', 'checkout', 'install', 'frozen-install', 'pwa-frozen-install', 'baseline-install']);

/** Deterministic diagnosis of one RED (LANDING-KNOWHOW L5/L7/L9 · OPS-RULES 11-27 ④). */
export function diagnoseRed(g: Pick<RedGate, 'stage' | 'exit' | 'failure' | 'host'>): Diagnosis {
  if (g.exit === 124) return { cls: `${g.stage}-timeout@${g.host}`, kind: 'infra', rx: `${g.host} 에서 ${g.stage} 시간 초과 — 다른 호스트로 한 번 재실행(L5)` };
  if (INFRA_STAGES.has(g.stage)) return { cls: `infra-${g.stage}@${g.host}`, kind: 'infra', rx: `시험 전 단계 ${g.stage} 기반 RED — 다른 호스트로 재실행 · 저장소 수리는 RES(L5)` };
  if (g.stage === 'baseline-focused' && g.failure !== 'FOCUSED_NEW_FAILURE') return { cls: 'baseline-failing-focused', kind: 'baseline', rx: 'main 도 같은 이름으로 실패 — 착지 차단 아님(OPS-RULES 11-27 ④) · 이름 대조만' };
  if (g.failure === 'FOCUSED_NEW_FAILURE' || g.stage === 'focused' || g.stage === 'baseline-focused') return { cls: 'focused-new-failure', kind: 'content', rx: 'main 대비 새 집중 시험 실패 — 작성자 수리(L7)' };
  if (g.stage === 'interference-ratchet') return { cls: 'interference-ratchet', kind: 'content', rx: '간섭 래칫 RED(본문 동적 import 등) — 시험 파일 정적 import 로(L9)' };
  if (g.stage === 'rules-and-ratchets' || g.stage === 'ratchet') return { cls: 'rules-and-ratchets', kind: 'content', rx: '규칙 시험 RED — 원문 줄대로 작성자 수리(L9)' };
  if (g.stage === 'diff-check') return { cls: 'diff-check', kind: 'content', rx: 'git diff --check RED(끝 공백·빈 줄) — 작성자 수리' };
  if (g.stage === 'merge-main') return { cls: 'merge-main-conflict', kind: 'content', rx: 'main 병합 충돌 — main 위 새 가지로 다시(L1)' };
  if (g.stage === 'changed-tsc') return { cls: 'tsc-error', kind: 'content', rx: '변경 타입검사 오류 — 작성자 수리' };
  return { cls: `${g.stage || 'unknown'}-red`, kind: 'unknown', rx: '분류 밖 RED — 원문 확인' };
}

export function diagnoseRun(r: FailedRun): Diagnosis {
  const { cls, kind } = classifyRunFailure(r);
  const rx = kind === 'infra'
    ? 'Check the provider, credentials, and worker environment before retrying once on another host.'
    : kind === 'unknown'
      ? 'Read the ledger tail for the cause before retrying.'
      : 'Read the ledger tail and recover the existing work before relaunching.';
  return { cls, kind, rx };
}

const DOCTOR_SYMPTOM_FOR: ReadonlyArray<[RegExp, string]> = [
  [/pod-died|pod-vanished/u, 'child-dead-no-result'], [/review-repeat|review-budget/u, 'review-loop'], [/scope-escape|out-of-scope/u, 'scope-drift'],
  [/provider|auth/u, 'needs-owner'], [/evidence-uncovered/u, 'not-grounded'],
];

export function liveDeps(stateRoot: string, address = 'RUN-DOCTOR', io: { seatRoot?: string; spawnReceipt?: SpawnReceipt; readRunRows?: typeof readTailRows } = {}): RunDoctorDeps {
  const seat = io.seatRoot ?? seatStateRoot();
  const home = agentHome(stateRoot, 'run-doctor');
  const diagPath = join(home, 'diagnoses.jsonl');
  const retryPath = join(home, 'retries.jsonl');
  const fs = require('node:fs') as typeof import('node:fs');
  const append = (p: string, row: unknown): void => { fs.mkdirSync(home, { recursive: true }); fs.appendFileSync(p, `${JSON.stringify(row)}\n`); };
  /** WORKER-UNIFY: census.unobserved from the latest liveHandStall read (handStall.views fills it · elan.unobserved reads it). */
  const holderConflicts = new Map<string, readonly string[]>();
  let handStallUnobserved: readonly { readonly seat: string; readonly host: string }[] | null = null;
  type ReceiptFacts = { exit: number | null; failure: string | null; focused: string[] };
  const missingReceipt: ReceiptFacts = { exit: null, failure: null, focused: [] };
  const receiptFacts = (dir: string, timeout: number, capped: boolean): ReceiptFacts | null => {
    try {
      // the light pregate leaves receipt.json beside SUMMARY.json (no red.tar) — read it directly; only the full lane packs it in red.tar
      const plain = join(dir, 'receipt.json');
      const r = fs.existsSync(plain) ? { status: 0, stdout: fs.readFileSync(plain, 'utf8'), error: undefined as Error | undefined }
        : (io.spawnReceipt ?? spawnSync)('tar', ['xOf', join(dir, 'red.tar'), 'receipt.json'], { encoding: 'utf8', timeout, killSignal: 'SIGKILL', maxBuffer: 32 * 1024 * 1024 });
      if (capped && (r.error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT') return null;
      if (r.status !== 0) return missingReceipt;
      const j = JSON.parse(r.stdout) as { failure?: unknown; steps?: Array<{ exit?: unknown }>; focused?: unknown };
      const last = Array.isArray(j.steps) ? j.steps[j.steps.length - 1] : undefined;
      return { exit: typeof last?.exit === 'number' ? last.exit : null, failure: typeof j.failure === 'string' ? j.failure : null,
        focused: Array.isArray(j.focused) ? j.focused.filter((x): x is string => typeof x === 'string') : [] };
    } catch { return missingReceipt; }
  };
  return {
    pipeline(now) {
      const loaded = tryLoadPipelineCheckPolicy();
      if (!loaded.ok) return null;
      const { policy } = loaded;
      const { reading } = readPipelineReading(stateRoot, policy);
      const age = now.getTime() - Date.parse(reading?.at ?? '');
      return age >= 0 && age <= policy.kpiLine.staleMin * 60_000 ? reading : null;
    },
    async stalledHands(_now) {
      if (!tickHasTime()) return null;
      try {
        const bin = process.env.ELANOUS_BIN || 'elanous';
        const result = spawnSync(bin, ['side', 'status-board', '--json'], { encoding: 'utf8', timeout: tickTimeoutMs(15_000), killSignal: 'SIGKILL', maxBuffer: 4 * 1024 * 1024 });
        if (result.status !== 0 || !result.stdout) return null;
        const parsed = JSON.parse(result.stdout) as { stalledHands?: StallSummary };
        return parsed.stalledHands && Array.isArray(parsed.stalledHands.stalls) ? parsed.stalledHands : null;
      } catch { return null; }
    },
    redGates(now, { remainingMs, marks }) {
      const reds = scanPregateLane(pregateLane('PREGATE-RED', seat), now.getTime() - pn('window_h') * 3_600_000);
      if (!reds) return null;
      let previous = new Map<string, ReceiptFacts>();
      try { previous = new Map(JSON.parse(marks[RED_FACTS] ?? '[]') as Array<[string, ReceiptFacts]>); } catch { /* rebuild */ }
      const pending = new Set((marks[RED_PENDING] ?? '').split('\n'));
      delete marks['doctor:missing-head'];
      const byId = new Map(reds.map(s => [s.id, s]));
      const candidates = [...pending].flatMap(id => byId.get(id) ?? []).concat(reds.filter(s => !pending.has(s.id)));
      const next = new Map<string, ReceiptFacts>();
      const deferred: string[] = [];
      const result: RedGate[] = [];
      const requestMs = pn('red_receipt_timeout_sec') * 1000; // not-policy: unit conversion
      for (const s of candidates) {
        if (!s.head.trim()) { marks['doctor:missing-head'] = s.id; continue; }
        const key = JSON.stringify([s.dir, s.at]);
        const timeout = Math.floor(Math.min(remainingMs(), requestMs));
        // a fact cached before the light receipt.json was readable (tar only · empty facts) is read again — the plain read is cheap (review r1)
        const cached = previous.get(key);
        const stale = !!cached && cached.failure === null && cached.exit === null && fs.existsSync(join(s.dir, 'receipt.json'));
        const f = (stale ? undefined : cached) ?? (timeout > 0 ? receiptFacts(s.dir, timeout, timeout < requestMs) : null);
        if (!f) { deferred.push(s.id); continue; }
        next.set(key, f);
        const failed = pregateFailedStage(s.stages, f);
        result.push({ id: s.id, pr: s.pr, head: s.head, host: s.host, at: s.at, mode: s.mode, ...f, stage: failed.stage, exit: failed.exit });
      }
      if (deferred.length) marks[RED_PENDING] = deferred.join('\n');
      else delete marks[RED_PENDING];
      if (next.size) marks[RED_FACTS] = JSON.stringify([...next]);
      else delete marks[RED_FACTS];
      return result.sort((a, b) => b.at - a.at);
    },
    greens(now) {
      const g = scanPregateLane(pregateLane('PREGATE-GREEN', seat), now.getTime() - 2 * pn('window_h') * 3_600_000);
      if (!g) return null;
      const m = new Map<number, number>();
      for (const s of g) if (s.pr !== null && (m.get(s.pr) ?? 0) < s.at) m.set(s.pr, s.at);
      return m;
    },
    failedRuns(now, scan) {
      const bytes = opsNumber('run-doctor-observe.yaml#ledger_tail_bytes', stateRoot);
      const runs = scanRunLedgers(join(stateRoot, 'run-ledger'), now.getTime() - pn('window_h') * 3_600_000, undefined, {
        pending: JSON.parse(scan?.marks[RUN_PENDING] ?? '[]'),
        hasTime: () => tickHasTime() && (!scan || scan.remainingMs() > 0),
        read: path => (io.readRunRows ?? readTailRows)(path, bytes),
        checkpoint(names) {
          if (!scan) return;
          if (names.length) scan.marks[RUN_PENDING] = JSON.stringify(names);
          else delete scan.marks[RUN_PENDING];
        },
      });
      if (!runs) return null;
      return runs.filter(r => r.terminal?.failed && Date.parse(r.terminal.at) >= now.getTime() - pn('window_h') * 3_600_000)
        .map(r => ({ runId: r.runId, graphId: r.graphId, at: r.terminal!.at, ...runFailureEvidence(r), stage: r.stage }));
    },
    hosts: () => admittedPregateHosts(seat),
    planningHosts: now => admittedPregateHosts(seat, now.getTime(), true),
    inflight(h12) {
      const dir = process.env.RES_INFLIGHT_DIR ?? join(seat, 'RES', 'inflight');
      for (const mode of ['full', 'light']) {
        try {
          const pid = Number(fs.readFileSync(join(dir, `${h12}-${mode}.lock`), 'utf8').trim().split(/\s+/u)[0]);
          if (Number.isSafeInteger(pid) && pid > 1) { try { process.kill(pid, 0); return true; } catch { /* dead */ } }
        } catch { /* no lock */ }
      }
      return false;
    },
    diagnoses() {
      const rows = readJsonlFile<DiagnosisRow>(diagPath);
      const removed = new Set(rows.filter(r => r.removed).map(r => r.id));
      return rows.filter(r => !r.removed && !removed.has(r.id));
    },
    writeDiagnosis: row => append(diagPath, row),
    recordRunVisit(run, d) {
      try {
        const dv = require('../../self-implement/doctor-visit.js') as typeof import('../../self-implement/doctor-visit.js');
        const symptom = DOCTOR_SYMPTOM_FOR.find(([re]) => re.test(run.cls))?.[1] ?? 'no-progress';
        if (!dv.doctorVisitRunExists(run.runId, { dir: join(stateRoot, 'run-ledger') })) return;
        if (dv.readDoctorVisits(run.runId, { dir: join(stateRoot, 'run-ledger') }).some(v => v.from === 'supervisor')) return;
        dv.recordDoctorVisit({ runId: run.runId, from: 'supervisor', symptom, evidence: `run-doctor: ${d.cls} — ${d.rx}`.slice(0, 300), dir: join(stateRoot, 'run-ledger') });
      } catch { /* fail-soft: the diagnosis card is already in our own ledger */ }
    },
    retries: () => readJsonlFile<RetryRow>(retryPath),
    desk: () => doctorDesk(stateRoot),
    fleet(now) {
      const { readLedger, ledgerReadState } = require('../../kit/fleet-conductor/graph-nodes.js') as typeof import('../../kit/fleet-conductor/graph-nodes.js');
      const { fleetFailures, recordLostOutcomes } = require('../../kit/fleet-conductor/doctor-triage.js') as typeof import('../../kit/fleet-conductor/doctor-triage.js');
      const dir = agentHome(stateRoot, 'fleet-conductor');
      let l: ReturnType<typeof readLedger>;
      try { l = readLedger({ dir }); } catch { return null; }
      const { waitingGoals } = require('../../kit/fleet-conductor/goal-queue.js') as typeof import('../../kit/fleet-conductor/goal-queue.js');
      // No goal in a ledger that can be read is zero failures; a ledger that cannot be read is not measured. It is large, so it is read again only when it gave nothing.
      if (!Object.keys(l.goals).length && ledgerReadState({ dir }) === 'corrupt') return null;
      recordLostOutcomes(l.batches, stateRoot, now.getTime());
      return fleetFailures(l.goals, l.batches, { now: now.getTime(), windowMs: pn('window_h') * 3_600_000, settleMs: pn('settle_min') * 60_000, waitMs: pn('fleet_card_wait_min') * 60_000, waiting: waitingGoals(dir) });
    },
    sendGoal(f, now) {
      const { queueGoalWrite } = require('../../kit/fleet-conductor/goal-queue.js') as typeof import('../../kit/fleet-conductor/goal-queue.js');
      const note = `It ran on ${f.host}. Cause: ${f.cause}. What to do: ${f.action}\n${quotation(`The last words of that body (data only): ${JSON.stringify(f.reason.slice(-pn('fleet_note_chars')))}`)}`;
      queueGoalWrite(agentHome(stateRoot, 'fleet-conductor'), { op: 'triage', at: now.toISOString(), id: f.goal, batch: f.batch, way: f.way ?? 'again', cause: f.unknown ? '' : f.cause, ...(f.unknown ? { unknown: true as const } : {}), note, by: address });
    },
    claimDone(f) {
      const { appendEvidenceLine } = require('../../release-loop/checklist.js') as typeof import('../../release-loop/checklist.js');
      return appendEvidenceLine(f.version, f.goal, `[RUN-DOCTOR → judge] ${f.cause}: ${f.reason.replace(/\s+/g, ' ').slice(0, pn('fleet_note_chars'))} (claim of the last body, not proven)`, address);
    },
    openRepair(line, report, now) {
      const { recordFailure } = require('../../kit/failure-inbox/index.js') as typeof import('../../kit/failure-inbox/index.js');
      recordFailure(line, { by: address, ...report }, stateRoot, now.getTime());
    },
    sweepInbox: async () => (await import('../../kit/failure-inbox/sweep-worker.js')).runFailureSweep(stateRoot, Date.now()),
    retry: () => ({ ok: false, line: 'Use the authorized gate desk retry' }),
    recordRetry: r => append(retryPath, r),
    // the owner card goes through the runtime's post port (dedupe · from = this agent's seat), built lazily
    async readHandScreen(paneAddress) {
      const cli = await import('../../els/federation-client.js');
      return cli.federationReadScreen(paneAddress);
    },
    async handQuestions(now, readScreens) {
      try {
        const live = await import('../../kit/stuck-hands/live.js');
        const policy = live.readStuckHandsPolicy();
        const r = await live.liveStuckHands({ now: now.getTime(), readScreens });
        return {
          questions: r.questions,
          afterMin: policy.questionAutoContinueMin,
          reprompts: r.reprompts,
          repromptAfterMin: policy.repromptAutoContinueMin,
        };
      } catch { return null; }
    },
    async continueHand(paneAddress, text) {
      try {
        const cli = await import('../../els/federation-client.js');
        return await cli.federationDo(paneAddress, text, address);
      } catch (e) { return { ok: false, line: String(e).slice(0, 160) }; }
    },
    loopStalls(now) {
      try {
        const lt = require('../../kit/loop-threads/index.js') as typeof import('../../kit/loop-threads/index.js');
        return lt.stalledLoopAgents(stateRoot, join(import.meta.dir, '../../../graphs/loop-agents'), now.getTime());
      } catch { return null; }
    },
    async holderReap(now) {
      try {
        const reap = require('../../kit/reap/index.js') as typeof import('../../kit/reap/index.js');
        return await reap.holderReapOnce({ stateRoot, host: reap.shortHost(), by: 'run-doctor holder-reap', nowMs: now.getTime(), minAgeMs: pn('holder_orphan_min_age_min') * 60_000 });
      } catch { return null; }
    },
    blockHeal(now) {
      try { return (require('../../kit/block-heal/live.js') as typeof import('../../kit/block-heal/live.js')).liveBlockHeal(stateRoot, now); } catch { return null; }
    },
    deskRepeats(now) {
      try {
        const live = require('../../kit/gate-desk/live.js') as typeof import('../../kit/gate-desk/live.js');
        const desk = require('../../kit/gate-desk/index.js') as typeof import('../../kit/gate-desk/index.js');
        // GATE-DESK-LAUNCH-ZERO: a lane with room that launches nothing for N passes is the same incident shape (one card per cause)
        return [...live.liveLaunchZeroIncidents(stateRoot), ...desk.repeatedFailureWhys(live.liveDeskStore(stateRoot).list(), now.getTime() - pn('window_h') * 3_600_000, pn('desk_why_repeat_min'))];
      } catch { return null; }
    },
    hot: {
      rows: () => readHotRows(stateRoot),
      append: row => appendHotRow(stateRoot, row),
      post(seatTo, body) {
        const { livePorts } = require('../live.js') as typeof import('../live.js');
        const { loadCard } = require('../card.js') as typeof import('../card.js');
        return livePorts({ ...loadCard('run-doctor'), address }, { stateRoot, llm: false }).post(`hot-overlap:${seatTo}:${body.slice(0, 80)}`, seatTo, body, 'info');
      },
    },
    handStall: (() => {
      let posting: ((key: string, to: string, body: string, kind?: string) => number | string | null) | null = null;
      let policyCache: HandStallPolicy | null = null;
      const policy = (): HandStallPolicy => (policyCache ??= readHandStallPolicy());
      return {
        policy,
        holderConflicts,
        reap: (...args) => (require('../../kit/stall-elan/hand-reap-live.js') as typeof import('../../kit/stall-elan/hand-reap-live.js')).liveReap(...args),
        duplicates() {
          try {
            const snap = JSON.parse(fs.readFileSync(join(stateRoot, 'loop-agents', 'guardian', 'hand-converge.json'), 'utf8'));
            return (snap.duplicates ?? []).map((line: string) => `GUARDIAN ${snap.at} · ${line}`);
          } catch { return []; }
        },
        async views(now, readScreens) {
          handStallUnobserved = null;
          try {
            const live = await import('../../kit/hand-stall/live.js');
            const r = await live.liveHandStall({ conflicts: holderConflicts, now: now.getTime(), lookbackMin: policy().safe.lookbackMin, readScreens });
            handStallUnobserved = r.unobserved; // WORKER-UNIFY: the same census read gives the host-down rows (elan.unobserved)
            return r.views?.map(view => ({ ...view, ...readTurnHold(stateRoot, view.seat, now.getTime()) })) ?? null;
          } catch { return null; }
        },
        async recheck(req) { const live = await import('../../kit/hand-stall/live.js'); return live.recheckApproval(req, policy().safe.lookbackMin); },
        async approve(req, rule) { const live = await import('../../kit/hand-stall/live.js'); return live.approveRequest(req, rule); },
        post(key, to, body) {
          if (!posting) {
            const { livePorts } = require('../live.js') as typeof import('../live.js');
            const { loadCard } = require('../card.js') as typeof import('../card.js');
            posting = livePorts({ ...loadCard('run-doctor'), address }, { stateRoot, llm: false }).post;
          }
          return posting(key, to, body, 'request');
        },
        record: row => append(join(home, 'hand-stall.jsonl'), row),
        recordKpi(row) {
          const target = join(home, 'hand-stall-kpi.json');
          const temp = `${target}.${process.pid}.${Date.now()}.tmp`;
          try {
            fs.mkdirSync(home, { recursive: true });
            fs.writeFileSync(temp, `${JSON.stringify(row)}\n`, { flag: 'wx' });
            renameSync(temp, target);
            return { ok: true, line: `hand-stall-kpi p50=${row.p50Min ?? '?'}m over10=${row.over10 ?? '?'} total=${row.total ?? '?'}` };
          } catch (e) {
            try { fs.unlinkSync(temp); } catch { /* no temp */ }
            return { ok: false, line: `hand-stall-kpi 기록 실패 — ${e instanceof Error ? e.message : String(e)}` };
          }
        },
      };
    })(),
    // RUN-DOCTOR-FULL-ELAN — every port reuses a door that already exists (no new detection · no second restart path)
    elan: {
      // WORKER-UNIFY: hands = the census — the host-down rows are the census.unobserved of this tick's handStall.views read
      // (no second discovery read · null = that read failed → «모름»)
      async unobserved() { return handStallUnobserved; },
      signatures() { try { return (require('../../kit/tab-health/index.js') as typeof import('../../kit/tab-health/index.js')).readScreenSignatures(); } catch { return null; } },
      async restart(seatId, paneAddress, now) {
        // the hand-tab-health door (seat-control migrate · same pane, same session → exit+resume → fresh+HANDOFF) — context kept
        const { liveTabHealthDeps } = await import('../v3/tab-health-kind.js');
        const { loadCard } = await import('../card.js');
        const th = liveTabHealthDeps({ stateRoot, card: { ...loadCard('run-doctor'), address } });
        const r = await th.restart(seatId, { seat: seatId, reasons: ['old-build'], working: false, session: null, pane: paneAddress, cls: 'stale-build' }, now);
        return { ok: r.ok, line: `${r.mode ? `${r.mode} · ` : ''}${r.line}` };
      },
      // Missing presence remains unknown; a connected viewer is conservatively treated as present.
      restartHold: facts => restartHold(facts, { quietStartMin: pn('restart_quiet_start_kst_min'), quietEndMin: pn('restart_quiet_end_kst_min'), personQuietMin: pn('restart_person_quiet_min') }),
      async restartZombie(seat, pane) {
        const { restartHandSession } = await import('../v3/tab-health-kind.js');
        return restartHandSession(seat, pane);
      },
      release(seatId, cell) {
        const r = (require('../../kit/hand-release/live.js') as typeof import('../../kit/hand-release/live.js')).releaseHandLive({ seat: seatId, cell, event: 'released' });
        if (!r) return { ok: false, line: `${seatId} ${cell} 반납 의식 실패(정책·시험 우주)` };
        return { ok: r.status !== 'skipped' && [r.claim?.writer, r.claim?.owner].every(v => v === 'swapped' || v === 'not-held'), line: `${seatId} ${cell} 반납 ${r.status}${r.errors.length ? ` · ${r.errors.slice(0, 2).join(' · ')}` : ''}` };
      },
      releaseZombie: releaseStalledCell,
      quarantine: (seat, now) => quarantineZombie(seat, now, stateRoot),
      build() { try { return (require('../../fed-observe/sources-live.js') as typeof import('../../fed-observe/sources-live.js')).installedBuildSha(); } catch { return null; } },
      relaunchEvents(now) {
        const path = join(stateRoot, 'logs', 'logs.db');
        if (!existsSync(path)) return [];
        const { LogStore } = require('../../mss/logging/log-store.js') as typeof import('../../mss/logging/log-store.js');
        const store = LogStore.openReadOnly(path);
        try {
          const rows = store.queryAll({ exactCategories: ['turn-life'], events: ['turn-life:seat-control-relaunch'],
            sinceMs: now.getTime() - pn('hand_relaunch_fresh_min') * 60_000, untilMs: now.getTime() });
          return rows.flatMap(row => {
            try {
              const data = JSON.parse(row.data ?? '{}') as { eventId?: string; sessionId?: string; pid?: number; outcome?: string };
              if (!data.eventId || !/^[a-zA-Z0-9_-]{1,128}$/.test(data.eventId) || !data.sessionId) return [];
              const handoff = JSON.parse(readFileSync(join(stateRoot, 'seat-control', `${data.eventId}.json`), 'utf8')) as { seat?: string; sessionId?: string; mode?: string };
              if (!handoff.seat || handoff.sessionId !== data.sessionId || handoff.mode !== 'migrate') return [];
              return [{ seat: handoff.seat, sessionId: data.sessionId, pid: data.pid, atMs: row.ts_ms, eventId: data.eventId, outcome: data.outcome }];
            } catch { return []; }
          });
        } finally { store.close(); }
      },
      account: row => append(join(home, 'kpi-accountability.jsonl'), row),
    },
    loops: liveLoopDeps(stateRoot, (() => {
      let posting: LoopExceptionDeps['post'] | null = null;
      return (key, to, body, kind) => {
        if (!posting) {
          const { livePorts } = require('../live.js') as typeof import('../live.js');
          const { loadCard } = require('../card.js') as typeof import('../card.js');
          posting = livePorts({ ...loadCard('run-doctor'), address }, { stateRoot, llm: false }).post;
        }
        return posting(key, to, body, kind);
      };
    })(), (key, to, body, kind) => {
      const { livePostResult } = require('../live.js') as typeof import('../live.js');
      const { hqWriteFrozen } = require('../../hq/write-freeze.js') as typeof import('../../hq/write-freeze.js');
      if (hqWriteFrozen(stateRoot)) throw Error('HQ write freeze is active');
      return livePostResult(stateRoot, undefined, 'run-doctor')(key, to, body, kind);
    }),
  };
}

/** RUN-DOCTOR-FULL-ELAN: which KPIs each action serves (the same table as agent.yaml `actions: serves`) — the contract's «action
 *  record» test · repairs (run before cards in a tick). */
const STALL_KPIS = ['stalled_hands_over_10m', 'hand_stall_p50_min', 'hands_stalled_min', 'stall_to_resolve_p50'];
const ELAN_SERVES: Readonly<Record<string, readonly string[]>> = {
  diagnose: ['re_success_ratio'], 'retry-other-host': ['re_success_ratio'],
  'retry-loop': ['re_success_ratio'], 'card-loop-owner': ['re_success_ratio'],
  'safe-approve': STALL_KPIS, 'retarget-hand': [...STALL_KPIS, 'hands_idle_with_work'], 'deadline-card': [...STALL_KPIS, 'hands_idle_with_work'],
  'probe-zombie': STALL_KPIS, 'quarantine-zombie': STALL_KPIS,
  'escalate-stall': [...STALL_KPIS, 'hands_idle_with_work'], 'restart-hand': STALL_KPIS, 'provider-repair': STALL_KPIS, 'release-lease': [...STALL_KPIS, 'hands_idle_with_work'],
};
const ELAN_REPAIRS = new Set(['probe-zombie', 'quarantine-zombie', 'safe-approve', 'retarget-hand', 'restart-hand', 'provider-repair', 'release-lease']);
const retryKey = (g: Pick<RedGate, 'pr' | 'head'>): string => `${g.pr ?? 'x'}-${g.head.slice(0, 12)}`;

function loopChoicesOf(loops: ReadonlyMap<string, LoopFault>, cases: readonly Case[], nowMs: number): PlannedAction[] {
  const byId = new Map(cases.map(c => [c.id, c] as const));
  return [...loops.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .flatMap(([target, f]) => {
      const c = byId.get(target);
      const age = Math.max(0, Math.round((nowMs - f.at) / 60_000));
      return [
        {
          action: 'retry-loop',
          target,
          why: c?.state === 'escalated'
            ? `${f.graphId} ${age}분째 죽어 있음(권고: 레지스트리로 다시 돌림)`
            : `${f.graphId} 예외 ${age}분(${c && attemptsOf(c) ? `시도 ${attemptsOf(c)}` : '첫 실패'} · 레지스트리로 다시 돌림)`,
        },
        {
          action: 'card-loop-owner',
          target,
          why: `${f.graphId} 예외를 주인(${f.owner})에게 카드로 알림`,
        },
      ];
    });
}

export function createBody(env: BodyEnv, deps: RunDoctorDeps = liveDeps(env.stateRoot, env.card.address)): AgentBody {
  const clock = deps.monotonicNow ?? (() => performance.now());
  const accountability = new WeakMap<BodyCtx, { readings: readonly KpiReading[]; organs: Readonly<Record<string, string>>; demand: number | null; kpi: number | null }>();
  const startedAt = new WeakMap<BodyCtx, number>();
  const makeBudget = (key: string, startedMs = clock()) => budget(key, { [key]: Math.max(0, pn(key)) }, { clock, startedMs });
  const history = new WeakMap<BodyCtx, { diagnosed: Set<string>; retried: Set<string> }>();
  const observedRuns = new WeakMap<BodyCtx['state'], Map<string, FailedRun>>();
  const observedReds = new WeakMap<BodyCtx['state'], Map<string, RedGate>>();
  const stallScreenPath = join(agentHome(env.stateRoot, env.card.id), 'stall-screen-batch.json');
  const queue = repairQueue(env.stateRoot, deps);
  const plans = new WeakMap<BodyCtx, ReturnType<typeof select>>();
  // the last observation's loop exceptions (an action only touches what observe just saw)
  let loops = new Map<string, LoopFault>(); let liveFaults = new Set<string>(); let railAt: number | null = null; let cases: Case[] = [];
  let lastLoopScan: LoopScan | null = null;
  let hotAlerts = new Map<string, OverlapAlert>();
  /** The last observation's fleet failures. */
  let fleet: FleetReading | null = null, fleetError = '';
  const causeLine = (r: FleetReading): string => {
    const n = new Map<string, number>();
    for (const f of r.open) n.set(f.cause, (n.get(f.cause) ?? 0) + 1);
    return n.size ? ` (${[...n].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([c, k]) => `${c} ${k}`).join(', ')})` : '';
  };
  /** RUN-DOCTOR-HAND-STALL-OWNER — the last observation's hand verdicts (an action only touches what observe just saw). */
  let stalls = new Map<string, HandStall>();
  /** RUN-DOCTOR-FULL-ELAN — the last observation's Elan rows (seat → row) ⊕ the facet the resident organs read. */
  let elanRows = new Map<string, ElanHandRow>(); let elanFacet: ElanObservation['elan'] | undefined;
  let duplicateTabs: number | null = null;
  let elanKpis: { handsStalledMin: number; stallToResolveP50: number; handsIdleWithWork: number } | null = null;
  const elanPolicy = (): StallElanPolicy | null => {
    try { return { demandMin: pn('stall_demand_min'), releaseAfterMin: pn('stall_release_after_min'), providerRepeat: pn('provider_error_repeat'), choiceHandsMax: pn('brain_choice_hands_max') }; }
    catch { return null; }   // agent.yaml without the Elan numbers = the plain ladder
  };
  const elanMark = (s: Pick<HandStall, 'seat' | 'kind' | 'sinceMs'>, action: string): string => `stall:${s.seat}:${s.kind}:${s.sinceMs}:${action}`;
  /** The rules' next step for one Elan row (the same function plan() runs — the facet's «rules' view» counts it). Fences:
   *  a hand on an approval prompt is never typed into (a mail answer does not unblock the prompt — only the receipt door) ·
   *  release only from an errored / unreachable hand · restart only a stale build. */
  const elanRule = (r: ElanHandRow, s: HandStall, nowMs: number, policy: HandStallPolicy, marks: Readonly<Record<string, string>>, p: StallElanPolicy): { action: string; why: string } | null => {
    const done = (a: string): boolean => marks[elanMark(s, a)] !== undefined;
    const held = (r.heldCells ?? []).length > 0;
    if (r.elanKind === 'zombie-working') {
      const action = zombieStep({ minutes: r.minutes, down: r.hostDown === true, held, releaseMin: policy.zombie.releaseMin,
        rungs: policy.zombie.rungs, attempted: done });
      return action ? { action, why: `${r.seat} has made no work or turn progress for ${r.minutes} minutes` } : null;
    }
    const release = held && r.minutes >= p.releaseAfterMin && !done('release-lease') ? { action: 'release-lease', why: `${r.seat} ${r.elanKind} ${r.minutes}분 · WIP ${(r.heldCells ?? []).join(',')} — 임대 반납 → DSP 재배정` } : null;
    const card = (to: string): { action: string; why: string } | null => {
      if (!done('deadline-card')) return { action: 'deadline-card', why: `${r.seat} ${r.elanKind} ${r.minutes}분 — 주인 ${to} 에 기한` };
      const at = Date.parse(marks[elanMark(s, 'deadline-card')] ?? '');
      // the deadline of this kind's rung (approval has none in hand-stall.yaml → the decision rung's: a person decides either way)
      const dl = policy.ladder[s.kind]?.deadline_min ?? policy.ladder.decision?.deadline_min;
      return dl !== undefined && Number.isFinite(at) && !done('escalate-stall') && nowMs - at >= dl * 60_000 ? { action: 'escalate-stall', why: `${r.seat} ${r.elanKind} — 기한 ${dl}분 넘김` } : null;
    };
    if (r.elanKind === 'host-down') return release ?? card(s.owner ?? 'GUARDIAN');
    if (r.elanKind === 'stale-build') return !done('restart-hand') ? { action: 'restart-hand', why: `${r.seat} 옛 판(재기동 필요) — 같은 세션으로` } : card(s.owner ?? 'OP');
    if (r.elanKind === 'provider-error') {
      if (!done('provider-repair')) return { action: 'provider-repair', why: `${r.seat} 공급자 오류 — 이어가기 한 줄` };
      if ((r.providerSeen ?? 0) >= p.providerRepeat && !done('provider-repair:switch')) return { action: 'provider-repair', why: `${r.seat} 공급자 오류 ${r.providerSeen}회 — 두뇌 전환 제안` };
      return release ?? card(s.owner ?? 'GUARDIAN');
    }
    const step = stallStep(s, nowMs, policy, marks);
    // fence: never type into a prompt (a mail answer does not unblock it) · after the card the prompt's owner gets a deadline
    if (s.kind === 'approval') {
      if (step && step.action !== 'retarget-hand') return { action: step.action, why: step.why };
      const cardMin = policy.ladder.approval?.card_min ?? 0;
      return done('deadline-card') || (step?.action === 'retarget-hand' && r.minutes >= cardMin) ? card(s.owner ?? 'OP') : null;
    }
    if (r.elanKind === 'silent' && release) return release;
    return step ? { action: step.action, why: step.why } : null;
  };
  const screenBatch = (ctx: BodyCtx, key: string, budgetKey: string, facts: string[], carried?: Set<string>): ReadHandScreens | undefined => {
    const read = deps.readHandScreen;
    if (!read) return undefined;
    return async (addresses, concurrency = 1) => {
      const started = clock();
      // Both fan-outs also consume the tick's wall-clock budget.
      const batch = makeBudget(budgetKey);
      const tick = makeBudget('tick_budget_sec', startedAt.get(ctx) ?? started);
      const requestMs = pn('hand_screen_timeout_sec') * 1000; // not-policy: unit conversion
      const marks = ctx.state ? (ctx.state.marks ??= {}) : {};
      const live = new Set(addresses);
      const previous = (marks[key] ?? '').split('\n').filter(address => live.has(address));
      type ScreenSample = { at: number; value: string | null };
      const samples = new Map<string, ScreenSample>();
      const screens = new Map<string, string | null>();
      const nowMs = ctx.now.getTime();
      if (carried && previous.length) {
        const freshMs = pn('hand_screen_freshness_min') * 60_000; // not-policy: unit conversion
        try {
          const saved = JSON.parse(readFileSync(stallScreenPath, 'utf8')) as Array<[string, ScreenSample]>;
          for (const [address, sample] of saved) {
            const age = nowMs - sample.at;
            if (!live.has(address) || age < 0 || age >= freshMs) continue;
            samples.set(address, sample);
            screens.set(address, sample.value);
            carried.add(address);
          }
        } catch { /* missing or unreadable batch: read again */ }
      }
      const queue = [...new Set([...previous, ...addresses])].filter(address => !screens.has(address));
      const timedOut: string[] = [];
      let next = 0;
      await Promise.all(Array.from({ length: Math.min(concurrency, queue.length) }, async () => {
        while (next < queue.length) {
          const remaining = Math.min(batch.remainingMs(), tick.remainingMs(), tickTimeoutMs(requestMs));
          if (remaining <= 0) break;
          const address = queue[next++]!;
          try {
            const value = await tickRead(Math.min(remaining, requestMs), () => read(address).catch(() => null));
            screens.set(address, value);
            if (carried) samples.set(address, { at: nowMs, value });
          } catch (e) {
            if (!(e instanceof TickBudgetExpired)) throw e;
            timedOut.push(address);
          }
        }
      }));
      const deferred = [...queue.slice(next), ...timedOut];
      if (deferred.length) {
        marks[key] = deferred.join('\n');
        facts.push(`손 화면 ${screens.size}/${live.size} · ${Math.round(clock() - started)}ms · 이월 ${deferred.length} · ${key}`);
      } else delete marks[key];
      // Raw terminal output stays in an owner-only file and is needed only during a partial stall census.
      if (carried) {
        const temp = `${stallScreenPath}.${randomUUID()}.tmp`;
        try {
          if (deferred.length && samples.size) {
            mkdirSync(agentHome(env.stateRoot, env.card.id), { recursive: true });
            writeFileSync(temp, JSON.stringify([...samples]), { mode: 0o600, flag: 'wx' });
            renameSync(temp, stallScreenPath);
          } else rmSync(stallScreenPath, { force: true });
        } catch {
          facts.push('손 화면 이월 저장 실패 — 다음 틱에서 다시 읽기');
          try { rmSync(temp, { force: true }); } catch { /* best effort */ }
        }
      }
      return screens;
    };
  };
  let censusComplete = true;
  let reapIncident: string | undefined;
  const observeStalls = async (ctx: BodyCtx, facts: string[]): Promise<Subject[]> => {
    duplicateTabs = null;
    stalls = new Map(); elanRows = new Map(); elanFacet = undefined; elanKpis = null;
    censusComplete = !deps.handStall;
    if (!deps.handStall) return [];
    facts.push(...(deps.handStall.duplicates?.() ?? []), ...handReadFacts(env.stateRoot));
    let views: readonly HandView[] | null = null; let policy: HandStallPolicy;
    try { policy = deps.handStall.policy(); } catch (e) { facts.push(`hand-stall.yaml 읽기 실패 — ${String(e).slice(0, 80)}`); return []; }
    const carried = new Set<string>();
    try { views = await tickRead(Infinity, () => deps.handStall!.views(ctx.now, screenBatch(ctx, STALL_PENDING, 'hand_stall_read_budget_sec', facts, carried))); } catch { views = null; }
    if (!views) {
      const kpi = deps.handStall.recordKpi?.({ at: ctx.now.toISOString(), p50Min: null, over10: null, total: null, byKind: {}, handsStalledMin: null, stallToResolveP50: null, handsIdleWithWork: null });
      facts.push('손 상태 읽기 실패(모름)', kpi?.line ?? 'hand-stall-kpi 기록 장치 없음(미측정)');
      return [];
    }
    const nowMs = ctx.now.getTime();
    if (deps.handStall.reap && ctx.level === 'live' && !ctx.state?.marks?.[STALL_PENDING]) {
      try {
        const { reapHands } = await import('../../kit/stall-elan/hand-reap.js');
        const doors = deps.handStall.reap(env.stateRoot, new Date(nowMs - pn('window_h') * 3_600_000).toISOString(), policy.zombie.probeText, deps.handStall.post);
        const conflicts = Array.from(deps.handStall.holderConflicts ?? [], ([seat]) =>
          ({ seat, address: '', status: { state: 'lease-conflict' } }));
        const report = await reapHands(env.stateRoot, [...views, ...conflicts], nowMs, doors);
        if (report.breach) reapIncident = report.detail;
        facts.push(report.detail);
        views = views.filter(v => v.approval || v.status?.state === 'WAITING_APPROVAL' || !report.managed.has(v.seat));
      } catch (err) { reapIncident = String(err); }
    }
    duplicateTabs = views.reduce((n, v) => n + (v.duplicateTabs ?? 0), 0);
    for (const [seat, addresses] of deps.handStall.holderConflicts ?? []) {
      facts.push(`Investigate ${seat} drive holder conflict · routing paused · ${addresses.join(', ')}`);
      duplicateTabs += addresses.length - 1;
    }
    facts.push(`duplicate_hand_tabs=${duplicateTabs}`);
    const deferredScreens = new Set((ctx.state?.marks?.[STALL_PENDING] ?? '').split('\n').filter(Boolean));
    censusComplete = !deferredScreens.size;
    const all = views.filter(v => !v.quarantined).map(v => classifyHand(v, nowMs, policy)).filter((s): s is HandStall => s !== null);
    const sum = handStallSummary(all, policy);
    const waiting = all.filter(s => s.kind !== 'working' && (s.kind !== 'idle' || s.hasWork === true));
    const mins = waiting.map(s => s.minutes).sort((a, b) => a - b);
    const p50Min = mins.length === 0 ? 0 : mins[Math.floor((mins.length - 1) / 2)]!;
    const byKind = Object.fromEntries(Object.keys(policy.labels).map(k => [k, waiting.filter(s => s.kind === k && s.minutes >= 10).length]));
    let over10 = waiting.filter(s => s.minutes >= 10).length;
    for (const s of all) if (s.kind !== 'working') stalls.set(`stall:${s.seat}`, s);
    // ── RUN-DOCTOR-FULL-ELAN: the screen classes (stale build · provider error) ⊕ hosts no listing reached → Elan rows ──
    const ep = elanPolicy();
    const marks: Record<string, string> = ctx.state ? (ctx.state.marks ??= {}) : {};
    if (ep) {
      const sig = (() => { try { return deps.elan?.signatures?.() ?? null; } catch { return null; } })();
      const th = sig ? require('../../kit/tab-health/index.js') as typeof import('../../kit/tab-health/index.js') : null;
      const viewOf = new Map(views.map(v => [v.seat.toUpperCase(), v]));
      const optPn = (k: string): number | null => { try { return pn(k); } catch { return null; } };
      const freshAgeMin = optPn('hand_relaunch_fresh_min');
      const migrateMinIntervalMin = optPn('migrate_min_interval_min');
      const turnDeadlineMin = optPn('turn_boundary_deadline_min');
      let relaunchEvents: readonly SeatRelaunchEvent[] = [];
      try { relaunchEvents = deps.elan?.relaunchEvents ? await deps.elan.relaunchEvents(ctx.now) : []; } catch { relaunchEvents = []; }
      let desiredSha: string | null = null;
      try { desiredSha = deps.elan?.build ? deps.elan.build() : null; } catch { desiredSha = null; }
      const firstSeen = (key: string): number => { const t = Date.parse(marks[key] ?? ''); if (Number.isFinite(t)) return t; marks[key] = ctx.now.toISOString(); return nowMs; };
      const inputs: HandInput[] = [];
      const seen = new Set<string>();
      for (const c of all) {
        const seat = c.seat.toUpperCase(); seen.add(seat);
        const view = viewOf.get(seat);
        const screenDeferred = deferredScreens.has(c.address);
        let cls = th ? th.screenClass(view?.screen, sig) : null;
        // HAND-TURN-BOUNDARY-RESTART-STALL (C1/E1): age hand TUI from last seat-control-relaunch event (execve keeps pid & ps etime).
        if (cls === 'stale-build' && freshAgeMin !== null) {
          const handEvents = view?.relaunchAtMs !== undefined
            ? [...relaunchEvents, { seat, ...(view.pid !== undefined ? { pid: view.pid } : {}), ...(view.sessionId ? { sessionId: view.sessionId } : {}), atMs: view.relaunchAtMs }]
            : relaunchEvents;
          const aged = ageHandTui({
            seat,
            sessionId: view?.sessionId ?? null,
            pid: view?.pid ?? null,
            etimeMs: view?.etimeMs ?? null,
            etime: view?.etime ?? null,
            relaunchEvents: handEvents,
            nowMs,
            policyMaxAgeMin: freshAgeMin,
          });
          if (aged.freshRelaunch) cls = null;
        }
        // HAND-TURN-BOUNDARY-RESTART-STALL (C2/U1): batch desired-build migrates to at most once per min-interval and record skipped migrates.
        if (cls === 'stale-build' && migrateMinIntervalMin !== null) {
          const lastMigRaw = Number(marks[`elan:migrated:${seat}`]);
          const lastMigrateAtMs = Number.isFinite(lastMigRaw) && lastMigRaw > 0 ? lastMigRaw : null;
          const batch = checkMigrateMinInterval({ lastMigrateAtMs, nowMs, minIntervalMin: migrateMinIntervalMin });
          if (!batch.allowed && lastMigrateAtMs !== null) {
            const lastIso = new Date(lastMigrateAtMs).toISOString();
            deps.handStall?.record({
              at: ctx.now.toISOString(),
              seat: c.seat,
              kind: c.kind,
              action: 'migrate-skipped',
              ok: true,
              line: `${c.seat} migrate skipped within ${migrateMinIntervalMin}m min-interval (desired ${desiredSha ?? '?'} · last ${lastIso})`,
              minIntervalMin: migrateMinIntervalMin,
              desiredSha,
              lastMigrateAt: lastIso,
            });
            cls = null;
          }
        }
        // HAND-TURN-BOUNDARY-RESTART-STALL (E2): turn-held source=queue past policy deadline -> one deadline card to RUN-DOCTOR, never force-abort.
        if (view?.turnHeldSource === 'queue' && typeof view.turnHeldSinceMs === 'number' && Number.isFinite(view.turnHeldSinceMs)
          && turnDeadlineMin !== null && nowMs - view.turnHeldSinceMs >= turnDeadlineMin * 60_000) {
          const key = `turn-boundary-held:${seat}:${view.turnHeldSinceMs}`;
          if (!marks[key]) {
            const heldMin = Math.floor((nowMs - view.turnHeldSinceMs) / 60_000);
            const posted = deps.handStall?.post(key, 'RUN-DOCTOR', `${c.seat} turn-held source=queue ${heldMin}m (>= ${turnDeadlineMin}m deadline) — turn boundary deferred, no force-abort`);
            if (posted !== false) marks[key] = ctx.now.toISOString();
          }
        }
        const provider = cls === 'llm-error-stopped' || cls === 'quota-exhausted';
        const pk = `elan:prov:${seat}`;
        const providerSeen = provider ? Number(marks[pk] ?? 0) + Number(!carried.has(c.address)) : 0;
        if (provider) marks[pk] = String(providerSeen);
        else if (!screenDeferred && !carried.has(c.address)) delete marks[pk];
        if (c.heldCells?.length) marks[`elan:held:${seat}`] = c.heldCells.join(',');
        else delete marks[`elan:held:${seat}`];
        if (c.kind === 'zombie-working') marks[`elan:zombie:${seat}`] = String(c.sinceMs);
        else delete marks[`elan:zombie:${seat}`];
        delete marks[`elan:down:${seat}`];
        const screenKind = cls === 'stale-build' || provider;
        let s = c;
        if (screenKind && c.kind !== 'approval' && c.kind !== 'zombie-working') {
          // the classifier saw it working / waiting — the screen says otherwise: one wait, timed from the first look
          const since = firstSeen(`elan:seen:${seat}:${cls}`);
          s = { ...c, kind: cls === 'stale-build' ? 'silent' : 'dependency', sinceMs: since, minutes: Math.max(0, Math.floor((nowMs - since) / 60_000)), owner: cls === 'stale-build' ? 'OP' : 'GUARDIAN', why: `화면: ${cls}`, source: 'screen' };
          stalls.set(`stall:${c.seat}`, s);
        } else if (!screenDeferred && !carried.has(c.address)) {
          for (const k of Object.keys(marks)) if (k.startsWith(`elan:seen:${seat}:`)) delete marks[k];
        }
        const heldMark = marks[`elan:held:${seat}`];
        const presence = views.find(v => v.address === c.address);
        inputs.push({ ...(presence?.personKeyAt === undefined ? {} : { personKeyAt: presence.personKeyAt }), ...(presence?.viewerCount === undefined ? {} : { viewerCount: presence.viewerCount }), seat: c.seat, address: c.address, host: c.host, kind: c.kind, minutes: s.minutes, sinceMs: s.sinceMs, ...(s.owner ? { owner: s.owner } : {}), ...(c.hasWork !== undefined ? { hasWork: c.hasWork } : {}),
          ...(c.heldCells?.length ? { heldCells: c.heldCells } : heldMark ? { heldCells: heldMark.split(',') } : {}),
          ...(c.approval ? { approvalSafe: approvalVerdict(c.approval.command, c.approval.reason, policy).ok } : {}),
          screenClass: cls, providerSeen, carded: marks[elanMark(s, 'deadline-card')] !== undefined });
      }
      // a hand whose host listed no pane (census «unobserved»): not idle, not gone — host down for the ladder
      let down: readonly { seat: string; host: string; heldCells?: readonly string[] }[] | null = null;
      try { down = deps.elan?.unobserved ? await deps.elan.unobserved(ctx.now) : []; } catch { down = null; }
      censusComplete &&= down?.length === 0;
      if (down === null) facts.push('엘란 발견 — 워커 센서스 패널 목록 읽기 실패(호스트 다운 판정 모름)');
      for (const d of down ?? []) {
        const seat = d.seat.toUpperCase();
        if (seen.has(seat)) continue;
        const zombie = marks[`elan:zombie:${seat}`];
        const since = zombie === undefined ? firstSeen(`elan:down:${seat}`) : Number(zombie);
        const cells = d.heldCells ?? marks[`elan:held:${seat}`]?.split(',');
        const s: HandStall = { seat, address: '', host: d.host, kind: zombie === undefined ? 'dependency' : 'zombie-working',
          owner: zombie === undefined ? 'GUARDIAN' : policy.zombie.owner, sinceMs: since,
          minutes: Math.max(0, Math.floor((nowMs - since) / 60_000)), source: 'clock', why: `Host ${d.host} is unreachable`,
          ...(cells?.length ? { heldCells: cells } : {}) };
        stalls.set(`stall:${seat}`, s);
        inputs.push({ ...s, hostDown: true, carded: marks[elanMark(s, 'deadline-card')] !== undefined });
      }
      const rows = elanHandRows(inputs).map(r => {
        const s = stalls.get(`stall:${r.seat}`);
        return { ...r, ruleStep: s && !carried.has(s.address) ? elanRule(r, s, nowMs, policy, marks, ep)?.action ?? null : null };
      });
      for (const r of rows) elanRows.set(r.seat.toUpperCase(), r);
      elanFacet = stallElanFacet(rows, ep, { name: 'stalled_hands_over_10m', target: pn('stalled_hands_over_10m_max'), dir: 'at_most' });
      let prev: ResolveState = EMPTY_RESOLVE;
      try { prev = marks['elan:resolve'] ? JSON.parse(marks['elan:resolve']) as ResolveState : EMPTY_RESOLVE; } catch { prev = EMPTY_RESOLVE; }
      const live = rows.filter(r => r.elanKind !== 'zombie-working' || !marks[elanMark(stalls.get(`stall:${r.seat}`)!, 'release-lease-succeeded')]).map(r => ({ key: `${r.seat}:${r.elanKind}:${r.sinceMs}`, sinceMs: r.sinceMs }));
      // Disappearing from a listing is not evidence of recovery.
      const working = new Set(all.filter(s => s.kind === 'working').map(s => s.seat));
      const current = new Set(live.map(r => r.key));
      for (const [key, sinceMs] of Object.entries(prev.open)) {
        if (!current.has(key) && !working.has(key.split(':')[0]!)) live.push({ key, sinceMs });
      }
      const tr = trackResolve(prev, live, nowMs, pn('stall_resolve_window_h'));
      if (!deferredScreens.size) marks['elan:resolve'] = JSON.stringify(tr.next);
      elanKpis = stallKpis(rows, tr.p50);
      over10 = elanFacet.demand;
      if (over10 === 0 && elanKpis.handsStalledMin === 0 && views.some(v => v.poolZombie)) {
        elanFacet = { ...elanFacet, contradiction: 'working-without-cell: GUARDIAN reports a hand working without a claimed cell while stall KPIs are zero' };
      }
      const kinds = rows.reduce<Record<string, number>>((m, r) => ({ ...m, [r.elanKind]: (m[r.elanKind] ?? 0) + 1 }), {});
      facts.push(`엘란 손 사다리 — 멈춘 손 ${rows.length}${rows.length ? ` (${Object.entries(kinds).map(([k, n]) => `${k} ${n}`).join(' · ')})` : ''} · 최장 ${elanKpis.handsStalledMin}분 · 해소 p50 ${elanKpis.stallToResolveP50}분(방금 해소 ${tr.resolvedNow}) · 일감 있는 유휴 ${elanKpis.handsIdleWithWork}`);
    }
    const build = deps.elan?.build?.() ?? null;
    const kpi = deps.handStall.recordKpi?.(deferredScreens.size
      ? { at: ctx.now.toISOString(), p50Min: null, over10: null, total: null, byKind: {}, handsStalledMin: null, stallToResolveP50: null, handsIdleWithWork: null }
      : { at: ctx.now.toISOString(), p50Min, over10, total: waiting.length, byKind, ...(elanKpis ? { ...elanKpis, build } : {}) });
    facts.push(sum.summaryLine, ...sum.lines.slice(0, 12), kpi?.line ?? 'hand-stall-kpi 기록 장치 없음(미측정)');
    const subjects: Subject[] = [];
    for (const s of stalls.values()) {
      if (carried.has(s.address)) {
        stalls.delete(`stall:${s.seat}`); // Carried screens contribute to the census only.
        continue;
      }
      const r = elanRows.get(s.seat.toUpperCase());
      const label = r && !(r.elanKind in policy.labels) ? r.elanKind : policy.labels[s.kind];
      subjects.push({ id: `stall:${s.seat}`, kind: `stall-${r?.elanKind ?? s.kind}`, summary: `${s.seat} ${label}${s.owner ? ` · 주인 ${s.owner}` : ''} · ${s.minutes}분 · ${s.why}`, ageMin: s.minutes });
    }
    return subjects;
  };
  /** HAND-QUESTION-AUTO-CONTINUE — plain question past afterMin → «추천 1안으로 진행 · 끝나면 eln work next» typed once per
   *  question (mark = questionIncidentKey) · a security/destructive approval question → incident to OP (never auto-continued). */
  const answerQuestions = async (ctx: BodyCtx, facts: string[]): Promise<{ key: string; owner: string; detail: string; refs: string[] }[]> => {
    if (!deps.handQuestions) return [];
    let read: Awaited<ReturnType<NonNullable<RunDoctorDeps['handQuestions']>>> = null;
    try { read = await tickRead(pn('hand_question_read_budget_sec') * 1000, () => deps.handQuestions!(ctx.now, screenBatch(ctx, 'pending:question-screens', 'hand_question_read_budget_sec', facts))); } catch { read = null; }
    if (!read) { facts.push('질문으로 멈춘 손 읽기 실패(모름)'); return []; }
    // work in flight elsewhere (the feature-overlap hot records not landed) — option 1 must not duplicate it
    const inFlight: InFlightWork[] = (() => { try { return [...hotRecords(deps.hot?.rows() ?? []).values()].filter(r => !r.closed).map(r => ({ cell: r.cell, pr: r.pr, seat: r.seat, files: r.actual ?? r.predicted })); } catch { return []; } })();
    const marks: Record<string, string> = ctx.state ? (ctx.state.marks ??= {}) : {};
    const cards: { key: string; owner: string; detail: string; refs: string[] }[] = []; const done: string[] = [];
    for (const q of read.questions) {
      if (!tickHasTime()) break;
      const v = questionVerdict(q, ctx.now.getTime(), read.afterMin, inFlight);
      const key = questionIncidentKey(q.seat, q.line);
      if (v.kind === 'card') { cards.push({ key, owner: 'OP', detail: `${q.seat} 가 질문으로 멈춤 — ${v.why} · «${q.line.slice(0, 160)}» · OP 결정 후 답: els send ${q.address} "<답>"`, refs: [`loop:run-doctor`, `seat:${q.seat}`] }); continue; }
      if (v.kind !== 'continue' || marks[key] || !deps.continueHand) continue;
      const r = await deps.continueHand(q.address, v.text).catch((e: unknown) => ({ ok: false, line: String(e).slice(0, 120) }));
      if (r.ok) marks[key] = ctx.now.toISOString();
      done.push(`${q.seat} ${r.ok ? (v.overlap ? `work next(1안 겹침 ${v.overlap.cell})` : '재개') : `실패(${r.line.slice(0, 60)})`}`);
    }
    if (read.questions.length) facts.push(`질문으로 멈춘 손 ${read.questions.length} — 자동 진행 ${done.length ? done.join(' · ') : '0'} · OP 카드 ${cards.length} (hand-question-auto-continue)`);
    const reprompts = read.reprompts ?? [];
    const repromptAfterMin = read.repromptAfterMin ?? read.afterMin;
    const repromptDone: string[] = []; let repromptCards = 0;
    for (const rep of reprompts) {
      if (!tickHasTime()) break;
      const v = repromptVerdict(rep, ctx.now.getTime(), repromptAfterMin);
      const key = repromptIncidentKey(rep.seat, rep.line);
      if (v.kind === 'card') {
        repromptCards += 1;
        cards.push({ key, owner: 'OP', detail: `${rep.seat} 가 다시 불러 달라며 멈춤 — ${v.why} · «${rep.line.slice(0, 160)}» · OP 결정 후 답: els send ${rep.address} "<답>"`, refs: ['loop:run-doctor', `seat:${rep.seat}`] });
        continue;
      }
      if (v.kind !== 'continue' || marks[key] || !deps.continueHand) continue;
      const r = await deps.continueHand(rep.address, v.text).catch((e: unknown) => ({ ok: false, line: String(e).slice(0, 120) }));
      if (r.ok) marks[key] = ctx.now.toISOString();
      repromptDone.push(`${rep.seat} ${r.ok ? '재개' : `실패(${r.line.slice(0, 60)})`}`);
    }
    if (reprompts.length) facts.push(`다시 불러 달라며 멈춘 손 ${reprompts.length} — 자동 이어가기 ${repromptDone.length ? repromptDone.join(' · ') : '0'} · OP 카드 ${repromptCards} (stuck-hand-reprompt)`);
    return cards;
  };
  const observe = async (ctx: BodyCtx): Promise<Observation> => {
    const start = clock();
    startedAt.set(ctx, start);
    const slice = makeBudget('tick_budget_sec', start);
    const obs = await withTickBudget(slice, () => collect(ctx));
    return slice.hasTime() && tickHasTime() ? obs : { ...obs, partial: true, kpi: null };
  };
  const collect = async (ctx: BodyCtx): Promise<Observation> => {
    const phaseMs: Record<string, number> = {};
    let last = clock();
    const mark = (phase: string) => {
      const now = clock();
      phaseMs[phase] = Math.round(now - last);
      last = now;
    };
    const asked: string[] = [];
    if (Bun.file(join(env.stateRoot, 'failure-inbox.jsonl')).size) try {
      // The sweep itself runs after this tick's acts (onTickEnd): inside the look it took 81 of the tick's 120 s (12-23).
      const { failureNumbers } = await import('../../kit/failure-inbox/numbers.js');
      asked.push(failureNumbers(env.stateRoot, Date.now()).line);
    } catch (error) { asked.push('RECOVERY inbox retry: ' + String(error)); }
    mark('inbox');
    // The fleet's failures are one local file. They are read before the questions that wait for servers, so a slow hand cannot take them away.
    fleet = null; fleetError = '';
    try { if (deps.fleet) fleet = deps.fleet(ctx.now); } catch (e) { fleetError = `fleet: ${String(e).slice(0, 80)}`; }
    mark('fleet');
    const stallFacts: string[] = [];
    reapIncident = undefined;
    // Two questions that do not need each other.
    const [questionCards, stallSubjects] = await Promise.all([answerQuestions(ctx, asked), observeStalls(ctx, stallFacts)]);
    mark('hands');
    const coachFacts: string[] = [];
    if (deps.coaching && tickHasTime()) {
      try {
        const coach = evaluateDoctorCoachingAndRecovery(
          {
            stateRoot: env.stateRoot,
            now: ctx.now,
            stuckHands: deps.coaching.stuckHands(ctx.now),
            failures: deps.coaching.failures(ctx.now),
            knowledge: deps.coaching.knowledge(),
            ...(deps.coaching.resolvedCauses ? { resolvedCauses: deps.coaching.resolvedCauses(ctx.now) } : {}),
            ...(deps.coaching.policy ? { policy: deps.coaching.policy() } : {}),
          },
          deps.coaching.ports,
        );
        const rate = coach.kpi.adoptionRatePct !== null ? `${coach.kpi.adoptionRatePct}%` : 'n/a';
        coachFacts.push(
          `코치 힌트 ${coach.hintsSent.length}건 · 폭증 군집 ${coach.clusters.length} · RECOVERY ${coach.recoveryTriggered.length} · 힌트 채택률 ${rate} (${coach.kpi.adopted}/${coach.kpi.tracked})`,
        );
      } catch (e) {
        coachFacts.push(`코치·폭증 진단 실패 — ${String(e).slice(0, 80)}`);
      }
    }
    mark('coaching');
    const obs = observeSync(ctx, mark);
    mark('otherEvidence');
    let boardStallSummary: StallSummary | null = null;
    try { if (deps.stalledHands && tickHasTime()) boardStallSummary = await tickRead(Infinity, () => deps.stalledHands!(ctx.now)); } catch { boardStallSummary = null; }
    const boardStallFacts = boardStallSummary ? [boardStallSummary.summaryLine] : deps.stalledHands ? ['멈춘 손 상태 관측 실패(모름)'] : [];
    const boardStallSubjects: Subject[] = (boardStallSummary?.stalls ?? []).map((stall) => ({ id: `board-stall:${stall.address}`, kind: `stall-${stall.kind}`, summary: stall.boardLine, ageMin: stall.minutes }));
    // COS-LOOP-V4: a stopped loop agent (threads or stall_watch) is the run doctor's case — one incident per agent (merged while open)
    const loopStallCards: NonNullable<Observation['incidents']>[number][] = [];
    if (reapIncident) loopStallCards.push({ key: 'stuck-hand-reap', owner: 'RUN-DOCTOR', severity: 'P0', refs: ['act:stuck-hand-reap'], detail: reapIncident });
    if (deps.loopStalls && tickHasTime()) {
      const ls = deps.loopStalls(ctx.now);
      if (ls === null) stallFacts.push('루프 에이전트 틱 정지 점검 실패(모름)');
      else if (ls.length) {
        const lt = await import('../../kit/loop-threads/index.js');
        for (const s of ls) loopStallCards.push(lt.stallIncident(s));
        stallFacts.push(`루프 에이전트 메인 틱 정지 ${ls.map(s => `${s.agent} ${s.ageMin ?? '?'}분`).join(' · ')}`);
      }
    }
    // ELS-ORPHAN-HOLDER-REAP-REST: orphan els holders on tmp test roots the journal forgot → exact-PID SIGTERM, live holders
    // preserved, one audit row each. Live level only; every unreadable input → the fact line, never a blind kill.
    if (deps.holderReap && ctx.level === 'live' && tickHasTime()) {
      let hr: import('../../kit/reap/index.js').HolderReapReceipt | null = null;
      try { hr = await deps.holderReap(ctx.now); } catch { hr = null; }
      if (hr === null) stallFacts.push('고아 holder 수거 점검 실패(모름)');
      else if (hr.unknownJournal || hr.unknownProcs) stallFacts.push(hr.unknownJournal ? 'els 저널 읽기 실패 — 해당 holder 보존(모름, fail-closed)' : '프로세스 표 읽기 실패 — holder 수거 중단(모름, fail-closed)');
      else if (hr.planned.length) {
        const dead = hr.planned.filter(c => hr.killed.includes(c.pid)).length;
        stallFacts.push(`고아 holder 수거 계획 ${hr.planned.length}건 — SIGTERM ${dead} · skip ${hr.skipped.length} · 최근 수거 ${hr.alreadyReaped.length}`);
      }
    }
    // RUN-DOCTOR-BLOCKS-SELF-HEAL: open cell blocks → their healer (kit/block-heal · one fact line per tick)
    if (deps.blockHeal && tickHasTime()) {
      let bh: { readonly line: string; readonly acted: number } | null = null;
      try { bh = deps.blockHeal(ctx.now); } catch { bh = null; }
      stallFacts.push(bh ? bh.line : '막힌 칸 자가 치유 읽기 실패(모름)');
    }
    // A stopped RUN-DOCTOR tick is opened by the independent watchdog (watchRunDoctor → SUP), never by this tick.
    const extra = [...questionCards, ...loopStallCards.filter(c => c.key !== 'loop-stalled:run-doctor')];
    const loopChoices = loopChoicesOf(loops, cases, ctx.now.getTime());
    if (loopChoices.length > 0) {
      const hasStalledDemand = elanFacet ? (elanFacet.demand > 0 || (elanFacet.kpi?.value ?? 0) > 0) : false;
      if (elanFacet && hasStalledDemand) {
        elanFacet = { ...elanFacet, choices: [...elanFacet.choices, ...loopChoices] };
      } else {
        const unresolvedCount = cases.filter(c => c.state !== 'resolved').length || loops.size;
        elanFacet = {
          demand: obs.kpi ?? 0,
          demandLine: loopFactLine(lastLoopScan, ctx.now.getTime(), unresolvedCount),
          choices: [...(elanFacet?.choices ?? []), ...loopChoices],
          kpi: { name: 're_success_ratio', dir: 'at_least', target: pn('re_success_ratio_min'), value: obs.kpi },
        };
      }
    }
    const out: ElanObservation = { ...obs, subjects: [...obs.subjects, ...stallSubjects, ...boardStallSubjects], facts: [...obs.facts, ...asked, ...stallFacts, ...boardStallFacts, ...coachFacts], ...(extra.length || obs.incidents?.length ? { incidents: [...(obs.incidents ?? []), ...extra] } : {}), ...(elanFacet ? { elan: elanFacet } : {}) };
    mark('board');
    const selection = select(out, ctx);
    plans.set(ctx, selection);
    const epNow = elanPolicy();
    if (epNow) {
      const baseChoices = elanFacet?.choices ?? [];
      const diagExec = selection.executable.filter(p => (doctorDoors.has(p.action) || p.action === 'card-loop-owner' || p.action === 'retry-loop' || p.action === 'diagnose' || p.action === 'retry-other-host' || p.action === 'overlap-notice') && !baseChoices.some(c => c.action === p.action && c.target === p.target));
      const mergedChoices = [...baseChoices, ...diagExec];
      const diagOrgan: PlannedAction[] = [...(elanFacet?.organChoices ?? [])];
      for (const p of diagExec) {
        if ((p.action === 'card-loop-owner' || p.action === 'retry-loop' || p.action === 'retry-other-host') && !diagOrgan.some(c => c.action === p.action && c.target === p.target)) {
          diagOrgan.push(p);
        }
      }
      if (!mergedChoices.some(c => c.action === 'diagnose')) {
        for (const s of out.subjects) {
          if (!s.kind.startsWith('red-') && s.kind !== 'run-fail' && !s.id.startsWith('red:') && !s.id.startsWith('run:')) continue;
          if (!diagOrgan.some(c => c.action === 'diagnose' && c.target === s.id)) {
            diagOrgan.push({ action: 'diagnose', target: s.id, why: `${s.summary} — 진단 카드 기록 (diagnose)` });
          }
          if (diagOrgan.length >= 4) break;
        }
      }
      const reTarget = pn('re_success_ratio_min');
      const reBreached = out.kpi !== null && out.kpi < reTarget;
      const redOrRunCount = out.subjects.filter(s => s.kind.startsWith('red-') || s.kind === 'run-fail' || s.id.startsWith('red:') || s.id.startsWith('run:')).length;
      const reKpi = reBreached ? { name: 're_success_ratio', target: reTarget, dir: 'at_least' as const, value: out.kpi! } : undefined;
      if (elanFacet) {
        const stallQuiet = (elanFacet.demand ?? 0) === 0 && (elanFacet.kpi?.value ?? 0) === 0;
        elanFacet = {
          ...elanFacet,
          ...(stallQuiet && reKpi ? { demand: redOrRunCount, demandLine: `실패/RED 대상 ${redOrRunCount}건 · re_success_ratio ${out.kpi}`, kpi: reKpi } : {}),
          choices: mergedChoices,
          ...(diagOrgan.length ? { organChoices: diagOrgan } : {}),
        };
      } else if (mergedChoices.length || diagOrgan.length || reBreached) {
        elanFacet = {
          demand: redOrRunCount,
          demandLine: `실패/RED 대상 ${redOrRunCount}건 · re_success_ratio ${out.kpi ?? '?'}`,
          ...(reKpi ? { kpi: reKpi } : {}),
          choices: mergedChoices,
          ...(diagOrgan.length ? { organChoices: diagOrgan } : {}),
        };
      }
    }
    const reasons = [...new Set(selection.skipped.map(s => s.reason))].sort();
    const facts = reasons.map(reason => `skipped ${reason}`);
    if (selection.warning) facts.push(selection.warning);
    const awaiting = Object.keys(JSON.parse(ctx.state.marks?.['doctor:open'] ?? '{}')).length;
    if (awaiting) facts.push(`Missions awaiting termination evidence: ${awaiting}`);
    if (!censusComplete) facts.push('Recovery ratio unknown because the worker census is incomplete.');
    mark('selection');
    const withSelection: ElanObservation = { ...out, phaseMs, ...(elanFacet ? { elan: elanFacet } : {}), facts: [...facts, ...out.facts] };
    return epNow ? elanContract(withSelection, ctx) : withSelection;
  };
  /** RUN-DOCTOR-FULL-ELAN — the «엘란 지능 계약» for this tick: every KPI in breach gets an action record or a «missing organ»
   *  record (silence = defect) · an unreadable KPI source is a record, never «?» · the activation proof (build sha) is one
   *  fact line ⊕ one `elanous logs` row per tick. */
  const elanContract = (out: ElanObservation, ctx: BodyCtx): ElanObservation => {
    const ok = (v: number | null, t: number, dir: 'at_most' | 'at_least'): boolean | null => (v === null ? null : dir === 'at_most' ? v <= t : v >= t);
    const k = elanKpis; const stallSrc = 'els federation rows ⊕ hand-stall views';
    const readings = [
      { name: 're_success_ratio', value: out.kpi, ok: ok(out.kpi, pn('re_success_ratio_min'), 'at_least'), source: 'RES evidence PREGATE-RED/GREEN' },
      { name: 'stalled_hands_over_10m', value: elanFacet?.demand ?? null, ok: ok(elanFacet?.demand ?? null, pn('stalled_hands_over_10m_max'), 'at_most'), source: stallSrc },
      { name: 'hands_stalled_min', value: k?.handsStalledMin ?? null, ok: ok(k?.handsStalledMin ?? null, pn('hands_stalled_min_max'), 'at_most'), source: stallSrc },
      { name: 'stall_to_resolve_p50', value: k?.stallToResolveP50 ?? null, ok: ok(k?.stallToResolveP50 ?? null, pn('stall_to_resolve_p50_max'), 'at_most'), source: stallSrc },
      duplicateTabReading(duplicateTabs),
      { name: 'hands_idle_with_work', value: k?.handsIdleWithWork ?? null, ok: ok(k?.handsIdleWithWork ?? null, pn('hands_idle_with_work_max'), 'at_most'), source: stallSrc },
    ];
    // why no organ can act (named by the body): every rung already ran for the waiting hands → the self-check / brain's turn
    const ranOut = [...elanRows.values()].filter(r => !r.ruleStep).map(r => r.seat);
    const stallWhy = ranOut.length ? `규칙 사다리 소진(${ranOut.slice(0, 4).join(',')}) — 기한 카드 대기 · 자기 점검/두뇌 몫` : undefined;
    const organs: Record<string, string> = {
      re_success_ratio: [...new Set(plans.get(ctx)?.skipped.map(s => s.reason))].join('; ') || 'No diagnosis or retry executed this tick',
      ...(stallWhy ? { stalled_hands_over_10m: stallWhy, hands_stalled_min: stallWhy, stall_to_resolve_p50: stallWhy, hands_idle_with_work: stallWhy } : {}),
    };
    accountability.set(ctx, { readings, organs, demand: elanFacet?.demand ?? null, kpi: elanFacet?.kpi?.value ?? null });
    const build = (() => { try { return deps.elan?.build?.() ?? null; } catch { return null; } })();
    // Before execution, only source status and breaches are known; never present a plan as an action.
    const rows = accountKpis(readings, [], ELAN_SERVES, organs);
    return { ...out, facts: [...out.facts, rows.length ? 'KPI accountability pending tick outcome' : accountLine(rows), `엘란 활성 — run-doctor 상주 엘란 build ${build ? build.slice(0, 12) : '모름'}`] };
  };
  // One diagnosis per observed outage. A missing or stale sample cannot close the episode.
  let capsuleOutage: Subject | null = null;
  const observeSync = (ctx: BodyCtx, mark: (phase: string) => void): Observation => {
    const nowMs = ctx.now.getTime();
    let reds: RedGate[] | null = null;
    let greens: Map<number, number> | null = null;
    let runs: FailedRun[] | null = null;
    let diagRows: DiagnosisRow[] = [];
    let retryRows: RetryRow[] = [];
    const readErrors: string[] = [];
    const marks = (ctx.state.marks ??= {});
    const pending = new Set((marks[RED_PENDING] ?? '').split('\n'));
    const scan = makeBudget('tick_budget_sec', startedAt.get(ctx));
    try { diagRows = deps.diagnoses(); } catch (e) { readErrors.push(`diagnoses: ${e instanceof Error ? e.message : String(e)}`); }
    try { retryRows = deps.retries(); } catch (e) { readErrors.push(`retries: ${e instanceof Error ? e.message : String(e)}`); }
    mark('history');
    const runSlice = makeBudget('run_ledger_budget_sec');
    try { if (tickHasTime()) runs = deps.failedRuns(ctx.now, { marks, remainingMs: () => tickTimeoutMs(runSlice.remainingMs()) }); }
    catch (e) { readErrors.push(`failedRuns: ${e instanceof Error ? e.message : String(e)}`); }
    observedRuns.set(ctx.state, new Map((runs ?? []).map(r => [`run:${r.runId}`, r])));
    mark('runLedgers');
    try { if (tickHasTime()) greens = deps.greens(ctx.now); } catch (e) { readErrors.push(`greens: ${e instanceof Error ? e.message : String(e)}`); }
    mark('greenGates');
    try { if (tickHasTime()) reds = deps.redGates(ctx.now, { marks, remainingMs: () => tickTimeoutMs(scan.remainingMs()) }); } catch (e) { readErrors.push(`redGates: ${e instanceof Error ? e.message : String(e)}`); }
    mark('redGates');
    const diagnosed = new Set(diagRows.map(d => d.id));
    const retried = new Set(retryRows.map(r => r.key));
    if (!readErrors.length) history.set(ctx, { diagnosed, retried });
    const subjects: Subject[] = []; const facts: string[] = []; const patterns: { key: string; lesson: string }[] = [];
    if (marks[RUN_PENDING]) facts.push('Run ledger scan deferred to the next tick.');
    if (marks['doctor:missing-head']) facts.push(`Unreadable PR head: ${marks['doctor:missing-head']}`);
    if (readErrors.length) facts.push(`관측·설정 읽기 실패(${readErrors.join('; ').slice(0, 160)})`);
    const deferred = (marks[RED_PENDING] ?? '').split('\n').filter(Boolean);
    if (deferred.length) facts.push(`RED 영수증 ${reds?.length ?? 0}건 읽음 · 시간 예산으로 ${deferred.length}건 이월`);
    observedReds.set(ctx.state, new Map((reds ?? []).map(g => [`red:${g.id}`, g])));
    if (fleetError) facts.push(fleetError);
    if (deps.fleet) facts.push(fleet ? `Fleet goals that failed: ${fleet.settled} · came back ${fleet.recovered} · open ${fleet.open.length}${causeLine(fleet)}` : 'Fleet failures not measured this tick');
    for (const f of fleet?.open ?? []) subjects.push({ id: `goal:${f.goal}`, kind: 'fleet-fail', summary: `${f.goal} @${f.host} → ${f.cause} (${f.way ?? 'a person decides'})`, ageMin: (nowMs - f.at) / 60_000 });
    let kpi: number | null = null;
    if (reds && greens && !deferred.length && !marks['doctor:missing-head']) {
      // Keep the first unresolved RED even after it leaves the receipt window.
      const first = new Map<number, number>(JSON.parse(marks['doctor:open-red'] ?? '[]'));
      for (const g of reds) if (g.pr !== null && (!first.has(g.pr) || first.get(g.pr)! > g.at)) first.set(g.pr, g.at);
      const unresolved = new Map([...first].filter(([pr, at]) => (greens.get(pr) ?? 0) <= at));
      for (const g of reds) if (g.pr !== null && g.at > (greens.get(g.pr) ?? 0))
        unresolved.set(g.pr, Math.min(g.at, unresolved.get(g.pr) ?? g.at));
      marks['doctor:open-red'] = JSON.stringify([...unresolved]);
      const settled = [...first].filter(([, at]) => nowMs - at >= pn('settle_min') * 60_000);
      const recovered = settled.filter(([pr, at]) => (greens.get(pr) ?? 0) > at).length;
      // Red pull requests and failed fleet goals are one number: how often a failure ends in a success.
      const failed = settled.length + (fleet?.settled ?? 0);
      kpi = !censusComplete || (deps.fleet && !fleet) ? null : failed ? Math.round(((recovered + (fleet?.recovered ?? 0)) / failed) * 100) / 100 : 1;
      facts.push(`RED ${reds.length}(PR ${first.size}) · 재성공 ${recovered}/${settled.length} (창 ${pn('window_h')}h · 1h 지난 것)`);
    } else if (!reds || !greens) facts.push(`pregate 증거 읽기 실패(${reds ? '' : 'RED '}${greens ? '' : 'GREEN'}) — 모름`);
    capsuleOutage = null;
    if (deps.pipeline && tickHasTime()) {
      const reading = deps.pipeline(ctx.now);
      const ready = reading?.measures.conductor_queue;
      const capsules = reading?.measures.capsules;
      if (ready == null || capsules == null || ready < 0 || capsules < 0 || !reading?.at) {
        facts.push('캡슐·대기 큐 관측 미정 — 최신 pipeline-check 측정 없음');
      } else {
        facts.push(`대기 큐 ${ready} · 캡슐 ${capsules}`);
        const marks = ctx.state.marks ??= {};
        if (ready > 0 && capsules === 0) {
          const since = marks[CAPSULE_OUTAGE] ??= reading.at;
          const id = `${CAPSULE_OUTAGE}:${since}`;
          capsuleOutage = { id, kind: CAPSULE_OUTAGE, summary: `대기 큐 ${ready} · 캡슐 0 (pipeline-check ${reading.at})` };
          if (!diagnosed.has(id)) subjects.push(capsuleOutage);
        } else {
          delete marks[CAPSULE_OUTAGE];
        }
      }
    }
    // Count new failures and any older receipts that the previous tick deferred.
    const lastTick = ctx.state.lastTickAt ? Date.parse(ctx.state.lastTickAt) : 0;
    for (const g of reds ?? []) {
      const d = diagnoseRed(g);
      const fixed = g.pr !== null && (greens?.get(g.pr) ?? 0) > g.at;
      if (g.at > lastTick || pending.has(g.id)) patterns.push({ key: d.kind === 'infra' ? d.cls : d.cls.replace(/@.*/u, ''), lesson: `${d.cls} 꼴 RED 가 반복된다 — ${d.rx}` });
      if (fixed) continue;
      const ageMin = (nowMs - g.at) / 60_000;
      const tags = [diagnosed.has(`red:${g.id}`) ? '진단함' : '', retried.has(retryKey(g)) ? '재실행함' : ''].filter(Boolean).join('·');
      subjects.push({ id: `red:${g.id}`, kind: `red-${d.kind}`, summary: `#${g.pr ?? '?'} ${g.head.slice(0, 8)} @${g.host} ${g.stage}${g.exit !== null ? ` exit ${g.exit}` : ''} → ${d.cls}${tags ? ` (${tags})` : ''}`, ageMin });
    }
    if (runs) {
      facts.push(`실패 런 ${runs.length} (창 ${pn('window_h')}h)`);
      for (const r of runs) {
        const d = diagnoseRun(r);
        if (Date.parse(r.at) > lastTick) patterns.push({ key: d.cls, lesson: `${d.cls} 런 실패가 반복된다 — ${d.rx}` });
        if (!diagnosed.has(`run:${r.runId}`)) subjects.push({ id: `run:${r.runId}`, kind: 'run-failed', summary: `${r.graphId} → ${d.cls}`, ageMin: (nowMs - Date.parse(r.at)) / 60_000 });
      }
    } else facts.push('런 원장 읽기 실패(모름)');
    // LOOP-EXCEPTION-WATCH: trigger runs in `exception` (retry once · card the owner with the reason)
    loops = new Map(); liveFaults = new Set(); cases = []; lastLoopScan = null;
    if (deps.loops && tickHasTime()) {
      const lf = deps.loops.faults(ctx.now);
      lastLoopScan = lf;
      if (lf?.stormError) facts.push(`Retry storm patrol failed: ${lf.stormError}`);
      for (const s of lf?.storms ?? []) facts.push(`Retry storm ${s.graphId}: ${s.outcome} (memory ${s.memory}, ${s.grade})`);
      railAt = deps.loops.railAt();
      // reconcile: a case per exception · resolved only when the normal state (last fire done) is seen again
      const rec = lf ? reconcileLoopCases(deps.loops, lf, env.card.address, ctx.now) : null;
      cases = rec ? readCases(deps.loops.caseRoot, LOOP_CASE_DOMAIN) : [];
      facts.push(loopFactLine(lf, nowMs, rec ? rec.unresolved : null));
      if (rec?.resolved.length) facts.push(`정상으로 돌아온 루프 사건 ${rec.resolved.length}: ${rec.resolved.slice(0, 3).join(' · ')}`);
      if (rec?.settled.length) facts.push(`은퇴한 루프의 사건 정리 ${rec.settled.length}: ${rec.settled.slice(0, 3).join(' · ')}`);
      for (const f of lf?.faults ?? []) {
        loops.set(loopTarget(f), f); liveFaults.add(loopTarget(f));
        subjects.push({ id: loopTarget(f), kind: 'loop-exception', summary: `${f.graphId} 예외 (창 ${f.window} · 런 ${f.runId ?? '?'} · 노드 ${f.node ?? '?'})${f.tail ? '' : ' · 이유 없음'}`, ageMin: (nowMs - f.at) / 60_000 });
        if (!f.tail && f.at > lastTick) patterns.push({ key: `loop-no-reason:${f.graphId}`, lesson: `${f.graphId} 가 실패 이유 없이 예외로 끝나는 일이 반복된다 — 그 노드가 {"outcome":"fail","why":…} 를 내도록 고친다(관측 결함).` });
      }
      // an open case whose loop is neither exception nor done (a retry still running) past its SLA → escalate too
      // FAILURE-REASON: such a case (an older window of a loop that is still failing) carries the loop's CURRENT failing run · node ·
      // reason — before, it was carded as «런 ? · 실패 노드 ? · no-reason» (#298530 landing-heal 2928분 · 시도 0) while the reason existed
      const current = new Map((lf?.faults ?? []).map(f => [f.graphId, f] as const));
      for (const c of rec?.open ?? []) {
        if (loops.has(c.id) || nowMs - Date.parse(c.detectedAt) <= c.slaMin * 60_000) continue;
        const [graphId, window] = [c.id.replace(/^loop:/u, '').replace(/@.*$/u, ''), c.id.replace(/^[^@]*@/u, '')];
        const cur = current.get(graphId);
        loops.set(c.id, { graphId, owner: c.owner, window, at: Date.parse(c.detectedAt), attempt: cur?.attempt ?? 0, runId: cur?.runId ?? null, error: cur?.error ?? null, node: cur?.node ?? null, tail: cur?.tail ?? '', ...(cur?.supervisor ? { supervisor: cur.supervisor } : {}) });
        subjects.push({ id: c.id, kind: 'loop-exception', summary: `${graphId} 미정상화 사건 SLA ${c.slaMin}분 초과 (${c.state})`, ageMin: (nowMs - Date.parse(c.detectedAt)) / 60_000 });
      }
    }
    // WORKSPACE-BY-NEED ④: one GATE-DESK failure reason repeating is one incident (a diagnosis card with the reason) — not N silent rows.
    if (deps.deskRepeats && tickHasTime()) {
      const reps = deps.deskRepeats(ctx.now);
      if (reps === null) facts.push('GATE-DESK 작업 원장 읽기 실패(모름)');
      else {
        if (reps.length) facts.push(`GATE-DESK 같은 실패 이유 반복 ${reps.length}꼴 (최다 ${reps[0]!.count}회)`);
        for (const r of reps) {
          const id = `desk:${createHash('sha256').update(r.why).digest('hex').slice(0, 12)}`;
          subjects.push({ id, kind: 'desk-repeat', summary: `GATE-DESK ${r.kinds.join('·')} 같은 이유로 ${r.count}회 실패 — ${r.why.slice(0, 160)}`, ageMin: (nowMs - Date.parse(r.lastAt)) / 60_000 });
          if (Date.parse(r.lastAt) > lastTick) patterns.push({ key: id, lesson: `GATE-DESK 작업이 같은 이유로 반복 실패한다 — ${r.why.slice(0, 120)} · 이유의 뿌리(경로·자격·폴더)를 고친다` });
        }
      }
    }
    // ③(b) overlap while implementing: the record's real files vs the earlier in-flight PRs (kit/feature-overlap/hot-record).
    hotAlerts = new Map();
    if (deps.hot && tickHasTime()) {
      try {
        for (const a of doctorAlerts(deps.hot.rows())) {
          hotAlerts.set(`hot:${a.cell}`, a);
          subjects.push({ id: `hot:${a.cell}`, kind: 'hot-overlap', summary: `${a.cell}${a.seat ? ` @${a.seat}` : ''} × ${a.lead ? `#${a.lead}` : a.other} · ${a.files.join(' · ')}` });
        }
        if (hotAlerts.size) facts.push(`핫파일 겹침 ${hotAlerts.size} (겹침 기록)`);
      } catch { facts.push('겹침 기록 읽기 실패(모름)'); }
    }
    // patterns: one per class per tick (the runtime counts ticks, not rows)
    const seen = new Set<string>();
    return { kpi, subjects, facts, ...(deferred.length || marks[RUN_PENDING] || marks['doctor:missing-head'] ? { partial: true as const } : {}), ...(readErrors.length ? { unreadable: readErrors.join('; ').slice(0, 200) } : {}), patterns: patterns.filter(p => (seen.has(p.key) ? false : (seen.add(p.key), true))) };
  };

  const select = (obs: Observation, ctx: BodyCtx) => {
    let readWarn: string | undefined;
    const snapshot = history.get(ctx);
    const diagnosed = snapshot?.diagnosed ?? new Set<string>();
    const retried = snapshot?.retried ?? new Set<string>();
    if (!snapshot) {
      try { for (const row of deps.diagnoses()) diagnosed.add(row.id); } catch (e) { readWarn = `diagnoses read failed: ${String(e).slice(0, 80)}`; }
      try { for (const row of deps.retries()) retried.add(row.key); } catch (e) { readWarn ??= `retries read failed: ${String(e).slice(0, 80)}`; }
    }
    const reds = observedReds.get(ctx.state);
    const registered = (action: string) => Object.hasOwn(actions, action) && ctx.card.rights.actions.includes(action);
    let hosts: readonly string[] | undefined;
    let warning: string | undefined = readWarn;
    const hasOrgan = (candidate: PlannedAction) => {
      if (deps.desk || candidate.action !== 'retry-other-host') return true;
      const gate = reds?.get(candidate.target);
      if (!gate) return false;
      if (!hosts && !warning) {
        try {
          hosts = deps.planningHosts ? deps.planningHosts(ctx.now) : deps.hosts();
        } catch (error) {
          warning = `Warning: execution organ registry unreadable; using the existing retry plan (${String(error)})`;
        }
      }
      return !hosts || hosts.some(host => host !== gate.host);
    };
    const urgent: PlannedAction[] = [];
    const repairs: PlannedAction[] = []; const cards: PlannedAction[] = [];
    const marks: Record<string, string> = ctx.state?.marks ?? {};
    let stallPolicy: HandStallPolicy | null = null;
    try { stallPolicy = deps.handStall?.policy() ?? null; } catch { stallPolicy = null; }
    const restartsHeld: Record<string, string> = {};
    for (const s of obs.subjects) {
      if (s.kind.startsWith('stall-')) {
        const st = stalls.get(s.id);
        // RUN-DOCTOR-FULL-ELAN: an Elan row takes the Elan ladder (host down · stale build · provider error · approval fence)
        const er = st ? elanRows.get(st.seat.toUpperCase()) : undefined; const ep = er ? elanPolicy() : null;
        const step = st && stallPolicy ? (er && ep ? elanRule(er, st, ctx.now.getTime(), stallPolicy, marks, ep) : stallStep(st, ctx.now.getTime(), stallPolicy, marks)) : null;
        const hold = step?.action === 'restart-hand' ? restartHeld(s.id, ctx.now) : null;
        if (hold) { restartsHeld[s.id] = hold; continue; }
        if (step) (er?.elanKind === 'zombie-working' && step.action === 'release-lease' ? urgent : ELAN_REPAIRS.has(step.action) ? repairs : cards).push({ action: step.action, target: s.id, why: step.why });
        continue;
      }
      if (s.kind === 'fleet-fail') continue;   // the repair queue reads the failures themselves
      if (s.kind === 'loop-exception') {
        const f = loops.get(s.id);
        const d = f ? loopDecision(f, cases.find(c => c.id === s.id) ?? null, cases, railAt, ctx.now.getTime()) : 'wait';
        if (d === 'retry') repairs.push({ action: 'retry-loop', target: s.id, why: `${s.summary} — 레일 재기동 창이거나 첫 실패: 레지스트리로 한 번 다시` });
        else if (d === 'card') cards.push({ action: 'card-loop-owner', target: s.id, why: `${s.summary} — 다시 돌려도 실패했거나 정책 밖: 주인(L0)에게 이유와 함께` });
        else if (d === 'done' && f && liveFaults.has(s.id) && cases.find(c => c.id === s.id)?.state === 'escalated') {
          // DEAD-LOOP-DEPUTY: carded and still dead past dead_loop_retry_min → RUN-DOCTOR retries it through the same door
          const dd = deputyDue(cases.filter(c => c.id.startsWith(`loop:${f.graphId}@`)), pn('dead_loop_retry_min'), ctx.now.getTime());
          if (dd.due) repairs.push({ action: 'retry-loop', target: s.id, why: `${DEPUTY_PREFIX}: ${f.graphId} 예외 ${dd.ageMin}분 (dead_loop_retry_min ${pn('dead_loop_retry_min')}) — 카드 뒤에도 죽어 있다: 대리(RUN-DOCTOR)가 레지스트리로 다시` });
        }
        continue;
      }
      if (s.kind === 'hot-overlap') { repairs.push({ action: 'overlap-notice', target: s.id, why: `${s.summary} — 착지 전에 손이 알게` }); continue; }
      if (s.kind === 'red-infra') {
        const g = reds?.get(s.id);
        if (g && !retried.has(retryKey(g)) && (s.ageMin ?? 0) <= pn('retry_max_age_h') * 60) {
          repairs.push({ action: 'retry-other-host', target: s.id, why: `${s.summary} — 기반 RED 는 다른 호스트로 한 번(L5)` });
          // An executable retry writes its own diagnosis card.
        }
      }
      if (!diagnosed.has(s.id)) cards.push({ action: 'diagnose', target: s.id, why: s.summary });
    }
    if (Object.keys(restartsHeld).length) marks['doctor:restart-held'] = JSON.stringify(restartsHeld);
    else delete marks['doctor:restart-held'];
    const retry = executableActions([...urgent, ...repairs], hasOrgan, registered);
    const retryTargets = new Set(retry.executable.filter(p => p.action === 'retry-other-host').map(p => p.target));
    const rest = executableActions(cards.filter(p => p.action !== 'diagnose' || !retryTargets.has(p.target)), hasOrgan, registered);
    return {
      executable: queue.select(ctx, obs.subjects, [...retry.executable, ...rest.executable], reds, diagnoseRed, loops, stalls,
        pn('retry_max_age_h') * 3_600_000, cases, target => relaunch(target, ctx).ok, fleet?.open ?? [], fleet?.open.length ? pn('fleet_ways_max') : 0),
      skipped: [...retry.skipped, ...rest.skipped],
      canSubstitute: (action: string, target: string) => registered(action) && hasOrgan({ action, target, why: '' }),
      warning,
    };
  };

  /** Write the receipt ledger row FIRST (fail-closed: a receipt write failure never marks the wait done or reports ok). */
  const stallDone = (
    ctx: BodyCtx,
    s: HandStall,
    action: Parameters<typeof stallMarkKey>[1],
    r: { ok: boolean; line: string },
    extra: { owner?: string; mailId?: number } = {},
  ): { ok: boolean; line: string } => {
    try {
      deps.handStall?.record({ at: ctx.now.toISOString(), seat: s.seat, kind: s.kind, action, ok: r.ok, line: r.line.slice(0, 200), ...extra });
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      return { ok: false, line: `${r.line} — 영수 쓰기 실패(${msg.slice(0, 120)})` };
    }
    if (r.ok && ctx.state) {
      const marks = (ctx.state.marks ??= {});
      const key = action === 'retarget-hand' && s.kind === 'idle' && s.heldCells?.length && !s.resolvedWait
        ? idleNudgeKey(s, nextIdleNudge(s, marks)) : stallMarkKey(s, action);
      marks[key] = ctx.now.toISOString();
    }
    return r;
  };
  /** RUN-DOCTOR-FULL-ELAN rungs: the ledger row first (fail-closed like stallDone) · then the mark for this wait. */
  /** Why this hand may not be restarted now (a zombie's «working» screen is not a running turn). */
  const restartHeld = (target: string, now: Date): string | null => {
    const st = stalls.get(target);
    const row = st ? elanRows.get(st.seat.toUpperCase()) : undefined;
    return st ? deps.elan?.restartHold?.({ nowMs: now.getTime(), working: st.kind !== 'zombie-working' && row?.kind === 'working', ...(row?.viewerCount && row.viewerCount > 0 ? { personAtMs: now.getTime() } : row?.personKeyAt !== undefined ? { personAtMs: row.personKeyAt } : {}) }) ?? null : null;
  };
  const elanDone = (ctx: BodyCtx, s: HandStall, action: string, r: { ok: boolean; line: string }, owner?: string): { ok: boolean; line: string } => {
    try { deps.handStall?.record({ at: ctx.now.toISOString(), seat: s.seat, kind: s.kind, action, ok: r.ok, line: r.line.slice(0, 200), ...(owner ? { owner } : {}) }); }
    catch (error) { return { ok: false, line: `${r.line} — 영수 쓰기 실패(${(error instanceof Error ? error.message : String(error)).slice(0, 120)})` }; }
    if ((r.ok || s.kind === 'zombie-working') && ctx.state) (ctx.state.marks ??= {})[elanMark(s, action)] = ctx.now.toISOString();
    return r;
  };
  function relaunch(target: string, ctx: BodyCtx): ActionResult {
    const f = loops.get(target);
    if (!f || !deps.loops) return { ok: false, line: `${target}: 방금 관측에서 예외 루프가 아니다` };
    const r = deps.loops.retry(f.graphId, f.window);
    const c = cases.find(x => x.id === target);
    // DEAD-LOOP-DEPUTY: an escalated case does not move back to acting — the deputy's retry is a note (its clock · deadLoopDeputyDue)
    if (r.ok && c?.state === 'escalated') noteCase(deps.loops.caseRoot, LOOP_CASE_DOMAIN, target, { by: env.card.address, why: `${DEPUTY_PREFIX}: dead loop retried through the registry door · failed run ${f.runId ?? '?'} node ${f.node ?? '?'} · ${f.tail ? f.tail.slice(-200) : 'no-reason'}`, ...(f.runId ? { refs: [`run:${f.runId}`] } : {}) }, ctx.now);
    else if (r.ok) moveCase(deps.loops.caseRoot, LOOP_CASE_DOMAIN, target, 'acting', { by: env.card.address, why: `normalize ${(c ? attemptsOf(c) : 0) + 1}: registry retry · failed run ${f.runId ?? '?'} node ${f.node ?? '?'} · ${f.tail ? f.tail.slice(-200) : 'no-reason'}`, ...(f.runId ? { refs: [`run:${f.runId}`] } : {}) }, ctx.now);
    return { ok: r.ok, line: r.line, ref: `loop:${f.graphId}`, ...(r.ok ? { undo: '없음 — 창을 다시 무장해 한 번 돌린 것뿐 · 정상(done)은 다음 관측에서 확인' } : {}) };
  }
  const actions: Record<string, AgentBody['actions'][string]> = {
    'probe-zombie': {
      describe: 'Ask the hand to acknowledge its assignment and check for progress on the next observation.',
      cooldownMin: () => 0,
      async run(target, ctx) {
        const s = stalls.get(target);
        if (!s || s.kind !== 'zombie-working' || !deps.handStall || !deps.continueHand)
          return { ok: false, line: 'No reachable stalled hand to probe.' };
        const r = await deps.continueHand(s.address, deps.handStall.policy().zombie.probeText)
          .catch(error => ({ ok: false, line: String(error) }));
        return elanDone(ctx, s, 'probe-zombie', r);
      },
    },
    'quarantine-zombie': {
      describe: 'Remove a stalled hand from assignment until its quarantine expires.',
      cooldownMin: () => 0,
      run(target, ctx) {
        const s = stalls.get(target);
        if (!s || s.kind !== 'zombie-working' || !deps.handStall)
          return { ok: false, line: 'No stalled hand to quarantine.' };
        const ok = deps.elan?.quarantine?.(s.seat, ctx.now) === true;
        return elanDone(ctx, s, 'quarantine-zombie', { ok, line: ok ? `${s.seat} quarantined` : `${s.seat} quarantine failed` });
      },
    },
    'safe-approve': {
      describe: '승인 창 손: 자리 TUI 의 «[승인 요청]» 우편 명령이 안전(hand-stall.yaml safe_approval · 임시 경로만 지우는 보류)이면 정식 위임 영수(DELEGATED-APPROVAL RUN-DOCTOR · OP 선언 seat-state/OP/delegated-approvers 필요) — 키 입력 없음 · 직전 재확인(결정 영수 없음 · 그 자리 가장 새 요청 · 상태 WAITING_APPROVAL) · 되돌림 없음(승인된 명령은 돈다 — 그래서 안전 목록만)',
      async run(target, ctx): Promise<ActionResult> {
        const s = stalls.get(target);
        if (!s || s.kind !== 'approval' || !s.approval || !deps.handStall) return { ok: false, line: `${target}: 방금 관측에서 승인 요청이 아니다` };
        const v = approvalVerdict(s.approval.command, s.approval.reason, deps.handStall.policy());
        if (!v.ok) { const r = { ok: false, line: `${s.seat} #${s.approval.mailId} 자동 승인 거부 — ${v.why}` }; return stallDone(ctx, s, 'safe-approve', r, { mailId: s.approval.mailId }); }
        const again = await deps.handStall.recheck(s.approval).catch((e: unknown) => ({ ok: false, why: String(e).slice(0, 80) }));
        if (!again.ok) { const r = { ok: false, line: `${s.seat} #${s.approval.mailId} 재확인 실패 — ${again.why} · 영수 안 함` }; return stallDone(ctx, s, 'safe-approve', r, { mailId: s.approval.mailId }); }
        const r = await deps.handStall.approve(s.approval, v.rule);
        const rec = stallDone(ctx, s, 'safe-approve', r, { mailId: s.approval.mailId, owner: 'OP' });
        return { ok: rec.ok, line: `${s.seat} ${rec.line}`, ref: `msg:${s.approval.mailId}`, ...(rec.ok ? { undo: '없음 — 승인된 명령은 이미 돈다(안전 목록만 자동) · 다음 관측에서 승인 창이 닫혔는지 확인' } : {}) };
      },
    },
    'retarget-hand': {
      describe: '판정·착지·pregate·의존 대기(또는 일감 있는 유휴) 손에 한 줄(els 1급 문 federation do · 바쁘면 줄 서기): «주차 확인 → eln work next» — 같은 대기에 한 번 · 되돌림 없음(안내 한 줄)',
      cooldownMin(target) {
        const s = stalls.get(target);
        return s?.kind === 'idle' && s.heldCells?.length && !s.resolvedWait
          ? deps.handStall?.policy().ledgerBound.idleReminderMin : undefined;
      },
      async run(target, ctx): Promise<ActionResult> {
        const s = stalls.get(target);
        if (!s || !deps.handStall || !deps.continueHand) return { ok: false, line: `${target}: 방금 관측에서 멈춘 손이 아니다` };
        if (s.kind === 'approval') return { ok: false, line: `${target}: 승인 창에는 입력하지 않는다` };
        const policy = deps.handStall.policy();
        const text = s.resolvedWait ? s.resolvedWait.unblockText : retargetTextFor(s, policy);
        const r = await deps.continueHand(s.address, text).catch((e: unknown) => ({ ok: false, line: String(e).slice(0, 120) }));
        const rec = stallDone(ctx, s, 'retarget-hand', r);
        return { ok: rec.ok, line: `${s.seat} 대상 바꾸기 — ${rec.line}`, ref: target, ...(rec.ok ? { undo: '없음 — 안내 한 줄' } : {}) };
      },
    },
    'deadline-card': {
      describe: '멈춘 손의 결정 주인(✋ 받는 자리 · block on · 승인 = OP · 무출력 = DSP)에게 기한 카드 한 장(대기당 1회 · 멱등 키) — 기한 넘으면 escalate-stall',
      run(target, ctx): ActionResult {
        const s = stalls.get(target);
        if (!s || !deps.handStall) return { ok: false, line: `${target}: 방금 관측에서 멈춘 손이 아니다` };
        const policy = deps.handStall.policy();
        const to = s.kind === 'idle' && s.heldCells?.length ? 'DSP' : s.owner ?? policy.ladder[s.kind]?.owner ?? policy.escalateTo;
        const body = s.kind === 'idle' && s.heldCells?.length
          ? `[RUN-DOCTOR · 재배정 요청] ${s.seat} 보유 칸 ${s.heldCells.join(', ')} — 3회 깨운 뒤에도 유휴. 현재 writer와 상태를 확인하고 중복 없이 다른 손에 재배정하라.`
          : deadlineCardBody(s, ctx.now.getTime(), policy);
        const id = deps.handStall.post(stallCardKey(s, to), to, body);
        const r = { ok: id !== false, line: id === false ? `${s.seat} → ${to} 기한 카드 우편 실패` : `${s.seat} → ${to} 기한 카드${id === null ? '(이미 보냄)' : ` #${id}`}` };
        const rec = stallDone(ctx, s, 'deadline-card', r, { owner: to });
        return { ...rec, ref: typeof id === 'number' || typeof id === 'string' ? postedMsgRef(id) : target, ...(rec.ok ? { undo: '없음 — 카드 한 장(멱등 키)' } : {}) };
      },
    },
    // ── RUN-DOCTOR-FULL-ELAN rungs (each reuses an existing door · one ledger row · one mark per wait) ──
    'restart-hand': {
      cooldownMin: target => stalls.get(target)?.kind === 'zombie-working' ? 0 : undefined,
      describe: '옛 판(«⟳ 재기동 필요») 손을 같은 세션으로 다시 띄운다 — hand-tab-health 의 문(seat-control migrate → exit+resume → 새 세션+HANDOFF) · 맥락 유지 · 대기당 1회',
      async run(target, ctx): Promise<ActionResult> {
        const s = stalls.get(target);
        if (!s || !deps.elan) return { ok: false, line: `${target}: 방금 관측에서 옛 판 손이 아니다` };
        const elan = deps.elan;
        // the door itself holds: a brain substitute, a readback retry or a voice turn reaches this action without the plan's check
        const hold = restartHeld(target, ctx.now);
        if (hold) return { ok: false, line: `${s.seat} 재기동 보류 — ${hold}` };
        const lease = await withHandActionLease(env.stateRoot, s.seat, ctx.now, () => (
          s.kind === 'zombie-working' && elan.restartZombie ? elan.restartZombie(s.seat, s.address) : elan.restart(s.seat, s.address, ctx.now)
        ).catch((e: unknown) => ({ ok: false, line: String(e).slice(0, 120) })));
        if (!lease.acquired) return { ok: false, line: lease.reason };
        if (lease.value.ok && s.kind !== 'zombie-working') {
          const marks = ctx.state ? (ctx.state.marks ??= {}) : {};
          marks[`elan:migrated:${s.seat.toUpperCase()}`] = String(ctx.now.getTime());
        }
        const rec = elanDone(ctx, s, 'restart-hand', lease.value);
        return { ok: rec.ok, line: `${s.seat} 재기동 — ${rec.line}`, ref: target, ...(rec.ok ? { undo: '없음 — 같은 세션으로 다시 연 것뿐(맥락 유지) · 다음 관측에서 화면 확인' } : {}) };
      },
    },
    'provider-repair': {
      describe: '공급자 오류(«Could not process the request» · 한도) 손: 첫 번째 = 이어가기 한 줄(hand-tab-screen.yaml resume_text) · provider_error_repeat 회 넘게 반복 = 수호자(LLM 공급)에 두뇌 전환 제안 한 장(유료 전환은 대표)',
      cooldownMin: () => 0,   // two stages, each once per wait (marks) — the card cooldown would hold the proposal 30 min behind the resume
      async run(target, ctx): Promise<ActionResult> {
        const s = stalls.get(target); const r0 = s ? elanRows.get(s.seat.toUpperCase()) : undefined;
        if (!s || !r0 || !deps.elan || !deps.handStall) return { ok: false, line: `${target}: 방금 관측에서 공급자 오류 손이 아니다` };
        const marks = ctx.state?.marks ?? {};
        if (marks[elanMark(s, 'provider-repair')] === undefined) {
          const sig = deps.elan.signatures?.() ?? null;
          if (!sig || !deps.continueHand) return elanDone(ctx, s, 'provider-repair', { ok: false, line: `${s.seat} 이어가기 문 없음` });
          const r = await deps.continueHand(s.address, sig.resumeText).catch((e: unknown) => ({ ok: false, line: String(e).slice(0, 120) }));
          return { ...elanDone(ctx, s, 'provider-repair', r), ref: target, undo: '없음 — 이어가기 한 줄' };
        }
        const id = deps.handStall.post(`elan-provider-switch:${s.seat}:${s.sinceMs}`, 'GUARDIAN', `[RUN-DOCTOR · 두뇌 전환 제안] ${s.seat} 공급자 오류 ${r0.providerSeen ?? '?'}회 연속(${r0.screenClass ?? '?'}) — 이어가기로 안 풀림. 이 손의 두뇌를 다른 구독 경로로(/model · llm mix) · 유료 전환은 대표 결정 · 손 주소 ${s.address}`);
        const r = { ok: id !== false, line: id === false ? `${s.seat} → GUARDIAN 전환 제안 실패` : `${s.seat} → GUARDIAN 두뇌 전환 제안${id === null ? '(이미 보냄)' : ` #${id}`}` };
        return { ...elanDone(ctx, s, 'provider-repair:switch', r, 'GUARDIAN'), ref: typeof id === 'number' || typeof id === 'string' ? postedMsgRef(id) : target, undo: '없음 — 제안 한 장' };
      },
    },
    'release-lease': {
      cooldownMin: target => stalls.get(target)?.kind === 'zombie-working' ? 0 : undefined,
      describe: '오류·호스트 다운·무출력 손이 stall_release_after_min 넘게 WIP 를 쥐고 있으면 반납 의식(eln work release · 일은 보관 가지로) → DSP 에 재배정 카드 — 대기당 1회',
      run(target, ctx): ActionResult {
        const s = stalls.get(target); const r0 = s ? elanRows.get(s.seat.toUpperCase()) : undefined;
        const cells = r0?.heldCells ?? s?.heldCells ?? [];
        if (deps.handStall?.reap && s?.seat.startsWith('HAND-')) return { ok: false, line: 'Verified hand harvest required' };
        if (!s || !deps.elan || !deps.handStall || !cells.length) return { ok: false, line: `${target}: 방금 관측에서 WIP 를 쥔 멈춘 손이 아니다` };
        const elan = deps.elan;
        const zombie = s.kind === 'zombie-working';
        const done = cells.map(cell => {
          try {
            const result = zombie && elan.releaseZombie ? elan.releaseZombie(s.seat, cell, ctx.now) : elan.release(s.seat, cell);
            return { cell, ...result };
          } catch (error) { return { cell, ok: false, line: String(error) }; }
        });
        const freed = done.filter(d => d.ok).map(d => d.cell);
        const id = freed.length ? deps.handStall.post(`elan-release:${s.seat}:${s.sinceMs}`, 'DSP', zombie ? `${s.seat} returned ${freed.join(', ')}. Reassign these cells in priority order.` : `[RUN-DOCTOR · 재배정 요청] ${s.seat}(${r0?.elanKind ?? s.kind} ${s.minutes}분 · ${s.why}) 의 칸 ${freed.join(', ')} 을 반납했다 — 다른 손에 배정하라(일은 보관 가지에 있다)`) : false;
        const r = { ok: s.kind === 'zombie-working' ? freed.length === cells.length && id !== false : freed.length > 0, line: `${done.map(d => d.line).join(' · ')}${freed.length ? ` · DSP 카드${id === null ? '(이미 보냄)' : id === false ? ' 실패' : ` #${id}`}` : ''}` };
        if (r.ok && ctx.state?.marks) {
          delete ctx.state.marks[`elan:held:${s.seat.toUpperCase()}`];
          if (s.kind === 'zombie-working') {
            ctx.state.marks[elanMark(s, 'release-lease-succeeded')] = ctx.now.toISOString();
            const prev = JSON.parse(ctx.state.marks['elan:resolve'] ?? JSON.stringify(EMPTY_RESOLVE)) as ResolveState;
            const key = `${s.seat}:${s.kind}:${s.sinceMs}`;
            const { [key]: onset, ...open } = prev.open;
            if (onset !== undefined) ctx.state.marks['elan:resolve'] = JSON.stringify({ open, resolved: [...prev.resolved, { at: ctx.now.getTime(), min: s.minutes }] });
          }
        }
        return { ...elanDone(ctx, s, 'release-lease', r, 'DSP'), ref: target, ...(r.ok ? { undo: `칸 ${freed.join(',')} 의 owner 를 ${s.seat} 로 되돌리기(eln release checklist) · 일은 hand-release 보관 가지` } : {}) };
      },
    },
    'escalate-stall': {
      describe: '기한 카드의 기한을 넘긴 멈춘 손을 사람(escalate_to · OP)에게 한 번 올린다',
      run(target, ctx): ActionResult {
        const s = stalls.get(target);
        if (!s || !deps.handStall) return { ok: false, line: `${target}: 방금 관측에서 멈춘 손이 아니다` };
        const policy = deps.handStall.policy();
        if (s.kind === 'zombie-working') {
          const owner = policy.zombie.owner;
          const id = deps.handStall.post(stallCardKey(s, owner), owner, `${s.seat} remains frozen after automated recovery. Review its recovery records and any remaining assignments.`);
          return elanDone(ctx, s, 'escalate-stall', { ok: id !== false, line: `Recovery escalation for ${s.seat} to ${owner}` }, owner);
        }
        const id = deps.handStall.post(`${stallCardKey(s, policy.escalateTo)}:escalate`, policy.escalateTo, `[RUN-DOCTOR · 멈춘 손 기한 넘김] ${s.seat} ${policy.labels[s.kind]} ${s.minutes}분 · 주인 ${s.owner ?? '?'} 이 기한 안에 풀지 않음 — ${s.why} · 손 주소 ${s.address}`);
        const r = { ok: id !== false, line: id === false ? `${s.seat} → ${policy.escalateTo} 올림 실패` : `${s.seat} → ${policy.escalateTo} 올림${id === null ? '(이미 보냄)' : ` #${id}`}` };
        const rec = stallDone(ctx, s, 'escalate-stall', r, { owner: policy.escalateTo });
        return { ...rec, ref: typeof id === 'number' || typeof id === 'string' ? postedMsgRef(id) : target, ...(rec.ok ? { undo: '없음 — 카드 한 장' } : {}) };
      },
    },
    'retry-loop': {
      describe: '정상화: 예외로 끝난 루프(트리거) 창을 레지스트리로 다시 무장하고 한 번 돌린다(eln loop trigger tick --only) — ① 레일 재기동 창·첫 실패 ② 이유를 잡은 두 번째까지(loop_normalize_attempts) · 정상(done)은 다음 관측에서 확인 · 되돌릴 것 없음(깨움)',
      run(target, ctx): ActionResult {
        return deps.desk ? { ok: false, line: 'Use run-relaunch' } : relaunch(target, ctx);
      },
    },
    'card-loop-owner': {
      describe: '다시 돌려도 예외인 루프(또는 정책 밖 예외)를 그 루프의 주인(L0)에게 카드 한 장으로 — 런 id · 실패 노드 · 출력 끝(없으면 «이유 없음» 이라고 말한다) · 창당 1회',
      run(target, ctx): ActionResult {
        const f = loops.get(target);
        if (!f || !deps.loops) return { ok: false, line: `${target}: 방금 관측에서 예외 루프가 아니다` };
        const c = cases.find(x => x.id === target);
        // DECISION-TIERS-COORDINATOR-OWN (대표 12-02): a loop exception owned by OP (the default trigger owner) is a technical first
        // response (TC) — a trigger a seat owns keeps its owner
        const to = f.owner.toUpperCase() === 'OP' ? routeDecisionLive({ kind: 'loop-exception', from: env.card.address, fallback: f.owner }).to : f.owner;
        // one continuous dead episode = one card: a newer window of a loop whose earlier window is already escalated folds into it
        const sib = escalatedPeer(cases.filter(c => c.id.startsWith(`loop:${f.graphId}@`)), target);
        if (sib) {
          moveCase(deps.loops.caseRoot, LOOP_CASE_DOMAIN, target, 'escalated', { by: env.card.address, why: `folded into ${sib.id} — the same dead loop is already carded to its owner · deputy retries it (dead_loop_retry_min)` }, ctx.now);
          return { ok: true, line: `${f.graphId} 예외 → 이미 올린 사건 ${sib.id} 에 묶음(카드 없음)`, ref: `loop:${f.graphId}`, undo: '없음 — 사건 원장 한 줄' };
        }
        const id = deps.loops.post(loopCardKey(f), to, loopCardBody(f, c ? attemptsOf(c) : 0, ctx.now.getTime(), to), 'request');
        if (id === false) return { ok: false, line: `${target}: ${to} 카드 우편 실패 — 다음 틱에 다시` };
        moveCase(deps.loops.caseRoot, LOOP_CASE_DOMAIN, target, 'escalated', { by: env.card.address, why: `escalated to ${to}${typeof id === 'number' || typeof id === 'string' ? ` #${id}` : ''} — ${c && attemptsOf(c) ? `ladder exhausted (${attemptsOf(c)} normalize)` : 'out of policy or SLA'}${f.tail ? '' : ' · no-reason'}` }, ctx.now);
        const noReason = f.tail ? '' : ' · no-reason(관측 결함: 노드가 실패 이유를 남기지 않음)';
        return { ok: true, line: `${f.graphId} 예외 → ${to} 카드${id === null ? '(이미 보냄)' : ` #${id}`}${noReason}`, ref: id === null ? `loop:${f.graphId}` : postedMsgRef(id), undo: '없음 — 알림 한 장(창당 멱등 키)' };
      },
    },
    'overlap-notice': {
      describe: '구현 중 손의 실제 변경 파일이 먼저 착지할 진행 PR 과 겹치면(겹침 기록 · kit/feature-overlap/hot-record) 그 손에 한 줄 — «등록부는 추가만 · #N 먼저 착지 예정 · 착지 전 origin/main 병합» · 칸×상대 1회(기록에 alert 행) · 되돌림 없음(알림 한 줄)',
      run(target, ctx): ActionResult {
        const a = hotAlerts.get(target);
        if (!a || !deps.hot) return { ok: false, line: `${target}: 방금 관측에서 겹침이 아니다` };
        const id = a.seat ? deps.hot.post(a.seat, a.line) : null;
        deps.hot.append(alertRow(a, ctx.now));
        return { ok: true, line: `${a.cell} → ${a.seat ?? '(손 모름 · 기록만)'}: ${a.line}`, ref: typeof id === 'number' || typeof id === 'string' ? postedMsgRef(id) : target, undo: '없음 — 알림 한 줄(기록의 alert 행으로 1회)' };
      },
    },
    diagnose: {
      describe: '실패 하나(RED pregate · 실패 런)에 진단 카드(분류 · 종류 · 처방)를 내 원장에 쓴다 · 실패 런은 DOCTOR-VISIT 에도 — 되돌림: 카드 행 삭제 표시',
      run(target, ctx): ActionResult {
        try {
          if (deps.diagnoses().some(d => d.id === target)) return { ok: true, line: `${target}: 이미 진단함` };
        } catch (err) {
          return { ok: false, line: `진단 원장 읽기 실패(${target}): ${(err instanceof Error ? err.message : String(err)).slice(0, 120)}` };
        }
        let d: Diagnosis | null = null; let subject = target;
        let runFound: FailedRun | undefined;
        try {
          if (capsuleOutage?.id === target) {
            subject = capsuleOutage.summary;
            d = { cls: 'capsules-zero', kind: 'infra', rx: 'DSP 배정 및 캡슐 실행 원장 확인' };
          } else if (target.startsWith('red:')) {
            const g = observedReds.get(ctx.state)?.get(target);
            if (g) { d = diagnoseRed(g); subject = `#${g.pr ?? '?'} ${g.head.slice(0, 12)} @${g.host} ${g.stage}`; }
          } else if (target.startsWith('run:')) {
            const r = observedRuns.get(ctx.state)?.get(target);
            if (r) { d = diagnoseRun(r); subject = `${r.graphId} ${r.runId}`; runFound = r; }
          } else if (target.startsWith('desk:')) {
            const r = deps.deskRepeats?.(ctx.now)?.find(x => `desk:${createHash('sha256').update(x.why).digest('hex').slice(0, 12)}` === target);
            if (r) { d = deskRepeatDiagnosis(r); subject = `GATE-DESK ${r.kinds.join('·')} ×${r.count}`; }
          }
        } catch (err) {
          return { ok: false, line: `진단 대상 읽기 실패(${target}): ${(err instanceof Error ? err.message : String(err)).slice(0, 120)}` };
        }
        if (!d) return { ok: false, line: `${target}: 다시 읽으니 실패 대상이 없다` };
        try {
          deps.writeDiagnosis({ id: target, at: ctx.now.toISOString(), subject, cls: d.cls, kind: d.kind, rx: d.rx });
          if (runFound) deps.recordRunVisit(runFound, d);
        } catch (err) {
          return { ok: false, line: `진단 카드 쓰기 실패(${target}): ${(err instanceof Error ? err.message : String(err)).slice(0, 120)}` };
        }
        return { ok: true, line: `진단 ${target}: ${d.cls} (${d.kind}) — ${d.rx}`, ref: target, undo: `진단 카드 ${target} 삭제 표시(diagnoses.jsonl {id, removed:true})` };
      },
    },
    'retry-other-host': {
      describe: '기반(infra) RED 한 건을 다른 허용 호스트로 pregate 한 번 재실행한다(PR·head 당 1회 · 같은 head 도는 중이면 안 함 · 진단 카드도 함께) — 되돌림: 새 pid 재확인 뒤 정확 PID 종료',
      run(target, ctx): ActionResult {
        const g = observedReds.get(ctx.state)?.get(target);
        if (!g) return { ok: false, line: `${target}: 다시 읽으니 RED 가 없다` };
        if (diagnoseRed(g).kind !== 'infra') return { ok: false, line: `${target}: 기반 RED 가 아니다 — 재실행은 작성자 몫` };
        const key = retryKey(g);
        if (deps.retries().some(r => r.key === key)) return { ok: false, line: `${target}: 이 head 는 이미 한 번 재실행했다(1회 한도)` };
        if (deps.inflight(g.head.slice(0, 12))) return { ok: false, line: `${target}: 같은 head pregate 가 도는 중 — 기다린다` };
        const host = deps.hosts().find(h => h !== g.host);
        if (!host) return { ok: false, line: `${target}: ${g.host} 말고 허용 호스트가 없다` };
        const d = diagnoseRed(g);
        try {
          if (!deps.diagnoses().some(x => x.id === target))
            deps.writeDiagnosis({ id: target, at: ctx.now.toISOString(), subject: `#${g.pr ?? '?'} ${g.head.slice(0, 12)} @${g.host} ${g.stage}`, cls: d.cls, kind: d.kind, rx: `${d.rx} → ${host} 재실행` });
        } catch (err) {
          return { ok: false, line: `진단 카드 쓰기 실패(${target}): ${(err instanceof Error ? err.message : String(err)).slice(0, 120)}` };
        }
        const r = deps.retry(g, host);
        if (r.ok) deps.recordRetry({ key, at: ctx.now.toISOString(), host, ...(r.pid ? { pid: r.pid } : {}) });
        return { ok: r.ok, line: r.line, ref: target, ...(r.pid ? { undo: `pid ${r.pid} 명령줄 재확인 뒤 정확 PID 종료` } : {}) };
      },
    },
  };
  // Start the repair allowance on the first repair, leaving observation on its own slice.
  const repairBudgets = new WeakMap<BodyCtx['state'], ReturnType<typeof makeBudget>>();
  for (const id of [...ELAN_REPAIRS, 'retry-loop', 'retry-other-host', 'overlap-notice']) {
    const action = actions[id];
    if (!action) continue;
    actions[id] = { ...action, run(target, ctx) {
      let repair = repairBudgets.get(ctx.state);
      if (!repair) {
        repair = makeBudget('repair_budget_sec');
        repairBudgets.set(ctx.state, repair);
      }
      if (!repair.hasTime() || !tickHasTime()) return { ok: false, deferred: true, line: `${target}: repair budget exhausted` };
      return withTickBudget(repair, () => action.run(target, ctx));
    } };
  }
  for (const action of doctorDoors) actions[action] = {
    describe: 'Execute an observed repair under RUN-DOCTOR authority',
    cooldownMin: () => 0,
    run: (target, ctx) => queue.run(action, target, ctx),
  };
  return { observe, actions, slotLimitedActions: doctorDoors,
    plan: (obs, ctx) => (plans.get(ctx) ?? select(obs, ctx)).executable,
    canSubstitute: (action, target, ctx) => plans.get(ctx)?.canSubstitute(action, target) ?? true,
    planHandoff(ctx) {
      const selection = plans.get(ctx);
      if (!selection || selection.executable.length || !selection.skipped.length) return null;
      const ids = [...new Set(selection.skipped.map(s => s.candidate.action))].sort();
      const reasons = ids.map(id => `no organ: ${id}`).join('; ');
      return {
        key: `missing-organs:${ids.join('+')}`,
        detail: `[${ctx.card.address}] No planned action can run (${reasons}). Restore an execution organ.`,
      };
    },
    async onTickEnd(ctx, acted) {
    if (ctx.level === 'live' && deps.sweepInbox) try { await deps.sweepInbox(); } catch (error) { console.error('failure inbox sweep waits for the next tick', error); }
    const snapshot = accountability.get(ctx);
    if (!snapshot) return;
    accountability.delete(ctx);
    const rows = accountKpis(snapshot.readings, acted, ELAN_SERVES, snapshot.organs);
    const at = ctx.now.toISOString();
    for (const r of rows) { try { deps.elan?.account?.({ at, ...r }); } catch { /* observation only */ } }
    const build = (() => { try { return deps.elan?.build?.() ?? null; } catch { return null; } })();
    const selection = plans.get(ctx);
    if (deps.elan) try { (require('../../debug/log.js') as typeof import('../../debug/log.js')).debug.log('loop', 'run-doctor-elan', { build, demand: snapshot.demand, kpi: snapshot.kpi, skipped: [...new Set(selection?.skipped.map(s => s.reason))], warning: selection?.warning, contract: rows.map(r => `${r.kpi}:${r.verdict}`) }); } catch { /* observation only */ }
  } };
}
