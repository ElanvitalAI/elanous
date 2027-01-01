import type { BookkeepingRow } from '../kit/judge-queue/bookkeeping.js';
import { contractHash } from '../kit/cell-proof/index.js';
import { HEAD_WAIT } from '../kit/gate-desk/index.js';
import type { RedWait } from '../kit/gate-desk/red-wait.js';
import { indexSceneRequests } from '../kit/requirement-judge/scene-requests.js';
import { decideJudgeStage, readJudgeStage, recordJudgeStage, finishJudgeStage, type JudgeStageInputs, type JudgeStageDecision } from '../kit/judge-queue/stage-owner.js';
import { compareValue, valueOrder, valueTier, type ValueRow } from '../kit/judge-queue/value-order.js';
import { readLoopThreads } from '../kit/loop-threads/index.js';
import { cardsDir } from './cards.js';
import { decisionShards, type CellGrant } from '../kit/judge-queue/shards.js';
import { judgeCap, judgeRoom } from '../kit/elan-organ/judge-caps.js';
import { loadSelfAuthority } from '../kit/elan-organ/self-breach-act.js';
import { countRefusal, refusalCode, repeatedRefusals, type signOrders } from '../kit/judge-standards/sign-orders.js';
import { budget, createPhaseClock, tickHasTime, tickRead, withTickBudget, TickBudgetExpired, signEndAfterPlanning } from '../kit/tick-clock/index.js';
import { readTickRecord, writeTickRecord } from '../kit/tick-clock/progress.js';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { withFileLockSync } from '../storage/file-lock.js';
import { parse } from 'yaml';
import { isDeepStrictEqual } from 'node:util';
import { notSignedFingerprint } from '../kit/requirement-judge/binding-fingerprint.js';
import { assessContractScenes, bindPlannedScenes, contractEvidence, contractSceneRegistrationKey, contractSecurityClear, contractUnregisteredScenes, type SceneWorlds } from '../kit/requirement-judge/contract-evidence.js';
import { sceneReadCache } from '../kit/principles-lint/core-edge-proof.js';
import { contractFromDocument, settledFromContract, settlementGaps, type GoalContract } from '../kit/goal-contract/index.js';
import { proofKey, proofRows, sceneRef, type SettlementEvidence } from '../kit/goal-contract/settled.js';
import { missingCheck, reviewSceneRows, ROW_NOT_SEEN, type SceneRowReviewOptions } from '../kit/requirement-judge/scene-row-review.js';
import { aboutTypes, typeEvidence } from '../release-loop/gone-types.js';
import { mainTypesLog } from '../land-graph/train/main-types.js';
import { undoRowRound } from '../kit/requirement-judge/undo-row-review.js';
import { mainRunRound } from '../kit/requirement-judge/main-run-record.js';
import { recordedTest } from '../release-loop/fault-gone.js';
import { leaveAtCell, cellProofRound, promiseScenes, type ProofState } from '../kit/cell-proof/index.js';
import { sensitivityRound, sensitivityNote } from '../kit/cell-proof/sensitivity-round.js';
import { lend, orderBehind, readLoans, settleBehind, settleLoans, type Loans, type Settled } from '../kit/cell-proof/unmeasured.js';
import { readMainRedList, type MainRedList } from '../kit/cell-proof/main-red-list.js';
import { readUncalled, type Uncalled } from '../kit/cell-proof/uncalled-list.js';
import { undoStoreRoot } from '../kit/undo-records/store.js';
import { directorReadProof } from '../kit/requirement-judge/edge-ruling.js';
import { ordinaryPromise } from '../kit/requirement-judge/ordinary-promise.js';
import { recordEligible } from '../kit/requirement-judge/record-eligibility.js';
import type { SceneOnMain } from '../kit/requirement-judge/scene-on-main.js';
import { firstRoundNote } from '../kit/requirement-judge/first-round.js';
import { markedEdgeCell, markedEdgesOf, ordinaryCell, reviewHolds } from '../kit/requirement-judge/marked-edge.js';
import { SIM_E4_PREFIX } from '../kit/requirement-judge/sim-evidence-receipts.js';
import { afterRun, endOf, filesStand, parseEnding, PASSED, SAID_PER_ROUND, waitsForChange, type Reads } from '../kit/cell-proof/same-ending.js';
import { sceneModule, sceneTools } from '../kit/requirement-judge/sim-evidence-scenes.js';
import { parseSimWorldExpectTable } from '../ux-sim/sim-world/expect.js';
import { gitAt } from '../git-fs/smart-run.js';
import { appendRefusalCache, baselineFingerprint, changedParts, emptyRefusalCacheStats, greenCame, readRefusalCache, refusalDecision, refusalKey, refusalRank, refusalUnsure, scenesByPr, type GreenCameFrom, type RefusalCacheRow, type RefusalCacheStats, type RefusalDecision, type RefusalKey } from '../kit/judge-refusal-cache/index.js';
// 판정 집사 (judge-butler) — body (L1 · LLM 0). First instance of the loop-agent v2 skeleton (내부 문서 `LOOP-AGENT`):
//   observe → goal (judge vs done-when / KPI) → act → verify → evidence → report  ⊕ escalate ⊕ voice (judgment only).
//
// S: rail 73 · 00:44 `eln fed snapshot --anomalies` — «TC HOLD freezes 16 hands» · «OP HOLD freezes 5 hands» · «judge queue 50 ·
//    median wait 47m» · greens ≈ 0/h while lands ran 6–10/h. Landed cells with same-head receipts sat unsigned.
// C: nobody owned «landed + receipt → green»; HOLDs had no scope or expiry; judge-domain ✋ waited on a human judge.
// Q: what deterministic body closes greens from evidence, unfreezes hands and answers judge ✋ within 10 min — and never signs
//    without done-when or on a security-4 path?
// A: `planTick(view)` (pure) turns one observation into closed L1 actions; `runTick(ports)` executes them through ports (the
//    checklist green path as JUDGE-BUTLER with decidedBy/supervisedBy, the HOLD ledger, msg outcomes) and verifies each.
//    The fed-org sim (seeds 1–5, src/judge-butler/judge-butler-sim.test.ts) and the live CLI drive the SAME planner/executor.
//
// 세 얼굴: 관측 = cases.jsonl (every decision with evidence refs) ⊕ fed-state green facts (decidedBy · doneBy · supervisedBy) ⊕
// `eln loop butler status` · 판단 근거 = judgeCell() (done-when) ⊕ hold-ledger covers/frozenBy ⊕ the goal card KPI ·
// 수복과 인계 = a failed verify / security-4 / judgment it cannot make → one card to JUD (L0); 30-min digest to OP.
import type { BoardJudgmentInput, CriterionDecomposition, SplitJudgment } from '../kit/requirement-judge/index.js';
import { liveProofState, hasFailedLiveProof, verifiedLiveProofLines, type LiveProofState, type LiveProofWait } from '../kit/requirement-judge/live-proof.js';
import { evidenceGrade, signatureGrade } from '../kit/requirement-judge/evidence-grade.js';
import { parseProvenanceEvidenceLine } from '../provenance/provenance.js';
import { buildLiveDebtChecklistInput } from '../release-loop/sim-forward-hole.js';
import type { ChecklistAddInput } from '../release-loop/checklist.js';
import { asksRedBefore } from '../kit/goal-contract/red-before.js';
import { copiedRowCell, copiedRowIds, copiedRows, copiedRowsOf, copiedRowsWhy, CopiedRowsRefused } from '../kit/goal-contract/copied-rows.js';
import { assessCriterionForSign, checkGoalFloorAgainstDiff, loadJudgingSignPolicy, hasGoalFloor, type GoalFloor, type PrDiffFloorInput } from '../kit/requirement-judge/sign-decision.js';
import { simWorldScenes as registeredWorldScenes } from '../kit/requirement-judge/sim-evidence-scenes.js';
import { extractGoalFloor } from '../self-implement/goal-elaborate.js';
import { requiredSimRuns } from '../kit/requirement-judge/sim-link.js';
import { assessSimEvidence, deviceWorldRegistered, currentSimE4Receipts, loadSimEvidencePolicy, mainBaselineHead, type MainRedScene, type SceneSourceAt, type SimCarry, type SimSummaryIn } from '../kit/requirement-judge/sim-evidence.js';
import { remeasureToken, selfRunKey } from '../kit/requirement-judge/sim-run.js';
import { boundPrs } from '../land-graph/pr-binding.js';
import { mainReceiptAsk } from '../land-graph/main-receipt-ask.js';
import type { ExpireRow, Hold, HoldBlock } from '../hold-ledger/hold-ledger.js';
import { frozenBy, holdsCovering, namedByHold } from '../hold-ledger/hold-ledger.js';
import { postLandReviewAsks, supplyPostLandReviews, type PostLandReviewPort } from '../kit/review-loop/postland-supply.js';
import { GREEN_RULES, isE4Cell, judgeCell, RULES_VERSION, signWithoutE4, simEvidenceLine, type CellIn, type PrFacts, type Verdict } from './done-when.js';
import { cellReviewScope } from '../kit/requirement-judge/cell-review-scope.js';
import { judgeCellReview, cellReviewHistory } from '../kit/requirement-judge/contract-review.js';
import { scenePath } from '../kit/jud-loop-e4/scene-missing.js';
import { evidenceCommandOf, evidenceCommandResolution, evidenceFallbackNote, type ChecklistItem } from '../release-loop/checklist.js';
import { evidencePrRefs } from '../release-loop/green-triage.js';
import { pv } from '../loop-agent/policy-context.js';
import { recoveryCovers, type RecoveryHold } from '../kit/op-phase/index.js';
import { runPostSignSteps, type PostSignRun } from '../kit/judge-round/post-sign.js';
import { emptyQueueLedger, loadJudgeQueuePolicy, planJudgeQueue, queueReasonFor, wakeBody, type QueueIn, type QueueKpi, type QueueRow, type QueueReason } from '../kit/judge-queue/index.js';
export { namedByHold } from '../hold-ledger/hold-ledger.js';
import { BUTLER_SEAT, BUTLER_SUPERVISOR, type ButlerLevel, type ButlerMemory, type ButlerState, type Case } from './memory.js';
import { cardBody, decideStanding, disputeOf, loadJudgeStandards, strictRefusal, type EvidenceStandard, type JudgeStandardsPolicy, type StandardCase } from '../kit/judge-standards/index.js';
import { restrictionsFor, type Restriction, type RestrictionSnapshot } from '../kit/restriction-policy/restrictions.js';
import { isRestrictionActive } from '../kit/restriction-policy/restriction-policy.js';
import { doorFingerprint, doorHolds, doorReasonOf, pruneDoor, resolveFactsWithDoorPrecheck, type DoorReason } from '../kit/judge-door/index.js';
import { resolveJudgeRefusalOwner, type WriterPick, type WriterRules } from '../kit/writer-seat/index.js';
import { askedAbout } from '../kit/fleet-conductor/split-harvest.js';
import { liveWriterRules } from '../kit/writer-seat/live.js';
import { adoptionCellGate, loadGraphAdoptionPolicy, type AdoptionObserved, type GraphAdoptionPolicy } from '../kit/ops-work/adoption.js';

/** GRAPH-ADOPTION-CHOKEPOINT: the conversion-cell door policy (graphs/policies/graph-adoption.yaml · its ratchet test keeps it parseable). */
const adoptionPolicy: GraphAdoptionPolicy | null = (() => { try { return loadGraphAdoptionPolicy(); } catch { return null; } })();

/** JUD-LOOP-STANDARDS: the policy row the butler's veto HOLDs are added under (hold-ledger `policy`). */
/** The read order asks for 20 s at most (FACTS_ORDER_MS); opening the cache comes before it. */
const FACTS_OWED_MS = 45_000; // not-policy: the 20 s of the order and as much again for opening the cache
/** The asks for landed pull requests without a review: at most `postland_review.per_tick` ledger rows (12-31: 150 landed PRs were never asked for). */
const REVIEWS_OWED_MS = 20_000; // not-policy: a read of the review ledger (0.4 s at HQ) and one row per ask

export const VETO_POLICY_ROW = 'graphs/policies/judge-standards.yaml#veto';
/** JUD-LOOP-STANDARDS: the L0 when the standards file is unreadable — the federation HQ (never a judge tab). */
const L0_UNREADABLE = 'OP';

export const HOLD_FREEZE_HANDS = 3;
export const PROPOSAL_GRACE_MS = 30 * 60_000;
export const HAND_SLA_MS = 10 * 60_000;
export const RESCAN_AFTER_MS = 30 * 60_000;
/** BUTLER-E4-AUTORUN: ≤3 evidence runs per tick (serial) · the same cell at most once an hour. */
export const E4_RUNS_PER_TICK = 3;
export const E4_RETRY_MS = 60 * 60_000;
export const DIGEST_EVERY_MS = 30 * 60_000;
export const ANSWER_DEADLINE_MS = 2 * 60 * 60_000;
/** Receivers whose ✋ are the judge domain (the butler answers first; JUD stays L0). */
export const JUDGE_DOMAIN = new Set(['JUD', BUTLER_SEAT]);
/** NO-AUTO-PAPER-CELLS (대표 11-29 17:0x · 0.4.1: 93 «<cell>-E4» cells of 216): a green signed without its E4 line carries this
 *  one line instead of a new cell — the butler runs the evidence command itself on a later tick and the run's E4 line lands on
 *  the same cell (`release checklist evidence run <cell>`). */
const E4_WAIT_MARK = 'E4 대기';
const e4WaitLine = (why: string): string => `${E4_WAIT_MARK} — ${why} · 판정 집사가 E4 를 스스로 돌려 이 칸에 붙인다(새 칸 없음)`;
const hasE4Wait = (c: CellIn): boolean => (c.evidence ?? '').split(/\r?\n|⏎/u).some(l => l.trim().startsWith(`${E4_WAIT_MARK} — `));

export interface HandIn {
  readonly id: number; readonly rootId: number; readonly sender: string; readonly receiver: string; readonly blockedSeat: string;
  readonly cell: string; readonly reason: string; readonly refs: readonly string[]; readonly createdAtMs: number; readonly body: string;
}
/** Restriction conflicts from other domains reach the judge, except its own forwards and OP-owned hands. */
export const inJudgeDomain = (h: HandIn): boolean => {
  const conflict = /제한\s*충돌|restriction[\s-]+conflict/iu.test(`${h.reason} ${h.body}`);
  return h.sender.toUpperCase() !== BUTLER_SEAT && !(h.receiver.toUpperCase() === 'OP' && conflict) &&
    (JUDGE_DOMAIN.has(h.receiver.toUpperCase()) || h.refs.some(r => r.startsWith('hold:')) || conflict);
};

type JudgeEvidenceCell = CellIn & Pick<ChecklistItem, 'doneProof'>;

/** Count only verified runs with real provenance towards the boundary's required run count. */
function gradeableLiveLines(cell: JudgeEvidenceCell, state: LiveProofState): Set<string> {
  if (state.state === 'wait' && state.wait === 'live-unknown') return new Set();
  const verified = verifiedLiveProofLines(cell), lines = (cell.evidence ?? '').split(/\r?\n/u), real: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (!verified.has(lines[i]!)) continue;
    const p = parseProvenanceEvidenceLine(lines[i + 1] ?? '');
    if (p?.source === 'real' && p.universe !== 'sim' && p.clock !== 'sim') real.push(lines[i]!, lines[i + 1]!);
  }
  const tagged = liveProofState({ ...cell, evidence: real.join('\n') });
  if (tagged.state === 'wait' && tagged.wait === 'live-unknown') return new Set();
  const open = new Set(tagged.state === 'wait' ? tagged.kinds : []);
  return new Set([...verified].filter(line => {
    const kind = /^실제 증명 (\S+)/u.exec(line)?.[1];
    return !!kind && !open.has(kind);
  }));
}

export interface ButlerView {
  readonly now: Date;
  readonly version: string | null;
  readonly cells: readonly JudgeEvidenceCell[];
  readonly prFacts: ReadonlyMap<number, PrFacts>;
  readonly holds: readonly Hold[];
  /** Captured once at observation time; null means policy could not be read. */
  readonly restrictionSnapshot?: RestrictionSnapshot | null;
  readonly blocks: readonly HoldBlock[];
  readonly hands: readonly HandIn[];
  /** TARGET-VERSION (11-27): false = `version` is not the release in play (published, or not release.graph.version) → act on nothing. */
  readonly actable?: boolean;
  readonly targetWhy?: string;
  /** SIM-RETRY-PER-BUILD: the commit this butler runs from (git HEAD · install.json commit) — the self-run retry window is per
   *  build, so a run that failed on the old build is tried again at once on a new one (11-28 11:44Z: «10:54Z 뒤 대기» after
   *  the rail that carried the fix). Absent = one window per cell (as before). */
  readonly build?: string | null;
  /** One local tracking-ref snapshot and desk observation for the entire round. */
  readonly main?: string | null;
  readonly receiptAskJobs?: readonly { readonly status: string; readonly params: Readonly<Record<string, string>>; readonly submittedAt?: string; readonly result?: { readonly rc: number | null; readonly why?: string } }[];
  readonly mainAskJobs?: readonly { readonly status: string; readonly params: Readonly<Record<string, string>>; readonly submittedAt?: string }[];
  /** OP-PHASE RECOVERY (kit/op-phase recoveryHold): the run doctor's cause in force — its cells / PRs are not signed while it holds
   *  (the owner's fix first · a receipt of a failing cause is not evidence yet). Absent / null = no hold. */
  readonly recovery?: RecoveryHold | null;
  /** JUDGE-TICK-COMPLETE (12-07): epoch ms past which no new sign starts this tick (the tick runner's wall budget minus its tail
   *  reserve, from agent.yaml tick_wall_budget_sec · tick_tail_reserve_sec). The rest is «deferred» and carried to the next tick —
   *  so the tick always reaches its report, state, beat and inbox pass inside the trigger's sub-thread cap. Absent = no deadline. */
  readonly signDeadlineMs?: number | null;
  /** The round before was cut in its body: signing gets this long from the end of planning (kit/tick-clock signEndAfterPlanning). */
  readonly signRecovery?: { readonly windowMs: number; readonly latestMs: number | null };
  readonly workDeadlineMs?: number | null;
  readonly reportDeadlineMs?: number | null;
  /** Withheld from voice and judgment until every merged PR is ready. */
  readonly factsWaiting?: readonly CellIn[];
  readonly landingPrs?: ReadonlySet<number>;
  /** JUDGE-ROUND-ENDS-ITSELF: progress callback supplied by the live runner for post-sign stages. */
  readonly progress?: (step: string, seconds: number, carried: boolean) => void;
}

export type Action =
  | { kind: 'sign'; cell: string; why: string; evidence: readonly string[]; expected: { title: string; status: string; evidence: string }; doneBy: string | null; e4Run?: boolean }
  /** NO-AUTO-PAPER-CELLS: Attach evidence to an unsigned own-E4 cell or a green cell waiting for E4. */
  | { kind: 'e4-attach'; cell: string }
  /** GATE-DESK-PREGATE-LIGHT-KIND: yellow cell whose bound merged PR lacks a same-head receipt → auto-submit pregate-light to the desk. */
  | { kind: 'pregate-light'; cell: string; pr: number; head: string; why: string; regate?: string; landing?: string; onMain?: string; scenes?: readonly string[] }
  | { kind: 'escalate-cell'; cell: string; why: string; key: string }
  | { kind: 'policy-review'; cell: string; why: string; key: string }
  | { kind: 'restriction-expired'; id: string; to: string; scope: string; expires: string; reason: string; key: string; /** Other rows told in the same line. */ more?: readonly { id: string; key: string }[] }
  | { kind: 'withdraw-escalation'; cell: string; key: string; verdict: Verdict }
  | { kind: 'lesson'; cell: string; text: string; fp: string; /** JUD's verdict on a yellow cell: veto at exactly this fp · seen-once key */ verdictKey?: string }
  /** JUDGE-STANDARD-ONE-YAML: JUD's yellow write is stricter than the evidence standard without a policy key → a dispute case
   *  (ONE L0 card ⊕ ONE owner FU request) and the sign that follows in the same plan. */
  | { kind: 'dispute'; cell: string; fp: string; verdictKey: string; from: string; key: string | null; why: 'no-key' | 'not-required' | 'unknown-key'; evidence: string }
  | { kind: 'expire-holds' }
  | { kind: 'propose-narrow'; hold: string; to: string; key: string; body: string }
  | { kind: 'hold-owner-mail'; hold: string; key: string }
  | { kind: 'escalate-hold'; hold: string; key: string; body: string }
  | { kind: 'notify-freed'; hand: string; hold: string; key: string; body: string }
  | { kind: 'answer-hand'; hand: HandIn; text: string; owner: string; deadline: string; refs: readonly string[]; afterSign?: string }
  | { kind: 'escalate-hand'; hand: HandIn; text: string; to?: string }
  | { kind: 'voice-hand'; hand: HandIn; facts: string };

const iso = (ms: number) => new Date(ms).toISOString();
/** Signature evidence is tracked separately from sealed undo records. */
/** A registered, active HOLD that names this cell explicitly (a wildcard HOLD freezes hands' work, it is not a verdict on a cell). */
/** A HOLD or a reservation placed while the round was running: the next round reads it, so nothing is remembered as a refusal. */
class SignStopped extends Error {}
export const fingerprint = (v: Verdict): string => (v.kind === 'sign' ? v.evidence.filter(e => !e.startsWith('E4:')).join(' | ') : '');
/** The signature fingerprint of one cell — an E4 cell's own evidence run IS its evidence (so is a no-PR synthetic sign's · JUDGE-SYNTHETIC-AS-LIVE), so a new run lifts a veto on it. */
export const cellFingerprint = (cell: string, v: Verdict): string =>
  (v.kind === 'sign' && (isE4Cell(cell) || (v.evidence.length > 0 && v.evidence.every(e => e.startsWith('E4:')))) ? v.evidence.join(' | ') : fingerprint(v));
/** The evidence a set-back signature rested on, out of `vetoFp`: the plain fingerprint, or the first half of the tagged pair (with its undo records). */
const vetoedEvidence = (saved: string | undefined): string | undefined => {
  if (!saved?.startsWith('undo:')) return saved;
  try { const [evidence] = JSON.parse(saved.slice('undo:'.length)) as unknown[]; return typeof evidence === 'string' ? evidence : undefined; } catch { return undefined; }
};
/** JUDGE-BUTLER-E4-RESIGN-SCOPE: JUD (A · any JUD* seat but the butler itself) wrote the cell last — an independent verdict. */
export const isIndependentJudge = (by: string | undefined): boolean => { const s = (by ?? '').trim().toUpperCase(); return /^JUD/u.test(s) && s !== BUTLER_SEAT; };

interface ReadyRow { readonly key: string; readonly reason: QueueReason; readonly at: number; readonly runs?: boolean }

/** Each row was read against the scene of the proof, whatever kind of proof the row names. */
function provenEvidence(contract: GoalContract, reviewCoreClear: boolean, securityClear: boolean): SettlementEvidence {
  const rows = proofRows(contract), ids = new Set(rows.map(row => row.id));
  return { passedProofs: new Set(rows.map(row => proofKey(row.proof))), passedCoreRows: ids, passedUniverseRows: ids, passedSceneRows: ids, deviceRegistered: !!contract.sim && deviceWorldRegistered(contract.sim.device), reviewCoreClear, securityClear };
}
type SceneProofOf = (cell: CellIn, facts: ReadonlyMap<number, PrFacts>) => ProofState;
/** Pure: one observation → the closed set of L1 actions (order = execution order). */
export function planTick(view: ButlerView, state: ButlerState, evidenceStd: EvidenceStandard | null = null, opts: { e4Changed?: (cell: CellIn) => boolean; /** its proof ended the same way before and nothing it reads has changed */ e4Same?: (cell: CellIn) => boolean; copied?: (cell: CellIn) => boolean; desk?: boolean; securityReviewLoop?: boolean; readiness?: (cell: CellIn) => QueueReason; undoFingerprint?: (cell: string) => string | undefined; stampedRows?: (cell: CellIn, facts: ReadonlyMap<number, PrFacts>) => boolean | string; sceneProof?: SceneProofOf } = {}): { actions: Action[]; verdicts: Map<string, Verdict>; frozen: Map<string, string>; e4: { candidates: number; noCommand: number; cooldown: number; cap: number; copiedRows: number; same: number; sameCells: string[] }; values: Map<string, ValueRow> } {
  const now = view.now; const nowMs = now.getTime();
  const order = valueOrder();
  const values = new Map<string, ValueRow>();
  for (const c of view.cells) {
    const v = judgeCell(c, view.prFacts, GREEN_RULES, opts.stampedRows, opts.sceneProof);
    const reason = queueReasonFor(v.kind, { vetoed: !!state.reversed[c.id], held: namedByHold(view.holds, c.id, now), refused: false });
    const needsEvidence = v.kind === 'sign' && signWithoutE4(v) && !!evidenceCommandOf(c);
    values.set(c.id, { tier: valueTier(reason === 'signable' ? opts.readiness?.(c) ?? reason : reason, needsEvidence), since: state.judgeQueue?.since[c.id] ?? c.updatedAt });
  }
  // Sort before evidence caps choose their candidates. Equal cells retain prerequisite order.
  view = { ...view, cells: [...view.cells].sort((a, b) => compareValue(values.get(a.id)!, values.get(b.id)!, order)) };
  const actions: Action[] = [];
  const byId = new Map(view.cells.map(c => [c.id.toUpperCase(), c] as const));
  // BUTLER-RESPECT-VETO (rail 81 · 19:18–19:48Z flapping): ANY actor other than the butler that moves a butler-signed cell away
  // from green is a veto (JUD's revert arrived as by «cli»). The cell is not re-signed until its evidence fingerprint (PR@head ·
  // receipt) or its sealed undo records change; one lesson per veto.
  for (const [cell, at] of Object.entries(state.signed)) {
    const c = byId.get(cell.toUpperCase());
    if (!c || state.reversed[cell]) continue;
    const by = (c.updatedBy ?? '').toUpperCase();
    if (c.status !== 'green' && c.status !== 'done' && by !== BUTLER_SEAT)
      actions.push({ kind: 'lesson', cell, fp: cellFingerprint(cell, judgeCell(c, view.prFacts, GREEN_RULES, opts.stampedRows, opts.sceneProof)), text: `${by || '?'} set ${cell} back to ${c.status} after the butler signed it ${at} — a veto: no re-sign until the PR head, receipt, or sealed undo record changes` });
  }
  // JUDGE-BUTLER-E4-RESIGN-SCOPE (CX3-LAND-VERSION-REVERT-E4-E4 · FED-FACT-OP-ACTIONS-E4-E4 · 11-27 09:4x): JUD's latest write on a
  // yellow cell is an independent verdict — the butler never signs over it on the same evidence. Seen once per write
  // (updatedAt); a new PR head / receipt / E4 run after it lifts it, exactly like a revert after sign.
  for (const c of view.cells) {
    if (c.status !== 'yellow' || !isIndependentJudge(c.updatedBy)) continue;
    const verdictKey = `jud-verdict:${c.id}:${c.updatedAt ?? ''}`;
    if (state.sent[verdictKey] || state.reversed[c.id] || actions.some(a => a.kind === 'lesson' && a.cell === c.id)) continue; // a veto already stands — one lesson
    const v = judgeCell(c, view.prFacts, GREEN_RULES, opts.stampedRows, opts.sceneProof);
    if (v.kind !== 'sign') continue; // nothing to sign over — no lesson noise
    // JUDGE-STANDARD-ONE-YAML (judge-standards.yaml evidence_standard.strict_refusal): the standard is met (v = sign · never a
    // security-4 path — that is v.kind 'security', JUD's own) — JUD's refusal stands only with a policy key. Without one (or with a
    // not_required / unknown key) it is a dispute case and the butler signs. Once per evidence fp: JUD writing yellow again on the
    // same fp after the dispute is a veto (state.disputed) — no flapping, L0 decides.
    const fp = cellFingerprint(c.id, v);
    if (evidenceStd && (state.disputed?.[c.id] ?? '') !== fp) {
      const sr = strictRefusal(c.evidence ?? '', evidenceStd);
      if (!sr.stands) {
        actions.push({ kind: 'dispute', cell: c.id, fp, verdictKey, from: (c.updatedBy ?? '').toUpperCase(), key: sr.key, why: sr.why, evidence: c.evidence ?? '' });
        continue;
      }
    }
    actions.push({ kind: 'lesson', cell: c.id, fp: cellFingerprint(c.id, v), verdictKey,
      text: `${(c.updatedBy ?? '').toUpperCase()} judged ${c.id} yellow (latest write ${c.updatedAt ?? '?'}) — an independent verdict: no butler sign until the PR head, receipt, E4 evidence, or sealed undo record changes` });
  }
  // ① greens: every yellow cell, judged against done-when
  const verdicts = new Map<string, Verdict>();
  // SIX-WAY-TRIAGE: a pull request that brought a part of a cell leaves the other lines as cells «<cell>-REST-…» (split-harvest.ts
  // restCells). The cell is not done while one of them is open, whatever its own pull request proves. A piece that left something open again
  // waits for the question about it; its siblings have conditions of their own (REST-ONCE).
  const pieces = view.cells.filter(c => c.id.includes('-REST-') && c.status !== 'green' && c.status !== 'done').map(c => c.id);
  const asking = new Map(view.cells.filter(c => c.id.endsWith('-REST-WHY') && pieces.includes(c.id)).map(c => [c.id, askedAbout(c)]));
  for (const c of view.cells) {
    if (c.status !== 'yellow') continue;
    const left = pieces.filter(p => p.startsWith(`${c.id}-REST-`) || asking.get(p)?.includes(c.id)), judged = judgeCell(c, view.prFacts, GREEN_RULES, opts.stampedRows, opts.sceneProof);
    const v: Verdict = left.length && judged.kind === 'sign' ? { kind: 'missing', why: `partly done: ${left.slice(0, 4).join(', ')} still open`, missing: left } : judged;
    verdicts.set(c.id, v);
    if (actions.some(a => a.kind === 'lesson' && a.cell === c.id)) continue;
    if (state.reversed[c.id]) {
      const undo = opts.undoFingerprint?.(c.id), before = state.vetoContentFp?.[c.id], signedOn = vetoedEvidence(state.vetoFp?.[c.id]);
      const resealed = !!undo && !!before && undo !== before;
      // A sealed undo baseline must not hide changes to the signing evidence.
      // Receipts and relevant E4 lines can change while PR heads stay put, so
      // compare the complete saved fingerprint rather than only landed heads.
      const newEvidence = signedOn !== undefined && signedOn !== cellFingerprint(c.id, v);
      if (v.kind !== 'sign' || !(resealed || newEvidence)) continue; // veto stands
    }
    if (v.kind === 'sign' && namedByHold(view.holds, c.id, now)) continue; // a registered HOLD naming this cell → not ours to sign
    if (v.kind === 'sign') actions.push({ kind: 'sign', cell: c.id, why: v.why, evidence: v.evidence, expected: { title: c.title ?? '', status: c.status, evidence: c.evidence ?? '' }, doneBy: c.owner ? c.owner.split('/')[0]! : null });
    else if (v.kind === 'security') {
      const key = `security:${c.id}`;
      if (!state.sent[key] || (opts.securityReviewLoop && !v.findings?.length)) {
        actions.push({ kind: 'escalate-cell', cell: c.id, why: v.why, key });
      }
    }
  }
  // E4 opportunistic (GREEN-DEFINITION-ONE): a signable cell without an E4 line with an executable evidence command gets one
  // run before the sign (≤3 per tick · once an hour per cell). Every other signable-without-E4 cell is counted by reason.
  const e4 = { candidates: 0, noCommand: 0, cooldown: 0, cap: 0, copiedRows: 0, same: 0, sameCells: [] as string[] }; // copiedRows: no run is sent, its rows will change or are still to be written (JUDGE-COPIED-ROWS-NOT-SIGNED)
  // GATE-DESK: with the desk these are submissions (cheap · idempotent), not runs in this tick
  const e4Cap = opts.desk ? pv('desk_submit_per_tick', 40) : pv('e4_runs_per_tick', E4_RUNS_PER_TICK);
  for (const a of actions) {
    if (a.kind !== 'sign') continue;
    const v = verdicts.get(a.cell);
    if (!v || !signWithoutE4(v)) continue;
    const c = byId.get(a.cell.toUpperCase());
    if (!c || !evidenceCommandOf(c)) { e4.noCommand++; continue; }
    if (c.noRows || opts.copied?.(c)) { e4.copiedRows++; continue; }
    const at = opts.e4Changed?.(c) ? undefined : state.sent[selfRunKey('e4', a.cell, view.build)];
    if (at && nowMs - Date.parse(at) < pv('e4_retry_min', E4_RETRY_MS / 60_000) * 60_000) { e4.cooldown++; continue; }
    if (opts.e4Same?.(c)) { e4.same++; continue; }
    if (e4.candidates >= e4Cap) { e4.cap++; continue; }
    a.e4Run = true; e4.candidates++;
  }
  // NO-AUTO-PAPER-CELLS: greens signed with «E4 대기» get the same run (same cap · same once-an-hour window) — no «-E4» cell
  for (const c of view.cells) {
    const verdict = verdicts.get(c.id);
    const needsOwnE4 = c.status === 'yellow' && verdict?.kind === 'missing' && verdict.ownE4Required
      && !state.reversed[c.id] && !namedByHold(view.holds, c.id, now)
      && !actions.some(a => a.kind === 'lesson' && a.cell === c.id);
    const waitingGreen = c.status === 'green' && !isE4Cell(c.id) && hasE4Wait(c) && !simEvidenceLine(c);
    if (!needsOwnE4 && !waitingGreen) continue;
    if (!evidenceCommandOf(c)) { e4.noCommand++; continue; }
    if ((c.noRows && c.status === 'yellow') || opts.copied?.(c)) { e4.copiedRows++; continue; }
    const at = opts.e4Changed?.(c) ? undefined : state.sent[selfRunKey('e4', c.id, view.build)];
    if (at && nowMs - Date.parse(at) < pv('e4_retry_min', E4_RETRY_MS / 60_000) * 60_000) { e4.cooldown++; continue; }
    if (opts.e4Same?.(c)) { e4.same++; e4.sameCells.push(c.id); continue; }
    if (e4.candidates >= e4Cap) { e4.cap++; continue; }
    actions.push({ kind: 'e4-attach', cell: c.id }); e4.candidates++;
  }
  // GATE-DESK-PREGATE-LIGHT-KIND: yellow cell whose bound merged PR lacks a same-head receipt → request pregate-light via GATE-DESK
  if (opts.desk) {
    const pregateCap = pv('desk_submit_per_tick', 40);
    // MAIN-RUNS-KEEP-A-SHARE (12-29): the requests at the landed head are planned first and filled the ceiling in every round, so no run on main was
    // planned. They leave as many places as one round asks for before the sign line, and never more than half of the ceiling.
    const headCap = pregateCap - Math.min(pv('receipt_ask_first_max', 5), Math.floor(pregateCap / 2));
    const retryWindowMs = pv('e4_retry_min', E4_RETRY_MS / 60_000) * 60_000;
    const seenPrHead = new Set<string>();
    let pregatePlanned = 0;
    const receiptOnly = (c: JudgeEvidenceCell) => { const v = verdicts.get(c.id); return v?.kind === 'missing' && v.missing.length > 0 && v.missing.every(m => /same-head receipt/.test(m)); };
    for (const c of [...view.cells].sort((a, b) => Number(receiptOnly(b)) - Number(receiptOnly(a)))) {
      if (pregatePlanned >= headCap) break;
      if (c.status !== 'yellow' || state.reversed[c.id] || namedByHold(view.holds, c.id, now)) continue;
      const v = verdicts.get(c.id);
      if (!v || (v.kind !== 'missing' && v.kind !== 'security')) continue;
      const refs = evidencePrRefs(c.evidence ?? '');
      const cited = refs.map(pr => view.prFacts.get(pr)).filter((f): f is PrFacts => !!f && f.merged);
      if (!cited.length) continue;
      const split = boundPrs(c.id, cited.map(f => f.pr), pr => view.prFacts.get(pr)?.binding ?? null, GREEN_RULES.prBinding);
      for (const f of cited) {
        if (pregatePlanned >= headCap) break;
        if (!split.bound.includes(f.pr) || !f.landedHead || ((isE4Cell(c.id) || v.kind === 'security') && !f.receipt?.mergeMainError)) continue;
        const prHead = `${f.pr}:${f.landedHead.slice(0, 12)}`;
        if (seenPrHead.has(prHead)) continue;
        if (f.receipt?.measuredOn !== undefined) continue;
        // JUDGE-LANDED-RED-REMEASURE: a landed head's receipt with a failure was final — nobody measured it again, although the red was
        // often main's own (12-22: 45 PRs · 49 cells). Each such receipt is measured once more, a few times per head at most.
        // LANDED-COMMIT-IS-THE-PROOF: a check that ended at the conflict is asked for once more, now with the landing commit.
        const landing = f.receipt?.mergeMainError ? f.filesLanding : undefined;
        const again = landing ? `landing-${landing.slice(0, 12)}` : undefined;
        // Serialize all receipt work for this PR, including a request on main or another head.
        const allJobs = (view.receiptAskJobs ?? []).filter(j => j.params.pr === String(f.pr));
        if (allJobs.some(j => j.status === 'queued' || j.status === 'running')) continue;
        const jobs = allJobs.filter(j => !!j.params.head && (f.landedHead!.startsWith(j.params.head) || j.params.head.startsWith(f.landedHead!)));
        const landingJobs = jobs.filter(j => again && j.params.landing === landing && (j.params.regate === again || j.params.regate?.startsWith(`${again}-retry-`)));
        const newestLanding = landingJobs.reduce<(typeof landingJobs)[number] | undefined>((a, j) => !a || (j.submittedAt ?? '') >= (a.submittedAt ?? '') ? j : a, undefined);
        const prefix = `remeasure:${prHead}:${again}`;
        const attempts = again ? Object.keys(state.sent).filter(k => k === prefix || k.startsWith(`${prefix}-retry-`)).length : 0;
        const noMeasurement = newestLanding?.status === 'cancelled' || (newestLanding?.status === 'failed' && /infra (?:memory|server)\b/i.test(newestLanding.result?.why ?? ''));
        const regate = f.receipt?.head === f.landedHead && f.receipt.mergeMainError
          ? (again && (!attempts ? again : noMeasurement && attempts <= pv('receipt_remeasure_max', 3) ? `${again}-retry-${attempts}` : undefined))
          : f.receipt?.head === f.landedHead ? remeasureToken(f.receipt, prHead, state.sent, pv('receipt_remeasure_max', 3)) : undefined;
        if (f.receipt?.head === f.landedHead && !regate) continue;
        const newest = jobs.reduce<(typeof jobs)[number] | undefined>((a, j) => !a || (j.submittedAt ?? '') >= (a.submittedAt ?? '') ? j : a, undefined);
        const cancelled = newest?.status === 'cancelled';
        const at = state.sent[selfRunKey('pregate-light', prHead, view.build)];
        if (!cancelled && !noMeasurement && at && nowMs - Date.parse(at) < retryWindowMs) continue;
        seenPrHead.add(prHead);
        actions.push({ kind: 'pregate-light', cell: c.id, pr: f.pr, head: f.landedHead, why: v.why, ...(regate ? { regate } : {}), ...(landing ? { landing } : {}) });
        pregatePlanned++;
      }
    }
    // Main measurements come only after every first/head measurement has had its turn in this round.
    const bindings = new Map<number, JudgeEvidenceCell[]>();
    for (const c of [...view.cells, ...(view.factsWaiting ?? [])]) {
      const cited = evidencePrRefs(c.evidence ?? '').filter(pr => view.prFacts.get(pr)?.merged);
      const bound = boundPrs(c.id, cited, pr => view.prFacts.get(pr)?.binding ?? null, GREEN_RULES.prBinding).bound;
      for (const pr of bound) { const rows = bindings.get(pr) ?? []; rows.push(c); bindings.set(pr, rows); }
    }
    const sentByPr = new Map<number, Record<string, string>>();
    for (const [key, value] of Object.entries(state.sent)) {
      const match = /^(?:remeasure|main-receipt):(\d+):/u.exec(key);
      if (match) { const pr = Number(match[1]), rows = sentByPr.get(pr) ?? {}; rows[key] = value; sentByPr.set(pr, rows); }
    }
    const jobsByPr = new Map<number, NonNullable<ButlerView['mainAskJobs']>[number][]>();
    for (const job of view.mainAskJobs ?? []) {
      const pr = Number(job.params.pr), rows = jobsByPr.get(pr) ?? []; rows.push(job); jobsByPr.set(pr, rows);
    }
    const lessonCells = new Set(actions.flatMap(a => a.kind === 'lesson' ? [a.cell] : []));
    for (const [pr, cells] of bindings) {
      if (pregatePlanned >= pregateCap) break;
      const f = view.prFacts.get(pr);
      if (!f?.landedHead || (f.filesLanding && f.receipt?.mergeMainError) || seenPrHead.has(`${pr}:${f.landedHead.slice(0, 12)}`)) continue; // source: #55185
      if (cells.some(c => state.reversed[c.id] || namedByHold(view.holds, c.id, now) || lessonCells.has(c.id))) continue;
      const c = cells.find(row => row.status === 'yellow' && verdicts.get(row.id)?.kind === 'missing' && !isE4Cell(row.id));
      if (!c) continue;
      const ask = mainReceiptAsk({ fact: f, cells, signingCells: verdicts, main: view.main, sent: sentByPr.get(pr) ?? {}, nowMs, retryMs: retryWindowMs,
        max: pv('main_receipt_ask_max', 3), remeasureMax: pv('receipt_remeasure_max', 3), jobs: jobsByPr.get(pr) ?? [] }); // source: #55185
      if (!ask) continue;
      actions.push({ kind: 'pregate-light', cell: c.id, pr, head: f.landedHead, why: `measured on main ${ask.main.slice(0, 12)}`, onMain: ask.main, scenes: ask.scenes }); // source: #55185
      pregatePlanned++;
    }
  }
  // BUTLER-RESCAN (rail 78): a cell escalated as security-4 is re-judged when the rules changed or the escalation is ≥ 30 min
  // old with the cell still yellow; no longer security-4 → withdraw the escalation (signed now, or what is still missing).
  const rulesChanged = state.rulesVersion !== RULES_VERSION;
  for (const [key, at] of Object.entries(state.sent)) {
    if (!key.startsWith('security:')) continue;
    const cell = key.slice('security:'.length);
    const v = verdicts.get(cell);
    if (!v || v.kind === 'security') continue;
    if (rulesChanged || nowMs - Date.parse(at) >= RESCAN_AFTER_MS) actions.push({ kind: 'withdraw-escalation', cell, key, verdict: v });
  }
  // ② HOLDs: expiry / unlock sweep first, then what still freezes
  actions.push({ kind: 'expire-holds' });
  const live = view.holds.filter(h => h.state === 'active' && Date.parse(h.expiresAt) > nowMs);
  for (const h of live) {
    const key = `hold-owner-mail:${h.id}`;
    if (!h.owner.trim() && !state.sent[key]) actions.push({ kind: 'hold-owner-mail', hold: h.id, key });
  }
  const { frozen } = frozenBy(live, view.blocks, now);
  const frozenNow = new Map<string, string>();
  for (const row of frozen) for (const hand of row.hands) frozenNow.set(hand, row.hold.id);
  for (const row of frozen) {
    if (!row.hold.owner.trim() || row.hands.length < HOLD_FREEZE_HANDS) continue;
    const h = row.hold;
    const key = `propose:${h.id}:${h.narrowed}`;
    const sentAt = state.sent[key];
    if (!sentAt) {
      actions.push({ kind: 'propose-narrow', hold: h.id, to: h.owner, key,
        body: `[판정 집사 · HOLD 좁히기 제안] ${h.id} (${h.cells.join(',')} · ~${h.expiresAt.slice(11, 16)}Z) 이 손 ${row.hands.length}명을 묶고 있다(${row.hands.slice(0, 8).join(',')}${row.hands.length > 8 ? ',…' : ''} · 칸 ${row.cells.slice(0, 8).join(',')}). `
          + `정말 묶어야 할 칸만 남기고 만료를 줄여 달라: eln hold narrow ${h.id} --cells <칸> --expires 30m — 필요 없으면 eln hold lift ${h.id} --reason '…'. 30분 안 변화 없으면 L0(OP)로 올린다. 사유: ${h.reason.slice(0, 80)}` });
    } else if (nowMs - Date.parse(sentAt) >= PROPOSAL_GRACE_MS && !state.sent[`${key}:jud`]) {
      actions.push({ kind: 'escalate-hold', hold: h.id, key: `${key}:jud`,
        body: `[판정 집사 → L0 · HOLD 처분 요청] ${h.id} (주인 ${h.owner} · ${h.cells.join(',')} · ~${h.expiresAt.slice(11, 16)}Z) 좁히기 제안 ${Math.round((nowMs - Date.parse(sentAt)) / 60_000)}분 무응답 · 손 ${row.hands.length}명 묶임. `
          + `L0 결정: eln hold narrow ${h.id} --cells <칸> --expires 30m · 또는 eln hold lift ${h.id} --reason '…'` });
    }
  }
  // hands that were frozen and are no longer covered → tell them once (the HOLD id and why)
  for (const [hand, holdId] of Object.entries(state.frozenLast)) {
    if (frozenNow.has(hand)) continue;
    const h = view.holds.find(x => x.id === holdId);
    const why = !h ? 'gone' : h.state !== 'active' || Date.parse(h.expiresAt) <= nowMs ? (h.closeReason ?? `expired ${h.expiresAt}`) : `narrowed to ${h.cells.join(',')}`;
    actions.push({ kind: 'notify-freed', hand, hold: holdId, key: `freed:${holdId}:${hand}:${h?.narrowed ?? 0}:${h?.state ?? 'gone'}`,
      body: `[판정 집사] ${holdId} 은 이제 네 칸을 묶지 않는다(${why}). 진행해도 된다 — 확인: eln hold ls --cell <칸>` });
  }
  // a registered broadcast (HOLD with sourceMsg) that does not cover a waiting hand's cell → tell that hand once
  const { unregistered } = frozenBy(live, view.blocks, now);
  const latestCell = new Map<string, string>();
  for (const b of [...view.blocks].sort((x, y) => Date.parse(x.at) - Date.parse(y.at))) latestCell.set(b.by.toUpperCase(), b.cell);
  for (const [owner, hands] of unregistered) {
    const reg = live.find(h => h.owner === owner && h.sourceMsg !== undefined);
    if (!reg) continue;
    for (const hand of hands) actions.push({ kind: 'notify-freed', hand, hold: reg.id, key: `freed:${reg.id}:${hand}:${reg.narrowed}:scope`,
      body: `[판정 집사] ${owner} 의 HOLD 는 ${reg.id}(범위 ${reg.cells.join(',')} · 만료 ${reg.expiresAt.slice(11, 16)}Z)로 등록됐고 네 칸 ${latestCell.get(hand) ?? '?'} 은 범위 밖이다. 진행해도 된다.` });
  }
  // ③ judge-domain ✋ — answered or escalated within the SLA, never left
  for (const hand of view.hands) {
    if (!inJudgeDomain(hand)) continue; // never take unrelated hands or our own forwards
    if (/제한\s*충돌|restriction[\s-]+conflict/iu.test(`${hand.reason} ${hand.body}`) && hand.receiver.toUpperCase() !== 'OP') {
      actions.push({ kind: 'escalate-hand', hand, to: 'OP', text: '제한 충돌: 정책과 대표 지시의 충돌을 L0 OP에서 판정해 주세요.' });
      continue;
    }
    const cell = byId.get(hand.cell.toUpperCase());
    const deadline = iso(nowMs + ANSWER_DEADLINE_MS);
    const v = cell ? verdicts.get(cell.id) : undefined;
    if (cell && v?.kind === 'sign' && !state.reversed[cell.id]) {
      // answered only AFTER the sign is confirmed (executor) — a refused/failed sign escalates the ✋ to JUD instead
      actions.push({ kind: 'answer-hand', hand, owner: hand.blockedSeat, deadline, refs: [`cell:${cell.id}`], afterSign: cell.id,
        text: `${cell.id} 는 완료 조건을 채워 판정 집사가 초록으로 서명했다 — ${v.why}` });
      continue;
    }
    if (cell && v?.kind === 'missing') {
      actions.push({ kind: 'answer-hand', hand, owner: hand.blockedSeat, deadline, refs: [`cell:${cell.id}`],
        text: `${cell.id} 는 아직 초록이 아니다 — 빠진 것: ${v.missing.join(' · ')}. 이것을 채우면 다음 틱에 자동 서명한다(재질문 불필요).` });
      continue;
    }
    if (cell && v?.kind === 'security') { // JUD-LOOP-STANDARDS: the standard answers it (veto HOLD · author review) — not a judge tab
      actions.push({ kind: 'answer-hand', hand, owner: cell.owner ? cell.owner.split('/')[0]! : hand.blockedSeat, deadline, refs: [`cell:${cell.id}`],
        text: `${cell.id} ${v.why} — ${v.findings?.length ? '실결함이 고쳐져 리뷰 지적 0 이 되면 판정 집사가 HOLD 를 풀고 서명한다' : `리뷰 PASS/WARN·보안 지적 0 이면 다음 틱에 자동 서명(리뷰: elanous self review ${v.prs?.[0] ?? '<PR>'})`} (judge-standards.yaml)` });
      continue;
    }
    const covering = holdsCovering(live, hand.cell, now);
    if (covering.length) {
      const h = covering[0]!;
      actions.push({ kind: 'answer-hand', hand, owner: h.owner, deadline: h.expiresAt, refs: [`hold:${h.id}`],
        text: `${hand.cell} 는 ${h.id}(주인 ${h.owner} · 범위 ${h.cells.join(',')} · 만료 ${h.expiresAt.slice(0, 16)}Z · 해제 조건 ${h.unlock})에 걸려 있다. 만료되면 판정 집사가 자동으로 걷고 알려 준다 — 그동안 이 칸 밖의 일을 잡아라(eln work next).` });
      continue;
    }
    // judgment needed (no cell fact, no covering HOLD) → voice turn; the executor falls back to JUD when voice is off/over budget
    const facts = [cell ? `cell ${cell.id} status ${cell.status}` : `cell ${hand.cell || '?'} not on the checklist`, `no registered HOLD covers ${hand.cell || '?'}`,
      `active HOLDs: ${live.map(h => `${h.id}(${h.owner}:${h.cells.join(',')})`).join(' ') || 'none'}`].join(' · ');
    actions.push({ kind: 'voice-hand', hand, facts });
  }
  // A restriction is held for OP review, not asserted to override a crown directive.
  // Bind matching and expiry to the same bytes and clock observed for this tick.
  if (view.restrictionSnapshot !== undefined) {
    const snapshot: RestrictionSnapshot | null = view.restrictionSnapshot;
    for (let i = actions.length - 1; i >= 0; i--) {
      const action = actions[i]!;
      if (action.kind !== 'sign') continue;
      const matched: Restriction[] | null = snapshot ? restrictionsFor(snapshot.restrictions, { cell: action.cell, hand: BUTLER_SEAT }, now) : null;
      if (snapshot && (!matched || !matched.length)) continue;
      actions.splice(i, 1);
      const why = snapshot
        ? `policy sha256:${snapshot.version} restrictions:${matched!.map((r: Restriction) => r.id).join(',')} — active restriction blocks signing; crown directive conflict unknown (requires OP review)`
        : 'policy read failed — restriction status unknown';
      const key = `restriction-review:${action.cell}:${snapshot?.version ?? 'read-error'}`;
      if (!state.sent[key] && !actions.some(a => a.kind === 'policy-review' && a.key === key))
        actions.push({ kind: 'policy-review', cell: action.cell, why, key });
    }
    if (snapshot) {
      const keyOf = (r: Restriction): string => `restriction-expired:${r.id}:${r.expires}`;
      const over = snapshot.restrictions.filter(r => !isRestrictionActive(r, nowMs) && !state.sent[keyOf(r)]);
      for (const to of new Set(over.map(r => r.issuer))) {
        const mine = over.filter(r => r.issuer === to), lines = mine.length > 10 ? [mine] : mine.map(r => [r]); // not-policy: more letters than a person reads one by one
        for (const [r, ...more] of lines) actions.push({ kind: 'restriction-expired', id: r!.id, to, scope: r!.scope, expires: r!.expires, reason: r!.reason, key: keyOf(r!),
          ...(more.length ? { more: more.map(x => ({ id: x.id, key: keyOf(x) })) } : {}) });
      }
    }
  }
  return { actions, verdicts, frozen: frozenNow, e4, values };
}

// ── executor ──────────────────────────────────────────────────────────────────────────────────────────────────────────

interface SignParallelPolicy {
  concurrency: number;
  min_concurrency: number;
  max_concurrency: number;
  failure_rate_threshold: number;
  degrade_concurrency: number;
  degrade_on: string[];
}
function loadSignParallelPolicy(): SignParallelPolicy {
  const p = parse(readFileSync(new URL('./sign-parallel-policy.yaml', import.meta.url), 'utf8')) as SignParallelPolicy;
  if (!p || ![p.concurrency, p.min_concurrency, p.max_concurrency, p.degrade_concurrency].every(n => Number.isInteger(n) && n > 0) ||
    p.min_concurrency > p.concurrency || p.concurrency > p.max_concurrency || p.degrade_concurrency > p.concurrency ||
    !(p.failure_rate_threshold > 0 && p.failure_rate_threshold < 1) ||
    !Array.isArray(p.degrade_on) || !p.degrade_on.length || !p.degrade_on.every(reason => typeof reason === 'string' && reason.trim())) {
    throw new Error('Invalid signing concurrency policy');
  }
  return p;
}

export interface ButlerPorts {
  redTestJobs?(): readonly import('../kit/gate-desk/index.js').Job[];
  stageInputs?(): Omit<JudgeStageInputs, 'waitingCells'> & { waitingCells?: number };
  readonly signOrders?: ReturnType<typeof signOrders>;
  readonly memory: ButlerMemory;
  /** JUDGE-REFUSAL-KEY-SCENE-REGISTRY test seam — the scene registry the refusal key and door fingerprint read (absent = the
   *  running build's sim world packs · kit/requirement-judge simWorldScenes). */
  readonly sceneWorlds?: SceneWorlds;
  /** Green through the checklist path as JUDGE-BUTLER (setItemIfSnapshot · attribution). Throws on refusal. */
  sign(cell: string, evidence: string, expected: { title: string; status: string; evidence: string; doneCriterion?: string; contract?: CellIn['contract']; doneProof?: JudgeEvidenceCell['doneProof'] }, attribution: { decidedBy: string; doneBy?: string; supervisedBy: string }, commit: (write: () => void) => void, /** DIRECTOR signed the reading of its scene proof: a shared edge or event is no stop */ proofRead?: boolean): void;
  /** What names this cell at the moment of writing: a HOLD or a reservation placed after the round read its lists (absent = the lists of the round). */
  signStop?(cell: string): string | null;
  /** Re-read one cell (verify node · and the fresh read right before signing). */
  /** GREEN-BY-SCENE-PROOF: DIRECTOR read this proof himself (absent = his row in the decision file). */
  readonly proofReadByPerson?: (cell: string, mark: string) => boolean;
  readCell(cell: string): JudgeEvidenceCell | null;
  /** Register the debt before signing; throws if the row cannot be created or verified. */
  ensureLiveDebt?(input: ChecklistAddInput): void;
  /** The cell of a finding that a signature leaves open: once on all boards together. Throws if it cannot be created or verified. */
  ensureFollowUp?(input: ChecklistAddInput): void;
  /** Snapshot-guarded evidence-only update of an existing green. */
  appendGrade?(cell: JudgeEvidenceCell, line: string): void;
  /** SIGN-WITHOUT-A-NEW-RUN: a cell signed without a new run goes back to yellow with this line · absent = no cell is signed that way. */
  setBack?(cell: string, line: string, version?: string): void;
  /** The status of a cell on another board (a loan outlives the version it was signed on). */
  statusOn?(cell: string, version: string): string | undefined;
  /** Judge-only access to the pinned main and cell review records. */
  readonly cellReviewContext?: { stateRoot: string; repo: string; main: string | null; undoRoot?: () => string };
  /** Bypass the per-tick snapshot when reconciling another writer's reservation. */
  recoverCell?(cell: string): JudgeEvidenceCell | null;
  /** When this cell's contract rows were last written (ms) · null = never since it was added. */
  rowsChangedAt?(cell: string): number | null;
  /** AUTHOR-RESOLVE test seam — the writer rules (absent = the land-steward pack · kit/writer-seat/live). */
  readonly writerRules?: WriterRules;
  /** CELL-WRITER-LEASE-LEDGER — active nexus lease seat for a cell, checked before checklist/owner fallback. */
  readonly leaseOf?: (cellId: string) => string | undefined;
  /** An idle desk permits a bounded inline retry after all cached decisions. */
  retryIdleFacts?(cell: CellIn): ReadonlyMap<number, PrFacts>;
  /** What it returns goes into the tick report as `factsReader`. */
  enqueueFacts?(prs: ReadonlySet<number>): unknown;
  pendingFacts?(pr: number): boolean;
  /** Fresh PR facts (receipt · focused · files/security-4 · Terra) for a cell's cited PRs — read immediately before signing. */
  freshFacts(cell: CellIn, previous?: ReadonlyMap<number, PrFacts>): ReadonlyMap<number, PrFacts>;
  /** Original fleet goal and PR-own diff for this exact cell and PR; null when it is not a fleet goal. */
  goalFloorInput?(cell: string, fact: PrFacts): { goal: string; diff: PrDiffFloorInput } | null;
  /** Read the slow sign-road once for this round before criterion questions open. */
  prepareSignRoad?(cells: readonly CellIn[], facts: ReadonlyMap<number, PrFacts>): void | Promise<void>;
  /** Slow-road timings captured by the live ports (git · gh), merged into waits. */
  signRoadTimings?(): Partial<Record<'git' | 'gh', { count: number; seconds: number }>>;
  goalFloorRefusal?(input: import('../kit/gate-desk/index.js').GoalFloorMissInput): void;
  /** Queue a measurement after an eligible scene row is refused without an undo record. */
  undoMeasurementRefusal?(input: { cell: string; rows: readonly string[] }): boolean;
  /** Semantic classification and evidence judgment. Missing, malformed or failed judgment never authorizes a sign. */
  judgeCriterion?(input: BoardJudgmentInput): Promise<SplitJudgment>;
  decomposeCriterion?(cellId: string, criterion: string): Promise<CriterionDecomposition>;
  /** Observation: «provider/model» the criterion judge calls (JUDGE-NOT-OVERSTRICT · judging.yaml judge_llm), or «unavailable: why». */
  readonly judgeModel?: string;
  /** JUDGE-REJECT-TO-DOOR-GUARD: how long a door block holds an unchanged cell (ms) · absent = the self-run retry window
   *  (e4_retry_min) · 0 = the door is off (every tick judges again — the pre-door behaviour). */
  readonly doorHoldMs?: number;
  expireHolds(by: string, unlockFacts: { merged: ReadonlySet<number>; green: ReadonlySet<string>; stamped?: ReadonlyMap<string, number> }): ExpireRow[];
  /** Idempotent mail by provenance key; returns the mail id (null = already sent or failed). */
  post(key: string, to: string, body: string, kind?: string): number | null;
  /** JUDGE-BUTLER-RIGHTS: the declared rights' ports (record · receipt · mail · eln — src/kit/agent-rights) · absent = the closed six only. */
  readonly rights?: import('../kit/agent-rights/index.js').RightsPorts;
  /** COORDINATOR-RIGHTS-PROFILE: the shared rights profile's ports (agent.yaml rights: { profile } · kit/agent-rights/profile) — absent = the table only. */
  readonly profile?: import('../kit/agent-rights/profile.js').ProfilePorts;
  /** ✋ outcome «resolve» from JUDGE-BUTLER with owner ⊕ deadline (closes the ✋ on the ladder). */
  answerHand(hand: HandIn, text: string, owner: string, deadline: string, refs: readonly string[]): number | null;
  /** Forward the ✋ to JUD (stays a ✋ there). */
  escalateHand(hand: HandIn, to: string, text: string): number | null;
  /** BUTLER-E4-AUTORUN: `eln release checklist evidence run <cell> --version <v>` (timeout inside) — absent = no autorun. */
  runEvidence?(cell: string, version: string, timeoutMs?: number): { rc: number; out: string };
  /** Candidate cells with completed desk jobs, and a snapshot-guarded evidence-only write. */
  readonly simLinks?: { cells(): readonly string[]; line(cell: CellIn, facts: ReadonlyMap<number, PrFacts>): string | null; append(cell: CellIn, line: string): void;
    /** every receipt line backed by a real passing Gate Desk job for this cell's current scope (absent = none verified · fail-closed) */
    lines?(cell: CellIn, facts: ReadonlyMap<number, PrFacts>): readonly string[] };
  /** JUDGE-SIM-RECEIPT: sim world run summaries (<root>/sim-world/<runId>/summary.json) — absent = none. */
  simSummaries?(): readonly SimSummaryIn[];
  /** SUPERVISORS-EXECUTE-NOT-PROPOSE: run one named scene (judging.yaml sim_evidence.request.scene · every seed · both engines ·
   *  runIds bound to <pr>-<head12>) — rc ≠ 0 with the reason when this tree does not contain the head. Absent = mail only. */
  runSimScene?(world: string, scene: string, pr: number, head: string, timeoutMs?: number): { rc: number; out: string };
  /** JUDGE-TICK-BUDGET: the clock the tick budget reads (tests drive it) · absent = Date.now. */
  clockMs?(): number;
  /** GATE-DESK (LOOP-AGENT-V4-FANOUT 2a · 내부 문서 `GATE-INTAKE`): present = the butler is a requester only — its own
   *  evidence runs are SUBMITTED to the desk (fire and forget) and collected next tick; runEvidence / runSimScene are not called. */
  readonly desk?: DeskPort;
  /** SIM-RECEIPT-CARRY: does a receipt of `receiptHead` (12 hex) stand for PR `pr`'s landed `head`? (carryProof · absent = only
   *  same-head receipts bind) */
  simCarries?: SimCarry;
  /** JUDGE-RULE-NO-INJECTED-RESULT r1: a scene module's source at the PR head its receipt is bound to (the injected-KPI check reads
   *  that blob, never the butler's checkout) · absent = the kit's checkout reader (sim-evidence-assessment). A missing reader
   *  used to refuse «no source reader», and that line matches sign_refusal no-scene. */
  simSourceAt?: SceneSourceAt;
  /** What the saved reviews of the pull requests named in a text reported (READER-SEES-THE-WHOLE-SCENE). */
  reviewWords?: (words: string) => string;
  /** JUDGE-MAIN-RED-NOT-BLOCKING: does main commit `main12` NOT carry PR `pr`@`head`? (a main baseline run counts only then) ·
   *  absent = no main baseline is read (a registered xfail still is main red). */
  simMainIndependent?(main12: string, pr: number, head: string): boolean;
  /** SCENE-MEASURED-ON-MAIN: may a scene run at this commit speak for these landings on today's main? */
  /** Does this scene run more than `max` source files of main? null = not known. */
  sceneRunsMoreThan?(main: string, module: string, max: number): boolean | null;
  sceneRunOnMain?(run: { runHead: string; main: string; landings: readonly { readonly pr: number; readonly head: string }[]; world: string; scene: string; module: string }): SceneOnMain;
  /** JUDGE-MAIN-RED-NOT-BLOCKING ③: sim world summaries the PR's comments / body carry verbatim (simSummariesInText) — read only
   *  for a cell whose sim receipt is otherwise missing · absent = none. */
  prSimSummaries?(pr: number): readonly SimSummaryIn[];
  /** GRAPH-ADOPTION-CHOKEPOINT: the newest adoption observation of a graph (graph-adoption.yaml detect.ledger) — absent = none
   *  (a conversion cell then stays unsigned). */
  adoptionObserved?(graphId: string): AdoptionObserved | null;
  /** JUDGE-MAIN-RED-NOT-BLOCKING ②: a scene red on main the same way (main baseline · not a registered xfail) goes to ONE «main
   *  빨강» cell (owner = the seat of the PR that last changed the scene · an existing cell is merged) — returns the cell id, null = not written. */
  /** Puts the cell's real-machine checks on their list · returns what the open ones wait for («needs a real Windows»). Holds nothing. */
  machineRequirements?(cell: CellIn, facts: PrFacts[]): readonly string[] | void;
  openMainRed?(red: MainRedScene, fromCell: string): string | null;
  /** JUD-LOOP-STANDARDS: add the veto HOLD under the policy row (hold-ledger addHold by JUDGE-BUTLER with `policy`) → its id ·
   *  absent = the L0 card says no HOLD door. */
  holdVeto?(input: { owner: string; cells: readonly string[]; reason: string; unlock: string; ttlMs: number; policy: string }): string;
  /** JUD-LOOP-STANDARDS: lift a HOLD this butler added under a policy row (its defect closed) — throws when not allowed. */
  liftPolicyHold?(id: string, reason: string): void;
  /** JUD-KINGDOM-LOOP-TAKEOVER: request a security-only judgment of a landed head from the review loop (the ONE review ledger ·
   *  via judge · scope) → the ledger id, or null (the door failed → the author's review mail) · absent = the author's review mail. */
  requestSecurityReview?(input: { pr: number; head: string; cell: string; scope: string }): string | null;
  /** JUDGE-POSTLAND-REVIEW-SUPPLY: the review ledger's door for the reviews waiting cells never had · absent = none is asked. */
  readonly postLandReviews?: PostLandReviewPort;
  /** Voice for a judgment ✋ — returns the outcome or null (off · over budget · LLM failure) → escalate. */
  voiceHand?(hand: HandIn, facts: string): Promise<{ action: 'resolve'; text: string; owner: string; deadline: string } | { action: 'escalate'; text: string } | null>;
  readonly merged: ReadonlySet<number>;
}

/** The judge butler's view of the gate desk (src/kit/gate-desk) — submit is idempotent by launchKey, collect is per requester. */
export interface DeskJobView {
  readonly key: string;
  readonly kind: string;
  readonly status: string;
  readonly attempt: number;
  readonly params: Readonly<Record<string, string>>;
  readonly host?: string;
  readonly result?: { readonly rc: number | null; readonly why?: string; readonly outTail?: string; readonly receiptPath?: string };
}
type ReceiptAsk = Extract<Action, { kind: 'pregate-light' }>;
export type DeskJobKind = 'e4-evidence' | 'sim-scene' | 'pregate-light';
export interface DeskPort {
  transportScenes?(): readonly DeskJobView[];
  sceneBodies?(): readonly string[] | undefined;
  submit(kind: DeskJobKind, params: Readonly<Record<string, string>>): { key: string; status: string; reused: boolean; requeued: boolean; attempt: number; reason?: string };
  /** Scenes that wait after two reds at the same head, or for a new head. */
  redWaits?(): readonly RedWait[];
  /** One line in the evidence of the cell · false = not written. */
  noteCell?(cell: string, line: string): boolean;
  collect(): readonly DeskJobView[];
}

export interface TickReport {
  readonly signBudget?: ReturnType<typeof judgeCap>;
  readonly undoRecords?: string;
  readonly stageDecision?: JudgeStageDecision;
  readonly shards?: ReturnType<typeof decisionShards>['report'];
  readonly level: ButlerLevel;
  readonly at: string;
  readonly signed: string[];
  /** `carriedMin` = JUDGE-SIGN-BUDGET-REFUSAL-CACHE: not judged this tick — the refusal of this age stands on unchanged inputs. */
  readonly bookkeeping?: readonly BookkeepingRow[];
  /** A-SECOND-RED-WAITS-LONGER: the scenes that wait, the oldest first. */
  readonly redWaits?: readonly RedWait[];
  readonly signRefused: Array<{ cell: string; why: string; carriedMin?: number; wait?: 'review' }>;
  readonly factsMissDeferred?: number;
  /** JUDGE-POSTLAND-REVIEW-SUPPLY: landed PRs of waiting cells with no review ⊕ open judge requests (null = unreadable) ⊕ asked now. */
  readonly postLandReviews?: ReturnType<typeof supplyPostLandReviews>;
  /** BUTLER-SIGN-MERGED-PATCHID: yellow cells with a merged PR that the butler did not sign this tick, with the one-line reason. */
  /** `waitsOn` = the merged PRs whose facts the cell waits for — the judge demand joins it to their queued pr-facts jobs. */
  readonly notSigned: Array<{ cell: string; why: string; waitsOn?: readonly number[] }>;
  /** JUDGE-LIVE-PROOF-DECLARED: synthetic proof passed; the contract's real run is still owed (`live-proof`) or undeclared (`live-unknown`). */
  readonly liveProof?: Array<{ cell: string; wait: LiveProofWait; kinds: readonly string[] }>;
  readonly expired: string[];
  readonly proposed: string[];
  readonly escalated: string[];
  readonly answered: number[];
  readonly freed: string[];
  readonly frozenHands: number;
  readonly planned: number;
  readonly digest: number | null;
  /** E4 runs (opportunistic before a sign ⊕ «E4 대기» greens): tried/ok/fail · greens signed with «E4 대기» · why the rest were not tried. */
  readonly e4: { tried: number; ok: number; fail: number; waiting: number; noCommand: number; cooldown: number; cap: number;
    /** Evidence runs not sent, because the cell still carries a copied row. */ copiedRows?: number; /** Proofs not run again: the last ones ended the same way and nothing they read has changed. */ same?: number };
  /** Set back earlier, judged from the start now, because their rows were written again since. */
  readonly vetoLifted?: string[];
  /** SIGN-WITHOUT-A-NEW-RUN: signatures of the last hours that were measured now, taken back, or not measured in time. */
  readonly withoutARun?: Partial<Settled>;
  /** Door blocks and holds this tick. */
  readonly doorBlocked?: Array<{ cell: string; reason: DoorReason }>;
  readonly doorHeld?: Array<{ cell: string; reason: DoorReason }>;
  /** JUDGE-SIM-INFRA-ERROR-NOT-REFUSAL: planned cells gone from the ledger before judging (no refusal case). */
  readonly gone?: string[];
  /** Own runs deferred by the tick budget and elapsed seconds. */
  readonly partial?: true;
  /** cells the clock left unread this tick: they still wait, and `queue` does not list them */
  readonly queueUnread?: number;
  /** what the body of the round waited for, by kind · only where the caller asked (`measureWaits`). Beside `budget`, whose record stays as it was. */
  readonly waits?: Record<string, { count: number; seconds: number }>;
  /** Counts that survive a wall cut: signed, refused and carried to the next round · only where the caller asked (`measureWaits`). */
  readonly signRound?: { signed: number; refused: number; carried: number };
  /** Cells whose scene had no kept answer: asked, read to the end, still being read when the round ended · absent when none. */
  readonly readings?: { asked: number; finished: number; waiting: number };
  readonly budget?: { phases?: Record<string, number>; limitSec: number; usedSec: number; deferredRuns: number; /** JUDGE-TICK-COMPLETE: signs past view.signDeadlineMs */ deferredSigns?: number; /** recovery round: seconds left for signing when it began */ signLeftSec?: number | null; afterSign?: Pick<PostSignRun, 'timings' | 'carried'> };
  /** JUD-LOOP-SIGN: the judge queue — one lane per judged, unsigned yellow cell (butler · jud · evidence) · green-triage reads it. */
  readonly queue?: QueueRow[];
  /** Reasons that refused at least `sign_refusal.threshold` times in the window: how often, and the last cell · absent when none. */
  readonly repeatedRefusals?: Readonly<Record<string, { count: number; cell: string }>>;
  /** The capsule admission snapshot and command coverage among evidence-run candidates. */
  readonly fleetGoals?: import('../kit/review-loop/fleet.js').Goal[];
  readonly deviceTopics?: string[];
  readonly scaleQueue?: Array<QueueRow & { pr?: number; head?: string; evidenceCommandPresent?: true; scenePath?: string }>;
  readonly capsuleEvidence?: { candidates: number; withCommand: number; blocked: number; landed?: number };
  /** JUD-LOOP-SIGN: queue size per lane ⊕ wait age (judge_queue_median_wait) ⊕ human judge wakes this tick. */
  readonly queueKpi?: QueueKpi;
  readonly woke?: string[];
  /** GATE-DESK: what the tick submitted and collected (it waited on none of it). */
  /** RECEIPTS-ASKED-BEFORE-THE-LINE: test runs of landed pull requests asked for before the sign line, and those left for behind it. */
  readonly receiptAsks?: { asked: number; left: number };
/** SCENES-ASKED-BEFORE-THE-LINE: cells whose scene run was asked for before the sign line, and those still owed one. */
  readonly sceneAsks?: { asked: number; owed: number; /** SCENE-MEASURED-ON-MAIN: runs asked for on today's main */ onMain?: number };
  /** CUT-ROUND-GOES-ON: cells this round had no time to assess; the next one goes on with them. */
  readonly planLeft?: number;
  readonly desk?: { submitted: number; reused: number; collected: number; done: number; failed: number; lost: number; stale: number; resubmitted: number };
  /** JUDGE-SIGN-BUDGET-REFUSAL-CACHE: carried refusals ⊕ why each judged candidate was judged (absent = the cache is off). */
  readonly refusalCache?: RefusalCacheStats;
}

/** JUDGE-SIM-INFRA-ERROR-NOT-REFUSAL: state.sent key of the hosts a scene of PR@head ran on (comma list). */
const simHostKey = (scene: string, pr: string, head: string): string => `sim-host:${scene}:${pr}:${head.slice(0, 12)}`;
/** … and the mark of an infra retry submitted but not yet collected (the card waits for it). */
const simInfraPendingKey = (cell: string, scene: string, head: string): string => `sim-infra-pending:${cell}:${scene}:${head.slice(0, 12)}`;
const kase = (k: Case['kind'], subject: string, why: string, now: Date, refs?: readonly string[], extra?: Record<string, unknown>): Case =>
  ({ at: now.toISOString(), kind: k, subject, why, ...(refs?.length ? { refs } : {}), decidedBy: BUTLER_SEAT, supervisedBy: BUTLER_SUPERVISOR, ...(extra ? { extra } : {}) });

/** Why a judged yellow cell was not signed (null = it is being signed / nothing to say). */
export function notSignedWhy(cell: string, v: Verdict, view: ButlerView, state: ButlerState): string | null {
  if (v.kind === 'missing' || v.kind === 'security') {
    const exhausted = evidencePrRefs(view.cells.find(c => c.id === cell)?.evidence ?? '').some(pr => {
      const f = view.prFacts.get(pr);
      if (!f?.landedHead || !f.filesLanding || !f.receipt?.mergeMainError) return false;
      const prefix = `remeasure:${pr}:${f.landedHead.slice(0, 12)}:landing-${f.filesLanding.slice(0, 12)}`;
      const attempts = Object.keys(state.sent).filter(k => k === prefix || k.startsWith(`${prefix}-retry-`)).length;
      const jobs = (view.receiptAskJobs ?? []).filter(j => j.params.pr === String(pr) && j.params.landing === f.filesLanding && (j.params.regate === prefix.split(':').pop() || j.params.regate?.startsWith(`${prefix.split(':').pop()}-retry-`)));
      const last = jobs.reduce<(typeof jobs)[number] | undefined>((a, j) => !a || (j.submittedAt ?? '') >= (a.submittedAt ?? '') ? j : a, undefined);
      return attempts > pv('receipt_remeasure_max', 3) && (last?.status === 'cancelled' || (last?.status === 'failed' && /infra (?:memory|server)\b/i.test(last.result?.why ?? '')));
    });
    const reason = v.kind === 'missing' ? `missing — ${v.why}` : `security-4 → ${v.findings?.length ? 'veto HOLD' : 'author review'} (judge-standards) — ${v.why}`;
    return `${reason}${exhausted ? ' · landing measurement retries exhausted' : ''}`;
  }
  if (state.reversed[cell]) return `veto stands (set back after the butler signed ${state.signed[cell] ?? '?'} · re-sign only when the PR head, receipt, or sealed undo record changes) — ${v.why}`;
  if (namedByHold(view.holds, cell, view.now)) return `a registered HOLD names this cell — ${v.why}`;
  return null;
}

function enterVersion(state: ButlerState, version: string | null) {
  if (state.version === version) return;
  Object.assign(state, { version, refusalWindows: {}, signed: {}, reversed: {}, signCarry: [], workCarry: [], sceneAskCarry: [], reportCarry: [], queueReadCarry: [], wakeCarry: [], afterSignCarry: [] });
  delete state.simLinkCursor;
  delete state.greenEvidenceCursor;
}

// Apply only this tick's edits. A concurrent commit wins conflicts, including
// deletions. Arrays and individual ledger entries are indivisible values.
function mergeEdits(base: object, local: object, fresh: object, skip?: ReadonlySet<string>) {
  const before = base as Record<string, unknown>;
  const next = local as Record<string, unknown>;
  const target = fresh as Record<string, unknown>;
  for (const key of new Set([...Object.keys(before), ...Object.keys(next)])) {
    if (skip?.has(key) || isDeepStrictEqual(before[key], next[key]) || !isDeepStrictEqual(before[key], target[key])) continue;
    if (Object.hasOwn(next, key)) target[key] = next[key];
    else delete target[key];
  }
}

function tickMemory(mem: ButlerMemory, version: string | null) {
  const state = structuredClone(mem.readState());
  let sourceVersion = state.version;
  enterVersion(state, version);
  let base = structuredClone(state);
  // A suspended live writer must retain exclusion through its synchronous checklist write.
  const locked = (fn: () => void) => withFileLockSync(join(mem.root, 'state.json.lock'), fn,
    { breakDeadHolder: true, staleMs: Infinity });
  function persist(updateSigns?: (fresh: ButlerState) => void) {
    mkdirSync(mem.root, { recursive: true });
    locked(() => {
      const fresh = mem.readState();
      if (fresh.version !== version && fresh.version !== sourceVersion) return;
      enterVersion(fresh, version);
      // Keep signature, fingerprint and veto together if another tick changed
      // any part of the same cell's decision since our last checkpoint.
      const decisions = ['signed', 'signedFp', 'reversed', 'vetoFp', 'vetoUndoFirst', 'vetoContentFp'] as const;
      const conflicts = new Set<string>();
      for (const field of decisions) {
        for (const id of [...Object.keys(base[field] ?? {}), ...Object.keys(fresh[field] ?? {})])
          if (base[field]?.[id] !== fresh[field]?.[id]) conflicts.add(id);
      }
      const maps = [...decisions, 'sent', 'disputed', 'door', 'frozenLast', 'refusalWindows'] as const;
      const grouped = new Set<string>(decisions);
      for (const field of maps) {
        if (!base[field] && !state[field]) continue;
        const ledger = fresh[field] ?? {};
        mergeEdits(base[field] ?? {}, state[field] ?? {}, ledger, grouped.has(field) ? conflicts : undefined);
        Object.assign(fresh, { [field]: ledger });
      }
      // Only sign transactions own the journal. A late checkpoint must never
      // overwrite a reservation or replay a charge from its snapshot.
      mergeEdits(base, state, fresh, new Set([...maps, 'signTimes', 'pendingSign']));
      if (updateSigns) {
        updateSigns(fresh);
        state.signTimes = fresh.signTimes;
        state.pendingSign = fresh.pendingSign;
      }
      mem.writeState(fresh);
      sourceVersion = version;
      base = structuredClone(state);
    });
  }
  return { state, persist, locked };
}

/** One cell, several landed pull requests: what a later one brought is there too. A proof scene that landed on its own was asked of the
 *  first pull request, which can never hold it (72 cells proved in 24 h, 0 signed · 2026-12-28). Options are read from the goal's own diff. */
function withOtherLandedFiles(diff: PrDiffFloorInput, own: number, prs: readonly number[], facts: ReadonlyMap<number, PrFacts>): PrDiffFloorInput {
  const others = prs.flatMap(pr => { const fact = facts.get(pr); return pr !== own && fact?.merged ? fact.files ?? [] : []; });
  return others.length ? { ...diff, files: [...new Set([...(diff.files ?? []), ...others])], addedFiles: [...new Set([...(diff.addedFiles ?? diff.files ?? []), ...others])] } : diff;
}

function floorWithMovedScenes(goal: string, floor: GoalFloor, diff: PrDiffFloorInput, contract: GoalContract | undefined, passedScenes: ReadonlySet<string>, worlds: SceneWorlds = registeredWorldScenes) {
  const parsed = contractFromDocument(goal);
  const missing = new Set(checkGoalFloorAgainstDiff(floor, diff));
  const answered = new Set<string>();
  const notes: string[] = [];
  if (!contract || !('value' in parsed)) return { floor, notes };
  for (const planned of floor.scenes ?? []) {
    const rows = proofRows(parsed.value).filter(row => sceneRef(row.proof) === planned);
    const current = proofRows(contract);
    const targets = rows.map(row => current.find(r => r.id === row.id)).map(row => row && sceneRef(row.proof));
    if (!missing.has(`scene:${planned}`)) continue;
    if (!rows.length) continue;
    if (targets.some(ref => !ref)) continue;
    const replacements = targets.filter((ref): ref is string => !!ref);
    if (replacements.some(ref => ref === planned)) continue;
    if (replacements.some(ref => !passedScenes.has(ref))) continue;
    if (replacements.some(ref => { const [world, scene, extra] = ref.split('/'); return !world || !scene || extra !== undefined || worlds(world)?.has(scene) !== true; })) continue;
    answered.add(planned);
    notes.push(`Goal scene ${planned} answered by ${[...new Set(targets)].join(', ')}`);
  }
  return { floor: { ...floor, scenes: floor.scenes?.filter(s => !answered.has(s)) }, notes };
}

/** One tick: plan → act → verify → evidence (cases) → report. `off` does nothing · `shadow` plans and records nothing. */
export async function runTick(view: ButlerView, ports: ButlerPorts, opts: { signOnly?: string; eventDemand?: number; /** the record of the round also names what its body waited for */ measureWaits?: boolean } = {}): Promise<TickReport> {
  const sceneReads = sceneReadCache();
  // The desk holds thousands of check files: one reading serves every main-repair cell of this pass.
  const readRedJobs = ports.redTestJobs;
  if (readRedJobs) { let read: ReturnType<typeof readRedJobs> | undefined; ports = { ...ports, redTestJobs: () => read ??= readRedJobs() }; }
  const mem = ports.memory; const now = view.now;
  const reviewContext = ports.cellReviewContext;
  const reviewHistory = reviewContext?.main ? cellReviewHistory(reviewContext.repo, reviewContext.main) : undefined;
  let undoRoundError: string | undefined;
  const undoRows = (() => {
    if (!reviewContext?.main) return undefined;
    try { return undoRowRound(reviewContext.stateRoot, reviewContext.repo, reviewContext.main, reviewContext.undoRoot); }
    catch (e) { undoRoundError = e instanceof Error ? e.message : String(e); return undefined; }
  })();
  /** Real runs of a recorded red test on main (A-REAL-RUN-ON-MAIN-PROVES-A-GONE-FAULT). */
  const mainRuns = reviewContext?.main ? mainRunRound(reviewContext.repo, reviewContext.main, reviewContext.undoRoot ?? (() => reviewContext.stateRoot)) : undefined;
  const undoRecords = (() => {
    if (!reviewContext) return undefined;
    if (!reviewContext.main) return 'undo records: not read; no main commit';
    if (!undoRows) return `undo records: not read; ${undoRoundError ?? 'undo round failed'}`;
    if (undoRows.error) return `undo records: not read${undoRows.path ? ` from ${undoRows.path}` : ''}; ${undoRows.error}`;
    return `undo records: ${undoRows.count} ${undoRows.count === 1 ? 'row' : 'rows'} read from ${undoRows.path}`;
  })();
  const level = mem.level().level;
  const { state, persist, locked } = tickMemory(mem, view.version);
  // JUDGE-TICK-BUDGET: the tick's wall clock (view.now is the snapshot time · this is the real elapsed time)
  const clock = ports.clockMs ?? Date.now; const tickStartMs = clock();
  const waits: Record<string, { count: number; seconds: number }> = Object.fromEntries(
    ['criterion', 'sceneRows', 'shards', 'freshFacts', 'confirmation', 'signRoad', 'waitBeforeCell', 'git', 'gh'].map(k => [k, { count: 0, seconds: 0 }]));
  let longestBlockedMs = 0;
  // Only measuring: the round runs exactly as without it. A wait is watched from the side — the promise the round waits for is the one the work returned,
  // with no step added before its answer — and the record of the round gets the new part only where the caller asks for it (`measureWaits`: the shipped
  // round does), so everybody who reads the budget of a round as it was reads the same record.
  const measured = <T>(kind: string, fn: () => T): T => {
    const start = clock(); waits[kind]!.count++;
    try { return fn(); } finally { const elapsed = Math.max(0, clock() - start); longestBlockedMs = Math.max(longestBlockedMs, elapsed); waits[kind]!.seconds += elapsed / 1000; }
  };
  const measuredAsync = <T>(kind: string, fn: () => Promise<T>): Promise<T> => {
    const start = clock(); waits[kind]!.count++;
    const work = fn(), done = (): void => { const elapsed = Math.max(0, clock() - start); longestBlockedMs = Math.max(longestBlockedMs, elapsed); waits[kind]!.seconds += elapsed / 1000; };
    void work.then(done, done);
    return work;
  };
  // JUDGE-TICK-BUDGET (대표 12-01 19:2x «판정 집사가 왜 멈춰 있나»): agent.yaml tick_budget_sec · self_run_floor_sec — the recipe kills the
  // tick at 600 s, so own runs (E4 · named scenes) start only with the floor left, each capped at the room left; the rest = next tick.
  // The fallbacks only serve bodies run outside the v3 door (tests) — the shipped numbers live in agent.yaml.
  const budgetSec = pv('tick_budget_sec', 240);
  const selfRunBudget = budget('tick_budget_sec', { tick_budget_sec: budgetSec }, { clock, startedMs: tickStartMs });
  const wall = budget('tick_wall_budget_sec', {}, { clock,
    load: () => state.version === view.version ? state.signCarry : undefined,
    save: (cells: string[]) => { state.signCarry = cells; },
  });
  // The runner measures classify as body elapsed. Collect has its own earlier clock.
  // The live desk submits heavy work separately. Standalone inline evidence runs retain their own clock.
  const thread = ports.desk ? readLoopThreads('judge-butler', dirname(cardsDir()))?.threads.find(t => t.id === 'classify') : null;
  const classify = thread
    ? wall.slice(thread.budgetSec * 1000 - (clock() - tickStartMs)).slice(Infinity, pv('tick_watchdog_write_reserve_sec', 0) * 1000)
    : wall;
  const reportClock = classify.slice(view.reportDeadlineMs == null ? Infinity : view.reportDeadlineMs - clock());
  const work = classify.slice(view.workDeadlineMs == null ? Infinity : view.workDeadlineMs - clock());
  // JUDGE-SIGN-OUTSIDE-CLASSIFY (12-21 05:57Z tick: freshFacts 15.3 s ⊕ readCell 6 s ⊕ actions 14.9 s spent the 30 s classify slice
  // before the sign pass → 266 signable cells «틱 서명 예산 소진» · signed 0 for 20 h with a 676 s sign window): classify bounds the
  // prelude and the non-sign work only · the sign pass keeps the runner's sign deadline (tick_sign_min_sec from the body start).
  const signEndMs = Math.min(view.workDeadlineMs ?? Infinity, view.signDeadlineMs ?? Infinity);
  let signs = wall.slice(signEndMs === Infinity ? Infinity : signEndMs - clock());
  /** Planning has ended: the signing time of a recovery round starts now. */
  const startSigning = (): void => { if (view.signRecovery) signs = wall.slice(signEndAfterPlanning(clock(), signEndMs, view.signRecovery) - clock()); };
  // JUDGE-LANDED-RECEIPT-STARVED (12-22): planning alone took 45–129 s, so the classify slice was gone before the first request and
  // no landed PR was measured again for 34 h. A request is one desk row: it shares the sign pass's clock.
  const clockOf = (a: Action) => (a.kind === 'sign' || a.kind === 'pregate-light' ? signs : work);
  const floorMs = pv('self_run_floor_sec', 90) * 1000;
  const roomMs = (): number => Math.min(selfRunBudget.remainingMs(), signs.remainingMs());
  const pc = createPhaseClock(clock);
  let partial = false;
  let signActionFailed = false;
  let deferredRuns = 0;
  let deferredSigns = 0; // JUDGE-TICK-COMPLETE: sign actions left for the next tick (view.signDeadlineMs passed)
  /** May an own run start now? No → counted, the run waits for the next tick (its retry mark is NOT set). */
  const runAllowed = (): boolean => { if (roomMs() >= floorMs) return true; deferredRuns++; return false; };
  const empty: TickReport = { level, at: now.toISOString(), signed: [], signRefused: [], notSigned: [], expired: [], proposed: [], escalated: [], answered: [], freed: [], frozenHands: 0, planned: 0, digest: null, e4: { tried: 0, ok: 0, fail: 0, waiting: 0, noCommand: 0, cooldown: 0, cap: 0 }, doorBlocked: [], doorHeld: [], liveProof: [], ...(undoRecords ? { undoRecords } : {}) };
  if (level === 'off') return empty;
  if (view.actable === false) { // TARGET-VERSION: never judge/sign/run on a published or non-target release
    const key = `off-target:${view.version ?? '?'}`;
    if (!state.sent[key]) { state.sent[key] = now.toISOString(); mem.appendCase(kase('off-target', view.version ?? '?', view.targetWhy ?? 'not the target release', now)); persist(); }
    return empty;
  }
  // JUDGE-VETO-LIFTS-ON-NEW-ROWS: a cell that was set back is not signed again on what was judged then. Rows written after that signature
  // are another question on the same landed PR, so the cell is judged from the start. Without new rows the set-back stands as before.
  const vetoLifted: string[] = [];
  for (const { id, status } of view.cells) {
    const judged = state.signed[id] ?? state.reversed[id];
    if (!judged || status !== 'yellow' || !((ports.rowsChangedAt?.(id) ?? 0) > Date.parse(judged))) continue;
    for (const field of ['signed', 'signedFp', 'reversed', 'vetoFp', 'vetoUndoFirst', 'vetoContentFp'] as const) delete state[field]?.[id];
    vetoLifted.push(id);
  }
  // Keep partial evidence out of planning, including a cached PR paired with a missing one.
  const board = [...view.cells, ...(view.factsWaiting ?? [])]; // a cell that waits for facts still shares its rows
  let copies: ReturnType<typeof copiedRows> | undefined;
  /** The board as the tick began. The write asks once more, on the board it writes to. */
  const copiedWhy = (cell: CellIn | null | undefined): string | null => copiedRowsWhy(cell, board, copies ??= copiedRows(board), !!cell && sceneProof(cell, view.prFacts).state === 'accepted');
  /** COPIED-EDGE-IS-A-FOLLOW-UP: the rows of this cell that only repeat other cells. They are not asked before its signature. */
  const followUpRows = (cell: CellIn): ReadonlySet<string> => copiedRowIds(cell, copies ??= copiedRows(board));
  const misses = new Set<number>();
  const deferredFacts = new Map<string, CellIn>();
  const missing = (cell: CellIn, facts: ReadonlyMap<number, PrFacts>) =>
    evidencePrRefs(cell.evidence ?? '').filter(pr => ports.merged.has(pr) &&
      (!facts.has(pr) || facts.get(pr)?.carried || ports.pendingFacts?.(pr)));
  if (ports.enqueueFacts) {
    const ready = (cell: CellIn) => {
      const prs = missing(cell, view.prFacts);
      if (!prs.length) return true;
      for (const pr of prs) misses.add(pr);
      if (cell.status === 'yellow' && (!opts.signOnly || opts.signOnly === cell.id)) deferredFacts.set(cell.id, cell);
      return false;
    };
    view.factsWaiting?.forEach(ready);
    view = { ...view, cells: view.cells.filter(c => c.status !== 'yellow' || ready(c)) };
  }
  // JUD-LOOP-STANDARDS: the JUD coordinator tab's judgments = graphs/policies/judge-standards.yaml · every «올림» goes to its L0
  let std: JudgeStandardsPolicy | null = null; let stdErr = '';
  try { std = loadJudgeStandards(); } catch (e) { stdErr = (e instanceof Error ? e.message : String(e)).slice(0, 160); }
  let sceneIndex: ReadonlyMap<number, readonly string[]> | undefined;
  let mainBaseline: string | undefined;
  const retryMs = pv('e4_retry_min', E4_RETRY_MS / 60_000) * 60_000;
  /** Scope refusal/door keys to `view.build` only while a self-run cooldown for that build is active,
   *  so a build update re-opens cells whose self-run failed on the old build without churning every refused cell. */
  const activeSelfRunKey = (id: string): string | null => {
    if (!view.build) return null;
    const simKey = selfRunKey('sim-run', id, view.build);
    const e4k = selfRunKey('e4', id, view.build);
    const active = (at: string | undefined) => !!at && now.getTime() - Date.parse(at) < retryMs;
    return active(state.sent[simKey]) || active(state.sent[e4k]) ? simKey : null;
  };
  /** The cell's contract with planned scene names read as the scenes that shipped (CONTRACT-SCENE-PLANNED-NAME) — for judging only;
   *  the signature is checked against the stored contract. */
  const contractOf = (c: CellIn) => c.contract ? bindPlannedScenes(c.contract, c.id, ports.sceneWorlds) : undefined;
  // GREEN-BY-SCENE-PROOF: one proof of the whole cell. Money, secrets, deletion and customer cells also need the line DIRECTOR writes after reading it.
  const cellProofs = (() => { try { return reviewContext?.main ? cellProofRound(reviewContext.repo, reviewContext.main, reviewContext.undoRoot, new Set(view.cells.map(c => c.id))) : undefined; } catch { return undefined; } })();
  const sensitivity = (() => { try { return reviewContext?.main ? sensitivityRound(reviewContext.repo, reviewContext.main, (reviewContext.undoRoot ?? undoStoreRoot)()) : undefined; } catch { return undefined; } })();
  const sensitivityFor = (cell: CellIn, contract: NonNullable<CellIn['contract']>, facts: ReadonlyMap<number, PrFacts>) => {
    const bound = boundPrs(cell.id, evidencePrRefs(cell.evidence ?? '').filter(pr => facts.get(pr)?.merged), pr => facts.get(pr)?.binding ?? null, GREEN_RULES.prBinding).bound;
    return sensitivity?.(cell, contract, bound.map(pr => facts.get(pr)!)) ?? null;
  };
  const boardIds = new Set(view.cells.map(cell => cell.id)), readBoard = (id: string): boolean => { try { return !!ports.readCell(id); } catch { return false; } };
  const offView = new Map<string, boolean>(), proofAnswers = new WeakMap<CellIn, { facts: ReadonlyMap<number, PrFacts>; said: ProofState }>();
  /** Planning asks from the board of this round; only the signature reads the board again. */
  const knownCell = (id: string): boolean => { if (boardIds.has(id)) return true; if (!offView.has(id)) offView.set(id, readBoard(id)); return offView.get(id)!; };
  // SIGN-WITHOUT-A-NEW-RUN: one loan per proof, and none while the loans cannot be read or DIRECTOR has not opened the closed road again.
  const loanRoot = reviewContext?.undoRoot ?? undoStoreRoot;
  const loans = ((): Loans | undefined => { try { return ports.setBack && reviewContext?.main ? readLoans(loanRoot()) : undefined; } catch { return undefined; } })();
  const lending = !!loans && level === 'live' && (!loans.closed || (ports.proofReadByPerson ?? directorReadProof)('SIGN-WITHOUT-A-NEW-RUN', loans.closed));
  // OLD-ROAD-ASKS-MAIN: the last night of main. A list that cannot be read stops nobody, and the round says so.
  let nightUnread = '';
  const nightReds = ((): MainRedList | null => { try { return reviewContext?.main ? readMainRedList(reviewContext.stateRoot, gitAt(reviewContext.repo), reviewContext.main) : null; } catch (e) { nightUnread = e instanceof Error ? e.message : String(e); return null; } })();
  const ownRed = (cell: CellIn): string | undefined => { const contract = nightReds && !evidencePrRefs(cell.evidence ?? '').some(pr => nightReds.later.has(pr)) && contractOf(cell); return contract ? promiseScenes(contract).find(scene => nightReds.scenes.has(scene)) : undefined; };
  // WHO-CALLS-THIS-IN-THE-PRODUCT: the same night's list of product files that only tests and scenes reach.
  let uncalledUnread = '';
  const uncalled = ((): Uncalled | null => { try { return reviewContext?.main ? readUncalled(reviewContext.stateRoot, gitAt(reviewContext.repo), reviewContext.main, now) : null; } catch (e) { uncalledUnread = e instanceof Error ? e.message : String(e); return null; } })();
  const notCalled = (cell: CellIn, facts: ReadonlyMap<number, PrFacts>): string | undefined => uncalled?.why(boundPrs(cell.id, evidencePrRefs(cell.evidence ?? '').filter(pr => facts.get(pr)?.merged), pr => facts.get(pr)?.binding ?? null, GREEN_RULES.prBinding).bound.map(pr => facts.get(pr)!), cell.evidence ?? '');
  const readProof = (cell: CellIn, facts: ReadonlyMap<number, PrFacts>, onBoard: (id: string) => boolean): ProofState => {
    if (!cellProofs?.fingerprint(cell.id)) return { state: 'none' };
    const contract = contractOf(cell);
    if (!contract || contract.red_test) return { state: 'none' };
    const bound = boundPrs(cell.id, evidencePrRefs(cell.evidence ?? '').filter(pr => facts.get(pr)?.merged), pr => facts.get(pr)?.binding ?? null, GREEN_RULES.prBinding).bound;
    const sensitivityReading = sensitivityFor(cell, contract, facts);
    const ordinary = recordEligible(cell, contract, bound.map(pr => facts.get(pr)!)) || !!sensitivityReading;
    const said = cellProofs(cell.id, contract, bound, onBoard, lending && ordinary && cell.status === 'yellow' && !loans.open.some(loan => loan.cell === cell.id && loan.version === view.version) ? { now } : undefined);
    // The judge knows more sensitive cells than the contract does (words of the title, files of the landing): they owe the red as before.
    if (said.state === 'accepted' && said.withoutRed && !ordinary) return { state: 'waits', why: 'its scene was not red without the product change, and a cell about money, secrets, permissions, deletion or customers owes that', next: 'repair' };
    const landedAt = cell.takenBack && said.state === 'accepted' ? cellProofs.landedAt(cell.id) : undefined, told: ProofState = landedAt && said.state === 'accepted' ? { ...said, landedAt } : said;
    if (said.state === 'accepted' && sensitivityReading) return { ...said, ...(landedAt ? { landedAt } : {}), note: `${said.note}; ${sensitivityNote(sensitivityReading)}` };
    if (said.state !== 'accepted' || ordinary || (ports.proofReadByPerson ?? directorReadProof)(cell.id, said.mark)) return told;
    return { state: 'waits', why: `its scene proof @${said.mark} waits for DIRECTOR's reading (money, secrets, deletion or customer data)` };
  };
  const sceneProof: SceneProofOf = (cell, facts) => {
    const before = proofAnswers.get(cell);
    if (before?.facts === facts) return before.said;
    const said = readProof(cell, facts, knownCell);
    proofAnswers.set(cell, { facts, said });
    return said;
  };
  /** The landings whose review still holds a cell signed by its scene. An earlier landing only asks whether its findings are still on main;
   *  a finding on the last landing also needs a later landing that brought the lines which end it. Money, secrets, deletion and customer cells keep a clear review of every landing. */
  /** EDGE-FINDING-READ-BY-TWO: the open findings of a landing that two conversations called real but not of everyday life, each with its cell on the board. */
  const readEdges = (f: PrFacts, ordinary: boolean): { pr: number; id: string; finding: string }[] => !ordinary || f.reviewCoreClear === true || !f.landedHead ? []
    : (f.reviewOpenCore ?? []).flatMap(finding => { const id = cellProofs?.edge(f.pr, f.landedHead!, finding); return id && knownCell(id) ? [{ pr: f.pr, id, finding }] : []; });
  const unclearReviews = (cell: CellIn, facts: readonly PrFacts[]): PrFacts[] => {
    const contract = facts.some(f => f.reviewCoreClear !== true) ? contractOf(cell) : undefined, ordinary = ordinaryCell(cell, contract, facts), open = facts.filter(f => reviewHolds(f, ordinary));
    if (!contract || !cellProofs || !recordEligible(cell, contract, facts)) return open;
    const last = cellProofs.lastLanded(facts.map(f => f.pr));
    return open.filter(f => {
      if (last === undefined || !f.landedHead) return true;
      const edges = readEdges(f, ordinary).map(e => e.finding), rest = (f.reviewOpenCore ?? []).filter(text => !edges.includes(text));
      return !(edges.length && !rest.length) && !cellProofs.gone(f.pr, f.landedHead, rest, f.pr === last);
    });
  };
  /** The blob of every scene file on main, listed once in a round and only when a cell needs it. */
  let sceneBlobs: Map<string, string> | undefined;
  const mainSceneBlobs = (): Map<string, string> => {
    if (sceneBlobs) return sceneBlobs;
    const listed = reviewContext?.main ? gitAt(reviewContext.repo)(['ls-tree', '-r', reviewContext.main, '--', 'src/ux-sim/sim-world']) : null;
    return sceneBlobs = new Map((listed?.status === 0 ? listed.stdout.split('\n') : []).flatMap(line => { const m = /^\d+ blob ([0-9a-f]+)\t(.+)$/u.exec(line); return m ? [[m[2]!, m[1]!] as const] : []; }));
  };
  /** JUDGE-REFUSAL-KEY-SCENE-REGISTRY (12-18 초록 0: 14 칸이 설치본에 이미 등록된 장면을 «계약 장면 미등록» 으로 최대 180분 carry):
   *  the judging-rules part of the refusal key and the door fingerprint ⊕ which contract scenes the running build has not registered. */
  const sceneRequests = indexSceneRequests(state.sent);
  /** PERSON-READING-LIFTS-REFUSAL: DIRECTOR's row is no part of the stored proof, so a refusal from before it stood up to three hours longer (12-31: three cells he had read). */
  const proofStands = (c: CellIn): boolean => { try { return sceneProof(c, view.prFacts).state === 'accepted'; } catch { return false; } };
  const rulesFor = (c: CellIn, includeSelfRun = true): string => {
    const reg = contractSceneRegistrationKey(c.contract, ports.sceneWorlds, c.id);
    const base = reg ? `${RULES_VERSION}|unreg:${reg}` : RULES_VERSION;
    // Two cited landings may hold different texts of a scene, and main's text then decides: a change of that text opens the question again.
    const scenes = c.contract && evidencePrRefs(c.evidence ?? '').length > 1 ? proofRows(c.contract).flatMap(row => { const ref = sceneRef(row.proof), [world, scene] = ref?.split('/') ?? []; return ref ? [sceneModule(world, scene ?? '') ?? ref] : []; }) : [];
    const sceneRules = scenes.length ? `${base}|scene-main:${[...new Set(scenes)].sort().map(m => mainSceneBlobs().get(m)?.slice(0, 12) ?? 'none').join(',')}` : base;
    const undoFingerprint = `${undoRows?.fingerprint(c.id) ?? ''}${cellProofs?.fingerprint(c.id, evidencePrRefs(c.evidence ?? '')) ?? ''}${proofStands(c) ? '|accepted' : ''}${mainRuns?.fingerprint(c.id) ?? ''}` || undefined;
    const tracked = sceneRequests.forCell(c.id);
    const routeRules = [...tracked].sort().map(ref => { const [world, scene] = ref.split('/'); const mod = sceneModule(world, scene ?? '');
      try { const text = mod && reviewContext?.main && ports.simSourceAt?.(reviewContext.main, mod, 0); return `${ref}:${typeof text === 'string' ? createHash('sha256').update(text).digest('hex') : 'unreadable'}`; } catch { return `${ref}:unreadable`; }
    }).join(',');
    let rules = sceneRules;
    if (routeRules) rules += `|scene-homes:${routeRules}`;
    if (undoFingerprint) rules += `|undo:${undoFingerprint}`;
    const red = ownRed(c); if (red) rules += `|main-red:${red}`; // the list no longer names it: the question is open again
    const dead = notCalled(c, view.prFacts); if (dead) rules += `|uncalled:${dead}`;
    const runKey = includeSelfRun ? activeSelfRunKey(c.id) : null;
    return runKey ? `${rules}|${runKey}` : rules;
  };
  const refusalKeyOf = (c: JudgeEvidenceCell, e4 = false): RefusalKey => {
    if (!sceneIndex) {
      let ids: string[] = [];
      try { ids = (ports.simSummaries?.() ?? []).map(x => x.runId); } catch { /* no summaries */ }
      const policy = loadSimEvidencePolicy();
      mainBaseline = baselineFingerprint(ids.filter(id => mainBaselineHead(id, policy)));
      sceneIndex = scenesByPr(ids);
    }
    const cell = e4 ? {
      ...c, status: 'e4', doneProof: [c.doneProof, evidenceCommandOf(c)],
      evidence: (c.evidence ?? '').split(/\r?\n|⏎/u).filter(l => !l.startsWith('🟢 판정 집사 서명 ') && !l.startsWith(E4_WAIT_MARK)).join('\n'),
    } : c;
    return refusalKey({ cell, prs: evidencePrRefs(cell.evidence ?? ''), facts: view.prFacts,
      scenes: pr => sceneIndex?.get(pr) ?? [], mainBaseline: e4 ? undefined : mainBaseline, rules: rulesFor(c, !e4) });
  };
  // Compare with the inputs at submission, not the latest refusal (which can move while capped).
  // A main baseline or our own sign/wait lines are not new inputs to this cell's command.
  const cellsById = new Map(view.cells.map(c => [c.id, c] as const));
  const e4Key = (id: string) => selfRunKey('e4', id, view.build);
  const inputKeys = new Map<string, string>();
  const e4Inputs = (id: string) => {
    if (!inputKeys.has(id)) inputKeys.set(id, refusalKeyOf(cellsById.get(id)!, true).key);
    return inputKeys.get(id)!;
  };
  const e4Changed = (c: CellIn) => {
    const previous = state.sent['inputs:' + e4Key(c.id)];
    if (!previous || evidencePrRefs(c.evidence ?? '').some(pr => !view.prFacts.has(pr))) return false;
    return previous !== e4Inputs(c.id);
  };
  /** What the last runs of a cell's proof said (same-ending.ts). It outlives a build: the same scene and landings give the same end. */
  const endKey = (id: string) => `e4-end:${id}`, stand = filesStand(reviewContext ? gitAt(reviewContext.repo) : () => ({ status: 128, stdout: '', stderr: '' }), reviewContext?.repo ?? '');
  /** `build` is the one the proof ran on: a result that comes in after an install says nothing about the files of the new build. */
  const e4Reads = (cell: CellIn, build: string | null | undefined = view.build): Reads => ({ build: build ?? '', command: evidenceCommandOf(cell) ?? '',
    landings: Object.fromEntries(evidencePrRefs(cell.evidence ?? '').map(pr => [pr, view.prFacts.get(pr)?.landedHead ?? null])) });
  const e4Same = (cell: CellIn): string | undefined => waitsForChange(parseEnding(state.sent[endKey(cell.id)]), () => e4Reads(cell), now.getTime(), stand);
  const markE4 = (id: string) => {
    state.sent[e4Key(id)] = now.toISOString();
    state.sent['inputs:' + e4Key(id)] = e4Inputs(id);
  };
  /** The sim / E4 receipt the criterion asks for (the kit) — disk summaries ⊕ `extra` (PR comment summaries) · main baselines. */
  const assessSim = (cellId: string, cell: CellIn, prs: Parameters<typeof assessSimEvidence>[0]['prs'], extra: readonly SimSummaryIn[] = []): ReturnType<typeof assessSimEvidence> => {
    const input = { cellId, criterion: cell.doneCriterion ?? '', e4Line: cell.verifiedSimE4 ? null : simEvidenceLine(cell), prs };
    const deps = { summaries: [...(ports.simSummaries?.() ?? []), ...extra], mainHead: reviewContext?.main ?? null,
      homeUnavailable: (world: string | undefined, scene: string, pr: number, head: string) => {
        if (!world || !sceneRequests.hasHome(cellId, world, scene)) return false;
        const text = mainSceneText(world, scene);
        return text !== null && !!state.sent[sceneHomeKey(cellId, world, scene, String(pr), head, text)];
      },
      ...(ports.simCarries ? { carries: ports.simCarries } : {}), ...(ports.simMainIndependent ? { mainIndependent: (m: string, pr: number, h: string) => ports.simMainIndependent!(m, pr, h) } : {}),
      ...(ports.simSourceAt ? { sourceAt: ports.simSourceAt } : {}) };
    const contract = contractOf(cell), main = reviewContext?.main;
    if (!contract) return assessSimEvidence(input, deps);
    // Cells about money, secrets, permissions, deletion or customers, and guarded core rows, take no run on main: they stay as strict as they were.
    const facts = prs.map(p => view.prFacts.get(p.pr)), known = facts.filter((f): f is PrFacts => !!f);
    const runOnMain = main && ports.sceneRunOnMain && known.length === facts.length && ordinaryCell(cell, contract, known)
      ? (runHead: string, landings: readonly { readonly pr: number; readonly head: string }[], world: string, scene: string, module: string) => ports.sceneRunOnMain!({ runHead, main, landings, world, scene, module }) : undefined;
    // LANDED-COMMIT-IS-THE-PROOF: that receipt says nothing about today's main, so the cell's own scene has to be green there.
    const onlyOnMain = known.some(f => f.receipt?.landingCommit !== undefined);
    return assessContractScenes(contract, input, { ...deps, ...(runOnMain ? { runOnMain } : {}), ...(onlyOnMain ? { onlyOnMain } : {}) }, ports.sceneWorlds);
  };
  const registrationCache = new Map<string, Set<string> | null>();
  const registrations = (head: string, path: string): Set<string> | null => {
    const key = JSON.stringify([head, path]);
    if (registrationCache.has(key)) return registrationCache.get(key)!;
    const read = (): Set<string> | null => {
      const git = gitAt(reviewContext!.repo);
      const found = git(['grep', '-l', '-F', '-e', path, head, '--', 'src/ux-sim/worlds/packs', ':(glob)src/ux-sim/worlds/sim-world-*.yaml']);
      if (found.status !== 0 && found.status !== 1) return null;
      const refs = new Set<string>();
      for (const entry of found.stdout.split('\n').filter(Boolean)) {
        const pack = entry.slice(head.length + 1);
        const source = git(['show', `${head}:${pack}`]);
        if (source.status !== 0) return null;
        try {
          const data = parse(source.stdout) as { world?: unknown; scenarios?: { id?: unknown; module?: unknown }[] };
          if (typeof data.world !== 'string' || !Array.isArray(data.scenarios)) return null;
          for (const row of data.scenarios) if (row.module === path && typeof row.id === 'string') refs.add(`${data.world}/${row.id}`);
        } catch { return null; }
      }
      const shard = /^src\/ux-sim\/sim-world\/([a-z][a-z0-9-]*)\/([A-Za-z0-9][A-Za-z0-9._-]*)\.ts$/u.exec(path);
      if (shard) {
        const [, world, slug] = shard;
        const expectPath = `src/ux-sim/worlds/expect/${world}/${slug}.json`;
        const tree = git(['ls-tree', '--name-only', head, '--', expectPath]);
        if (tree.status !== 0) return null;
        if (tree.stdout.trim()) {
          const source = git(['show', `${head}:${expectPath}`]);
          if (source.status !== 0) return null;
          try {
            const table = parseSimWorldExpectTable(source.stdout, { knownWorlds: null });
            for (const key of Object.keys(table.entries)) {
              const ref = key.replace(/@(legacy|graph)$/u, '');
              if (!ref.startsWith(`${world}/`) || refs.has(ref)) continue;
              const id = ref.slice(world!.length + 1);
              const explicit = git(['grep', '-l', '-F', '-e', id, head, '--', 'src/ux-sim/worlds/packs', ':(glob)src/ux-sim/worlds/sim-world-*.yaml']);
              if (explicit.status !== 0 && explicit.status !== 1) return null;
              let overridden = false;
              for (const entry of explicit.stdout.split('\n').filter(Boolean)) {
                const pack = git(['show', `${head}:${entry.slice(head.length + 1)}`]);
                if (pack.status !== 0) return null;
                const data = parse(pack.stdout) as { world?: unknown; scenarios?: { id?: unknown; module?: unknown }[] };
                if (data.world === world && data.scenarios?.some(row => row.id === id)) overridden = true;
              }
              if (!overridden) refs.add(ref);
            }
          } catch { return null; }
        }
      }
      return refs;
    };
    const result = read();
    registrationCache.set(key, result);
    return result;
  };
  const everyRowProven = (
    cell: CellIn,
    facts: ReadonlyMap<number, PrFacts>,
    receiptScenes?: readonly { pr: number; scenes: ReadonlySet<string> }[],
  ): { proven: true; count: number } | { proven: false; reason?: string } => {
    const contract = contractOf(cell);
    const bound = boundPrs(cell.id, evidencePrRefs(cell.evidence ?? '').filter(pr => facts.get(pr)?.merged), pr => facts.get(pr)?.binding ?? null, GREEN_RULES.prBinding).bound;
    const selected = bound.map(pr => facts.get(pr)!);
    if (!undoRows || !reviewContext?.main || !contract || !recordEligible(cell, contract, selected)) return { proven: false };
    const rows: { id: string; text: string; event?: string; proof: Parameters<typeof sceneRef>[0] }[] = [
      ...contract.core.map(row => ({ id: row.id, text: row.claim, proof: row.proof })),
      ...contract.edges.map(row => ({ id: row.id, text: row.case, proof: row.proof })),
      ...(contract.universe ?? []).map(row => ({ id: row.id, text: `${row.universe}: ${row.event}`, event: row.event, proof: row.proof })),
    ];
    if (!rows.length) return { proven: false };
    for (const row of rows) {
      const ref = sceneRef(row.proof);
      if (!ref || (row.event !== undefined && !undoRows.syntheticUniverseAllowed(row.text))) return { proven: false };
      if (!undoRows.receiptPartsIntact(cell.id, row.id)) return { proven: false };
      if (receiptScenes?.length) {
        for (const { pr, scenes } of receiptScenes) {
          if (!(undoRows(cell.id, row.id, row.text, ref, scenes, true) || (row.event !== undefined && undoRows(cell.id, row.id, row.event, ref, scenes, true)))) {
            const missing = undoRows.missingScene(cell.id, row.id, scenes);
            return missing ? { proven: false, reason: `#${pr} receipt did not run ${missing} for ${row.id}` } : { proven: false };
          }
        }
      } else if (!(undoRows(cell.id, row.id, row.text, ref, new Set()) || (row.event !== undefined && undoRows(cell.id, row.id, row.event, ref, new Set())))) {
        return { proven: false };
      }
    }
    return { proven: true, count: rows.length };
  };
  const stampedRows = (cell: CellIn, facts: ReadonlyMap<number, PrFacts>): boolean | string => {
    const contract = contractOf(cell);
    const bound = boundPrs(cell.id, evidencePrRefs(cell.evidence ?? '').filter(pr => facts.get(pr)?.merged), pr => facts.get(pr)?.binding ?? null, GREEN_RULES.prBinding).bound;
    const selected = bound.map(pr => facts.get(pr)!);
    if (!undoRows || !reviewContext?.main || !contract || !recordEligible(cell, contract, selected)) return false;
    const hasLostLine = (file: NonNullable<PrFacts['mainReceiptProof']>['files'][number]) => !file.test && file.lostLines?.some(line => !line.replacement || !`${line.replacement.title}\n${line.replacement.body}`.split(/[^A-Za-z0-9_-]+/u).includes(cell.id));
    const affected = selected.filter(f => f.mainReceiptProof?.files.some(hasLostLine));
    if (!affected.length || affected.some(f => f.receipt?.measuredOn !== reviewContext.main)) return false;
    for (const f of affected) {
      const ran = new Set(f.receipt?.scenes ?? []);
      for (const file of f.mainReceiptProof?.files ?? []) {
        if (!hasLostLine(file)) continue;
        const before = registrations(f.mainReceiptProof!.landing, file.path);
        const after = registrations(reviewContext.main, file.currentPath);
        if (!before || !after || [...before].some(ref => !after.has(ref))) return false;
        if ((before.size || after.size) && ![...after].some(ref => ran.has(ref))) return false;
      }
    }
    const proofScenes = new Set(proofRows(contract).flatMap(row => sceneRef(row.proof) ?? []));
    if (affected.some(f => !f.receipt?.scenes?.some(scene => proofScenes.has(scene)))) return false;
    const result = everyRowProven(cell, facts, affected.map(f => ({ pr: f.pr, scenes: new Set(f.receipt?.scenes ?? []) })));
    return result.proven ? true : (result.reason ?? false);
  };
  // Keep a refusal only for the exact scene text and PR head it concerns.
  const sceneHash = (text: string) => createHash('sha256').update(text).digest('hex');
  const sceneHomeHashKey = (cell: string, world: string, scene: string, pr: string, head: string, hash: string): string =>
    `scene-home:${JSON.stringify([cell, world, scene, pr, head, hash])}`;
  const sceneHomeKey = (cell: string, world: string, scene: string, pr: string, head: string, text: string): string =>
    sceneHomeHashKey(cell, world, scene, pr, head, sceneHash(text));
  const mainSceneText = (world: string, scene: string): string | null => {
    const module = sceneModule(world, scene);
    if (!module || !reviewContext?.main || !ports.simSourceAt) return null;
    try { return ports.simSourceAt(reviewContext.main, module, 0); } catch { return null; }
  };
  const lacksRuns = new Set<string>(); // SCENES-ASKED-BEFORE-THE-LINE: the plan finds the missing scene runs, the ask pass reuses that answer
  const readiness = (c: CellIn): QueueReason => {
    const mine = boundPrs(c.id, evidencePrRefs(c.evidence ?? '').filter(pr => view.prFacts.get(pr)?.merged), pr => view.prFacts.get(pr)?.binding ?? null, GREEN_RULES.prBinding).bound;
    const facts = mine.map(pr => view.prFacts.get(pr)!);
    if (sceneProof(c, view.prFacts).state === 'accepted') return unclearReviews(c, facts).length ? 'review-wait' : 'signable';
    const prs = facts.map(f => ({ pr: f.pr, head: f.landedHead, scenes: f.scenes ?? [], diffScenes: f.diffScenes ?? [],
      diffReadFailed: f.diffReadFailed, simTests: f.simTests ?? [], files: f.files }));
    const sim = assessSim(c.id, c, prs);
    if (sim.need === 'missing') { if (!sim.infra && (sim.runs?.scenes.length || sim.mainRuns?.length)) lacksRuns.add(c.id); return 'missing'; }
    const contract = contractOf(c);
    if (contract) {
      const events = (c.evidence ?? '').split(/\r?\n/).flatMap(line => simEvidenceLine({ ...c, evidence: line }) ?? []);
      const settled = settledFromContract(contract, { ...contractEvidence(contract, {
        sim, sceneReadCache: sceneReads, focusedTests: facts.flatMap(f => f.receipt?.focusedExit === 0 ? f.receipt.focusedList ?? [] : []), eventReceipts: events,
        redTestPrs: facts, redTestJobs: contract.red_test ? ports.redTestJobs?.() : undefined,
        paths: facts.every(f => f.files !== null) ? facts.flatMap(f => f.files ?? []) : null,
        reviewCoreClear: facts.length > 0 && !facts.some(f => reviewHolds(f, ordinaryCell(c, contract, facts))), securityClear: contractSecurityClear(facts),
      }), followUpRows: followUpRows(c) });
      if (!settled.settled) return settled.missing[0] === 'review_core' || settled.missing[0] === 'security' ? 'review-wait' : 'missing';
    }
    return 'signable';
  };
  // Assessing every signable cell against every scene summary was most of a 45–129 s planning (12-22). Unchanged inputs give the same
  // answer; it only orders the cells, the sign pass assesses again. Same key and age as a carried refusal.
  const readyFile = join(mem.root, 'readiness.json'), readyAgeMs = pv('refusal_cache_max_age_min', 0) * 60_000; // not-policy: unit conversion
  const readyBefore = readyAgeMs > 0 ? readTickRecord<Record<string, ReadyRow>>(readyFile) ?? {} : {}, readyNow: Record<string, ReadyRow> = {};
  const READY_SAVE_MS = 15_000; // not-policy: how much of a plan a cut round may lose
  let planUntil: number | undefined, unassessed = 0, readySavedAt = clock();
  /** `cut` = the plan is still running: the answers of the cells it has not reached yet stay in the file. */
  const saveReady = (cut: boolean) => { try { mkdirSync(mem.root, { recursive: true }); writeTickRecord(readyFile, cut ? { ...readyBefore, ...readyNow } : readyNow); readySavedAt = clock(); } catch { /* assessed again next tick */ } };
  const readinessOnce = (c: CellIn): QueueReason => {
    if (!(readyAgeMs > 0)) return readiness(c);
    const key = refusalKeyOf(c).key, row = readyBefore[c.id];
    if (row?.key === key && now.getTime() - row.at < readyAgeMs) return (readyNow[c.id] = row).reason;
    // CUT-ROUND-GOES-ON: on a slow machine one plan took 10 of the 24 minutes, and the round was cut before it asked for a scene run. The plan now ends in
    // time and the next round goes on. A cell that is not assessed keeps its last known place, and a new one stands behind; its signature is not affected.
    if (!opts.signOnly && planUntil !== undefined && clock() >= planUntil) { unassessed++; return row?.reason ?? 'missing'; }
    const reason = readiness(c);
    readyNow[c.id] = { key, reason, at: now.getTime(), runs: lacksRuns.has(c.id) };
    if (!opts.signOnly && clock() - readySavedAt >= READY_SAVE_MS) saveReady(true);
    return reason;
  };
  for (const id of Object.keys(state.reversed)) {
    const current = undoRows?.vetoFingerprint(id);
    if (current && !Object.hasOwn(state.vetoContentFp ?? {}, id)) (state.vetoContentFp ??= {})[id] = current;
  }
  const planSec = pv('plan_assess_sec', 0);
  if (planSec > 0) planUntil = clock() + planSec * 1000; // not-policy: unit conversion
  const plan = pc.time('plan', () => planTick(view, state, std?.evidence ?? null, { undoFingerprint: id => undoRows?.vetoFingerprint(id), e4Changed, e4Same: c => e4Same(c) !== undefined, sceneProof, copied: c => copiedWhy(c) !== null, readiness: readinessOnce, desk: !!ports.desk, securityReviewLoop: !!std?.security4.reviewRequest && !!ports.requestSecurityReview, stampedRows }));
  if (readyAgeMs > 0 && !opts.signOnly) saveReady(unassessed > 0);
  // Replan fresh evidence and rights before replaying a cursor. Keep prerequisites in the same lane as their cell.
  const carry = new Set(wall.resumeFrom() ?? []);
  const actionKey = (a: Action): string => JSON.stringify([a.kind, 'cell' in a ? a.cell : 'key' in a ? a.key : 'hand' in a ? a.hand.id : null]);
  const workCarry = new Set(state.workCarry ?? []);
  const signing = new Set(plan.actions.flatMap(a => a.kind === 'sign' ? [a.cell] : []));
  const workCells = new Set(plan.actions.flatMap(a => 'cell' in a && workCarry.has(actionKey(a)) ? [a.cell] : []));
  const carried = (a: Action) => 'cell' in a ? carry.has(a.cell) || workCells.has(a.cell) : workCarry.has(actionKey(a));
  // JUDGE-SIGN-BUDGET-REFUSAL-CACHE (12-16 00:52 tick: refused 169 · 413 «틱 서명 예산 소진» · signed 0 · greens 1/h): a refusal
  // whose inputs (PR heads · receipts · scene summaries · contract) stand still is carried with its reason — no judgment (C1) · a
  // candidate whose inputs moved is judged first (C2) · one older than agent.yaml refusal_cache_max_age_min is judged after them
  // (E1 · 0 / absent = off: every candidate is judged, the order unchanged). A changed input also opens the cell's door block
  // (the door fingerprint does not see a new scene summary). A one-cell sign request (signOnly) always judges.
  const refusalMaxAgeMs = pv('refusal_cache_max_age_min', 0) * 60_000; // not-policy: unit conversion
  const rcStats = refusalMaxAgeMs > 0 ? emptyRefusalCacheStats(refusalMaxAgeMs / 60_000) : null; // not-policy: unit conversion
  const refusals: Map<string, RefusalCacheRow> = rcStats ? readRefusalCache(mem.root) : new Map();
  const decided = new Map<string, RefusalDecision>();
  /** JUDGE-SIGN-BEFORE-STALE-REJUDGE (12-21 19:33 KST tick: collect over budget → 197 carried facts → 271 refusals «changed» on the
   *  same key re-judged first · freshFacts 585 s · 138 «틱 서명 예산 소진» incl. 51 signable · signed 0): a refusal whose key is the
   *  same and whose PR facts are only carried is still judged (#47156) — but after the never-judged and really-changed cells. */
  const staleSame = new Set<string>();
  /** JUDGE-COUNTS-HOW-GREENS-CAME: what each sign candidate held when the round was planned · read again only if it is signed. */
  const cameOf = new Map<string, GreenCameFrom>();
  if (rcStats && !opts.signOnly) {
    for (const a of plan.actions) {
      if (a.kind !== 'sign' || decided.has(a.cell)) continue;
      const c = cellsById.get(a.cell);
      if (!c) continue;
      const key = refusalKeyOf(c); const row = refusals.get(a.cell);
      // Even two consecutive carries cannot establish that receipts are unchanged.
      const stale = evidencePrRefs(c.evidence ?? '').some(pr => view.prFacts.get(pr)?.carried);
      const d = row && stale ? 'changed' : refusalDecision(row, key.key, now.getTime(), refusalMaxAgeMs);
      decided.set(a.cell, d);
      cameOf.set(a.cell, greenCame(d, row, key, now.getTime()));
      if (row && stale && row.key === key.key) staleSame.add(a.cell);
      if (d === 'changed' && row) {
        rcStats.changed++;
        for (const part of changedParts(row.parts, key.parts)) rcStats.changedBy[part] = (rcStats.changedBy[part] ?? 0) + 1;
        // JUDGE-DOOR-BLOCK-REPEAT: a carried fact read («changed» with the same key) is no new input — the door stays and trySign
        // compares its fingerprint on the fresh read; only a key that moved opens the door here.
        if (row.key !== key.key && state.door?.[a.cell]) { const { [a.cell]: _opened, ...rest } = state.door; state.door = rest; }
      } else if (d === 'aged') {
        // JUDGE-DOOR-BLOCK-REPEAT: the aged re-judgment is the ONE ceiling for a fix outside the tracked inputs (a PR comment
        // receipt · a fetched head) — it opens the door too, so door_hold_min never outlives it.
        rcStats.aged++;
        if (state.door?.[a.cell]) { const { [a.cell]: _aged, ...rest } = state.door; state.door = rest; }
      }
      else if (d === 'fresh') rcStats.fresh++;
    }
  }
  /** A cell-bound action moves with its cell's rank (a hand answer after a sign with the signed cell) — prerequisites keep their order. */
  const rankOf = (a: Action): number => {
    const id = 'cell' in a ? a.cell : a.kind === 'answer-hand' ? a.afterSign : undefined;
    const d = id ? decided.get(id) : undefined;
    return id && staleSame.has(id) ? 1 : d ? refusalRank(d) : 0;
  };
  const order = valueOrder();
  const actionCell = (a: Action) => 'cell' in a ? a.cell : a.kind === 'answer-hand' ? a.afterSign : undefined;
  // Use the planning snapshot only for order. The signature still checks fresh facts and the proof again.
  const provenNow = (c: CellIn): boolean => { try { return sceneProof(c, view.prFacts).state === 'accepted'; } catch { return false; /* unread: the cell keeps its old place */ } };
  const provenCells = new Set(view.cells.filter(c => c.status === 'yellow' && provenNow(c)).map(c => c.id));
  const provenFirst = (a: Action) => Number(!provenCells.has(actionCell(a) ?? ''));
  // A cut round persists the sign cursor in `signCarry`. Resume those saved signable cells before
  // newly planned work, with everything else of the same cell: a dispute or a refusal stays before its signature.
  // UNCHANGED-REFUSAL-NOT-IN-FRONT (12-28): 480 left-over cells stood in front of every new one, refused ones among them, and by age they would stand there
  // again. A cell refused on the same recorded inputs stands behind the others. A changed input or an accepted proof ends that, and so does twice the
  // longest age of a refusal: a cell whose turn never comes is not left behind for ever.
  const unchangedRefusal = (id: string): boolean => {
    const d = decided.get(id), at = Date.parse(refusals.get(id)?.at ?? '');
    return (d === 'carry' || d === 'aged' || staleSame.has(id)) && !provenCells.has(id) && now.getTime() - at < 2 * refusalMaxAgeMs;
  };
  const behind = new Set([...decided.keys()].filter(unchangedRefusal));
  const resumedSign = new Set([...carry].filter(id => !behind.has(id)));
  const resumedSignFirst = (a: Action) => { const id = actionCell(a) ?? ''; return resumedSign.has(id) ? 0 : behind.has(id) ? 2 : 1; };
  // PROOF-IN-HAND-FIRST (12-28): 112 yellow cells had a finished green scene run and no turn for up to ten hours, between 959 others that had none. A cell
  // whose scene receipt was written after its last refusal, or that was never judged, stands in front. Once judged it is refused on these inputs and
  // goes back, so the front empties itself. Only the order changes; the signature reads and judges as before.
  const proofInHand = new Set(rcStats ? view.cells.flatMap(c => {
    if (c.status !== 'yellow' || !(c.evidence ?? '').split(/\r?\n/u).some(l => l.startsWith(SIM_E4_PREFIX)) || decided.get(c.id) === 'carry') return [];
    const refused = Date.parse(refusals.get(c.id)?.at ?? ''), written = Date.parse(c.updatedAt ?? '');
    return Number.isNaN(refused) || written > refused ? [c.id] : [];
  }) : []);
  const inHandFirst = (a: Action) => Number(!proofInHand.has(actionCell(a) ?? ''));
  // Receipt requests go after the signs, so they never cost one · among them, the ones an earlier tick could not make go first.
  const late = (a: Action): number => (a.kind !== 'pregate-light' ? 0 : a.onMain ? 3 : workCarry.has(actionKey(a)) ? 1 : 2);
  plan.actions.sort((a, b) => {
    const av = plan.values.get(actionCell(a) ?? ''), bv = plan.values.get(actionCell(b) ?? '');
    // Global control actions stay ahead of cell work. All actions of one cell move together.
    return late(a) - late(b) || inHandFirst(a) - inHandFirst(b) || resumedSignFirst(a) - resumedSignFirst(b)
      || (av && bv ? provenFirst(a) - provenFirst(b) || compareValue(av, bv, order) : Number(!!av) - Number(!!bv))
      || rankOf(a) - rankOf(b) || Number(carried(b)) - Number(carried(a));
  });
  /** Record a refusal on these inputs (the cell as judged ⊕ the view's PR facts and scene summaries) — one ledger line. */
  const rememberRefusal = (cellId: string, cell: CellIn | null | undefined, why: string, wait?: RefusalCacheRow['wait'], rowAnswers?: Record<string, string>): void => {
    if (!rcStats || !cell || cell.status !== 'yellow') return;
    const key = refusalKeyOf(cell); const row = refusals.get(cellId);
    const unsure = refusalUnsure({ wait, answers: Object.values(rowAnswers ?? {}), notSeen: ROW_NOT_SEEN });
    if (row && row.why === why && row.wait === wait && !!row.unsure === unsure && refusalDecision(row, key.key, now.getTime(), refusalMaxAgeMs) === 'carry') return;
    const bookkeepingRow = bookkeeping.find(row => row.cell === cellId);
    const next: RefusalCacheRow = { cell: cellId, key: key.key, parts: key.parts, why, wait, ...(unsure ? { unsure: true as const } : {}), at: now.toISOString(), ...(bookkeepingRow ? { bookkeeping: bookkeepingRow } : {}) };
    if (appendRefusalCache(mem.root, next)) { refusals.set(cellId, next); rcStats.written++; }
  };
  const waitForLiveProof = (cell: string, why: string, wait: LiveProofWait, kinds: readonly string[]): void => {
    r.notSigned.push({ cell, why });
    r.liveProof!.push({ cell, wait, kinds });
  };
  const pendingWork: string[] = [];
  const signCarry: string[] = [];
  const deferSign = (cell: string) => { deferredSigns++; signCarry.push(cell); };
  const bookkeeping: BookkeepingRow[] = [];
  const r = { ...empty, bookkeeping, notSigned: [] as Array<{ cell: string; why: string; waitsOn?: readonly number[] }>, gone: [] as string[], planned: plan.actions.length, frozenHands: plan.frozen.size, e4: { ...empty.e4, noCommand: plan.e4.noCommand, cooldown: plan.e4.cooldown, cap: plan.e4.cap, ...(plan.e4.copiedRows ? { copiedRows: plan.e4.copiedRows } : {}), ...(plan.e4.same ? { same: plan.e4.same } : {}) } };
  // JUDGE-READS-OUTSIDE-ITS-SIGNING-TIME: a cell without a kept answer steps out of the line while its scene is read; the cells behind it sign.
  // On 12-27 the line stood for the reader: 0 signed, 350 cells left in one round. At most this many cells are read at the same time.
  const readings = { asked: 0, finished: 0 };
  const readsAtOnce = pv('scene_reads_at_once', Infinity);
  const readingQueue: Array<() => void> = [];
  let readingNow = 0;
  const readAside = async <T>(read: () => Promise<T>): Promise<T> => {
    readings.asked++;
    if (readingNow >= readsAtOnce) await new Promise<void>(go => { readingQueue.push(go); }); else readingNow++;
    try {
      // Every answer is kept on disk: what the sign time cuts off is asked again in the next round, where this cell stands in front.
      if (!signs.hasTime()) throw new TickBudgetExpired();
      const out = await read();
      readings.finished++;
      return out;
    } finally { const next = readingQueue.shift(); if (next) next(); else readingNow--; }
  };
  if (vetoLifted.length) Object.assign(r, { vetoLifted });
  if (level === 'shadow') return r;
  if (ports.prepareSignRoad) {
    // Only the cells this round signs, in the order of their turns: the board holds thousands of yellow cells.
    const byId = new Map(view.cells.map(c => [c.id, c])), next = plan.actions.flatMap(a => a.kind === 'sign' && byId.has(a.cell) ? [byId.get(a.cell)!] : []);
    if (next.length) await measuredAsync('signRoad', () => Promise.resolve(ports.prepareSignRoad!(next, view.prFacts)).then(() => undefined));
  }
  // The signing pass only visits merged PRs. Inspect cited open fleet PRs before that pass.
  if (ports.goalFloorInput) for (const cell of view.cells) {
    if (cell.status !== 'yellow') continue;
    for (const pr of evidencePrRefs(cell.evidence ?? '')) {
      const fact = view.prFacts.get(pr);
      if (!fact || !fact.landedHead) continue;
      if (fact.merged) continue;
      try {
        const source = ports.goalFloorInput(cell.id, fact);
        if (!source) continue;
        const floor = extractGoalFloor(source.goal);
        if (!hasGoalFloor(floor)) continue;
        const decision = await assessCriterionForSign({ cellId: cell.id, criterion: cell.doneCriterion, evidence: [], goalFloor: floor, prDiff: source.diff }, { decompose: undefined, judge: undefined });
        if (!decision.sign && decision.refusalCode === 'goal-floor-miss') {
          ports.goalFloorRefusal?.({ cellId: cell.id, pr, head: fact.landedHead, goal: source.goal, floor, decision });
          r.signRefused.push({ cell: cell.id, why: decision.why });
        }
      } catch (error) {
        r.notSigned.push({ cell: cell.id, why: `goal floor input unavailable: ${String(error)}` });
      }
    }
  }
  const shardDemand = new Set(view.cells.filter(c => c.status === 'yellow' && (!opts.signOnly || opts.signOnly === c.id)).map(c => c.id));
  const stageInputs = ports.stageInputs?.() ?? { evidenceBacklog: 0, cacheHitRatio: null, availableBodies: 0, busyBodies: 0, costLastHour: null };
  const stageDecision = decideJudgeStage({ ...stageInputs, waitingCells: Math.max(new Set([...shardDemand, ...deferredFacts.keys(), ...(view.factsWaiting ?? []).map(c => c.id)]).size, stageInputs.waitingCells ?? 0) }, now.toISOString(), readJudgeStage(mem.root, now.getTime())?.decision.conversion.desired ?? 0);
  recordJudgeStage(mem.root, stageDecision);
  // Ask GUARDIAN only from measured inputs and only when the requested fixed-VM count changes (no mail every tick).
  if (ports.stageInputs && stageDecision.conversion.desired !== stageDecision.previousFixedRequest) {
    ports.post(`judge-stage:${view.version}:${stageDecision.at}`, stageDecision.conversion.to,
      JSON.stringify({ kind: 'judge-stage-fixed-vm-conversion', ...stageDecision }), 'request');
  }
  Object.assign(r, { stageDecision });
  const shards = decisionShards(mem.root, view.version ?? '', opts.eventDemand ?? shardDemand.size, clock, stageDecision.k);
  // Live ticks always have the desk. Never fall back to a local runner on desk failure.
  if (ports.desk) ports = { ...ports, runEvidence: undefined, runSimScene: undefined };
  const recent = (s: ButlerState, at: number) =>
    (s.signTimes ?? Object.values(s.signed).map(Date.parse))
      .filter(t => at - t < 60 * 60_000); // not-policy: rolling hour, including newer concurrent commits
  // The checklist and state.json cannot commit together. Replay the one ordered write
  // against the ledger, using recovery time if the ledger lacks a usable timestamp.
  const readSign = (cell: string, recovery = false) => {
    try { return recovery && ports.recoverCell ? ports.recoverCell(cell) : ports.readCell(cell); }
    catch (error) {
      if (error instanceof TickBudgetExpired) throw error;
      return null;
    }
  };
  persist(fresh => {
    fresh.signTimes = recent(fresh, tickStartMs);
    const pending = fresh.pendingSign;
    if (!pending) return;
    const recovered = readSign(pending.cell, true);
    if (!recovered) {
      mem.appendCase(kase('verify-failed', pending.cell, 'Sign recovery awaiting ledger read-back', now));
      return;
    }
    if (recovered.status === 'green' && recovered.updatedBy?.toUpperCase() === BUTLER_SEAT) {
      const at = Date.parse(recovered.updatedAt ?? '');
      const completed = at >= pending.started && at <= tickStartMs ? at : tickStartMs;
      if (tickStartMs - completed < 60 * 60_000) fresh.signTimes.push(completed); // not-policy: rolling hour
    } else if (pending.token && shards.writing(pending.token)) return; // Yellow can still be the pre-write snapshot.
    delete fresh.pendingSign;
  });
  const guards = loadSelfAuthority('tc', 'judge-sign')?.guards;
  if (!guards) throw new Error('Missing judge-sign authority');
  // The single durable write slot stays reserved until a definite read.
  const usedSigns = () => (state.signTimes?.length ?? 0) + Number(!!state.pendingSign);
  let signBudget = judgeCap('judge-sign', guards, opts.signOnly ? Number(signing.has(opts.signOnly)) : signing.size,
    judgeRoom(mem.root), usedSigns());
  const orders = opts.signOnly ? [] : ports.signOrders?.pending() ?? [];
  const policy = std?.signRefusal;
  const recordRefusal = (row: Case, why: string) => {
    const code = refusalCode(policy, why);
    mem.appendCase({ ...row, code });
    countRefusal(state, policy, code, row.subject, now.getTime());
  };
  startSigning();
  const prelude = signs.slice(pv('tick_prelude_budget_sec', Infinity) * 1000); // not-policy: unit conversion
  const fromCursor = <T>(items: readonly T[], matches: (item: T) => boolean): readonly T[] => {
    const start = items.findIndex(matches);
    return start > 0 ? [...items.slice(start), ...items.slice(0, start)] : items;
  };
  const linked = new Set<string>();
  const links = ports.simLinks;
  const linkCells = links ? fromCursor(links.cells(), id => id === state.simLinkCursor) : [];
  if (!opts.signOnly) delete state.simLinkCursor;
  if (links) for (const id of linkCells) {
    if (opts.signOnly && id !== opts.signOnly) continue;
    try {
      if (roomMs() <= 0 || !prelude.hasTime()) throw new TickBudgetExpired();
      const cell = withTickBudget(prelude, () => ports.readCell(id));
      if (!cell || !['yellow', 'green'].includes(cell.status) || state.reversed[id] ||
          (cell.status === 'yellow' && isIndependentJudge(cell.updatedBy)) || namedByHold(view.holds, id, now)) continue;
      const hold = view.recovery;
      if (hold && recoveryCovers(hold, id, evidencePrRefs(cell.evidence ?? ''))) continue;
      const line = withTickBudget(prelude, () => links.line(cell, ports.freshFacts(cell)));
      if (!line) continue;
      links.append(cell, line);
      linked.add(id);
      mem.appendCase(kase('sim-run', id, line, now, [`cell:${id}`]));
    } catch (e) {
      if (e instanceof TickBudgetExpired) {
        if (!opts.signOnly) state.simLinkCursor = id;
        partial = true;
        break;
      }
      mem.appendCase(kase('verify-failed', id, `sim E4 append: ${String(e).slice(0, 160)}`, now, [`cell:${id}`]));
    }
  }
  // GATE-DESK harvest: the jobs submitted on earlier ticks that ended — receipts are already on the cell (E4 line) / in the sim
  // root (summary), so the signing below reads them fresh. A result of an old build / an old PR head is set aside (never signs);
  // a lost or timed-out job is submitted again once (the desk's max_attempts); a second loss is a case for the cell's owner.
  const deskFailKey = (kind: 'e4-evidence' | 'sim-scene', cellId: string): string => `desk-fail:${selfRunKey(kind === 'sim-scene' ? 'sim-run' : 'e4', cellId, view.build)}`;
  const desk = { submitted: 0, reused: 0, collected: 0, done: 0, failed: 0, lost: 0, stale: 0, resubmitted: 0 };
  if (ports.desk) {
    let got: readonly DeskJobView[] = [];
    try { got = ports.desk.collect(); } catch (e) { mem.appendCase(kase('verify-failed', 'gate-desk', `collect: ${(e instanceof Error ? e.message : String(e)).slice(0, 160)}`, now)); }
    for (const j of got) {
      desk.collected++;
      const subject = j.params.cell || j.key;
      const caseKind: Case['kind'] = j.kind === 'sim-scene' ? 'sim-run' : j.kind === 'pregate-light' ? 'pregate-light' : 'e4-run';
      const jobKind: 'e4-evidence' | 'sim-scene' = j.kind === 'sim-scene' ? 'sim-scene' : 'e4-evidence';
      const fact = j.kind === 'sim-scene' || j.kind === 'pregate-light' ? view.prFacts.get(Number(j.params.pr)) : undefined;
      const stale = j.kind === 'e4-evidence' ? !!view.build && j.params.build !== view.build
        : !j.params.on_main && !!fact?.landedHead && !(fact.landedHead.startsWith(j.params.head ?? '') || (j.params.head ?? '').startsWith(fact.landedHead));
      const what = j.kind === 'sim-scene' ? `${j.params.world}/${j.params.scene} #${j.params.pr}@${(j.params.head ?? '').slice(0, 12)}`
        : j.kind === 'pregate-light' ? `pregate-light #${j.params.pr}@${(j.params.head ?? '').slice(0, 12)}`
        : `E4 @${(j.params.build ?? '').slice(0, 12)}`;
      if (stale) { desk.stale++; mem.appendCase(kase(caseKind, subject, `의뢰 ${j.key} ${what} — 지금 빌드/head 가 아니라 버림(서명 근거 아님)`, now, [`job:${j.key}`])); continue; }
      const reason = `${j.result?.why ?? ''} ${j.result?.outTail ?? ''}`.trim();
      let absentHere = false;
      const module = j.params.world && j.params.scene ? sceneModule(j.params.world, j.params.scene) : null;
      if (j.kind === 'sim-scene' && j.status === 'done' && j.result?.rc !== 0 && module && ports.simSourceAt && j.params.head && j.params.pr) {
        try { absentHere = ports.simSourceAt(j.params.head, module, Number(j.params.pr)) === null; } catch { /* keep the desk outcome */ }
      }
      let headRefusal = false;
      if (/not this head's PR-own change/iu.test(reason)) headRefusal = true;
      if (/head [a-f0-9]+ unreadable/iu.test(reason)) headRefusal = true;
      if (/scene (?:is )?(?:missing|not found|absent) (?:at|in) (?:this |the )?(?:head|commit)/iu.test(reason)) headRefusal = true;
      let terminalRefusal = j.status !== 'cancelled';
      if (j.status === 'done' && j.result?.rc !== -1) terminalRefusal = false;
      const cannotRunHere = absentHere || (j.kind === 'sim-scene' && terminalRefusal && headRefusal);
      if (cannotRunHere && j.params.cell && j.params.world && j.params.scene && j.params.pr && j.params.head) {
        const hash = j.params.scene_text_hash;
        if (hash) {
          state.sent[sceneHomeHashKey(j.params.cell, j.params.world, j.params.scene, j.params.pr, j.params.head, hash)] = absentHere ? `Scene is absent from this head: ${reason}` : reason;
          sceneRequests.addHome(j.params.cell, j.params.world, j.params.scene);
          delete state.sent[selfRunKey('sim-run', j.params.cell, view.build)];
          decided.set(j.params.cell, 'changed');
          if (state.door?.[j.params.cell]) { const { [j.params.cell]: _old, ...rest } = state.door; state.door = rest; }
          mem.appendCase(kase(caseKind, subject, `Scene home #${j.params.pr} cannot run: ${reason}`, now, [`job:${j.key}`]));
          persist();
          continue;
        }
      }
      // JUDGE-SIM-INFRA-ERROR-NOT-REFUSAL: the host a scene ran on — an infra-only result is re-run AWAY from these hosts
      if (j.kind === 'sim-scene' && j.host && j.params.scene && j.params.pr && j.params.head) {
        const hk = simHostKey(j.params.scene, j.params.pr, j.params.head);
        const seen = (state.sent[hk] ?? '').split(',').filter(Boolean);
        if (!seen.includes(j.host)) state.sent[hk] = [...seen, j.host].join(',');
      }
      // an infra retry's result is in — the card (past retry_max) may now be decided on it
      if (j.kind === 'sim-scene' && j.params.infra_retry && j.params.cell && j.params.scene && j.params.head) delete state.sent[simInfraPendingKey(j.params.cell, j.params.scene, j.params.head)];
      if (j.status === 'done') {
        const ended = jobKind === 'e4-evidence' ? cellsById.get(subject) : undefined;
        if (ended) state.sent[endKey(subject)] = JSON.stringify(afterRun(parseEnding(state.sent[endKey(subject)]), e4Reads(ended, j.params.build), endOf(j.result?.rc ?? -1, `${j.result?.outTail ?? ''}`), now.toISOString(), stand));
        desk.done++; r.e4.tried++; if (j.result?.rc === 0) { r.e4.ok++; delete state.sent[deskFailKey(jobKind, subject)]; } else { r.e4.fail++; state.sent[deskFailKey(jobKind, subject)] = `의뢰 ${j.key} rc ${j.result?.rc ?? '-'}`; }
        mem.appendCase(kase(caseKind, subject, `의뢰 ${j.key} ${what} @${j.host ?? '?'} rc ${j.result?.rc ?? '-'} — ${(j.result?.outTail ?? '').slice(-160)}`, now, [`job:${j.key}`, ...(j.result?.receiptPath ? [`receipt:${j.result.receiptPath}`] : [])]));
        continue;
      }
      if (j.status === 'cancelled') continue;
      if (j.status === 'lost') desk.lost++; else desk.failed++;
      let again: ReturnType<DeskPort['submit']> | null = null;
      try { again = ports.desk.submit(j.kind as DeskJobKind, j.params); } catch { again = null; }
      if (again?.requeued) { desk.resubmitted++; delete state.sent[deskFailKey(jobKind, subject)]; mem.appendCase(kase(caseKind, subject, `의뢰 ${j.key} ${what} ${j.status}(${j.result?.why ?? '?'}) → 재의뢰 ${again.attempt}회째`, now, [`job:${j.key}`])); }
      else { r.e4.fail++; state.sent[deskFailKey(jobKind, subject)] = `의뢰 ${j.key} ${j.status}(${j.result?.why ?? '?'}) 재의뢰 상한`; mem.appendCase(kase('verify-failed', subject, `의뢰 ${j.key} ${what} ${j.status}(${j.result?.why ?? '?'}) — 재의뢰 상한(${j.attempt}회) · 칸 주인에게 남은 실행 요청`, now, [`job:${j.key}`])); }
    }
  }
  /** Requests the desk took in this tick · each lane has the whole cap. */
  const asked = { receipts: 0, runs: 0 };
  /** GATE-DESK submit: one job (idempotent) — the note for the case line, or null when this tick's submit cap is spent. */
  const deskSubmit = (kind: DeskJobKind, params: Record<string, string>): string | null => {
    if (!ports.desk) return null;
    // JUDGE-RECEIPT-OWN-ROOM (12-23): receipt requests go last, and the runs before them had used the whole cap on every tick.
    const lane = kind === 'pregate-light' ? 'receipts' : 'runs';
    if (asked[lane] >= pv('desk_submit_per_tick', 40)) return null;
    try {
      // A finished job is deduped by cell/build. Only a new input token reopens it.
      if (kind === 'e4-evidence' && params.cell) params = { ...params, regate: e4Inputs(params.cell) };
      if (kind === 'sim-scene' && params.world && params.scene && !params.scene_text_hash) {
        const text = mainSceneText(params.world, params.scene);
        if (text !== null) params = { ...params, scene_text_hash: sceneHash(text) };
      }
      // SCENE-TOOL-ROUTED-BEFORE-RUN: the pack row's executables ride on the job before the desk picks a host.
      // An unreadable pack is not «no tools» — the desk must not place the scene on a host that was never checked.
      if (kind === 'sim-scene' && params.world && params.scene && params.required_tools === undefined) {
        const tools = sceneTools(params.world, params.scene);
        if (tools === null) return `의뢰 실패 — scene tools unread: ${params.world}/${params.scene}`;
        if (tools.length) params = { ...params, required_tools: tools.join(',') };
      }
      const promise = kind === 'sim-scene' && params.cell ? cellsById.get(params.cell)?.contract : undefined;
      if (promise) params = { ...params, contract_hash: contractHash(promise) };
      const s = ports.desk.submit(kind, params);
      if (s.reason?.startsWith('red-wait')) { // it took no place of this round
        const where = `${params.world}/${params.scene}`, head = `#${params.pr}@${String(params.head).slice(0, 12)}`, told = `head-lacks:${params.cell}:${where}:${head}`;
        if (s.reason === HEAD_WAIT && params.cell && !state.sent[told]
          && ports.desk.noteCell?.(params.cell, `${where} waits for a new head of #${params.pr}: its run says that the implementation is not in ${head}`)) state.sent[told] = now.toISOString();
        return `${where} waits after its reds at ${head}`;
      }
      if (kind === 'pregate-light' && s.reused && s.status !== 'queued' && s.status !== 'running') return null;
      asked[lane]++; // only a request the desk took
      if (s.reused) desk.reused++; else desk.submitted++;
      // A still-running job has not accepted the changed inputs. Retry after collection.
      if (kind === 'e4-evidence' && s.reused && params.cell && e4Changed(cellsById.get(params.cell)!)) return null;
      return `의뢰 ${s.key} ${s.reused ? `진행 중(${s.status})` : '접수'}`;
    } catch (e) {
      if (kind === 'e4-evidence') {
        mem.appendCase(kase('verify-failed', params.cell ?? kind, String(e).slice(0, 160), now));
        return null;
      }
      if (params.on_main || kind === 'pregate-light') return null;
      return `의뢰 실패 — ${(e instanceof Error ? e.message : String(e)).slice(0, 120)}`;
    }
  };
  /** GATE-DESK-PREGATE-LIGHT-KIND: ask the desk for the receipt of a landed pull request, at its head or on main. False = the desk did not take it. */
  const askReceipt = (a: ReceiptAsk): boolean => {
    if (!ports.desk) return false;
    const prHead = `${a.pr}:${a.head.slice(0, 12)}`;
    const note = deskSubmit('pregate-light', { pr: String(a.pr), head: a.head, cell: a.cell, merged: 'true', ...(a.regate ? { regate: a.regate } : {}), ...(a.landing ? { landing: a.landing } : {}), ...(a.onMain ? { main: a.onMain, on_main: a.onMain, scenes: (a.scenes ?? []).join(',') } : {}) });
    if (note !== null) {
      if (a.onMain) state.sent[`main-receipt:${a.pr}:${a.head}:${a.onMain}`] = now.toISOString();
      else state.sent[selfRunKey('pregate-light', prHead, view.build)] = now.toISOString();
      if (a.regate) state.sent[`remeasure:${prHead}:${a.regate}`] = now.toISOString();
      mem.appendCase(kase('pregate-light', a.cell, a.onMain ? `measured on main ${a.onMain.slice(0, 12)} #${a.pr}@${a.head.slice(0, 12)} → ${note}` : `같은 head 영수 ${a.regate ? '빨강 — 다시 잼' : '없음'} #${a.pr}@${a.head.slice(0, 12)} → ${note}`, now, [`cell:${a.cell}`, `pr:${a.pr}`])); // source: #55185
    }
    return note !== null;
  };
  const green = new Set(view.cells.filter(c => c.status === 'green' || c.status === 'done').map(c => c.id.toUpperCase()));
  // Transport loss leaves no summary. Revisit the terminal row even after collection or a cached refusal.
  const waiting = new Set<string>();
  for (const j of ports.desk?.transportScenes?.() ?? []) {
    const { cell, head, pr, version } = j.params;
    if (!cell || (opts.signOnly && opts.signOnly !== cell) || green.has(cell.toUpperCase()) || !view.cells.some(c => c.id === cell) || (version && version !== view.version)
      || view.prFacts.get(Number(pr))?.landedHead !== head) continue;
    waiting.add(cell);
    if (j.status === 'queued' || j.status === 'running') { r.notSigned.push({ cell, why: `Scene transport retry pending: ${j.key}` }); continue; }
    const card = `sim-infra-card:${cell}:${head.slice(0, 12)}`;
    const key = `transport:${j.key}:${j.attempt}`;
    const bodies = ports.desk?.sceneBodies?.();
    if (!state.sent[card] && ports.post(card, loadSimEvidencePolicy().infra.cardTo,
      `No measurement for ${cell} on ${j.host}: ${j.result?.why}. Restore scene capacity for ${j.key}.`, 'request') !== null) state.sent[card] = now.toISOString();
    if (bodies) {
      const previous = state.sent[key]?.split(',');
      if (previous && bodies.some(h => !previous.includes(h))) deskSubmit('sim-scene', { ...j.params, infra_retry: key });
      else state.sent[key] = bodies.join(',');
    }
    r.notSigned.push({ cell, why: `Scene transport failed: ${j.key}` });
  }
  // JUDGE-NOT-OVERSTRICT: the criterion path's policy once per tick (judging.yaml)
  const signPolicy = loadJudgingSignPolicy();
  const L0 = std?.l0 ?? L0_UNREADABLE;
  // AUTHOR-RESOLVE + QA-UP-JUDGE-SIGN-REFUSED-B5545E: a refusal / request about a cell goes to the PR's writer (body/branch),
  // then cell writer, then non-L0 cell owner, then DSP — never bypassing coordinators straight to OP (L0).
  const writerRules = ports.writerRules ?? liveWriterRules();
  const writerOfCell = (cellId: string, cell?: CellIn | null, facts?: ReadonlyMap<number, PrFacts>): WriterPick => {
    const c = cell ?? view.cells.find(x => x.id === cellId) ?? null;
    // CELL-WRITER-LEASE-LEDGER (main #42112): the active nexus lease seat overrides a stale/absent checklist
    // writer before the checklist/owner fallback rungs — folded into the cell-writer rung of the chain below.
    let leasedSeat: string | undefined;
    try { leasedSeat = ports.leaseOf?.(cellId); } catch { leasedSeat = undefined; }
    // AUTHOR-RESOLVE + QA-UP-JUDGE-SIGN-REFUSED-B5545E: a refusal / request about a cell goes to the PR's writer
    // (body/branch, skipping L0), then cell writer (the lease above), then non-L0 cell owner, then DSP.
    const effectiveCell = leasedSeat ? ({ ...(c ?? {}), writerSeat: leasedSeat } as unknown as CellIn) : c;
    return resolveJudgeRefusalOwner(effectiveCell, facts ?? view.prFacts, writerRules, L0);
  };
  const toExtra = (w: WriterPick): Record<string, unknown> => ({ to: w.seat, toBasis: w.basis, toPath: w.path });
  // A proof that waits for a change is said once, with what is still missing, to the one who can give it. Its turn is free for a cell that never had one.
  let told = 0;
  for (const id of plan.e4.sameCells) {
    const cell = cellsById.get(id), last = parseEnding(state.sent[endKey(id)]), wait = cell && e4Same(cell);
    if (!cell || !last || !wait) continue;
    const key = `e4-waits:${id}:${last.first}`;
    if (state.sent[key] || told >= SAID_PER_ROUND) continue;
    const verdict = plan.verdicts.get(id), lacks = verdict?.kind === 'missing' ? verdict.why : '';
    if (ports.post(key, writerOfCell(id, cell).seat, `[judge] ${id}: ${wait}.${lacks ? ` Still missing: ${lacks}` : ''}`, 'request') !== null) { state.sent[key] = now.toISOString(); told++; }
  }
  /** QA-UP-JUDGE-SIGN-REFUSED-B5545E: deduplicate sign-refused / sign-deferred cases per cell + reason fingerprint (matches not-signed). */
  const appendRefusalCase = (kind: 'sign-refused' | 'sign-deferred', cellId: string, why: string, extra?: Record<string, unknown>, fingerprintWhy = why): void => {
    const key = `${kind}:${cellId}`;
    const fp = new Bun.CryptoHasher('sha256').update(JSON.stringify([fingerprintWhy, extra?.rowAnswers ?? null])).digest('hex').slice(0, 12);
    if (state.sent[key]?.endsWith(`#${fp}`)) return;
    state.sent[key] = `${now.toISOString()}#${fp}`;
    const row = kase(kind, cellId, why, now, undefined, { ...extra, tier: plan.values.get(cellId)?.tier });
    if (kind === 'sign-refused') recordRefusal(row, fingerprintWhy);
    else mem.appendCase(row);
  };
  const signCapped = (cell: string, grant?: CellGrant): boolean => {
    if (grant) {
      let reserved = false;
      persist(fresh => {
        const started = clock();
        fresh.signTimes = recent(fresh, started);
        // Elastic demand is incremental. Another tick's charge raises the
        // demand-based cap too, up to the shared policy ceiling.
        signBudget = judgeCap('judge-sign', guards, signBudget.demand, signBudget.room,
          fresh.signTimes.length + Number(!!fresh.pendingSign));
        if (fresh.pendingSign || signBudget.used >= signBudget.cap) return;
        fresh.pendingSign = { cell, started, token: grant.token };
        reserved = true;
      });
      if (reserved) return false;
    } else if (!state.pendingSign && usedSigns() < signBudget.cap) return false;
    const used = usedSigns();
    deferSign(cell);
    const why = used >= signBudget.cap ? 'Hourly sign ceiling reached' : 'Awaiting previous sign confirmation';
    appendRefusalCase('sign-deferred', cell, why, { signBudget: { ...signBudget, used } });
    return true;
  };
  const ownerOf = (cellId: string): string | null => { const o = view.cells.find(c => c.id === cellId)?.owner ?? ports.readCell(cellId)?.owner; return o ? o.split('/')[0]! : null; };
  /** One L0 card for a case outside the table (or the table unreadable) — key-idempotent. */
  const l0Card = (key: string, subject: string, facts: string): number | null => {
    const d = std ? decideStanding({ kind: 'unknown', subject, facts }, std) : null;
    const body = d && d.act === 'card' ? cardBody(d.card) : `[판정 집사 → ${L0} · 정책 밖] ${subject}\n사실: ${facts}${stdErr ? ` · 기준 표 판독 실패(${stdErr})` : ''}`;
    const id = ports.post(key, L0, body, 'request');
    if (id !== null) mem.appendCase(kase('standard-card', subject, facts.slice(0, 200), now, [`msg:${id}`]));
    return id;
  };
  // NO-GREEN-IS-SAID (12-28: 88 minutes without a green, seen by a person): one card for each hour of silence, with what the last round did.
  const silenceMin = pv('green_silence_alarm_min', 0);
  if (silenceMin > 0 && level === 'live') {
    const signedAt = Object.values(state.signed).map(at => Date.parse(at)).filter(Number.isFinite).reduce((a, b) => Math.max(a, b), 0);
    const known = Math.max(signedAt, Date.parse(state.lastGreenAt ?? '') || 0) || now.getTime();
    state.lastGreenAt = new Date(known).toISOString();
    const quiet = Math.floor((now.getTime() - known) / 60_000), key = `no-green:${state.lastGreenAt}:${Math.floor(quiet / 60)}`; // not-policy: unit conversion, one card an hour
    if (quiet >= silenceMin && !state.sent[key]) {
      const l = state.lastRound;
      const id = l0Card(key, 'NO-GREEN', `no cell turned green for ${quiet} min (last ${state.lastGreenAt.slice(11, 16)}Z). ${l ? `Last round ${l.at.slice(11, 16)}Z: ${l.candidates} to sign, ${l.signed} signed, ${l.refused} refused, ${l.outOfTime} out of time, ${l.factsWait} waiting for PR facts, ${l.scenesAsked} scene runs asked for, ${l.scenesOwed} still owed` : 'No finished round is on record'}`);
      if (id !== null) state.sent[key] = now.toISOString();
    }
  }
  if (loans?.open.length && cellProofs) {
    try {
      const settled = settleLoans({ root: loanRoot(), now, version: view.version ?? '', status: (id, at) => at === view.version || !ports.statusOn ? ports.readCell(id)?.status : ports.statusOn(id, at), measured: cellProofs.measured,
        // The judge takes back its own loan: nobody disputed the signature, so the next proof is judged from the start.
        setBack: (id, line, at) => { ports.setBack!(id, line, at); if (at === view.version) for (const field of ['signed', 'signedFp', 'reversed', 'vetoFp', 'vetoUndoFirst', 'vetoContentFp'] as const) delete state[field]?.[id]; },
        call: (mark, red, of) => { l0Card(`signed-without-a-run:${mark}`, 'SIGN-WITHOUT-A-NEW-RUN', `${red} of the last ${of} cells signed without a new run were red when measured. No cell is signed that way until SCENE-PROOF-SIGN-WITHOUT-A-NEW-RUN-OK @${mark} is written.`); } });
      if (settled.green.length + settled.red.length + settled.late.length + settled.errors.length) Object.assign(r, { withoutARun: settled });
    } catch (e) { Object.assign(r, { withoutARun: { errors: [e instanceof Error ? e.message : String(e)] } }); }
  }
  if (uncalledUnread) Object.assign(r, { reach: `reach list not measured: ${uncalledUnread}` });
  if (nightUnread) Object.assign(r, { nightReds: `not read: ${nightUnread}` });
  if (loans?.behind.length && cellProofs && ports.openMainRed) try {
    const behind = settleBehind({ root: loanRoot(), now, status: (id, at) => at === view.version || !ports.statusOn ? ports.readCell(id)?.status : ports.statusOn(id, at), ran: (id, since, main) => cellProofs.measured(id, since, main, true),
      repair: id => {
        const cell = ports.readCell(id), contract = cell && contractOf(cell), scenes = contract ? promiseScenes(contract) : [], pr = evidencePrRefs(cell?.evidence ?? '').at(-1) ?? 0;
        if (!scenes.length) throw new Error('no scene of its promise can be named for the repair');
        for (const ref of scenes) { const [world, scene] = ref.split('/'); if (!ports.openMainRed!({ scene: scene!, world: world!, pr, head: reviewContext?.main ?? '', verdicts: ['red'], reasons: [`${id} was signed on the receipt of its pull request, and the run behind it was red`], basis: ['main-run-behind-signature'] }, id)) throw new Error(`the repair of ${ref} could not be opened`); }
      } });
    if (behind.red.length + behind.green.length + behind.unmeasured.length + behind.errors.length) Object.assign(r, { behind });
  } catch (e) { Object.assign(r, { behind: { errors: [e instanceof Error ? e.message : String(e)] } }); }
  /** A security-4 verdict by the standard: real defect → veto HOLD (sign 0) + ONE L0 card · unreviewed path → the author's review. */
  /** Returns the mail id (null = none sent) or 'loop' — the security-only judgment is with the review loop: the cell is NOT marked
   *  escalated, so the next tick re-judges it on the review's result (veto HOLD ⊕ OP card, or signed). */
  const standSecurity = (cellId: string, v: Extract<Verdict, { kind: 'security' }>, key: string): number | null | 'loop' => {
    if (!std) return l0Card(key, cellId, v.why);
    const c: StandardCase = { kind: 'security', cell: cellId, pr: v.prs?.[0] ?? 0, owner: ownerOf(cellId), findings: v.findings ?? [], terraVerdict: null };
    const d = decideStanding(c, std);
    if (d.act === 'veto') {
      let hold = ''; const held = view.holds.find(h => h.state === 'active' && Date.parse(h.expiresAt) > now.getTime() && h.cells.includes(cellId.toUpperCase()));
      if (held) hold = held.id;
      else if (ports.holdVeto) { try { hold = ports.holdVeto({ ...d.hold, policy: VETO_POLICY_ROW }); } catch (e) { hold = `HOLD 실패: ${(e instanceof Error ? e.message : String(e)).slice(0, 80)}`; } }
      else hold = 'HOLD 문 없음';
      const id = ports.post(key, d.card.to, `${cardBody(d.card)}\nHOLD: ${hold}`, 'request');
      mem.appendCase(kase('standard-veto', cellId, `${d.hold.reason} · ${hold}`, now, [...(/^H-\d+$/u.test(hold) ? [`hold:${hold}`] : []), ...(id !== null ? [`msg:${id}`] : [])]));
      return id;
    }
    if (d.act === 'review') {
      // JUD-KINGDOM-LOOP-TAKEOVER: the security-only judgment goes to the review loop (independent model · review-mix independence) —
      // no author mail, no judge tab. The door missing / failing → the author's review command (the old path, below).
      const pr = v.prs?.[0] ?? 0; const head = view.prFacts.get(pr)?.landedHead ?? null;
      if (d.loop && ports.requestSecurityReview && pr && head) {
        const askedKey = `security-review:${cellId}`; const ref = `${pr}@${head.slice(0, 12)}`;
        // asked every tick (the ledger keeps it idempotent and re-opens a request whose last run reviewed nothing) — one case per head
        let ledgerId: string | null = null;
        try { ledgerId = ports.requestSecurityReview({ pr, head, cell: cellId, scope: d.loop.scope }); } catch { ledgerId = null; }
        if (ledgerId && state.sent[askedKey]?.endsWith(` ${ref}`)) return 'loop';
        if (ledgerId) {
          state.sent[askedKey] = `${now.toISOString()} ${ref}`;
          mem.appendCase(kase('standard-review', cellId, `${d.loop.to} · ${d.loop.scope} #${ref} · ${d.line}`.slice(0, 300), now, [`review:${ref}`]));
          return 'loop'; // no mail — the review loop answers through the ledger
        }
      }
      // A legacy escalation must not suppress a ledger request or repeat fallback mail.
      if (state.sent[key]) return null;
      const line = d.loop ? `보안 4종 경로 · 리뷰 루프 요청 문 없음/실패 → 작성자 리뷰 (judge-standards security4.unreviewed)` : d.line;
      const id = ports.post(key, d.to, `[판정 집사 · 보안 4종 리뷰] ${cellId}: ${v.why}. 리뷰: ${d.command} — PASS/WARN·보안 지적 0 이면 다음 틱에 자동 서명(서명 줄에 리뷰 판정). ${line}`, 'request');
      mem.appendCase(kase('standard-review', cellId, `${d.to} · ${d.command}`, now, id !== null ? [`msg:${id}`] : []));
      return id;
    }
    return l0Card(key, cellId, `${v.why} — 표 결정 ${d.act}`);
  };
  // JUD-LOOP-STANDARDS: a veto HOLD this butler added closes itself once its cell carries no real defect any more
  if (ports.liftPolicyHold) for (const h of view.holds) {
    if (!work.hasTime()) { partial = true; break; }
    if (h.state !== 'active' || h.policy !== VETO_POLICY_ROW || h.createdBy !== BUTLER_SEAT) continue;
    const open = h.cells.some(cell => { const v = plan.verdicts.get(cell) ?? (() => { const c = view.cells.find(x => x.id.toUpperCase() === cell); return c ? judgeCell(c, view.prFacts) : undefined; })(); return v?.kind === 'security' && !!v.findings?.length; });
    if (open) continue;
    try { ports.liftPolicyHold(h.id, `실결함 0 — ${h.cells.join(',')} 에 보안 4종 지적 없음 (judge-standards veto.hold.unlock)`); r.expired.push(h.id); mem.appendCase(kase('standard-lift', h.id, `${h.cells.join(',')} 실결함 0`, now, [`hold:${h.id}`])); }
    catch (e) { mem.appendCase(kase('verify-failed', h.id, `policy HOLD lift: ${e instanceof Error ? e.message : String(e)}`, now)); }
  }
  // SUPERVISORS-EXECUTE-NOT-PROPOSE: the butler's own evidence runs this tick (E4 ⊕ named scenes) share one cap (agent.yaml policies)
  let selfRuns = plan.e4.candidates;
  const runsCap = pv('e4_runs_per_tick', E4_RUNS_PER_TICK);
  // JUDGE-DOOR-BLOCK-REPEAT: the door holds an unchanged refusal for its own window (agent.yaml door_hold_min) — no longer the
  // self-run retry window (60 min re-judged every unchanged cell 6× per 6 h) · absent = the retry window (bodies outside v3).
  const doorHoldMs = ports.doorHoldMs ?? pv('door_hold_min', retryMs / 60_000) * 60_000; // not-policy: unit conversion
  if (state.door) state.door = pruneDoor(state.door, new Set(view.cells.filter(c => c.status === 'yellow').map(c => c.id)), now.getTime(), doorHoldMs);
  /** The run the criterion asks for, executed by the butler (cap · once per retry window per cell) — the new assessment, or the
   *  reason it did not run / did not close it. An E4 run writes the cell's evidence → the sign waits for the next tick's fresh read. */
  // JUDGE-NAMES-WHAT-THE-PROOF-LACKS (12-31): 62 of 69 cells were told «waiting for a scene run on main» although nobody would ask for one again.
  type MainRun = { readonly world: string; readonly scene: string };
  const mainAsks = (cell: string, run: MainRun, text: string): { prefix: string; asks: [string, string][] } => {
    const prefix = `scene-on-main:${cell}:${run.world}/${run.scene}:${sceneHash(text).slice(0, 12)}:`; // not-policy: length of a short name
    return { prefix, asks: Object.entries(state.sent).filter(([key]) => key.startsWith(prefix)) };
  };
  const wideKey = (run: MainRun, text: string): string => `scene-wide:${run.world}/${run.scene}:${sceneHash(text).slice(0, 12)}`; // not-policy: length of a short name
  /** Why no further run on main is asked for · null = one is on the way or may still be asked for. */
  const mainRoadEnds = (cell: string, run: MainRun): string | null => {
    const text = mainSceneText(run.world, run.scene);
    if (text === null) return null;
    if (state.sent[wideKey(run, text)]) return `${run.scene} runs more than ${pv('scene_on_main_files_max', Infinity)} files, and main changes one of them before its run can be read`;
    const { asks } = mainAsks(cell, run, text);
    return asks.length >= pv('scene_on_main_try_max', 3) && asks.every(([, at]) => now.getTime() - Date.parse(at) >= retryMs) ? `${asks.length} runs of ${run.scene} on main did not count` : null;
  };
  const mainRunNote = (cellId: string, cell: CellIn, runs: readonly MainRun[]): string => {
    const ends = runs.map(run => mainRoadEnds(cellId, run));
    if (ends.some(end => end === null)) return 'Waiting for a scene run on main';
    const proof = sceneProof(cell, view.prFacts);
    return `No run on main is asked for (${[...new Set(ends)].join(' · ')}). This cell needs its scene proof: ${proof.state === 'waits' || proof.state === 'refused' ? proof.why : 'it has not been measured yet'}`;
  };
  const DESK_LIMIT_NOTE = '접수처 의뢰 상한 — 다음 틱';
  const selfRun = (cellId: string, cell: CellIn, sim: Extract<ReturnType<typeof assessSimEvidence>, { need: 'missing' }>, prs: Parameters<typeof assessSimEvidence>[0]['prs'], ledgerHead?: string): { sim: ReturnType<typeof assessSimEvidence>; note: string } => {
    if (sim.supplyScenes?.length && !sim.runs?.scenes.length) return { sim, note: 'Waiting for a scene supply PR' };
    if (sim.mainRuns?.length && !sim.runs?.scenes.length) return { sim, note: mainRunNote(cellId, cell, sim.mainRuns) }; // asked for before the sign line, a few a round
    const key = selfRunKey('sim-run', cellId, view.build);
    const inputsKey = `scene-inputs:${cellId}`;
    const inputs = sim.runs ? JSON.stringify([prs.map(p => [p.pr, p.head]), sim.runs.scenes.map(s => {
      const text = mainSceneText(s.world, s.scene);
      return [s.world, s.scene, text === null ? null : createHash('sha256').update(text).digest('hex')];
    })]) : '';
    const at = sim.runs && state.sent[inputsKey] && state.sent[inputsKey] !== inputs ? undefined : state.sent[key];
    if (at && (sim.runs || !e4Changed(cell)) && now.getTime() - Date.parse(at) < retryMs) return { sim, note: `자체 실행 ${at.slice(11, 16)}Z 뒤 대기(재시도 창)` };
    if (!ports.desk && selfRuns >= runsCap) return { sim, note: `자체 실행 상한 ${runsCap}/틱 — 다음 틱` }; // GATE-DESK: submits have their own cap
    if (sim.runs?.scenes.length && ports.desk) { // GATE-DESK: submit each scene, collect next tick — no run in this tick
      const { pr, head, scenes } = sim.runs;
      const routes = scenes.map(x => {
        const mainText = mainSceneText(x.world, x.scene);
        const module = sceneModule(x.world, x.scene);
        if (mainText === null || !module || !ports.simSourceAt) return { ...x, pr, head };
        const refused = (p: typeof prs[number]) => p.head ? state.sent[sceneHomeKey(cellId, x.world, x.scene, String(p.pr), p.head, mainText)] : undefined;
        if (!prs.some(refused)) return { ...x, pr, head };
        const order = evidencePrRefs(cell.evidence ?? '');
        const homes = [...prs].sort((a, b) => (order.indexOf(a.pr) < 0 ? order.length : order.indexOf(a.pr)) - (order.indexOf(b.pr) < 0 ? order.length : order.indexOf(b.pr))).filter(p => {
          if (!p.head || refused(p)) return false;
          try {
            if (ports.simSourceAt!(p.head, module, p.pr) !== mainText) return false;
            return true;
          } catch { return false; }
        });
        const next = homes[0];
        if (next?.head) return { ...x, pr: next.pr, head: next.head };
        const reasons = prs.map(p => `#${p.pr}@${p.head?.slice(0, 12) ?? '?'}: ${refused(p) ?? 'does not hold main’s scene text or cannot be read'}`).join('; ');
        return { ...x, pr: 0, head: '', why: `No scene home remains for ${x.world}/${x.scene}: ${reasons}` };
      });
      const exhausted = routes.find(x => 'why' in x);
      const exhaustedWhy = exhausted && 'why' in exhausted ? exhausted.why : undefined;
      const notes = routes.filter(x => !('why' in x)).map(x => deskSubmit('sim-scene', { world: x.world, scene: x.scene, pr: String(x.pr), head: x.head, cell: cellId, ...(view.version && (x.pr === pr ? ledgerHead : view.prFacts.get(x.pr)?.ledgerHead) === x.head ? { version: view.version } : {}) }));
      if (exhaustedWhy) sim = { ...sim, why: `${sim.why} · ${exhaustedWhy}` };
      if (!notes.length) return { sim, note: exhaustedWhy ?? '' };
      if (notes.every(n => n === null)) return { sim, note: `${exhaustedWhy ?? ''} ${DESK_LIMIT_NOTE}` };
      state.sent[inputsKey] = inputs;
      state.sent[key] = now.toISOString();
      return { sim, note: `${exhaustedWhy ? `${exhaustedWhy} · ` : ''}판정 집사가 접수처에 장면 의뢰: ${notes.filter(Boolean).join(' · ')}` };
    }
    if (sim.runs?.scenes.length && ports.runSimScene) {
      if (!runAllowed()) return { sim, note: `틱 예산 ${budgetSec}s 소진 — 다음 틱` };
      state.sent[key] = now.toISOString(); selfRuns++; persist();
      const outs: Array<(typeof sim.runs.scenes)[number] & { run: { rc: number; out: string } }> = [];
      for (const x of sim.runs.scenes) {
        if (outs.length && roomMs() < floorMs) { deferredRuns++; break; } // the rest of the scenes: next tick (receipts are per scene)
        outs.push({ ...x, run: ports.runSimScene!(x.world, x.scene, sim.runs!.pr, sim.runs!.head, Math.floor(roomMs())) });
      }
      for (const o of outs) { r.e4.tried++; if (o.run.rc === 0) r.e4.ok++; else r.e4.fail++; mem.appendCase(kase('sim-run', cellId, `${o.world}/${o.scene} #${sim.runs.pr}@${sim.runs.head.slice(0, 12)} rc ${o.run.rc} — ${o.run.out.slice(-160)}`, now, [`cell:${cellId}`])); }
      const again = assessSim(cellId, cell, prs);
      return { sim: again, note: `판정 집사가 장면 ${outs.map(o => `${o.scene} rc ${o.run.rc}`).join(' · ')} 실행` };
    }
    const e4At = state.sent[selfRunKey('e4', cellId, view.build)];
    if (!sim.runs && e4At && !e4Changed(cell) && now.getTime() - Date.parse(e4At) < retryMs) return { sim, note: `E4 ${e4At.slice(11, 16)}Z 실행 뒤 대기(재시도 창)` };
    const same = sim.runs ? undefined : e4Same(cell);
    if (same) return { sim, note: same };
    if (!sim.runs && ports.desk && view.version && evidenceCommandOf(cell)) { // GATE-DESK
      const note = deskSubmit('e4-evidence', { cell: cellId, version: view.version, build: view.build ?? 'unknown' });
      if (note === null) return { sim, note: DESK_LIMIT_NOTE };
      state.sent[key] = now.toISOString(); markE4(cellId);
      return { sim, note: `판정 집사가 접수처에 E4 의뢰: ${note} — 영수가 붙으면 다음 틱에 서명` };
    }
    if (!sim.runs && ports.runEvidence && view.version && evidenceCommandOf(cell)) {
      if (!runAllowed()) return { sim, note: `틱 예산 ${budgetSec}s 소진 — 다음 틱` };
      state.sent[key] = now.toISOString(); markE4(cellId); selfRuns++; persist();
      const run = ports.runEvidence(cellId, view.version, Math.floor(roomMs()));
      r.e4.tried++; if (run.rc === 0) r.e4.ok++; else r.e4.fail++;
      mem.appendCase(kase('e4-run', cellId, `evidence run rc ${run.rc} — ${run.out.slice(-160)}`, now, [`cell:${cellId}`]));
      return { sim, note: `판정 집사가 E4 실행 rc ${run.rc}${run.rc === 0 ? ' — 근거 줄이 붙어 다음 틱에 서명' : ''}` };
    }
    return { sim, note: sim.runs ? '장면 실행 문 없음' : '증거 명령 없음(제목·완료 조건)' };
  };
  /** JUDGE-SIM-INFRA-ERROR-NOT-REFUSAL: the sim runner failed (infra verdicts · judging.yaml sim_evidence.infra) — not a refusal,
   *  no door, no owner mail. Attempt n < retry_max → the infra scenes again through the desk on another host (avoid_hosts = the
   *  hosts they ran on) · past it → ONE infra card per cell × head to infra.card_to. The cell stays yellow (notSigned). */
  const simInfra = (cellId: string, sim: Extract<ReturnType<typeof assessSimEvidence>, { need: 'missing' }>, infra: NonNullable<Extract<ReturnType<typeof assessSimEvidence>, { need: 'missing' }>['infra']>): void => {
    const pol = loadSimEvidencePolicy().infra;
    const runs = sim.runs;
    const head12 = runs?.head.slice(0, 12) ?? '-';
    const key = `sim-infra:${cellId}:${head12}`;
    let tried = Number.parseInt(state.sent[key] ?? '0', 10) || 0;
    const scenes = (runs?.scenes ?? []).filter(x => infra.scenes.includes(x.scene));
    // A previously exhausted head gets a new cycle on a new body or a measured loss → recovery.
    const capacityKey = `sim-capacity:${cellId}:${head12}`;
    const cardKey = `sim-infra-card:${cellId}:${head12}`;
    const pending = runs ? scenes.map(x => state.sent[simInfraPendingKey(cellId, x.scene, runs.head)]).filter((at): at is string => !!at && now.getTime() - Date.parse(at) < retryMs) : [];
    if (runs && !pending.length && tried >= pol.retryMax && pol.retryMax > 0 && state.sent[cardKey]) {
      const bodies = ports.desk?.sceneBodies?.();
      if (bodies) {
        const previous = new Set((state.sent[capacityKey] ?? '').split(',').filter(Boolean));
        // SIM-INFRA-SAME-WORDS-NOT-HOST (12-23): every new spot opened a new cycle, and scenes that are red on any host ran up to 58 times.
        // One more cycle on new hosts that says the same words again is not about the hosts: the scene needs a repair, not a run.
        const saidKey = `sim-infra-said:${cellId}:${head12}`;
        if (infra.said && state.sent[saidKey] === infra.said) {
          r.notSigned.push({ cell: cellId, why: `${sim.why} · the same failure on every host, so no more runs: «${infra.said}» · repair the scene` });
          return;
        }
        if (bodies.some(h => !previous.has(h))) {
          tried = 0;
          if (infra.said) state.sent[saidKey] = infra.said;
          delete state.sent[key];
          for (const x of scenes) delete state.sent[simHostKey(x.scene, String(runs.pr), runs.head)];
        }
        state.sent[capacityKey] = bodies.join(',');
      }
    }
    if (runs && scenes.length && tried < pol.retryMax && ports.desk) {
      const notes = scenes.map(x => {
        const avoid = (state.sent[simHostKey(x.scene, String(runs.pr), runs.head)] ?? '').split(',').filter(Boolean);
        return deskSubmit('sim-scene', { world: x.world, scene: x.scene, pr: String(runs.pr), head: runs.head, cell: cellId, infra_retry: String(tried + 1), ...(avoid.length ? { avoid_hosts: avoid.join(',') } : {}) });
      });
      if (notes.every(n => n === null)) { r.notSigned.push({ cell: cellId, why: `${sim.why} · ${DESK_LIMIT_NOTE}` }); return; }
      // a job still queued / running is the same attempt (the desk reused it) — the count moves only on a new submit
      if (!notes.some(n => n !== null && n.endsWith('접수'))) { r.notSigned.push({ cell: cellId, why: `${sim.why} · 인프라 재시도 ${tried}/${pol.retryMax} 진행 중` }); return; }
      state.sent[key] = String(tried + 1);
      // one mark per scene re-submitted (a reused in-flight job keeps its earlier mark) — the card waits for every one of them
      scenes.forEach((x, i) => { if (notes[i]?.endsWith('접수')) state.sent[simInfraPendingKey(cellId, x.scene, runs.head)] = now.toISOString(); });
      r.notSigned.push({ cell: cellId, why: `${sim.why} · 인프라 재시도 ${tried + 1}/${pol.retryMax}` });
      mem.appendCase(kase('sim-infra-retry', cellId, `${sim.why} · 인프라 재시도 ${tried + 1}/${pol.retryMax} (다른 호스트): ${notes.filter(Boolean).join(' · ')}`, now, [`cell:${cellId}`]));
      return;
    }
    // the last retry is still queued / running (its result not collected) → wait for it, up to the retry window — no card yet
    if (pending.length) { r.notSigned.push({ cell: cellId, why: `${sim.why} · 인프라 재시도 ${tried}/${pol.retryMax} 결과 대기` }); return; }
    r.notSigned.push({ cell: cellId, why: `${sim.why} · 인프라 재시도 ${tried}/${pol.retryMax} 소진 → ${pol.cardTo} 인프라 카드` });
    if (state.sent[cardKey]) return;
    const available = ports.desk?.sceneBodies?.();
    if (available) state.sent[capacityKey] = available.join(',');
    const hosts = [...new Set(infra.scenes.flatMap(sc => (runs ? (state.sent[simHostKey(sc, String(runs.pr), runs.head)] ?? '') : '').split(',').filter(Boolean)))];
    const id = ports.post(cardKey, pol.cardTo, `[판정 집사 · 시뮬 인프라] ${cellId}: ${sim.why}. 재시도 ${tried}/${pol.retryMax} 뒤에도 측정 없음 — 칸 거절 아님(노랑 유지). 실행 호스트 ${hosts.join('·') || '?'} 의 시뮬 러너(OS 네트워크 격리 unshare/bwrap 등)를 고치거나 방을 바꿔 주세요. 재실행: ${sim.request}`, 'request');
    if (id !== null) { state.sent[cardKey] = now.toISOString(); mem.appendCase(kase('infra-card', cellId, `${pol.cardTo} · ${sim.why}`.slice(0, 300), now, [`msg:${id}`, `cell:${cellId}`])); }
  };
  // Charge synchronous reads only. Waiting for a criterion or another shard costs no facts time.
  let factsMs = Math.max(0, Math.min(pv('tick_sign_facts_sec', Infinity) * 1000, signs.remainingMs()));
  class FactsWait extends Error {}
  const boundedFacts = (read: () => ReadonlyMap<number, PrFacts>) => {
    const slice = signs.slice(factsMs);
    if (!slice.hasTime()) throw new FactsWait();
    const start = clock();
    try {
      const result = withTickBudget(slice, read);
      if (!slice.hasTime()) throw new FactsWait();
      return result;
    } catch (error) {
      if (error instanceof TickBudgetExpired && !slice.hasTime()) throw new FactsWait();
      throw error;
    } finally { factsMs -= Math.max(0, clock() - start); }
  };
  const signFacts: ButlerPorts['freshFacts'] = (cell, previous) => {
    if (!ports.enqueueFacts) return withTickBudget(signs, () => measured('freshFacts', () => ports.freshFacts(cell, previous)));
    let absent = missing(cell, view.prFacts);
    try {
      if (absent.length) throw new FactsWait();
      const result = boundedFacts(() => measured('freshFacts', () => ports.freshFacts(cell, previous)));
      absent = missing(cell, result);
      if (absent.length) throw new FactsWait();
      return result;
    } catch (error) {
      if (error instanceof FactsWait) {
        for (const pr of absent) misses.add(pr);
        deferredFacts.set(cell.id, cell);
      }
      throw error;
    }
  };
  const closeDoor = (cellId: string, fresh: JudgeEvidenceCell | null, facts: ReadonlyMap<number, PrFacts>, doorFp: string | null,
    why: string, caseWhy = why): void => {
    if (!doorFp || doorHoldMs <= 0) {
      appendRefusalCase('sign-refused', cellId, caseWhy, toExtra(writerOfCell(cellId, fresh, facts)), why);
      return;
    }
    // selfRun may have persisted a build-scoped retry mark after the precheck. Store that
    // post-run input so a new build opens this door even when the refusal cache is off.
    const closedFp = fresh ? doorFingerprint({ ...fresh, facts: facts.entries(), rules: rulesFor(fresh) }) : doorFp;
    const reason = doorReasonOf(why);
    state.door = { ...(state.door ?? {}), [cellId]: { reason, fp: closedFp, at: now.toISOString(), why } };
    r.doorBlocked!.push({ cell: cellId, reason });
    recordRefusal(kase('door-block', cellId, `${reason} · ${caseWhy}`, now, [`cell:${cellId}`, `door:${reason}`, `fp:${closedFp}`], toExtra(writerOfCell(cellId, fresh, facts))), why);
  };
  /** SAFETY (Terra r1): re-read the cell and re-judge on fresh receipt ⊕ PR facts (incl. security-4) immediately before signing. */
  const trySign = async (cellId: string, doneByHint: string | null, e4Tried: boolean, turn: Promise<void>, grant: CellGrant,
    aside: () => () => Promise<void>, checked?: { cell: JudgeEvidenceCell; pre: ReturnType<typeof resolveFactsWithDoorPrecheck<CellIn, PrFacts>> }): Promise<boolean> => {
    const waitForPrevious = (): Promise<void> => measuredAsync('waitBeforeCell', () => turn);
    const fresh = checked?.cell ?? ports.readCell(cellId);
    // JUDGE-DOOR-BEFORE-FRESH & JUDGE-REJECT-TO-DOOR-GUARD: inspect door before calling expensive freshFacts(fresh).
    const prechecked = checked?.pre ?? (fresh
      ? resolveFactsWithDoorPrecheck(
          {
            cell: fresh,
            viewPrFacts: view.prFacts,
            held: state.door?.[cellId],
            rules: rulesFor(fresh),
            nowMs: now.getTime(),
            doorHoldMs,
          },
          signFacts,
        )
      : { facts: new Map<number, PrFacts>(), doorFp: null, doorHeld: null, freshCalled: false });
    if (!signs.hasTime()) throw new TickBudgetExpired();
    const facts = prechecked.facts;
    const waiting = [...facts.keys()].find(pr => ports.pendingFacts?.(pr));
    if (waiting !== undefined) {
      await waitForPrevious();
      r.notSigned.push({ cell: cellId, why: `Waiting for fleet PR facts #${waiting}`, waitsOn: [waiting] });
      return false;
    }
    const doorFp = prechecked.doorFp;
    if (prechecked.doorHeld) {
      await waitForPrevious();
      r.signRefused.push({ cell: cellId, why: prechecked.doorHeld.why });
      r.doorHeld!.push({ cell: cellId, reason: prechecked.doorHeld.reason });
      rememberRefusal(cellId, fresh, prechecked.doorHeld.why);
      return false;
    }
    const proven: ProofState = fresh ? readProof(fresh, facts, readBoard) : { state: 'none' };
    const v = fresh && fresh.status === 'yellow' ? judgeCell(fresh, facts, GREEN_RULES, stampedRows, () => proven) : null;
    if (!fresh || !v || v.kind !== 'sign') {
      await waitForPrevious();
      const why = !fresh ? 'cell gone' : fresh.status !== 'yellow' ? `now ${fresh.status}` : `re-judge: ${v!.kind} — ${v!.why}`;
      r.signRefused.push({ cell: cellId, why });
      if (v && v.kind === 'missing') { closeDoor(cellId, fresh, facts, doorFp, why); rememberRefusal(cellId, fresh, why); } else appendRefusalCase('sign-refused', cellId, why, toExtra(writerOfCell(cellId, fresh, facts)));
      if (v?.kind === 'security' && !state.sent[`security:${cellId}`]) { const id = standSecurity(cellId, v, `security:${cellId}`); if (id !== null && id !== 'loop') state.sent[`security:${cellId}`] = now.toISOString(); }
      return false;
    }
    // JUDGE-NO-ROWS-NO-SIGN: on 12-23 nine cells without completion rows were signed on a pull request receipt alone, no scene run.
    if (fresh.noRows) {
      await waitForPrevious();
      const why = 'no completion rows: write C1, E1 and U1 with a scene that measures them';
      r.signRefused.push({ cell: cellId, why }); rememberRefusal(cellId, fresh, why);
      return false;
    }
    // SENSITIVE-CELL-NEEDS-ITS-READING: only a held proof with two readings asks for DIRECTOR's reading. By 12-31 this road had signed 14 cells about
    // permissions, lost data, money or customers with one reader, because a cell without a held proof never came to that question.
    const promise = contractOf(fresh);
    if (promise && proven.state !== 'accepted' && !ordinaryPromise(fresh, promise)) {
      await waitForPrevious();
      const why = `a cell about money, secrets, permissions, deletion or customers (or with the word «unknown») is signed only by a held scene proof with two readings and DIRECTOR's reading${proven.state === 'none' ? ': it has no held proof yet' : `: ${proven.why}`}`;
      r.signRefused.push({ cell: cellId, why }); rememberRefusal(cellId, fresh, why);
      return false;
    }
    const redOnMain = proven.state !== 'accepted' ? ownRed(fresh) : undefined;
    if (redOnMain) {
      await waitForPrevious();
      const why = `its own scene ${redOnMain} is red on main (nightly run ${nightReds!.night}, main ${nightReds!.main.slice(0, 12)}): it is signed when the scene is green there again, or by a held scene proof`; // not-policy: length of a short commit
      r.signRefused.push({ cell: cellId, why }); rememberRefusal(cellId, fresh, why);
      return false;
    }
    const dead = notCalled(fresh, facts);
    if (dead) {
      await waitForPrevious();
      r.signRefused.push({ cell: cellId, why: dead }); rememberRefusal(cellId, fresh, dead);
      return false;
    }
    /** `carry` = a judgment on these inputs (JUDGE-SIGN-BUDGET-REFUSAL-CACHE) · `mailWhy` = the owner-request key text (a reason that
     *  only gained detail is no new request). */
    const refuse = (why: string, transient = false, o: { carry?: boolean; mailWhy?: string; wait?: 'review'; rowAnswers?: Record<string, string> } = {}) => {
      r.signRefused.push({ cell: cellId, why, ...(o.wait ? { wait: o.wait } : {}) });
      const writer = writerOfCell(cellId, fresh, facts);
      if (transient) appendRefusalCase('sign-refused', cellId, why, { ...toExtra(writer), ...(o.rowAnswers ? { rowAnswers: o.rowAnswers } : {}) }); else closeDoor(cellId, fresh, facts, doorFp, why);
      if (o.carry ?? !transient) rememberRefusal(cellId, fresh, why, o.wait, o.rowAnswers);
      const key = `criterion:${cellId}:${new Bun.CryptoHasher('sha256').update((o.mailWhy ?? why) + (fresh.doneCriterion ?? '')).digest('hex').slice(0, 12)}`;
      // JUD-LOOP-STANDARDS must_unmet: the musts go back to the cell's owner (edges dropped · no FU cell) — not a judge tab
      if (!state.sent[key]) {
        const d = std ? decideStanding({ kind: 'must-unmet', cell: cellId, owner: writer.seat, musts: [why], edges: [] }, std) : null;
        const to = d && d.act === 'return-must' ? d.to : L0;
        const id = ports.post(key, to, `[판정 집사 · 필수 반송] ${cellId}: ${d && d.act === 'return-must' ? d.line : why}. 서명하지 않음 — 채우면 다음 틱에 다시 판정.`, 'request');
        if (id !== null) { state.sent[key] = now.toISOString(); mem.appendCase(kase('standard-return', cellId, `${to} · ${why}`.slice(0, 200), now, [`msg:${id}`])); }
      }
      return false;
    };
    // JUDGE-NOT-OVERSTRICT: the doneCriterion decision is the shared kit's (graphs/policies/judging.yaml) — the baseline
    // (judgeCell: same-head receipt ⊕ focused exit 0) is «must met»; the LLM refuses only with a cited contradiction, every
    // other doubt (empty criterion · decomposition uncertain · LLM down · untrusted · uncited) signs with one line on this cell.
    const evidence = [...facts.entries()].map(([pr, fact]) => ({ id: `PR-${pr}`, text: JSON.stringify(fact) }));
    // JUDGE-SYNTHETIC-AS-LIVE (대표 11-30): a cell that signs on its own E4 run and cites no PR (an «-E4» cell · a synthetic/live
    // criterion) carries that run as its evidence row — before this the row set was empty and every such sign was refused here
    const ownE4 = v.e4 && !evidence.length ? simEvidenceLine(fresh) : null;
    if (ownE4) evidence.push({ id: 'E4-OWN', text: `${ownE4} · synthetic event = live-equivalent evidence (judging.yaml sim_evidence.synthetic_as_live)` });
    if (!evidence.length) { await waitForPrevious(); return refuse('doneCriterion 근거 없음'); }
    // GRAPH-ADOPTION-CHOKEPOINT (대표 12-11): a script → graph/plugin conversion cell signs only on its four contract stages and a
    // fresh live observation (real runs ⊕ old path quiet ⊕ effect after) · a done-when asking for handoff cells needs a handoff line —
    // before the baseline and the LLM, so «same-head receipt + focused» (or an LLM outage) can never close it.
    if (adoptionPolicy) {
      const gate = adoptionCellGate(fresh, g => ports.adoptionObserved?.(g) ?? null, adoptionPolicy, now);
      if (gate.need === 'missing') { await waitForPrevious(); return refuse(gate.why, true); }
      if (gate.need === 'met') evidence.push({ id: 'ADOPTION', text: gate.note });
    }
    // JUDGE-SIM-RECEIPT (대표 15:2x): the sim world / E4 receipt the criterion asks for, on this cell's own PRs (the kit's boundPrs)
    const mine = boundPrs(cellId, [...facts.values()].filter(f => f.merged).map(f => f.pr), pr => facts.get(pr)?.binding ?? null, GREEN_RULES.prBinding).bound;
    const simPrs = mine.map(pr => ({ pr, head: facts.get(pr)!.landedHead, scenes: facts.get(pr)!.scenes ?? [], diffScenes: facts.get(pr)!.diffScenes ?? [], ...(facts.get(pr)!.diffReadFailed ? { diffReadFailed: true } : {}), simTests: facts.get(pr)!.simTests ?? [], files: facts.get(pr)!.files }));
    let sim: ReturnType<typeof assessSim> = proven.state === 'accepted'
      ? { need: 'met', rows: proven.scenes.map(ref => { const [world, scene] = ref.split('/'); return { id: `SIM-${scene}`, text: JSON.stringify({ world, scene }) }; }), note: proven.note }
      : assessSim(cellId, fresh, simPrs);
    // JUDGE-MAIN-RED-NOT-BLOCKING ③: the PR's own comments / body may carry the sim world summary of its head — read before running
    if (sim.need === 'missing' && ports.prSimSummaries) {
      const extra = simPrs.flatMap(p => { try { return [...ports.prSimSummaries!(p.pr)]; } catch { return []; } });
      if (extra.length) sim = assessSim(cellId, fresh, simPrs, extra);
    }
    // Scene submission and refusal can write to the ledger before the criterion assessment.
    if (sim.need === 'missing' || (sim.need === 'met' && ports.simLinks && ports.desk && !simEvidenceLine(fresh))) await waitForPrevious();
    // A known unusable head is a routing question, even when its source can no longer be fetched.
    if (sim.need === 'missing' && sim.infra?.records === 0 && sim.runs && sim.runs.scenes.some(s => {
      const text = mainSceneText(s.world, s.scene);
      return text !== null && simPrs.some(p => p.head && state.sent[sceneHomeKey(cellId, s.world, s.scene, String(p.pr), p.head, text)]);
    })) sim = { ...sim, infra: undefined };
    // JUDGE-SIM-INFRA-ERROR-NOT-REFUSAL: a scene short only by runner failures is no refusal — re-run elsewhere, then ONE infra card
    if (sim.need === 'missing' && sim.infra) { simInfra(cellId, sim, sim.infra); return false; }
    let selfNote = '';
    // SUPERVISORS-EXECUTE-NOT-PROPOSE: the butler runs the scene / E4 the criterion names itself before asking anyone
    if (sim.need === 'missing') {
      const ran = selfRun(cellId, fresh, sim, simPrs, sim.runs ? facts.get(sim.runs.pr)?.ledgerHead : undefined);
      sim = ran.sim; selfNote = ran.note;
    }
    // A legacy summary can satisfy the sim judge. Queue a pinned run to supply independently verifiable E4.
    if (sim.need === 'met' && ports.simLinks && ports.desk && !simEvidenceLine(fresh)) {
      const required = assessSimEvidence({ cellId, criterion: fresh.doneCriterion ?? '', e4Line: null, prs: simPrs }, { summaries: [] });
      if (required.need === 'missing' && required.runs?.scenes.length) {
        const ledgerHead = facts.get(required.runs.pr)?.ledgerHead;
        if (ledgerHead === required.runs.head) selfRun(cellId, fresh, required, simPrs, ledgerHead);
      }
    }
    if (sim.need === 'missing') {
      const passed = new Set<string>();
      let floorWhy: string | undefined;
      for (const row of sim.passedRows ?? []) {
        try { const data = JSON.parse(row.text); if (typeof data.world === 'string' && row.id === `SIM-${data.scene}`) passed.add(`${data.world}/${data.scene}`); } catch { /* unreadable receipt */ }
      }
      for (const pr of mine) {
        let source: ReturnType<NonNullable<ButlerPorts['goalFloorInput']>>;
        try { source = ports.goalFloorInput?.(cellId, facts.get(pr)!) ?? null; } catch { continue; }
        if (!source || !fresh.contract) continue;
        const floor = extractGoalFloor(source.goal), parsed = contractFromDocument(source.goal);
        if (!hasGoalFloor(floor) || !('value' in parsed)) continue;
        const landed = withOtherLandedFiles(source.diff, pr, mine, facts);
        const moved = floorWithMovedScenes(source.goal, floor, landed, fresh.contract, passed, ports.sceneWorlds);
        const missing = checkGoalFloorAgainstDiff(moved.floor, landed);
        const planned = proofRows(parsed.value);
        const current = proofRows(fresh.contract);
        const movedMissing = missing.filter(item =>
          item.startsWith('scene:') &&
          planned.some(row => sceneRef(row.proof) === item.slice(6) && current.some(next => next.id === row.id && sceneRef(next.proof) && sceneRef(next.proof) !== item.slice(6))));
        if (movedMissing.length) {
          const substitutes = [...new Set(movedMissing.flatMap(item => {
            const name = item.slice(6);
            return planned.filter(row => sceneRef(row.proof) === name).flatMap(row => {
              const nextProof = current.find(next => next.id === row.id)?.proof;
              const ref = nextProof && sceneRef(nextProof);
              return ref && ref !== name ? [ref] : [];
            });
          }))];
          const simWhy = sim.why.trim();
          const missingSubstitutes = substitutes.filter(ref => !simWhy.includes(ref));
          const detail = [missingSubstitutes.join(', '), simWhy].filter(Boolean).join(': ');
          floorWhy = detail ? `goal-floor-miss: ${missing.join(' · ')} — ${detail}` : `goal-floor-miss: ${missing.join(' · ')}`;
          break;
        }
      }
      // not green — one line to the owner with the exact run and what the butler already ran (quiet for JUD: this is supply)
      const writer = writerOfCell(cellId, fresh, facts);
      r.signRefused.push({ cell: cellId, why: floorWhy ?? sim.why });
      if (selfNote.includes('상한')) appendRefusalCase('sign-refused', cellId, `${sim.why} · ${selfNote} · 요청: ${sim.request}`, toExtra(writer), floorWhy ?? sim.why);
      else { closeDoor(cellId, fresh, facts, doorFp, floorWhy ?? sim.why, `${sim.why} · ${selfNote} · 요청: ${sim.request}`); rememberRefusal(cellId, fresh, floorWhy ?? sim.why); }
      const to = writer.seat;
      // JUDGE-SCENE-FROM-PR-DIFF: ONE request per cell to its owner (the hand that wrote it) — a why that only changes its numbers
      // («regression 20 → 4» · a new note) is no new event; a key from before (per-why hash) counts as already sent
      const key = `sim-request:${cellId}`;
      if (!state.sent[key] && !sceneRequests.requests.has(cellId)) { const id = ports.post(key, to, `[판정 집사 · 시뮬/E4 영수] ${cellId}: ${sim.why}. ${selfNote} — 남은 실행: ${sim.request} · 영수가 붙으면 다음 틱에 자동 서명.`, 'request'); if (id !== null) state.sent[key] = now.toISOString(); }
      return false;
    }
    if (sim.need === 'met') evidence.push(...sim.rows);
    const boundFacts = mine.map(pr => facts.get(pr)!);
    let machineWaits: readonly string[] = [];
    try { machineWaits = ports.machineRequirements?.(fresh, boundFacts) ?? []; } catch (error) { console.error('Machine intake failed', error); }
    const events = (fresh.evidence ?? '').split(/\r?\n/).flatMap(line => simEvidenceLine({ ...fresh, evidence: line }) ?? []);
    const scene = boundFacts.some(f => f.simTests?.length) || events.some(e => e.startsWith('E4 sim ')) || (sim.need === 'met' && sim.rows.some(r => r.id.startsWith('SIM-')));
    const synthetic = events.some(e => !e.startsWith('E4 sim '));
    const grade = scene && synthetic ? 'hybrid' : scene ? 'sim' : synthetic ? 'test' : null;
    const contract = contractOf(fresh);
    // Security, money, deletion and customer work still require a trusted reader.
    const eligible = recordEligible(fresh, contract, boundFacts);
    // One scope decision is shared with the shipped cell-review command.
    const reviewEligible = !!contract && cellReviewScope({ cell: fresh.id, title: fresh.title, doneCriterion: fresh.doneCriterion, contract, files: boundFacts.flatMap(f => f.files ?? []), source: 'judge', stage: 'prepare' }).eligible &&
      boundFacts.length > 0 && boundFacts.every(f => f.landedHead && f.files);
    const leaves = ordinaryCell(fresh, contract, boundFacts);
    const cellReview = reviewEligible && ports.cellReviewContext && contract ? judgeCellReview({ ...ports.cellReviewContext, cell: cellId, row: fresh, ...(leaves && proven.state === 'accepted' ? { provenAt: proven.at } : {}),
      history: reviewHistory ?? (() => { throw Error('main commit unavailable'); }) }) : null;
    if (cellReview?.deferred) { await waitForPrevious(); return refuse(`${cellId}: ${cellReview.reasons.join(' / ')} — retry next tick`, true); }
    const unclear = proven.state === 'accepted' ? unclearReviews(fresh, boundFacts) : boundFacts.filter(fact => reviewHolds(fact, leaves));
    const prReviewsClear = boundFacts.length > 0 && !unclear.length;
    const reviewCoreClear = cellReview?.blocking ? false : cellReview?.clear || prReviewsClear;
    const settlement = contract && {
      contract,
      evidence: proven.state === 'accepted' ? provenEvidence(contract, !!reviewCoreClear, contractSecurityClear(boundFacts)) : contractEvidence(contract, {
        sim, sceneReadCache: sceneReads,
        redTestPrs: boundFacts, redTestJobs: contract.red_test ? ports.redTestJobs?.() : undefined,
        focusedTests: boundFacts.flatMap(fact => fact.receipt?.focusedExit === 0 ? fact.receipt.focusedList ?? [] : []),
        eventReceipts: events,
        paths: boundFacts.every(fact => fact.files !== null) ? boundFacts.flatMap(fact => fact.files ?? []) : null,
        reviewCoreClear,
        securityClear: contractSecurityClear(boundFacts),
      }),
    };
    const later = settlement && proven.state !== 'accepted' ? followUpRows(fresh) : new Set<string>();
    let unseen: readonly string[] = [];
    if (settlement && later.size) settlement.evidence = { ...settlement.evidence, followUpRows: later };
    const rowAnswers: Record<string, string> = {};
    const passedScenes = new Set<string>();
    if (settlement && proven.state === 'accepted') {
      for (const row of proofRows(settlement.contract)) rowAnswers[row.id] = `by scene proof ${proven.at}`;
    } else if (settlement) {
      for (const row of sim.need === 'met' ? sim.rows : []) {
        try { const data = JSON.parse(row.text); if (typeof data.world === 'string' && row.id === `SIM-${data.scene}`) passedScenes.add(`${data.world}/${data.scene}`); } catch { /* unreadable receipt */ }
      }
      if (undoRows) for (const ref of undoRows.scenes(cellId)) {
        if (passedScenes.has(ref)) continue;
        try {
          const extra = simPrs.flatMap(p => ports.prSimSummaries ? [...ports.prSimSummaries(p.pr)] : []);
          const check = assessSimEvidence({ cellId, criterion: '', e4Line: null, prs: simPrs, requiredScenes: [ref] }, {
            summaries: [...(ports.simSummaries?.() ?? []), ...extra],
            ...(ports.simCarries ? { carries: ports.simCarries } : {}),
            ...(ports.simSourceAt ? { sourceAt: ports.simSourceAt } : {}),
          });
          if (check.need === 'met' && check.rows.some(row => {
            try { const data = JSON.parse(row.text); return row.id === `SIM-${data.scene}` && `${data.world}/${data.scene}` === ref; } catch { return false; }
          })) passedScenes.add(ref);
        } catch { /* an unreadable alternate scene cannot support the record */ }
      }
      const promise = settlement, ordinary = ordinaryCell(fresh, contract, boundFacts);
      // GONE-TYPE-ERRORS-ARE-READ-FROM-THE-MAIN-CHECK: no scene measures a type error; the full check of main does, and the landed change says how it went.
      let read: ReturnType<typeof typeEvidence> | undefined;
      const typed = () => {
        if (read === undefined) try { read = reviewContext && reviewHistory ? typeEvidence(reviewContext.repo, readFileSync(mainTypesLog(reviewContext.stateRoot), 'utf8'), fresh, boundFacts.map(f => reviewHistory().commits.get(f.pr))) : null; } catch { read = null; }
        return read ?? undefined;
      };
      const about = [`Title: ${fresh.title ?? cellId}`, `Done when: ${fresh.doneCriterion ?? ''}`,
        ...promise.contract.core.map(r => `${r.id}: ${r.claim}`), ...promise.contract.edges.map(r => `${r.id}: ${r.case}`)].join('\n').slice(0, 4_000); // not-policy: the bound of one question
      const words = (_id: string, text: string): string => {
        const reported = ports.reviewWords?.(`${text}\n${fresh.title ?? ''}\n${fresh.doneCriterion ?? ''}`) ?? '';
        return reported ? `${about}\nWhat the named review reported:\n${reported}` : about;
      };
      // SCENE-MEASURED-ON-MAIN: where a run on main counted, the reader gets the text that ran there and not an older one of a landing.
      const ranOnMain = new Map((sim.need === 'met' ? sim.rows : []).filter(row => row.id.startsWith('SIM-')).flatMap((row): [string, string][] => {
        const data = JSON.parse(row.text) as { measuredOnMain?: string; world?: string; scene?: string };
        return data.measuredOnMain && data.world && data.scene ? [[`${data.world}/${data.scene}`, data.measuredOnMain]] : [];
      }));
      const reviewRows = (options?: SceneRowReviewOptions) => reviewSceneRows(promise.contract, promise.evidence,
        boundFacts.map(f => ({ pr: f.pr, head: f.landedHead })), ports.simSourceAt, ports.judgeCriterion, state.sent, cellId, () => persist(), join(mem.root, 'scene-row-reviews'), reviewContext?.main ?? null,
        eligible && undoRows ? (id, text, ref) => {
          const ran = ordinary ? mainRuns?.(cellId, recordedTest(fresh), boundFacts.map(f => f.pr), text) : undefined;
          if (ran) return ran;
          // A universe row is recorded either as its event alone or with its universe name in front.
          const universe = promise.contract.universe?.find(row => row.id === id), event = universe?.event;
          if (universe && !undoRows.syntheticUniverseAllowed(`${universe.universe}: ${universe.event}`)) return undefined;
          return undoRows(cellId, id, text, ref, passedScenes) ?? (event ? undoRows(cellId, id, event, ref, passedScenes) : undefined);
        } : undefined, rowAnswers, undoRows ? (id, text, ref) => {
          const event = promise.contract.universe?.find(row => row.id === id)?.event;
          const readUndo = (rowText: string) => {
            const matched = undoRows.evidence(cellId, id, rowText, ref, passedScenes);
            if (matched === undefined) return undefined;
            const seal = undoRows.seal(cellId, id, rowText, ref, passedScenes);
            return { text: matched, ...(seal ? { seal } : {}) };
          };
          return readUndo(text) ?? (event ? readUndo(event) : undefined);
        } : undefined, { ...options, words, ranOnMain: scene => ranOnMain.get(scene), ...(ordinary ? { verdictLines: true, types: (_id: string, text: string) => aboutTypes(text) ? typed() : undefined } : {}) });
      let missing = false;
      let passedSceneRows = await reviewRows({ keptOnly: true, onMissing: () => { missing = true; } });
      if (missing) {
        const back = aside();
        passedSceneRows = await measuredAsync('sceneRows', () => tickRead(Infinity, () => readAside(() => reviewRows())));
        turn = back();
      }
      for (const row of [...settlement.contract.core, ...settlement.contract.edges, ...(settlement.contract.universe ?? [])]) rowAnswers[row.id] ??= 'not asked yet';
      settlement.evidence = { ...settlement.evidence, passedSceneRows };
      // EDGE-NOT-SEEN-IS-A-FOLLOW-UP: on 12-28 the reader found every promise of 87 cells measured and one edge not, and none was signed.
      // A cell with enough scenes is accepted; the edge that nobody saw measured is named in the signature. Core rows are never left out,
      // and a cell about money, secrets, permissions, deletion or customers keeps every row.
      if (eligible) {
        const promised = settlement.evidence;
        const measured = (row: { id: string; proof: Parameters<typeof sceneRef>[0] }): boolean => promised.passedCoreRows?.has(row.id) === true
          || (sceneRef(row.proof) ? passedSceneRows.has(row.id) : promised.passedProofs.has(proofKey(row.proof)));
        if (settlement.contract.core.length && settlement.contract.core.every(measured)) {
          unseen = [...settlement.contract.edges, ...(settlement.contract.universe ?? [])].filter(row => rowAnswers[row.id] === ROW_NOT_SEEN).map(row => row.id);
          if (unseen.length) settlement.evidence = { ...settlement.evidence, followUpRows: new Set([...later, ...unseen]) };
        }
      }
      persist();
    }
    // Other shards may spend the remaining wall time during decomposition.
    // The assessor treats a rejected port as unavailable, so propagate deferral separately.
    let outOfTime = false;
    const judge = ports.judgeCriterion && ((input: BoardJudgmentInput) => {
      if (!signs.hasTime()) { outOfTime = true; throw new TickBudgetExpired(); }
      return ports.judgeCriterion!(input);
    });
    let floorDecision: Awaited<ReturnType<typeof assessCriterionForSign>> | undefined;
    const movedSceneNotes: string[] = [];
    try {
      // A scene proof reads the promise itself; the words of the goal text are not compared with the landed lines a second time.
      for (const fact of proven.state === 'accepted' ? [] : boundFacts) {
        const source = ports.goalFloorInput?.(cellId, fact);
        if (!source) continue;
        const goalFloor = extractGoalFloor(source.goal);
        if (!hasGoalFloor(goalFloor)) continue;
        const landed = withOtherLandedFiles(source.diff, fact.pr, mine, facts);
        const moved = floorWithMovedScenes(source.goal, goalFloor, landed, fresh.contract, passedScenes, ports.sceneWorlds);
        movedSceneNotes.push(...moved.notes);
        const assessed = await tickRead(Infinity, () => assessCriterionForSign({ cellId, criterion: fresh.doneCriterion, evidence, goalFloor: moved.floor, prDiff: landed }, { decompose: undefined, judge: undefined }));
        if (!assessed.sign && assessed.refusalCode === 'goal-floor-miss') { floorDecision = assessed; break; }
      }
    } catch (error) {
      // NO-TIME-IS-NO-REFUSAL: past the signing time git gets no time either, and a commit that is here says «unreadable». The cell is asked first in the next round.
      if (error instanceof TickBudgetExpired || !tickHasTime()) throw new TickBudgetExpired();
      await waitForPrevious();
      r.notSigned.push({ cell: cellId, why: `goal floor input unavailable: ${String(error)}` }); // nobody read the change, so nothing about the work was refused
      return false;
    }
    const decision = floorDecision ?? await measuredAsync('criterion', () => tickRead(Infinity, () => assessCriterionForSign({ cellId, criterion: fresh.doneCriterion, evidence, settlement }, { decompose: ports.decomposeCriterion, judge, policy: signPolicy, ...(ports.judgeModel ? { model: ports.judgeModel } : {}) })));
    if (outOfTime) throw new TickBudgetExpired();
    await waitForPrevious();
    // a started sign finishes past the sign deadline (JUDGE-TICK-COMPLETE) — only the tick wall stops it (JUDGE-SIGN-OUTSIDE-CLASSIFY)
    if (!wall.hasTime()) throw new TickBudgetExpired();
    assessments++;
    if (decision.sign && decision.notes.some(n => parallelPolicy.degrade_on.includes(n.reason))) failures++;
    // One failed cell is not evidence of a fleet-wide outage. Measure at least
    // one full concurrency window before applying the shared degradation policy.
    if (!degraded && assessments >= parallelPolicy.concurrency && failures / assessments > parallelPolicy.failure_rate_threshold) {
      degraded = true;
      mem.appendCase(kase('sign-degraded', cellId,
        `Criterion failures ${failures}/${assessments} exceeded the policy threshold. Subsequent signing concurrency: ${parallelPolicy.degrade_concurrency}. Supervisor: ${BUTLER_SUPERVISOR}.`,
        now, [`cell:${cellId}`]));
    }
    // a criterion judgment may differ on the same inputs (judge model · policy) → never held at the door
    if (!decision.sign) {
      // JUDGE-GREEN-ZERO-1209: a contract proof on a scene nobody registered never passes — say which, so the owner writes it
      const unregistered = settlement ? contractUnregisteredScenes(settlement.contract, ports.sceneWorlds) : [];
      const supply = unregistered.length ? ` — 계약 장면 미등록 ${unregistered.slice(0, 4).join(' · ')}${unregistered.length > 4 ? ` 외 ${unregistered.length - 4}` : ''} (착지 PR 이 장면을 쓰지 않음 → 장면 공급)` : '';
      // JUDGE-SIGN-BUDGET-REFUSAL-CACHE C3: a settlement refusal names the missing contract items (row · proof kind · scene ref) and,
      // for review_core / security, the bound PR heads without the clear review — never a bare «Complete <slot>»
      let why = decision.why;
      const settled = settlement ? settledFromContract(settlement.contract, settlement.evidence) : null;
      const slot = settled && !settled.settled && decision.why === settled.next ? settled.missing[0] : undefined;
      if (settlement && slot) {
        const gaps = settlementGaps(settlement.contract, settlement.evidence, slot);
        const heads = (lacks: (f: PrFacts) => boolean): string => {
          const hit = boundFacts.filter(lacks).map(f => `#${f.pr}@${(f.landedHead ?? '?').slice(0, 12)}`);
          return hit.length ? ` on ${hit.join(' · ')}` : boundFacts.length ? '' : ' (no bound merged PR)';
        };
        // JUDGE-LANDED-HEAD-REVIEW-CARRY (c): say why each head lacks the clear review — no review carried to the landed head · or
        // fixed core findings whose scene is registered nowhere («장면 부재» → scene supply / a fresh landed-head review, never a silent wait)
        // Keep missing scenes ahead of carry diagnostics when several PRs share the refusal line.
        const reviewWhy = [
          ...(cellReview && !cellReview.clear ? cellReview.reasons : []),
          ...unclear.flatMap(f => f.reviewSceneAbsent?.length
            ? [`#${f.pr} 장면 부재 ${f.reviewSceneAbsent.slice(0, 3).join(' · ')} → supply the scene or review the landed head`] : []),
          ...(proven.state === 'accepted' ? unclear.flatMap(f => f.reviewOpenCore?.length ? [`#${f.pr} ${f.reviewOpenCore.length} finding(s) open`] : []) : []),
          ...unclear.flatMap(f => f.reviewCarryWhy ? [`#${f.pr} ${f.reviewCarryWhy}`]
            : f.reviewCarriedFrom ? [`#${f.pr} review carried from ${f.reviewCarriedFrom.slice(0, 12)}`] : []),
        ];
        const on = slot === 'review_core' ? `${heads(f => unclear.includes(f))}${reviewWhy.length ? ` (${reviewWhy.slice(0, 3).join(' / ')})` : ''}` : slot === 'security' ? heads(f => !contractSecurityClear([f])) : '';
        if (gaps.length) why = `${decision.why} — missing ${gaps.slice(0, 4).join(' · ')}${gaps.length > 4 ? ` 외 ${gaps.length - 4}` : ''}${on}`;
      }
      // a criterion judgment may differ on the same inputs (judge model · policy): no door, but carried until an input moves or it ages
      // YELLOW-WITH-MERGED-PR-TRIAGE: the only gap is the review on the landed head (no scene to supply) → the review lane waits,
      // not a hand (structured from the settlement slot · never read back out of the why line)
      const reviewWait = (slot === 'review_core' || slot === 'security') && !unregistered.length && !boundFacts.some(f => f.reviewSceneAbsent?.length);
      if (proven.state === 'accepted' && settlement && settled && settled.missing.length === 1 && settled.missing[0] === 'sim' && !unregistered.length && !cellReview?.blocking && !state.reversed[cellId] && !namedByHold(view.holds, cellId, now)) {
        const rows = proofRows(settlement.contract).filter(row => !!sceneRef(row.proof));
        const folders = [...new Set(rows.map(row => sceneRef(row.proof)!.split('/')[0]))];
        if (folders.length === 1 && folders[0] !== settlement.contract.sim?.device) {
          const addressWhy = `scene address: proof rows name ${folders[0]} but sim.device names ${settlement.contract.sim?.device ?? 'none'}`;
          bookkeeping.push({ cell: cellId, accepted: true, complete: true, reasons: [{ cause: 'address', why: addressWhy }] });
          why = `${addressWhy} — ${decision.why}`;
        }
      }
      const retryReader = Object.values(rowAnswers).some(answer => /\([12]\/3\)$/u.test(answer));
      // A missing record alone is not a refusal: the reader may still approve the row. Only
      // enqueue after the actual settlement refusal, and only for rows the reader rejected.
      const unseenRows = eligible && settlement && ['core', 'edges', 'universe'].includes(slot ?? '')
        ? Object.entries(rowAnswers).filter(([, answer]) => answer === 'the reader does not see it measured').map(([id]) => id) : [];
      // RED-BEFORE-IS-NO-CONDITION: a run without the change answers only a row that asks for it, and only the repair of a recorded red has one.
      // For every other row what is missing is a check in its scene. An undo record that is there still answers a row.
      const rowSays = new Map(settlement ? [...settlement.contract.core.map(row => [row.id, row.claim] as const), ...settlement.contract.edges.map(row => [row.id, row.case] as const), ...(settlement.contract.universe ?? []).map(row => [row.id, row.event] as const)] : []);
      const undoRowsNeeded = unseenRows.filter(id => asksRedBefore(rowSays.get(id) ?? ''));
      const sceneRowsNeeded = unseenRows.filter(id => !undoRowsNeeded.includes(id));
      let undoQueued = true;
      if (undoRowsNeeded.length && ports.undoMeasurementRefusal) {
        try { undoQueued = ports.undoMeasurementRefusal({ cell: cellId, rows: undoRowsNeeded }); }
        catch { undoQueued = false; }
      }
      const lostAnswers = Object.entries(rowAnswers).filter(([, answer]) => answer !== 'by reader' && !/^by (?:record|scene proof) /u.test(answer)).map(([id, answer]) => `${id}: ${answer}`);
      // THE-HIDDEN-REASON-IS-SAID: a scene proof that waits (for its reading, for DIRECTOR, for a new run) is what the cell waits for. The mail keeps the short reason.
      const proofWaits = proven.state === 'waits' && !why.includes(proven.why) ? ` — ${proven.why}` : '';
      return refuse(`${why}${supply}${proofWaits}${missingCheck(sceneRowsNeeded, proven)}${lostAnswers.length ? ` — ${lostAnswers.join(' · ')}` : ''}`, true, { carry: !retryReader && undoQueued, mailWhy: `${decision.why}${supply}`, rowAnswers, ...(reviewWait ? { wait: 'review' as const } : {}) });
    }
    // NO-AUTO-PAPER-CELLS (대표 11-29): what the sign did not verify rides on this cell's sign line — no new cell
    if (!grade && fresh.contract) {
      r.notSigned.push({ cell: cellId, why: 'Waiting for a SimKit or synthetic universe receipt' });
      return false;
    }
    // Last, so «합성 통과» is true: every other requirement of this cell has just been met.
    const live = liveProofState({ ...fresh, contract: fresh.contract ?? undefined });
    const failedLive = hasFailedLiveProof(fresh);
    const declared = fresh.contract?.live_proof;
    const boundaries = Array.isArray(declared) && declared.length ? declared.map(row => row.kind) : ['scene'];
    const sceneName = fresh.contract?.sim?.device ?? 'synthetic';
    const essential = /핵심 경계:\s*([a-z][a-z0-9-]*)/iu.exec(`${fresh.title ?? ''}\n${fresh.body ?? ''}\n${fresh.doneCriterion ?? ''}`)?.[1];
    const gradeable = gradeableLiveLines(fresh, live);
    const mix = evidenceGrade({ cell: cellId, evidence: fresh.evidence ?? '', boundaries, essential, scene: sceneName, verified: gradeable });
    const sensitive = !!fresh.contract && fresh.contract.core.some(row => row.security4 !== 'none');
    const missingTaggedReal = sensitive && Array.isArray(declared) && declared.length > 0 && mix.grade !== 'real';
    const safeToDefer = live.state === 'wait' && live.wait === 'live-proof' && !failedLive &&
      !!fresh.contract && !sensitive && !cellId.endsWith('-LIVE');
    if (failedLive || missingTaggedReal || (live.state === 'wait' && !safeToDefer)) {
      const why = failedLive ? '실제 증명 실패 — 합성 증거로 대체하지 않음' : live.state === 'wait' ? live.why : '실제 증명의 출처가 확인되지 않음';
      waitForLiveProof(cellId, why, live.state === 'wait' ? live.wait : 'live-proof', live.state === 'wait' ? live.kinds : boundaries);
      rememberRefusal(cellId, fresh, why, live.state === 'wait' ? live.wait : 'live-proof');
      return false;
    }
    // EDGE-ROW-CLOSES-MARKED-EDGE: the findings this signature leaves open, each with the cell that carries it on
    // The rows that one review calls broken at the edge stand at the cell before the signature that leaves them open.
    const leftRows = cellReview?.left ?? [];
    if (leftRows.length) try { leaveAtCell((ports.cellReviewContext!.undoRoot ?? undoStoreRoot)(), cellId, contract!, leftRows, now); }
      catch (e) { return refuse(`the follow-ups of the cell review are not written: ${e instanceof Error ? e.message.split('\n')[0] : String(e)}`, true); }
    const leftEdges = leaves && prReviewsClear && !cellReview?.clear ? markedEdgesOf(boundFacts) : [];
    const notes = [...movedSceneNotes, ...leftRows.map(h => `NOT everything is done: ${h.row} stays open at the cell (one review: ${h.text})`), ...machineWaits.map(w => `Not checked on a real machine: ${w}`), ...leftEdges.map(e => `NOT everything is done: #${e.pr} leaves an edge finding to ${e.id} (DIRECTOR row ${e.at})`),
      ...(proven.state === 'accepted' && !cellReview?.clear ? boundFacts.flatMap(f => readEdges(f, leaves)) : []).map(e => `NOT everything is done: #${e.pr} leaves an edge finding to ${e.id} (two readers: real, but not in everyday life)`), ...decision.notes.map(n => n.line), ...(cellReview?.clear ? [] : boundFacts.flatMap(f => f.reviewCoreClear !== true && f.reviewFirstRound ? [firstRoundNote(f.pr, f.reviewFirstRound)] : [])), ...boundFacts.flatMap(f => (f.reviewLeft ?? []).map(line => `#${f.pr} ${line}`)), ...[...facts.values()].flatMap(f => f.reviewEdgeRuled
      ? [...(f.reviewEdgeRuled.count ? [`#${f.pr} 엣지로 넘긴 지적 ${f.reviewEdgeRuled.count}건(DIRECTOR 행 ${f.reviewEdgeRuled.at})`] : []),
        ...(f.reviewEdgeRuled.fixed ? [`#${f.pr} 고쳐진 지적 ${f.reviewEdgeRuled.fixed.count}건, 증명은 DIRECTOR 가 읽음(행 ${f.reviewEdgeRuled.fixed.at})`] : []),
        ...(f.reviewEdgeRuled.weak ? [`#${f.pr} 증명이 약하다는 지적 ${f.reviewEdgeRuled.weak.count}건, 장면 ${f.reviewEdgeRuled.weak.scenes.join(', ')} 이 답함(DIRECTOR 행 ${f.reviewEdgeRuled.weak.at})`] : [])] : [])];
    const semanticEvidence = `${grade ? ` · evidence-grade@1 · grade=${mix.grade} · ${mix.mix}` : ' · evidence-grade@1 · grade=unknown · mix: unknown=unknown'} · ${decision.semantic}${sim.need === 'met' ? ` · ${sim.note}` : ''}${notes.length ? ` · ${notes.join(' · ')}` : ''}`;
    const current = ports.readCell(cellId);
    if (!current || current.status !== fresh.status || current.title !== fresh.title || current.evidence !== fresh.evidence || current.doneCriterion !== fresh.doneCriterion || !isDeepStrictEqual(current.contract, fresh.contract) ||
      !isDeepStrictEqual(current.doneProof, fresh.doneProof) ||
        JSON.stringify([...signFacts(current, facts).entries()]) !== JSON.stringify([...facts.entries()])) return refuse('판단 중 칸 또는 PR 근거 변경', true);
    const untaggedReal = !sensitive && live.state === 'met' && Array.isArray(declared) && declared.length > 0 && mix.grade !== 'real' && !cellId.endsWith('-LIVE');
    if ((safeToDefer && live.state === 'wait') || untaggedReal) {
      if (!ports.ensureLiveDebt || !view.version) {
        const why = `실제 증명 후속 칸 등록 불가: checklist 등록 경로 없음${live.state === 'wait' ? ` · ${live.why}` : ''}`;
        waitForLiveProof(cellId, why, 'live-proof', live.state === 'wait' ? live.kinds : boundaries);
        rememberRefusal(cellId, fresh, why, 'live-proof');
        return false;
      }
      const missingKinds = boundaries.filter(kind => ![...gradeable].some(line => line.startsWith(`실제 증명 ${kind} — `)));
      const spec = { cellId, version: view.version, boundary: missingKinds.join(', '),
        missingReason: live.state === 'wait' ? live.why : '실제 증명의 출처가 확인되지 않음', device: sceneName, universe: 'sim' as const, ...(fresh.owner ? { owner: fresh.owner } : {}) };
      try {
        ports.ensureLiveDebt(buildLiveDebtChecklistInput(spec, { universe: 'sim', source: 'sim', device: sceneName }, mix.mix));
      } catch (error) {
        const why = `실제 증명 후속 칸 등록 실패: ${error instanceof Error ? error.message : String(error)}`;
        waitForLiveProof(cellId, why, 'live-proof', live.state === 'wait' ? live.kinds : boundaries);
        rememberRefusal(cellId, fresh, why, 'live-proof');
        return false;
      }
    }
    for (const edge of leftEdges) try {
      if (!ports.ensureFollowUp) throw new Error('there is no way to the board');
      ports.ensureFollowUp(markedEdgeCell(edge, contract!));
    } catch (error) { return refuse(`The follow-up ${edge.id} could not be registered: ${error instanceof Error ? error.message : String(error)}`, true); }
    // Only a guarded cell comes here with a shared row that nobody left out before: its reading is signed, and one follow-up per sentence keeps the gap.
    const shared = proven.state === 'accepted' && copiedRowsWhy(fresh, board, copies ??= copiedRows(board)) !== null ? copiedRowsOf(fresh, copies).map(row => copiedRowCell(row, contract!)) : [];
    for (const cell of shared) try {
      if (!ports.ensureFollowUp) throw new Error('there is no way to the board');
      ports.ensureFollowUp(cell);
    } catch (error) { return refuse(`The follow-up ${cell.id} could not be registered: ${error instanceof Error ? error.message : String(error)}`, true); }
    const doneBy = fresh.owner ? fresh.owner.split('/')[0]! : doneByHint;
    const expected = { title: fresh.title ?? '', status: fresh.status, evidence: fresh.evidence ?? '', doneCriterion: fresh.doneCriterion, contract: fresh.contract, doneProof: fresh.doneProof };
    const line = `🟢 판정 집사 서명 ${now.toISOString().slice(0, 16)}Z — ${v.why}${semanticEvidence}${later.size ? ` · follow-up: rows ${[...later].join(', ')} repeat other cells and were not measured for this one` : ''}${unseen.length ? ` · follow-up: the reader did not see rows ${unseen.join(', ')} measured` : ''}${shared.length ? ` · follow-up: ${shared.map(c => c.id).join(' ')} (rows shared with other cells)` : ''} · decidedBy judge-butler · supervisedBy ${BUTLER_SUPERVISOR}`;
    // NO-AUTO-PAPER-CELLS: no E4 line yet → ONE «E4 대기» line on this same cell (the butler attaches E4 later · no «-E4» cell)
    const wait = !isE4Cell(cellId) && !simEvidenceLine(fresh) && !hasE4Wait(fresh)
      ? e4WaitLine(e4Tried ? 'E4 실행 실패' : evidenceCommandOf(fresh) ? 'E4 아직 안 돌림' : 'E4 증거 명령 없음(제목·완료 조건)') : null;
    const signed = `${expected.evidence ? `${expected.evidence}\n` : ''}${line}${wait ? `\n${wait}` : ''}`;
    if (!grant.fence()) { deferSign(cellId); return false; }
    // Assessments run in parallel. Check after awaiting our write turn, without charging refusals.
    // A failed read-back leaves the previous write for next tick's recovery.
    if (signCapped(cellId, grant)) return false;
    const reservation = state.pendingSign;
    const settle = (at?: number) => persist(fresh => {
      if (!isDeepStrictEqual(fresh.pendingSign, reservation)) return;
      delete fresh.pendingSign;
      if (at !== undefined) (fresh.signTimes ??= []).push(at);
    });
    let failure: { error: unknown } | undefined;
    // The loan is written first: a signature without its loan would never be measured again.
    if (proven.state === 'accepted' && proven.proven) {
      try { lend(loanRoot(), { at: now.toISOString(), cell: cellId, version: view.version ?? '', main: reviewContext!.main!, proven: proven.proven }); }
      catch (e) { settle(); return refuse(`the loan of this signature could not be written: ${e instanceof Error ? e.message : String(e)}`, true); }
    }
    // The adapter enters this critical section at the actual checklist write.
    // Recovery cannot observe yellow and recycle the slot between validation and commit.
    const commit = (write: () => void) => locked(() => {
      const current = mem.readState();
      if (!reservation || current.version !== view.version ||
          !isDeepStrictEqual(current.pendingSign, reservation) || !grant.fence())
        throw new Error('Sign reservation expired or reclaimed');
      let stop: string | null | undefined;
      try { stop = ports.signStop?.(cellId); } catch (e) { stop = `the HOLDs and reservations could not be read (${e instanceof Error ? e.message : String(e)})`; }
      if (stop) throw new SignStopped(`stopped right before the signature: ${stop}`);
      write();
    });
    try {
      ports.sign(cellId, signed, expected, { decidedBy: BUTLER_SEAT, ...(doneBy ? { doneBy } : {}), supervisedBy: BUTLER_SUPERVISOR }, commit, proven.state === 'accepted');
    }
    catch (error) { failure = { error }; } // A thrown write may already have committed.
    const completed = new Date(clock());
    // verify node: the green must be on the ledger, written by the butler
    const after = measured('confirmation', () => readSign(cellId));
    if (!after || after.status !== 'green' || (after.updatedBy ?? '').toUpperCase() !== BUTLER_SEAT) {
      if (after) settle();
      if (failure && after) {
        const { error } = failure;
        if (error instanceof TickBudgetExpired) throw error;
        // Not remembered as a refusal: the other cells' rows are not in this cell's key.
        if (error instanceof CopiedRowsRefused || error instanceof SignStopped) { r.notSigned.push({ cell: cellId, why: error.message }); return false; }
        const why = error instanceof Error ? error.message : String(error);
        r.signRefused.push({ cell: cellId, why });
        appendRefusalCase('sign-refused', cellId, why, toExtra(writerOfCell(cellId, fresh, facts)));
        return false;
      }
      const detail = after ? `${after.status} by ${after.updatedBy}` : 'awaiting ledger read-back';
      mem.appendCase(kase('verify-failed', cellId, `after sign: ${detail}`, now));
      const id = l0Card(`verify-failed:${cellId}:${now.toISOString().slice(0, 13)}`, cellId, `Sign verification failed (${detail})`);
      if (id) r.escalated.push(`verify:${cellId}#${id}`);
      if (failure?.error instanceof TickBudgetExpired) throw failure.error;
      return false;
    }
    state.signed[cellId] = completed.toISOString();
    state.signedFp = { ...(state.signedFp ?? {}), [cellId]: cellFingerprint(cellId, v) };
    if (state.reversed[cellId]) { delete state.reversed[cellId]; if (state.vetoFp) delete state.vetoFp[cellId]; if (state.vetoUndoFirst) delete state.vetoUndoFirst[cellId]; if (state.vetoContentFp) delete state.vetoContentFp[cellId]; } // new evidence lifted the veto
    settle(+completed);
    green.add(cellId.toUpperCase()); r.signed.push(cellId);
    if (state.door?.[cellId]) { const { [cellId]: _gone, ...rest } = state.door; state.door = rest; }
    // Signed on the receipt of its pull request: one run on today's main is ordered behind it. It holds nothing up, and a red opens a repair.
    if (proven.state !== 'accepted' && contract && reviewContext?.main && ports.openMainRed && promiseScenes(contract).length) {
      try { orderBehind(loanRoot(), { at: now.toISOString(), cell: cellId, version: view.version ?? '', main: reviewContext.main }); }
      catch (e) { Object.assign(r, { behind: { errors: [`${cellId}: ${e instanceof Error ? e.message : String(e)}`] } }); }
    }
    // JUDGE-MAIN-RED-NOT-BLOCKING ②: a scene red on main by a main baseline (not a registered xfail — that one is main's own record)
    // goes to one «main 빨강» cell, once per scene
    if (sim.need === 'met' && sim.mainRed?.length && ports.openMainRed) for (const red of sim.mainRed.filter(x => x.basis.some(b => b.startsWith('main-')))) {
      const key = `main-red:${red.scene}`;
      if (state.sent[key]) continue;
      let id: string | null = null; try { id = ports.openMainRed(red, cellId); } catch { id = null; }
      if (id) { state.sent[key] = now.toISOString(); mem.appendCase(kase('main-red', red.scene, `${red.scene} main 기존 빨강 (${red.basis.join('·')}) — ${cellId} 서명 · 칸 ${id}`, now, [`cell:${id}`, `cell:${cellId}`])); }
    }
    if (wait) r.e4.waiting++;
    const came = cameOf.get(cellId);
    if (came && rcStats) rcStats.greens[came.how]++;
    mem.appendCase(kase('sign', cellId, `${v.why} · 기준: ${decision.note}${wait ? ` · ${E4_WAIT_MARK}` : ''}`, completed, [...v.evidence, `cell:${cellId}`],
      { tier: plan.values.get(cellId)?.tier, ...(doneBy ? { doneBy } : {}), criterion: decision.basis, signBudget, rowAnswers, ...(decision.model ? { model: decision.model } : {}), ...(came ? { came } : {}) }));
    return true;
  };
  // A lower-grade green is revisited when a real receipt is attached. The snapshot-guarded
  // evidence write cannot replace a concurrent edit or a changed status.
  if (ports.appendGrade) for (const snapshot of view.cells) {
    if (snapshot.status !== 'green' || (opts.signOnly && snapshot.id !== opts.signOnly) ||
      !Array.isArray(snapshot.contract?.live_proof) || ['unknown', 'real'].includes(signatureGrade(snapshot.evidence ?? ''))) continue;
    if (roomMs() <= 0 || !signs.hasTime()) break;
    try {
      const cell = ports.readCell(snapshot.id);
      if (!cell || cell.status !== 'green' || hasFailedLiveProof(cell)) continue;
      const previous = signatureGrade(cell.evidence ?? '');
      if (previous === 'unknown' || previous === 'real') continue;
      const declared = cell.contract?.live_proof;
      if (!Array.isArray(declared) || !declared.length) continue;
      const essential = /핵심 경계:\s*([a-z][a-z0-9-]*)/iu.exec(`${cell.title ?? ''}\n${cell.body ?? ''}\n${cell.doneCriterion ?? ''}`)?.[1];
      const live = liveProofState(cell);
      if (live.state === 'wait' && live.wait === 'live-unknown') continue;
      const mix = evidenceGrade({ cell: cell.id, evidence: cell.evidence ?? '', boundaries: declared.map(p => p.kind), essential,
        scene: cell.contract?.sim?.device ?? 'synthetic', verified: gradeableLiveLines(cell, live) });
      const rank = { sim: 0, hybrid: 1, real: 2 } as const;
      if (rank[mix.grade] <= rank[previous]) continue;
      const line = `🟢 판정 집사 등급 갱신 ${now.toISOString().slice(0, 16)}Z — 실제 증명 도착 · evidence-grade@1 · grade=${mix.grade} · ${mix.mix}`;
      ports.appendGrade(cell, line);
      mem.appendCase(kase('sim-run', cell.id, line, now, [`cell:${cell.id}`]));
    } catch (error) {
      mem.appendCase(kase('verify-failed', snapshot.id, `grade update: ${String(error).slice(0, 160)}`, now));
    }
  }
  // E4 auto-link on a green cell: no desk-backed receipt yet (an unscoped run or a legacy summary only) → submit the pinned,
  // version-scoped run the current criterion needs; the simLinks pass above appends its verified receipt on a later tick.
  if (links && ports.desk && view.version) {
    let greenRuns = 0;
    const greenCells = fromCursor(view.cells, c => c.id === state.greenEvidenceCursor);
    if (!opts.signOnly) delete state.greenEvidenceCursor;
    for (const c of greenCells) {
      if (greenRuns >= runsCap || roomMs() <= 0 || !prelude.hasTime()) {
        if (!opts.signOnly) state.greenEvidenceCursor = c.id;
        partial ||= !prelude.hasTime();
        break;
      }
      if (c.status !== 'green' || linked.has(c.id) ||
          state.reversed[c.id] || namedByHold(view.holds, c.id, now) || (opts.signOnly && c.id !== opts.signOnly)) continue;
      if (assessSimEvidence({ cellId: c.id, criterion: c.doneCriterion ?? '', e4Line: null, prs: [] }, { summaries: [] }).need !== 'missing') continue;
      try {
        const facts = withTickBudget(prelude, () => measured('freshFacts', () => ports.freshFacts(c)));
        const req = requiredSimRuns(c, facts);
        if (!req) continue;
        // a receipt verified for THIS cell (id · version · current landed head · every required scene) skips; a bare prefix,
        // a damaged line or a stale head does not — the pinned run goes again (the desk dedupes identical params)
        const desked = new Set(links.lines?.(c, facts) ?? []);
        const backed = (c.evidence ?? '').split(/\r?\n/u).filter(l => desked.has(l)).join('\n'); // a forged / gc'd line is not a receipt
        if (currentSimE4Receipts(backed, { cell: c.id, version: view.version, prs: req.prs, scenes: req.missing.runs!.scenes })) continue;
        const ran = selfRun(c.id, c, req.missing, req.prs, req.missing.runs!.head);
        greenRuns++;
        if (ran.note) mem.appendCase(kase('sim-run', c.id, `green E4: ${ran.note}`, now, [`cell:${c.id}`]));
      } catch (e) {
        if (e instanceof TickBudgetExpired) {
          if (!opts.signOnly) state.greenEvidenceCursor = c.id;
          partial = true;
          break;
        }
        mem.appendCase(kase('verify-failed', c.id, `green sim E4: ${String(e).slice(0, 160)}`, now, [`cell:${c.id}`]));
      }
    }
  }
  startSigning();
  const signLeftSec = Number.isFinite(signs.remainingMs()) ? Math.round(signs.remainingMs() / 1000) : null; // not-policy: unit conversion
  const actionsStarted = clock();
  let signPassAt: string | null = null; // OP-PHASE sign_every_min: this tick opened a sign pass (every sign in it goes on)
  const parallelPolicy = loadSignParallelPolicy();
  let assessments = 0, failures = 0, degraded = false;
  // SCENES-ASKED-BEFORE-THE-LINE (12-28): a scene run was asked for only at a cell's turn in the sign line. The line ended first in three rounds
  // in a row, 304 cells told «request limit, next round» were never asked for again, no scene came back and nothing could be signed for 88 minutes.
  // The runs are asked for here, the cells owed one from an earlier round first. A cell just asked for gives up its turn: its answer wakes the judge.
  const sceneAsked = new Set<string>();
  // SCENE-MEASURED-ON-MAIN: today's text of the scene stands in no cited landing. Its run is asked for on today's main, a fixed number a round, and the
  // same text at most a few times: main moves on, and a scene that runs half the repository could be asked for in every round.
  let mainSceneAsks = 0;
  /** False = its turn has not come in this round; the cell is owed the ask. */
  const askSceneOnMain = (cell: string, run: { readonly world: string; readonly scene: string; readonly pr: number }, why: string): boolean => {
    const main = reviewContext?.main, text = mainSceneText(run.world, run.scene);
    if (!main || !/^[0-9a-f]{40}$/u.test(main) || text === null) return true;
    if (state.sent[wideKey(run, text)]) return true;
    const { prefix, asks } = mainAsks(cell, run, text);
    if (asks.some(([key, at]) => key === prefix + main || now.getTime() - Date.parse(at) < retryMs) || asks.length >= pv('scene_on_main_try_max', 3)) return true;
    if (mainSceneAsks >= pv('scene_on_main_ask_max', 3)) return false;
    const module = sceneModule(run.world, run.scene);
    if (module && ports.sceneRunsMoreThan?.(main, module, pv('scene_on_main_files_max', Infinity))) {
      mainSceneAsks++; // the count reads the repository, so it takes a place of this round
      state.sent[wideKey(run, text)] = now.toISOString();
      return true;
    }
    const note = deskSubmit('sim-scene', { world: run.world, scene: run.scene, pr: String(run.pr), head: main, on_main: main, cell, ...(view.version ? { version: view.version } : {}) });
    if (note === null) return false;
    mainSceneAsks++;
    state.sent[prefix + main] = now.toISOString();
    mem.appendCase(kase('sim-run', cell, `${run.world}/${run.scene} asked for on main ${main.slice(0, 12)} — ${note} — ${why}`, now, [`cell:${cell}`])); // not-policy: length of a short commit name
    return true;
  };
  let sceneAsks: { asked: number; owed: number; onMain?: number } = { asked: 0, owed: 0 };
  if (ports.desk && !opts.signOnly && level === 'live') {
    const owedBefore = new Set(state.sceneAskCarry ?? []), owed: string[] = [];
    const room = signs.slice(pv('scene_ask_first_sec', 60) * 1000); // not-policy: unit conversion
    const turns = plan.actions.flatMap(a => a.kind === 'sign' && (owedBefore.has(a.cell) || decided.get(a.cell) !== 'carry') ? [a.cell] : []);
    for (const id of [...new Set([...turns.filter(id => owedBefore.has(id)), ...turns])]) {
      const c = cellsById.get(id);
      if (!c || c.status !== 'yellow' || waiting.has(id) || linked.has(id) || signCapped(id) || namedByHold(view.holds, id, now) || view.recovery) continue;
      if (readyNow[id]?.runs === false) continue; // a row of an older build has no answer here and is assessed
      const sentAt = state.sent[selfRunKey('sim-run', id, view.build)];
      if (sentAt && now.getTime() - Date.parse(sentAt) < retryMs) continue; // its run is on the way
      if (!room.hasTime()) { if (owedBefore.has(id)) owed.push(id); continue; }
      try {
        const refs = evidencePrRefs(c.evidence ?? '').filter(pr => ports.merged?.has(pr) !== false);
        if (!refs.length || refs.some(pr => !view.prFacts.get(pr)?.landedHead || ports.pendingFacts?.(pr))) { if (owedBefore.has(id)) owed.push(id); continue; }
        if (copiedWhy(c) !== null || sceneProof(c, view.prFacts).state === 'accepted') continue;
        const prs = boundPrs(id, refs.filter(pr => view.prFacts.get(pr)!.merged), pr => view.prFacts.get(pr)?.binding ?? null, GREEN_RULES.prBinding).bound.map(pr => {
          const f = view.prFacts.get(pr)!;
          return { pr, head: f.landedHead, scenes: f.scenes ?? [], diffScenes: f.diffScenes ?? [], ...(f.diffReadFailed ? { diffReadFailed: true } : {}), simTests: f.simTests ?? [], files: f.files };
        });
        const sim = withTickBudget(room, () => assessSim(id, c, prs));
        const before = desk.submitted;
        if (sim.need === 'missing') for (const run of sim.mainRuns ?? []) if (!askSceneOnMain(id, run, sim.why)) owed.push(id);
        if (sim.need !== 'missing' || sim.infra || !sim.runs?.scenes.length) {
          if (desk.submitted > before && sim.need === 'missing') { sceneAsked.add(id); rememberRefusal(id, c, sim.why); }
          continue;
        }
        const { note } = selfRun(id, c, sim, prs, view.prFacts.get(sim.runs.pr)?.ledgerHead);
        // As in the sign line: the refusal stands until a scene summary changes the inputs, so the cell takes no turn before its run is back.
        if (desk.submitted > before) { sceneAsked.add(id); rememberRefusal(id, c, sim.why); mem.appendCase(kase('sim-run', id, 'scene run asked for before the sign line', now, [`cell:${id}`])); }
        else if (note.includes(DESK_LIMIT_NOTE)) owed.push(id); // a run already on its way is not owed
      } catch (e) {
        if (!(e instanceof TickBudgetExpired)) { mem.appendCase(kase('verify-failed', id, `scene ask: ${String(e).slice(0, 160)}`, now)); continue; }
        owed.push(id);
      }
    }
    state.sceneAskCarry = [...new Set(owed)];
    Object.assign(r, { sceneAsks: sceneAsks = { asked: sceneAsked.size, owed: new Set(owed).size, ...(mainSceneAsks ? { onMain: mainSceneAsks } : {}) }, ...(unassessed ? { planLeft: unassessed } : {}) });
    persist();
  }
  // RECEIPTS-ASKED-BEFORE-THE-LINE (12-28): test runs of landed pull requests were asked for behind the sign line only. The line used all the time, none was asked
  // for in 11 hours, and 159 cells stood on receipts whose gate had stopped at a merge conflict and was never repeated on main. A few of each kind (at
  // the landed head · on main) have their turn here; the others keep theirs behind the line. What a receipt must prove is unchanged.
  if (ports.desk && !opts.signOnly && level === 'live' && !view.recovery) {
    const first = pv('receipt_ask_first_max', 5), room = signs.slice(pv('receipt_ask_first_sec', 20) * 1000); // not-policy: unit conversion
    const requests = plan.actions.filter((a): a is ReceiptAsk => a.kind === 'pregate-light');
    const taken = new Set<Action>();
    for (const kind of [requests.filter(a => !a.onMain), requests.filter(a => a.onMain)]) for (const a of kind.slice(0, first)) {
      if (!room.hasTime()) break;
      if (askReceipt(a)) taken.add(a);
    }
    if (taken.size) plan.actions.splice(0, plan.actions.length, ...plan.actions.filter(a => !taken.has(a)));
    Object.assign(r, { receiptAsks: { asked: taken.size, left: requests.length - taken.size } });
    persist();
  }
  await measuredAsync('shards', () => shards.dispatch(plan.actions, async (batch, index) => {
  let pending: Promise<void>[] = [];
  const flushSigns = async () => { await Promise.all(pending); pending = []; };
  // Signs of one shard are written one after another. A cell that steps aside for its reading leaves the line and joins its end again.
  let lineEnd: Promise<void> = Promise.resolve();
  const reading = new Map<string, Promise<void>>();
  // What is said about a sign waits for that sign: such an action goes behind the others while its cell is still being read.
  const line = [...batch];
  for (let i = 0; i < line.length; i++) {
    const a = line[i]!;
    if (a.kind !== 'sign' || pending.length >= (degraded ? parallelPolicy.degrade_concurrency : parallelPolicy.concurrency)) await flushSigns();
    const about = a.kind === 'answer-hand' ? a.afterSign : a.kind === 'withdraw-escalation' ? a.cell : undefined;
    if (about && reading.has(about)) {
      if (i < batch.length) { line.push(a); continue; }
      await reading.get(about);
    }
    if ('cell' in a && linked.has(a.cell) && (a.kind === 'sign' || a.kind === 'e4-attach')) continue; // judge the new snapshot next tick
    if (opts.signOnly && !((a.kind === 'sign' || a.kind === 'lesson' || a.kind === 'dispute') && a.cell === opts.signOnly)) continue;
    // Before any run or judgment. Not remembered as a refusal: the other cells' rows are not in this cell's key.
    if (a.kind === 'sign') {
      const why = copiedWhy(board.find(c => c.id === a.cell));
      if (why) { r.notSigned.push({ cell: a.cell, why }); continue; }
    }
    // JUDGE-SIGN-BUDGET-REFUSAL-CACHE C1: the refusal stands on unchanged inputs — its reason, no read, no judgment, no budget
    if (a.kind === 'sign' && waiting.has(a.cell)) continue;
    if (a.kind === 'sign' && sceneAsked.has(a.cell)) { r.notSigned.push({ cell: a.cell, why: 'its scene run was asked for in this round' }); continue; }
    if (a.kind === 'sign' && rcStats && decided.get(a.cell) === 'carry') {
      const row = refusals.get(a.cell)!;
      const ageMin = Math.max(0, Math.floor((now.getTime() - Date.parse(row.at)) / 60_000)); // not-policy: unit conversion
      if (row.wait === 'live-proof' || row.wait === 'live-unknown') {
        const cell = ports.readCell(a.cell);
        const live = cell ? liveProofState({ ...cell, contract: cell.contract ?? undefined }) : null;
        waitForLiveProof(a.cell, row.why, row.wait, live?.state === 'wait' ? live.kinds : []);
      } else r.signRefused.push({ cell: a.cell, why: row.why, ...(row.wait ? { wait: row.wait } : {}), carriedMin: ageMin });
      if (row.bookkeeping) bookkeeping.push(row.bookkeeping);
      rcStats.carried++; rcStats.oldestCarriedMin = Math.max(rcStats.oldestCarriedMin ?? 0, ageMin);
      continue;
    }
    if (!clockOf(a).hasTime()) {
      partial = true;
      if (a.kind === 'sign') {
        deferSign(a.cell);
        r.notSigned.push({ cell: a.cell, why: '틱 서명 예산 소진 — 다음 틱' });
      } else pendingWork.push(actionKey(a));
      continue;
    }
    let acquired: CellGrant | null = null;
    try {
      switch (a.kind) {
        case 'lesson': {
          state.reversed[a.cell] = now.toISOString();
          state.vetoFp = { ...(state.vetoFp ?? {}), [a.cell]: 'undo:' + JSON.stringify([a.verdictKey ? a.fp : (state.signedFp?.[a.cell] || a.fp), undoRows?.fingerprint(a.cell) ?? '']) };
          if (state.vetoUndoFirst) delete state.vetoUndoFirst[a.cell];
          if (state.vetoContentFp) delete state.vetoContentFp[a.cell];
          const vetoContent = undoRows?.vetoFingerprint(a.cell);
          if (vetoContent) (state.vetoContentFp ??= {})[a.cell] = vetoContent;
          if (a.verdictKey) state.sent[a.verdictKey] = now.toISOString();
          mem.appendLesson({ at: now.toISOString(), cell: a.cell, text: a.text, from: 'JUD' });
          mem.appendCase(kase('lesson', a.cell, a.text, now));
          break;
        }
        case 'dispute': { // JUDGE-STANDARD-ONE-YAML: ONE L0 dispute card ⊕ ONE owner FU request · the sign action follows
          state.sent[a.verdictKey] = now.toISOString();
          state.disputed = { ...(state.disputed ?? {}), [a.cell]: a.fp };
          if (!std) break;
          const d = disputeOf(a.cell, a.from || 'JUD', { stands: false, key: a.key, why: a.why }, a.evidence, std);
          const cardId = ports.post(`${d.card.key}:${a.fp.slice(0, 40)}`, d.card.to, cardBody(d.card), 'request');
          const fuTo = ownerOf(a.cell) ?? L0;
          const fuId = ports.post(`std-fu:${a.cell}:${a.verdictKey}`, fuTo, d.fu, 'request');
          if (cardId !== null) r.escalated.push(`dispute:${a.cell}#${cardId}`);
          mem.appendCase(kase('standard-dispute', a.cell, `${a.from} 거절 ${a.why}${a.key ? ` (${a.key})` : ''} → 이의 사건 · 서명 · FU 요청 ${fuTo}`, now,
            [`cell:${a.cell}`, ...(cardId !== null ? [`msg:${cardId}`] : []), ...(fuId !== null ? [`msg:${fuId}`] : [])]));
          break;
        }
        case 'sign': {
          if (signCapped(a.cell)) break;
          acquired = shards.claim(a.cell, index);
          if (!acquired) { deferSign(a.cell); break; }
          const grant = acquired;
          // JUDGE-TICK-COMPLETE (12-07: 19 ticks in a row killed at the 1800 s sub-thread cap mid sign pass · no report, no state, no
          // beat for 15 h): past the deadline no new sign starts — the cell stays yellow and its actions run first next tick (state.signCarry)
          // A plan can outlive its snapshot. Stop deterministic missing prerequisites at the
          // automatic action door too, before running evidence or entering the sign executor.
          // No negative cache: repaired evidence is reconsidered on the next tick. Security
          // still follows the executor's existing escalation path; it rechecks before signing.
          const current = withTickBudget(signs, () => ports.readCell(a.cell));
          if (!signs.hasTime()) throw new TickBudgetExpired();
          // JUDGE-SIM-INFRA-ERROR-NOT-REFUSAL: a cell no longer on the ledger is no judgment (65 «cell gone» refusals in 10 h) — skipped, no case
          if (!current) { r.gone.push(a.cell); break; }
          // OP-PHASE RECOVERY: a cell (or a PR) of the cause in force waits — no sign, no E4 submit · the hold lifts with the phase
          const hold = view.recovery ?? null;
          const held = hold ? recoveryCovers(hold, a.cell, hold.prs.size && current ? evidencePrRefs(current.evidence ?? '') : []) : null;
          if (held) { r.notSigned.push({ cell: a.cell, why: `${held} — 서명 보류` }); break; }
          // OP-PHASE sign_every_min (MAINT · BUDGET-TIGHT): the sign pass runs at most this often (0 = every tick · the shipped NORMAL)
          const gapMin = pv('sign_every_min', 0);
          if (gapMin > 0 && state.lastSignPassAt && signPassAt !== now.toISOString() && now.getTime() - Date.parse(state.lastSignPassAt) < gapMin * 60_000) {
            r.notSigned.push({ cell: a.cell, why: `서명 틱 간격 ${gapMin}분 안(국면 손잡이 · 마지막 ${state.lastSignPassAt.slice(11, 16)}Z)` }); break;
          }
          signPassAt = now.toISOString(); state.lastSignPassAt = signPassAt;
          let checked: Parameters<typeof trySign>[6];
          if (current.status === 'yellow') {
            const pre = resolveFactsWithDoorPrecheck(
              {
                cell: current,
                viewPrFacts: view.prFacts,
                held: state.door?.[a.cell],
                rules: rulesFor(current),
                nowMs: now.getTime(),
                doorHoldMs,
              },
              signFacts,
            );
            if (!signs.hasTime()) throw new TickBudgetExpired();
            // No intervening await or evidence write. The post-judgment revalidation still runs.
            if (!a.e4Run) checked = { cell: current, pre };
            if (pre.doorHeld) {
              await flushSigns();
              // A same-tick replay of the refusal is still the stale plan, not a new refusal; direct commands and later ticks retain the door report.
              const sameTickReplay = pre.doorHeld.at === now.toISOString();
              if (opts.signOnly || !sameTickReplay) r.signRefused.push({ cell: a.cell, why: pre.doorHeld.why });
              else r.notSigned.push({ cell: a.cell, why: pre.doorHeld.why });
              r.doorHeld!.push({ cell: a.cell, reason: pre.doorHeld.reason });
              rememberRefusal(a.cell, current, pre.doorHeld.why);
              break;
            }
            const door = judgeCell(current, pre.facts, GREEN_RULES, stampedRows, sceneProof);
            if (door.kind === 'missing') {
              r.notSigned.push({ cell: a.cell, why: door.why });
              closeDoor(a.cell, current, pre.facts, pre.doorFp, door.why);
              break;
            }
          }
          if (a.e4Run) await flushSigns();
          let e4Ran = false;
          if (a.e4Run && ports.desk && view.version) { // GATE-DESK: the E4 is submitted; the sign goes on now with «E4 대기»
            const note = deskSubmit('e4-evidence', { cell: a.cell, version: view.version, build: view.build ?? 'unknown' });
            if (note !== null) { markE4(a.cell); mem.appendCase(kase('e4-run', a.cell, note, now, [`cell:${a.cell}`])); }
          } else if (a.e4Run && ports.runEvidence && view.version && runAllowed()) { // opportunistic E4 first; its result never blocks the sign
            markE4(a.cell); persist();
            const run = ports.runEvidence(a.cell, view.version, Math.floor(roomMs())); e4Ran = true;
            r.e4.tried++; if (run.rc === 0) r.e4.ok++; else r.e4.fail++;
            mem.appendCase(kase('e4-run', a.cell, `evidence run rc ${run.rc} — ${run.out.slice(-160)}`, now, [`cell:${a.cell}`]));
          }
          const turn = lineEnd;
          let stepAside = (): void => {};
          const aside = new Promise<void>(go => { stepAside = go; });
          const sign: Promise<void> = withTickBudget(signs, () => trySign(a.cell, a.doneBy, e4Ran, turn, grant, () => {
            stepAside();
            reading.set(a.cell, sign);
            return () => { const before = lineEnd; lineEnd = sign; return before; };
          }, checked)).then(ok => {
            if (ok) shards.report.workers[index]!.signed++;
          }, async e => {
            if (e instanceof FactsWait) return;
            if (e instanceof TickBudgetExpired) { deferSign(a.cell); return; }
            await turn;
            const cause = e instanceof Error ? e.message : String(e);
            r.notSigned.push({ cell: a.cell, why: cause });
            deferSign(a.cell);
            mem.appendCase(kase('verify-failed', a.cell, cause, now));
          }).finally(grant.release);
          lineEnd = Promise.race([sign, aside]);
          pending.push(lineEnd);
          acquired = null; // the pending decision now owns release
          // Let already-resolved decomposition and judgment run before the next deadline check.
          await Promise.resolve();
          await Promise.resolve();
          break;
        }
        case 'e4-attach': { // NO-AUTO-PAPER-CELLS: the evidence run writes its E4 line onto this same (green) cell
          if (ports.desk && view.version) { // GATE-DESK: submitted — the desk's run appends the E4 line to this cell
            const note = deskSubmit('e4-evidence', { cell: a.cell, version: view.version, build: view.build ?? 'unknown' });
            if (note !== null) { markE4(a.cell); mem.appendCase(kase('e4-run', a.cell, `E4 대기 → ${note}`, now, [`cell:${a.cell}`])); }
            break;
          }
          if (!ports.runEvidence || !view.version || !runAllowed()) break;
          markE4(a.cell); persist();
          const run = ports.runEvidence(a.cell, view.version, Math.floor(roomMs()));
          r.e4.tried++; if (run.rc === 0) r.e4.ok++; else r.e4.fail++;
          mem.appendCase(kase('e4-run', a.cell, `E4 대기 → evidence run rc ${run.rc} — ${run.out.slice(-160)}`, now, [`cell:${a.cell}`]));
          break;
        }
        case 'pregate-light': { // GATE-DESK-PREGATE-LIGHT-KIND: missing same-head receipt on a bound merged PR → auto-submit to desk
          askReceipt(a);
          break;
        }
        case 'policy-review': {
          const id = ports.post(a.key, 'OP', `[policy review · effect withheld] ${a.cell}: ${a.why}. 확인 후 결정해 주세요.`, 'request');
          if (id) { state.sent[a.key] = now.toISOString(); r.escalated.push(`${a.cell}#${id}`); mem.appendCase(kase('escalate-cell', a.cell, a.why, now, [`msg:${id}`])); }
          break;
        }
        case 'restriction-expired': {
          const id = ports.post(a.key, a.to, `[restriction expired] ${a.id} (${a.scope}) expired at ${a.expires} (was: ${a.reason}) — it no longer blocks signing.${a.more ? ` The same for ${a.more.length} more: ${a.more.map(x => x.id).join(', ')}.` : ''}`, 'info');
          if (id) { for (const key of [a.key, ...(a.more ?? []).map(x => x.key)]) state.sent[key] = now.toISOString(); mem.appendCase(kase('restriction-expired', a.scope, `${a.to} · ${a.id} expired ${a.expires}`, now, [`msg:${id}`])); }
          break;
        }
        case 'escalate-cell': {
          const v = plan.verdicts.get(a.cell);
          const id = v?.kind === 'security' ? standSecurity(a.cell, v, a.key) : l0Card(a.key, a.cell, a.why);
          if (id === 'loop' || state.sent[a.key]) break; // JUD-KINGDOM-LOOP-TAKEOVER: with the review loop — re-judged next tick on its result
          state.sent[a.key] = now.toISOString();
          if (id) { r.escalated.push(`${a.cell}#${id}`); mem.appendCase(kase('escalate-cell', a.cell, a.why, now, [`msg:${id}`])); }
          break;
        }
        case 'withdraw-escalation': {
          const escCell = a.cell;
          const esc = mem.cases(1000).filter(c => (c.kind === 'escalate-cell' || c.kind === 'standard-review' || c.kind === 'standard-veto') && c.subject === escCell).at(-1);
          const escId = esc?.refs?.find(x => x.startsWith('msg:'))?.slice(4);
          const signed = r.signed.includes(a.cell);
          const body = signed
            ? `[판정 집사] 보안 4종 올림 ${escId ? `#${escId} ` : ''}철회 → ${a.cell} 서명 완료 (규칙 ${RULES_VERSION}: 시험·픽스처·문서는 실행 코드가 아니다) — 조치 불필요`
            : `[판정 집사] 보안 4종 올림 ${escId ? `#${escId} ` : ''}철회 — ${a.cell} 는 보안 4종이 아니다(규칙 ${RULES_VERSION}). 아직 초록 아님: ${a.verdict.why} — 채워지면 자동 서명`;
          // JUD-KINGDOM-LOOP-TAKEOVER: a review-loop request (no mail was sent) is withdrawn silently — nobody was asked anything
          const loopOnly = esc?.kind === 'standard-review' && !escId && !!esc.refs?.some(x => x.startsWith('review:'));
          const id = loopOnly ? 0 : ports.post(`withdraw:${a.cell}:${RULES_VERSION}`, esc?.kind === 'standard-review' ? (ownerOf(a.cell) ?? L0) : L0, body, 'info');
          if (id !== null) { delete state.sent[a.key]; mem.appendCase(kase('escalation-withdrawn', a.cell, body.slice(0, 200), now, [...(escId ? [`msg:${escId}`] : []), ...(id ? [`msg:${id}`] : [])])); }
          break;
        }
        case 'expire-holds': {
          const stamped = new Map<string, number>();
          if (undoRows) for (const id of new Set(view.holds.filter(h => h.unlock.trim() === 'stamped').flatMap(h => h.cells))) {
            try {
              const cell = ports.readCell(id);
              if (!cell) continue;
              const result = everyRowProven(cell, view.prFacts);
              if (result.proven) stamped.set(id, result.count);
            } catch { /* unreadable evidence keeps the hold */ }
          }
          for (const row of ports.expireHolds(BUTLER_SEAT, { merged: ports.merged, green, stamped })) { r.expired.push(row.id); mem.appendCase(kase('hold-expire', row.id, row.audit, now, [`hold:${row.id}`])); }
          break;
        }
        case 'hold-owner-mail': {
          if (!std) break;
          const id = ports.post(a.key, L0, `[판정 집사 · HOLD 주인 지정 요청] ${a.hold}: 이 HOLD의 책임자를 지정해 주세요.`, 'request');
          if (id !== null) {
            state.sent[a.key] = now.toISOString();
            r.escalated.push(`${a.hold}#${id}`);
            mem.appendCase(kase('hold-escalate', a.hold, 'HOLD 주인 지정 요청', now, [`hold:${a.hold}`, `msg:${id}`]));
          }
          break;
        }
        case 'propose-narrow': case 'escalate-hold': {
          const to = a.kind === 'propose-narrow' ? a.to : L0; // JUD-LOOP-STANDARDS hold.unanswered_to: l0
          const id = ports.post(a.key, to, a.body, 'request');
          state.sent[a.key] = now.toISOString();
          if (id) {
            (a.kind === 'propose-narrow' ? r.proposed : r.escalated).push(`${a.hold}#${id}`);
            mem.appendCase(kase(a.kind === 'propose-narrow' ? 'hold-propose' : 'hold-escalate', a.hold, a.body.slice(0, 160), now, [`hold:${a.hold}`, `msg:${id}`]));
          }
          break;
        }
        case 'notify-freed': {
          if (state.sent[a.key]) break;
          const id = ports.post(a.key, a.hand, a.body, 'info');
          state.sent[a.key] = now.toISOString(); r.freed.push(a.hand);
          mem.appendCase(kase('hand-freed', a.hand, a.body.slice(0, 120), now, [`hold:${a.hold}`, ...(id ? [`msg:${id}`] : [])]));
          break;
        }
        case 'answer-hand': {
          const signedCell = a.afterSign;
          if (signedCell && !r.signed.includes(signedCell)) { // the sign did not land → never say «signed»; JUD decides
            const why = r.signRefused.find(x => x.cell === signedCell)?.why ?? 'sign not verified';
            const id = ports.escalateHand(a.hand, L0, `${signedCell} 서명 실패(${why}) — ${L0} 판단 필요(정책 밖)`);
            if (id) { r.escalated.push(`hand#${a.hand.id}`); mem.appendCase(kase('hand-escalate', `#${a.hand.id}`, `sign failed: ${why}`, now, [`msg:${id}`])); }
            break;
          }
          const id = ports.answerHand(a.hand, a.text, a.owner, a.deadline, a.refs);
          if (id) { r.answered.push(a.hand.id); mem.appendCase(kase('hand-answer', `#${a.hand.id}`, a.text.slice(0, 200), now, [...a.refs, `msg:${id}`])); }
          break;
        }
        case 'escalate-hand': {
          const id = ports.escalateHand(a.hand, a.to ?? L0, a.text);
          if (id) { r.escalated.push(`hand#${a.hand.id}`); mem.appendCase(kase('hand-escalate', `#${a.hand.id}`, a.text.slice(0, 200), now, [`msg:${id}`])); }
          break;
        }
        case 'voice-hand': {
          const out = level === 'live' && ports.voiceHand ? await withTickBudget(work, () => tickRead(Infinity, () => ports.voiceHand!(a.hand, a.facts))).catch(e => {
            if (e instanceof TickBudgetExpired) throw e;
            return null;
          }) : null;
          if (out?.action === 'resolve') {
            const id = ports.answerHand(a.hand, out.text, out.owner, out.deadline, ['voice']);
            if (id) { r.answered.push(a.hand.id); mem.appendCase(kase('hand-answer', `#${a.hand.id}`, `voice: ${out.text.slice(0, 180)}`, now, [`msg:${id}`])); }
          } else {
            const text = out?.action === 'escalate' ? out.text : `판정 판단이 필요한 ✋ — ${a.facts}${level !== 'live' ? ` (판정 집사 ${level}: 목소리 꺼짐)` : ''}`;
            const id = ports.escalateHand(a.hand, L0, text);
            if (id) { r.escalated.push(`hand#${a.hand.id}`); mem.appendCase(kase('hand-escalate', `#${a.hand.id}`, text.slice(0, 200), now, [`msg:${id}`])); }
          }
          break;
        }
      }
    } catch (e) {
      if (e instanceof FactsWait) continue;
      if (e instanceof TickBudgetExpired) {
        partial = true;
        if (a.kind === 'sign') deferSign(a.cell);
        else pendingWork.push(actionKey(a));
        continue;
      }
      const cause = e instanceof Error ? e.message : String(e);
      const cell = actionCell(a);
      if (a.kind === 'sign') signActionFailed = true;
      if (cell && a.kind === 'sign') {
        r.notSigned.push({ cell, why: cause });
        deferSign(cell);
      }
      mem.appendCase(kase('verify-failed', cell ?? a.kind, cause, now));
    } finally { acquired?.release(); }
  }
  await flushSigns();
  await Promise.all(reading.values());
  }, a => {
    const tier = plan.values.get(actionCell(a) ?? '')?.tier;
    // Preserve refusal priority across shards as well as within each shard.
    return a.kind === 'sign' ? `${provenFirst(a)}:${tier ?? ''}:${rankOf(a)}` : tier;
  }));
  // An idle lane may pick up a publication that raced the sweep. Never sign a late result
  // in this pass. The desk still owns any unresolved PR (including a timed-out retry).
  const retry = ports.retryIdleFacts;
  if (retry) {
    for (const cell of deferredFacts.values()) {
      if (factsMs <= 0 || !signs.hasTime()) break;
      try {
        for (const [pr, row] of boundedFacts(() => retry(cell))) if (!row.carried) misses.delete(pr);
      } catch (error) {
        if (!(error instanceof FactsWait)) mem.appendCase(kase('verify-failed', cell.id, String(error), now));
        break;
      }
    }
  }
  for (const [cell, c] of deferredFacts) r.notSigned.push({ cell, why: 'Waiting for PR facts',
    waitsOn: evidencePrRefs(c.evidence ?? '').filter(pr => misses.has(pr)) });
  Object.assign(r, { shards: shards.report, factsMissDeferred: deferredFacts.size,
    ...(readings.asked ? { readings: { ...readings, waiting: readings.asked - readings.finished } } : {}) });
  const signed = new Set(r.signed);
  const refusedByCell = new Map(r.signRefused.map(x => [x.cell, x]));
  const reviews = ports.postLandReviews;
  const reviewAsks = reviews ? postLandReviewAsks(view.cells, view.prFacts) : [];
  let afterSignRun: PostSignRun = { values: new Map(), timings: {}, carried: [] };
  const afterSignClock = reportClock;
  if (!opts.eventDemand && !opts.signOnly) {
    afterSignRun = await runPostSignSteps([
      ...(reviews && reviewAsks.length ? [{ name: 'reviews.request', owedMs: REVIEWS_OWED_MS, run: () => {
        try { return pc.time('reviews.request', () => supplyPostLandReviews(reviews, reviewAsks)); }
        catch (error) { mem.appendCase(kase('verify-failed', 'post-land-reviews', String(error), now)); return null; }
      }}] : []),
      // Also when nothing is missing: rows that are due are read again, the re-measuring is handed on, and the report says what the last reader did.
      ...(ports.enqueueFacts ? [{ name: 'facts.submit', owedMs: FACTS_OWED_MS, run: () => pc.time('facts.submit', () => ports.enqueueFacts!(misses)) }] : []),
    ], afterSignClock, {
      carry: state.afterSignCarry,
      reserveMs: pv('tick_report_reserve_sec', 0) * 1000, // not-policy: policy value is already in seconds
      now: clock,
      progress: (step, seconds, carried) => view.progress?.(step, seconds, carried),
    });
    state.afterSignCarry = [...afterSignRun.carried];
    const reviewResult = afterSignRun.values.get('reviews.request');
    if (reviewResult !== undefined) Object.assign(r, { postLandReviews: reviewResult });
    const factsReader = afterSignRun.values.get('facts.submit');
    if (factsReader !== undefined) Object.assign(r, { factsReader });
    if (afterSignRun.carried.length) partial = true;
  }
  if (opts.eventDemand) {
    // A round for one cell ends here, before the report: without this line the wait for a person left no reason anywhere.
    for (const cell of view.cells) {
      const said = cell.status === 'yellow' && !r.signed.includes(cell.id) ? sceneProof(cell, view.prFacts) : null;
      if (said?.state === 'waits' && ![...r.notSigned, ...r.signRefused].some(row => row.cell === cell.id)) r.notSigned.push({ cell: cell.id, why: said.why });
    }
    persist(); return r;
  }
  const reportStarted = clock();
  pc.add('actions', reportStarted - actionsStarted);
  const reportCarry = new Set(state.reportCarry ?? []);
  const reportCells = reportCarry.size ? [...view.cells.filter(c => reportCarry.has(c.id)), ...view.cells.filter(c => !reportCarry.has(c.id))] : view.cells;
  const pendingReport: string[] = [];
  const reportSlice = reportClock.slice(Infinity, (view.reportDeadlineMs != null ? pv('tick_wake_reserve_sec', 0) : 0) * 1000); // not-policy: unit conversion
  // BUTLER-SIGN-MERGED-PATCHID: every yellow cell with a merged PR that is still unsigned gets its one-line reason — in the tick
  // report each tick, and as one «not-signed» case whenever that reason changes (never a silent «signed 0 refused 0»).
  for (const c of reportCells) {
    // a cell that left the not-signed state (signed · refused · signable · supply) forgets its last fingerprint, so the same
    // not-signed verdict coming back records again (JUDGE-C0-BUILD-SIM-DEVICE-UNSETTLEABLE review r3 — a transition, not a repeat)
    const forget = (): void => { if (state.sent[`not-signed:${c.id}`]) delete state.sent[`not-signed:${c.id}`]; };
    if (deferredFacts.has(c.id) || c.status !== 'yellow' || signed.has(c.id) || refusedByCell.has(c.id)) { forget(); continue; }
    const v = plan.verdicts.get(c.id);
    if (!v || (v.kind === 'missing' && v.missing.length === 1 && v.missing[0] === 'merged PR')) { forget(); continue; } // supply, not judging
    const why = notSignedWhy(c.id, v, view, state);
    if (!why) { forget(); continue; }
    r.notSigned.push({ cell: c.id, why });
    const key = `not-signed:${c.id}`; const fp = new Bun.CryptoHasher('sha256').update(notSignedFingerprint(c.id, v, why)).digest('hex').slice(0, 12);
    if (state.sent[key]?.endsWith(`#${fp}`)) continue;
    if (!reportSlice.hasTime()) { pendingReport.push(c.id); partial = true; continue; }
    mem.appendCase(kase('not-signed', c.id, why, now, [`cell:${c.id}`], { ...toExtra(writerOfCell(c.id, c)), tier: plan.values.get(c.id)?.tier }));
    state.sent[key] = `${now.toISOString()}#${fp}`;
  }
  if (ports.signOrders) pc.time('sign-orders.settle', () => {
    const cells = new Map(view.cells.map(c => [c.id, c]));
    for (const { id, cell } of orders) {
      const c = cells.get(cell);
      const completedStatus = c?.status === 'green' || c?.status === 'done' ? c.status : undefined;
      if (signed.has(cell) || completedStatus) {
        ports.signOrders!.settle(id, cell, null, null, completedStatus);
        continue;
      }
      const verdict = plan.verdicts.get(cell);
      const why = refusedByCell.get(cell)?.why ?? (verdict && notSignedWhy(cell, verdict, view, state));
      if (!why && c?.status === 'yellow') continue; // Budget deferrals stay pending.
      if (!refusedByCell.has(cell)) appendRefusalCase('sign-refused', cell, why || 'No eligible cell');
      const prs = evidencePrRefs(c?.evidence ?? '');
      const head = prs.length === 1 ? view.prFacts.get(prs[0]!)?.landedHead : null;
      ports.signOrders!.settle(id, cell, refusalCode(policy, why || 'No eligible cell'), head);
    }
  });
  const repeated = repeatedRefusals(state, policy, now.getTime());
  if (Object.keys(repeated).length) Object.assign(r, { repeatedRefusals: repeated });
  // JUD-LOOP-SIGN: the judge queue (lane per cell from the verdict kind) ⊕ the human judge wake with readback
  // (graphs/policies/judge-queue.yaml · src/kit/judge-queue): a judge seat woken and not started within readback → the next one.
  const queueIn: QueueIn[] = [];
  const reasons = new Map(r.notSigned.map(x => [x.cell, x.why]));
  const queueReadCarry = new Set(state.queueReadCarry ?? []);
  const pendingQueueReads: string[] = [];
  const queueCells = queueReadCarry.size
    ? [...view.cells.filter(c => queueReadCarry.has(c.id)), ...view.cells.filter(c => !queueReadCarry.has(c.id))]
    : view.cells;
  for (const c of queueCells) {
    if (c.status !== 'yellow' || signed.has(c.id)) continue;
    const v = plan.verdicts.get(c.id);
    if (!v || (v.kind === 'missing' && v.missing.length === 1 && v.missing[0] === 'merged PR')) continue;
    const refused = refusedByCell.get(c.id);
    // a carried refusal stands on the view's unchanged snapshot — no re-read (JUDGE-SIGN-BUDGET-REFUSAL-CACHE)
    if ((refused && refused.carriedMin === undefined) || queueReadCarry.has(c.id)) {
      try {
        if (!reportClock.hasTime()) throw new TickBudgetExpired();
        if (withTickBudget(reportClock, () => ports.readCell(c.id))?.status !== 'yellow') continue;
      } catch (e) {
        if (!(e instanceof TickBudgetExpired)) throw e;
        pendingQueueReads.push(c.id);
        partial = true;
        continue;
      }
    }
    queueIn.push({ cell: c.id, reason: queueReasonFor(v.kind, { vetoed: !!state.reversed[c.id], held: namedByHold(view.holds, c.id, view.now), refused: !!refused, reviewWait: refused?.wait === 'review' }), why: (refused?.why ?? reasons.get(c.id) ?? v.why).slice(0, 240) });
  }
  const qPolicy = loadJudgeQueuePolicy();
  const prior = Object.fromEntries(queueIn.filter(q => state.sent[`security:${q.cell}`]).map(q => [q.cell, { seat: BUTLER_SUPERVISOR, at: state.sent[`security:${q.cell}`]! }]));
  const qPlan = pc.time('queue.plan', () => planJudgeQueue(queueIn, state.judgeQueue ?? emptyQueueLedger(), new Map(view.cells.map(c => [c.id, { updatedAt: c.updatedAt, updatedBy: c.updatedBy }] as const)), qPolicy, now, prior));
  qPlan.rows.sort((a, b) => compareValue(
    { tier: a.reason === 'signable' ? plan.values.get(a.cell)?.tier ?? 'signature-only' : valueTier(a.reason), since: plan.values.get(a.cell)?.since ?? a.since },
    { tier: b.reason === 'signable' ? plan.values.get(b.cell)?.tier ?? 'signature-only' : valueTier(b.reason), since: plan.values.get(b.cell)?.since ?? b.since }, order));
  const woke: string[] = [];
  const wakeCarry = new Set(state.wakeCarry ?? []);
  const pendingWake: string[] = [];
  const wakeLedger = { ...qPlan.ledger.wake };
  const queueActions = [...qPlan.actions].sort((a, b) => Number(wakeCarry.has(b.key)) - Number(wakeCarry.has(a.key)));
  pc.time('queue.wake', () => {
    for (const a of queueActions) {
      if (!reportClock.hasTime()) {
        partial = true;
        pendingWake.push(a.key);
        const previous = state.judgeQueue?.wake[a.cell];
        if (previous) wakeLedger[a.cell] = previous;
        else delete wakeLedger[a.cell];
        continue;
      }
      const to = a.kind === 'wake' ? a.seat : a.to;
      const id = ports.post(a.key, to, wakeBody(a, qPolicy), a.kind === 'wake' ? qPolicy.wakeKind : 'request');
      woke.push(`${a.cell}→${to}${id !== null ? `#${id}` : ''}`);
      mem.appendCase(kase(a.kind === 'wake' ? 'jud-wake' : 'jud-wake-escalate', a.cell, `${to} · ${a.why}`.slice(0, 300), now, [`cell:${a.cell}`, ...(id !== null ? [`msg:${id}`] : [])]));
    }
  });
  if (qPolicy.error && !state.sent['judge-queue-policy']) { state.sent['judge-queue-policy'] = now.toISOString(); mem.appendCase(kase('verify-failed', 'judge-queue', qPolicy.error, now)); }
  // A deferred read cannot establish that an existing queue entry closed.
  const queueSince = { ...qPlan.ledger.since };
  for (const id of pendingQueueReads) {
    const since = state.judgeQueue?.since[id];
    const wake = state.judgeQueue?.wake[id];
    if (since) queueSince[id] = since;
    if (wake) wakeLedger[id] = wake;
  }
  state.judgeQueue = { since: queueSince, wake: wakeLedger };
  const capsuleEvidence = { candidates: 0, withCommand: 0, blocked: 0, landed: 0 };
  // Only bound, unsigned cells. The desk publishes evidence and the fenced sign pass re-reads it.
  const fleetGoals: import('../kit/review-loop/fleet.js').Goal[] = [], deviceTopics: string[] = [];
  const deviceTopicWaits: Array<{ cell: string; owner: string; since: string }> = [];
  const { simWorldScenes } = require('../kit/requirement-judge/sim-evidence-scenes.js') as typeof import('../kit/requirement-judge/sim-evidence-scenes.js');
  const scaleQueue: NonNullable<TickReport['scaleQueue']> = pc.time('scale.queue', () => qPlan.rows.flatMap(row => {
    const cell = cellsById.get(row.cell);
    const refs = evidencePrRefs(cell?.evidence ?? '').filter(pr => view.prFacts.get(pr)?.merged);
    const prs = boundPrs(row.cell, refs, pr => view.prFacts.get(pr)?.binding ?? null, GREEN_RULES.prBinding).bound;
    const bound = prs.flatMap(pr => {
      const head = view.prFacts.get(pr)?.landedHead;
      return head ? [{ pr, head }] : [];
    });
    if (row.lane !== 'jud' && cell && bound.length) {
      const contract = contractOf(cell);
      if (/real[- ]device|physical device|실기기/iu.test([cell.title, cell.doneCriterion].join(' '))) {
        deviceTopics.push(cell.id);
        deviceTopicWaits.push({
          cell: cell.id,
          owner: cell.owner?.split('/')[0]?.trim().toUpperCase() || L0,
          since: row.since,
        });
      }
      else if (contract?.universe?.length) {
        const proofs = proofRows(contract).map(r => r.proof);
        for (const ref of new Set(proofs.map(sceneRef))) {
          const [world, scene, extra] = ref?.split('/') ?? [];
          if (!world || !scene || extra !== undefined || !(ports.sceneWorlds ?? simWorldScenes)(world)?.has(scene)) continue;
          for (const { pr, head } of bound) fleetGoals.push({ kind: 'sim-scene', params: {
            cell: cell.id, world, scene, pr: String(pr), head, ...(view.version && view.prFacts.get(pr)?.ledgerHead === head ? { version: view.version } : {}) } });
        }
        const command = evidenceCommandOf(cell);
        if (command && view.version && view.build && contract.universe.some(({proof}) =>
          proof.kind === 'synthetic' && (proof.command ?? proof.ref) === command))
          fleetGoals.push({ kind: 'e4-evidence', params: { cell: cell.id, version: view.version, build: view.build, expected_command: command } });
      }
    }
    let evidenceCommandPresent: true | undefined;
    let path: string | undefined;
    // JUDGE-WORKERS-RUN-WHAT-IS-OPEN: a worker's run writes one line, the cell's own E4 line. It is asked only where that line is still
    // missing and could count: not for a cell that has it, not where every cited PR is another cell's, not while rows are to be written.
    const runCounts = !!cell && !simEvidenceLine(cell) && (!refs.length || prs.length > 0) && !cell.noRows && copiedWhy(cell) === null;
    // A hold stops the signature, not the evidence the signature will need.
    if (row.reason === 'hold' && bound.length) {
      const command = cell && evidenceCommandOf(cell);
      if (command && runCounts) { evidenceCommandPresent = true; path = scenePath(command); }
    }
    // Bound sign rows use pregate; unbound sign rows need a cell evidence command.
    if (row.reason === 'missing' || (row.reason === 'signable' && !bound.length)) {
      const command = cell && evidenceCommandOf(cell);
      // JUDGE-LANDED-CELL-NO-COMMAND-MAIL: the work of a cell with a landed PR is done — it waits for receipts and a signature, which the
      // judge collects itself (12-22: 36 requests in a day, 18 of the 19 cells had landed).
      if (!command && prs.length) {
        capsuleEvidence.landed++;
        return [];
      }
      capsuleEvidence.candidates++;
      if (!command) {
        capsuleEvidence.blocked++;
        const owner = cell?.owner?.split('/')[0]?.trim().toUpperCase();
        // JUDGE-DONEPROOF-UNSUPPORTED-FALLBACK: name what was passed over (doneProof · title · done-when) and why
        const passed = cell ? evidenceFallbackNote(evidenceCommandResolution(cell)) : null;
        const why = `Evidence command missing for ${row.cell}. Add a supported command to the cell title or done-when before capsule dispatch.${passed ? ` (${passed})` : ''}`;
        for (const to of new Set(['BRD', 'DSP', ...(owner ? [owner] : [])])) {
          // a request that now names the refusals is a new event for a cell that already got the bare one
          const key = `evidence-command-missing:${view.version ?? '?'}:${row.cell}:${to}${passed ? `:${createHash('sha256').update(passed).digest('hex').slice(0, 12)}` : ''}`;
          if (state.sent[key]) continue;
          try {
            const id = ports.post(key, to, why, 'request');
            if (id === null) continue;
            state.sent[key] = now.toISOString();
            mem.appendCase(kase('evidence-command-return', row.cell, why, now, [`cell:${row.cell}`, `msg:${id}`], { to }));
          } catch (e) {
            mem.appendCase(kase('verify-failed', row.cell, `Evidence command return to ${to} failed: ${String(e)}`, now));
          }
        }
        return [];
      }
      capsuleEvidence.withCommand++;
      if (row.reason === 'signable' || runCounts) { evidenceCommandPresent = true; path = scenePath(command); }
    }
    const eligible = evidenceCommandPresent ? { ...row, evidenceCommandPresent, ...(path ? { scenePath: path } : {}) } : row;
    return bound.length ? bound.map(binding => ({ ...eligible, ...binding })) : [eligible];
  }));
  Object.assign(r, { ...(ports.desk?.redWaits ? { redWaits: ports.desk.redWaits() } : {}), fleetGoals, deviceTopics, queue: qPlan.rows, ...(pendingQueueReads.length ? { queueUnread: pendingQueueReads.length } : {}), scaleQueue, queueKpi: { ...qPlan.kpi, woken: Object.keys(wakeLedger).length }, capsuleEvidence, woke });
  if (!opts.signOnly && reportClock.hasTime() && deviceTopicWaits.length) {
    const byOwner = new Map<string, Array<{ cell: string; since: string }>>();
    for (const item of deviceTopicWaits) {
      const list = byOwner.get(item.owner) ?? [];
      list.push({ cell: item.cell, since: item.since });
      byOwner.set(item.owner, list);
    }
    const dayTag = now.toISOString().slice(0, 10);
    // source: #60957
    const dayMs = 24 * 3_600_000; // not-policy: 24 hours in milliseconds
    for (const [owner, items] of byOwner) {
      const sentKey = `device-shortage:${owner}`;
      const lastAt = state.sent[sentKey] ? Date.parse(state.sent[sentKey]) : NaN;
      if (!Number.isNaN(lastAt) && now.getTime() - lastAt < dayMs) continue;
      const summary = items
        .slice()
        .sort((a, b) => a.since.localeCompare(b.since) || a.cell.localeCompare(b.cell))
        .map(item => `${item.cell} (since ${item.since})`)
        .join(', ');
      const body = `Features waiting for real-device evidence (${items.length}): ${summary}`;
      try {
        const id = ports.post(`device-shortage:${owner}:${dayTag}`, owner, body, 'info');
        if (id === null) continue;
        state.sent[sentKey] = now.toISOString();
        mem.appendCase(kase('device-shortage', owner, body, now, [...items.map(i => `cell:${i.cell}`), `msg:${id}`], { to: owner, deviceTopics: items.map(i => i.cell) }));
      } catch (e) {
        mem.appendCase(kase('verify-failed', items[0]!.cell, `Device shortage notice to ${owner} failed: ${String(e)}`, now));
      }
    }
  }
  finishJudgeStage(mem.root, stageDecision, state.signTimes ?? Object.values(state.signed).map(Date.parse), qPlan.rows.map(row => (now.getTime() - Date.parse(row.since)) / 60_000));
  state.frozenLast = Object.fromEntries(plan.frozen);
  // report: one OP digest per 30 min, only when something closed or stuck
  const moved = r.signed.length + r.expired.length + r.escalated.length + r.answered.length + r.proposed.length;
  let digest: number | null = null;
  if (reportClock.hasTime() && moved && (!state.lastDigestAt || now.getTime() - Date.parse(state.lastDigestAt) >= DIGEST_EVERY_MS)) {
    const since = state.lastDigestAt ?? new Date(now.getTime() - DIGEST_EVERY_MS).toISOString();
    const recent = mem.cases(500).filter(c => c.at > since);
    const n = (k: Case['kind']) => recent.filter(c => c.kind === k).length;
    digest = pc.time('digest.post', () => ports.post(`butler-digest:${now.toISOString().slice(0, 16)}`, 'OP',
      `[판정 집사 · 30분] 초록 ${new Set(recent.filter(c => c.kind === 'sign').map(c => c.subject)).size} · HOLD 만료 ${n('hold-expire')} · 좁히기 제안 ${n('hold-propose')} · ✋ 답 ${n('hand-answer')} · JUD 올림 ${n('hand-escalate') + n('escalate-cell') + n('hold-escalate')} · 묶인 손 ${plan.frozen.size} — eln loop butler status`, 'status'));
    state.lastDigestAt = now.toISOString();
  }
  if (!opts.signOnly) {
    wall.checkpoint(signCarry);
    state.workCarry = pendingWork;
    state.reportCarry = pendingReport;
    state.queueReadCarry = pendingQueueReads;
    state.wakeCarry = pendingWake;
    state.lastRound = { at: now.toISOString(), candidates: plan.actions.filter(a => a.kind === 'sign').length, signed: r.signed.length, refused: r.signRefused.length,
      outOfTime: signCarry.length, factsWait: (view.factsWaiting ?? []).length, scenesAsked: sceneAsks.asked, scenesOwed: sceneAsks.owed };
  }
  state.lastTickAt = now.toISOString();
  state.rulesVersion = RULES_VERSION;
  pc.time('state.persist', () => persist());
  pc.add('report', clock() - reportStarted);
  const observedWaits: Record<string, { count: number; seconds: number }> = { ...waits, aiAnswers: waits.criterion, ...(ports.signRoadTimings?.() ?? {}) };
  observedWaits.longestBlocked = { count: 1, seconds: longestBlockedMs / 1000 };
  return { ...r, ...(!signActionFailed ? { signBudget } : {}), ...(partial || deferredSigns || deferredRuns ? { partial: true as const } : {}), digest, ...(ports.desk ? { desk } : {}), ...(rcStats ? { refusalCache: rcStats } : {}), ...(opts.measureWaits ? { waits: observedWaits, signRound: { signed: r.signed.length, refused: r.signRefused.length, carried: deferredSigns } } : {}), budget: { ...(view.signRecovery ? { signLeftSec } : {}), phases: pc.phases(), limitSec: budgetSec, usedSec: Math.round((clock() - tickStartMs) / 1000), deferredRuns, deferredSigns, ...(Object.keys(afterSignRun.timings).length ? { afterSign: { timings: afterSignRun.timings, carried: afterSignRun.carried } } : {}) } };
}
