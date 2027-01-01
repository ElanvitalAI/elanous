import { isLedgerRefusal } from './refusal-events.js';
import type { MainReceiptFields } from './receipt-rules.js';
import { isPrListComplete } from './pr-list-completeness.js';
import { capsuleRefusal } from './capsule-refusal.js';
import { holdKeyNumber, warnInvalidHoldKey } from './hold-keys.js';
import { emitSignal } from '../kit/supervision/signals.js';
import { isNonExecutablePath } from '../judge-butler/done-when.js';
import { policiesDir } from '../kit/ops-values/reader.js';
import { parse as parseYaml } from 'yaml';
import { eligibleMove, queueHeadMoves } from './smart-merge/head-move.js';
import { HEAD_MOVE_LOCK, headMoveClockAlive, headMoveOrder } from './smart-merge/head-move-clock.js';
import { guardCrashed } from '../land-guard/direct-land-result.js';
import { sweepFinisherKnobs } from './finisher-knob.js';
import { assertControlPlaneWriteFenced, controlPlaneFencePath, resolveWriteGeneration } from '../hq/fence.js';
import type { HqDeps } from '../hq/hq.js';
/**
 * Land graph — «judge → land» under judge-kingdom autonomy (👑 11-25 20:3x).
 *
 * Golden path = what Claude OP did by hand ~20× on 11-25 through seat-state/OPS/tools/coach-land.sh →
 * seat-state/OP/tools/op-direct-land-v2.sh:
 *   ① same-head pregate receipt (RES/evidence/PREGATE-GREEN/<PR>-<head12>-<host>/) whose focused raw says 0 fail
 *   ② ratchet · tsc · isolation preflight on the merge result (op-direct-land-v2.sh — the SAME command, not a copy)
 *   ③ Terra findings: only the security-4 classes bind (real bugs fixed by the author, edges → FU)
 *
 * JUD-RELAX (CEO 11-21…11-26 · 0.3.38 P0) — the land rule, exactly:
 *   land ⇔ same-head receipt ∧ (focused 0 fail ∨ baseline-name-diff introduced 0 ∨ L0 doc-only)
 *          ∧ no JUD veto (hold) ∧ (path ∉ security-4 ∨ Terra PASS/WARN on this head with no security finding)
 *   - focused 0 fail is also proven by the receipt's own focused step exit 0 when the host swept the raw (bun exits 0 ⇔ 0 fail).
 *   - no per-PR JUD «functional judgement» wait and no hot-file JUD review: JUD keeps the veto only (holds · JUD HOLD verdicts).
 *   - pregate's generic «security REVIEW_REQUIRED» is a warning; only the security-4 paths need a Terra review.
 *   ④ land (--match-head-commit) + post-notice to OP + COACH-ACTIONS ledger row
 * Every refusal is a typed class with one card to the PR author carrying the exact fix.
 *
 * Modes: `shadow` (default) records would-land / would-refuse and never merges; `live` only when config
 * `land.graph.mode = live`. Concurrency = the guardian's land slot cap (src/kit/stage-slots · graphs/policies/stage-slots.yaml)
 * when its snapshot is fresh, else `land.graph.slots` — lands per tick; a single tick lock.
 * JUD/OP can HOLD a PR (`eln land hold <PR> --reason`) — re-checked right before the merge.
 * Idempotent resume: a `landing` row without `landed` is resolved from the PR state on the next tick; a `landed` row
 * without `noticed` re-posts the notice. A PR is never landed twice (ledger + MERGED state both checked).
 *
 * TRAIN-MANAGER v4 (LOOP-AGENT-V4-FANOUT · CEO 12-02): with a desk (live deps) the land command is a GATE-DESK job (kind
 * land-run · src/land-graph/land-desk.ts) — the tick collects finished lands first, settles them (landed · refused · retry once),
 * counts open jobs as held slots ⊕ files, then only submits. The lock no longer spans a 20–40 min land (12-02 실측: ticks of 30–46
 * min past run_timeout 1800 s → the rail canary's false stall).
 *
 * State: <stateRoot>/land-graph/{ledger.jsonl, holds.json, tick.lock}.
 */
import { landExcludedDetail, noteRepairWake, smartMergeEngineHash, type RepairExclusion } from '../kit/smart-merge/repair-lane.js';
import { readRepairCellClaims } from '../worker/assign.js';
import { CLOSE_PROPOSAL_ACTION, REBUILD_ACTION, conflictCloseCard, conflictFilesOf, loadConflictRoutePolicy, routeConflict, type ConflictRoutePolicy } from './conflict-route.js';
import { actualRow, appendHotRow, hitRate, landRow, matchRecordCell, readHotRows, type HotRow } from '../kit/feature-overlap/hot-record.js';
import type { EarlyIntegrationTrigger } from '../kit/feature-overlap/claim-ops.js';
import { debug } from '../debug/log.js';
import { createHash } from 'node:crypto';
import { indexLandLedger } from './ledger-index.js';
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { security4Hits } from '../judge-butler/done-when.js';
import { inheritedHold, noteLetGo } from './inherited-hold.js';
import { opsNumber } from '../kit/ops-values/reader.js';
import { mainSecurityStatus, measureMainSecurity, readMainSecurityState, windowRoom, writeMainSecurityState, type MainLandReads } from './post-land-main.js';
import { appendSecurityFu, assessChange, checkHitsFromWhy, comparePostLandCandidates, DEFAULT_SECURITY_FU_POLICY, inSecurityWindow, loadSecurityFuPolicy, readSecurityFuQueue, scorePostLandReview, securityClassesOf, type ChangeAssessment } from './post-land-security-fu.js';
import { runSettlementPass } from './post-land-security-settlement.js';
import { reviewSubject } from '../kit/stage-ledger/review.js';
import { DEFAULT_SECURITY_RECEIPT_LINE, skippedReview, type SecurityReviewState } from './security-review-policy.js';
import { isParkedRepairWhy, type ReviewAdmission } from './review-hold.js';
import { loadNoSpinPolicy, type NoSpinPolicy } from './no-spin/policy.js';
import { isDocOnly, measuredPreexistingOnly as preexistingOnlyOf, noFocusedStage as noFocusedStageOf } from './receipt-rules.js';
import { evaluateLandVetoes, landRefusalRecipient, vetoOwner, type VetoKind, type VetoMark } from '../org/land-authority.js';
import type { OrgDeps } from '../org/org-map.js';
import type { CellMatch } from './cell-link.js';
import { loadTickBudgetPolicy } from '../kit/loop-tick-budget/index.js';
import { decideProgress } from './decide-progress.js';
import { checkIncidentFreeze, inspectActiveIncidentState } from '../ops/incident-mode.js';
import { agingCard, conflictEvidence, headAtOf, isFreshPr, judgePrAging, type AgingStage, type HeadAtSource, type PrAgingPolicy } from '../kit/pr-aging/index.js';
import { finishCandidateKey, type FinisherDesk } from './finisher-desk.js';
import { autofixesPerHour, finishKindFor, readBook, runFinisher, settle, stalePrs, writeBook, type FinishCand, type FinishDeps, type FinishOutcome } from './finisher.js';
import { recordFinisherKpi, type FinisherKpi } from './finisher-kpi.js';
import {
  classifyPrDirtyReason,
  decideBudgetRank,
  reviewHeldPart,
  prHoldFingerprint,
  prMetaHash,
  readDecideCache,
  mergeSinglePrCacheEntry,
  redecideSinglePr,
  writeDecideCache,
  DECIDE_CACHE_SCHEMA,
  type DecideCacheEntry,
  type DecideRemeasured,
  type DirtyReason,
  type IncrementalDecideDeps,
  type IncrementalDecideStats,
} from './incremental-decide.js';
import { classifyIsolationExit, classifyWaiverExit, guardErrorClass, isolationCause, legacyGuardError, legacyIsolationUnmeasured, legacyWaiverMisclassification, nextAction, redVerdict, TSC_LAND_RETRIES, tscUnmeasured, tscUnmeasuredCause, waiverCause, type NextAction, legacyRatchetUnmeasured, ratchetUnmeasured, ratchetSuiteTimeout, ratchetUnmeasuredPolicy, ratchetUnmeasuredReason, gateFixAfter, type GateFix, ratchetTimeoutOnly, ratchetTimeoutRow, RATCHET_TIMEOUT_MARK } from './red-receipt.js';
import { coordinatorOf, fillFix, reconcileIncidents, resolveOwner, type IncidentPolicy, type IncidentTick, type Refusal } from './refusal-incident.js';
import { checkDeclaredOrder } from './declared-order.js';
import { acquireLockSync } from '../storage/file-lock.js';
import { acquireLock, landHome, pidAlive } from './land-lock.js';
export { acquireLock, landHome, lockHolderAlive, pidAlive } from './land-lock.js';
import { createDecideStepClock, NO_DECIDE_STEPS, timedDecideDeps, type DecideSteps } from './decide-steps.js';
import { rehomeCurrent, type ReceiptRehome, type RehomeJob, type RehomeOutcome } from './receipt-rehome.js';
import { seatOf } from '../kit/writer-seat/index.js';
import { repairPromise } from './post-land-repair.js';
import { repairCellPass, type RepairCellDeps, type RepairCellPolicy, type RepairCellTick } from './repair-cell.js';
import {
  reconcileMergedLandRepairCells,
  type ReconcileMergedRepairCellsDeps,
  type ReconcileMergedRepairCellsResult,
} from '../../scripts/release-loop/repair-pr-landed.js';
import { ownRevertAdvice, ownRevertHeads, unmeasuredRevert } from '../kit/smart-merge/own-revert.js';
import { ownOnlyRevert, ownRevertAcrossHeads } from './refusal-heal.js';
import { CHURN_REFUSALS, isPriority, landOrder, orderBasis, readySinceMap } from './lane-order.js';
import {
  factsCacheKey,
  factsInputFingerprint,
  collectFactsAtHq,
  orderDecideFanout,
  readFactsCache,
  toDecideFacts,
  writeFactsCache,
  type FactsDesk,
  type FactsFanoutSummary,
} from './decide-fanout.js';
import type { LandDecidePolicy } from './train/plan.js';
import { droppedHeadOf, type QueueDrop } from './train/queue-drop.js';

export { CHURN_REFUSALS, byWait, churnVictims, isChurnRow, isPriority, landOrder, orderBasis, readySinceMap, unblocksOf } from './lane-order.js';

export type Mode = 'shadow' | 'live';

export interface PrInfo {
  mergeableNow?: boolean;
  headMove?: 'CONFLICTING' | 'BEHIND';
  number: number; head: string; base: string; draft: boolean; state: 'OPEN' | 'CLOSED' | 'MERGED';
  title: string; author: string; files: string[];
  /** Head branch name (same-repo PRs) — the finisher merges fresh main into it. */
  headRef?: string;
  /** true = head lives in a fork; the finisher never pushes there. */
  crossRepo?: boolean;
  /** ISO creation time — STALE-PR-24H. */
  createdAt?: string;
  /** ISO last-activity time (gh updatedAt) — PR-ZOMBIE-AGING's head-age fallback when the head commit is not local. */
  updatedAt?: string;
  /** ISO merge completion time when state === 'MERGED' (used by crash-resume doneAt stamping). */
  mergedAt?: string;
  mergeSha?: string;
  /** PR body — LAND-CELL-LINK reads its «칸: ID» line. */
  body?: string;
  /** Label names — part of the refusal context (LAND10-RESTICKY-REFUSAL) when the lister fetches them. */
  labels?: string[];
}
export function fleetProposalParent(pr: PrInfo): number | null {
  if (pr.state !== 'OPEN' || pr.base === 'main' || pr.crossRepo) return null;
  const match = /^fleet proposal for #([1-9]\d*)$/i.exec(pr.title.trim());
  return match ? Number(match[1]) : null;
}

export interface Receipt extends MainReceiptFields {
  /** The head conflicts with main and this landing commit was measured instead. Read by the judge only. */ landingCommit?: string;
  /** A conflicting GREEN is not a completed measurement for the finisher. */
  disagreeingGreenHost?: string;
  inferredHost?: boolean;
  hostDisagreement?: boolean;
  retryOfHost?: string;
  mtimeMs?: number;
  passedSteps?: string[];
  dir: string; head: string; host: string; focused: string[]; rawDir: string;
  /** exit of the receipt's own `focused` step (pregate records it in steps[]); null when the receipt has no focused step. */
  focusedExit?: number | null;
  /** rawSha256['focused.raw'] of the receipt — a local raw copy counts only when its SHA matches. */
  focusedSha?: string;
  /** pregate grade (L0 · L1 · L1d · L2 · L3); L0 = comment-or-doc-only, which runs no focused stage. */
  grade?: string;
  /** pregate A244 ③ focused-vs-main on the same host: failures of the head that also fail on main (newFailures = head-only names). */
  focusedBaseline?: { mine: number; onMain: number; newFailures: string[] };
  /** Why the receipt's comparison with main could not be used (absent when it could). */
  baselineUnread?: string;
  /** PATCHID-1127: patch-id of the PR-own change (diff merge-base(main, head)..head) the receipt was taken on. */
  patchId?: string;
  /** LAND-NO-SPIN (a): the main sha pregate merged and measured on (receipt.json `base`). */
  base?: string;
  /** RECEIPT-IDENTITY-NO-MERGE-BASE: the same PR-own change keyed by `git patch-id --verbatim` (whitespace counts) — what the land
   *  identity kit judges on when the old head cannot be measured under `identity.whitespace_counts: true`. */
  patchIdVerbatim?: string;
  /** Set when this receipt was taken on an older head whose PR-own change is the same (only main was merged since). */
  reusedFrom?: string;
  /** How the older head's receipt was carried: same stable patch-id · or LAND10-FINISHER-WAIT own-diff (clean main merges only,
   *  PR-own +/- lines identical — main moving a context line next to a hunk no longer voids the receipt). */
  reusedVia?: 'patch-id' | 'own-diff';
  /** LAND-STEWARD RED-RECEIPT: the receipt came from PREGATE-RED — its failed steps (src/land-graph/red-receipt.ts). */
  red?: { failed: Array<{ name: string; exit: number }>; failure?: string;
    /** The run ended before its first step was recorded. */ noStep?: true;
    /** Another server that stopped on this head for the same reason before any check. */ alsoOn?: string };
  /** LAND-GATE-REQUIRE-CONTRACT-SCENE: the pregate contract-scene check on this head.
   *  green = every bound cell's required proof scene was present (or none was owed) and ran green ·
   *  red = a required scene was missing or red · absent = this head was admitted without the check.
   *  Omitted = a receipt from before the check existed (not a scene-less PR). */
  contractScenes?: 'green' | 'red' | 'absent';
}
/** A baseline failure-name diff receipt (land-name-diff-check.py format) for this head: every head failure also fails on main. */
export interface BaselineDiff { receipt: string; command: string; headPass: number; headFail: number }
/** The Terra review of this exact head (review-results/pr-<PR>-<head12>.json). */
export interface TerraReview {
  verdict: string;
  securityFindings: string[];
  /** Explicit scorer receipt for the changed lines, not merely a list of files. */
  diffRead?: { pr: number; head: string; diff: string };
  /** Non-security functional must-fix findings (TC 3-axis separation · auto-waiver forbidden). */
  mustFix?: string[];
}
/** Parsed bun summary of the focused raw · or `swept`: the raw is gone (pregate rawDir is a host temp dir) and only the receipt's step exit is left. */
export type Focused = { pass: number; fail: number } | { swept: true; exit: number } | 'unreadable';
export const focusedCounts = (f: Focused | null): { pass: number; fail: number } | null => (f && typeof f === 'object' && 'pass' in f ? f : null);

export type RefusalClass =
  | 'no-receipt' | 'stale-head' | 'focused-unreadable' | 'baseline-failing-focused' | 'no-focused-stage'
  | 'isolation-gate' | 'test-interference' | 'ratchet-preflight' | 'tsc' | 'merge-conflict' | 'base-not-main' | 'waits-on-base' | 'review-disposition'
  | 'receipt-security-repair' | 'review-must-fix' | 'security-finding' | 'review-required' | 'held' | 'stale-base-revert' | 'head-moved' | 'main-moved-overlap' | 'gh-error' | 'land-error'
  | 'needs-finisher' | 'tsc-timeout' | 'pregate-red' | 'ratchet-unmeasured'
  | 'tsc-preflight' | 'content-vanished' | 'contract-scene-absent';

/** LAND-STACK-BASE-WAIT (0.4.3 P0): live state of the PR owning a stacked PR's non-main base branch. */
export type BasePrInfo =
  | { readonly state: 'OPEN'; readonly number: number }
  | { readonly state: 'MERGED'; readonly number?: number; readonly head?: string | null }
  | { readonly state: 'CLOSED'; readonly number: number }
  | { readonly state: 'UNKNOWN' };

/** TI-ATTRIBUTION (AUTOPSY-LAND-TEST-INTERFERENCE · 71 repeats): the test-interference ratchet scans the WHOLE repository
 * on the merge result, but the historic prescription always told the AUTHOR to fix «changed test files». When the fresh
 * violation lines name no file of this PR's diff (allowlist drift / a pattern another PR interleaved onto main), that
 * prescription is unactionable and the refusal just re-fires every tick. Split the two: only a violation file inside the
 * PR diff is the author's; everything else is allowlist drift → the steward tightens the allowlist, never the author. */
export type TiAttribution = { authorFiles: string[]; driftFiles: string[] };
const TI_VIOLATION_LINE = /^(?:RATCHET_TEST\s+\+\s+)?"?(\S+\.test\.tsx?):(\d+) \[(?:body-dynamic-import|chdir-without-restore|env-without-restore|bare-unmount-with-window|short-child-timeout)\]/gm;
export function attributedTestInterference(rawText: string, changedFiles: readonly string[]): TiAttribution {
  const changed = new Set(changedFiles.map((f) => f.replace(/^\.\//, '')));
  const authorFiles = new Set<string>();
  const driftFiles = new Set<string>();
  for (const m of rawText.matchAll(TI_VIOLATION_LINE)) {
    const file = m[1]!.replace(/^\.\//, '');
    (changed.has(file) ? authorFiles : driftFiles).add(file);
  }
  return { authorFiles: [...authorFiles], driftFiles: [...driftFiles] };
}
export interface ReviewAxisClassification {
  /** Axis 1: security-4 file path contact — triggers review only; never blocks as security by itself. */
  readonly security4PathContact: readonly string[];
  /** Axis 2: actual security-4 findings — binds as `refuse security-finding`, auto-waiver forbidden. */
  readonly actualSecurity4Findings: readonly string[];
  /** Axis 3: non-security functional `mustFix` on a `fail` review — distinct `review-must-fix`, auto-waiver forbidden. */
  readonly functionalMustFix: readonly string[];
  /** True only when both actual security-4 findings and functional `mustFix` are empty. */
  readonly autoWaiverAllowed: boolean;
}

/** 3-axis review classifier separating path contact, actual security-4 findings, and non-security functional mustFix. */
export function classifyReviewAxes(files: readonly string[], terra: TerraReview | null | undefined): ReviewAxisClassification {
  const security4PathContact = security4Hits([...files]);
  const actualSecurity4Findings = terra?.securityFindings.filter(Boolean) ?? [];
  const functionalMustFix = actualSecurity4Findings.length === 0
    && terra
    && terra.verdict.toLowerCase() === 'fail'
    ? (terra.mustFix ?? []).map(s => s.trim()).filter(Boolean)
    : [];
  return {
    security4PathContact,
    actualSecurity4Findings,
    functionalMustFix,
    autoWaiverAllowed: actualSecurity4Findings.length === 0 && functionalMustFix.length === 0,
  };
}

/** Explicit, line-oriented landing dependencies in a PR body. */
export function declaredAfter(body: string | null | undefined): number[] {
  return [...new Set([...((body ?? '').matchAll(/^\s*(?:착지\s*순서\s*:\s*)?after\s*:?\s*#([1-9]\d*)\s*$/gim))].map(m => Number(m[1])))];
}

/** Resolve all unmerged ancestors so cycles cannot silently deadlock. Failure to read is a wait, never permission to land. */
export async function orderedAfter(pr: PrInfo, get: (n: number) => Promise<PrInfo | null>): Promise<{ action: 'wait' | 'refuse'; why: string } | null> {
  const visiting = new Set<number>();
  const visited = new Set<number>();
  let pending: number | null = null;
  async function visit(p: PrInfo): Promise<string | null> {
    if (visiting.has(p.number)) return `ordered-after cycle at #${p.number}`;
    if (visited.has(p.number)) return null;
    visiting.add(p.number);
    for (const n of declaredAfter(p.body)) {
      if (visiting.has(n)) return `ordered-after cycle at #${n}`;
      let dep: PrInfo | null;
      try { dep = await get(n); } catch { dep = null; }
      if (!dep || dep.state !== 'MERGED') {
        pending ??= n;
        if (dep) { const cycle = await visit(dep); if (cycle) return cycle; }
      }
    }
    visiting.delete(p.number);
    visited.add(p.number);
    return null;
  }
  const cycle = await visit(pr);
  return cycle ? { action: 'refuse', why: cycle } : pending === null ? null : { action: 'wait', why: `ordered-after #${pending} not merged or unreadable` };
}

export type Action = 'land' | 'refuse' | 'wait' | 'hold' | 'skip';
/**
 * CONFLICT-REWORK-CLS-GAPS: the repair lane already names these two, but the land tick used to skip them with no cls,
 * so repairCellPass never planned a cell. train-pretsc → tsc-preflight (fix the typecheck). vanished → content-vanished
 * (close; the lane does not close the PR). Anything else returns null and the tick keeps the merge-conflict route.
 */
export function repairOffClassDecision(off: { cause?: 'train-pretsc'; state: string }): { cls: 'tsc-preflight' | 'content-vanished'; next: NextAction } | null {
  if (off.cause === 'train-pretsc') return { cls: 'tsc-preflight', next: { owner: 'author', action: 'fix the standalone typecheck (repair lane case · LAND-REPAIR cell)' } };
  if (off.state === 'vanished') return { cls: 'content-vanished', next: { owner: 'author', action: 'close the PR (its own diff is empty after merging main · repair lane does not close it)' } };
  return null;
}

export interface Decision { action: Action; cls?: RefusalClass; why: string; lane?: 'L0-doc-only' | 'normal'; card?: Card;
  /** LAND-NO-SPIN (c): the land rides on focused failures that also fail on main — baseline debt (not the PR's fault). */
  debt?: { via: 'focused-baseline' | 'name-diff'; mine: number; /** null = the name-diff receipt does not count main's failures */ onMain: number | null } }
export interface Card { to: string[]; body: string }

/** Terra finding categories that bind (memory rule 11-25: only security-4 bind; other findings → FU). */
export { legacyReviewSecurity, legacyReviewSecurityCount, SECURITY4 } from '../kit/review-loop/proof.js';

/** Security-4 paths: ONE shared table with the judge-butler's green function (GREEN-DEFINITION-ONE · src/judge-butler/done-when.ts) —
 *  executable code only (tests · fixtures · docs never count) and the land path's authority boundary only. */
export { SECURITY4_PATHS, security4Hits } from '../judge-butler/done-when.js';
/** Terra review verdicts that clear a security-4 path (with no security finding). */
export const TERRA_CLEAR = ['pass', 'warn'];

export { isDocOnly } from './receipt-rules.js'; // one definition with the judge-butler (BUTLER-SIGN-MERGED-PATCHID)

/** The exact fix each refusal class asks of the author (or the owner seat). */
// KPI-OWNERS (11-29): host / tsc-capacity fixes belong to the guardian (수호자) — RES has no reader (kit/mail-door addresses.yaml)
export function fixFor(cls: RefusalClass, pr: PrInfo, extra = ''): { to: 'author' | 'JUD' | 'GUARDIAN' | 'OP'; fix: string } {
  const h = pr.head.slice(0, 12);
  switch (cls) {
    case 'no-receipt': return { to: 'author', fix: extra || `no pregate receipt for head ${h} — run \`pregate.py ${pr.number} --light\` on a host of \`eln world facts get hosts.pregate\`` };
    case 'stale-head': return { to: 'author', fix: `receipt is for ${extra} but head is ${h} (pushed after pregate) — re-run \`pregate.py ${pr.number} --light\` for the current head` };
    case 'receipt-security-repair': return { to: 'GUARDIAN', fix: extra };
    case 'focused-unreadable': return { to: 'GUARDIAN', fix: `focused raw of the receipt is unreadable (host down / ssh fail${extra ? ` · ${extra}` : ''}) — re-run pregate or restore the host` };
    case 'baseline-failing-focused': return { to: 'author', fix: `focused set has failing tests (${extra}) — if they already fail on main, re-scope focused to the changed files' tests; else fix them, push, re-run pregate` };
    case 'no-focused-stage': return { to: 'author', fix: 'receipt has no focused tests but the PR changes code — add the changed files\' tests to the focused set and re-run pregate' };
    case 'isolation-gate': return { to: 'author', fix: `isolation gate failed on the merge result${extra ? ` (${extra})` : ''} — replace homedir()/~ hardcodes with effectiveInstanceRoot()/config-dir paths, push, re-run pregate` };
    // rc 6 of the land command = the always-ratchets preflight on the merge result (enqueue-ratchet-preflight):
    // separate true test-interference ratchet failures from generic ratchet-preflight failures (resource-facts / policy-constants / gh-door-spawn / rules-contract).
    // TI-ATTRIBUTION: split author-fixable (a violation file inside this PR's diff) from allowlist drift (no violation file
    // of the whole-repo scan is in the diff) — the drift case routes to the steward (OP), never the author.
    case 'test-interference': {
      const drift = /attribution: drift\b/.test(extra);
      if (drift) return { to: 'OP', fix: `test-interference ratchet failed on the merge result, but NO named violation file is in this PR's diff (allowlist drift / interleaved main) — the steward tightens the allowlist: \`bun scripts/ratchets/test-interference-patterns.ts --update-allowlist\` on fresh main${extra ? ` (${extra})` : ''}; this PR re-runs pregate after that, the author has nothing to fix` };
      return { to: 'author', fix: `test-interference ratchet failed on the merge result${extra ? ` (${extra})` : ''} — run \`bun scripts/ratchets/test-interference-patterns.ts\` on changed test files, fix the named pattern, push the fix and re-run pregate` };
    }
    case 'ratchet-preflight': return { to: 'author', fix: `ratchet preflight failed on the merge result${extra ? ` (${extra})` : ''} — fix the named ratchet rows (move hardcoded host / seat / model / expiry / path / threshold literals to the policy or resource-facts kit; gh spawns to gh-cli), push the fix and re-run pregate` };
    case 'tsc': return { to: 'author', fix: `tsc preflight failed on the merge result${extra ? ` (${extra})` : ''} — \`git merge origin/main\`, fix type errors, push, re-run pregate` };
    case 'merge-conflict': return { to: 'author', fix: 'merge conflict / base moved — the land train can request a resolution patch' };
    case 'base-not-main': return { to: 'author', fix: `base is ${extra} (stacked PR) — land the base PR first or retarget to main` };
    case 'waits-on-base': return { to: 'author', fix: `waiting on base ${extra} — auto-retargets to main when base lands` };
    case 'review-disposition': return { to: 'author', fix: 'Terra same-head findings lack dispositions — answer each finding (fixed-in-this-head / out-of-scope-followup …) in the waiver' };
    case 'review-must-fix': return { to: 'author', fix: `non-security functional mustFix finding(s) open (auto-waiver forbidden): ${extra} — fix on a new head or obtain individual CLAUDE-OP/OP per-finding disposition` };
    case 'security-finding': return { to: 'author', fix: `Terra security-4 finding(s) open: ${extra} — fix them (these bind); other findings stay FU` };
    // LAND-NO-SPIN (d): the review loop reviews it (no author hand) — the card tells the landing owner, who acts only if it stalls.
    case 'review-required': return { to: 'OP', fix: `review required (${extra}) — the review loop reviews this PR-own diff once (graphs/policies/review-mix.yaml picks terra | claude-acp); nothing to do unless it stalls (\`elanous self review ${pr.number}\`)` };
    case 'held': return { to: 'OP', fix: `held: ${extra} — \`eln land unhold ${pr.number}\` when cleared` };
    case 'stale-base-revert': {
      const advice = ownRevertAdvice(pr.head, extra);
      if (advice) return { to: 'author', fix: advice };
      return { to: 'author', fix: `the merge result wipes out recent main commits (${extra}) — \`git fetch && git merge origin/main\`, keep their lines, push, re-run pregate` };
    }
    case 'head-moved': return { to: 'author', fix: 'head moved during the land — the graph re-evaluates the new head after its pregate receipt' };
    case 'main-moved-overlap': return { to: 'OP', fix: 'another PR touching the same files landed this tick — re-preflight on the new main next tick' };
    case 'gh-error': return { to: 'OP', fix: `GitHub API error (${extra}) — retried next tick` };
    case 'land-error': return { to: 'OP', fix: `land command failed (${extra}) — read the land log` };
    case 'tsc-timeout': return { to: 'GUARDIAN', fix: `tsc did not finish (timeout / unmeasured${extra ? ` · ${extra}` : ''}) — the land graph re-ran it on another host and it still did not finish; free a host or raise LAND_TSC_TIMEOUT` };
    case 'ratchet-unmeasured': return { to: 'GUARDIAN', fix: `the ratchet preflight could not run on the lane host (unmeasured${extra ? ` · ${extra}` : ''}) — not a ratchet failure; the land graph retries on the lane, then waits ${ratchetUnmeasuredPolicy().backoffMin} min between tries. Free a gate host or fix the lane host (bundle copy / host allow list / ssh)` };
    case 'pregate-red': return { to: 'author', fix: `pregate RED at ${extra} — fix it, push, the graph re-pregates the new head` };
    case 'contract-scene-absent': return { to: 'author', fix: `the landing gate found no contract proof scene for this head${extra ? ` (${extra})` : ''} — register the cell contract's proof scene on the PR head (eln sim new <world>/<SCENE>) and re-run pregate` };
    case 'needs-finisher': return { to: 'author', fix: `the land graph could not finish this PR itself (${extra}) — revise the PR change and push the fix so the graph can re-pregate the new head` };
    case 'tsc-preflight': return { to: 'author', fix: `standalone typecheck failed${extra ? ` (${extra})` : ''} — fix the type errors, push, re-run pregate (repair lane case · LAND-REPAIR cell)` };
    case 'content-vanished': return { to: 'author', fix: `the PR's own diff is empty after merging main${extra ? ` (${extra})` : ''} — close the PR (the repair lane does not close it)` };
  }
}

/** Refusal / exception mail: author cards cc the landing owner; seat cards go to the landing owner (org map · JUD-SPLIT-FU-CONSUMERS). */
function card(cls: RefusalClass, pr: PrInfo, extra: string, override?: string, org: OrgDeps = {}): Card {
  const f = fixFor(cls, pr, extra);
  const owner = landRefusalRecipient(org);
  const to = override ? [override] : f.to === 'author' ? [...new Set([pr.author, owner])] : [owner];
  return { to, body: `[land-graph · ${cls}] #${pr.number} «${pr.title.slice(0, 60)}» @${pr.head.slice(0, 12)} — ${f.fix}` };
}

/** LAND-NO-SPIN (d): the owner name of the review loop in `next` (kit/review-loop reads review-required decision rows). */
export const REVIEW_LOOP_OWNER = 'REVIEW-LOOP';

/** LAND-NO-SPIN: graphs/policies/land-no-spin.yaml or null (unreadable = the old behaviour: no debt row). */
export function noSpinPolicyOrNull(): NoSpinPolicy | null { try { return loadNoSpinPolicy(); } catch { return null; } }

/** LAND-NO-SPIN (e): a `refused` row gets its `next` — the class's owner (nextAction · fixFor) · a class-less refusal (flipped to
 *  draft · closed mid-run) is the graph's own re-decide next tick. */
export function withRefusalNext<T extends { cls?: RefusalClass; next?: NextAction; pr: number }>(r: T, landingOwner: string, author: string | undefined): T & { next?: NextAction } {
  if (r.next) return r;
  if (!r.cls) return { ...r, next: { owner: 'land-graph', action: 're-decide next tick' } };
  const stub = { number: r.pr, head: '', author: author ?? 'author' } as unknown as PrInfo;
  const n = nextAction(r.cls, stub, { landingOwner, fixTo: fixFor(r.cls, stub).to });
  return n ? { ...r, next: n } : r;
}

export interface Facts {
  pr: PrInfo;
  receipt: Receipt | null;
  /** Head of the newest receipt for this PR when none matches the current head. */
  olderReceiptHead: string | null;
  focused: Focused | null;
  hold: string | null;
  security: string[];
  /** Terra review of this head (only read for security-4 paths); null = none on file. */
  terra?: TerraReview | null;
  /** TEMP-HQ-SECURITY-ADVISORY: the security-review switch for this tick · absent = blocking (the standing rule). */
  securityReview?: SecurityReviewState | null;
  /** Baseline failure-name diff for this head (focused has failures that already fail on main). */
  baselineDiff?: BaselineDiff | null;
  landedBefore: boolean;
  cardSeat?: string;
  org?: OrgDeps;
  /** LAND-STACK-BASE-WAIT: resolved state of the PR owning `pr.base` when `pr.base !== 'main'`. */
  basePr?: BasePrInfo | null;
  /** LAND-TRAIN-HOLD-REVIEW-REQUIRED: the review admission (graphs/policies/land-review-hold.yaml) · absent = not wired. */
  reviewHold?: ReviewAdmission | null;
  /** GOAL-CONTRACT-AT-REGISTRATION: the PR's bound cells whose goal contract declares security4 `unknown` (a drafted contract) — the
   *  land row then carries the `unknown:contract-security4` hit the post-land scorer weighs · absent / [] = none. */
  contractUnknown?: readonly string[];
}

/** GOAL-CONTRACT-AT-REGISTRATION: the decide fact from the dep — a reader failure is no hit (the scorer's other inputs still run). */
export function contractUnknownOf(d: Pick<LandDeps, 'contractUnknown'>, pr: PrInfo): { contractUnknown?: readonly string[] } {
  try { const ids = d.contractUnknown?.(pr) ?? []; return ids.length ? { contractUnknown: ids } : {}; } catch { return {}; }
}

/** The review admission through the dep — an unreadable policy / ledger fails closed (review-required), never open. */
export function reviewHoldOf(d: Pick<LandDeps, 'reviewHold'>, pr: PrInfo, receipt: Pick<Receipt, 'dir'> | null): ReviewAdmission | null {
  try { return d.reviewHold?.(pr, receipt) ?? null; } catch (e) { return { admit: false, cls: 'review-required', why: `review gate unreadable (${String(e).slice(0, 120)}) — fail closed` }; }
}

/** DECIDE-LOOKS-AT-EVERY-PR (12-23 13:27 KST: a tick looked at 47 PRs and put off 630; 216 of 223 unread PRs had no receipt, and reading all their
 *  reviews took 97 % of the time, about a second each). Without a receipt decide() answers «no receipt» or «held by a mark», whatever the reviews
 *  say, so only the mark is asked. The reviews are read when a receipt is there, and again before a land. */
function reviewFactOf(d: Pick<LandDeps, 'reviewHold' | 'heldBeforeReceipt'>, pr: PrInfo, receipt: Receipt | null): ReviewAdmission | null {
  if (!receipt && d.heldBeforeReceipt) { try { const a = d.heldBeforeReceipt(pr); if (a) return a; } catch { /* ask it all: it fails closed */ } }
  return reviewHoldOf(d, pr, receipt);
}

/** The why of a PR the decide pass had no time for. No verdict: its ledger row is `not-seen`, never a decision. */
export const NOT_SEEN_PREFIX = 'decide budget ';

/** decide()'s skip of a GitHub draft — the tick turns it into the visible «held: draft» row (singleLaneHoldOf). */
export const DRAFT_SKIP_WHY = 'draft';

/** Pure pre-land decision (steps ①③ + routing). Preflight ② runs inside the land command (live). */
export function decide(f: Facts): Decision {
  const { pr } = f;
  const c = (cls: RefusalClass, extra = '') => card(cls, pr, extra, f.cardSeat, f.org);
  if (f.landedBefore || pr.state === 'MERGED') return { action: 'skip', why: 'already landed' };
  if (pr.state !== 'OPEN') return { action: 'skip', why: `state ${pr.state}` };
  if (pr.draft) return { action: 'skip', why: DRAFT_SKIP_WHY };
  if (f.hold) return { action: 'hold', cls: 'held', why: f.hold, card: c('held', f.hold) };
  // LAND-TRAIN-HOLD-REVIEW-REQUIRED: an explicit hold mark (label · title) holds even when something readied the PR.
  if (f.reviewHold && !f.reviewHold.admit && f.reviewHold.cls === 'held') return { action: 'hold', cls: 'held', why: f.reviewHold.why, card: c('held', f.reviewHold.why) };
  if (pr.base !== 'main') {
    const bp = f.basePr;
    if (bp?.state === 'OPEN') {
      return { action: 'wait', cls: 'waits-on-base', why: `waits-on-base #${bp.number} (${pr.base})` };
    }
    if (bp?.state === 'CLOSED') {
      const owner = landRefusalRecipient(f.org);
      const to = f.cardSeat ? [f.cardSeat] : [...new Set([pr.author, owner])];
      return {
        action: 'wait',
        cls: 'waits-on-base',
        why: `waits-on-base #${bp.number} closed (unmerged · close candidate · base ${pr.base})`,
        card: {
          to,
          body: `[land-graph · close-candidate] #${pr.number} «${pr.title.slice(0, 60)}» @${pr.head.slice(0, 12)} — 기반 PR #${bp.number}(${pr.base})이 미병합 닫힘: 닫기 후보(유지 시 main 으로 재지정)`,
        },
      };
    }
    if (bp?.state === 'MERGED') {
      return {
        action: 'wait',
        cls: 'waits-on-base',
        why: `waits-on-base${bp.number ? ` #${bp.number}` : ''} merged (${pr.base}) — awaiting retarget to main`,
      };
    }
    return { action: 'wait', cls: 'waits-on-base', why: `waits-on-base (${pr.base})` };
  }
  if (f.reviewHold && !f.reviewHold.admit && f.reviewHold.cls === 'receipt-security-repair') {
    return { action: 'wait', cls: f.reviewHold.cls, why: f.reviewHold.why, card: c(f.reviewHold.cls, f.reviewHold.why) };
  }
  if (!f.receipt || f.receipt.head !== pr.head) {
    if (f.olderReceiptHead) return { action: 'refuse', cls: 'stale-head', why: `receipt ${f.olderReceiptHead.slice(0, 12)} ≠ head ${pr.head.slice(0, 12)}`, card: c('stale-head', f.olderReceiptHead.slice(0, 12)) };
    return { action: 'wait', cls: 'no-receipt', why: 'no same-head receipt', card: c('no-receipt') };
  }
  if (f.receipt.disagreeingGreenHost) {
    const why = `Focused receipts disagree (GREEN on ${f.receipt.disagreeingGreenHost}, RED on ${f.receipt.host}). Re-run pregate covering the failed scope.`;
    return { action: 'wait', cls: 'no-receipt', why, card: c('no-receipt', why) };
  }
  // RED-RECEIPT: a PREGATE-RED receipt counts only when its red steps are focused (+ baseline) and/or a tsc timeout.
  // AUTOPSY-LAND-PREGATE-RED + TA-LAND-LAND-PREGATE-RED: merge-main is a merge conflict (SMART-MERGE refresh, not author pregate-red),
  // and pre-dispatch/transient launcher crashes (launcher-exit-before-dispatch / SOURCE_MUTATED_DURING_GATE) retry pregate.
  const red = redVerdict(f.receipt);
  // LAND-GATE-REQUIRE-CONTRACT-SCENE: the contract scene is missing or ran red. A core-proof RED and a contract-scenes
  // RED are that refusal, not a generic pregate-red — the card tells the author to write the scene. Any other red step stays below.
  const failed = f.receipt.red?.failed ?? [];
  const contractSceneRed = f.receipt.contractScenes === 'red'
    && failed.length > 0 && failed.every(step => step.name === 'core-proof' || step.name === 'contract-scenes');
  if (contractSceneRed) {
    return { action: 'refuse', cls: 'contract-scene-absent', why: 'contract proof scene missing or red on this head', card: c('contract-scene-absent', 'red') };
  }
  if (f.receipt.red && f.receipt.reusedFrom) {
    const failure = f.receipt.red.failed.map(s => `${s.name}=${s.exit}`).join(', ');
    const why = `pregate RED on unchanged diff: ${failure}`;
    return { action: 'refuse', cls: 'pregate-red', why, card: c('pregate-red', why) };
  }
  if (red?.kind === 'merge-conflict') return { action: 'refuse', cls: 'merge-conflict', why: 'pregate merge-main conflict (refresh needed)', card: c('merge-conflict') };
  if (red?.kind === 'no-focused-stage') return { action: 'refuse', cls: 'no-focused-stage', why: 'pregate found no focused test for a code change', card: c('no-focused-stage') };
  if (red?.kind === 'launcher-infra') return { action: 'wait', cls: 'no-receipt', why: `pregate did not reach the checks (${f.receipt.red?.failure ?? f.receipt.red?.failed.map(s => s.name).join(', ') ?? 'infra'}) — re-running pregate`, card: c('no-receipt') };
  if (red?.kind === 'infra-only') return { action: 'wait', cls: 'no-receipt', why: 'pregate RED contains only infra-error — unmeasured, re-running pregate', card: c('no-receipt') };
  if (red?.kind === 'other') return { action: 'refuse', cls: 'pregate-red', why: `pregate RED: ${red.other.join(', ')}`.slice(0, 200), card: c('pregate-red', red.other.join(', ')) };
  // LAND-GATE-REQUIRE-CONTRACT-SCENE: a same-head focused green is not a landing when this head's receipt says the bound
  // cell's contract proof scene is missing, red, or was never checked (12-18: 32 PRs landed with no proof scene).
  // A receipt that omits the field predates the check and is not that defect.
  if (f.receipt.contractScenes === 'red' || f.receipt.contractScenes === 'absent') {
    const why = f.receipt.contractScenes === 'red' ? 'contract proof scene missing or red on this head' : 'contract proof scene was not checked on this head';
    return { action: 'refuse', cls: 'contract-scene-absent', why, card: c('contract-scene-absent', f.receipt.contractScenes) };
  }
  let lane: Decision['lane'] = 'normal';
  let focusedTxt = '';
  const swept = f.focused && typeof f.focused === 'object' && 'swept' in f.focused ? f.focused : null;
  const nd = f.baselineDiff ?? null;
  const ndTxt = nd ? `baseline-name-diff introduced 0 (${nd.headFail} fail also on main)` : '';
  // BASELINE-FAIL-NONBLOCK (CEO 11-27): pregate's same-host focused-vs-main found no head-only failure name → not a block.
  // The why carries no «N fail» / «baseline fail» words: the land command's name-diff check reads them as a waiver claim.
  const fb = f.receipt.focusedBaseline;
  const preexistingOnly = preexistingOnlyOf(fb);
  const fbTxt = fb ? `focused preexisting-only: name diff new 0 · ${fb.mine} also red on main (${fb.onMain})` : '';
  // L0 doc-only: the receipt ran no focused stage (empty focused set, or pregate graded it L0 and skipped the stage).
  const noFocusedStage = noFocusedStageOf({ focusedCount: f.receipt.focused.length, grade: f.receipt.grade, focusedExit: f.receipt.focusedExit });
  if (noFocusedStage) {
    if (!isDocOnly(pr.files)) return { action: 'refuse', cls: 'no-focused-stage', why: 'empty focused set on a code PR', card: c('no-focused-stage') };
    lane = 'L0-doc-only'; focusedTxt = 'doc-only L0';
  } else if (swept) {
    // The host swept the raw: the receipt's focused step exit is the evidence (bun test exits 0 ⇔ 0 fail).
    if (swept.exit === 0) focusedTxt = 'focused step exit 0 (raw swept)';
    else if (nd) focusedTxt = ndTxt;
    else if (preexistingOnly) focusedTxt = fbTxt;
    else return { action: 'refuse', cls: 'baseline-failing-focused', why: `focused step exit ${swept.exit} (raw swept)`, card: c('baseline-failing-focused', `exit ${swept.exit}`) };
  } else {
    // LAND-NO-SPIN (c): pregate's same-host focused-vs-main already named every head failure as also failing on main — that
    // measurement is the evidence; an unreadable raw (host down · swept) does not undo it (12-05 #42607: GREEN receipt refused).
    if ((f.focused === null || f.focused === 'unreadable') && preexistingOnly) focusedTxt = fbTxt;
    else if (f.focused === null || f.focused === 'unreadable') return { action: 'wait', cls: 'focused-unreadable', why: 'focused raw unreadable', card: c('focused-unreadable', f.receipt.host) };
    else {
      const fc = f.focused as { pass: number; fail: number };
      if (fc.fail > 0 && nd) focusedTxt = ndTxt;
      else if (fc.fail > 0 && preexistingOnly) focusedTxt = fbTxt;
      else if (fc.fail > 0 || fc.pass === 0) return { action: 'refuse', cls: 'baseline-failing-focused', why: `focused ${fc.pass} pass ${fc.fail} fail`, card: c('baseline-failing-focused', `${fc.fail} fail${fb?.newFailures.length ? ` · head-only: ${fb.newFailures.slice(0, 2).join('; ').slice(0, 160)}` : ''}`) };
      else focusedTxt = `focused ${fc.pass}/0`;
    }
  }
  // TSC-TIMEOUT: focused is fine but changed-tsc never finished on that host — the finisher re-runs pregate elsewhere.
  if (red?.tscTimeout) return { action: 'wait', cls: 'tsc-timeout', why: `pregate changed-tsc timeout on ${f.receipt.host} · ${focusedTxt}`, card: c('tsc-timeout', f.receipt.host) };
  // SECURITY-REVIEW-POST-LAND-ALIGN (👑 12-07 21:5x · 12-09 14:5x): post-land, a security finding never refuses before landing — the
  // land carries the receipt line and the twice-daily post-land window turns it into a security FU by score (no revert).
  const postLandSec = f.securityReview?.advisory === true ? f.securityReview : null;
  let terraTxt = '';
  if (f.security.length) {
    if (!postLandSec) return { action: 'refuse', cls: 'security-finding', why: f.security.join(','), card: c('security-finding', f.security.join(', ')) };
    terraTxt += ` · security-4 ${f.security.slice(0, 3).join(', ')} · ${postLandSec.receiptLine} (${postLandSec.why})`;
  }
  // 3-axis separation (AUTOPSY-LAND-REVIEW-DISPOSITION):
  //   (1) security4PathContact: review trigger only (path contact alone never blocks as security);
  //   (2) actualSecurity4Findings: binds as `refuse security-finding` (auto-waiver forbidden · JUD) — except post-land (→ security FU);
  //   (3) functionalMustFix (non-security fail + mustFix > 0): distinct `refuse review-must-fix` (auto-waiver forbidden).
  const t = f.terra ?? null;
  const axes = classifyReviewAxes(pr.files, t);
  const rh = f.reviewHold;
  // Cleared by the shared policy, or by a ruling signed for exactly this head · a delegated, carried or plain waiver leaves functional findings open.
  const nonBlockingFailure = rh?.admit === true && (rh.nonBlockingFailure === true || (rh.via === 'waiver' && rh.ruled === true));
  if (axes.actualSecurity4Findings.length && postLandSec) {
    if (!terraTxt.includes(postLandSec.receiptLine)) terraTxt += ` · security-4 ${axes.actualSecurity4Findings.slice(0, 3).join(', ')} · ${postLandSec.receiptLine} (${postLandSec.why})`;
  } else if (axes.actualSecurity4Findings.length) {
    return { action: 'refuse', cls: 'security-finding', why: `terra ${t!.verdict}: ${axes.actualSecurity4Findings.join(',')}`.slice(0, 200), card: c('security-finding', axes.actualSecurity4Findings.join(', ')) };
  }
  if (axes.functionalMustFix.length && !nonBlockingFailure) {
    const summary = axes.functionalMustFix.slice(0, 3).join('; ').slice(0, 180);
    return { action: 'refuse', cls: 'review-must-fix', why: `functional mustFix (${axes.functionalMustFix.length} · non-security · auto-waiver forbidden): ${summary}`.slice(0, 220), card: c('review-must-fix', summary) };
  }
  if (axes.security4PathContact.length && !terraTxt && (!nonBlockingFailure || postLandSec)) {
    const hit = axes.security4PathContact.slice(0, 3).join(', ');
    const sr = f.securityReview;
    if (!t || !TERRA_CLEAR.includes(t.verdict.toLowerCase())) {
      // TEMP-HQ-SECURITY-ADVISORY (graphs/policies/security-review.yaml): while the advisory period holds, path contact does not
      // wait for a review — the PR lands with the receipt line and the land graph queues a post-land security review of the head.
      if (!sr?.advisory) return { action: 'wait', cls: 'review-required', why: `security-4 ${hit} · terra ${t ? t.verdict : 'none'}`, card: c('review-required', hit) };
      terraTxt = ` · security-4 ${hit} · terra ${t ? t.verdict : 'none'} · ${sr.receiptLine} (${sr.why})`;
    } else terraTxt = ` · security-4 terra ${t.verdict.toLowerCase()}`;
  }
  // LAND-TRAIN-HOLD-REVIEW-REQUIRED (12-05): a REVIEW_REQUIRED receipt needs a clearing review of this head (or a CROWN/OP waiver);
  // a FAIL on this head blocks until a new head clears. Binds over the temp-HQ advisory switch above (that one only skips the WAIT
  // for security-4 path contact; this gate is the 12-05 P0 rule for every REVIEW_REQUIRED receipt).
  if (rh && !rh.admit) {
    if (rh.cls === 'review-fail') return { action: 'refuse', cls: 'review-must-fix', why: rh.why, card: c('review-must-fix', rh.why) };
    return { action: 'wait', cls: 'review-required', why: rh.why, card: c('review-required', rh.why) };
  }
  if (rh?.admit && (rh.via !== 'not-required' || rh.nonBlockingFailure)) terraTxt += ` · ${rh.why}`;
  // SECURITY-PRE-LAND-GATE-REMOVE: a FAIL the admission cleared as a post-land security FU (counted or unknown) is handed to the
  // post-land window whatever the paths — the landed row carries the receipt line ⊕ a `security-4` check hit the window scores.
  if (postLandSec && rh?.admit && rh.nonBlockingFailure && rh.why.includes('· post-land ·') && !terraTxt.includes(postLandSec.receiptLine)) {
    terraTxt += ` · security-4 ${UNKNOWN_REVIEW_FAIL_HIT} · ${postLandSec.receiptLine} (${postLandSec.why})`;
  }
  // GOAL-CONTRACT-AT-REGISTRATION (👑 12-17 06:5x «특정 포인트 이상이면 사후 로직»): a cell contract whose security4 is `unknown` is
  // ONE input of the post-land scorer — the land row carries the hit (and the receipt line, so the window checks it) · the scorer's
  // weights ⊕ threshold decide (security-review.yaml): below → closed with its score, at/above → the security FU ⊕ review. Never a wait.
  if (postLandSec && f.contractUnknown?.length && !terraTxt.includes(CONTRACT_UNKNOWN_HIT)) {
    terraTxt += terraTxt.includes(postLandSec.receiptLine) ? ` · security-4 ${CONTRACT_UNKNOWN_HIT}`
      : ` · security-4 ${CONTRACT_UNKNOWN_HIT} · ${postLandSec.receiptLine} (${postLandSec.why})`;
  }
  const reuse = f.receipt.reusedFrom ? ` · receipt reused via ${f.receipt.reusedVia ?? 'patch-id'} from ${f.receipt.reusedFrom.slice(0, 12)}` : '';
  const debt: Decision['debt'] = focusedTxt === ndTxt && nd ? { via: 'name-diff', mine: nd.headFail, onMain: null }
    : focusedTxt === fbTxt && fb ? { via: 'focused-baseline', mine: fb.mine, onMain: fb.onMain } : undefined;
  return { action: 'land', lane, why: `same-head receipt ${f.receipt.dir.split('/').pop()}${reuse} · ${focusedTxt}${terraTxt}`, ...(debt ? { debt } : {}) };
}

/** Preserve bounded, actionable TypeScript diagnostics from the integrated preflight. */
export function tscCause(text: string): string {
  const lines = text.split('\n').filter(l => l.startsWith('TSC_ERR '));
  const errors = [...new Set(lines.map(l => l.slice('TSC_ERR '.length).trim()).filter(Boolean))];
  return errors.length ? ` · ${errors.slice(0, 3).map(e => e.slice(0, 240)).join(' | ')}${errors.length > 3 ? ` (+${errors.length - 3} more)` : ''}` : '';
}

/** The ratchet rows behind a preflight STOP (enqueue-ratchet-preflight prints `RATCHET_TEST` lines): failing test titles and
 *  the growth rows («file: kind N > M») — the cause the owner fixes (11-29: only «STOP preflight rc=1» was kept). '' = none. */
export function ratchetCause(text: string): string {
  const lines = text.split('\n').filter(l => l.startsWith('RATCHET_TEST '));
  const fails = lines.flatMap(l => { const m = /\(fail\)\s+(.+?)\s*\[\d/u.exec(l); return m ? [m[1]!.slice(0, 90)] : []; });
  const rows = lines.flatMap(l => { const m = /^RATCHET_TEST\s+\+\s+"([^"]+)"/u.exec(l); return m ? [m[1]!.slice(0, 120)] : []; });
  const parts = [...new Set(fails)].slice(0, 3).concat([...new Set(rows)].slice(0, 4));
  return parts.length ? ` · ratchet: ${parts.join(' | ')}`.slice(0, 480) : '';
}

/** True when an rc=6 land-preflight output carries an actual test-interference failure (not another ratchet). */
export function isTestInterferencePreflight(rawText: string): boolean {
  const relevant = rawText
    .split('\n')
    .filter(l => /^\s*(?:RATCHET_TEST|STOP|REFUSE)\b/.test(l) && !/^\s*RATCHET_TEST\s+\(pass\)/u.test(l))
    .join('\n');
  return /test-interference|test interference|래칫 — 허용 목록|허용 목록 밖 새 위반|\[(?:body-dynamic-import|chdir-without-restore|env-without-restore|bare-unmount-with-window|short-child-timeout)\]/iu.test(relevant);
}

/** op-direct-land-v2.sh / coach-land.sh exit code + output → refusal class (the STOP lines of 11-25). */
/** REVIEW-WAIVER-NO-CORE-DEMOTION C2: the land-one refusal when the review gate, re-read for the exact head between the decision and
 *  the merge, no longer admits it (the train's land step does the same re-read · body.ts). */
export const REVIEW_FAIL_AFTER_DECISION = 'review FAIL after decision';

/**
 * `eln land graph land-one <pr> <head>` — the detached land run the desk launches for one reserved decision: open reservation ⊕
 * same-head receipt ⊕ (REVIEW-WAIVER-NO-CORE-DEMOTION C2) the review gate re-read for THIS head right before the merge — a FAIL saved
 * after the decision, a waiver withdrawn: the same re-read the train's land step makes · an unreadable gate fails closed (reviewHoldOf)
 * — then the land command. rc 97 = refused before the merge (classifyLandExit reads the line).
 */
export async function landOne(d: Pick<LandDeps, 'stateRoot' | 'mode' | 'receipt' | 'prNow' | 'reviewHold' | 'baselineDiff' | 'land'>, n: number, head: string,
  o: { why: string; lane?: string; tscAttempt?: string; ratchetAttempt?: string }): Promise<{ rc: number; text: string }> {
  const rows = readLedgerIndex(d.stateRoot).rows(false).filter(r => r.pr === n && r.head === head);
  // A delayed desk worker must respect the same reservation release as train intake.
  if (d.mode !== 'live' || !graphLandingClaims(rows).has(n)) return { rc: 97, text: `REFUSE land-one: no open land reservation for #${n}@${head.slice(0, 12)} (mode ${d.mode})` };
  const r = d.receipt(n, head);
  if (!r) return { rc: 97, text: `REFUSE land-one: no same-head receipt for #${n}@${head.slice(0, 12)}` };
  const pr = (await d.prNow(n).catch(() => null)) ?? { number: n, head, base: 'main', draft: false, state: 'OPEN' as const, title: '', author: '', files: [] };
  const baselineDiff = (() => { try { return d.baselineDiff?.(n, head) ?? null; } catch { return null; } })();
  const lane = o.lane === 'L0-doc-only' ? { lane: 'L0-doc-only' as const } : {};
  // the gate re-read is the LAST step before the land command (after every preparation read · #46590 r1)
  const gate = reviewHoldOf(d, { ...pr, head }, r);
  if (gate && !gate.admit) return { rc: 97, text: `REFUSE land-one: ${REVIEW_FAIL_AFTER_DECISION} (${gate.cls}) for #${n}@${head.slice(0, 12)}: ${gate.why}` };
  return d.land({ ...pr, head }, r, o.why, { ...lane, baselineDiff, tscAttempt: Number(o.tscAttempt) || 0, ratchetAttempt: Number(o.ratchetAttempt) || 0 }).catch(e => ({ rc: 99, text: String(e) }));
}

export function classifyLandExit(rc: number, rawText: string): RefusalClass | null {
  if (rc === 0) return null;
  if (guardCrashed(rawText)) return 'gh-error';
  if (rc === 11 && /^REFUSE stale-base-revert:/m.test(rawText)) return 'stale-base-revert';
  // Only the STOP/REFUSE lines decide (OK lines of earlier checks mention the same check names).
  const text = rawText.split('\n').filter(l => /^\s*(STOP|REFUSE)\b/.test(l)).join('\n');
  if (text.includes(REVIEW_FAIL_AFTER_DECISION)) return 'review-must-fix';
  if (/verdict-hold/.test(text)) return 'held';
  if (/STOP 같은 head|pregate 영수 없음/.test(text)) return 'no-receipt';
  if (/STOP focused/.test(text)) return /[1-9]\d* fail/.test(text) ? 'baseline-failing-focused' : 'no-focused-stage';
  if (/baseline failure-name diff|baseline-name-diff/.test(text)) return 'baseline-failing-focused';
  if (tscUnmeasured(text)) return 'tsc-timeout';
  // RATCHET-UNMEASURED: the ratchet preflight never ran (host not allowed · bundle copy · ssh · no result line) — not a ratchet failure.
  if (ratchetUnmeasured(text) || (rc === 6 && ratchetSuiteTimeout(rawText))) return 'ratchet-unmeasured';
  switch (rc) {
    case 4: return /REFUSE base=/.test(text) ? 'base-not-main' : 'no-focused-stage';
    case 5: return classifyWaiverExit(rawText);
    case 6: return isTestInterferencePreflight(rawText) ? 'test-interference' : 'ratchet-preflight';
    case 7: return 'merge-conflict';
    case 8: return 'baseline-failing-focused';
    case 9: return classifyIsolationExit(rawText);
    case 10: return 'tsc';
    // op-direct-land-v2.sh exits 3 on `git fetch -q origin main` / `git rev-parse origin/main` failure (lock contention / transient fetch),
    // never on merge conflict (exit 7). Legacy coach-land.sh rc=3 ("STOP 같은 head ... pregate 영수 없음") is matched above switch(rc).
    case 3: return 'gh-error';
    default: return 'land-error';
  }
}

// ── State ───────────────────────────────────────────────────────────────────────────────────────────────────────

export interface LedgerRow {
  landedFiles?: readonly string[];
  lane?: 'individual';
  at: string; pr: number; head: string; mode: Mode;
  /** `not-seen` = the decide pass had no time for this PR (DECIDE-LOOKS-AT-EVERY-PR): it is looked at next tick, nothing was decided. */
  event: 'decision' | 'not-seen' | 'landing' | 'landing-claim-released' | 'landed' | 'noticed' | 'refused' | 'card' | 'stall' | 'aging' | 'aging-draft-intent' | 'aging-draft-failed' | 'smart-merge'
    /** TEMP-HQ-SECURITY-ADVISORY: a landed head whose security review was skipped — `why` = `queued <id>` | `queue failed …`. */
    | 'post-land-review' | 'post-land-review-intent' | 'post-land-review-recovered'
    /** TEMP-HQ-SECURITY-ADVISORY: its readback closed — `why` = `security-fu score …` | `clear …` | `overdue …` (card · still read back). */
    | 'post-land-reviewed'
    | 'post-land-settlement-attempt' | 'post-land-settlement-done'
    | 'post-land-core-fu-failed'
    /** SECURITY-PRE-LAND-GATE-REMOVE: the security FU cell of a landed head (score ≥ threshold) · `why` = the cell id or the failure. */
    | 'post-land-security-fu-cell' | 'post-land-security-fu-cell-failed'
    /** SECURITY-PRE-LAND-GATE-REMOVE: the FU's security-4 class is unknown — no cell with a guessed class · `why` = what is needed. */
    | 'post-land-security-fu-cell-unclassified'
    | 'guard.unmeasured'
    /** LAND-SMART-RECEIPT-PATCHID: a receipt of `from_head` (review clear / fail · waiver · pregate GREEN) stands for `head` —
     *  same PR-own diff identity (kit/receipt-identity) · `receipt.unmeasured` = the identity could not be read (fail closed). */
    | 'receipt.carried' | 'receipt.unmeasured' | 'review-waiver-repair' | 'receipt.security-repair' | 'receipt.security-refetched'
    /** RECEIPT-REPAIR-PARK: a head parked after identical receipt-security repairs (one row per PR ⊕ head · one line to the author). */
    | 'receipt.security-parked'
    /** RECEIPT-REPAIR-PARK: the park book refused a write — the head was NOT parked and keeps being re-judged. */
    | 'receipt.security-park-write-failed'
    /** LAND-NO-SPIN (graphs/policies/land-no-spin.yaml): `nospin.baseline-debt` = a head landed with focused failures that also fail
     *  on main (debt owner in `to`) · `nospin.review-requested` = review-required handed to the review loop once per PR-own diff
     *  (`patch_id`) · `nospin.refusal-no-next` = a refusal row that named no next actor (a defect row). */
    | 'nospin.baseline-debt' | 'nospin.review-requested' | 'nospin.refusal-no-next'
    /** LAND-HOLD-NAMES-ITS-RELEASE: conditional hold lifecycle (intent before clear · released once · replaced = another writer changed it first, nothing ended · unreadable keeps hold). */
    | 'hold.release-intent' | 'hold.released' | 'hold.replaced' | 'hold.unreadable' | 'hold.condition-requested';
  /** `hold.release-*` rows: the `at` timestamp of the HoldRecord being released (idempotency across restarts). */
  holdAt?: string;
  /** Full identity of the judged hold, for crash-safe release recovery. */
  holdFingerprint?: string;
  /** `receipt.carried` rows: the receipt's head ⊕ the identity ⊕ the receipt kind ⊕ how it matched. */
  from_head?: string; to_head?: string; patch_id?: string; kind?: string; via?: string;
  /** REVIEW-REJECT-AUTO-REPAIR-OWNER: a `review-waiver-repair` row whose reasons are the triage's blocking (core) findings only. */
  core?: boolean;
  /** RATCHET-PREFLIGHT-RAW-EVIDENCE: a ratchet-preflight / test-interference `refused` row's evidence (assertion lines · output tail ·
   *  host · lands in flight) — the cause a recurrence names in the row itself (src/land-graph/ratchet-raw-evidence.ts). */
  raw?: import('./ratchet-raw-evidence.js').RatchetRawEvidence;
  /** LAND-SMART-MERGE-NOT-REFUSE ①: a churn `refused` row handed to the smart-merge refresh in the same tick — not a churn
   *  refusal (the KPI counts only `smart-merge` rows with result semantic-conflict). */
  autoMerge?: boolean;
  /** `smart-merge` rows (④ observation · land.smart-merge): the refresh outcome of this head. */
  result?: 'auto-merged' | 'semantic-conflict';
  /** REPAIR-LANE ①: a `smart-merge` row that re-reports the finisher book's earlier outcome of this head (no new refresh this
   *  tick) — the state persists; it is not a new churn event. */
  persist?: boolean;
  /** `aging` rows (PR-ZOMBIE-AGING): which stage acted on this head (one row per PR · head · stage). */
  stage?: AgingStage;
  action?: Action; cls?: RefusalClass; why?: string; to?: string[]; body?: string; synthetic?: boolean;
  /** The same-head landing ordinal released by a `landing-claim-released` row. */
  reservation?: number;
  /** `landed` rows: the real merge time (`at` is the tick start · a tick with live lands runs tens of minutes). */
  doneAt?: string;
  /** HQ lease generation carried by fenced control-plane ledger writes (CONTROL-PLANE-FENCED-WRITES). */
  generation?: number;
  /** NEXT-ACTION: who acts next on a non-land decision / refusal (the graph itself or a seat). */
  next?: NextAction;
  /** `refused` rows: refusalContext() at refusal time — a later tick with a different context re-judges the same head. */
  ctx?: string;
  /** `smart-merge` rows: policy + registry-merge engine hash at judgement time (REPAIR-LANE-SEMANTIC-CACHE-INVALIDATE). */
  engineHash?: string;
}

const ledgerPath = (s: string) => join(landHome(s), 'ledger.jsonl');
/** LAND-TICK-INFLIGHT-SERIAL-HOLD: rung when a tick parks re-measures past its decide budget — the land trigger watches it. */
export const parkedBellPath = (s: string) => join(landHome(s), 'parked.bell');
export const holdsPath = (s: string) => join(landHome(s), 'holds.json');

export const readLedgerIndex = (stateRoot: string) => indexLandLedger(ledgerPath(stateRoot));

export function readLedger(stateRoot: string): LedgerRow[] {
  const p = ledgerPath(stateRoot);
  if (!existsSync(p)) return [];
  return readFileSync(p, 'utf8').split('\n').filter(Boolean).flatMap(l => { try { return [JSON.parse(l) as LedgerRow]; } catch { return []; } });
}
/**
 * TRAIN-LANE-DOUBLE-CLAIM (12-10 00:12 KST): the single-PR land graph and the land train both landed the same PRs — the train's
 * GREEN 6-car bundle went back whole (3 cars merged under it by the graph). One PR = one lane at a time, read from the two
 * ledgers the lanes already write (no new lock file): the graph's `landing` row (no `landed` · `refused` after it, same head) is
 * its claim · the train's `train.take` / `train.intake` rows (no `train.serve-done` · `train.serve-crash` after it) are its claim.
 * Train intake also reconciles open graph claims with the desk. The train side reads its ledger tail
 * (the same last-4000-rows window its history port uses), so a take a dead worker never served back ages out with the tail.
 */
export function graphLandingClaims(rows: readonly LedgerRow[], reconcile?: (row: LedgerRow, n: number) => boolean): Map<number, string> {
  const open = new Map<number, { row: LedgerRow; n: number }>();
  const counts = new Map<string, number>();
  for (const r of rows) {
    if (r.event === 'landing') {
      // The desk launch key counts all same-head landing rows, including historical rows from other modes.
      const key = `${r.pr}:${r.head}`;
      const n = (counts.get(key) ?? 0) + 1;
      counts.set(key, n);
      if (!r.synthetic && r.mode === 'live') open.set(r.pr, { row: r, n });
      continue;
    }
    if (r.synthetic || r.mode !== 'live') continue;
    const claim = open.get(r.pr);
    if (claim?.row.head !== r.head) continue;
    if (r.event === 'landed' || r.event === 'refused' || r.event === 'guard.unmeasured' || (r.event === 'landing-claim-released' && r.reservation === claim.n)) open.delete(r.pr);
  }
  const held = new Map<number, string>();
  for (const [pr, { row, n }] of open) if (!reconcile?.(row, n)) held.set(pr, row.head);
  return held;
}
/** The PRs a land train holds now (taken · not yet served back), from the train ledger rows — see graphLandingClaims. */
export function trainBoardedClaims(rows: readonly Record<string, unknown>[]): Set<number> {
  const open = new Set<number>();
  for (const r of rows) {
    const list = (k: string) => (Array.isArray(r[k]) ? (r[k] as unknown[]).filter((n): n is number => typeof n === 'number') : []);
    if (r.event === 'train.take' || r.event === 'train.intake') for (const pr of list('prs')) open.add(pr);
    else if (r.event === 'train.serve-done' || r.event === 'train.serve-crash') for (const pr of list('cars')) open.delete(pr);
  }
  return open;
}
/** The train ledger tail (the same file the land train writes · <stateRoot>/land-graph/train.jsonl) · unreadable = no rows. */
export function readTrainLedgerTail(stateRoot: string, lines: number): Record<string, unknown>[] {
  try {
    return readFileSync(join(landHome(stateRoot), 'train.jsonl'), 'utf8').split('\n').filter(Boolean).slice(-lines)
      .flatMap((l) => { try { return [JSON.parse(l) as Record<string, unknown>]; } catch { return []; } });
  } catch { return []; }
}
export function appendLedger(
  stateRoot: string,
  row: LedgerRow,
  opts?: { fence?: boolean; fencePath?: string; hqDeps?: HqDeps },
): void {
  let rowToWrite = row;
  const fenceFile = opts?.fencePath ?? controlPlaneFencePath(stateRoot);
  if (row.generation !== undefined || opts?.fence || opts?.fencePath || opts?.hqDeps || existsSync(fenceFile)) {
    const generation = resolveWriteGeneration(opts?.hqDeps, row.generation);
    const fenced = assertControlPlaneWriteFenced({
      kind: 'ledger-row',
      generation,
      stateRoot,
      fencePath: opts?.fencePath,
      hqDeps: opts?.hqDeps,
    });
    if (row.generation !== fenced.generation) {
      rowToWrite = { ...row, generation: fenced.generation };
    }
  }
  mkdirSync(landHome(stateRoot), { recursive: true });
  appendFileSync(ledgerPath(stateRoot), JSON.stringify(rowToWrite) + '\n');
  if (rowToWrite.event === 'landed' && rowToWrite.mode === 'live' && !rowToWrite.persist && rowToWrite.landedFiles?.length) {
    try {
      const { landedDiff } = require('./pre-rebase.js') as typeof import('./pre-rebase.js');
      landedDiff(stateRoot, { pr: rowToWrite.pr, at: rowToWrite.doneAt ?? rowToWrite.at, files: rowToWrite.landedFiles, synthetic: rowToWrite.synthetic });
    } catch (e) { console.warn('Pre-rebase wake failed', rowToWrite.pr, e); }
  }
  // REPAIR-THROUGHPUT ④: a churn refusal (or a semantic smart-merge) on a NEW PR·head wakes the repair lane (landing-repair trigger ·
  // condition on repair-wake.json) instead of waiting for its clock · the same head re-recorded never rewrites it (dedupe).
  if (!rowToWrite.synthetic && !rowToWrite.persist && ((isLedgerRefusal(rowToWrite) && !!rowToWrite.cls && CHURN_REFUSALS.includes(rowToWrite.cls)) || (rowToWrite.event === 'smart-merge' && rowToWrite.result === 'semantic-conflict'))) {
    try { noteRepairWake(stateRoot, { pr: rowToWrite.pr, head: rowToWrite.head, at: rowToWrite.at }); } catch { /* the ledger row stands · the clock still wakes the lane */ }
  }
}

export type HoldCondition =
  | { readonly kind: 'after'; readonly pr: number }
  | { readonly kind: 'review' }
  | { readonly kind: 'new-head'; readonly head: string }
  | { readonly kind: 'until'; readonly at: string };

export interface HoldRecord {
  reason: string;
  by: string;
  at: string;
  conditions?: HoldCondition[];
}

export interface HoldCheckResult {
  pr: number;
  status: 'released' | 'replaced' | 'kept' | 'unreadable';
  why: string;
}

/** A commit id as we write it: full, or its first characters. */
export const HOLD_HEAD = /^[0-9a-f]{7,40}$/i;
/** Only DIRECTOR may manually end or replace a DIRECTOR hold; its own condition can also end it. */
export const directorHold = (h: { by: string } | undefined): boolean => h?.by.trim().toUpperCase() === 'DIRECTOR';

/** Parse an ISO timestamp or `HH:MM` clock time into a canonical ISO timestamp. Throws on invalid input. */
export function parseHoldUntil(spec: string, now = new Date()): string {
  const s = spec.trim();
  const clock = /^(\d{1,2}):(\d{2})$/.exec(s);
  if (clock) {
    const hh = Number(clock[1]); const mm = Number(clock[2]);
    if (hh < 0 || hh > 23 || mm < 0 || mm > 59) throw new Error(`invalid --until clock time "${spec}"`);
    const target = new Date(now.getTime());
    target.setHours(hh, mm, 0, 0);
    if (target.getTime() <= now.getTime()) target.setDate(target.getDate() + 1);
    return target.toISOString();
  }
  const ms = Date.parse(s);
  if (!Number.isFinite(ms)) throw new Error(`invalid --until timestamp "${spec}"`);
  return new Date(ms).toISOString();
}

export function formatHoldConditions(conditions: readonly HoldCondition[]): string {
  return conditions.map(c => c.kind === 'after' ? `after #${c.pr}`
    : c.kind === 'review' ? 'until review'
      : c.kind === 'new-head' ? `until new-head != ${c.head.slice(0, 12)}`
        : `until ${c.at}`).join(' AND ');
}

export const holdKind = (reason: string): VetoKind => /no-?go/i.test(reason) ? 'no-go' : /security/i.test(reason) ? 'security-veto' : 'hold';
/** A hold is a veto mark; the veto owner's (org duty «veto», JUD), the HQ seat's HOLD, and DIRECTOR holds block — other seats' marks are recorded and
 *  ignored. TRAIN-HONOR-LAND-HOLD: only the judiciary's reason words make a mark a NO-GO / security veto — any other seat's mark is a
 *  plain HOLD (a reviewer's «security» in the reason never turns its brake into a veto it may not cast, i.e. into nothing). */
export function holdVerdict(h: { reason: string; by: string } | undefined, org: OrgDeps = {}): { block: string | null; ignored: string | null } {
  if (!h) return { block: null, ignored: null };
  if (directorHold(h)) return { block: `hold by ${h.by}: ${h.reason}`, ignored: null };
  const m: VetoMark = { seat: h.by, kind: h.by.trim().toUpperCase() === vetoOwner(org) ? holdKind(h.reason) : 'hold', reason: h.reason };
  const v = evaluateLandVetoes([m], org);
  return v.blocked ? { block: `${m.kind} by ${h.by}: ${h.reason}`, ignored: null } : { block: null, ignored: `${m.kind} by ${h.by} ignored (not veto owner)` };
}
// LAND-HOLDS-LAST-GOOD (DIRECTOR 12-23 13:29 · after #51539): an unreadable holds.json used to read as «no holds», so every held PR —
// security and money ones too — could land. Each good read now keeps a last-good copy; an unreadable file reads that copy. When both
// are unreadable, only PRs that touch security · money · delete · customer paths wait (one error never stops the whole line); the rest
// go. A readable file ends it by itself. Each change of state leaves one WATCH line (supervisor signal).
// 세 얼굴: 관측 = the WATCH signal (gate.failed / info on recovery) ⊕ the refusal reason · 판단 근거 = holds.json ⊕ holds.json.last-good ⊕
//          land-holds-unreadable.yaml (the sensitive paths) · 수복과 인계 = the next readable read · setHold keeps the unreadable file aside.
export const HOLDS_UNREADABLE: unique symbol = Symbol('land-holds-unreadable');
export const holdsLastGoodPath = (s: string): string => `${holdsPath(s)}.last-good`;
const holdsStatePath = (s: string): string => `${holdsPath(s)}.state`;
type HoldsView = Record<string, HoldRecord> & { [HOLDS_UNREADABLE]?: string };
/** True when neither holds.json nor its last-good copy could be read (the reason, else null). */
export function holdsUnreadable(holds: object): string | null {
  return (holds as HoldsView)[HOLDS_UNREADABLE] ?? null;
}
function parseHoldsText(text: string): Record<string, HoldRecord> {
  const v: unknown = JSON.parse(text);
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('holds file is not an object');
  for (const [key, h] of Object.entries(v as Record<string, unknown>)) {
    if (holdKeyNumber(key) === null) continue;
    if (!h || typeof h !== 'object' || typeof (h as HoldRecord).reason !== 'string' || typeof (h as HoldRecord).by !== 'string') throw new Error('holds file has an invalid record');
  }
  return v as Record<string, HoldRecord>;
}
// Keep the raw records for writers, while readers see canonical PR numbers. Collisions keep every record:
// a binding mark wins over a nonbinding one, and a DIRECTOR mark wins over every other mark.
function holdsView(raw: Record<string, HoldRecord>, stateRoot: string): Record<string, HoldRecord> {
  const out: Record<string, HoldRecord> = {};
  for (const [key, hold] of Object.entries(raw)) {
    const pr = holdKeyNumber(key);
    if (pr === null) { warnInvalidHoldKey(holdsPath(stateRoot), key); continue; }
    const canonical = String(pr), previous = out[canonical];
    if (!previous || (directorHold(hold) && !directorHold(previous)) || (!holdVerdict(previous).block && !!holdVerdict(hold).block)) out[canonical] = hold;
  }
  return out;
}
function holdsWatch(stateRoot: string, state: 'ok' | 'last-good' | 'unreadable', why: string): void {
  try {
    const prev = (() => { try { return readFileSync(holdsStatePath(stateRoot), 'utf8').trim(); } catch { return 'ok'; } })();
    if (prev === state) return;
    writeFileSync(holdsStatePath(stateRoot), state);
    emitSignal({ type: 'gate.failed', subject: { kind: 'file', id: 'land/holds.json' }, severity: state === 'ok' ? 'info' : state === 'last-good' ? 'warn' : 'red',
      evidenceRef: holdsPath(stateRoot), source: 'loop:land-graph@1', signature: `land-holds-${state}`,
      summary: state === 'ok' ? `land holds readable again (${why})` : state === 'last-good' ? `land holds unreadable — using the last good copy (${why})` : `land holds and the last good copy unreadable — security · money · delete · customer PRs wait (${why})` },
      { stateRoot });
  } catch (e) { console.error(`land holds watch: ${e instanceof Error ? e.message : String(e)}`); }
}
export function readHolds(stateRoot: string): Record<string, HoldRecord> {
  let primaryWhy = '';
  try {
    const text = readFileSync(holdsPath(stateRoot), 'utf8');
    const holds = parseHoldsText(text);
    try { if ((() => { try { return readFileSync(holdsLastGoodPath(stateRoot), 'utf8'); } catch { return null; } })() !== text) writeFileSync(holdsLastGoodPath(stateRoot), text); } catch { /* the copy is best effort */ }
    holdsWatch(stateRoot, 'ok', 'holds.json');
    return holdsView(holds, stateRoot);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') {
      // No holds file at all is the empty ledger — unless a last-good copy says otherwise (a removed file must not free held PRs).
      let copy: string | null = null;
      try { copy = readFileSync(holdsLastGoodPath(stateRoot), 'utf8'); } catch (ce) { if ((ce as NodeJS.ErrnoException).code !== 'ENOENT') { primaryWhy = 'holds.json missing'; copy = ' unreadable'; } }
      if (copy === null) { holdsWatch(stateRoot, 'ok', 'no holds file'); return {}; }
      primaryWhy = 'holds.json missing';
      // fall through: read the copy below (a broken copy with no holds.json is «unreadable», never «no holds»)
    }
    primaryWhy = e instanceof Error ? e.message : String(e);
  }
  try {
    const lg = parseHoldsText(readFileSync(holdsLastGoodPath(stateRoot), 'utf8'));
    holdsWatch(stateRoot, 'last-good', primaryWhy);
    return holdsView(lg, stateRoot);
  } catch (e) {
    const why = `holds.json: ${primaryWhy} · last-good: ${e instanceof Error ? e.message : String(e)}`;
    holdsWatch(stateRoot, 'unreadable', why);
    const out: HoldsView = {};
    Object.defineProperty(out, HOLDS_UNREADABLE, { value: why, enumerable: false });
    return out;
  }
}
const HOLDS_SENSITIVE_FALLBACK: readonly { cls: string; re: RegExp }[] = [
  { cls: 'money', re: /(^|\/)(billing|budget|spend|cost|price|pricing)[^/]*$|^src\/res-graphs\/|^scripts\/res\/|^graphs\/policies\/guardian-spot-workers|^src\/kit\/brain-supply\// },
  { cls: 'customer', re: /^apps\/desktop\/.*(update|installer|setup)|(^|\/)feed\/|class-code|win-install/ },
];
/** Reject a partially malformed table: dropping one row would silently remove a safeguard. */
export function parseHoldsSensitivePolicy(text: string): readonly { cls: string; re: RegExp }[] {
  const y = parseYaml(text) as { paths?: unknown } | null;
  if (!Array.isArray(y?.paths) || !y.paths.length) throw new Error('missing sensitive paths');
  const rows = y.paths.map((r: { cls?: unknown; re?: unknown } | null) => {
    if (!r || (r.cls !== 'money' && r.cls !== 'customer') || typeof r.re !== 'string' || !r.re.trim()) throw new Error('invalid sensitive path');
    return { cls: r.cls, re: new RegExp(r.re, 'i') };
  });
  if (!rows.some(r => r.cls === 'money') || !rows.some(r => r.cls === 'customer')) throw new Error('missing sensitive class');
  return rows;
}
let holdsSensitiveCache: readonly { cls: string; re: RegExp }[] | null = null;
/** money · customer paths for the unreadable-holds rule (graphs/policies/land-holds-unreadable.yaml · built-in fallback). */
function holdsSensitiveTable(): readonly { cls: string; re: RegExp }[] {
  if (holdsSensitiveCache) return holdsSensitiveCache;
  try {
    holdsSensitiveCache = parseHoldsSensitivePolicy(readFileSync(join(policiesDir(), 'land-holds-unreadable.yaml'), 'utf8'));
  } catch { holdsSensitiveCache = HOLDS_SENSITIVE_FALLBACK; }
  return holdsSensitiveCache;
}
/** The security · money · delete · customer files of a PR (security and delete = the security-4 table). */
export function holdsSensitiveHits(files: readonly string[]): string[] {
  const out = security4Hits(files);
  for (const f of files) { if (isNonExecutablePath(f)) continue; const hit = holdsSensitiveTable().find(r => r.re.test(f)); if (hit) out.push(`${hit.cls}:${f}`); }
  return out;
}
/** Writers read the whole file and write it back: one at a time, or a hold set in between is lost. */
const lockHolds = (stateRoot: string): (() => void) => acquireLockSync(`${holdsPath(stateRoot)}.lock`, { breakDeadHolder: true });
function rawHoldsForWrite(stateRoot: string): Record<string, HoldRecord> {
  try { return parseHoldsText(readFileSync(holdsPath(stateRoot), 'utf8')); } catch {
    try { return parseHoldsText(readFileSync(holdsLastGoodPath(stateRoot), 'utf8')); } catch { return {}; }
  }
}
function matchingHoldKeys(holds: Record<string, HoldRecord>, pr: number): string[] {
  return Object.keys(holds).filter(key => holdKeyNumber(key) === pr);
}
export function setHold(stateRoot: string, pr: number, reason: string, by: string, now = new Date(), conditions?: readonly HoldCondition[]): void {
  if (!Number.isSafeInteger(pr) || pr <= 0) throw new Error('hold PR number must be a positive integer');
  if (!reason.trim()) throw new Error('hold needs --reason');
  mkdirSync(landHome(stateRoot), { recursive: true });
  const unlock = lockHolds(stateRoot);
  try {
    const h = readHolds(stateRoot);
    // A holds.json that does not parse is kept aside before this write (also when the last-good copy stood in for it); a failed move refuses the write.
    const primaryBroken = (() => { try { parseHoldsText(readFileSync(holdsPath(stateRoot), 'utf8')); return false; } catch (e) { return (e as NodeJS.ErrnoException).code !== 'ENOENT'; } })();
    if (primaryBroken) renameSync(holdsPath(stateRoot), `${holdsPath(stateRoot)}.unreadable-${now.getTime()}`);
    if (directorHold(h[String(pr)]) && !directorHold({ by })) throw new Error(`#${pr} is held by DIRECTOR — only DIRECTOR replaces that hold`);
    const raw = rawHoldsForWrite(stateRoot);
    for (const key of matchingHoldKeys(raw, pr)) delete raw[key];
    raw[String(pr)] = { reason, by, at: now.toISOString(), ...(conditions?.length ? { conditions: [...conditions] } : {}) };
    writeFileSync(holdsPath(stateRoot), JSON.stringify(raw, null, 2));
  } finally { unlock(); }
}
export function clearHold(stateRoot: string, pr: number, only?: (hold: HoldRecord) => boolean): boolean {
  if (!readHolds(stateRoot)[String(pr)]) return false;
  const unlock = lockHolds(stateRoot);
  try {
    const h = readHolds(stateRoot); if (!h[String(pr)]) return false;
    const raw = rawHoldsForWrite(stateRoot), keys = matchingHoldKeys(raw, pr);
    if (!keys.length || (only && keys.some(key => !only(raw[key]!)))) return false;
    for (const key of keys) delete raw[key];
    writeFileSync(holdsPath(stateRoot), JSON.stringify(raw, null, 2)); return true;
  } finally { unlock(); }
}

type CondEval = { state: 'met' | 'unmet' | 'unreadable'; why: string };

async function evaluateOneCondition(
  c: HoldCondition,
  prNum: number,
  getPr: (n: number) => Promise<PrInfo | null>,
  deps: Pick<LandDeps, 'landedOnMain' | 'landedPr' | 'closedPr' | 'receipt' | 'reviewHold'> & { readonly now: Date; readonly landedPrs: ReadonlySet<number> },
): Promise<CondEval> {
  if (!c || typeof c !== 'object' || !('kind' in c)) return { state: 'unreadable', why: 'invalid hold condition' };
  if (c.kind === 'after') {
    if (!Number.isInteger(c.pr) || c.pr <= 0) return { state: 'unreadable', why: `after: invalid PR #${String(c.pr)}` };
    if (deps.landedPrs.has(c.pr) || deps.landedOnMain?.(c.pr)) return { state: 'met', why: `#${c.pr} landed` };
    const dep = await getPr(c.pr).catch(() => null) ?? await deps.landedPr?.(c.pr);
    const closed = dep ? dep.state === 'CLOSED' : await deps.closedPr?.(c.pr);
    if (!dep && !closed) return { state: 'unreadable', why: `after #${c.pr}: PR state unreadable` };
    if (dep?.state === 'MERGED') return { state: 'met', why: `#${c.pr} merged` };
    // A closed dependency never lands: the hold stays, and its refusal says that a person has to end it.
    if (closed) return { state: 'unreadable', why: `after #${c.pr}: closed without landing, so this hold cannot end by itself` };
    return { state: 'unmet', why: `after #${c.pr}: state is ${dep?.state}` };
  }
  if (c.kind === 'until') {
    const ms = Date.parse(c.at);
    if (!Number.isFinite(ms)) return { state: 'unreadable', why: `until: invalid timestamp "${c.at}"` };
    if (deps.now.getTime() >= ms) return { state: 'met', why: `time >= ${c.at}` };
    return { state: 'unmet', why: `waiting until ${c.at}` };
  }
  if (c.kind === 'new-head') {
    if (typeof c.head !== 'string' || !HOLD_HEAD.test(c.head)) return { state: 'unreadable', why: `new-head: "${String(c.head)}" is not a commit id` };
    const prInfo = await getPr(prNum);
    if (!prInfo) return { state: 'unreadable', why: `new-head: PR #${prNum} unreadable` };
    if (!prInfo.head.startsWith(c.head.toLowerCase())) return { state: 'met', why: `head moved ${c.head.slice(0, 12)} → ${prInfo.head.slice(0, 12)}` };
    return { state: 'unmet', why: `still on head ${c.head.slice(0, 12)}` };
  }
  if (c.kind === 'review') {
    if (!deps.reviewHold) return { state: 'unreadable', why: 'review: review gate unreadable (not wired)' };
    const prInfo = await getPr(prNum);
    if (!prInfo) return { state: 'unreadable', why: `review: PR #${prNum} unreadable` };
    const adm = reviewHoldOf({ reviewHold: deps.reviewHold }, prInfo, deps.receipt(prInfo.number, prInfo.head));
    if (!adm) return { state: 'unreadable', why: 'review: review admission unreadable' };
    if (adm.admit && !adm.nonBlockingFailure && (adm.via === 'clear' || adm.via === 'carried' || adm.via === 'waiver')) {
      return { state: 'met', why: `review cleared (${adm.via})` };
    }
    if (!adm.admit && /unreadable/i.test(adm.why)) return { state: 'unreadable', why: `review: ${adm.why}` };
    return { state: 'unmet', why: adm.admit ? `review not yet run (${adm.via})` : `review: ${adm.why}` };
  }
  return { state: 'unreadable', why: `unknown condition kind "${String((c as { kind?: unknown }).kind)}"` };
}

/** End exactly the hold that was judged. Another writer's hold is taken over into this tick instead · true = it is gone by our hand. */
function endHold(stateRoot: string, holds: Record<string, HoldRecord>, pr: number, judged: HoldRecord): boolean {
  const ended = clearHold(stateRoot, pr, h => JSON.stringify(h) === JSON.stringify(judged));
  if (ended) noteLetGo(stateRoot, pr, judged.by, undefined, judged.reason);
  const current = readHolds(stateRoot)[String(pr)];
  if (current) holds[String(pr)] = current; else if (ended) delete holds[String(pr)];  // gone or unread by us: this tick keeps the judged one
  return ended;
}

/**
 * LAND-HOLD-NAMES-ITS-RELEASE: evaluate conditional holds before vetoFor.
 * - The hold of a pull request that landed ends. Other holds without conditions are never auto-released.
 * - Multiple conditions end a hold only when ALL are met.
 * - An unreadable fact keeps the hold and records why.
 * - Crash-safe: recovers any unclosed `hold.release-intent`, writes intent before `clearHold`, then one `hold.released` row.
 */
/** Does the reason of a hold wait for somebody's eyes or word («DIRECTOR reads it first»)? Then only that ends it, also when a time was given. */
export const asksForReading = (reason: string): boolean =>
  /\b(?:re-?)?(?:read|review|look|check|approv|confirm|verif|decid|inspect)(?:s|ed|er|ers|ing|es|al|als|e|y|ies|ied)?\b|읽|검토|확인|승인|리뷰|판단|말하면|보기로|본 뒤/iu.test(reason);

export async function sweepConditionalHolds(
  d: Pick<LandDeps, 'stateRoot' | 'mode' | 'dry' | 'synthetic' | 'prNow' | 'landedPr' | 'closedPr' | 'landedOnMain' | 'receipt' | 'reviewHold' | 'postOnce'>,
  holds: Record<string, HoldRecord>,
  opts: {
    now: Date;
    currentPrs: ReadonlyMap<number, PrInfo>;
    landedPrs: ReadonlySet<number>;
    rows: readonly LedgerRow[];
    rowsOf: (pr: number) => readonly LedgerRow[];
    emitRow: (r: Omit<LedgerRow, 'at' | 'mode'>) => void;
  },
): Promise<{ checks: HoldCheckResult[]; unreadableNotes: Map<number, string> }> {
  const checks: HoldCheckResult[] = [];
  const unreadableNotes = new Map<number, string>();
  // Only the live tick ends a hold: a plan, shadow or synthetic tick reads the same file and says what it would do.
  const writes = d.mode === 'live' && !d.dry && !d.synthetic;
  const getPr = async (n: number): Promise<PrInfo | null> => opts.currentPrs.get(n) ?? await d.prNow(n);

  // Crash recovery: complete any unclosed hold.release-intent without losing or duplicating the released event.
  const fingerprint = (h: HoldRecord): string => createHash('sha256').update(JSON.stringify(h)).digest('hex');
  const openIntents = new Map<string, LedgerRow>();
  const closedKeys = new Set<string>();
  for (const r of opts.rows) {
    if (!r.holdAt) continue;
    const k = JSON.stringify([r.pr, r.holdAt, r.holdFingerprint ?? null]);
    if (r.event === 'hold.release-intent') openIntents.set(k, r);
    else if (r.event === 'hold.released' || r.event === 'hold.replaced') closedKeys.add(k);
  }
  if (writes) for (const [k, intent] of openIntents) {
    if (closedKeys.has(k)) continue;
    const existing = holds[String(intent.pr)];
    // Gone = this release was cut after the clear. Still the same hold = finish it. Another hold = the old one was replaced: that one stays.
    // Legacy intents have no full identity: leave a present hold to be evaluated again.
    const ours = !existing || (!!intent.holdFingerprint && fingerprint(existing) === intent.holdFingerprint && endHold(d.stateRoot, holds, intent.pr, existing));
    const why = `${intent.why ?? 'conditional hold'} (${ours ? 'recovered release' : 'replaced by another hold'})`;
    opts.emitRow({ pr: intent.pr, head: opts.currentPrs.get(intent.pr)?.head ?? intent.head, event: ours ? 'hold.released' : 'hold.replaced', why, holdAt: intent.holdAt!, ...(intent.holdFingerprint ? { holdFingerprint: intent.holdFingerprint } : {}) });
    checks.push({ pr: intent.pr, status: ours ? 'released' : 'replaced', why });
  }

  const keepUnreadable = (prNum: number, hold: HoldRecord, detail: string): void => {
    const why = `${hold.reason} (unreadable: ${detail})`;
    unreadableNotes.set(prNum, detail);
    checks.push({ pr: prNum, status: 'unreadable', why });
    if (writes && !opts.rowsOf(prNum).some(r => r.event === 'hold.unreadable' && r.holdAt === hold.at && r.why === why)) {
      opts.emitRow({ pr: prNum, head: opts.currentPrs.get(prNum)?.head ?? '', event: 'hold.unreadable', why, holdAt: hold.at });
    }
  };
  const release = (prNum: number, hold: HoldRecord, metSummary: string): void => {
    const why = `${hold.reason} (released: ${metSummary})`;
    const head = opts.currentPrs.get(prNum)?.head ?? '';
    if (!writes) { checks.push({ pr: prNum, status: 'kept', why: `${hold.reason} (would end: ${metSummary})` }); return; }
    opts.emitRow({ pr: prNum, head, event: 'hold.release-intent', why: hold.reason, holdAt: hold.at, holdFingerprint: fingerprint(hold) });
    const ended = endHold(d.stateRoot, holds, prNum, hold);
    const said = ended ? why : `${hold.reason} (not ended: the hold changed while its conditions were read)`;
    opts.emitRow({ pr: prNum, head, event: ended ? 'hold.released' : 'hold.replaced', why: said, holdAt: hold.at, holdFingerprint: fingerprint(hold) });
    checks.push({ pr: prNum, status: ended ? 'released' : 'replaced', why: said });
  };
  /** ENDED-HOLDS-COST-NOTHING: a hold on work that is on main holds nothing any more. A closed one keeps its hold: it can be opened again. */
  const landed = (n: number): boolean => { if (opts.currentPrs.has(n)) return false; try { return opts.landedPrs.has(n) || (d.landedOnMain?.(n) ?? false); } catch { return false; } };
  for (const [key, hold] of Object.entries(holds)) {
    const prNum = Number(key);
    if (!Number.isInteger(prNum) || prNum <= 0) continue;
    if (landed(prNum)) { release(prNum, hold, `#${prNum} landed`); continue; }
    const missing = hold.conditions === undefined || (Array.isArray(hold.conditions) && hold.conditions.length === 0);
    const timeOnly = Array.isArray(hold.conditions) && hold.conditions.length > 0 && hold.conditions.every(c => c?.kind === 'until');
    // Time alone cannot clear a sensitive hold, one whose file sensitivity is unknown, or one that waits for somebody to read it.
    const pr = opts.currentPrs.get(prNum);
    const reader = asksForReading(hold.reason), sensitive = /\b(?:security|money)\b|보안|금융|결제/iu.test(hold.reason)
      || !Array.isArray(pr?.files) || holdsSensitiveHits(pr.files).length > 0;
    if (missing || (timeOnly && (sensitive || reader))) {
      const detail = missing ? 'release condition missing' : reader ? 'time alone cannot release a hold that waits for a person or a check to read it' : 'time alone cannot release an unclassified hold; a non-time condition is required';
      unreadableNotes.set(prNum, detail);
      checks.push({ pr: prNum, status: 'kept', why: `${hold.reason} (${detail}; owner ${hold.by})` });
      const holdId = fingerprint(hold);
      if (writes && hold.by.trim() && d.postOnce && !opts.rowsOf(prNum).some(r => r.event === 'hold.condition-requested' && r.holdAt === hold.at && r.holdFingerprint === holdId)) {
        const key = `land-hold-condition:${prNum}:${holdId}`;
        try {
          d.postOnce(hold.by, `PR #${prNum} is held: ${hold.reason}. ${detail}. What condition ends this hold? Please supply a release condition.`, key);
          opts.emitRow({ pr: prNum, head: opts.currentPrs.get(prNum)?.head ?? '', event: 'hold.condition-requested', why: detail, holdAt: hold.at, holdFingerprint: holdId });
        } catch { /* Leave unresolved and retry: an unsent request is not a request. */ }
      }
      continue;
    }
    if (!Array.isArray(hold.conditions)) { keepUnreadable(prNum, hold, 'invalid conditions list'); continue; }
    const results = await Promise.all(hold.conditions.map(c => evaluateOneCondition(c, prNum, getPr, {
      now: opts.now, landedPrs: opts.landedPrs, landedOnMain: d.landedOnMain, landedPr: d.landedPr,
      // Said once for this hold = not asked again (a PR that was opened again is in the open list, read first).
      closedPr: async n => opts.rowsOf(prNum).some(r => r.event === 'hold.unreadable' && r.holdAt === hold.at && r.why?.includes(`#${n}: closed without`)) || (await d.closedPr?.(n) ?? false),
      receipt: (n, h) => d.receipt(n, h), reviewHold: d.reviewHold,
    }).catch((e): CondEval => ({ state: 'unreadable', why: `${c?.kind ?? 'condition'}: ${String(e).slice(0, 80)}` }))));
    const unreadable = results.filter(r => r.state === 'unreadable');
    if (unreadable.length > 0) { keepUnreadable(prNum, hold, unreadable.map(r => r.why).join('; ')); continue; }
    const unmet = results.filter(r => r.state === 'unmet');
    if (unmet.length > 0) {
      checks.push({ pr: prNum, status: 'kept', why: `${hold.reason} (waiting: ${unmet.map(r => r.why).join('; ')})` });
      continue;
    }
    release(prNum, hold, results.map(r => r.why).join('; '));
  }
  return { checks, unreadableNotes };
}

/**
 * TRAIN-QUEUE-RESOLUTION-CLAIM-BUSY: the lane claim (single-PR `landing` row vs a train `train.take`) is a SHORT critical section —
 * the land tick holds tick.lock for its whole run (decide · finisher · post: minutes), so a train take gated on tick.lock lost its
 * whole composed train every pick a tick was running (logged «queue resolution did not return a result or claim was busy»).
 * Both lanes now take `claim.lock` only around read-claims ⊕ write-claim. A busy claim lock is waited out briefly (sync · bounded).
 * Returns null when the lock stays busy past the budget (the caller yields: train = no take this pick · tick = wait).
 */
export function withClaimLock<T>(stateRoot: string, fn: () => T, o: { tries?: number; waitMs?: number; isAlive?: (pid: number) => boolean } = {}): T | null {
  const tries = o.tries ?? 100; const waitMs = o.waitMs ?? 50; // not-policy: lock spin (≈5 s ceiling)
  for (let i = 0; i < tries; i++) {
    const release = acquireLock(stateRoot, Date.now(), o.isAlive ?? pidAlive, 'claim.lock');
    if (release) { try { return fn(); } finally { release(); } }
    if (i + 1 < tries) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, waitMs);
  }
  return null;
}

// ── Tick ────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface LandDeps {
  ledgerRows?: (stateRoot: string, synthetic: boolean) => LedgerRow[];
  /** CUSTOMER-NAME-SCRUB: the out-of-git customer-name check on a car (null = clean · else the hold reason). */
  nameGuard?(pr: PrInfo): string | null;
  finisherDesk?: FinisherDesk;
  /**
   * LAND-GRAPH-SUBMIT-RETIRE: the train (train-manager) lands PRs itself now; the graph never submits desk land jobs —
   * it only collects/observes results (landing → landed → noticed), finishes last miles (finisher · no-receipt →
   * finisher request), sends refusal cards, runs post-land security review, and ages. Absent = legacy submit behavior.
   */
  deskSubmitRetire?: boolean;
  now(): Date;
  stateRoot: string;
  /** GATE-FIX-RECHECKS-REFUSED: recent `fix` commits on main (time · subject) · absent/throws = none. */
  gateFixes?(): readonly GateFix[];
  mode: Mode;
  slots: number;
  /** LAND-SLOTS-LIVE-READ (👑 12-07 10:0x): the slot cap in force NOW (the guardian's fresh snapshot) — a decide phase runs 25 min,
   *  so `slots` read at tick start kept «slots 6 full» while the guardian already said 19–24 · absent/null = `slots`. */
  slotsNow?(): number | null;
  cardSeat?: string;
  /** `maxAgeSec`: a list so old will do, also one a push set aside (TRAIN-READS-THE-LIST-IT-HAS). Absent = one of the last minute, asked for and waited for. */
  listPrs(caller?: 'pr-triage' | 'land-graph' | 'land-graph-check' | 'land-graph-check-current', maxAgeSec?: number): Promise<PrInfo[]>;
  /** `snapshot` = the open-PR snapshot this caller already read (one sweep, many PRs) · absent = read the shared file again. */
  prNow(pr: number, snapshot?: import('../kit/gh-governor/open-pr-snapshot.js').OpenPrSnapshotCopy, freshBody?: boolean): Promise<PrInfo | null>;
  /** Some check-inventory callers require a whole snapshot before doing any work; the normal land tick continues with known PRs. */
  stopOnIncompleteList?: boolean;
  /** The shared open-PR snapshot file as it is now. Never refreshes it and never waits for a refresher. */
  openSnapshot?(maxAgeSec?: number): import('../kit/gh-governor/open-pr-snapshot.js').OpenPrSnapshotCopy | null;
  receipt(pr: number, head: string): Receipt | null;
  olderReceiptHead(pr: number, head: string): string | null;
  /** The PR's receipt folders, green and red (a caller that only asks «did anything change» need not read them). */
  receiptFolders?(pr: number): string[];
  focused(r: Receipt): Focused;
  security(pr: number, head: string): string[];
  /** Terra review of this exact head (security-4 paths); absent dep = none on file. */
  terra?(pr: number, head: string): TerraReview | null;
  /** TEMP-HQ-SECURITY-ADVISORY: the security-review switch (graphs/policies/security-review.yaml) for this tick · absent = blocking. */
  securityReview?(now: Date): SecurityReviewState;
  /** TEMP-HQ-SECURITY-ADVISORY: queue a security-only review of a landed head (the ONE review ledger · scope) → its id · null = the
   *  door failed or absent (the unqueued review remains pending). */
  postLandReadback?(pr: number, head: string): TerraReview | null;
  postLandReview?(pr: number, head: string, scope: string): string | null;
  /** SECURITY-PRE-LAND-GATE-REMOVE: a landed (MERGED) PR's files ⊕ writer — `prNow` reads the open-PR snapshot only, so a merged PR
   *  is null there and its post-land check / FU / cell would wait forever · null = unreadable (retried next tick). */
  landedPr?(pr: number): Promise<PrInfo | null>;
  /** LAND-HOLD-NAMES-ITS-RELEASE: true = this PR was closed without landing · false = not closed, or not read. */
  closedPr?(pr: number): Promise<boolean>;
  /** LAND-GRAPH-GH-CALL-BUDGET: how this run's landedPr answers were found (local · cache · gh · budget) → last-tick.json landedReads. */
  landedOnMain?(pr: number): boolean;
  beginLandedReads?(): string;
  landedReadError?(): string | undefined;
  landedReadStats?(): Readonly<Record<string, number>>;
  /** TEMP-HQ-SECURITY-ADVISORY: readback knobs of the post-land review (security-review.yaml post_land_review). */
  postLandPolicy?: { scope: string; readbackMaxH: number | null; cc: string | null; receiptLine: string };
  /** SECURITY-REVIEW-POST-LAND-ALIGN: is the twice-daily security pass window open? (absent = security-review.yaml windows_kst) */
  postLandWindow?(now: Date): boolean;
  /** FLEET-CANDIDATES-TRUTH: the lands main really holds — a hand land has no `landed` row (absent = status says «미측정»). */
  mainLands?: MainLandReads;
  /** Baseline failure-name diff receipt for this head (only asked when focused has failures). */
  baselineDiff?(pr: number, head: string): BaselineDiff | null;
  /** JUD veto verdicts on file for this head (JUD HOLD review results) — a veto like a hold. */
  judHold?(pr: number, head: string): { reason: string; by: string } | null;
  /** LAND-SINGLE-RESPECTS-HOLDS: the PR's last queue drop (`eln land train drop … --head` · `<queue>.drops.jsonl` · any head) — the
   *  source the train's green-intake reads · absent = not wired. */
  queueDrop?(pr: number): QueueDrop | null;
  /** LAND-TRAIN-HOLD-REVIEW-REQUIRED: review admission of this PR@head with its receipt (src/land-graph/review-hold.ts) · absent = not wired. */
  reviewHold?(pr: PrInfo, receipt: Pick<Receipt, 'dir'> | null): ReviewAdmission | null;
  /** DECIDE-LOOKS-AT-EVERY-PR: the review answer decide() needs for a PR with no receipt (its hold mark) · null = ask `reviewHold`. */
  heldBeforeReceipt?(pr: PrInfo): ReviewAdmission | null;
  /** Fingerprint of the admission's inputs besides the receipt (held mark · reviews · waivers) — the incremental decide cache key. */
  reviewHoldFp?(pr: PrInfo): string;
  /** GOAL-CONTRACT-AT-REGISTRATION: the PR's bound cells whose contract declares security4 `unknown` · absent = not wired · a throw = []. */
  contractUnknown?(pr: PrInfo): string[];
  /** Live only: the golden-path land command (op-direct-land-v2.sh with the coach extra.json). */
  land(pr: PrInfo, r: Receipt, why: string, ctx?: { lane?: Decision['lane']; baselineDiff?: BaselineDiff | null; tscAttempt?: number; ratchetAttempt?: number }): Promise<{ rc: number; text: string }>;
  /** LAND-TICK-CEILING: the reserved lands of one tick run in parallel (disjoint files · ≤ slots); each next start waits
   *  this long after the previous one (the land command's own `git fetch` in one shared checkout). Absent = 0. */
  landStaggerMs?: number;
  /** `opts` = an INCIDENT mail (`kind: 'request'` + deadline when action-required · `kind: 'event'` for informational); absent = info line. */
  post(to: string, body: string, opts?: { kind: 'request' | 'event'; deadlineAt?: string; correlationId: string; threadRef?: string }): void;
  /** Durable idempotent request, keyed across retries and crashes. */
  postOnce?(to: string, body: string, key: string): void;
  /** INCIDENT-ONE-OWNER-CLOCK (src/land-graph/refusal-incident.ts · policies.yaml `incident:`): one refusal = one case with a
   *  named owner, a clock and an escalation ladder. Present → the refusal cards are recorded but not mailed (the case mail
   *  replaces them). Absent / null = cards exactly as before. */
  incident?: IncidentPolicy | null;
  /** COACH-ACTIONS ledger row (live landed). */
  record(line: string): void;
  /** Stale-base revert guard (src/land-guard/stale-base-revert.ts) on the merge result — runs before every live merge. */
  staleRevert?(pr: PrInfo, retryInFreshRepo?: boolean): { ok: boolean; why?: string; detail?: string };
  /** Org map deps for landing / veto routing (tests inject a map). */
  org?: OrgDeps;
  /** plan: decide only — no lock, no ledger, no cards. */
  dry?: boolean;
  /** Synthetic shadow injection: every row is tagged so it is never read as a real land. */
  synthetic?: boolean;
  /** LAND-OWNS-RECEIPT finisher (src/land-graph/finisher.ts): launches / pushes only in live mode; plan and shadow report «would-run». */
  finisher?: Omit<FinishDeps, 'now' | 'hasReceipt'>;
  /**
   * SMART-MERGE (src/kit/smart-merge): squash-landed heads the finisher may find inside a branch (stack parents) — wired =
   * stale-base-revert refusals are refreshed by the finisher too, and a retargeted stack child is rebuilt onto main.
   */
  smartMerge?: { mergedHeads(): readonly string[]; mergedBaseHead(pr: PrInfo): string | null };
  /** STACK-AUTO-RETARGET: the base branch's PR is merged (or the base is contained in main). */
  baseMerged?(pr: PrInfo): boolean;
  /** LAND-STACK-BASE-WAIT: resolve the non-main base branch's PR state (OPEN / MERGED / CLOSED / UNKNOWN). */
  basePrState?(pr: PrInfo): BasePrInfo | null;
  retargetToMain?(pr: PrInfo): { ok: boolean; why?: string };
  /** STALE-PR-24H reap: the PR's whole diff is already in main (merge-tree of head into main = main's tree). */
  superseded?(pr: PrInfo): boolean;
  /** LOOP-TICK-ORPHANS (11-30): one fetch per tick for every PR the reap loop will read (origin/main ⊕ their heads) —
   *  `superseded` then reads locally instead of fetching per PR (≈90 stale PRs × a fetch each kept the tick past 10 min). */
  prefetchHeads?(prs: readonly PrInfo[]): void;
  /** LAND-LOCAL-GIT-FRESH: keep prNow's local-git-latest refs fresh at tick start (only where they are in use · cadence · API 0). */
  refreshLatest?(prs: readonly PrInfo[]): void;
  proposalBase?(pr: PrInfo): string | null;
  closePr?(pr: PrInfo, comment: string, parentMergedAt?: string): { ok: boolean; why?: string };
  /** LAND-CELL-LINK: the cell of the release in play this PR belongs to · null = none · undefined = no release/checklist (skip). */
  cellLink?(pr: PrInfo): CellMatch | null | undefined;
  /** AUTHOR-RESOLVE: the board cell this PR belongs to (its writer ⊕ owner) — the refusal owner falls back to them before DSP. */
  cellSeats?(pr: PrInfo): { writer?: string | null; owner?: string | null } | null;
  /** Live, right before the merge: `checklist evidence add <cell> '#PR'`. */
  attachCell?(cell: string, pr: PrInfo): { ok: boolean; why?: string };
  /** `plan --reap`: 'dry' lists would-close · 'apply' closes. */
  reap?: 'dry' | 'apply';
  /** LAND-STEWARD train manager (src/land-graph/lane-order.ts · policies.yaml): land order over the open PRs · default landOrder. */
  order?(prs: readonly PrInfo[], rows: readonly LedgerRow[], nowMs: number): PrInfo[];
  /** LAND-ORDER-NO-PR-NUMBER: the pack's priority pattern — only shown in the tick's «order basis» line (p0 key value). */
  orderPriority?: RegExp | null;
  /** PR-ZOMBIE-AGING (src/kit/pr-aging · graphs/policies/pr-aging.yaml) — absent / null = no aging this tick. */
  prAging?: PrAgingPolicy | null;
  /** LAND-AUTOFIX-ON-MERGE-CONFLICT (graphs/policies/land-conflict-route.yaml) — absent = read the live file · null = no close proposals. */
  conflictRoute?: ConflictRoutePolicy | null;
  /** Committer time (ms) of each head present in the local repo (no network) — absent head = its PR's updatedAt is the basis. */
  headTimes?(heads: readonly string[]): ReadonlyMap<string, number>;
  /** Names of the failed steps (exit ≠ 0) of this head's PREGATE-RED receipts. */
  redSteps?(pr: number, head: string): string[];
  /** Live: convert the PR to draft (`gh pr ready <N> --undo` — reversible). */
  toDraft?(pr: PrInfo): { ok: boolean; why?: string };
  /** STAGE-SLOTS-BY-PRESSURE (src/kit/stage-slots): after a real tick, the land signal for the guardian's slot allocator
   *  (this tick's result and the ledger rows it wrote). Absent = no signal (tests · sims without the allocator). */
  stageSignal?(res: TickResult, newRows: readonly LedgerRow[], tickStart: Date): void;
  /** SLOTS-SMART-MERGE-AWARE: after the finisher pass, the smart-merge outcome rows written since the land signal (`outcomes`) and the
   *  whole ledger (`ledger`) — the allocator's loss is what smart-merge could not merge (kit/stage-slots landSmartMergeSignalOf). */
  stageSmartMergeSignal?(res: TickResult, outcomes: readonly LedgerRow[], ledger: readonly LedgerRow[]): void;
  /** ALLOC-SIGNAL-GAP-CARRY: while a long land tick holds the lock, emit a carried stage-signal row every `stageCarryIntervalMs`
   *  (5 min from stage-slots.yaml signal_period_min) so signal age never crosses signal_max_age_min. */
  stageCarrySignal?(at: Date, why: string): void;
  /** Heartbeat interval (ms) for `stageCarrySignal` during a long tick · absent / ≤ 0 = disabled. */
  stageCarryIntervalMs?: number;
  /** LAND-STEWARD «세 평면»: the steward is the terminal owner of land refusals — no mail to the landing owner / OP
   *  (cards cc, seat cards, stall, post-land notice) except policy exceptions (security-4). Rows still record everything. */
  terminalOwner?: string;
  /** LAND-SMART-MERGE-NOT-REFUSE ③④ (kit/feature-overlap/hot-record): hot files ⊕ registries — present = the tick writes the
   *  overlap record's `actual` (open PR files) and `land` (smart-merge result · landed) rows and reports the hit rate. */
  hotFiles?(): { hot: readonly string[]; registries: readonly string[] };
  /** FEATURE-OVERLAP-AT-CLAIM ③: early smart-merge refresh triggers for medium-to-strong overlapping PR pairs on push
   *  (log-only, zero notification mail). Absent = disabled. */
  earlyIntegrate?(): readonly EarlyIntegrationTrigger[];
  /** LAND-DECIDE-INCREMENTAL: re-evaluate only PRs whose head, metadata, receipts, holds, or main-touched files changed. */
  incremental?: IncrementalDecideDeps;
  /** TRAIN-MANAGER v4 (LOOP-AGENT-V4-FANOUT · docs/conductor/GATE-INTAKE.md §10 2c): the land command runs as a GATE-DESK job
   *  (kind land-run) — the tick submits it and never waits; the next tick collects the result and settles it (landed · refused ·
   *  retry once). Absent = the land command runs inside the tick (tests · plan · synthetic without a desk). */
  desk?: LandDesk | null;
  /** TRAIN-DESK-NO-FALLBACK (CEO 12-02 08:4x): a desk that refuses a land never sends it back inside the tick — the reservation
   *  stays, the next try waits a backoff (train-manager agent.yaml desk_retry_backoff_*_ticks) and N failed tries in a row
   *  (desk_fail_incident_after) raise one incident ⊕ OP card ⊕ run-doctor RECOVERY request (op-phase ledger). Absent = retry every
   *  tick, no incident (tests · sims without the policy). */
  deskOutage?: DeskOutagePolicy | null;
  /** TRAIN-MANAGER v4: the tick's wall-clock budget (train-manager agent.yaml `tick_budget_sec`) — past it no new land is
   *  submitted this tick (deferred · next tick) · reported in last-tick.json `budget`. Absent = no budget. */
  tickBudgetSec?: number;
  /** LAND-TICK-INFLIGHT-SERIAL-HOLD: the decide pass's wall-clock budget (train-manager agent.yaml `decide_budget_sec`) — past it a PR
   *  that would be re-measured is parked for the next tick (cache kept · no land · no refusal) · in-flight lands are never re-measured.
   *  Live incremental ticks default to the shared loop policy. */
  decideBudgetSec?: number;
  /** LAND-DECIDE-BUDGET-STARVE: verdict classes a main move never changes (train-manager agent.yaml `decide_main_independent`) —
   *  their PRs are not re-measured on a main move alone (src/land-graph/incremental-decide.ts). Absent = the old rule. */
  decideMainIndependent?: readonly string[];
  /** LAND-DECIDE-BUDGET-STARVATION: verdict classes a review / waiver never turns into a land (train-manager agent.yaml
   *  `decide_review_independent`) — their PRs are not re-measured when only the review-hold fingerprint moved. Absent = the old rule. */
  decideReviewIndependent?: readonly string[];
  /** The clock the tick budget reads (tests drive it) · absent = Date.now. */
  clock?(): number;
  /** LAND-DECIDE-HOT-PATH: the decideSteps clock (last-tick.json timings only · never the budget) · absent = performance.now ·
   *  null = no step timings (the deps go to the tick unwrapped). */
  decideStepClock?: (() => number) | null;
  /** LAND-RECEIPT-REHOME (👑 12-03 «사무실 호스트 공백 … 로직 고쳐 주세요»): a focused-unreadable head whose same-head receipts all sit on
   *  hosts the guardian ledger rules out gets ONE pregate-light desk job on an available host (src/land-graph/receipt-rehome.ts).
   *  Live (not dry) only · absent = the head waits as before. */
  rehome?: ReceiptRehome | null;
  /** LAND-REPAIR-CELL-AUTO (src/land-graph/repair-cell.ts · graphs/loop-agents/land-steward/repair-cell.yaml): refused PRs whose
   *  finisher path is exhausted → one hand-pullable LAND-REPAIR-<PR> cell on the current board. `add` runs in live mode only;
   *  plan / shadow report would-add. Absent / null = no repair cells (tests · sims). */
  repairCell?: RepairCellDeps | null;
  /** LAND-DECIDE-FANOUT: maps per-PR fact gathering onto GATE-DESK jobs (excluding fleet & HQ) while HQ tick does pure decide reduce + submit. */
  factsDesk?: FactsDesk | null;
  /** LAND-DECIDE-FANOUT: policy from graphs/policies/land-train.yaml `decide:`. */
  decidePolicy?: LandDecidePolicy | null;
  /** WIP1-RELEASE-MERGED-LAND-REPAIR: close open `LAND-REPAIR-N` cells in the same tick that sees PR `#N` merged. */
  repairReconcile?: (Pick<ReconcileMergedRepairCellsDeps, 'board' | 'markDone'> & {
    readonly prStatus?: ReconcileMergedRepairCellsDeps['prStatus'];
  }) | null;
}
/** One land-run job of the gate desk as the tick sees it (src/land-graph/land-desk.ts is the live adapter). */
export interface LandDeskJob {
  readonly key: string; readonly pr: number; readonly head: string;
  readonly status: 'queued' | 'running' | 'done' | 'failed' | 'lost' | 'cancelled';
  /** the land command's exit code (null = it never ran to the end: lost · failed · cancelled) and its output (receipt). */
  readonly rc: number | null; readonly text: string; readonly why?: string;
  /** the decision text · refusal context · retry flag the job was submitted with (params). */
  readonly decWhy: string; readonly ctx: string; readonly retry: boolean;
}
export interface LandDeskSubmit { readonly pr: PrInfo; readonly why: string; readonly ctx: string; readonly retry: boolean; readonly n: number; readonly lane?: Decision['lane']; readonly tscAttempt: number; readonly ratchetAttempt: number; readonly p0?: boolean }
export interface LandDesk {
  /** submit (idempotent by launchKey = pr · head · n · retry) → the job key · reused = an open job of that key already existed. */
  submit(s: LandDeskSubmit): { key: string; reused: boolean; terminal: boolean };
  /** this requester's land-run jobs not yet terminal (they hold a land slot and their files). */
  open(): ReadonlyArray<Pick<LandDeskJob, 'key' | 'pr' | 'head'>>;
  /** this requester's terminal land-run jobs not yet collected (marked collected — a second collector gets none). */
  collect(): LandDeskJob[];
  /** why the desk cannot take lands now (its dispatch pass stopped firing · its ledger unreadable) · null = up. Absent = always up. */
  health?(): string | null;
}
/** The op-phase cause a gate-desk outage raises (run doctor RECOVERY contract · kind land-run). */
export const DESK_OUTAGE_CAUSE = 'land-run:gate-desk-down';
export interface DeskOutagePolicy {
  /** backoff after the k-th failed try in a row = min(base × 2^(k−1), max) ticks (1 = the very next tick). */
  readonly backoffBaseTicks: number; readonly backoffMaxTicks: number;
  /** failed tries in a row that raise the incident (once per outage). */
  readonly incidentAfter: number;
  /** one incident row ⊕ OP card ⊕ RECOVERY request (kit/op-phase requestRecovery) → a result line. */
  raise(o: { cause: string; count: number; prs: readonly number[]; why: string }): string;
  /** the outage is over (the desk took a land again) → the op-phase resolved row. */
  resolve(cause: string, why: string): string;
}
/** A land the tick reserved but the desk refused — the reservation (ledger `landing` row) stays across ticks until it is submitted. */
export interface PendingLand { readonly pr: number; readonly head: string; readonly n: number; readonly why: string; readonly ctx: string; readonly lane?: Decision['lane']; readonly tscAttempt: number; readonly ratchetAttempt: number; fails: number }
/** <land-graph>/desk-outage.json — the desk outage book (tick counter · failed tries in a row · next try · open incident · pending). */
export interface DeskOutageState { tick: number; streak: number; nextTry: number; since: string | null; incident: string | null; lastWhy: string | null; pending: PendingLand[] }
const outagePath = (s: string) => join(landHome(s), 'desk-outage.json');
export function readDeskOutage(stateRoot: string): DeskOutageState {
  const empty: DeskOutageState = { tick: 0, streak: 0, nextTry: 0, since: null, incident: null, lastWhy: null, pending: [] };
  try { const j = JSON.parse(readFileSync(outagePath(stateRoot), 'utf8')) as Partial<DeskOutageState>; return { ...empty, ...j, pending: Array.isArray(j.pending) ? j.pending : [] }; } catch { return empty; }
}
function writeDeskOutage(stateRoot: string, s: DeskOutageState): void {
  mkdirSync(landHome(stateRoot), { recursive: true });
  const tmp = `${outagePath(stateRoot)}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(s)); renameSync(tmp, outagePath(stateRoot));
}
/** backoff ticks after the k-th failed try in a row (k ≥ 1). */
export const deskBackoffTicks = (p: Pick<DeskOutagePolicy, 'backoffBaseTicks' | 'backoffMaxTicks'>, k: number): number =>
  Math.max(1, Math.min(p.backoffMaxTicks, p.backoffBaseTicks * 2 ** Math.max(0, k - 1)));
/** Refusal classes that stay mail even under a terminal owner (policy: security-4 binds a human). */
export const POLICY_MAIL_CLASSES: RefusalClass[] = ['security-finding', 'review-required'];

export interface TickResult {
  mode: Mode; locked: boolean; decisions: Array<{ pr: number; head: string; action: Action; cls?: RefusalClass; why: string; next?: NextAction }>; landed: number[]; error?: string;
  /** GH-BUDGET-GOVERNOR ④: the open-PR read failed (GitHub cooldown · secondary limit · network) — a skipped tick, not an
   *  exception: `error` still names it (no KPI · no breach line · voice refuses to answer) and the next tick retries. */
  skipped?: 'gh-error';
  /** The open-PR list of this tick was stale or not whole. The tick went on with the PRs it got and concluded nothing about an absent one. */
  listIncomplete?: string;
  /** LAND-STEWARD-TICK-RECORD: set when writing fired.json or last-tick.json failed — never disguise record failure as healthy completion. */
  recordError?: string;
  landedReadActor?: string;
  landedReads?: Readonly<Record<string, number>>;
  /** «ready to land» count this tick: every gate passes for the head AND no gate refusal binds it (slot / overlap waits count). */
  ready?: number;
  /** LAND-CAPACITY-AUTOSCALE ①: ready heads that neither took a slot this tick nor run as a land job · their ready age (min). */
  backlog?: { count: number; ageP50Min: number | null; ageMaxMin: number | null };
  /** Heads every receipt gate passes but a sticky gate refusal (preflight · tsc · waiver …) blocks — counted apart from ready. */
  gateRefused?: number;
  /** INCIDENT-ONE-OWNER-CLOCK: this tick's case moves and the owner-action KPI (absent = no incident policy). */
  incidents?: IncidentTick;
  finisher?: FinishOutcome[];
  finisherDesk?: { submitted?: string; inFlight: number[]; collected: string[]; errors: string[] };
  /** LAND10-AUTOFIX-LANE KPI: autofix commits pushed in the last hour (finisher book). */
  autofixPerHour?: number;
  /** LAND-FINISHER-CONCURRENCY-KNOB ①: the finisher's two KPIs over land-finisher.yaml kpi.window_min (finisher-kpi.ts · null = no batch). */
  finisherKpi?: FinisherKpi;
  stale?: Array<{ pr: number; ageH: number; reason: string }>;
  reaped?: Array<{ pr: number; action: 'would-close' | 'closed' | 'close-failed'; why: string }>;
  /** PR-ZOMBIE-AGING: every aged open PR this tick and what the tick did about it (code never closes a PR). */
  aging?: AgingRow[];
  /** LAND-CELL-LINK per ready PR · `landed-no-cell` = no current-release cell matched. */
  cells?: Array<{ pr: number; cell: string | null; basis?: string; action: 'linked' | 'would-attach' | 'attached' | 'attach-failed' | 'landed-no-cell'; why?: string }>;
  /** LAND-TICK-CEILING: wall time of each tick phase (ms) — decide (resume · list · per-PR judgement) · land (the parallel lands) ·
   *  finisher · post (incidents · reap · aging) · and the longest of them (the status board's «가장 긴 단계»). */
  phases?: TickPhases;
  /** FEATURE-OVERLAP-AT-CLAIM ③: trailing PR numbers queued for immediate early smart-merge refresh this tick. */
  earlyIntegrated?: number[];
  /** LAND-ORDER-NO-PR-NUMBER ③: «이번 틱 순서 근거» — the top 3 of this tick's land order with each key value. */
  orderBasis?: string;
  /** LAND-STACK-BASE-WAIT: stacked PRs whose base PR closed without merging (close-candidate cards). */
  closeCandidates?: Array<{ pr: number; head: string; basePr: number; baseBranch: string; to: string[]; why: string }>;
  /** LAND-HOLD-NAMES-ITS-RELEASE: conditional hold evaluations this tick. */
  holdChecks?: HoldCheckResult[];
  /** LAND-DECIDE-INCREMENTAL: per-tick cache reuse vs re-evaluation counters. */
  incremental?: IncrementalDecideStats;
  /** LAND-DECIDE-BUDGET-STARVATION: the inline re-measures of this tick (why · same verdict or not) — last-tick.json `remeasured`. */
  remeasured?: DecideRemeasured;
  /** TRAIN-MANAGER v4: the desk this tick — collected results · submitted lands · jobs still in flight (they hold slots). */
  desk?: { collected: number; submitted: number; reused: number; inFlight: number; settled: Array<{ pr: number; outcome: 'landed' | 'refused' | 'retry' | 'lost' }>;
    /** TRAIN-DESK-NO-FALLBACK: the desk outage this tick — failed tries in a row · ticks to the next try · reservations held without a
     *  job · why the desk is down · the incident cause in force (null = none) · lands never run inside the tick (always 0). */
    outage?: { streak: number; nextTryInTicks: number; pending: number[]; down: string | null; incident: string | null; raised?: string; resolved?: string } };
  /** LAND-RECEIPT-REHOME: this tick's re-gates of stranded receipts (one row per focused-unreadable head) ⊕ the desk jobs that ended. */
  rehome?: { requested: number; outcomes: RehomeOutcome[]; done: RehomeJob[] };
  /** LAND-REPAIR-CELL-AUTO: this tick's repair cells (added · would-add · add-failed · skip with why) · error = policy / board unreadable. */
  repairCells?: RepairCellTick;
  /** WIP1-RELEASE-MERGED-LAND-REPAIR: `LAND-REPAIR-N` cells closed in this tick when `#N` is merged. */
  repairReconcile?: ReconcileMergedRepairCellsResult;
  /** TRAIN-MANAGER v4: wall-clock budget (agent.yaml tick_budget_sec) · lands deferred because it was spent. */
  /** limitSec = the submit limit (tick_budget_sec) · absent when unset (never 0). */
  budget?: { limitSec?: number; usedSec: number; deferredLands: number; decideLimitSec?: number; deferredDecides?: number; /** PRs no tick had time for twice in a row (DECIDE-LOOKS-AT-EVERY-PR: 0 is the aim) */ notSeenTwice?: number[] };
  /** LAND-DECIDE-SLOW-OBS: the slowest PR decisions of this tick (wall ms) — where the decide phase spends its budget. */
  decideSlow?: Array<{ pr: number; ms: number; why: string }>;
  /** LAND-DECIDE-HOT-PATH: the decide phase by step — named segments ⊕ per-reader ms/calls (src/land-graph/decide-steps.ts). */
  decideSteps?: DecideSteps;
  /** LAND-DECIDE-FANOUT: distribute / collect / reduce counts when factsDesk fanout is enabled. */
  factsDesk?: FactsFanoutSummary;
}
/** not-policy: observation width (how many slowest decisions last-tick.json shows). */
const DECIDE_SLOW_TOP = 8;
export interface TickPhases { decideMs: number; landMs: number; finisherMs: number; postMs: number; totalMs: number; longest: 'decide' | 'land' | 'finisher' | 'post';
  /** LAND-TICK-FINISHER-BUDGET: the merged-repair-cell reconcile inside the finisher phase · prNow reads it paid. */
  retargetMs?: number; retargetCalls?: number; earlyIntegrateMs?: number; earlyIntegrateCalls?: number;
  finisherPassMs?: number; finisherPassCalls?: number; repairCellMs?: number; repairCellCalls?: number;
  reconcileMs?: number; reconcileCalls?: number; reconcileReads?: number; signalMs?: number; signalCalls?: number }
/** The longest phase of a tick (ties → the earlier phase). */
export function longestPhase(p: Omit<TickPhases, 'longest' | 'totalMs'>): TickPhases['longest'] {
  const all: Array<[TickPhases['longest'], number]> = [['decide', p.decideMs], ['land', p.landMs], ['finisher', p.finisherMs], ['post', p.postMs]];
  return all.reduce((a, b) => (b[1] > a[1] ? b : a))[0];
}

/** One aged PR in a tick: drafted / would-draft (non-live) / draft-failed / deferred (per-tick cap) · proposed / would-propose / proposed-before. */
export interface AgingRow {
  pr: number; head: string; stage: AgingStage; ageDays: number; basis: HeadAtSource; conflict: string | null;
  action: 'drafted' | 'would-draft' | 'draft-failed' | 'deferred' | 'proposed' | 'would-propose' | 'proposed-before'; why: string; to?: string[];
}

const STALL_MIN = 30;
const TRANSIENT: RefusalClass[] = ['head-moved', 'gh-error', 'main-moved-overlap', 'held', 'land-error', 'tsc-timeout', 'ratchet-unmeasured', 'base-not-main', 'waits-on-base'];
const tscTries = (rows: readonly LedgerRow[], pr: number, head: string) => rows.filter(x => x.pr === pr && x.head === head && x.event === 'refused' && x.cls === 'tsc-timeout').length;
/** Ratchet-preflight «unmeasured» refusals of this head (the new class and the legacy `ratchet-preflight` rows of «STOP preflight rc=2»). */
const ratchetUnmeasuredRows = (rows: readonly LedgerRow[], pr: number, head: string, policy = ratchetUnmeasuredPolicy()) => rows.filter(x => x.pr === pr && x.head === head && x.event === 'refused'
  && (x.cls === 'ratchet-unmeasured' || legacyRatchetUnmeasured(x.cls, x.why) || ratchetTimeoutRow(x.cls, x.why, policy.timeoutMs)));
/** AUTOPSY-LAND-RATCHET-PREFLIGHT: ratchet refusals of this head that failed only by test timeout (see ratchetTimeoutRow). */
const ratchetTimeoutRows = (rows: readonly LedgerRow[], pr: number, head: string, policy = ratchetUnmeasuredPolicy()) => rows.filter(x => x.pr === pr && x.head === head
  && x.event === 'refused' && ratchetTimeoutRow(x.cls, x.why, policy.timeoutMs));
/** A timeout-only ratchet refusal stays unmeasured (retry · backoff) until the head has `timeout_tries` of them; then it binds. */
const ratchetTimeoutUnmeasured = (rows: readonly LedgerRow[], x: LedgerRow, policy = ratchetUnmeasuredPolicy()): boolean =>
  ratchetTimeoutRow(x.cls, x.why, policy.timeoutMs) && ratchetTimeoutRows(rows, x.pr, x.head, policy).length < policy.timeoutTries;

/**
 * RATCHET-UNMEASURED (12-02 · 108 refusals of 80 heads in 24 h: the guardian's lane opened gcp3 and the ratchet preflight
 * refused it as host-not-allowed → «STOP preflight rc=2» stuck to each head as a `ratchet-preflight` author refusal). An
 * unmeasured preflight never binds: the first `retries` tries run on the next ticks (the lane spreads them over its
 * hosts), after that the head waits backoff_min between tries (land-steward policies.yaml `ratchet_unmeasured:`). Returns the wait
 * reason or null (land now).
 */
export function ratchetUnmeasuredWait(rows: readonly LedgerRow[], pr: number, head: string, nowMs: number, policy = ratchetUnmeasuredPolicy()): string | null {
  const tries = ratchetUnmeasuredRows(rows, pr, head, policy);
  if (tries.length < policy.retries) return null;
  const last = Date.parse(tries[tries.length - 1]!.at);
  const left = policy.backoffMin * 60_000 - (nowMs - last);
  return Number.isFinite(last) && left > 0 ? `ratchet preflight unmeasured ${tries.length}× (not a ratchet failure) · retry in ${Math.ceil(left / 60_000)} min` : null;
}

/**
 * LAND10-RESTICKY-REFUSAL (11-27 #40516: refused stale-base-revert, the body then gained its «의도된 삭제» lines, and the
 * refusal stuck until a new head). A gate refusal sticks to (PR, head, context): the hash of what the land rule reads besides
 * the head — PR body (declared removals · waiver lines), labels, the receipt dir and the baseline-diff receipt. A changed
 * context re-judges the same head next tick. A HOLD set or cleared after the refusal (a `hold` decision row) re-judges too.
 * Rows written before this field (no ctx) keep sticking — no mass re-run of old refusals on deploy. Each distinct context
 * re-judges at most once: a refusal row of ANY earlier matching context binds (a receipt choice flipping between hosts settles).
 */
export function refusalContext(pr: Pick<PrInfo, 'body' | 'labels'>, receipt: Pick<Receipt, 'dir'> | null, baselineDiff?: Pick<BaselineDiff, 'receipt'> | null): string {
  const body = (pr.body ?? '').replace(/\r\n/g, '\n').trim();
  const labels = [...(pr.labels ?? [])].sort();
  return createHash('sha256').update(JSON.stringify([body, labels, receipt?.dir ?? null, baselineDiff?.receipt ?? null])).digest('hex').slice(0, 16);
}

/** The refusal that still binds this head: non-transient, same context (or a legacy row without one), no HOLD change since. */
export function stickyRefusal(rows: readonly LedgerRow[], pr: number, head: string, ctx: string, gateFixes: readonly GateFix[] = []): { binding?: LedgerRow; rejudged?: LedgerRow; gateFix?: string } {
  const refusals = rows.filter(x => x.pr === pr && x.head === head && x.event === 'refused' && x.cls
    && !legacyGuardError(x.cls, x.why) && !legacyWaiverMisclassification(x.cls, x.why) && !legacyIsolationUnmeasured(x.cls, x.why) && !legacyRatchetUnmeasured(x.cls, x.why)
    && !ratchetTimeoutUnmeasured(rows, x)
    && (!TRANSIENT.includes(x.cls) || (x.cls === 'tsc-timeout' && tscTries(rows, pr, head) >= TSC_LAND_RETRIES)));
  const holdAfter = (r: LedgerRow) => rows.some(x => x.pr === pr && x.head === head && x.event === 'decision' && x.action === 'hold' && x.at > r.at);
  // GATE-FIX-RECHECKS-REFUSED: a ratchet refusal whose gate got a fix on main after it re-judges once (see gateFixAfter).
  let gateFix: string | undefined;
  const fixedAfter = (r: LedgerRow) => { const f = gateFixAfter(r, gateFixes); if (f) gateFix ??= f; return !!f; };
  const binds = (r: LedgerRow) => (r.ctx === undefined || r.ctx === ctx) && !holdAfter(r) && !fixedAfter(r);
  const binding = refusals.filter(binds).pop();
  if (binding) return { binding };
  // LAND-REFUSAL-SELF-HEAL ③: an own-diff revert refused on another head with this same context binds here too — a main
  // merge (refresh) never changes the PR's own change, so the new head would only take the land slot to be refused again.
  const own = ownRevertAcrossHeads(rows, pr, head, ctx);
  if (own && !holdAfter(own)) return { binding: own };
  return { ...(refusals.length ? { rejudged: refusals[refusals.length - 1] } : {}), ...(gateFix ? { gateFix } : {}) };
}

/** SECURITY-PRE-LAND-GATE-REMOVE: the check hit a land row carries when its review FAIL counted no security findings (unknown). */
export const UNKNOWN_REVIEW_FAIL_HIT = 'unknown:review-fail';
/** GOAL-CONTRACT-AT-REGISTRATION: the hit of a landed PR whose bound cell contract has security4 `unknown` (scored at `unknown` weight). */
export const CONTRACT_UNKNOWN_HIT = 'unknown:contract-security4';

/** SECURITY-PRE-LAND-GATE-REMOVE: security-4 path class (security4-paths.yaml `cls`) → the goal contract's security4 field. */
const SECURITY4_CONTRACT_CLASS: Readonly<Record<string, 'secret' | 'authz' | 'exec-approval' | 'data-loss'>> = {
  auth: 'authz', secret: 'secret', 'remote-exec': 'exec-approval', destroy: 'data-loss',
};

/** Plan review requests and readbacks for the live heads that landed with a skip receipt. */
export interface PostLandPlan {
  queue: Array<{ pr: number; head: string; why?: string }>;
  pending: number;
  verdicts: Array<{ pr: number; head: string } & (
    { kind: 'security-fu'; score: number; classes: string[] } | { kind: 'core-fu'; findings: string[] } | { kind: 'clear' | 'overdue'; detail: string }
  )>;
}
function postLandCoreFindings(review: TerraReview | null): string[] {
  return review && !review.securityFindings.some(Boolean)
    ? [...new Set((review.mustFix ?? []).map(text => text.trim()).filter(Boolean))]
    : [];
}

export function planPostLandReviews(rows: readonly LedgerRow[], o: {
  receiptLine: string;
  terra?: (pr: number, head: string) => TerraReview | null;
  nowMs: number;
  readbackMaxH: number | null;
  scoring?: Pick<ReturnType<typeof loadSecurityFuPolicy>, 'weights' | 'threshold'>;
}): PostLandPlan {
  const plan: PostLandPlan = { queue: [], pending: 0, verdicts: [] };
  if (!o.receiptLine) return plan;
  const key = (pr: number, head: string) => `${pr}@${head}`;
  const queued = new Map<string, LedgerRow>();
  const closed = new Set<string>();
  const overdueCarded = new Set<string>();
  for (const r of rows) {
    if (r.event === 'post-land-review' && (r.why ?? '').startsWith('queued ') && !(r.why ?? '').startsWith('queued none ')) queued.set(key(r.pr, r.head), r);
    if (r.event === 'post-land-reviewed') (r.why ?? '').startsWith('overdue') ? overdueCarded.add(key(r.pr, r.head)) : closed.add(key(r.pr, r.head));
  }
  const seen = new Set<string>();
  for (const r of rows) {
    if ((r.event !== 'landed' && r.event !== 'post-land-review-recovered') || r.mode !== 'live' || !skippedReview(r.why, o.receiptLine)) continue;
    const k = key(r.pr, r.head);
    if (seen.has(k) || queued.has(k) || closed.has(k)) continue;
    seen.add(k); plan.queue.push({ pr: r.pr, head: r.head, ...(r.why ? { why: r.why } : {}) });
  }
  for (const [k, q] of queued) {
    if (closed.has(k)) continue;
    plan.pending++;
    let t: TerraReview | null = null;
    try { t = o.terra ? o.terra(q.pr, q.head) : null; } catch { t = null; }
    if (t) {
      const scoring = o.scoring ?? DEFAULT_SECURITY_FU_POLICY;
      const score = scorePostLandReview(t, scoring.weights);
      const findings = postLandCoreFindings(t);
      plan.verdicts.push(findings.length ? { pr: q.pr, head: q.head, kind: 'core-fu', findings }
        : score > 0 && score >= scoring.threshold
        ? { pr: q.pr, head: q.head, kind: 'security-fu', score, classes: securityClassesOf(t.securityFindings) }
        : { pr: q.pr, head: q.head, kind: 'clear', detail: `verdict ${t.verdict.toLowerCase()} · score ${score}` });
      continue;
    }
    const age = o.nowMs - Date.parse(q.at);
    if (o.readbackMaxH !== null && Number.isFinite(age) && age >= o.readbackMaxH * 3_600_000 && !overdueCarded.has(k)) {
      plan.verdicts.push({ pr: q.pr, head: q.head, kind: 'overdue', detail: `no review on file ${Math.round(age / 3_600_000)} h after the queue (readback ${o.readbackMaxH} h)` });
    }
  }
  return plan;
}

export function postLandSecurityStatus(stateRoot: string, receiptLine: string): string {
  const plan = planPostLandReviews(readLedgerIndex(stateRoot).rows(false), { receiptLine, nowMs: 0, readbackMaxH: null });
  const queue = readSecurityFuQueue(stateRoot);
  return `사후 보안 리뷰 대기 ${plan.pending + plan.queue.length} · 보안 FU 대기 ${queue.length} · 최고 점수 ${queue[0]?.score ?? 0} · ${mainSecurityStatus(stateRoot)}`;
}

function lastFor(rows: LedgerRow[], pr: number, head: string, event: LedgerRow['event']): LedgerRow | undefined {
  for (let i = rows.length - 1; i >= 0; i--) if (rows[i]!.pr === pr && rows[i]!.head === head && rows[i]!.event === event) return rows[i];
  return undefined;
}

/** The row that says the last tick had no time for this head · undefined = it was looked at. Rows written before 12-23 say it as a decision. */
export function notSeenRow(rows: LedgerRow[], pr: number, head: string): LedgerRow | undefined {
  for (let i = rows.length - 1; i >= 0; i--) {
    const r = rows[i]!;
    if (r.pr === pr && r.head === head && (r.event === 'decision' || r.event === 'not-seen')) return (r.why ?? '').startsWith(NOT_SEEN_PREFIX) ? r : undefined;
  }
  return undefined;
}

/** Emergency incident freeze veto on land unless the PR resolves one of the incident's designated repair cells. */
function incidentFreezeVeto(d: Pick<LandDeps, 'org' | 'judHold'> & Partial<Pick<LandDeps, 'stateRoot' | 'cellLink'>>, pr: PrInfo): string | null {
  if (d.stateRoot === undefined) return null;
  const repairCell = (() => {
    try { return d.cellLink?.(pr)?.id; }
    catch { return undefined; }
  })();
  const freeze = checkIncidentFreeze(d.stateRoot, 'land', repairCell ? { emergencyRepairCell: repairCell } : {});
  if (!freeze.frozen) return null;
  return `incident freeze (${freeze.incidentId ?? 'active'} · commander ${freeze.commander ?? 'OP'}) — emergency repair cells only`;
}

/** The JUD veto on a PR: a holds.json mark by the veto owner, a JUD HOLD verdict, or an active incident land freeze. */
export function vetoFor(d: Pick<LandDeps, 'org' | 'judHold'> & Partial<Pick<LandDeps, 'stateRoot' | 'cellLink' | 'nameGuard'>>, holds: Record<string, { reason: string; by: string }>, pr: PrInfo): string | null {
  const capsule = capsuleRefusal(d.stateRoot, pr);
  if (capsule) return capsule;
  const own = holdVerdict(holds[String(pr.number)], d.org).block;
  if (own) return own;
  const unreadable = holdsUnreadable(holds);
  // A-SUCCESSOR-KEEPS-THE-HOLD: what continues or replaces a held one keeps that hold, also when the held one was closed for it
  const inherited = d.stateRoot === undefined ? null : inheritedHold(d.stateRoot, pr, holds, h => !!holdVerdict(h, d.org).block, unreadable);
  if (inherited) return inherited;
  if (unreadable) {
    const hits = holdsSensitiveHits(pr.files ?? []);
    if (hits.length) return `land holds unreadable — a security · money · delete · customer PR waits until they read again (${hits[0]})`;
  }
  // CUSTOMER-NAME-SCRUB: a car whose squash message · title · added lines name a customer waits (kit/customer-name-guard)
  const named = (() => { try { return d.nameGuard?.(pr) ?? null; } catch { return null; } })();
  if (named) return named;
  const incident = incidentFreezeVeto(d, pr);
  if (incident) return incident;
  const jud = (() => { try { return d.judHold?.(pr.number, pr.head) ?? null; } catch { return null; } })();
  return jud ? holdVerdict(jud, d.org).block : null;
}

// LAND-SINGLE-RESPECTS-HOLDS (0.4.16 P0 · 12-15 22:25 KST): the single-PR lane decided land for #46701 @e9875568 on a same-head
// receipt alone and merged it 22:33 — that head carried a supervisor's queue drop («델타 전 착지 금지», 13:16Z) and a FAIL with core 3
// on its earlier head with no delta verdict; the train's green-intake skipped the same PR as draft · dropped. The single lane read
// draft and the review admission but never the drops ledger, and a land decision reused from the decide cache read nothing again.
// A: ONE gate in front of every land decision the tick acts on (fresh · fanout · reused cache entry) and again before the merge: the
//    holds the train reads — GitHub draft · the queue drop of THIS head · a review FAIL with open core on this head (the shared
//    admission, review-hold.ts) — the reason names which hold matched. A drop of an older head never binds a new head (queue-drop.ts
//    droppedHeadOf); undraft / a new head / a clearing review release it on the next tick.
// 세 얼굴: 관측 = the decision row's why «held: <draft|queue drop …|review …>» · 판단 근거 = the PR's draft flag ⊕ the drops ledger row ⊕ the
//          review admission · 수복과 인계 = the hold's owner releases it (ready · new head · clearing review) — the lane re-decides next tick.
export function singleLaneHoldOf(pr: Pick<PrInfo, 'number' | 'head' | 'draft'>, src: { readonly drop?: QueueDrop | null; readonly review?: ReviewAdmission | null }): Decision | null {
  // a visible `hold` decision row with no refusal class: no card, no seat case, no sticky refusal (the hold's owner set it and releases
  // it) — a skip would leave no row
  if (pr.draft) return { action: 'hold', why: 'held: draft (GitHub) — the train skips it too · ready the PR to release' };
  const drop = src.drop;
  if (drop && drop.pr === pr.number && droppedHeadOf(new Map([[pr.number, drop]]), pr.number, pr.head)) {
    return { action: 'hold', why: `held: queue drop of this head ${drop.head.slice(0, 12)} by ${drop.by || '?'} at ${drop.at || '?'}: ${drop.why}`.slice(0, 220) + ' — the train skips this PR@head too · a new head releases it' };
  }
  const rh = src.review;
  if (rh && !rh.admit && rh.cls === 'review-fail') return { action: 'refuse', cls: 'review-must-fix', why: `held: ${rh.why}`.slice(0, 240) };
  // a reused land decision whose head now waits for a review (e.g. «core fix awaiting delta verdict») waits like decide() would
  if (rh && !rh.admit && rh.cls === 'review-required') return { action: 'wait', cls: 'review-required', why: rh.why };
  return null;
}

/** The PR's last queue drop through the dep — an unreadable drops ledger reads as none (the green-intake's own rule: it records the
 *  unreadable sweep and reads no drops). */
export function queueDropOf(d: Pick<LandDeps, 'queueDrop'>, pr: number): QueueDrop | null {
  try { return d.queueDrop?.(pr) ?? null; } catch { return null; }
}

/** The land graph's last real fire (lock held) — `{at, progressAt, pid, mode, phase}` · `progressAt` = the rail canary's land-tick-age source. */
export const landFiredPath = (stateRoot: string): string => join(landHome(stateRoot), 'fired.json');

function readPrevValidFiredAt(stateRoot: string): string | null {
  try {
    const raw = JSON.parse(readFileSync(landFiredPath(stateRoot), 'utf8')) as { at?: unknown; lastValidAt?: unknown; phase?: unknown };
    if (typeof raw.lastValidAt === 'string' && Number.isFinite(Date.parse(raw.lastValidAt))) return raw.lastValidAt;
    if (typeof raw.at === 'string' && Number.isFinite(Date.parse(raw.at)) && raw.phase !== 'failed' && raw.phase !== 'skipped' && raw.phase !== 'record-failed') return raw.at;
  } catch { /* absent or unreadable */ }
  return null;
}

/**
 * LAND-TICK-PROGRESS (12-01 21:1x–12-02 00:1x 실측: rail-canary rolled back 6 new builds in a row for «land-tick-age 회귀» — every
 * one a healthy tick: land ticks run 30–34 min (decide 10 · land 17 · finisher 6) while `at` = the tick's START, so any tick still
 * in flight at minute 26 read as a stall). `progressAt` = the last time the tick made progress (a decision · a ledger row · a land
 * job start/end · a phase boundary) — a tick that keeps working stays fresh; a hung await or a trigger that stops firing still ages.
 * Without an explicit value it is `at` (skipped/failed/record-failed restore it to the last valid fire, so they never mask a stall).
 * Throttle = one write per wall-clock minute (the canary reads whole minutes) — no tunable number.
 */

function writeFiredStamp(stateRoot: string, payload: Record<string, unknown>): string | undefined {
  try {
    mkdirSync(landHome(stateRoot), { recursive: true });
    const progressAt = typeof payload.progressAt === 'string' ? payload.progressAt : typeof payload.at === 'string' ? payload.at : undefined;
    writeFileSync(landFiredPath(stateRoot), JSON.stringify({ ...payload, ...(progressAt ? { progressAt } : {}) }));
    return undefined;
  } catch (e) {
    return `fired-write-failed: ${e instanceof Error ? e.message : String(e)}`;
  }
}

const LAST_LIST_MAX_AGE_SEC = 900; // not-policy: the train reads the same list at the same age (train/live.ts LIST_MAX_AGE_SEC)
const REVIEWED_FIRST_READ_MS = 10_000; // not-policy: a guard, fourteen times what the reads take
/** Who is told that the land graph does not get round: who leads and who keeps the landing. */
export const PUT_OFF_TO = ['DIRECTOR', 'OP'] as const;
const PUT_OFF_TIMES = 5; // not-policy: DIRECTOR 12-25 15:45, «put off more than five times as many as it looked at, two rounds in a row»

/** PUT-OFF-TELLS: the text to send when two ticks in a row put off more than five times what they looked at; once until a tick gets round again. */
export function putOffNotice(stateRoot: string, t: { at: string; seen: number; putOff: number; clear: number }): string | null {
  const file = join(landHome(stateRoot), 'put-off.json');
  let was: { n?: number; told?: string } = {};
  try { was = JSON.parse(readFileSync(file, 'utf8')) as typeof was; } catch { /* the first tick */ }
  const over = t.putOff > PUT_OFF_TIMES * Math.max(1, t.seen), n = over ? (Number(was.n) || 0) + 1 : 0, tell = n >= 2 && !was.told;
  mkdirSync(landHome(stateRoot), { recursive: true });
  writeFileSync(file, JSON.stringify({ ...t, n, ...(tell ? { told: t.at } : over && was.told ? { told: was.told } : {}) }));
  return tell ? `[land-graph] 판정이 두 바퀴 이어서 밀렸습니다: 새로 본 것 ${t.seen}건, 미룬 것 ${t.putOff}건(그 가운데 리뷰에 고칠 것이 없는 것 ${t.clear}건). 단계별 시간은 land-graph/last-tick.json 의 phases 에 있습니다. 풀릴 때까지 다시 알리지 않습니다.` : null;
}

export async function tickLand(d0: LandDeps): Promise<TickResult> {
  // LAND-DECIDE-HOT-PATH: the decide phase's step clock (named segments ⊕ per-reader ms) — timing only, every value is the reader's own.
  // Its own monotonic clock, never `d.clock` (the budget clock): a read of the step clock must not move the decide budget (#46580 r1).
  const stepClock = d0.decideStepClock === null ? null : (d0.decideStepClock ?? (() => performance.now()));
  const steps = stepClock ? createDecideStepClock(stepClock) : NO_DECIDE_STEPS;
  const d = stepClock ? timedDecideDeps(d0, steps, stepClock) : d0;
  const now = d.now(); const at = now.toISOString();
  // TEMP-HQ-SECURITY-ADVISORY: one read of the switch per tick. SECURITY-PRE-LAND-GATE-REMOVE (👑 12-07 · 12-13): a throwing reader is
  // the standing post-land rule (it was «blocking» — a reader fault put every security-4 PR back before a pre-land review).
  const secRev: SecurityReviewState | null = d.securityReview ? (() => {
    try { return d.securityReview!(now); } catch (e) {
      return { advisory: true, why: `security-review post-land (standing · reader failed: ${String(e).slice(0, 80)})`, receiptLine: DEFAULT_SECURITY_RECEIPT_LINE };
    }
  })() : null;
  const wallClock = d.clock ?? Date.now;
  const startedAt = wallClock(); // LAND-TICK-CEILING phase clock (wall time, or injectable test clock)
  const budgetMs = typeof d.tickBudgetSec === 'number' && d.tickBudgetSec > 0 ? d.tickBudgetSec * 1000 : null;
  const budgetClock = wallClock; const budgetStart = startedAt;
  const overBudget = (): boolean => budgetMs !== null && budgetClock() - budgetStart >= budgetMs;
  const release = d.dry ? () => {} : acquireLock(d.stateRoot);
  const out: TickResult = { mode: d.mode, locked: false, decisions: [], landed: [] };
  if (!release) return { ...out, locked: true };
  // LAND-STEWARD-TICK-RECORD (TRAIN-MANAGER-ABSORBS-LAND-STEWARD): the land graph's real fire time — stamped the moment this tick holds
  // the lock, whichever door fired it (land-graph trigger · `eln land graph tick` actuators). The rail canary's land-tick-age reads
  // this, not a report written at the END of a tick that can run tens of minutes (11-30 20:17 rail rollback was that false «stall»).
  // Skipped/failed/record-failed ticks restore `at` to `prevValidFiredAt` so repeated skips or failures never mask a real stall.
  const prevValidFiredAt = !d.dry && !d.synthetic ? readPrevValidFiredAt(d.stateRoot) : null;
  const noteRecordErr = (err: string | undefined) => {
    if (!err) return;
    out.recordError = out.recordError ? `${out.recordError}; ${err}` : err;
  };
  if (!d.dry && !d.synthetic) {
    noteRecordErr(writeFiredStamp(d.stateRoot, {
      at, startedAt: at, phase: 'in-flight', pid: process.pid, mode: d.mode,
      ...(prevValidFiredAt ? { lastValidAt: prevValidFiredAt } : {}),
    }));
  }
  // ALLOC-SIGNAL-GAP-CARRY: while a long land tick holds the lock (15–30+ min), emit a carried signal row every
  // stageCarryIntervalMs (5 min from stage-slots.yaml signal_period_min) so signal age never crosses signal_max_age_min.
  let carryStopped = false;
  let carryTimer: ReturnType<typeof setTimeout> | null = null;
  if (!d.dry && !d.synthetic && d.stageCarrySignal && d.stageCarryIntervalMs && d.stageCarryIntervalMs > 0) {
    const intervalMs = d.stageCarryIntervalMs;
    const scheduleCarry = () => {
      if (carryStopped) return;
      carryTimer = setTimeout(() => {
        if (carryStopped) return;
        try { d.stageCarrySignal!(d.now(), 'land tick in progress'); } catch { /* fail-open */ }
        scheduleCarry();
      }, intervalMs);
      carryTimer.unref?.();
    };
    scheduleCarry();
  }
  // LAND-TICK-PROGRESS: throttled in-flight progress stamp (fail-open — a beat that cannot write never fails the tick).
  let lastBeatMinute = at.slice(0, 16);
  const beat = () => {
    if (d.dry || d.synthetic) return;
    const t = d.now();
    const minute = t.toISOString().slice(0, 16);
    if (minute === lastBeatMinute) return;
    lastBeatMinute = minute;
    writeFiredStamp(d.stateRoot, {
      at, startedAt: at, phase: 'in-flight', pid: process.pid, mode: d.mode, progressAt: t.toISOString(),
      ...(prevValidFiredAt ? { lastValidAt: prevValidFiredAt } : {}),
    });
  };
  try {
    if (d.beginLandedReads) out.landedReadActor = d.beginLandedReads();
    // Synthetic rows never count as real lands / cards for real PRs.
    const rows = d.ledgerRows?.(d.stateRoot, !!d.synthetic) ?? readLedgerIndex(d.stateRoot).rows(!!d.synthetic);
    const firstNewRow = rows.length; // STAGE-SLOTS: the rows this tick writes are the land signal's refusals
    // LAND-DECIDE-HOLD-CHANGED-COST (12-09 21:3x 실측: ledger 47,874 rows · 13.9 MB · every per-PR check — lastFor · stickyRefusal ·
    // in-flight · card dedupe · ratchet/tsc tries — scanned all of them, ~15 full scans per PR × 570 PRs ⊕ the resume pass's 3 × 3,195
    // landing rows): one index by PR, built once and kept in step by `row()`. Every per-PR reader below reads only its PR's rows (same
    // order · same rows — the helpers already filter on pr), so a decision is unchanged and the cost is the PR's own history.
    const byPr = new Map<number, LedgerRow[]>();
    const indexRow = (r: LedgerRow): void => { const l = byPr.get(r.pr); if (l) l.push(r); else byPr.set(r.pr, [r]); };
    for (const r of rows) indexRow(r);
    const NO_ROWS: LedgerRow[] = [];
    const rowsOf = (pr: number): LedgerRow[] => byPr.get(pr) ?? NO_ROWS;
    steps.mark('ledger');
    // LAND-TICK-INFLIGHT-SERIAL-HOLD (#43850 review round 2): with a decide budget a tick may run 180 s + one item (≤ 322 s) — rows
    // stamped with the tick's start time made the ledger decision-row gap = the tick period (> 5 min). Under the budget every row
    // carries the time it is written (tick start + the tick clock's elapsed time), so rows flow while the decide pass runs.
    const stampClock = d.clock ?? Date.now; const stampStart = stampClock();
    const stampLive = !d.dry && typeof d.decideBudgetSec === 'number' && d.decideBudgetSec > 0;
    const stampAt = (): string => stampLive ? new Date(now.getTime() + Math.max(0, stampClock() - stampStart)).toISOString() : at;
    const row = (r0: Omit<LedgerRow, 'at' | 'mode'>) => {
      const at = stampAt();
      // LAND-NO-SPIN (e): every refusal names who acts next; one that cannot is a defect row of its own.
      const r = r0.event === 'refused' && !r0.next ? withRefusalNext(r0, landRefusalRecipient(d.org), authors.get(r0.pr)) : r0;
      if (r.event === 'refused' && !r.next && !rowsOf(r.pr).some(x => x.event === 'nospin.refusal-no-next' && x.pr === r.pr && x.head === r.head && x.cls === r.cls)) {
        const defect: LedgerRow = { at, mode: d.mode, pr: r.pr, head: r.head, event: 'nospin.refusal-no-next', ...(r.cls ? { cls: r.cls } : {}), why: (r.why ?? '').slice(0, 200), ...(d.synthetic ? { synthetic: true } : {}) };
        if (!d.dry) appendLedger(d.stateRoot, defect);
        rows.push(defect); indexRow(defect);
      }
      const full: LedgerRow = { at, mode: d.mode, ...r, ...(d.synthetic ? { synthetic: true } : {}) };
      if (!d.dry) appendLedger(d.stateRoot, full);
      rows.push(full); indexRow(full);
      beat();
    };
    const owner = landRefusalRecipient(d.org);
    // «세 평면»: under a terminal owner the landing owner / OP get no land mail (policy exceptions aside).
    // The PR author always keeps its own card (even when the author IS TC/OP); only the landing-owner / OP copies go.
    const authors = new Map<number, string>();
    const prsByNo = new Map<number, PrInfo>();
    // LAND-REHOME-NO-REGATE-GREEN (OP 12-15 03:3x: RED 51 % of the last hour's pregates · most on old decide-parked PRs the supply fed —
    // a real RED against today's main nobody fixes): the receipt supply asks a pregate only for a head that moved within
    // pr-aging.yaml supply.fresh_head_max_days (the same «fresh» the throughput supply counts · unknown age = fresh · no policy = all).
    // A positively mergeable old head is also eligible for the normal receipt-supply path below.
    // One batched head-time read (kit/pr-aging headCommitTimes) for every PR of the tick on the first supply candidate — never one git per PR.
    let supplyTimes: ReadonlyMap<string, number> | null = null;
    const freshForSupply = (pr: PrInfo): boolean => {
      if (!d.prAging) return true;
      if (supplyTimes === null) { try { supplyTimes = d.headTimes ? d.headTimes([...new Set([...prsByNo.values()].map((p) => p.head).concat(pr.head))]) : new Map(); } catch { supplyTimes = new Map(); } }
      return isFreshPr({ draft: pr.draft, headAt: headAtOf(supplyTimes.get(pr.head), pr.updatedAt) }, d.prAging, now.getTime());
    };
    const mailable = (to: string[], cls?: RefusalClass, author?: string) => (!d.terminalOwner || (cls && POLICY_MAIL_CLASSES.includes(cls)) ? to
      : to.filter(t => t === author || (t !== owner && t !== 'OP')));
    const sendCard = (pr: number, head: string, c: Card, key: RefusalClass, redFrom?: string) => {
      // One card per (PR, head, class): no flood on every tick.
      if (rowsOf(pr).some(x => x.event === 'card' && x.pr === pr && ((x.head === head && x.cls === key)
        || (redFrom && (x.head === redFrom || x.from_head === redFrom)
          && (x.cls === 'pregate-red' || x.cls === 'baseline-failing-focused'))))) return;
      // OP-ELAN T3 (12-09): a card that would reach nobody (no case mail, every recipient filtered) goes to the landing owner instead —
      // a card with no recipient is refused (12-09 HQ ledger: 13 such cards · held · land-error).
      const toRaw = mailable(c.to, key, authors.get(pr));
      const to = toRaw.length ? toRaw : [d.terminalOwner ?? owner];
      // INCIDENT-ONE-OWNER-CLOCK: the case mail (named owner · clock) replaces the card mail — the row still records the card.
      // LAND-STACK-BASE-WAIT: waits-on-base close-candidate cards are informational close candidates, never refusal incidents.
      // LAND-NO-SPIN (d): review-required is the review loop's work — an informational card to the landing owner, never a seat case.
      const incidentPr = ip && !d.cardSeat && key !== 'waits-on-base' && key !== 'review-required' ? prsByNo.get(pr) : undefined;
      let incidentSeat: string | undefined;
      if (incidentPr && incidentPr.head !== head) return; // stale head has no incident to notify
      if (incidentPr) {
        incidentSeat = addRefusal(incidentPr, key, c.body.replace(/^\[[^\]]*\]\s*#\d+\s*«[^»]*»\s*@\w+\s*—\s*/u, ''));
        blocked.add(pr);
      }
      if (!d.dry && !incidentPr && (d.mode === 'live' || d.cardSeat)) for (const t of to) d.post(t, d.mode === 'shadow' ? `[shadow] ${c.body}` : c.body);
      row({ pr, head, event: 'card', cls: key, ...(redFrom ? { from_head: redFrom } : {}), to: incidentSeat ? [incidentSeat] : to, body: c.body, ...(incidentSeat ? { why: `incident mail (case pr-${pr}-${key})` } : d.terminalOwner && to.length < c.to.length ? { why: `terminal owner ${d.terminalOwner} keeps ${c.to.filter(t => !to.includes(t)).join(',')}` } : {}) });
    };
    const notice = (p: PrInfo, why: string) => {
      if (!d.terminalOwner) d.post(d.cardSeat ?? landRefusalRecipient(d.org), `[land-graph 착지 후통보] #${p.number} «${p.title}» @${p.head.slice(0, 12)} MERGED · ${why}`);
      d.record(`${at.slice(11, 16)} · #${p.number} «${p.title.slice(0, 60)}» · ${p.head.slice(0, 12)} · rc=0 · MERGED · land-graph · ${why}`);
      row({ pr: p.number, head: p.head, event: 'noticed' });
    };

    // DECIDE-READS-THE-LIST-IT-HAS (12-25 15:02: 29 such reads took 348 s of a tick of 26 min, because every landing drops the list and the next read
    // asked GitHub for all of it again): what no merge hangs on is answered from the last list and the local refs. The reads before a merge stay as they were.
    let lastList: ReturnType<NonNullable<LandDeps['openSnapshot']>> | undefined;
    const prSeen = (n: number): Promise<PrInfo | null> => {
      if (lastList === undefined) { try { lastList = d.openSnapshot?.(LAST_LIST_MAX_AGE_SEC) ?? null; } catch { lastList = null; } }
      return d.prNow(n, lastList ?? undefined);
    };
    // Resume (live): landing without landed → resolve from the PR state; landed without noticed → notice.
    if (d.mode === 'live') {
      for (const r of rows.filter(x => (x.event === 'landing' || x.event === 'post-land-review-intent') && x.mode === 'live')) {
        const reviewIntent = r.event === 'post-land-review-intent';
        const landed = lastFor(rowsOf(r.pr), r.pr, r.head, 'landed');
        if (reviewIntent) {
          const receiptLine = d.postLandPolicy?.receiptLine;
          if ((receiptLine && skippedReview(landed?.why, receiptLine)) || lastFor(rowsOf(r.pr), r.pr, r.head, 'post-land-review-recovered')) continue;
        } else if (landed || lastFor(rowsOf(r.pr), r.pr, r.head, 'refused')) continue;
        const p = await prSeen(r.pr).catch(() => null);
        if (p?.state === 'MERGED' && (!reviewIntent || p.head === r.head)) {
          const doneAt = p.mergedAt && Number.isFinite(Date.parse(p.mergedAt)) ? p.mergedAt : d.now().toISOString();
          const event = reviewIntent && landed ? 'post-land-review-recovered' : 'landed';
          // A legacy reservation may predate the switch to train intake. The resume row must keep the
          // land decision's why (security receipt line included), not the later «submit retired» wait, or the
          // post-land security queue never opens.
          const reserved = [...rowsOf(r.pr)].reverse().find((x) => x.pr === r.pr && x.head === r.head && x.event === 'decision' && x.action === 'land');
          row({ pr: r.pr, head: r.head, event, why: reviewIntent ? r.why : (reserved?.why ?? 'resumed: merged before crash'), doneAt });
          if (event === 'landed') out.landed.push(r.pr);
        }
      }
      for (const r of rows.filter(x => x.event === 'landed' && x.mode === 'live')) {
        if (lastFor(rowsOf(r.pr), r.pr, r.head, 'noticed')) continue;
        const p = await prSeen(r.pr).catch(() => null);
        notice(p ?? { number: r.pr, head: r.head, base: 'main', draft: false, state: 'MERGED', title: '', author: '', files: [] }, r.why ?? 'resumed');
      }
      // TEMP-HQ-SECURITY-ADVISORY: lands that skipped the security review → queue its post-land review · read verdicts back.
      // Runs whatever the switch is now (a land of the advisory period is still owed its review after the period ends).
      if (d.postLandPolicy?.receiptLine) {
        const pl = d.postLandPolicy;
        const scoring = loadSecurityFuPolicy();
        const readback = d.postLandReadback ?? d.terra;
        const plan = planPostLandReviews(rows, { scoring, receiptLine: pl.receiptLine, ...(readback ? { terra: readback } : {}), nowMs: now.getTime(), readbackMaxH: pl.readbackMaxH });
        // SECURITY-PRE-LAND-GATE-REMOVE: post-land work is about MERGED PRs — the open snapshot first, then the landed-PR door.
        const landedNow = async (n: number): Promise<PrInfo | null> =>
          (await prSeen(n).catch(() => null)) ?? (d.landedPr ? await d.landedPr(n).catch(() => null) : null);
        // The same bounded pass also catches up previously scored lands. Never infer a diff receipt from a file list.
        if (!d.dry && d.repairCell?.settleSecurity) {
          let remaining = 0;
          try { remaining = opsNumber('security-review.yaml#post_land_review.settlement_per_tick', d.stateRoot); } catch { /* fail closed */ }
          await runSettlementPass({ rows, limit: remaining, overBudget, board: () => d.repairCell!.board(),
            landed: landedNow, review: (pr, head) => readback?.(pr, head) ?? null,
            weights: scoring.weights, write: d.repairCell.settleSecurity,
            mark: (pr, head, event) => row({ pr, head, event }), record: d.record });
        }
        // Close only after the checklist write. A retry reuses the PR's stable cell ID.
        const openCoreCell = (pr: number, head: string, author: string | null, findings: string[]): void => {
          const id = `POST-LAND-CORE-${pr}`;
          try {
            if (!d.dry) {
              const board = d.repairCell?.board();
              if (!board || !d.repairCell || !author) throw new Error('current board or PR owner unavailable');
              if (!board.ids.has(id)) {
                const proof = { kind: 'sim', ref: `land/GOAL-${id}-PROOF`, status: 'new' } as const, promise = repairPromise(pr, findings);
                d.repairCell.add(board.version, {
                  origin: { by: 'generator', generator: 'post-land-core', purpose: 'work' }, doneCriterion: promise.doneCriterion,
                  id, owner: author, source: `PR #${pr}`, dispatchKind: 'code',
                  title: `Fix post-land core findings from PR #${pr}`,
                  body: `Review #${pr} @${head}\n\n${findings.map(finding => `- ${finding}`).join('\n')}`,
                  contract: {
                    contract: 'goal-contract@1',
                    sim: { device: 'land', status: 'exists' },
                    core: promise.claims.map((claim, i) => ({ id: `C${i + 1}`, claim, security4: 'none' as const, proof })),
                    edges: [{ id: 'E1', case: 'Inputs outside the reported failures retain their current results', expect: 'fixed', proof }],
                    universe: [{ id: 'U1', universe: 'test', event: `Reproduce the reported failures from #${pr} with synthetic inputs`, proof }],
                  },
                });
              }
            }
            row({ pr, head, event: 'post-land-reviewed', why: `core-fu · ${id}` });
          } catch (error) {
            row({ pr, head, event: 'post-land-core-fu-failed', why: String(error) });
          }
        };
        // SECURITY-PRE-LAND-GATE-REMOVE (👑 12-07 22:0x «임계 이상 = 보안 FU (revert 아님)» · 12-13 08:0x): a security FU row is also ONE
        // board cell (SECURITY-FU-<pr> · owner fu_owner · cc OP) — the FU ledger alone had no owner who pulls work (12-12: rows, no cell).
        // Stable id per PR (a retry or a second head never adds a second cell) · never a revert.
        const openSecurityCell = (pr: number, head: string, score: number, author: string | null, source: 'check' | 'review', classes: readonly string[]): void => {
          const id = `SECURITY-FU-${pr}`;
          // The contract class is the score's own basis (the FU row's classes) — the highest-weighted one. An unknown class is never
          // written as a guessed one (the goal contract has no unknown class): the FU row stays open with its owner and the cell waits
          // for a classification (one `…-unclassified` row · re-tried only when a class becomes readable).
          const cls = [...classes].filter(c => c in SECURITY4_CONTRACT_CLASS).sort((a, b) => (scoring.weights[b as keyof typeof scoring.weights] ?? 0) - (scoring.weights[a as keyof typeof scoring.weights] ?? 0))[0];
          if (!cls) {
            row({ pr, head, event: 'post-land-security-fu-cell-unclassified', why: `${id} · security-4 class unknown (score ${score} · ${source}) — classification needed before the cell · FU owner ${scoring.fuOwner} · cc OP` });
            return;
          }
          if (!inWindow) return; // Retry the board write in the next security window.
          const security4 = SECURITY4_CONTRACT_CLASS[cls]!;
          try {
            if (!d.dry) {
              const board = d.repairCell?.board();
              if (!board || !d.repairCell) throw new Error('current board unavailable');
              if (!board.ids.has(id)) {
                const proof = { kind: 'sim', ref: `land/GOAL-${id}-PROOF`, status: 'new' } as const;
                d.repairCell.add(board.version, {
                  origin: { by: 'generator', generator: 'security-fu', purpose: 'work' },
                  doneCriterion: `The review of #${pr} @${head.slice(0, 12)} finds no ${cls} risk on main any more, or the reason why it is none stands in the record of the cell`,
                  id, owner: scoring.fuOwner, source: `PR #${pr}`, dispatchKind: 'code',
                  title: `Post-land security follow-up for PR #${pr} (score ${score})`,
                  body: `Landed #${pr} @${head} · post-land security ${source} score ${score} ≥ ${scoring.threshold} · class ${cls ?? 'unknown'} · author ${author ?? '?'} · cc OP\n`
                    + `Review: ${reviewSubject(pr, head)} · fix forward on a new PR (no revert).`,
                  contract: {
                    contract: 'goal-contract@1',
                    sim: { device: 'land', status: 'exists' },
                    core: [{ id: 'C1', claim: `The security-4 risk scored on #${pr} is reviewed and fixed forward (or closed with a reason)`, security4, proof }],
                    edges: [{ id: 'E1', case: 'Behaviour outside the scored security-4 paths keeps its current results', expect: 'fixed', proof }],
                    universe: [{ id: 'U1', universe: 'test', event: `Replay the scored path of #${pr} with synthetic inputs`, proof }],
                  },
                });
              }
            }
            row({ pr, head, event: 'post-land-security-fu-cell', why: id });
          } catch (error) {
            row({ pr, head, event: 'post-land-security-fu-cell-failed', why: String(error).slice(0, 200) });
          }
        };
        // SECURITY-REVIEW-POST-LAND-ALIGN (👑 12-09 14:5x «하루 두 번 돌릴 때 외에는 체크만»): outside the policy windows a land is
        // only checked (its row stays pending · 0 security review requests); inside a window each checked land is scored once —
        // score ≥ threshold → ONE security FU (owner fu_owner) ⊕ ONE security-only review request, highest first · below → closed.
        const inWindow = d.postLandWindow ? d.postLandWindow(now) : inSecurityWindow(now, scoring.windowsKst, scoring.windowMin);
        const checked: Array<{ pr: number; head: string; score: number; author: string | null; hits: string[]; carried?: boolean; change: ChangeAssessment }> = [];
        const main = d.mainLands ? measureMainSecurity(d.mainLands, rows, now, scoring, readMainSecurityState(d.stateRoot)) : null;
        let room = 0; let held: string | null = null;
        try { room = windowRoom(rows, now, scoring.windowMin, opsNumber('security-review.yaml#post_land_review.max_per_window', d.stateRoot)); } catch (e) { held = String(e).slice(0, 160); }
        if (inWindow) for (const q of plan.queue) {
          const p = await landedNow(q.pr);
          if (!p) continue; // facts unreadable → still pending (next tick of the window · main below may know it)
          const hits = [...new Set([...checkHitsFromWhy(q.why), ...security4Hits(p.files ?? [])])];
          checked.push({ pr: q.pr, head: q.head, score: scorePostLandReview({ securityFindings: hits }, scoring.weights), author: p.author || null, hits, change: assessChange(hits, main?.statsByPr.get(q.pr), scoring) });
        }
        if (main && d.mainLands) {
          const owed = inWindow ? main.waiting.filter(w => !checked.some(c => c.pr === w.pr)) : [];
          const heads = d.mainLands.heads(owed.map(w => w.pr));
          for (const w of owed) {
            const head = heads.ok ? heads.heads.get(w.pr) : undefined;
            if (head) checked.push({ pr: w.pr, head, score: scorePostLandReview({ securityFindings: w.hits }, scoring.weights), author: w.author, hits: w.hits, carried: w.carried, change: assessChange(w.hits, w.fileStats, scoring) });
          }
          if (!d.dry) writeMainSecurityState(d.stateRoot, { ...main.state, held, ...(heads.ok ? {} : { unmeasured: heads.why }) });
        }
        // Carried lands first; otherwise order by non-rename, class score, unmeasured lines first, change kind, changed lines, and hit files.
        checked.sort((a, b) => comparePostLandCandidates(a, b, scoring.changeKindRank));
        for (const q of checked) {
          if (!(q.score > 0 && q.score >= scoring.threshold)) {
            let review: TerraReview | null = null;
            try { review = readback?.(q.pr, q.head) ?? null; } catch { continue; }
            const findings = postLandCoreFindings(review);
            if (findings.length) {
              openCoreCell(q.pr, q.head, q.author, findings);
              continue;
            }
            row({ pr: q.pr, head: q.head, event: 'post-land-reviewed', why: `clear · check score ${q.score} < ${scoring.threshold} · no security review` });
            continue;
          }
          if (room-- <= 0) continue; // the window is full · this land stays owed and goes first by score in the next one
          if (!d.dry) appendSecurityFu(d.stateRoot, {
            at, pr: q.pr, head: q.head, score: q.score, findingsRef: reviewSubject(q.pr, q.head),
            owner: scoring.fuOwner, cc: 'OP', state: 'open', source: 'check', classes: securityClassesOf(q.hits),
            changeKind: q.change.kind, changedLines: q.change.unmeasured ? '미측정' : (q.change.lines ?? '미측정'), hitFiles: q.change.hitFiles,
            ...(q.author ? { author: q.author } : {}),
          }, scoring.ledger);
          let id: string | null = null; let err = '';
          if (d.postLandReview && !d.dry) { try { id = d.postLandReview(q.pr, q.head, pl.scope); } catch (e) { err = e instanceof Error ? e.message : String(e); } }
          row({ pr: q.pr, head: q.head, event: 'post-land-review', why: id ? `queued ${id} · scope ${pl.scope} · check score ${q.score}` : d.postLandReview ? `queue failed${err ? ` (${err.slice(0, 120)})` : ''} — retried next tick` : 'queue failed (no review door) · scope ' + pl.scope });
        }
        for (const v of plan.verdicts) {
          if (v.kind === 'core-fu') {
            const pr = await landedNow(v.pr);
            openCoreCell(v.pr, v.head, pr?.author ?? null, v.findings);
            continue;
          }
          if (v.kind === 'security-fu') {
            if (!inWindow) continue; // Keep late verdicts pending until the next window.
            if (!d.dry) {
              const p = await landedNow(v.pr);
              if (!p?.author) continue; // Keep the readback pending until its owner can be resolved.
              appendSecurityFu(d.stateRoot, {
                at, pr: v.pr, head: v.head, score: v.score, findingsRef: reviewSubject(v.pr, v.head),
                owner: scoring.fuOwner, cc: 'OP', state: 'open', source: 'review', classes: v.classes, author: p.author,
              }, scoring.ledger);
            }
            row({ pr: v.pr, head: v.head, event: 'post-land-reviewed', why: `security-fu score ${v.score}` });
            continue;
          }
          if (v.kind === 'overdue') {
            const to = pl.cc ? [pl.cc] : [];
            const body = `[land-graph · post-land security] #${v.pr} @${v.head.slice(0, 12)} landed with ${pl.receiptLine}; ${v.detail} — run \`elanous self review ${v.pr}\` or free a reviewer`;
            if (d.mode === 'live' && !d.dry) for (const t of to) d.post(t, body);
            row({ pr: v.pr, head: v.head, event: 'card', to, body });
          }
          row({ pr: v.pr, head: v.head, event: 'post-land-reviewed', why: `${v.kind} · ${v.detail}` });
        }
        // SECURITY-PRE-LAND-GATE-REMOVE: the FU cell is reconciled from the FU ledger itself, independent of the review rows —
        // every open FU row without a `post-land-security-fu-cell` row gets its cell (a failed board write is retried in-window).
        if (!d.dry) {
          const celled = new Set(rows.filter(r => r.event === 'post-land-security-fu-cell').map(r => r.pr));
          const unclassified = new Set(rows.filter(r => r.event === 'post-land-security-fu-cell-unclassified').map(r => r.pr));
          for (const fuRow of readSecurityFuQueue(d.stateRoot, scoring)) {
            if (celled.has(fuRow.pr) || !(fuRow.score > 0 && fuRow.score >= scoring.threshold)) continue;
            celled.add(fuRow.pr);
            const p = await landedNow(fuRow.pr);
            const classes = fuRow.classes?.length ? fuRow.classes : securityClassesOf(security4Hits(p?.files ?? []));
            if (unclassified.has(fuRow.pr) && !classes.some(c => c in SECURITY4_CONTRACT_CLASS)) continue; // still unknown — no spin
            openSecurityCell(fuRow.pr, fuRow.head, fuRow.score, fuRow.author ?? p?.author ?? null, fuRow.source ?? 'check', classes);
          }
        }
      }
    }

    steps.mark('resume-post-land');
    let prs: PrInfo[];
    try { prs = await d.listPrs('land-graph-check'); if (d.stopOnIncompleteList && !isPrListComplete(prs)) throw new Error('open PR inventory is stale or incomplete'); for (const p of prs) { authors.set(p.number, p.author); prsByNo.set(p.number, p); } } catch (e) {
      out.error = `No check requested: open pull request list is stale or unavailable: ${e instanceof Error ? e.message : String(e)}`; out.skipped = 'gh-error';
      // GH-BUDGET-GOVERNOR ④ (11-28 21:4x 실측: cooldown 동안 runs «done» but this file stayed at the last full tick → «틱 정지»):
      // a skipped tick still stamps the tick file — the last full tick's numbers stay, `at` · `skipped` · `lastSkipped` say this wake.
      // LAND-STEWARD-TICK-RECORD: restore fired.json `at` to prevValidFiredAt so repeated skips never mask a real stall to rail-canary.
      if (!d.dry && !d.synthetic) {
        noteRecordErr(writeFiredStamp(d.stateRoot, {
          ...(prevValidFiredAt ? { at: prevValidFiredAt, lastValidAt: prevValidFiredAt } : {}),
          phase: 'skipped', lastAttemptAt: at, reason: out.error.slice(0, 240), pid: process.pid, mode: d.mode,
        }));
        const p = join(landHome(d.stateRoot), 'last-tick.json');
        let prev: Record<string, unknown> = {};
        try { prev = JSON.parse(readFileSync(p, 'utf8')) as Record<string, unknown>; } catch { prev = {}; }
        try {
          mkdirSync(landHome(d.stateRoot), { recursive: true });
          writeFileSync(p, JSON.stringify({ ...prev, at, mode: d.mode, skipped: out.skipped, lastSkipped: { at, why: out.error.slice(0, 240) } }));
        } catch (writeErr) {
          noteRecordErr(`last-tick-write-failed: ${writeErr instanceof Error ? writeErr.message : String(writeErr)}`);
        }
      }
      return out;
    }
    // One slow or partial answer of GitHub does not stop the road: the PRs that were read go on. Only «it is not in the list» means nothing then.
    const listWhole = isPrListComplete(prs);
    if (!listWhole) out.listIncomplete = `open pull request list is stale or incomplete: this tick went on with the ${prs.length} it got and concludes nothing about an absent one`;
    // LAND-LOCAL-GIT-FRESH (12-01 10:1x–11:2x 실측: 0 lands for 70 min — every ready PR «gh-error · pr re-read failed» because
    // the local-git-latest refs (prNow's only source · fail closed past stale_max_sec) had no scheduled refresher and only a
    // successful land refreshed them): the tick refreshes them itself, once, before deciding (policy cadence · API 0 · fail-open).
    steps.mark('list-prs');
    if (!d.dry && !d.synthetic) { try { d.refreshLatest?.(prs); } catch { /* fail-open: prNow says gh-error and the next tick retries */ } }
    steps.mark('refresh-latest');
    // Pregate and smart-merge jobs can themselves move a PR head. Reconcile
    // their durable book before choosing land candidates, then serialize landing
    // against every still-running job for that PR (including an older head).
    const finBook = d.finisher ? readBook(d.stateRoot) : null;
    const finDeps: FinishDeps | null = d.finisher ? { stateRoot: d.stateRoot, ...d.finisher, now: d.now, hasReceipt: (n, h) => { try { const r = d.receipt(n, h); if (!r || r.disagreeingGreenHost) return null; const rv = redVerdict(r); if (rv?.kind === 'launcher-infra' || rv?.kind === 'infra-only') return null; return { baseline: !!r.focusedBaseline && Number.isSafeInteger(r.focusedBaseline.onMain), tscTimeout: !!rv?.tscTimeout }; } catch { return null; } } } : null;
    const currentPrs = new Map(prs.map(p => [p.number, p] as const));
    // LAND-PRNOW-LISTED (12-22 · DIRECTOR): a decide-phase read of a PR reuses this tick's list (list-prs reads the same open-PR snapshot
    // and local refs as prNow) — 14:09 tick: prNow 119 reads · 377 s of a 581 s loop, so 114 of 145 dirty PRs waited for the next tick.
    // A PR the list does not hold (merged · closed · another tick's) is read once per tick. The reads that decide a merge stay fresh:
    // the pre-merge re-read (head · draft/state · hold · order), the post-merge state and the desk settle read never use this.
    const listedReads = new Map<number, Promise<PrInfo | null>>();
    const listedPrNow = (n: number): Promise<PrInfo | null> => {
      const listed = currentPrs.get(n);
      if (listed) return Promise.resolve(listed);
      let read = listedReads.get(n);
      if (!read) { read = prSeen(n); listedReads.set(n, read); read.catch(() => listedReads.delete(n)); }
      return read;
    };
    // Before offering checks, re-read the shared inventory: a tick can outlive its TTL.
    const checkSupplyList = async (): Promise<PrInfo[]> => {
      try { return await d.listPrs('land-graph-check-current'); }
      catch (e) { throw new Error(`No check requested: open pull request list is stale or unavailable: ${e instanceof Error ? e.message : String(e)}`); }
    };
    const checkSupplyHead = async (n: number): Promise<string | null> =>
      (await checkSupplyList()).find(p => p.number === n && p.state === 'OPEN' && !p.draft)?.head ?? null;
    const currentFinisherChecks = async (candidates: FinishCand[]): Promise<FinishCand[]> => {
      if (!candidates.some(c => c.kind === 'pregate' || c.kind === 'pregate-retry')) return candidates;
      try {
        const current = await checkSupplyList();
        return candidates.filter(c => (c.kind !== 'pregate' && c.kind !== 'pregate-retry') ||
          current.some(p => p.number === c.pr.number && p.head === c.pr.head && p.state === 'OPEN' && !p.draft));
      } catch (e) {
        finishStatus.errors.push(String(e instanceof Error ? e.message : e));
        return candidates.filter(c => c.kind !== 'pregate' && c.kind !== 'pregate-retry');
      }
    };
    // ③ overlap record: the real files of every open PR whose cell has a record (fail-open · never changes a decision).
    const hot = (() => { try { return d.hotFiles && !d.dry ? d.hotFiles() : null; } catch { return null; } })();
    // one read per tick (the rows this tick appends are kept in memory)
    let hotRows: HotRow[] | null = null;
    const hotNote = (fn: (hr: HotRow[]) => HotRow | null) => {
      if (!hot) return;
      try { hotRows ??= readHotRows(d.stateRoot); const r = fn(hotRows); if (r) { const full = { ...r, ...(d.synthetic ? { synthetic: true } : {}) }; appendHotRow(d.stateRoot, full); hotRows.push(full); } } catch { /* observation never blocks a land */ }
    };
    if (hot) for (const p of prs) if (p.state === 'OPEN') hotNote(hr => { const c = matchRecordCell(hr, p); return c ? actualRow(hr, c, p.number, p.files, hot.hot, hot.registries, now) : null; });
    steps.mark('hot-files');
    const finishDesk = !d.dry && !d.synthetic && d.mode === 'live' ? d.finisherDesk : undefined;
    // The single-PR redecision records the push before the next full tick.
    // Use its exact head so a later author push joins the ordinary queue.
    const smartMergePregate = (pr: PrInfo): boolean => rowsOf(pr.number).some(r =>
      r.head === pr.head && r.mode === 'live' && r.event === 'decision' && r.cls === 'stale-head'
      && / · event: (?:smart-merge(?:-llm)?-push|finisher-(?:refresh|rebuild))$/.test(r.why ?? ''));
    const finishStatus: NonNullable<TickResult['finisherDesk']> = { inFlight: [], collected: [], errors: [] };
    const harvested: FinishOutcome[] = [];
    let finisherDeskReadable = true;
    const moving = new Set<number>();
    // CLASH-LINE-OWN-CLOCK: one of the two clocks moves the line at a time. Its lock and its last turn are read anew at each use: a land tick
    // runs for many minutes, and the short clock may start or stop within it.
    const moveLine = (): (() => void) | null => headMoveClockAlive(d.stateRoot, d.now().getTime()) ? null : acquireLock(d.stateRoot, d.now().getTime(), undefined, HEAD_MOVE_LOCK);
    if (finishDesk && finBook) {
      out.finisherDesk = finishStatus;
      try {
        // Sample running work first. A job that finishes between the reads is
        // either held for this tick or represented by its harvested outcome.
        for (const n of finishDesk.headMoves?.() ?? []) moving.add(n);
        finishStatus.inFlight = [...new Set(finishDesk.open())];
        const ours = moveLine();
        try { for (const job of ours ? finishDesk.collectHeadMoves?.() ?? [] : []) {
          try { await (await import('../cli/land-graph-cli.js')).finishHeadMoveJob(d, job); finishDesk.ackHeadMove?.(job); } // Wait for settlement before acknowledging the receipt.
          catch (e) { finishStatus.errors.push(`head-move ${job.key}: ${String(e)}`); }
        } } finally { ours?.(); }
        finishDesk.collect(result => {
          finishStatus.collected.push(result.key);
          if (!result.receipt) { finishStatus.errors.push(`${result.key}: ${result.why}`); return; }
          const { jobs, outcomes } = result.receipt;
          Object.assign(finBook.jobs, jobs);
          finBook.pending = finBook.pending?.filter(c => !outcomes.some(o => o.pr === c.pr.number && o.head === c.pr.head && o.kind === c.kind && o.state !== 'busy'));
          writeBook(d.stateRoot, finBook, now.getTime());
          harvested.push(...outcomes);
          // LAND-FINISHER-CONCURRENCY-KNOB ①: one KPI row per harvested batch (what it did · what a cap turned away) — fail-open.
          try { recordFinisherKpi(d.stateRoot, outcomes, now); } catch (e) { finishStatus.errors.push(`finisher-kpi: ${String(e).slice(0, 160)}`); }
        });
      } catch (e) {
        finisherDeskReadable = false;
        finishStatus.errors.push(String(e));
      }
      // …and every live finisher tick reports the window (a tick that harvested nothing still reads the earlier rows · an empty
      // window reads null) — r1 #46490 C2.
      try { out.finisherKpi = recordFinisherKpi(d.stateRoot, null, now); sweepFinisherKnobs(d.stateRoot, now); } catch (e) { finishStatus.errors.push(`finisher-kpi: ${String(e).slice(0, 160)}`); }
    }
    const settledFinishes = finBook && finDeps ? settle(finBook, { ...finDeps, headNow: n => currentPrs.get(n)?.head, headUnknown: n => !listWhole && !currentPrs.has(n) }) : [];
    const settledFinisherPrs = new Set(settledFinishes.map(j => j.pr));
    const activeFinisherPrs = new Set(finBook ? Object.values(finBook.jobs).filter(j => j.state === 'running' || j.state === 'resolving').map(j => j.pr) : []);
    for (const pr of finishStatus.inFlight) activeFinisherPrs.add(pr);
    for (const o of harvested) {
      settledFinisherPrs.add(o.pr);
      if (o.newHead) activeFinisherPrs.add(o.pr);
    }
    const pendingRebuilds = new Map((finBook?.pending ?? []).filter(c => c.kind === 'rebuild').map(c => [c.pr.number, c.pr.head]));
    const holds = readHolds(d.stateRoot);
    const gateFixes = (() => { try { return d.gateFixes?.() ?? []; } catch { return []; } })(); // fail-open: no fixes → refusals stick as before
    const landedPrs = new Set(rows.filter(r => r.event === 'landed').map(r => r.pr));
    const holdSweep = await sweepConditionalHolds(d, holds, { now, currentPrs, landedPrs, rows, rowsOf, emitRow: row });
    if (holdSweep.checks.length) out.holdChecks = holdSweep.checks;
    const holdWithNote = (p: PrInfo): string | null => {
      const v = vetoFor(d, holds, p);
      if (!v) return null;
      const note = holdSweep.unreadableNotes.get(p.number);
      return note ? `${v} (unreadable: ${note})` : v;
    };
    // The cheap no-receipt decision intentionally does not read review findings. Before asking for a check,
    // read the real admission: a failed review or explicit hold is not receipt supply.
    const checkSupplyAllowed = (p: PrInfo): boolean => {
      if (p.state !== 'OPEN' || p.draft || p.base !== 'main' || p.headMove === 'CONFLICTING' || holdWithNote(p)) return false;
      try {
        const admission = d.reviewHold?.(p, null);
        return !admission || admission.admit || (admission.cls === 'review-required' && !admission.openCore);
      } catch { return false; }
    };
    // LAND-DECIDE-INCREMENTAL: read prior decide cache once, resolve main SHA once, and memoize git diff per prevMainSha.
    const inc = d.incremental ?? null;
    const prevCache = inc ? readDecideCache(d.stateRoot) : null;
    const curMainSha = inc ? (() => { try { return inc.mainSha(); } catch { return null; } })() : null;
    const mainDiffMemo = new Map<string, ReadonlySet<string> | null>();
    // LAND-DECIDE-BUDGET-MEMO: every cache sha's «changed since» in one main-log read before the pass — not one `git diff` per sha
    // inside it (12-09: 80 distinct shas · 35 s of serial diffs charged to the decide budget). A sha the log cannot place is diffed lazily.
    if (inc?.mainChangedFilesMany && curMainSha && prevCache) {
      const shas = [...new Set(Object.values(prevCache.entries).map(e => e.mainSha).filter((x): x is string => !!x && x !== curMainSha))];
      if (shas.length) { try { for (const [sha, files] of inc.mainChangedFilesMany(shas, curMainSha)) mainDiffMemo.set(sha, files); } catch { /* lazy per-sha diff */ } }
    }
    const mainChangedSince = (fromSha: string | null): ReadonlySet<string> | null => {
      if (!inc || !curMainSha || !fromSha) return null;
      if (fromSha === curMainSha) return new Set<string>();
      if (!mainDiffMemo.has(fromSha)) {
        try { mainDiffMemo.set(fromSha, inc.mainChangedFiles(fromSha, curMainSha)); }
        catch { mainDiffMemo.set(fromSha, null); }
      }
      return mainDiffMemo.get(fromSha) ?? null;
    };
    steps.mark('finisher-cache-main');
    const nextCacheEntries: Record<string, DecideCacheEntry> = {};
    let incEvaluated = 0;
    let incReused = 0;
    let incSinglePrRedecided = 0;
    const incReasons: Partial<Record<DirtyReason, number>> = {};
    const incRemeasured: Array<{ pr: number; reason: DirtyReason; prevCls: string | null; cls: string | null; same: boolean }> = [];
    let incSameVerdict = 0;
    const touched = new Set<string>(); let used = 0;
    // LAND-SLOTS-LIVE-READ: the guardian's cap re-read during the (long) decide phase · one read per minute (not-policy: a read
    // cadence, the snapshot itself changes every 5 min) · unreadable/stale → the tick-start number.
    let capAt = -Infinity; let capNow = d.slots;
    const slotCap = (): number => {
      const t = Date.now();
      if (d.slotsNow && t - capAt >= 60_000) { capAt = t; try { const v = d.slotsNow(); capNow = typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : d.slots; } catch { capNow = d.slots; } }
      return capNow;
    };
    const readyPrs = new Set<number>();
    const gateRefusedPrs = new Set<number>();
    // INCIDENT-ONE-OWNER-CLOCK: the refusals a seat must act on this tick (one case per PR · class) and the PRs not landable now.
    const refusals: Refusal[] = []; const blocked = new Set<number>();
    // A main-only merge cannot count as an author action on a content-RED incident.
    const contentRedHeads = new Map<number, string>();
    const ip = d.dry ? null : d.incident ?? null;
    let repairPolicy: RepairCellPolicy | null | undefined;
    const addRefusal = (pr: PrInfo, cls: RefusalClass, fix: string) => {
      if (!ip) return;
      const existing = refusals.find(r => r.pr === pr.number && r.cls === cls);
      if (existing) return existing.owner.seat;
      const cell = (() => { try { return d.cellSeats?.(pr) ?? null; } catch { return null; } })();
      let owner = resolveOwner(pr, ip, cell);
      // Record the same seat the incident clock will notify. A shared login may only name the generic fallback.
      if (owner.basis === 'fallback') {
        const author = seatOf(pr.author);
        if (author && author !== ip.ownerFallback) {
          owner = { seat: author, basis: 'fallback', path: 'PR author mapping' };
        } else if (d.repairCell) {
          if (repairPolicy === undefined) {
            try { repairPolicy = d.repairCell.policy(); } catch { repairPolicy = null; } // repairCellPass reports the error
          }
          if (repairPolicy?.classes[cls]) owner = { seat: repairPolicy.cell.owner, basis: 'fallback', path: 'repair-cell policy' };
        }
      }
      refusals.push({ pr: pr.number, head: contentRedHeads.get(pr.number) ?? pr.head, cls, title: pr.title, fix, owner, coordinator: coordinatorOf(owner.seat, ip) });
      return owner.seat;
    };
    // The pack's prescription for the top classes · any other class = the refusal text verbatim + the default fixFor.
    const fixOf = (pr: PrInfo, cls: RefusalClass, extra: string) => (ip?.fix[cls] ? fillFix(ip.fix[cls]!, pr.number, pr.head, extra) : `${extra.slice(0, 200)} — ${fixFor(cls, pr, extra).fix}`);
    const live = d.mode === 'live' && !d.dry && !d.synthetic;
    const reasons = new Map<number, string>();
    const cands: FinishCand[] = [];
    const redWhy = new Map<number, string>();
    // LAND-REFUSAL-SELF-HEAL ④: PREGATE-RED receipt dir ⊕ red steps per PR (the repair cell carries the red line).
    const redFor = new Map<number, { dir: string; steps: readonly string[] }>();
    let mergedHeadsMemo: readonly string[] | null = null;
    const parentHeads = (extra: readonly string[] = []): readonly string[] | undefined => {
      if (!d.smartMerge) return extra.length ? extra : undefined;
      if (mergedHeadsMemo === null) { try { mergedHeadsMemo = d.smartMerge.mergedHeads(); } catch { mergedHeadsMemo = []; } }
      const all = [...new Set([...extra, ...mergedHeadsMemo])];
      return all.length ? all : undefined;
    };
    const finOut: FinishOutcome[] = [];
    const cells: NonNullable<TickResult['cells']> = [];
    const closeCandidates: NonNullable<TickResult['closeCandidates']> = [];
    const landJobs: Array<{ pr: number; head: string; run: () => Promise<void> }> = [];
    // LAND-STACK-BASE-WAIT: open base PRs resolved from the already-loaded open PR list (0 extra GH calls).
    const openByHeadRef = new Map<string, PrInfo>();
    for (const p of prs) {
      if (p.state === 'OPEN' && p.headRef && !p.crossRepo) openByHeadRef.set(p.headRef, p);
    }
    // TC fleet harvest owns draft proposals, including their retarget to main. Keep them out
    // of both stack release paths until the post-land pass can verify the merge.
    const proposals = new Map<number, { parent: number; base: string }>();
    for (const p of prs) {
      if (p.state !== 'OPEN' || p.draft || p.crossRepo || !/^fleet proposal for #[1-9]\d*$/i.test(p.title.trim())) continue;
      // A first sighting on main needs GitHub's automatic base change event.
      // A failed read holds the proposal for retry without authorizing a close.
      let base: string | null = p.base;
      if (base === 'main') {
        try { base = d.proposalBase?.(p) ?? null; } catch { base = ''; }
      }
      if (base === null) continue;
      const parent = fleetProposalParent({ ...p, base });
      if (parent !== null) proposals.set(p.number, { parent, base });
    }
    const baseStateCache = new Map<string, BasePrInfo>();
    const resolveBasePr = (pr: PrInfo): BasePrInfo => {
      const openParent = openByHeadRef.get(pr.base);
      if (openParent !== undefined && openParent.number !== pr.number) return { state: 'OPEN', number: openParent.number };
      const cached = baseStateCache.get(pr.base);
      if (cached) return cached;
      let resolved: BasePrInfo | null = null;
      if (d.basePrState) {
        try { resolved = d.basePrState(pr); } catch { resolved = null; }
      }
      if (!resolved && d.baseMerged) {
        const merged = (() => { try { return d.baseMerged!(pr); } catch { return false; } })();
        if (merged) resolved = { state: 'MERGED' };
      }
      const info: BasePrInfo = resolved ?? { state: 'UNKNOWN' };
      baseStateCache.set(pr.base, info);
      return info;
    };

    // A missing promised blob says nothing about the PR. Keep the head eligible and
    // retry against a separate object store. Infrastructure alerts are not refusal incidents.
    const checkRevert = (pr: PrInfo, limit: number, fresh = false) => {
      const prior = rowsOf(pr.number).filter(x => x.head === pr.head && x.event === 'guard.unmeasured');
      try {
        return d.staleRevert?.(pr, fresh || prior.length > 0) ?? { ok: true };
      } catch (e) {
        const error = String(e);
        // Conflict paths and stdout can themselves contain names such as lazy-fetch.ts.
        const diagnostic = error.includes(' stderr=') ? error.slice(error.lastIndexOf(' stderr=')) : error;
        if (!/^(?:Error: )?git (?:merge-tree --write-tree|fetch origin main)\s/.test(error) ||
            !/promisor (?:remote|fetch)|lazy[- ]fetch/i.test(diagnostic)) {
          return { ok: false, why: `guard error: ${error.slice(0, limit)}` };
        }
        const why = 'stale-base guard unmeasured: promisor fetch failed · retry in another repository';
        row({ pr: pr.number, head: pr.head, event: 'guard.unmeasured', action: 'wait', why });
        if (prior.length && !rowsOf(pr.number).some(x => x.head === pr.head && x.event === 'card' && x.why === why)) {
          const to = d.cardSeat ?? 'GUARDIAN';
          const body = `[land-graph] #${pr.number} @${pr.head.slice(0, 12)} — ${why}. Check blob:none remote access.`;
          if (!d.dry && (d.mode === 'live' || d.cardSeat)) d.post(to, body);
          row({ pr: pr.number, head: pr.head, event: 'card', to: [to], body, why });
        }
        return null;
      }
    };

    /** The land command's result → the ledger: landed (notice) · refused (card · smart-merge refresh) · retry once on a base that
     *  moved mid-merge (inline: run again now · desk: submit the retry job). One function for both paths. */
    const afterLand = async (pr: PrInfo, decWhy: string, ctxNow: string, res0: { rc: number; text: string }, retry: { again?: () => Promise<{ rc: number; text: string }>; resubmit?: () => void }): Promise<'landed' | 'refused' | 'retry'> => {
      let res = res0;
      let cls = classifyLandExit(res.rc, res.text);
      let after = await d.prNow(pr.number).catch(() => null);
      // Base changed mid-merge → retry once on the new main (the land command re-merges), then refuse with a card.
      // A JUD veto that arrived during the (long) land command stops the retry too.
      const holdRetry = cls === 'merge-conflict' && after?.state !== 'MERGED' ? vetoFor(d, readHolds(d.stateRoot), pr) : null;
      if (holdRetry) { row({ pr: pr.number, head: pr.head, event: 'refused', cls: 'held', why: holdRetry, ctx: ctxNow }); return 'refused'; }
      if (cls === 'merge-conflict' && after?.state !== 'MERGED' && after?.head === pr.head && (retry.again || retry.resubmit)) {
        // When staleRevert confirms a real conflict against current origin/main, skip the full retry (it would re-run preflights only to stop at merge rc=1) and hand off to refresh.
        const sr = checkRevert(after, 200);
        if (!sr) return 'retry';
        const confirmedConflict = !sr.ok && guardErrorClass(sr.why ?? '') !== 'gh-error';
        if (!confirmedConflict) {
          row({ pr: pr.number, head: pr.head, event: 'decision', action: 'land', why: 'base changed mid-merge · retry once' });
          if (retry.resubmit) { retry.resubmit(); return 'retry'; }
          res = await retry.again!();
          cls = classifyLandExit(res.rc, res.text);
          after = await d.prNow(pr.number).catch(() => null);
        }
      }
      if (cls && after?.state !== 'MERGED') {
        if (guardCrashed(res.text)) {
          row({ pr: pr.number, head: pr.head, event: 'guard.unmeasured', action: 'wait', why: res.text.trim().slice(-2000) });
          return 'retry';
        }
        if (after?.head && after.head !== pr.head && (cls === 'review-disposition' || cls === 'land-error')) cls = 'head-moved';
        // The command checked a newer main. Re-run the tagged guard in a fresh repo before scheduling a refresh.
        if (cls === 'stale-base-revert' && after?.head === pr.head) {
          const sr = checkRevert(after, 200, true);
          const unmeasured = !sr || (!sr.ok && guardErrorClass(sr.why ?? ''));
          if (unmeasured || (sr && !sr.ok && ownOnlyRevert(sr.why))) {
            const why = unmeasured ? unmeasuredRevert(res.text, pr.files) : sr?.why;
            row({ pr: pr.number, head: pr.head, event: 'refused', cls, why, ctx: ctxNow });
            sendCard(pr.number, pr.head, card(cls, pr, [why, unmeasured ? res.text : sr?.detail].filter(Boolean).join('\n'), d.cardSeat, d.org), cls);
            return 'refused';
          }
        }
        const stop = res.text.split('\n').filter(l => /STOP|REFUSE/.test(l)).pop() ?? `rc=${res.rc}`;
        const firstFailure = res.text.split(/\r?\n/u).find(line => /^\s*RATCHET_TEST\s+\(fail\)/u.test(line));
        // TI-ATTRIBUTION: append the attribution marker so fixFor routes drift to the steward instead of the author.
        const tiAttribution = cls === 'test-interference' ? attributedTestInterference(res.text, pr.files) : null;
        const tiTxt = tiAttribution ? ` · attribution: ${tiAttribution.authorFiles.length ? 'author' : 'drift'}` : '';
        const cause = cls === 'test-interference' || cls === 'ratchet-preflight'
          ? `${ratchetCause(res.text)}${firstFailure ? ` · first failure: ${firstFailure.trim()}` : ''}${tiTxt}`
          : cls === 'stale-base-revert'
          ? ` · ${res.text.trim().slice(-2000)}`
          : cls === 'tsc'
          ? tscCause(res.text)
          : cls === 'isolation-gate'
          ? isolationCause(res.text)
          : cls === 'tsc-timeout'
          ? tscUnmeasuredCause(res.text)
          : res.rc === 5
          ? waiverCause(res.text)
          : '';
        // AUTOPSY-LAND-RATCHET-PREFLIGHT: every failing ratchet test timed out → mark it unmeasured (retry · backoff · no author card).
        const timeoutOnly = cls === 'ratchet-preflight' && ratchetTimeoutOnly(res.text, ratchetUnmeasuredPolicy().timeoutMs);
        const auto = (cls === 'merge-conflict' || cls === 'stale-base-revert') && !!d.smartMerge && !!d.finisher && !pr.crossRepo && !!pr.headRef;
        // RATCHET-PREFLIGHT-RAW-EVIDENCE: the failing test's assertion lines ⊕ the output tail ⊕ host ⊕ lands in flight on the row
        const raw = cls === 'test-interference' || cls === 'ratchet-preflight'
          ? (() => { try {
            const ev = require('./ratchet-raw-evidence.js') as typeof import('./ratchet-raw-evidence.js');
            const windowMs = ev.landInFlightWindowMs();
            return ev.ratchetRawEvidence(res.text, windowMs === null ? null : ev.landsInFlight(byPr, pr.number, d.now().getTime(), windowMs));
          } catch { return undefined; } })()
          : undefined;
        const suiteTimeout = cls === 'ratchet-unmeasured' && ratchetSuiteTimeout(res.text);
        const timeoutHosts = suiteTimeout ? [...new Set([...res.text.matchAll(/^RATCHET_HOST host=([^\s]+).*\bresult=unmeasured\b/gmu)].map(m => m[1]!))] : [];
        row({ pr: pr.number, head: pr.head, event: 'refused', cls, why: `${stop}${cause}${timeoutOnly ? RATCHET_TIMEOUT_MARK : ''}${suiteTimeout ? ` · unmeasured-timeout${timeoutHosts.length ? ` · hosts=${timeoutHosts.join(',')}` : ''}` : ''}`, ctx: ctxNow, ...(auto ? { autoMerge: true } : {}), ...(raw ? { raw } : {}) });
        // SMART-MERGE: a land-time conflict with main is the finisher's — smart refresh this tick (resolved push or a
        // needs-finisher card with the hunks), no author card.
        if ((cls === 'merge-conflict' || cls === 'stale-base-revert') && d.smartMerge && d.finisher && !pr.crossRepo && pr.headRef) {
          if (!cands.some(c => c.pr.number === pr.number && (c.kind === 'refresh' || c.kind === 'rebuild'))) { const ph = parentHeads(); cands.push({ pr, kind: 'refresh', need: 'receipt', ...(ph ? { parentHeads: ph } : {}) }); }
          return 'refused';
        }
        // TSC-TIMEOUT at land time: retried next tick on the next host; the RES card only once the retries are spent.
        // RATCHET-UNMEASURED: no author card (nothing to fix in the PR) · one GUARDIAN card when the retries are spent.
        if (cls === 'ratchet-unmeasured') {
          const attempts = ratchetUnmeasuredRows(rowsOf(pr.number), pr.number, pr.head);
          const hosts = [...new Set(attempts.flatMap(x => /hosts=([^\s·]+)/u.exec(x.why ?? '')?.[1]?.split(',') ?? []))];
          if ((suiteTimeout && hosts.length >= 2 && !rowsOf(pr.number).some(x => x.head === pr.head && x.event === 'card' && x.cls === cls)) ||
              (!suiteTimeout && attempts.length === ratchetUnmeasuredPolicy().retries)) {
            const extra = `rc=${res.rc} · ${ratchetUnmeasuredReason(res.text)}${hosts.length ? ` · hosts=${hosts.join(',')}` : ''}`;
            const alert = card(cls, pr, extra, d.cardSeat, d.org);
            sendCard(pr.number, pr.head, { ...alert, to: [d.cardSeat ?? 'GUARDIAN'] }, cls);
          }
          return 'refused';
        }
        if (timeoutOnly && ratchetTimeoutRows(rowsOf(pr.number), pr.number, pr.head).length < ratchetUnmeasuredPolicy().timeoutTries) return 'refused';
        if (cls !== 'tsc-timeout' || tscTries(rowsOf(pr.number), pr.number, pr.head) >= TSC_LAND_RETRIES) sendCard(pr.number, pr.head, card(cls, pr, `rc=${res.rc}${cause}`, d.cardSeat, d.org), cls);
        return 'refused';
      }
      row({ pr: pr.number, head: pr.head, event: 'landed', landedFiles: pr.files, why: decWhy, doneAt: d.now().toISOString() }); out.landed.push(pr.number);
      hotNote(hr => landRow(hr, pr.number, 'landed', now));
      notice(pr, decWhy);
      return 'landed';
    };
    // TRAIN-MANAGER v4 (LOOP-AGENT-V4-FANOUT): the land command runs as a GATE-DESK job — collect first (this tick settles what the
    // last ticks submitted), then the decide pass below only submits. Live only (plan · shadow · synthetic never land).
    const useDesk = !!d.desk && d.mode === 'live' && !d.dry;
    // LAND-GRAPH-SUBMIT-RETIRE: the train lands PRs itself — the graph never submits a desk land job (new · retry · outage
    // resubmit all retired). It still collects/settles whatever the desk already has, notices merged trains, finishes
    // last miles, sends refusal cards, runs the post-land security review, and ages.
    const submitRetired = d.mode === 'live' && !d.dry && d.deskSubmitRetire === true;
    let deferredLands = 0;
    // LAND-TICK-INFLIGHT-SERIAL-HOLD: the decide pass's own budget (train-manager agent.yaml `decide_budget_sec`) — past it no PR is
    // re-measured this tick (the next tick takes it) so the tick ends, the 2-min cooldown fires again and decisions keep flowing.
    // plan (dry) never applies it: `land graph plan` keeps returning the real verdict for every PR (#43850 review must-fix).
    const decideBudgetMs = d.dry ? null : d.decideBudgetSec !== undefined
      ? (d.decideBudgetSec > 0 ? d.decideBudgetSec * 1000 : null)
      : inc && d.mode === 'live' ? loadTickBudgetPolicy('land-graph').budgetMs : null;
    // LAND-DECIDE-BUDGET-FROM-FIRST-PR (12-23 11:04 KST: the settling and the order of a tick took 172 s, so its 180 s were gone
    // with the first PRs: 2 decided, 605 put off): the budget is for deciding, and its clock starts when the pass over the PRs does.
    let decideStart: number | null = null;
    const overDecideBudget = (): boolean => decideBudgetMs !== null && decideStart !== null && budgetClock() - decideStart >= decideBudgetMs;
    let deferredDecides = 0, deferredClear = 0, unreceiptedMs = 0;
    const notSeenTwice: number[] = [];
    const deskOut: NonNullable<TickResult['desk']> = { collected: 0, submitted: 0, reused: 0, inFlight: 0, settled: [] };
    // LAND-RECEIPT-REHOME: live (not dry) only — plan / shadow never submit a desk job.
    const rehome = d.rehome && d.mode === 'live' && !d.dry ? d.rehome : null;
    const rehomeOut: NonNullable<TickResult['rehome']> = { requested: 0, outcomes: [], done: [] };
    if (rehome) { try { rehomeOut.done = rehome.collect(); } catch { /* fail-open: the desk gc waits one more tick */ } }
    /** The latest `landing` row of this head has a `landed` / `refused` row after it (an older refusal of the same head does not count). */
    const landingResolved = (pr: number, head: string): boolean => {
      const rs = rowsOf(pr);
      let i = rs.length - 1;
      for (; i >= 0; i--) if (rs[i]!.pr === pr && rs[i]!.head === head && rs[i]!.event === 'landing') break;
      if (i < 0) return true;
      let reservation = 0;
      for (let j = 0; j <= i; j++) if (rs[j]!.pr === pr && rs[j]!.head === head && rs[j]!.event === 'landing') reservation++;
      for (let k = i + 1; k < rs.length; k++) {
        const r = rs[k]!;
        if (r.pr !== pr || r.head !== head) continue;
        if (r.event === 'landed' || r.event === 'refused' || r.event === 'guard.unmeasured') return true;
        if (r.event === 'landing-claim-released' && r.reservation === reservation) return true;
      }
      return false;
    };
    let deskOpenReadable = true;
    const deskOpenPrs = new Set<number>();
    // TRAIN-LANE-DOUBLE-CLAIM: a PR a land train holds is the train's to land (live only).
    const trainBoarded = d.mode === 'live' && !d.dry && !d.synthetic ? trainBoardedClaims(readTrainLedgerTail(d.stateRoot, 4000)) : new Set<number>();
    // TRAIN-DESK-NO-FALLBACK (CEO 12-02 08:4x «의뢰 실패 시 옛 방식 자동 복귀 → 수정»): the desk outage book. A tick whose try fails
    // (a submit throws · the desk's health says down) counts one failure; the next try waits the backoff; nothing lands in the tick.
    const outage: DeskOutageState = useDesk ? readDeskOutage(d.stateRoot) : { tick: 0, streak: 0, nextTry: 0, since: null, incident: null, lastWhy: null, pending: [] };
    if (useDesk) outage.tick++;
    let down: string | null = null; let tryNow = true; let deskTried = 0; let deskFailWhy: string | null = null;
    const deskFail = (why: string) => { if (deskFailWhy === null) deskFailWhy = why.slice(0, 200); };
    const deskFailed = () => deskFailWhy !== null;
    /** new lands wait while the desk is down (its health) or in backoff — nothing reserved, nothing landed here. On a try tick every
     *  land is offered (a refused one is held for the next try) — one refusal does not stop the others (an intermittent desk). */
    const deskBlocked = (): string | null => !useDesk ? null
      : down ? `gate desk down (${down}) · no land in the tick`
      : !tryNow ? `gate desk backoff · next try in ${outage.nextTry - outage.tick} tick(s) (${outage.lastWhy ?? 'down'}) · no land in the tick`
      : null;
    if (useDesk) {
      let got: LandDeskJob[] = [];
      try { got = d.desk!.collect(); } catch { got = []; } // fail-open: the in-flight rows stay, the next tick collects
      deskOut.collected = got.length;
      for (const j of got) {
        beat();
        // only a job whose latest landing row is still unresolved settles it (a resumed / older result never writes twice)
        if (landingResolved(j.pr, j.head)) continue;
        const pr = currentPrs.get(j.pr) ?? (await d.prNow(j.pr).catch(() => null)) ?? { number: j.pr, head: j.head, base: 'main', draft: false, state: 'OPEN', title: '', author: '', files: [] };
        const p: PrInfo = { ...pr, head: j.head };
        if (j.rc === null) {
          // lost · failed · cancelled: the land command never told us — the PR state does (merged = landed · else a transient land-error)
          const now2 = await d.prNow(j.pr).catch(() => null);
          if (now2?.state === 'MERGED') { row({ pr: j.pr, head: j.head, event: 'landed', landedFiles: now2.files.length ? now2.files : p.files, why: `${j.decWhy} · desk ${j.status} after merge`, doneAt: d.now().toISOString() }); out.landed.push(j.pr); hotNote(hr => landRow(hr, j.pr, 'landed', now)); notice(p, j.decWhy); deskOut.settled.push({ pr: j.pr, outcome: 'landed' }); continue; }
          row({ pr: j.pr, head: j.head, event: 'refused', cls: 'land-error', why: `desk job ${j.status}: ${(j.why ?? '').slice(0, 160)} · next tick re-decides` });
          deskOut.settled.push({ pr: j.pr, outcome: 'lost' });
          continue;
        }
        const nth = rowsOf(j.pr).filter(x => x.pr === j.pr && x.head === j.head && x.event === 'landing').length;
        const outcome = await afterLand(p, j.decWhy, j.ctx, { rc: j.rc, text: j.text }, j.retry ? {} : {
          resubmit: () => { if (submitRetired) { row({ pr: j.pr, head: j.head, event: 'decision', action: 'wait', why: 'submit retired · the train re-lands the conflict itself' }); return; } try { d.desk!.submit({ pr: p, why: `${j.decWhy} · retry`, ctx: j.ctx, retry: true, n: Math.max(1, nth), tscAttempt: tscTries(rowsOf(j.pr), j.pr, j.head), ratchetAttempt: ratchetUnmeasuredRows(rowsOf(j.pr), j.pr, j.head).length }); } catch (e) { row({ pr: j.pr, head: j.head, event: 'refused', cls: 'land-error', why: `desk retry submit failed: ${String(e).slice(0, 160)}` }); } },
        });
        deskOut.settled.push({ pr: j.pr, outcome });
      }
      // the desk's open land jobs hold their slots and files across ticks (the lock no longer spans the land)
      let open: ReadonlyArray<Pick<LandDeskJob, 'key' | 'pr' | 'head'>> = [];
      try { open = d.desk!.open(); } catch { open = []; deskOpenReadable = false; }
      deskOut.inFlight = open.length;
      used += open.length;
      for (const j of open) { deskOpenPrs.add(j.pr); for (const f of currentPrs.get(j.pr)?.files ?? []) touched.add(f); }
      // TRAIN-DESK-NO-FALLBACK: reservations the desk refused earlier hold their slot and files; on a try tick (backoff over) they are
      // submitted again — never landed here. A PR that moved on / closed meanwhile releases its reservation (re-decided next tick).
      try { down = d.desk!.health?.() ?? null; } catch (e) { down = `desk health unreadable: ${String(e).slice(0, 120)}`; }
      tryNow = outage.tick >= outage.nextTry;
      if (tryNow && down) deskFail(down);
      for (const p of [...outage.pending]) {
        const cur = currentPrs.get(p.pr);
        if (!cur && !listWhole && !landingResolved(p.pr, p.head)) continue; // absent from a partial list: the reservation stays for the next tick
        if (!cur || cur.head !== p.head || landingResolved(p.pr, p.head)) {
          outage.pending = outage.pending.filter(x => x !== p);
          if (cur && !landingResolved(p.pr, p.head)) row({ pr: p.pr, head: p.head, event: 'refused', cls: 'land-error', why: 'reservation released: the head moved while the gate desk was refusing lands · next tick re-decides' });
          continue;
        }
        if (submitRetired) {
          if (deskOpenReadable && !deskOpenPrs.has(p.pr)) {
            outage.pending = outage.pending.filter(x => x !== p);
            if (!landingResolved(p.pr, p.head)) {
              const reservation = p.n || rowsOf(p.pr).filter(x => x.pr === p.pr && x.head === p.head && x.event === 'landing').length;
              row({ pr: p.pr, head: p.head, event: 'landing-claim-released', reservation, why: 'submit retired: legacy desk outage reservation released · the train owns the landing' });
            }
          }
          continue;
        }
        used++; for (const f of cur.files) touched.add(f);
        if (!tryNow || down) continue;
        try {
          const s = d.desk!.submit({ pr: cur, why: p.why, ctx: p.ctx, retry: false, n: p.n, ...(p.lane ? { lane: p.lane } : {}), tscAttempt: p.tscAttempt, ratchetAttempt: p.ratchetAttempt });
          deskTried++; deskOut.submitted++; if (s.reused) deskOut.reused++;
          outage.pending = outage.pending.filter(x => x !== p); deskOpenPrs.add(p.pr);
          if (s.terminal) row({ pr: p.pr, head: p.head, event: 'refused', cls: 'land-error', why: `desk job ${s.key} already finished for this reservation · next tick re-decides` });
        } catch (e) {
          p.fails++; deskFail(String(e));
          row({ pr: p.pr, head: p.head, event: 'decision', action: 'wait', why: `desk re-submit refused (${String(e).slice(0, 120)}) · reservation kept · try ${p.fails + 1} after backoff · no land in the tick` });
        }
      }
      // A reservation with no desk job behind it (a crash between the `landing` row and the submit · a pre-v4 tick killed mid-land)
      // would read «land in flight» forever: the PR state decides (the resume pass above took the merged ones) → a transient
      // land-error, so the next tick re-decides it through every gate (never re-landed blind).
      const seen = new Set<string>();
      for (const r of [...rows].reverse()) {
        if (r.event !== 'landing' || r.mode !== 'live' || r.synthetic) continue;
        const k = `${r.pr}@${r.head}`;
        if (seen.has(k)) continue; seen.add(k);
        if (currentPrs.get(r.pr)?.head !== r.head) continue; // closed · merged · moved on — the decide pass never reads it again
        if (!deskOpenReadable || deskOpenPrs.has(r.pr) || outage.pending.some(p => p.pr === r.pr && p.head === r.head) || landingResolved(r.pr, r.head)) continue;
        if (submitRetired) {
          const reservation = rowsOf(r.pr).filter(x => x.pr === r.pr && x.head === r.head && x.event === 'landing').length;
          row({ pr: r.pr, head: r.head, event: 'landing-claim-released', reservation, why: 'submit retired: orphan reservation without a desk job released · the train owns the landing' });
          continue;
        }
        row({ pr: r.pr, head: r.head, event: 'refused', cls: 'land-error', why: 'reservation without a desk job (crash between reservation and submit) · next tick re-decides' });
        deskOut.settled.push({ pr: r.pr, outcome: 'lost' });
      }
    }
    steps.mark('desk-collect');
    // REPAIR-LANE ⑥: a head the repair lane judged rework (semantic) or unrepairable (max_failures) is off the land line — no
    // land slot, no finisher refresh, no churn re-record; the author's new head comes back on its own.
    const repairOff = (() => { try { return landExcludedDetail(d.stateRoot, prs.filter(p => p.state === 'OPEN')); } catch { return new Map<number, RepairExclusion>(); } })();
    let writers: ReturnType<typeof readRepairCellClaims> | undefined;
    const conflictPolicy = d.conflictRoute === undefined ? loadConflictRoutePolicy() : d.conflictRoute;
    const decidePol = d.decidePolicy ?? null;
    const useFactsFanout = !!d.factsDesk && !d.dry && decidePol?.mode !== 'inline';
    const factsOut: FactsFanoutSummary = { collected: 0, submitted: 0, reused: 0, retried: 0, pending: 0, failed: 0, p0First: 0, reduced: 0 };
    const factsCache = useFactsFanout ? readFactsCache(d.stateRoot) : null;
    const factsFailedTerminal = new Map<string, string>();
    const openFactKeys = new Set<string>();
    if (useFactsFanout && factsCache) {
      try {
        const collectedJobs = d.factsDesk!.collect();
        factsOut.collected = collectedJobs.length;
        for (const j of collectedJobs) {
          const k = factsCacheKey(j.pr, j.head, j.fp);
          if (j.facts) factsCache.entries[k] = j.facts;
          else if (j.status === 'failed') factsFailedTerminal.set(k, j.why ?? 'fact gathering failed');
        }
      } catch { /* fail-open: next tick collects */ }
      try {
        for (const o of d.factsDesk!.open()) openFactKeys.add(factsCacheKey(o.pr, o.head, o.fp));
      } catch { /* fail-open */ }
    }
    const receiptFpMemo = new Map<string, string>();
    const receiptFpOf = inc
      ? (prNumber: number, head: string): string => {
          const key = `${prNumber}:${head}`;
          if (receiptFpMemo.has(key)) return receiptFpMemo.get(key)!;
          const fp = (() => { try { return inc.receiptFingerprint(prNumber, head); } catch { return ''; } })();
          receiptFpMemo.set(key, fp);
          return fp;
        }
      : () => '';
    steps.mark('repair-facts');
    if (finishDesk?.submitHeadMove && finBook && finisherDeskReadable && deskOpenReadable) {
      try {
        const busyHere = (p: PrInfo): boolean => trainBoarded.has(p.number) || activeFinisherPrs.has(p.number) || deskOpenPrs.has(p.number) || !!vetoFor(d, holds, p);
        const ours = moveLine();
        for (const n of finishDesk.headMoves?.() ?? []) moving.add(n); // the short clock may have handed out more since this tick began
        // the short clock has the line: nothing is handed out here, and this tick decides nothing about a pull request that waits in it
        if (!ours) { for (const p of prs) if (eligibleMove(p) && !busyHere(p)) moving.add(p.number); }
        else try {
          const order = headMoveOrder(d);
          queueHeadMoves(d.stateRoot, prs, now.getTime(), moving, busyHere, finishDesk.submitHeadMove, curMainSha, order.green, order.priority);
        } finally { ours(); }
      } catch (e) { finishStatus.errors.push(String(e)); }
    }
    for (const n of moving) activeFinisherPrs.add(n);
    const ordered0 = (d.order ?? landOrder)(prs.filter(p => !moving.has(p.number)), rows, now.getTime());
    // LAND-DECIDE-BUDGET-MEMO → LAND-DECIDE-BUDGET-STARVATION (12-12 10Z: 57 of 100 decisions «decide budget 180 s spent» · the parked
    // tail went first and was mostly no-receipt / RED re-measures, so a GREEN car behind it parked again): under a decide budget the
    // cars that can land go first (decideBudgetRank 0), then the budget-parked tail, the longest parked first (LAND-DECIDE-HOLD-CHANGED-
    // COST · #44677 — deferred = decided soon, never starved), then other re-measures, the cache hits last (never parked · their fixed
    // cost must not eat the budget). Stable inside a rank (the land order holds).
    // LAND-DECIDE-HOLD-CHANGED-COST: the incident state is one file for the whole tick — read once (it was read per PR · a corrupt read
    // also recorded one incident.read-failed row per PR).
    const incidentInspection = inspectActiveIncidentState(d.stateRoot);
    const incidentFp = !incidentInspection.ok
      ? `corrupt:${incidentInspection.error}`
      : incidentInspection.state
        ? `${incidentInspection.state.id}:${incidentInspection.state.frozen.land}:${incidentInspection.state.emergencyCells.join(',')}`
        : '';
    const reviewIndependent = d.decideReviewIndependent?.length ? new Set(d.decideReviewIndependent) : null;
    // LAND-DECIDE-BUDGET-STARVATION (#45701 review r2): the hold-fingerprint inputs are read once per PR ⊕ head and shared by the budget
    // order and the pass, so the order sees the pass's own dirty rule (a hold-only move is a re-measure, not a cache hit) at no extra read.
    const extHoldMemo = new Map<string, string>();
    const extHoldFpOf = (p: PrInfo): string => {
      const k = `${p.number}:${p.head}`; let v = extHoldMemo.get(k);
      if (v === undefined) { v = inc?.holdFingerprint ? (() => { try { return inc.holdFingerprint!(p.number, p.head); } catch { return ''; } })() : ''; extHoldMemo.set(k, v); }
      return v;
    };
    const rhMemo = new Map<string, string>();
    const rhFpOf = (p: PrInfo): string => {
      const k = `${p.number}:${p.head}`; let v = rhMemo.get(k);
      if (v === undefined) { v = inc && d.reviewHoldFp ? (() => { try { return d.reviewHoldFp!(p); } catch { return 'rh:error'; } })() : ''; rhMemo.set(k, v); }
      return v;
    };
    const holdFpsOf = (p: PrInfo, baseFp: string): { holdFp: string; holdFpNoReview: string } => {
      if (!inc) return { holdFp: '', holdFpNoReview: '' };
      const ext = extHoldFpOf(p); const rh = rhFpOf(p);
      // TEMP-HQ-SECURITY-ADVISORY: a security-4 PR re-decides when the switch flips (a cached review-required / land must not outlive it).
      const secFp = secRev && security4Hits(p.files).length ? `secrev:${secRev.advisory ? 'advisory' : 'blocking'}` : '';
      const unreadableFp = holdsUnreadable(holds) ? 'holds:unreadable' : '';
      return {
        holdFp: prHoldFingerprint(holds[String(p.number)], [ext, incidentFp, unreadableFp, secFp, rh, baseFp].filter(Boolean).join('|')),
        // without the review-hold part, but with its explicit held mark (decided before the receipt · #45701 review r1)
        holdFpNoReview: prHoldFingerprint(holds[String(p.number)], [ext, incidentFp, unreadableFp, secFp, reviewHeldPart(rh), baseFp].filter(Boolean).join('|')),
      };
    };
    const forceDirtyOf = (p: PrInfo, prev: DecideCacheEntry | undefined): boolean =>
      (prev?.cls === 'receipt-security-repair' && !isParkedRepairWhy(prev.why)) || prev?.cls === 'focused-unreadable' || (landedPrs.has(p.number) && d.mode === 'live' && prev?.action !== 'skip');
    const mainIndependent = d.decideMainIndependent?.length ? new Set(d.decideMainIndependent) : null;
    // REVIEWED-FIRST (12-25: 586 of 614 PRs were put off tick after tick, and 116 of them had a clear review and no clash and nobody asked for their check,
    // while the sixteen checks of a tick went to PRs that had waited longer, some of them ten days old): of what waits, the PR whose review of this very
    // head found nothing to fix goes first, the held one last. The order only: every receipt, hold and review is read as before.
    // Real reviews of 987 open PRs on HQ under a load of 97: 0.7 s together. Slower than the limit, and those not asked yet wait their turn as before.
    const reviewedClear = new Set<number>(), readTill = budgetClock() + REVIEWED_FIRST_READ_MS;
    if (decideBudgetMs !== null && inc && d.terra) for (const p of ordered0) {
      if (budgetClock() >= readTill) break;
      if (p.state !== 'OPEN' || p.draft || holds[String(p.number)]) continue;
      try { const v = d.terra(p.number, p.head); if (v && v.verdict.toUpperCase() !== 'FAIL' && !v.mustFix?.length && !v.securityFindings.length) reviewedClear.add(p.number); } catch { /* unread: it waits its turn as before */ }
    }
    const budgetOrdered = decideBudgetMs === null || !inc || !prevCache ? ordered0 : (() => {
      const parkedSince = (pr: PrInfo): number | null => {
        const last = notSeenRow(rowsOf(pr.number), pr.number, pr.head);
        if (!last) return null;
        const t = Date.parse(last.at); return Number.isFinite(t) ? t : null;
      };
      const ranked = ordered0.map((pr, i) => {
        const p = parkedSince(pr);
        const prev = prevCache.entries[String(pr.number)];
        // a cache hit only when the pass's own dirty rule says so (#45701 review r1·r2): meta · hold · finisher · main — main read from
        // the one log read only (LAND-DECIDE-BUDGET-MEMO · an unread sha ranks as a re-measure · no new diff for the order). A stacked
        // PR's base fingerprint is resolved in the pass (#45701 review r3): it ranks as a re-measure (its reuse, if any, costs nothing).
        const unchanged = (() => {
          if (!prev || prev.head !== pr.head) return false;
          if (pr.base !== 'main') return false; // the base fingerprint is resolved in the pass — a stacked PR is never ranked as a hit
          const fps = holdFpsOf(pr, '');
          return classifyPrDirtyReason({
            pr, prev, metaHash: prMetaHash(pr), receiptFp: receiptFpOf(pr.number, pr.head), holdFp: fps.holdFp, mainSha: curMainSha,
            mainChangedFiles: () => (prev.mainSha ? (prev.mainSha === curMainSha ? new Set<string>() : mainDiffMemo.get(prev.mainSha) ?? null) : null),
            finisherChanged: activeFinisherPrs.has(pr.number) || settledFinisherPrs.has(pr.number),
            forceDirty: forceDirtyOf(pr, prev),
            ...(mainIndependent ? { mainIndependent } : {}),
            ...(reviewIndependent ? { reviewIndependent, holdFpNoReview: fps.holdFpNoReview } : {}),
          }) === null;
        })();
        const r = decideBudgetRank({ pr, prev, receiptFp: receiptFpOf(pr.number, pr.head), parked: p !== null, docsOnly: isDocOnly(pr.files), unchanged });
        const clear = reviewedClear.has(pr.number);
        return { pr, i, r: clear && r === 2 ? 1 : r, c: clear ? 0 : holds[String(pr.number)] ? 2 : 1, p: p ?? Number.POSITIVE_INFINITY };
      });
      return ranked.sort((a, b) => a.r - b.r || (a.r <= 1 ? a.c - b.c : 0) || (a.r <= 1 && a.p !== b.p ? (a.p < b.p ? -1 : 1) : 0) || a.i - b.i).map(x => x.pr);
    })();
    const p0Pattern = decidePol?.p0Pattern ?? d.orderPriority ?? null;
    // LAND-DECIDE-P0-FIRST (12-10 21:3x KST P0 · #45113 the train-unblock fix decided «land» at 12:23Z, then «decide budget 180 s
    // spent» at 12:37Z behind 300+ older budget parks): p0-first ordering ran in fanout mode only, and decide has been inline since
    // LAND-DECIDE-INLINE-EMERGENCY (11:0x) — a p0 PR queued behind every budget park. p0 goes first in both modes (stable partition).
    const pushed = finishDesk ? new Set(budgetOrdered.filter(smartMergePregate)) : new Set<PrInfo>();
    const readyOrder = pushed.size ? [...pushed, ...budgetOrdered.filter(p => !pushed.has(p))] : budgetOrdered;
    const priorityOrdered = p0Pattern ? orderDecideFanout(readyOrder, p0Pattern) : readyOrder;
    const docsFastPath = (p: PrInfo): boolean => decideBudgetMs !== null && !!p0Pattern
      && isPriority(p, p0Pattern) && p.state === 'OPEN' && !p.draft
      && p.base === 'main' && !p.crossRepo && isDocOnly(p.files);
    // A same-head GREEN documentation car should not lose the budget to another p0 car.
    // This only changes ordering: the normal receipt, hold and security checks still run.
    const hasGreenReceipt = (p: PrInfo, fp: string): boolean => {
      const marker = `g:${p.number}-${p.head.slice(0, 12)}-`;
      return fp.includes(`|${marker}`) || fp.includes(`,${marker}`);
    };
    const firstP0 = (p: PrInfo): boolean => p0Pattern !== null && isPriority(p, p0Pattern)
      && (pushed.has(p) || (docsFastPath(p) && hasGreenReceipt(p, receiptFpOf(p.number, p.head))));
    const ordered = decideBudgetMs !== null && inc
      ? [...priorityOrdered.filter(firstP0), ...priorityOrdered.filter(p => !firstP0(p))]
      : priorityOrdered;
    if (useFactsFanout && p0Pattern) factsOut.p0First = ordered.filter(p => isPriority(p, p0Pattern)).length;
    out.orderBasis = orderBasis(ordered, rows, now.getTime(), d.orderPriority ?? null);
    // Reserve two thirds of the decision budget from main-only rechecks and
    // give P0 docs their own bounded allowance, even after the general budget
    // expires. The observed cost prevents starting another known slow recheck
    // that would exceed the allowance; a synchronous probe already underway
    // finishes normally.
    const workBudgetMs = decideBudgetMs === null ? Infinity : decideBudgetMs / 3;
    let repeatMs = 0;
    let longestRepeatMs = 0;
    let docsMs = 0;
    const chargeRepeat = (ms: number): void => {
      repeatMs += ms;
      longestRepeatMs = Math.max(longestRepeatMs, ms);
    };
    const decideMsByPr: Array<{ pr: number; ms: number; why: string }> = [];
    // LAND-PARKED-READS-BOUNDED (12-23: a tick with a budget of 180 s ran 735 s · 357 put-off PRs still read 1.6 s of receipts each): a
    // put-off PR reads its receipts only when a pregate could still be asked for it, and all of them together for one work share at most.
    // A tick that ran out of that time leaves the PR it read last; the next one goes on behind it, so slow reads at the front never keep
    // the tail from its turn. A tick that reached the end starts at the front again.
    let parkedReadMs = 0, lastRead = 0, readsCut = false;
    const turnFile = join(landHome(d.stateRoot), 'parked-read-turn.json');
    let turnAfter = 0; try { turnAfter = Number((JSON.parse(readFileSync(turnFile, 'utf8')) as { after?: number }).after) || 0; } catch { /* the front */ }
    if (!ordered.some(p => p.number === turnAfter)) turnAfter = 0;
    const rankOf = new Map(ordered.map((p, i) => [p.number, i]));
    const turnReached = (n: number): boolean => rankOf.get(n)! > rankOf.get(turnAfter)!;
    // Receipt supply must not request work for a head already known to be blocked.
    const supplyBlocked = (p: PrInfo): boolean => {
      if (p.state !== 'OPEN' || p.draft || p.headMove === 'CONFLICTING' || holdWithNote(p)) return true;
      const review = reviewHoldOf(d, p, null);
      return !!review && !review.admit && (review.cls === 'held' || review.cls === 'review-fail');
    };
    const mayStillAsk = (p: PrInfo): boolean => {
      let open = null; try { open = rehome!.open(p.number, p.head); } catch { /* the ask below reports it */ }
      if (open) return true;
      if (rehomeOut.requested >= rehome!.perTickMax || parkedReadMs >= workBudgetMs) { readsCut = true; return false; }
      const first = reviewedClear.has(p.number); // it stands in front in every tick, so the turn of the others neither stops it nor moves
      if (!first && turnAfter && !turnReached(p.number)) return false;
      if (!first) lastRead = p.number;
      const t = budgetClock(), red = !!d.receipt(p.number, p.head)?.red;
      parkedReadMs += Math.max(0, budgetClock() - t);
      return !red;
    };
    const progress = prevCache && !d.dry && !d.synthetic && ordered.length
      ? decideProgress(landHome(d.stateRoot), ordered.filter(p => !proposals.has(p.number) && !repairOff.has(p.number)),
        prevCache.entries, at, budgetClock, noteRecordErr)
      : null;
    steps.mark('order');
    decideStart = budgetClock();
    for (const pr0 of ordered) {
      beat();
      const prStartedAt = budgetClock();
      let pr = pr0;
      if (proposals.has(pr.number)) continue;
      const offRow = repairOff.get(pr.number);
      if (offRow && !d.synthetic) {
        const off = offRow.why;
        reasons.set(pr.number, off);
        const classified = repairOffClassDecision(offRow);
        if (classified) {
          out.decisions.push({ pr: pr.number, head: pr.head, action: 'skip', cls: classified.cls, why: off, next: classified.next });
          continue;
        }
        // LAND-AUTOFIX-ON-MERGE-CONFLICT: main is merged and real code conflicts are left → merge-conflict · a LAND-REPAIR cell with
        // the file list (repair-cell pass) · or, an old PR with many conflicting files, one close-proposal card. One ledger row per change.
        // GitHub updatedAt includes later discussion too, so it can only delay promotion after a push.
        // A missing or corrupt lease ledger is not evidence that the author is gone.
        let orphan;
        if (offRow.state === 'rework' && conflictPolicy?.orphanAuthor && pr.updatedAt && pr.author.trim()) {
          writers ??= readRepairCellClaims({ stateRoot: d.stateRoot, nowMs: now.getTime() });
          if (writers.activeSeats && !writers.activeSeats.has(pr.author.trim().toUpperCase()) && !writers.claims.has(pr.number)) {
            orphan = { lastPushAt: pr.updatedAt, lease: 'absent' as const };
          }
        }
        const route = routeConflict({ ...(orphan ? { orphan } : {}), files: conflictFilesOf(offRow.detail), ...(pr.createdAt ? { createdAt: pr.createdAt } : {}), nowMs: now.getTime() }, conflictPolicy);
        const why = (route.kind === 'rebuild-goal' ? route.why : `${off} · ${route.why}`).slice(0, 600);
        const next: NextAction = route.kind === 'close-proposal' ? { owner, action: CLOSE_PROPOSAL_ACTION }
          : route.kind === 'rebuild-goal' ? { owner, action: REBUILD_ACTION }
          : { owner: 'author', action: offRow.state === 'needs-rebuild' ? 'rebuild on a new branch from main or close (the repair lane gave up on this head · REPAIR-LANE-STOP-AFTER-N)'
            : offRow.state === 'unrepairable' ? 'revise the PR change (the repair lane could not resolve this head)' : 'rework the semantic conflict (repair lane case · LAND-REPAIR cell)' };
        out.decisions.push({ pr: pr.number, head: pr.head, action: 'skip', cls: 'merge-conflict', why, next });
        const prevOff = lastFor(rowsOf(pr.number), pr.number, pr.head, 'decision');
        if (!prevOff || prevOff.action !== 'skip' || prevOff.cls !== 'merge-conflict' || prevOff.next?.action !== next.action) {
          row({ pr: pr.number, head: pr.head, event: 'decision', action: 'skip', cls: 'merge-conflict', why, next });
        }
        if (route.kind === 'close-proposal' && live && !rowsOf(pr.number).some(r => r.event === 'aging' && r.pr === pr.number && r.head === pr.head && r.stage === 'close-proposal')) {
          const roles = d.prAging?.closeProposal.cardTo ?? ['author', 'landing-owner'];
          const to = [...new Set(roles.map(r => (r === 'author' ? pr.author || owner : owner)))];
          for (const t of to) { try { d.post(t, conflictCloseCard(pr, route)); } catch { /* the row below still marks it · one failed mail must not stop the tick */ } }
          row({ pr: pr.number, head: pr.head, event: 'aging', stage: 'close-proposal', to, why: route.why });
        }
        continue;
      }
      // LAND-STACK-BASE-WAIT + STACK-AUTO-RETARGET:
      //  - base OPEN → wait `waits-on-base #N` (never refuse, never refusal incident)
      //  - base MERGED → auto-retarget to main + smart-merge rebuild onto main
      //  - base CLOSED (unmerged) → wait `waits-on-base #N closed` + close-candidate card
      let basePr: BasePrInfo | null = null;
      if (pr.base !== 'main' && pr.state === 'OPEN' && !pr.draft) {
        basePr = resolveBasePr(pr);
        if (basePr.state === 'MERGED') {
          const r = live && d.retargetToMain ? d.retargetToMain(pr) : null;
          if (!live || r?.ok) {
            finOut.push({ pr: pr.number, head: pr.head, kind: 'retarget', state: live ? 'retargeted' : 'would-run', why: `base ${pr.base} merged → main` });
            if (live) row({ pr: pr.number, head: pr.head, event: 'decision', action: 'wait', cls: 'waits-on-base', why: `retargeted ${pr.base} → main (base merged)` });
            // SMART-MERGE: the child still carries the parent's original commits — rebuild only its own onto main.
            if (d.smartMerge && d.finisher && !pr.crossRepo && pr.headRef) {
              const ph = basePr.head ?? (() => { try { return d.smartMerge!.mergedBaseHead(pr); } catch { return null; } })();
              cands.push({ pr: { ...pr, base: 'main' }, kind: 'rebuild', need: 'receipt', ...(parentHeads(ph ? [ph] : []) ? { parentHeads: parentHeads(ph ? [ph] : []) } : {}) });
              // The old head still carries the parent's commits: never land it — the rebuilt head is judged next tick.
              reasons.set(pr.number, 'wait · rebuild after retarget');
              out.decisions.push({ pr: pr.number, head: pr.head, action: 'wait', cls: 'waits-on-base', why: 'rebuild onto main after retarget', next: { owner: 'land-graph', action: 'finisher rebuild' } });
              continue;
            }
            pr = { ...pr, base: 'main' };
            basePr = null;
          } else finOut.push({ pr: pr.number, head: pr.head, kind: 'retarget', state: 'busy', why: `retarget failed: ${r?.why ?? 'no retarget dep'}` });
        }
      }
      let receipt: Receipt | null = null;
      let baselineDiff: BaselineDiff | null = null;
      let dec: Decision;
      let refusalCtx: string;
      let decidedLand: boolean;

      const prevEntry = prevCache?.entries[String(pr.number)];
      const metaHash = inc ? prMetaHash(pr) : '';
      const receiptFp = receiptFpOf(pr.number, pr.head);
      // LAND-DECIDE-BUDGET-STARVE (12-09 실측: 40 stacked PRs were «forced» every tick · 22 forced re-measures ate the 180 s budget
      // before 227 dirty PRs got a turn): a stacked PR re-decides when its base PR's state or head moves, not on every tick.
      const baseSha = pr.base === 'main' ? curMainSha : openByHeadRef.get(pr.base)?.head ?? null;
      const baseFp = basePr ? `base:${JSON.stringify(basePr)}:${baseSha ?? 'unknown'}` : '';
      // LAND-TRAIN-HOLD-REVIEW-REQUIRED: a new review / waiver / hold mark re-decides the PR (a cached land must not outlive a FAIL) ·
      // LAND-DECIDE-BUDGET-STARVATION: holdFpNoReview tells a review-only move apart (holdFpsOf · read once per PR ⊕ head).
      const { holdFp, holdFpNoReview } = holdFpsOf(pr, baseFp);
      const key = String(pr.number);
      const dirtyReason = progress?.headDirty(key) && !forceDirtyOf(pr, prevEntry)
        ? (prevEntry ? 'head-changed' : 'cache-miss')
        : inc ? classifyPrDirtyReason({
          pr,
          prev: prevEntry,
          metaHash,
          receiptFp,
          holdFp,
          mainSha: curMainSha,
          mainChangedFiles: () => mainChangedSince(prevEntry?.mainSha ?? null),
          finisherChanged: activeFinisherPrs.has(pr.number) || settledFinisherPrs.has(pr.number),
          forceDirty: forceDirtyOf(pr, prevEntry),
          ...(mainIndependent ? { mainIndependent } : {}),
          ...(reviewIndependent ? { reviewIndependent, holdFpNoReview } : {}),
        })
        : 'forced';

      // LAND-TICK-INFLIGHT-SERIAL-HOLD (12-07 실측: one tick decided 6 lands at 09:57Z, then spent 30 min re-measuring the rest —
      // 1,817 s decide · 19 lands deferred · no decision row until 10:43Z): a PR whose re-measure would be paid (a) while its land
      // is still in flight, or (b) after the decide budget is spent, is not measured this tick. (a) waits «land in flight» as the
      // full pass would (nothing can land it) · (b) keeps its cache entry and is re-decided by the next tick (2-min cooldown) —
      // no land, no refusal, no gate skipped: the tick just ends so decisions keep flowing while merges run on the desk.
      const mainOnlyRecheck = dirtyReason === 'main-touched-files';
      const docs = docsFastPath(pr);
      const fastDocs = docs && docsMs < workBudgetMs;
      // DECIDE-LOOKS-AT-EVERY-PR: with no receipt of any head on disk the answer costs nothing to read, so the time others used never puts it off.
      const noReceipt = !!d.heldBeforeReceipt && receiptFp.startsWith('verified-receipts|') && !/[|,][gr]:/u.test(receiptFp);
      const recordMeasurement = (pureDec: Decision): void => {
        const ms = Math.max(0, budgetClock() - prStartedAt);
        if (fastDocs) docsMs += ms;
        if (noReceipt && overDecideBudget()) unreceiptedMs += ms;
        if (!inc || !dirtyReason) return;
        const same = prevEntry?.head === pr.head && prevEntry.action === pureDec.action && prevEntry.cls === pureDec.cls;
        if (same) {
          incSameVerdict++;
          if (mainOnlyRecheck) chargeRepeat(ms);
        }
        incRemeasured.push({ pr: pr.number, reason: dirtyReason, prevCls: prevEntry?.cls ?? null, cls: pureDec.cls ?? null, same });
      };
      if (dirtyReason) progress?.mark(key);
      const repeatBudgetSpent = mainOnlyRecheck && (repeatMs >= workBudgetMs || repeatMs + longestRepeatMs > workBudgetMs);
      if (!d.dry && !(inc && dirtyReason === null && prevEntry)) {
        const flying = deskOpenPrs.has(pr.number) || (d.mode === 'live' && !landingResolved(pr.number, pr.head));
        const parked = flying ? 'land in flight'
          : repeatBudgetSpent ? 'decide budget repeat measurement cap spent · re-decide next tick'
          : docs && !fastDocs ? 'decide budget P0 docs allowance spent · re-decide next tick'
          : !fastDocs && !(noReceipt && unreceiptedMs < workBudgetMs) && overDecideBudget() ? `decide budget ${Math.round(decideBudgetMs! / 1000)} s spent · re-decide next tick`
          : null;
        if (parked) {
          if (!flying) { deferredDecides++; if (reviewedClear.has(pr.number)) deferredClear++; }
          // LAND-SUPPLY-BUDGET-PARKED (12-10 13:5x KST 실측: 3 heads pushed 02:4xZ (#44739 · #44688 · #44714 — conflicts resolved,
          // MERGEABLE) and #45002 parked «decide budget spent» tick after tick (168 deferred/tick · one tick per ~45 min) with NO
          // same-head receipt: the LAND-30 supply below sits behind the decide, so nobody asked a pregate and the lane idled).
          // A head already budget-parked by an earlier tick, OPEN · ready · base main, with no same-head receipt at all (GREEN or
          // RED) gets its one pregate-light here — the same desk identity (pr ⊕ head · spent after it) and per-tick cap as the supply.
          let parkedWhy = parked;
          const prevPark = flying ? null : notSeenRow(rowsOf(pr.number), pr.number, pr.head);
          if (prevPark) notSeenTwice.push(pr.number);
          const h12 = `${pr.number}-${pr.head.slice(0, 12)}-`;
          if (rehome && !(finishDesk && smartMergePregate(pr)) && (prevPark || reviewedClear.has(pr.number)) && pr.state === 'OPEN' && !pr.draft && freshForSupply(pr)
            && pr.base === 'main' && !pr.crossRepo && checkSupplyAllowed(pr) && receiptFp.startsWith('verified-receipts|')
            && !receiptFp.includes(`g:${h12}`) && !receiptFp.includes(`r:${h12}`)
            && !supplyBlocked(pr) && mayStillAsk(pr)) {
            const rh = await rehomeCurrent(rehome, pr.number, pr.head, rehomeOut.requested,
              async () => checkSupplyHead(pr.number), undefined, 'receipt supply: no same-head receipt · decide budget parked');
            if (rh.action === 'skipped') parkedWhy = `${parked} · ${rh.why}`;
            else if (rh.action === 'in-flight') parkedWhy = `${parked} · in-flight ${rh.key}`; // no status: one row per job, not one per step of it
            rehomeOut.outcomes.push(rh);
            if (rh.action === 'requested') rehomeOut.requested++;
          }
          if (inc && prevEntry) nextCacheEntries[String(pr.number)] = prevEntry; // unchanged: the next tick still sees it dirty
          const next: NextAction = { owner: 'land-graph', action: 'retry next tick' };
          reasons.set(pr.number, `wait · ${parkedWhy}`);
          out.decisions.push({ pr: pr.number, head: pr.head, action: 'wait', why: parkedWhy, next });
          decideMsByPr.push({ pr: pr.number, ms: Date.now() - prStartedAt, why: `${dirtyReason ?? 'reused'} · parked` });
          // Each budget-parked pass records its own deferral; a repeated wait is still a new observation.
          if (!flying) {
            // a PR nobody had time for is not a decision
            row({ pr: pr.number, head: pr.head, event: 'not-seen', why: parkedWhy, next });
          } else {
            // a land in flight is a decision
            const prevF = lastFor(rowsOf(pr.number), pr.number, pr.head, 'decision');
            if (!prevF || prevF.action !== 'wait' || prevF.why !== parkedWhy || prevF.cls || prevF.next?.owner !== next.owner || prevF.next?.action !== next.action) {
              row({ pr: pr.number, head: pr.head, event: 'decision', action: 'wait', why: parkedWhy, next });
            }
          }
          continue;
        }
      }
      if (dirtyReason) progress?.begin(key);
      if (inc && dirtyReason === null && prevEntry) {
        incReused++;
        receipt = prevEntry.receipt;
        baselineDiff = prevEntry.baselineDiff;
        dec = {
          action: prevEntry.action,
          ...(prevEntry.cls ? { cls: prevEntry.cls } : {}),
          why: prevEntry.why,
          ...(prevEntry.lane ? { lane: prevEntry.lane } : {}),
          ...(prevEntry.card ? { card: prevEntry.card } : {}),
        };
        refusalCtx = prevEntry.refusalCtx;
        if (dec.action === 'land') {
          const ordering = await orderedAfter(pr, listedPrNow);
          if (ordering) dec = ordering;
        }
        decidedLand = dec.action === 'land';
        // the reused entry carries this tick's hold fingerprints (a review-only move on a review-independent verdict is absorbed here)
        nextCacheEntries[String(pr.number)] = { ...prevEntry, mainSha: curMainSha, holdFp, holdFpNoReview };
      } else if (!fastDocs && useFactsFanout && factsCache && (pr.base === 'main' || baseSha !== null) && !(landedPrs.has(pr.number) && d.mode === 'live') && pr.state === 'OPEN' && !pr.draft) {
        const fp = factsInputFingerprint({ pr, mainSha: curMainSha, baseSha, metaHash, receiptFp, holdFp });
        const fKey = factsCacheKey(pr.number, pr.head, fp);
        const cachedFacts = factsCache.entries[fKey];
        if (!cachedFacts) {
          const isP0 = p0Pattern ? isPriority(pr, p0Pattern) : false;
          let parkWhy = 'facts gathering on gate-desk (fanout)';
          if (!openFactKeys.has(fKey)) {
            const dispatchStart = budgetClock();
            try {
              const polForSubmit = decidePol ?? {
                mode: 'fanout' as const,
                jobKind: 'land-facts',
                excludeHq: true,
                excludeFleet: false,
                excludeRoles: ['hq'],
                p0Pattern: p0Pattern ?? /(?:^|\b)p0\b/iu,
                priorityMode: 'p0-first' as const,
                failRetries: 1,
                budgetScope: 'distribute-and-collect' as const,
              };
              const sub = d.factsDesk!.submit({ pr, fp, mainSha: curMainSha, baseSha, p0: isP0, policy: polForSubmit });
              if (sub.retryQueued) {
                factsOut.retried++; factsOut.submitted++;
                parkWhy = `facts gathering retry (${sub.key})`;
              } else if (sub.terminal && sub.status === 'failed') {
                factsOut.failed++;
                parkWhy = `facts gathering failed (${factsFailedTerminal.get(fKey) ?? sub.key})`;
              } else if (sub.reused) {
                factsOut.reused++;
              } else {
                factsOut.submitted++;
              }
            } catch (e) {
              factsOut.failed++;
              parkWhy = `facts desk submit failed (${String(e).slice(0, 120)})`;
            } finally {
              // Worker execution consumes the desk's budget. Charge synchronous
              // dispatch here, since its eventual verdict is still unknown.
              if (mainOnlyRecheck) chargeRepeat(Math.max(0, budgetClock() - dispatchStart));
            }
          } else {
            factsOut.reused++;
          }
          factsOut.pending++;
          if (inc && prevEntry) nextCacheEntries[String(pr.number)] = prevEntry;
          const next: NextAction = { owner: 'land-graph', action: 'retry next tick' };
          reasons.set(pr.number, `wait · ${parkWhy}`);
          out.decisions.push({ pr: pr.number, head: pr.head, action: 'wait', why: parkWhy, next });
          decideMsByPr.push({ pr: pr.number, ms: Math.max(0, budgetClock() - prStartedAt), why: 'fanout · parked' });
          continue;
        }
        const holdNow = holdWithNote(pr) ?? (cachedFacts.git ? null : cachedFacts.hold);
        const localFacts = collectFactsAtHq(cachedFacts, pr, d, {
          mainSha: curMainSha, fp, hold: holdNow, basePr, now,
          reviewHoldOf: (p, r) => reviewHoldOf(d, p, r),
        });
        receipt = localFacts.receipt;
        baselineDiff = localFacts.baselineDiff ?? null;
        const pureDec = decide(toDecideFacts(localFacts, {
          pr,
          ...contractUnknownOf(d, pr),
          hold: holdNow,
          basePr: basePr ?? cachedFacts.basePr ?? null,
          ...(secRev ? { securityReview: secRev } : {}),
          landedBefore: landedPrs.has(pr.number) && d.mode === 'live',
          ...(d.cardSeat ? { cardSeat: d.cardSeat } : {}),
          ...(d.org ? { org: d.org } : {}),
        }));
        dec = pureDec;
        factsOut.reduced++;
        refusalCtx = refusalContext(pr, receipt, baselineDiff);
        recordMeasurement(pureDec);
        if (inc) {
          nextCacheEntries[String(pr.number)] = {
            pr: pr.number,
            head: pr.head,
            base: pr.base,
            draft: pr.draft,
            state: pr.state,
            metaHash,
            receiptFp,
            holdFp,
            holdFpNoReview,
            mainSha: curMainSha,
            action: pureDec.action,
            ...(pureDec.cls ? { cls: pureDec.cls } : {}),
            why: pureDec.why,
            ...(pureDec.lane ? { lane: pureDec.lane } : {}),
            decidedLand: pureDec.action === 'land',
            receipt,
            baselineDiff,
            refusalCtx,
            ...(pureDec.card ? { card: pureDec.card } : {}),
            decidedAt: at,
          };
        }
        if (dec.action === 'land') {
          const ordering = await orderedAfter(pr, listedPrNow);
          if (ordering) dec = ordering;
        }
        decidedLand = dec.action === 'land';
      } else {
        if (inc && dirtyReason) {
          incEvaluated++;
          incReasons[dirtyReason] = (incReasons[dirtyReason] ?? 0) + 1;
        }
        receipt = d.receipt(pr.number, pr.head);
        const focused = receipt && !receipt.disagreeingGreenHost && receipt.focused.length && !(receipt.grade === 'L0' && receipt.focusedExit == null) ? d.focused(receipt) : null;
        const failing = !!focused && typeof focused === 'object' && ('swept' in focused ? focused.exit !== 0 : focused.fail > 0);
        baselineDiff = failing && d.baselineDiff ? d.baselineDiff(pr.number, pr.head) : null;
        const facts: Facts = {
          pr, receipt, olderReceiptHead: receipt ? null : d.olderReceiptHead(pr.number, pr.head), focused,
          hold: holdWithNote(pr), security: d.security(pr.number, pr.head), ...(d.org ? { org: d.org } : {}),
          ...(receipt && d.terra && security4Hits(pr.files).length ? { terra: d.terra(pr.number, pr.head) } : {}),
          ...(secRev ? { securityReview: secRev } : {}),
          ...(baselineDiff ? { baselineDiff } : {}),
          ...(basePr ? { basePr } : {}),
          ...(d.reviewHold ? { reviewHold: reviewFactOf(d, pr, receipt) } : {}),
          ...contractUnknownOf(d, pr),
          landedBefore: landedPrs.has(pr.number) && d.mode === 'live', ...(d.cardSeat ? { cardSeat: d.cardSeat } : {}),
        };
        const pureDec = decide(facts);
        dec = pureDec;
        refusalCtx = refusalContext(pr, receipt, baselineDiff);
        recordMeasurement(pureDec);
        if (inc) {
          nextCacheEntries[String(pr.number)] = {
            pr: pr.number,
            head: pr.head,
            base: pr.base,
            draft: pr.draft,
            state: pr.state,
            metaHash,
            receiptFp,
            holdFp,
            holdFpNoReview,
            mainSha: curMainSha,
            action: pureDec.action,
            ...(pureDec.cls ? { cls: pureDec.cls } : {}),
            why: pureDec.why,
            ...(pureDec.lane ? { lane: pureDec.lane } : {}),
            decidedLand: pureDec.action === 'land',
            receipt,
            baselineDiff,
            refusalCtx,
            ...(pureDec.card ? { card: pureDec.card } : {}),
            decidedAt: at,
          };
        }
        if (dec.action === 'land') {
          const ordering = await orderedAfter(pr, listedPrNow);
          if (ordering) dec = ordering;
        }
        decidedLand = dec.action === 'land';
      }
      // Commit the reusable pure decision before advertising completion. Live gates still run on every reuse.
      if (progress && dirtyReason && nextCacheEntries[key]) {
        try {
          mergeSinglePrCacheEntry(d.stateRoot, nextCacheEntries[key], curMainSha, at);
          progress.finish(nextCacheEntries[key]);
        } catch (e) { noteRecordErr(`decide checkpoint failed: ${String(e).slice(0, 120)}`); }
      }
      // LAND-SINGLE-RESPECTS-HOLDS: the one gate in front of a land decision — fresh, fanout or reused from the decide cache alike — and
      // the draft skip made a visible «held: draft» row (the reason names the hold).
      if (dec.action === 'land' || (dec.action === 'skip' && dec.why === DRAFT_SKIP_WHY && pr.draft)) {
        const held = singleLaneHoldOf(pr, { drop: queueDropOf(d, pr.number), review: d.reviewHold && !pr.draft ? reviewHoldOf(d, pr, receipt) : null });
        if (held) { dec = held; decidedLand = false; }
      }
      let cellRow: NonNullable<TickResult['cells']>[number] | null = null;
      if (dec.action === 'land' && d.cellLink) {
        const m = (() => { try { return d.cellLink!(pr); } catch { return undefined; } })();
        if (m !== undefined) {
          cellRow = m === null ? { pr: pr.number, cell: null, action: 'landed-no-cell' }
            : { pr: pr.number, cell: m.id, basis: m.basis, action: m.basis === 'already' ? 'linked' : 'would-attach' };
          cells.push(cellRow);
        }
      }
      // A gate refusal on this head sticks until a new head or a new context (no preflight re-run every tick); transient ones retry.
      let { binding: gateRefusal, rejudged, gateFix } = stickyRefusal(rowsOf(pr.number), pr.number, pr.head, refusalCtx, gateFixes);
      if (dec.action === 'land' && gateRefusal?.cls === 'stale-base-revert' && gateRefusal.why?.includes('(ownership unmeasured)') && d.staleRevert && d.mode === 'live' && !d.dry) {
        const sr = checkRevert(pr, 200, true);
        if (sr && (sr.ok || !guardErrorClass(sr.why ?? ''))) {
          if (sr.ok) {
            row({ pr: pr.number, head: pr.head, event: 'decision', action: 'land', why: 'ownership remeasured: guard clear' });
            gateRefusal = undefined;
          } else {
            row({ pr: pr.number, head: pr.head, event: 'refused', cls: 'stale-base-revert', why: sr.why, ctx: refusalCtx });
            gateRefusal = { ...gateRefusal, why: sr.why };
          }
        }
      }
      if (dec.action === 'land' && rejudged) dec = { ...dec, why: `${dec.why} · re-judge: ${gateFix ? `gate fix landed since refusal ${rejudged.cls} (${gateFix.slice(0, 80)})` : `context changed since refusal ${rejudged.cls} (body/labels/receipt/hold)`}` };
      const inFlight = !landingResolved(pr.number, pr.head);
      if (dec.action === 'land' && inFlight && d.mode === 'live') dec = { action: 'wait', why: 'land in flight' };
      if (dec.action === 'land' && deskOpenPrs.has(pr.number)) dec = { action: 'wait', why: 'land in flight' }; // a desk job of this PR still runs
      if (dec.action === 'land' && trainBoarded.has(pr.number)) dec = { action: 'wait', why: 'boarded on a land train · the train lands it (TRAIN-LANE-DOUBLE-CLAIM)' };
      if (dec.action === 'land' && (!finisherDeskReadable || activeFinisherPrs.has(pr.number) || pendingRebuilds.get(pr.number) === pr.head)) dec = { action: 'wait', why: 'finisher in flight · retry after it settles' };
      if (dec.action === 'land' && gateRefusal) dec = { action: 'refuse', cls: gateRefusal.cls!, why: `gate refused this head: ${gateRefusal.why ?? ''}` };
      { const w = dec.action === 'land' ? ratchetUnmeasuredWait(rowsOf(pr.number), pr.number, pr.head, now.getTime()) : null; if (w) dec = { action: 'wait', cls: 'ratchet-unmeasured', why: w }; }
      // OUTCOME-DONE-ALARMS: «ready to land» = every gate passes for this head and no gate refusal binds it (before slots /
      // overlap / in-flight waits). 11-29: «ready 19» counted sticky gate refusals too — they are their own number now.
      if (decidedLand && !gateRefusal) readyPrs.add(pr.number);
      else if (decidedLand) gateRefusedPrs.add(pr.number);
      if (dec.action === 'land' && pr.files.some(f => touched.has(f))) dec = { action: 'wait', cls: 'main-moved-overlap', why: 'same files landed this tick' };
      if (!submitRetired && dec.action === 'land' && used >= slotCap()) dec = { action: 'wait', why: `slots ${slotCap()} full` };
      // TRAIN-MANAGER v4: past the tick budget no new land is submitted (the next tick takes it · nothing is reserved).
      if (!submitRetired && dec.action === 'land' && useDesk && overBudget()) { deferredLands++; dec = { action: 'wait', why: 'tick budget spent · next tick' }; }
      // TRAIN-DESK-NO-FALLBACK: the desk is refusing → the land waits (never runs here) · nothing reserved
      { const blocked = !submitRetired && dec.action === 'land' ? deskBlocked() : null; if (blocked) dec = { action: 'wait', why: blocked }; }
      if (dec.action === 'land') {
        const order = await checkDeclaredOrder(pr, listedPrNow);
        if (order) dec = { action: order.includes('cycle') ? 'refuse' : 'wait', why: order };
      }
      reasons.set(pr.number, `${dec.action}${dec.cls ? ` ${dec.cls}` : ''} · ${dec.why}`);
      decideMsByPr.push({ pr: pr.number, ms: Math.max(0, budgetClock() - prStartedAt), why: `${dirtyReason ?? 'reused'} · ${dec.action}` });
      if (dec.action === 'skip') continue;
      // LAND-OWNS-RECEIPT: the graph finishes mechanical last miles itself; the author card is only for what it cannot.
      const redSteps = dec.cls === 'pregate-red' && receipt?.red ? receipt.red.failed.map(s => s.name) : undefined;

      const infraRetry = dec.cls === 'no-receipt' && !!receipt?.red && redVerdict(receipt)?.kind === 'launcher-infra';
      if (redSteps && receipt) {
        redFor.set(pr.number, { dir: receipt.dir, steps: redSteps });
        if (receipt.reusedFrom) contentRedHeads.set(pr.number, receipt.reusedFrom);
      }
      const fk = d.finisher ? finishKindFor(dec.cls, { why: dec.why, noBaselineInReceipt: !!receipt && (!receipt.focusedBaseline || !Number.isSafeInteger(receipt.focusedBaseline.onMain)), ...(pr.crossRepo || !pr.headRef ? { crossRepo: true } : {}),
        ...(redSteps && !receipt?.reusedFrom ? { redSteps, autofix: !!d.finisher.autofix } : {}) }) : null;
      if (fk && (!(fk === 'pregate' || fk === 'pregate-retry') || (checkSupplyAllowed(pr) && !supplyBlocked(pr))) && !cands.some(c => c.pr.number === pr.number && c.kind === 'rebuild')) { // a rebuild moves the head first
        const ph = fk === 'refresh' ? parentHeads() : undefined;
        // Pre-running pregate while a PR still waits on declared `after:` deps or un-cleared security-4 review is speculative and yields to budget caps.
        const depOrder = fk === 'pregate' && declaredAfter(pr.body ?? '').length > 0
          ? await checkDeclaredOrder(pr, listedPrNow)
          : null;
        const depBlocked = !!depOrder && !depOrder.includes('cycle');
        // SECURITY-REVIEW-POST-LAND-ALIGN: post-land, an unreviewed security-4 path is not a reason to deprioritise its pregate.
        const secReviewPending = fk === 'pregate' && secRev?.advisory !== true && security4Hits(pr.files).length > 0 && !!d.terra && (() => {
          try { const v = d.terra!(pr.number, pr.head)?.verdict?.toLowerCase() ?? ''; return !TERRA_CLEAR.includes(v); } catch { return false; }
        })();
        const speculativePregate = depBlocked || secReviewPending;
        const recoveryFocused = !receipt?.disagreeingGreenHost && !infraRetry && (fk === 'pregate' || fk === 'pregate-retry') && receipt ? d.focused(receipt) : null;
        const rawMissing = recoveryFocused === 'unreadable' || (!!recoveryFocused && typeof recoveryFocused === 'object' && 'swept' in recoveryFocused);
        cands.push({ pr, kind: fk, need: dec.cls === 'focused-unreadable' ? 'receipt' : receipt && !receipt.red ? 'baseline' : 'receipt',
          ...(rawMissing ? { rawMissing: true } : {}),
          ...((fk === 'pregate-retry' || infraRetry) && receipt ? { avoidHost: receipt.host } : {}), ...(ph ? { parentHeads: ph } : {}),
          ...(speculativePregate ? { speculative: true } : {}),
          ...(fk === 'autofix' && receipt?.red ? { red: { dir: receipt.dir, failed: receipt.red.failed } } : {}) });
        if (fk === 'autofix') redWhy.set(pr.number, dec.why);
      }
      // LAND-RECEIPT-REHOME: stranded receipts → one re-gate on an available host · the graph owns the next move while it runs.
      // RECEIPT-REPAIR-PARK: a parked head asks no re-gate (the desk's job for it is spent) — a new receipt or head unparks it.
      const parkedRepair = dec.cls === 'receipt-security-repair' && isParkedRepairWhy(dec.why);
      if (parkedRepair && !lastFor(rowsOf(pr.number), pr.number, pr.head, 'receipt.security-parked')) {
        row({ pr: pr.number, head: pr.head, event: 'receipt.security-parked', why: dec.why });
        if (!d.dry && (d.mode === 'live' || d.cardSeat)) {
          for (const to of mailable(d.cardSeat ? [d.cardSeat] : [...new Set([pr.author || owner, owner])], 'receipt-security-repair', pr.author)) {
            try { d.post(to, `[land-graph · receipt parked] #${pr.number} @${pr.head.slice(0, 12)} — ${dec.why}`); } catch { /* the row stands */ }
          }
        }
      }
      // LAND-30-RECEIPT-SUPPLY: a ready head with no same-head receipt (none · or only an older head's) gets its one pregate-light here —
      // nobody else pregates a non-draft PR (pr-triage pregates drafts only), so it waited forever while the pregate lane idled.
      const supply = (dec.cls === 'no-receipt' || dec.cls === 'stale-head') && checkSupplyAllowed(pr) && !supplyBlocked(pr) && (freshForSupply(pr) || pr.mergeableNow === true);
      // These stale heads have one owner for receipt supply: the prioritized finisher batch.
      const prioritySupply = finishDesk && dec.cls === 'stale-head' && smartMergePregate(pr);
      const rh = rehome && !parkedRepair && !prioritySupply && !supplyBlocked(pr) && (dec.cls === 'focused-unreadable' || dec.cls === 'receipt-security-repair' || supply)
        ? await rehomeCurrent(rehome, pr.number, pr.head, rehomeOut.requested, async () => checkSupplyHead(pr.number),
          dec.cls === 'receipt-security-repair' ? dec.why : undefined,
          supply ? `receipt supply: ${dec.why}` : undefined, false, false, supply && dec.cls === 'stale-head') : null;
      if (rh) {
        rehomeOut.outcomes.push(rh);
        if (rh.action === 'requested') rehomeOut.requested++;
        if (rh.action !== 'not-stranded') dec = { ...dec, why: `${dec.why} · ${rh.why}` };
      }
      const regating = rh?.action === 'requested' || rh?.action === 'in-flight' || rh?.action === 'capped';
      const next: NextAction | null = dec.action === 'land' ? null : regating ? { owner: 'land-graph', action: 're-gate on an available host (gate desk)' } : dec.cls
        ? nextAction(dec.cls, pr, { finisher: fk, landingOwner: landRefusalRecipient(d.org), fixTo: fixFor(dec.cls, pr).to })
        : { owner: 'land-graph', action: 'retry next tick' }; // slots full · land in flight
      out.decisions.push({ pr: pr.number, head: pr.head, action: dec.action, ...(dec.cls ? { cls: dec.cls } : {}), why: dec.why, ...(next ? { next } : {}) });
      // INCIDENT-ONE-OWNER-CLOCK: a refusal a seat must act on (not the graph's own retry / finisher / waits-on-base) is a case for the writer.
      if (dec.action !== 'land' && dec.cls && dec.cls !== 'main-moved-overlap' && dec.cls !== 'waits-on-base') {
        blocked.add(pr.number);
        // LAND-NO-SPIN (d): review-required waits on the review loop (not a seat case · no author card).
        if (next && next.owner !== 'land-graph' && next.owner !== REVIEW_LOOP_OWNER) addRefusal(pr, dec.cls, fixOf(pr, dec.cls, dec.why));
      }
      if (basePr?.state === 'CLOSED' && dec.cls === 'waits-on-base' && dec.card) {
        closeCandidates.push({ pr: pr.number, head: pr.head, basePr: basePr.number, baseBranch: pr.base, to: dec.card.to, why: dec.why });
      }
      const prev = lastFor(rowsOf(pr.number), pr.number, pr.head, 'decision');
      if (!prev || notSeenRow(rowsOf(pr.number), pr.number, pr.head) || prev.action !== dec.action || prev.cls !== dec.cls || prev.next?.owner !== next?.owner || prev.next?.action !== next?.action
        || (rh?.action === 'skipped' && prev.why !== dec.why)
        // LAND-SINGLE-RESPECTS-HOLDS r2: a hold whose reason changed on the same head (queue drop → draft) is a new row — the row names the hold
        || (dec.action === 'hold' && prev.why !== dec.why)) {
        row({ pr: pr.number, head: pr.head, event: 'decision', action: dec.action, ...(dec.cls ? { cls: dec.cls } : {}), why: dec.why, ...(dec.action === 'refuse' && gateRefusal?.autoMerge ? { autoMerge: true } : {}), ...(next ? { next } : {}) });
      }
      if (dec.card && dec.cls && !fk && !regating) sendCard(pr.number, pr.head, dec.card, dec.cls, receipt?.red ? receipt.reusedFrom : undefined);
      // LAND-NO-SPIN (d): review-required goes to the review loop ONCE per PR-own diff (the receipt's patch-id · else the head).
      if (dec.cls === 'review-required' && next?.owner === REVIEW_LOOP_OWNER) {
        const pid = receipt?.patchId ?? pr.head;
        if (!rowsOf(pr.number).some(x => x.event === 'nospin.review-requested' && x.pr === pr.number && x.patch_id === pid)) {
          row({ pr: pr.number, head: pr.head, event: 'nospin.review-requested', patch_id: pid, why: dec.why.slice(0, 200), next });
        }
      }
      // LAND-NO-SPIN (c): a land on focused failures that also fail on main = baseline debt — one row per head naming its owner.
      if (dec.action === 'land' && dec.debt && !rowsOf(pr.number).some(x => x.event === 'nospin.baseline-debt' && x.pr === pr.number && x.head === pr.head)) {
        // Policy unreadable → the landing owner holds the debt (the hand-off is never skipped).
        const bd = noSpinPolicyOrNull()?.baselineDebt ?? { owner: landRefusalRecipient(d.org), cc: null };
        row({ pr: pr.number, head: pr.head, event: 'nospin.baseline-debt', to: [bd.owner, ...(bd.cc ? [bd.cc] : [])], kind: dec.debt.via,
          why: `land decided on focused failures also red on main (${dec.debt.mine} head · ${dec.debt.onMain ?? '?'} main) — not the PR's fault · debt owner ${bd.owner} (the landed row follows)`,
          next: { owner: bd.owner, action: 'fix or quarantine the main-red focused tests' } });
      }
      // Stall: ready to land but not landed for 30 min → JUD + OP once.
      const firstReady = rowsOf(pr.number).find(x => x.pr === pr.number && x.head === pr.head && x.event === 'decision' && x.action === 'land');
      if (dec.action !== 'land' && firstReady && now.getTime() - Date.parse(firstReady.at) > STALL_MIN * 60_000 && !lastFor(rowsOf(pr.number), pr.number, pr.head, 'stall')) {
        row({ pr: pr.number, head: pr.head, event: 'stall', why: dec.why });
        if (!d.dry && (d.mode === 'live' || d.cardSeat)) for (const to of mailable(d.cardSeat ? [d.cardSeat] : [owner])) d.post(to, `[land-graph · stall] #${pr.number} ready ${STALL_MIN}+ min, not landed: ${dec.why}`);
      }
      // The ready decision is enough for train intake. Never claim its paths or reserve a land job.
      if (dec.action !== 'land' || submitRetired) continue;
      if (d.mode === 'shadow' || d.dry) { used++; pr.files.forEach(f => touched.add(f)); continue; }

      // Live: re-check head and hold right before the merge (head moved / JUD hold mid-land).
      const fresh = await d.prNow(pr.number, undefined, true).catch(() => null);
      if (!fresh) { row({ pr: pr.number, head: pr.head, event: 'refused', cls: 'gh-error', why: 'pr re-read failed' }); continue; }
      if (fresh.state !== 'OPEN' || fresh.draft) { row({ pr: pr.number, head: pr.head, event: 'refused', why: `flipped to ${fresh.draft ? 'draft' : fresh.state} mid-run` }); continue; }
      if (fresh.head !== pr.head) { row({ pr: pr.number, head: pr.head, event: 'refused', cls: 'head-moved', why: `head → ${fresh.head.slice(0, 12)}` }); continue; }
      const freshOrder = await orderedAfter(fresh, d.prNow);
      if (freshOrder) {
        row({ pr: pr.number, head: pr.head, event: 'decision', action: freshOrder.action, why: freshOrder.why });
        out.decisions.push({ pr: pr.number, head: pr.head, ...freshOrder, next: { owner: 'land-graph', action: 'retry next tick' } });
        continue;
      }
      // The guard reads the re-read body (declared removals) — the refusal binds to that context.
      const ctxNow = refusalContext(fresh, receipt, baselineDiff);
      const holdNow = vetoFor(d, readHolds(d.stateRoot), fresh);
      if (holdNow) { row({ pr: pr.number, head: pr.head, event: 'refused', cls: 'held', why: holdNow }); continue; }
      // LAND-SINGLE-RESPECTS-HOLDS: a queue drop of this head written after the decision still holds it (re-read before the merge).
      const intakeHoldNow = singleLaneHoldOf(fresh, { drop: queueDropOf(d, pr.number) });
      if (intakeHoldNow) { row({ pr: pr.number, head: pr.head, event: 'refused', why: `${intakeHoldNow.why} (re-read before merge)` }); continue; }
      // Stale-base revert guard before every merge (fail closed while the guard is unmeasured).
      const sr = checkRevert(fresh, 300);
      if (!sr) continue;
      // GUARD-ERROR: a guard that could not run is not a stale-base revert — conflict → merge-conflict (finisher refresh) · else transient.
      const ge = sr.ok ? null : guardErrorClass(sr.why ?? '');
      if (ge) {
        const auto = ge === 'merge-conflict' && !!d.finisher && !pr.crossRepo && !!pr.headRef;
        row({ pr: pr.number, head: pr.head, event: 'refused', cls: ge, why: (sr.why ?? '').slice(0, 200), ctx: ctxNow, ...(auto ? { autoMerge: true } : {}) });
        if (auto) { const ph = parentHeads(); cands.push({ pr, kind: 'refresh', need: 'receipt', ...(ph ? { parentHeads: ph } : {}) }); }
        continue;
      }
      if (!sr.ok) {
        row({ pr: pr.number, head: pr.head, event: 'refused', cls: 'stale-base-revert', why: sr.why ?? 'stale-base revert', ctx: ctxNow, ...(d.smartMerge && d.finisher && !pr.crossRepo && pr.headRef && !ownOnlyRevert(sr.why) ? { autoMerge: true } : {}) });
        // A candidate is informational only. Always deliver it, including when a finisher can refresh the PR.
        sendCard(pr.number, pr.head, card('stale-base-revert', pr, [sr.why, sr.detail].filter(Boolean).join('\n'), d.cardSeat, d.org), 'stale-base-revert');
        // LAND-REFUSAL-SELF-HEAL ③: an own-diff revert is not stale base — a refresh only mints a new head; the repair cell takes it.
        if (d.smartMerge && d.finisher && !pr.crossRepo && pr.headRef && !ownOnlyRevert(sr.why)) { const ph = parentHeads(); cands.push({ pr, kind: 'refresh', need: 'receipt', ...(ph ? { parentHeads: ph } : {}) }); }
        continue;
      }
      const orderNow = await checkDeclaredOrder(fresh, n => d.prNow(n));
      if (orderNow) {
        const action: Action = orderNow.includes('cycle') ? 'refuse' : 'wait';
        out.decisions.push({ pr: pr.number, head: pr.head, action, why: orderNow });
        row({ pr: pr.number, head: pr.head, event: 'decision', action, why: orderNow });
        continue;
      }
      // LAND-CELL-LINK: attach the PR to its cell before the merge (never blocks the land).
      if (cellRow?.action === 'would-attach' && cellRow.cell && d.attachCell) {
        const a = (() => { try { return d.attachCell!(cellRow!.cell!, pr); } catch (e) { return { ok: false, why: String(e).slice(0, 120) }; } })();
        cellRow.action = a.ok ? 'attached' : 'attach-failed';
        if (a.why) cellRow.why = a.why;
      }
      // Reserve capacity and paths only once all live checks have passed. A stale
      // snapshot or new hold must not starve the next ready PR in this tick.
      // TRAIN-QUEUE-RESOLUTION-CLAIM-BUSY: the train no longer waits out this whole tick — re-read its boardings under the short
      // claim lock and write the reservation there, so a PR a train took after this tick's start is the train's (this lane yields).
      if (d.mode === 'live' && !d.dry && !d.synthetic) {
        const reserved = withClaimLock(d.stateRoot, () => {
          if (trainBoardedClaims(readTrainLedgerTail(d.stateRoot, 4000)).has(pr.number)) return false;
          row({ pr: pr.number, head: pr.head, event: 'landing' });
          return true;
        });
        if (reserved !== true) {
          const why = reserved === false ? 'boarded on a land train · the train lands it (TRAIN-LANE-DOUBLE-CLAIM)' : 'lane claim lock busy · next tick (TRAIN-QUEUE-RESOLUTION-CLAIM-BUSY)';
          out.decisions.push({ pr: pr.number, head: pr.head, action: 'wait', why });
          row({ pr: pr.number, head: pr.head, event: 'decision', action: 'wait', why });
          continue;
        }
      } else row({ pr: pr.number, head: pr.head, event: 'landing' });
      used++; pr.files.forEach(f => touched.add(f));
      // LAND-TICK-CEILING: the land command (ratchet · tsc · isolation on the merge result ≈ 5–8 min) runs after the decide
      // pass, every reserved land at once — the reservation above already keeps them on disjoint files and ≤ slots, so a
      // tick costs one land, not slots × one land (11-30 실측: 3 lands in a row = a 14–24 min tick → ceiling 12.9/h).
      const decWhy = dec.why; const decLane = dec.lane;
      // RATCHET-UNMEASURED rotation: the head's earlier unmeasured refusals rotate its lane host — same shape as tscAttempt.
      const landCtx = { ...(decLane ? { lane: decLane } : {}), baselineDiff, tscAttempt: tscTries(rowsOf(pr.number), pr.number, pr.head), ratchetAttempt: ratchetUnmeasuredRows(rowsOf(pr.number), pr.number, pr.head).length };
      // TRAIN-MANAGER v4: the land command is a GATE-DESK job (submit · never wait · the next tick collects and settles it).
      if (useDesk) {
        const nth = rowsOf(pr.number).filter(x => x.pr === pr.number && x.head === pr.head && x.event === 'landing').length; // this landing row is the nth
        try {
          const isP0 = p0Pattern ? isPriority(pr, p0Pattern) : false;
          const s = d.desk!.submit({ pr, why: decWhy, ctx: ctxNow, retry: false, n: nth, ...(decLane ? { lane: decLane } : {}), tscAttempt: landCtx.tscAttempt, ratchetAttempt: landCtx.ratchetAttempt, ...(isP0 ? { p0: true } : {}) });
          deskTried++; deskOut.submitted++; if (s.reused) deskOut.reused++;
          // the same reservation's job already ended and was collected (never re-run by the desk) → release it now, re-decided next tick
          if (s.terminal) row({ pr: pr.number, head: pr.head, event: 'refused', cls: 'land-error', why: `desk job ${s.key} already finished for this reservation · next tick re-decides` });
        } catch (e) {
          // TRAIN-DESK-NO-FALLBACK: the desk refused (kinds unreadable · ledger IO) — the reservation stays and goes to the desk again
          // after the backoff; the land never runs inside the tick (12-01: in-tick lands = 30–46 min ticks · canary stalls · livelock).
          deskFail(String(e));
          outage.pending.push({ pr: pr.number, head: pr.head, n: nth, why: decWhy, ctx: ctxNow, ...(decLane ? { lane: decLane } : {}), tscAttempt: landCtx.tscAttempt, ratchetAttempt: landCtx.ratchetAttempt, fails: 1 });
          row({ pr: pr.number, head: pr.head, event: 'decision', action: 'wait', why: `desk submit failed (${String(e).slice(0, 120)}) · reservation kept · re-submit after backoff · no land in the tick` });
        }
        continue;
      }
      landJobs.push({ pr: pr.number, head: pr.head, run: async () => {
        const res = await d.land(pr, receipt!, decWhy, landCtx).catch(e => ({ rc: 99, text: String(e) }));
        const outcome = await afterLand(pr, decWhy, ctxNow, res, { again: () => d.land(pr, receipt!, `${decWhy} · retry`, landCtx).catch(e => ({ rc: 99, text: String(e) })) });
        if (outcome === 'refused' && stickyRefusal(rows, pr.number, pr.head, ctxNow, gateFixes).binding) {
          readyPrs.delete(pr.number);
          gateRefusedPrs.add(pr.number);
        }
      } });
    }
    progress?.end();
    const nextTurn = readsCut ? lastRead || turnAfter : 0;
    if (rehome && !d.dry && !d.synthetic && nextTurn !== turnAfter) try { mkdirSync(landHome(d.stateRoot), { recursive: true }); writeFileSync(turnFile, JSON.stringify({ after: nextTurn })); } catch (e) { noteRecordErr(`parked read turn: ${String(e).slice(0, 120)}`); }
    steps.mark('loop');
    // TRAIN-DESK-NO-FALLBACK: settle the outage book — a try tick the desk refused outright (no submit taken) → streak + backoff
    // (+ the incident once at incident_after) · a tick where the desk took a land (or a try tick with the desk up and nothing held)
    // → the outage ends (its incident resolved); a land refused beside a taken one stays held and goes again next tick.
    if (useDesk) {
      const pol = d.deskOutage ?? null;
      const o: NonNullable<NonNullable<TickResult['desk']>['outage']> = { streak: 0, nextTryInTicks: 0, pending: [], down, incident: null };
      if (deskFailed() && deskTried === 0) {
        outage.streak++; outage.lastWhy = deskFailWhy; outage.since ??= d.now().toISOString();
        outage.nextTry = outage.tick + deskBackoffTicks(pol ?? { backoffBaseTicks: 1, backoffMaxTicks: 1 }, outage.streak);
        if (pol && !outage.incident && outage.streak >= pol.incidentAfter) {
          const prsHeld = outage.pending.map(p => p.pr);
          try {
            o.raised = pol.raise({ cause: DESK_OUTAGE_CAUSE, count: outage.streak, prs: prsHeld, why: `gate desk refused ${outage.streak} land tries in a row since ${outage.since} · ${deskFailWhy} · lands stopped (reservations held: ${prsHeld.length})` });
            outage.incident = DESK_OUTAGE_CAUSE;
          } catch (e) { o.raised = `incident raise failed: ${String(e).slice(0, 120)} · next failed try raises again`; }
        }
      } else if (deskTried > 0 || (tryNow && !deskFailed() && outage.pending.length === 0)) {
        if (outage.incident && pol) { try { o.resolved = pol.resolve(outage.incident, `gate desk took lands again after ${outage.streak} failed tries (since ${outage.since})`); } catch (e) { o.resolved = `resolve failed: ${String(e).slice(0, 120)}`; } }
        outage.streak = 0; outage.nextTry = 0; outage.since = null; outage.incident = null; outage.lastWhy = null;
      }
      o.streak = outage.streak; o.nextTryInTicks = Math.max(0, outage.nextTry - outage.tick); o.pending = outage.pending.map(p => p.pr); o.incident = outage.incident;
      deskOut.outage = o;
      try { writeDeskOutage(d.stateRoot, outage); } catch (e) { noteRecordErr(`desk-outage-write-failed: ${String(e).slice(0, 120)}`); }
    }
    // LAND-CAPACITY-AUTOSCALE ① (12-02 07:34Z: ready 124 · the guardian read «대기 0»): the landable backlog — ready heads that neither
    // took a slot this tick nor run as a land job — and how long they have been ready (the ledger's first ready row of the head).
    {
      const reserved = new Set(rows.slice(firstNewRow).filter(r => r.event === 'landing').map(r => r.pr));
      const since = readySinceMap(prs, rows);
      const left = [...readyPrs].filter(n => !reserved.has(n) && !deskOpenPrs.has(n));
      const ages = left.flatMap(n => { const t = since.get(n); return t === undefined ? [] : [Math.max(0, Math.round((now.getTime() - t) / 60_000))]; }).sort((a, b) => a - b); // not-policy: ms → min
      out.backlog = { count: left.length, ageP50Min: ages.length ? ages[Math.floor((ages.length - 1) / 2)]! : null, ageMaxMin: ages.length ? ages[ages.length - 1]! : null };
    }
    steps.mark('after-loop');
    const decidedAt = wallClock();
    // LAND-DECIDE-HOT-PATH: the decide phase's steps as of its end (the finisher / post phases have their own phase numbers).
    const stepsNow = steps.snapshot();
    if (stepsNow) out.decideSteps = stepsNow;
    beat();
    // LAND-SIGNAL-AT-DECIDE (12-01 23:4x 실측: 200 PRs «slots 8 full» while the allocator read «대기 0» for 80 min — the tick's
    // lands hold the lock 20–40 min and the end-of-land row comes after them, so the allocator kept carrying an older tick's 0):
    // the waiting count goes out the moment the slots are decided · no ledger rows (refusal / loss counts stay the after-land row's).
    if (!d.dry && !d.synthetic && d.stageSignal && landJobs.length) { try { d.stageSignal({ ...out, landed: [] }, [], now); } catch { /* fail-open */ } }
    // Parallel lands (disjoint files · ≤ slots), staggered starts. One failing land never stops the others.
    await Promise.all(landJobs.map((job, i) => new Promise<void>(res => setTimeout(res, i * Math.max(0, d.landStaggerMs ?? 0))).then(async () => { beat(); try { await job.run(); } finally { beat(); } })
      .catch(e => { try { row({ pr: job.pr, head: job.head, event: 'refused', cls: 'land-error', why: `land job threw: ${String(e).slice(0, 200)}` }); } catch { /* the resume path still resolves it next tick */ } })));
    const landedAt = wallClock();
    // Source: LAND-TICK-FINISHER-BUDGET (300s) minus the live ghRun timeout (60s).
    // Reserve the last call's runtime once across the whole phase, except for reporting already completed lands.
    const canStart = () => wallClock() - landedAt < 240_000;
    const finSteps = {
      retargetMs: 0, retargetCalls: 0, earlyIntegrateMs: 0, earlyIntegrateCalls: 0,
      finisherPassMs: 0, finisherPassCalls: 0, repairCellMs: 0, repairCellCalls: 0,
      reconcileMs: 0, reconcileCalls: 0, reconcileReads: 0, signalMs: 0, signalCalls: 0,
    };
    beat();
    // Resolve by PR number, not branch alone (branches can be reused). A failed
    // read or close leaves the event available for retry.
    const parents = new Map<number, PrInfo | null>();
    for (const [number, { parent: parentId, base }] of proposals) {
      const child = { ...prsByNo.get(number)!, base };
      let why = `Fleet proposal for #${parentId} awaits its owner`;
      let closed = false;
      // foreign_pr.proposal_branch encodes the owner independently of the editable
      // title and the shared base branch. Never close on conflicting identities.
      const owner = /^fleet\/proposal-([1-9]\d*)-[a-f0-9]{12}$/.exec(child.headRef ?? '')?.[1];
      if (owner !== String(parentId)) why = 'Proposal branch does not confirm the named parent';
      else if (live && base && d.landedPr && d.closePr) {
        try {
          if (!parents.has(parentId)) parents.set(parentId, await d.landedPr(parentId));
          const parent = parents.get(parentId);
          if (parent?.state === 'MERGED' && parent.number === parentId && parent.base === 'main' &&
              !parent.crossRepo && parent.headRef === child.base &&
              Date.parse(parent.createdAt ?? '') <= Date.parse(child.createdAt ?? '') &&
              Date.parse(child.createdAt ?? '') <= Date.parse(parent.mergedAt ?? '') && /^[a-f0-9]{40}$/.test(parent.mergeSha ?? '')) {
            const comment = `Parent #${parentId} landed at ${parent.mergeSha}. Closing this proposal because it was not taken. If the landed change is missing work you still want, re-file it as a cell.`;
            const result = d.closePr(child, comment, parent.mergedAt);
            closed = result.ok;
            why = closed ? comment : `Proposal close failed: ${result.why ?? 'retry next tick'}`;
          }
        } catch { why = 'Proposal lookup or close failed. Retry next tick.'; }
      }
      const decision: TickResult['decisions'][number] = {
        pr: number, head: child.head, action: closed ? 'skip' : 'wait', cls: 'waits-on-base', why,
        next: closed ? { owner: 'author', action: 'Re-file any remaining wanted work as a cell' } : { owner: 'land-graph', action: 'Check parent landing next tick' } };
      out.decisions.push(decision);
      reasons.set(number, why);
      if (live && lastFor(rowsOf(number), number, child.head, 'decision')?.why !== why) row({ ...decision, event: 'decision' });
    }
    // LAND-STACK-BASE-WAIT: if a base PR landed in this tick, immediately retarget its stacked children to main + queue smart-merge rebuild.
    if (live && out.landed.length !== 0 && d.retargetToMain) {
      const landedParentByRef = new Map<string, PrInfo>();
      for (const landedNum of out.landed) {
        const lp = prsByNo.get(landedNum);
        if (lp?.headRef && !lp.crossRepo) landedParentByRef.set(lp.headRef, lp);
      }
      if (landedParentByRef.size !== 0) {
        for (const child of ordered) {
          if (proposals.has(child.number) || child.state !== 'OPEN' || child.draft || child.base === 'main') continue;
          const parent = landedParentByRef.get(child.base);
          if (!parent) continue;
          if (!canStart()) break;
          finSteps.retargetCalls++;
          const r = d.retargetToMain(child);
          if (r.ok) {
            finOut.push({ pr: child.number, head: child.head, kind: 'retarget', state: 'retargeted', why: `base #${parent.number} (${child.base}) landed this tick → main` });
            row({ pr: child.number, head: child.head, event: 'decision', action: 'wait', cls: 'waits-on-base', why: `retargeted ${child.base} → main (base #${parent.number} landed)` });
            if (d.smartMerge && d.finisher && !child.crossRepo && child.headRef && !cands.some(c => c.pr.number === child.number && c.kind === 'rebuild')) {
              const ph = parentHeads([parent.head]);
              cands.push({ pr: { ...child, base: 'main' }, kind: 'rebuild', need: 'receipt', ...(ph ? { parentHeads: ph } : {}) });
            }
          } else {
            finOut.push({ pr: child.number, head: child.head, kind: 'retarget', state: 'busy', why: `retarget failed after base #${parent.number} landed: ${r.why ?? 'unknown'}` });
          }
        }
      }
    }
    // STAGE-SLOTS-AUTO ①: the land signal goes out as soon as the lands are decided and run — the finisher pass · incidents ·
    // stale reap · aging below can hold the tick (and its lock) for 20+ min (11-30 17:03 tick: landed at 17:25, lock held at 17:48),
    // and a row written only at the very end read as «no signal» to the allocator, which pinned the cap.
    const signalStart = wallClock();
    finSteps.retargetMs = signalStart - landedAt;
    if (!d.dry && !d.synthetic && d.stageSignal && (out.landed.length > 0 || canStart())) { finSteps.signalCalls++; try { d.stageSignal(out, rows.slice(firstNewRow), now); } catch { /* fail-open: the allocator keeps its last cap */ } }
    const earlyStart = wallClock();
    finSteps.signalMs = earlyStart - signalStart;
    const signalCut = rows.length;
    // FEATURE-OVERLAP-AT-CLAIM ③: medium-to-strong overlapping pairs trigger immediate smart-merge refresh onto the trailing
    // PR on push (log-only; never waits for a land-time merge refusal).
    if (d.earlyIntegrate && d.finisher && canStart()) {
      finSteps.earlyIntegrateCalls++;
      let triggers: readonly EarlyIntegrationTrigger[] = [];
      try { triggers = d.earlyIntegrate(); } catch { triggers = []; }
      const queuedEarly: number[] = [];
      for (const tr of triggers) {
        const pr = currentPrs.get(tr.trailingPr);
        if (!pr || proposals.has(pr.number) || pr.state !== 'OPEN' || pr.draft || pr.crossRepo || !pr.headRef || pr.head !== tr.trailingHead) continue;
        if (repairOff.has(pr.number) && !d.synthetic) continue;
        if (out.landed.includes(pr.number) || activeFinisherPrs.has(pr.number)) continue;
        if (ownRevertHeads(rowsOf(pr.number), d.now().getTime()).has(`${pr.number}@${pr.head}`)) continue;
        if (cands.some(c => c.pr.number === pr.number && (c.kind === 'refresh' || c.kind === 'rebuild'))) continue;
        const ph = parentHeads([tr.leadHead]);
        cands.push({ pr, kind: 'refresh', need: 'receipt', ...(ph ? { parentHeads: ph } : {}) });
        queuedEarly.push(pr.number);
      }
      if (queuedEarly.length) out.earlyIntegrated = queuedEarly;
    }
    // Finisher pass: settle running pregates, then launch / refresh this tick's candidates (bounded · deduped by head).
    const passStart = wallClock();
    finSteps.earlyIntegrateMs = passStart - earlyStart;
    if (finBook && finDeps) {
      const book = finBook;
      const fd = finDeps;
      const cur = currentPrs;
      const engineHash = smartMergeEngineHash();
      for (const j of settledFinishes) {
        // REPAIR-LANE ①: the LLM capsule's end is a refresh outcome too (resolving → refreshed / failed) — one smart-merge row.
        if ((j.kind === 'refresh' || j.kind === 'rebuild') && (j.state === 'refreshed' || j.state === 'failed')) {
          row({ pr: j.pr, head: j.head, event: 'smart-merge', result: j.state === 'refreshed' ? 'auto-merged' : 'semantic-conflict', why: (j.why ?? 'LLM capsule').slice(0, 600), engineHash });
        }
        const p = cur.get(j.pr);
        if (j.state !== 'failed' || !p || p.head !== j.head) continue;
        if (j.kind === 'refresh' || j.kind === 'rebuild') sendCard(p.number, p.head, card('needs-finisher', p, j.why ?? 'LLM capsule failed', d.cardSeat, d.org), 'needs-finisher');
        else if (j.kind === 'pregate-retry') sendCard(p.number, p.head, card('tsc-timeout', p, `${j.avoidHost ?? '?'} and the retry host`, d.cardSeat, d.org), 'tsc-timeout');
        else sendCard(p.number, p.head, card('needs-finisher', p, j.why ?? 'pregate failed', d.cardSeat, d.org), 'needs-finisher');
      }
      let outcomes: FinishOutcome[];
      if (finishDesk) {
        const pending = new Map((book.pending ?? []).map(c => [finishCandidateKey(c), c]));
        for (const c of cands) pending.set(finishCandidateKey(c), c);
        book.pending = [...pending.values()].filter(c => {
          const p = cur.get(c.pr.number);
          if (!p && !listWhole) return true; // absent from a partial list: a one-time reservation (rebuild after retarget) waits for a list that holds the PR
          return p?.state === 'OPEN' && !proposals.has(p.number) && !p.draft && p.head === c.pr.head;
        });
        outcomes = harvested.slice();
        if (finisherDeskReadable && !finishStatus.inFlight.length && !overBudget() && canStart()) {
          const eligible = book.pending.filter(c => cur.has(c.pr.number) && !activeFinisherPrs.has(c.pr.number) && !out.landed.includes(c.pr.number)
            && !deskOpenPrs.has(c.pr.number) && !outage.pending.some(p => p.pr === c.pr.number)
            && landingResolved(c.pr.number, c.pr.head) && !vetoFor(d, holds, c.pr)
            && (!(c.kind === 'pregate' || c.kind === 'pregate-retry') || !supplyBlocked(cur.get(c.pr.number) ?? c.pr)));
          // Stable partition within the existing finisher cap. Keep the persisted
          // FIFO order so ordinary candidates retain their relative position.
          const priority: FinishCand[] = [];
          const ordinary: FinishCand[] = [];
          for (const c of eligible) {
            if (!canStart()) break;
            // Receipt supply may have queued this head earlier in the same tick. Do not send the same pregate to the finisher desk.
            if (c.kind === 'pregate' && rehome) {
              try { if (rehome.open(c.pr.number, c.pr.head)) continue; }
              catch (e) { finishStatus.errors.push(String(e)); continue; }
            }
            if (c.kind !== 'pregate' || !smartMergePregate(c.pr)) {
              ordinary.push(c);
              continue;
            }
            try {
              if (!rehome?.open(c.pr.number, c.pr.head)) priority.push(c);
            } catch (e) {
              finishStatus.errors.push(String(e));
            }
          }
          const ordered = [...priority, ...ordinary];
          finSteps.finisherPassCalls++;
          const preview = runFinisher(book, ordered, fd, false, canStart);
          let batch = ordered.filter((_, i) => preview[i]?.state === 'would-run');
          const cached = new Set(ordered.filter((_, i) => preview[i]?.cached));
          book.pending = book.pending.filter(c => !cached.has(c));
          // Persist one-shot work (including stack rebuilds) before offering it to the desk.
          writeBook(d.stateRoot, book, now.getTime());
          if (batch.length && canStart()) {
            batch = await currentFinisherChecks(batch);
            try {
              if (batch.length) {
                finishStatus.submitted = finishDesk.submit(batch);
                for (const c of batch) outcomes.push({ pr: c.pr.number, head: c.pr.head, kind: c.kind, state: 'queued', why: `desk job ${finishStatus.submitted}` });
              }
            } catch (e) { finishStatus.errors.push(String(e)); }
          }
          outcomes.push(...preview.filter(o => o.cached));
        }
      } else if (canStart()) {
        finSteps.finisherPassCalls++;
        outcomes = runFinisher(book, await currentFinisherChecks(cands), fd, live, canStart);
      } else outcomes = [];
      for (const o of outcomes) {
        finOut.push(o);
        // ④ land.smart-merge: the refresh outcome is the churn signal — merged → the new head re-pregates (light) and lands ·
        // a conflict the ladder could not merge (same key, different values · a non-append hunk) → the author's rework case.
        if ((o.kind === 'refresh' || o.kind === 'rebuild') && (o.state === 'refreshed' || o.state === 'conflict')) {
          const result = o.state === 'refreshed' ? 'auto-merged' as const : 'semantic-conflict' as const;
          row({ pr: o.pr, head: o.head, event: 'smart-merge', result, why: o.why.slice(0, 600), ...(o.cached ? { persist: true } : { engineHash }) });
          if (!o.cached) hotNote(hr => landRow(hr, o.pr, result, now));
          if (!d.dry) { try { debug.log('land', 'land.smart-merge', { pr: o.pr, head: o.head.slice(0, 12), result }); } catch { /* observation never blocks */ } }
        }
        const p = cur.get(o.pr);
        // AUTOFIX: not mechanical, or the author is still on it → the author's own pregate-red card (deferred at decide time).
        if (o.kind === 'autofix' && (o.state === 'failed' || o.state === 'author-active') && p?.head === o.head) sendCard(p.number, p.head, card('pregate-red', p, `${redWhy.get(p.number) ?? ''} · ${o.why}`.slice(0, 600), d.cardSeat, d.org), 'pregate-red');
        else if ((o.state === 'conflict' || o.state === 'failed') && p?.head === o.head) sendCard(p.number, p.head, card('needs-finisher', p, o.why, d.cardSeat, d.org), 'needs-finisher');
        // LAND-DECIDE-INCREMENTAL: a live smart-merge / autofix push immediately re-decides this PR so graph status updates to the new head without waiting for the next full tick.
        if (live && !o.cached && canStart() && (o.state === 'refreshed' || o.state === 'fixed') && o.newHead && p && (p.head === o.head || p.head === o.newHead)) {
          try {
            redecideSinglePr(d, { ...p, head: o.newHead }, { trigger: `finisher-${o.kind}`, now: d.now(), mainSha: curMainSha });
            incSinglePrRedecided++;
            delete nextCacheEntries[String(p.number)];
          } catch { /* fail-open: next full tick still picks up the new head */ }
        }
      }
      out.autofixPerHour = autofixesPerHour(Object.values(book.jobs), now.getTime());
      if (live) writeBook(d.stateRoot, book, now.getTime());
    }
    // LAND-REPAIR-CELL-AUTO: refusals the finisher cannot (or could not) finish → one hand-pullable board cell per PR.
    const repairStart = wallClock();
    finSteps.finisherPassMs = repairStart - passStart;
    if (d.repairCell && !d.synthetic && canStart()) {
      finSteps.repairCellCalls++;
      out.repairCells = repairCellPass(d.repairCell, out.decisions, currentPrs, finBook ? Object.values(finBook.jobs) : [], live, redFor, canStart);
    }
    const reconcileStart = wallClock();
    finSteps.repairCellMs = reconcileStart - repairStart;
    if (d.repairReconcile && canStart()) {
      finSteps.reconcileCalls++;
      const rr = d.repairReconcile;
      // LAND-TICK-FINISHER-BUDGET (12-10 실측: finisher phase 1 921 s of a 2 198 s tick · 254 yellow LAND-REPAIR cells · live prNow
      // 3–12 s each, serial): a PR this tick's own open list already holds is answered from it — only a PR the list no longer
      // holds (merged · closed · unknown) pays the prNow read. 관측 = last-tick.json phases.reconcileMs / reconcileReads.
      const cursorPath = join(landHome(d.stateRoot), 'repair-reconcile-cursor.json');
      let startAfterPr: number | undefined;
      const closedPrs = new Set<number>();
      try {
        const saved = JSON.parse(readFileSync(cursorPath, 'utf8')) as { lastPr?: number; closedPrs?: number[] };
        if (Number.isSafeInteger(saved.lastPr)) startAfterPr = saved.lastPr;
        for (const pr of Array.isArray(saved.closedPrs) ? saved.closedPrs : []) {
          if (Number.isSafeInteger(pr)) closedPrs.add(pr);
        }
      } catch { /* no prior cursor: begin at the first cell */ }
      let lastReadPr: number | undefined;
      let cacheChanged = false;
      out.repairReconcile = await reconcileMergedLandRepairCells(
        {
          board: rr.board,
          prStatus: async (pr) => {
            const landed = landedPrs.has(pr) || out.landed.includes(pr);
            if (landed && !rr.prStatus) return { state: 'MERGED' };
            const listed = currentPrs.get(pr);
            const localMerge = d.landedOnMain?.(pr);
            if (!landed && !localMerge && listed?.state === 'OPEN') {
              if (closedPrs.delete(pr)) cacheChanged = true;
              return { state: 'OPEN' };
            }
            if (!localMerge && closedPrs.has(pr)) return { state: 'CLOSED' };
            if (finSteps.reconcileReads >= 20 || !canStart()) return null;
            finSteps.reconcileReads++;
            lastReadPr = pr;
            const status = await (rr.prStatus ? rr.prStatus(pr) : d.prNow(pr).catch(() => null));
            if (status?.state?.trim().toUpperCase() === 'CLOSED') {
              closedPrs.add(pr);
              cacheChanged = true;
            }
            return status;
          },
          markDone: rr.markDone,
        },
        { live: d.mode === 'live' && !d.dry, startAfterPr },
      );
      if ((lastReadPr !== undefined || cacheChanged) && d.mode === 'live' && !d.dry) {
        try {
          mkdirSync(landHome(d.stateRoot), { recursive: true });
          const tmp = `${cursorPath}.${process.pid}.tmp`;
          writeFileSync(tmp, JSON.stringify({ lastPr: lastReadPr ?? startAfterPr, closedPrs: [...closedPrs] }));
          renameSync(tmp, cursorPath);
        } catch { /* cursor persistence is best-effort; next tick can start from the first cell */ }
      }
    }
    // SLOTS-SMART-MERGE-AWARE: the land-time overlaps' smart-merge outcomes (this pass) → the allocator's loss signal.
    const smartSignalStart = wallClock();
    finSteps.reconcileMs = smartSignalStart - reconcileStart;
    if (!d.dry && !d.synthetic && d.stageSmartMergeSignal && canStart()) { finSteps.signalCalls++; try { d.stageSmartMergeSignal(out, rows.slice(signalCut), rows); } catch { /* fail-open: the allocator keeps its last cap */ } }
    const finishedAt = wallClock();
    finSteps.signalMs += finishedAt - smartSignalStart;
    beat();
    out.finisher = finOut;
    out.cells = cells;
    if (closeCandidates.length !== 0) out.closeCandidates = closeCandidates;
    out.ready = readyPrs.size;
    out.gateRefused = gateRefusedPrs.size;
    out.orderBasis = orderBasis(ordered, rows, now.getTime(), d.orderPriority ?? null, undefined, readyPrs);
    // INCIDENT-ONE-OWNER-CLOCK: open / resolve / climb the clock once per tick (live only — shadow and plan never mail).
    if (ip && d.mode === 'live') {
      out.incidents = reconcileIncidents({ stateRoot: d.stateRoot, policy: ip, now, refusals: refusals.filter(r => blocked.has(r.pr)),
        openPrs: new Map(prs.filter(p => p.state === 'OPEN').map(p => [p.number, contentRedHeads.get(p.number) ?? p.head] as const)), stillBlocked: blocked, openPrsPartial: !listWhole,
        ...(d.synthetic ? { domain: 'land-refusal-synthetic' } : {}),
        post: (to, body, opts) => { try { d.post(to, body, { ...opts, kind: opts.kind ?? 'event' }); } catch { /* one failed mail must not stop the tick — the case row stands */ } } });
    }
    // STALE-PR-24H: every open PR older than 24 h with its reason · reap only what is provably already in main.
    const ordinaryPrs = prs.filter(p => !proposals.has(p.number));
    out.stale = stalePrs(ordinaryPrs, reasons, now.getTime());
    if (d.reap && d.superseded) {
      out.reaped = [];
      const byNo = new Map(prs.map(p => [p.number, p] as const));
      try { d.prefetchHeads?.(out.stale.map(s => byNo.get(s.pr)!).filter(Boolean)); } catch { /* fail-open: superseded fetches on its own */ }
      for (const s of out.stale) {
        const p = byNo.get(s.pr)!;
        const sup = (() => { try { return d.superseded!(p); } catch { return false; } })();
        if (!sup) continue;
        const why = `open ${s.ageH}h · its whole diff is already in main (superseded)`;
        if (d.synthetic || d.reap !== 'apply' || !d.closePr) { out.reaped.push({ pr: s.pr, action: 'would-close', why }); continue; }
        const r = d.closePr(p, `[land-graph · STALE-PR-24H] closing: ${why}. Reopen if something is missing.`);
        out.reaped.push({ pr: s.pr, action: r.ok ? 'closed' : 'close-failed', why: r.ok ? why : `${why} · ${r.why ?? ''}` });
      }
    }
    if (d.prAging) {
      // A rebuild owns this head. Aging must neither draft it nor propose closing it.
      const rebuilds = new Map(out.decisions.filter(x => x.next?.action === REBUILD_ACTION).map(x => [x.pr, x.head]));
      out.aging = ageZombies(d, ordinaryPrs.filter(p => rebuilds.get(p.number) !== p.head), rows, row, now.getTime(), live);
    }
    if (useDesk) out.desk = deskOut;
    if (useFactsFanout) {
      out.factsDesk = factsOut;
      if (factsCache && !d.dry && !d.synthetic) {
        try {
          const openHeads = new Map(prs.filter(p => p.state === 'OPEN').map(p => [p.number, p.head] as const));
          const pruned: typeof factsCache.entries = {};
          for (const [k, v] of Object.entries(factsCache.entries)) {
            if (openHeads.get(v.pr) === v.head || (!listWhole && !openHeads.has(v.pr))) pruned[k] = v;
          }
          writeFactsCache(d.stateRoot, { schema: 1, updatedAt: d.now().toISOString(), entries: pruned });
        } catch { /* fail-open */ }
      }
    }
    if (rehome) out.rehome = rehomeOut;
    out.decideSlow = decideMsByPr.sort((a, b) => b.ms - a.ms).slice(0, DECIDE_SLOW_TOP);
    if (budgetMs !== null || decideBudgetMs !== null) out.budget = { ...(budgetMs !== null ? { limitSec: Math.round(budgetMs / 1000) } : {}), usedSec: Math.round((budgetClock() - budgetStart) / 1000), deferredLands,
      ...(decideBudgetMs !== null ? { decideLimitSec: Math.round(decideBudgetMs / 1000), deferredDecides, notSeenTwice } : {}) };
    const endAt = wallClock();
    const ph = { decideMs: decidedAt - startedAt, landMs: landedAt - decidedAt, finisherMs: finishedAt - landedAt, postMs: endAt - finishedAt };
    out.phases = { ...ph, totalMs: endAt - startedAt, longest: longestPhase(ph),
      ...finSteps };
    if (inc) {
      out.incremental = {
        evaluated: incEvaluated,
        reused: incReused,
        mainSha: curMainSha,
        reasons: incReasons,
        singlePrRedecided: incSinglePrRedecided,
      };
      if (incRemeasured.length) out.remeasured = { sameVerdict: incSameVerdict, rows: incRemeasured };
      if (!d.dry && !d.synthetic) {
        try {
          // Preserve any newer entries written concurrently by single-PR re-decide events (smart-merge / repair push).
          const disk = readDecideCache(d.stateRoot);
          const mergedEntries: Record<string, DecideCacheEntry> = { ...nextCacheEntries };
          const openSet = new Set(prs.map(p => String(p.number)));
          for (const [k, v] of Object.entries(disk.entries)) {
            if (listWhole && !openSet.has(k)) continue;
            const ours = mergedEntries[k];
            if (!ours || (v.decidedAt && ours.decidedAt && v.decidedAt > ours.decidedAt)) mergedEntries[k] = v;
          }
          writeDecideCache(d.stateRoot, { schema: DECIDE_CACHE_SCHEMA, mainSha: curMainSha, updatedAt: d.now().toISOString(), entries: mergedEntries });
        } catch { /* fail-open: next tick re-evaluates cleanly */ }
      }
    }
    const agingBy = (a: AgingRow['action']) => (out.aging ?? []).filter(x => x.action === a).map(x => x.pr);
    // LAND-TICK-INFLIGHT-SERIAL-HOLD (#43850 review must-fix): budget-parked work rings the land trigger's own bell (a state-changed
    // part of graphs/triggers/land-graph.yaml) so the next tick fires after the 2-min cooldown — never the 10-min max_wait.
    if (decideBudgetMs !== null && inc && !d.dry && !d.synthetic) try {
      const said = putOffNotice(d.stateRoot, { at: stampAt(), seen: incEvaluated, putOff: deferredDecides, clear: deferredClear });
      if (said) for (const to of PUT_OFF_TO) d.post(to, said);
    } catch { /* the notice never stops a tick */ }
    if (!d.dry && !d.synthetic && (deferredDecides > 0 || factsOut.pending > 0)) {
      try { const bell = parkedBellPath(d.stateRoot); const rang = new Date(stampAt()); writeFileSync(bell, `${rang.toISOString()} ${deferredDecides + factsOut.pending}\n`); utimesSync(bell, rang, rang); } catch { /* fail-open: max_wait still fires */ }
    }
    if (d.landedReadStats) out.landedReads = d.landedReadStats();
    const readError = d.landedReadError?.();
    if (readError) { out.error = readError; noteRecordErr(readError); }
    if (!d.dry && !d.synthetic) {
      try {
        const tickPath = join(landHome(d.stateRoot), 'last-tick.json');
        // Keep one predecessor, never the nested tick. Skipped and failed ticks re-stamp old counters.
        let previousDecide;
        try {
          const prev = JSON.parse(readFileSync(tickPath, 'utf8'));
          if (!prev.skipped && !prev.readError && prev.mode === d.mode && prev.budget?.deferredDecides > 0) {
            previousDecide = { at: prev.at, deferredDecides: prev.budget.deferredDecides };
          }
        } catch { /* first tick or unreadable predecessor breaks the streak */ }
        writeFileSync(tickPath, JSON.stringify({ at, mode: d.mode, previousDecide, decisions: out.decisions.length, ...(out.listIncomplete ? { listIncomplete: out.listIncomplete } : {}), landed: out.landed, slots: d.slots, phases: out.phases, decideSlow: out.decideSlow,
          ...(out.decideSteps ? { decideSteps: out.decideSteps } : {}), orderBasis: out.orderBasis,
          landedReads: out.landedReads, landedReadActor: out.landedReadActor, readError,
          ...(out.incremental ? { incremental: out.incremental } : {}),
          ...(out.remeasured ? { remeasured: out.remeasured } : {}),
          ...(out.desk ? { desk: { collected: out.desk.collected, submitted: out.desk.submitted, reused: out.desk.reused, inFlight: out.desk.inFlight, ...(out.desk.outage ? { outage: out.desk.outage } : {}) } } : {}),
          ...(out.factsDesk ? { factsDesk: out.factsDesk } : {}),
          ...(out.finisherDesk ? { finisherDesk: out.finisherDesk } : {}),
          ...(out.finisherKpi ? { finisherKpi: out.finisherKpi } : {}),
          ...(out.budget ? { budget: out.budget } : {}),
          ...(out.repairCells ? { repairCells: { ...out.repairCells, outcomes: out.repairCells.outcomes.filter(o => o.action !== 'skip' && o.action !== 'waits').slice(0, 40) } } : {}),
          ...(out.rehome ? { rehome: { requested: out.rehome.requested, outcomes: out.rehome.outcomes.filter(o => o.action !== 'not-stranded').slice(0, 40), done: out.rehome.done.slice(0, 40) } } : {}),
          ...(hot ? { hotRecords: (() => { try { return hitRate(hotRows ?? readHotRows(d.stateRoot)).line; } catch { return null; } })() } : {}),
          ready: readyPrs.size, readyNotLanded: [...readyPrs].filter(pr => !out.landed.includes(pr)).length, gateRefused: gateRefusedPrs.size,
          ...(out.backlog ? { backlog: out.backlog } : {}),
          // LAND-CAPACITY-AUTOSCALE ① ⊕ PIPELINE-RNR §5 (pipeline-board@1): the land stage's demand row — the train manager's op-phase
          // capacity reads it (graphs/loop-agents/train-manager/agent.yaml phase.capacity) · the guardian only reads the board.
          ...(out.backlog ? { demand: { queue: out.backlog.count, queueAgeMin: out.backlog.ageMaxMin, running: out.desk ? out.desk.inFlight + out.desk.submitted - out.desk.reused : 0,
            executed: out.desk?.settled.length ?? 0, failed: out.desk?.settled.filter(x => x.outcome !== 'landed').length ?? 0 } } : {}),
          ...(out.incidents ? { incidents: { open: out.incidents.open, overdue: out.incidents.overdue, opened: out.incidents.opened.length, escalated: out.incidents.escalated.length,
            deferred: out.incidents.deferred, ownerActedRatio: out.incidents.ownerActedRatio, acted: out.incidents.acted, expired: out.incidents.expired } } : {}),
          ...(out.aging ? { aging: { drafted: agingBy('drafted'), wouldDraft: agingBy('would-draft'), draftFailed: agingBy('draft-failed'), deferred: agingBy('deferred'),
            closeProposals: [...agingBy('proposed'), ...agingBy('proposed-before'), ...agingBy('would-propose')] } } : {}) }));
      } catch (writeErr) {
        noteRecordErr(`last-tick-write-failed: ${writeErr instanceof Error ? writeErr.message : String(writeErr)}`);
      }
      const completedAt = d.now().toISOString();
      if (out.recordError) {
        noteRecordErr(writeFiredStamp(d.stateRoot, {
          ...(prevValidFiredAt ? { at: prevValidFiredAt, lastValidAt: prevValidFiredAt } : {}),
          phase: 'record-failed', lastAttemptAt: at, reason: out.recordError.slice(0, 240), pid: process.pid, mode: d.mode,
        }));
      } else {
        noteRecordErr(writeFiredStamp(d.stateRoot, {
          at: completedAt, startedAt: at, completedAt, lastValidAt: completedAt, phase: 'completed', pid: process.pid, mode: d.mode,
        }));
      }
    }
    // STAGE-SLOTS-BY-PRESSURE: one land signal per real tick (waiting · refusals · landed) — written above, right after the lands.
    return out;
  } catch (err) {
    const why = `body-error: ${err instanceof Error ? err.message : String(err)}`;
    out.error = why;
    if (!d.dry && !d.synthetic) {
      noteRecordErr(writeFiredStamp(d.stateRoot, {
        ...(prevValidFiredAt ? { at: prevValidFiredAt, lastValidAt: prevValidFiredAt } : {}),
        phase: 'failed', lastAttemptAt: at, reason: why.slice(0, 240), pid: process.pid, mode: d.mode,
      }));
    }
    return out;
  } finally {
    if (out.error) {
      if (d.landedReadStats) out.landedReads = d.landedReadStats();
      if (!d.dry && !d.synthetic) {
        const p = join(landHome(d.stateRoot), 'last-tick.json');
        let prev: Record<string, unknown> = {};
        try { prev = JSON.parse(readFileSync(p, 'utf8')) as Record<string, unknown>; } catch { /* no previous tick */ }
        try {
          mkdirSync(landHome(d.stateRoot), { recursive: true });
          writeFileSync(p, JSON.stringify({ ...prev, at, mode: d.mode, landedReadActor: out.landedReadActor, landedReads: out.landedReads, readError: out.error }));
        } catch (writeErr) {
          noteRecordErr(`last-tick-write-failed: ${writeErr instanceof Error ? writeErr.message : String(writeErr)}`);
        }
      }
    }
    carryStopped = true;
    if (carryTimer) clearTimeout(carryTimer);
    release();
  }
}

/**
 * PR-ZOMBIE-AGING: age every open PR with the kit's verdict (graphs/policies/pr-aging.yaml). to-draft → live: `toDraft` then
 * one card per (PR · head · stage) to the YAML's card_to · capped per tick; close-proposal → one card (never a close).
 * Non-live (shadow · plan · synthetic) reports would-draft / would-propose and writes nothing. A failed draft is retried next tick.
 */
function ageZombies(d: LandDeps, prs: readonly PrInfo[], rows: readonly LedgerRow[], row: (r: Omit<LedgerRow, 'at' | 'mode'>) => void, nowMs: number, live: boolean): AgingRow[] {
  const pol = d.prAging!;
  const open = prs.filter(p => p.state === 'OPEN');
  const times = (() => { try { return d.headTimes ? d.headTimes(open.map(p => p.head)) : new Map<string, number>(); } catch { return new Map<string, number>(); } })();
  const steps = (p: PrInfo) => { try { return d.redSteps ? d.redSteps(p.number, p.head) : []; } catch { return []; } };
  const verdicts = judgePrAging(open.map(p => ({
    pr: p.number, head: p.head, draft: p.draft, author: p.author, headAt: headAtOf(times.get(p.head), p.updatedAt),
    conflict: conflictEvidence({ redFailedSteps: steps(p), landRefusals: rows.filter(r => r.pr === p.number && r.head === p.head && r.event === 'refused' && r.cls).map(r => r.cls!) }, pol),
  })), pol, nowMs);
  const byNo = new Map(open.map(p => [p.number, p] as const));
  const owner = landRefusalRecipient(d.org);
  const out: AgingRow[] = [];
  // The intent precedes the GitHub mutation: a crash or post failure after drafting must not lose the card.
  // Delivery is at least once: a crash after posting but before the ledger row can repeat it.
  if (live) for (const p of open) {
    if (!p.draft || rows.some(r => r.event === 'aging' && r.pr === p.number && r.head === p.head && r.stage === 'to-draft')) continue;
    const intent = [...rows].reverse().find(r => (r.event === 'aging-draft-intent' || r.event === 'aging-draft-failed') && r.pr === p.number && r.head === p.head);
    if (intent?.event !== 'aging-draft-intent' || !intent.body || !intent.to?.length) continue;
    // A crash leaves the mutation outcome unknown; report the observed state, not who changed it.
    for (const t of intent.to) d.post(t, intent.body.replace('→ draft 로 돌림', '→ draft 상태 확인 (자동 전환 시도 후)'));
    row({ pr: p.number, head: p.head, event: 'aging', stage: 'to-draft', to: intent.to, why: intent.why });
  }
  let drafted = 0;
  for (const v of verdicts) {
    const p = byNo.get(v.pr)!;
    const base = { pr: v.pr, head: v.head, stage: v.stage, ageDays: v.ageDays, basis: v.basis, conflict: v.conflict, why: v.why };
    const roles = v.stage === 'to-draft' ? pol.toDraft.cardTo : pol.closeProposal.cardTo;
    const to = [...new Set(roles.map(r => (r === 'author' ? p.author || owner : owner)))];
    const carded = rows.some(r => r.event === 'aging' && r.pr === v.pr && r.head === v.head && r.stage === v.stage);
    const send = () => { for (const t of to) d.post(t, agingCard(v, p.title)); row({ pr: v.pr, head: v.head, event: 'aging', stage: v.stage, to, why: v.why }); };
    if (v.stage === 'close-proposal') {
      if (carded) out.push({ ...base, action: 'proposed-before' });
      else if (!live) out.push({ ...base, action: 'would-propose', to });
      else { send(); out.push({ ...base, action: 'proposed', to }); }
      continue;
    }
    if (!live || !d.toDraft) { out.push({ ...base, action: 'would-draft', to }); continue; }
    if (drafted >= pol.toDraft.maxPerTick) { out.push({ ...base, action: 'deferred', why: `${v.why} · per-tick cap ${pol.toDraft.maxPerTick}` }); continue; }
    row({ pr: v.pr, head: v.head, event: 'aging-draft-intent', stage: v.stage, to, body: agingCard(v, p.title), why: v.why });
    let threw = false;
    const r = (() => { try { return d.toDraft!(p); } catch (e) { threw = true; return { ok: false, why: String(e).slice(0, 160) }; } })();
    if (!r.ok) { if (!threw) row({ pr: v.pr, head: v.head, event: 'aging-draft-failed', why: r.why }); out.push({ ...base, action: 'draft-failed', why: `${v.why} · ${r.why ?? 'gh failed'}` }); continue; }
    drafted++;
    if (!carded) send();
    out.push({ ...base, action: 'drafted', to });
  }
  return out;
}

// ── Replay (shadow comparison against 11-25 coach landings) ────────────────────────────────────────────────────

export interface ReplayRow { pr: number; attempt: string; actualRc: number; actual: string; graph: Action; cls?: RefusalClass; match: boolean; note?: string }

/** Graph decision for one recorded coach-land attempt: its STOP text / exit → class; rc 0 MERGED → land. */
export function replayAttempt(pr: number, attempt: string, rc: number, state: string, text: string, docOnly: boolean): ReplayRow {
  let cls = classifyLandExit(rc, text);
  if (rc !== 0 && /STOP focused 원문 불명\/실패:\s*$/m.test(text) && docOnly) cls = null; // L0 doc-only lane
  const merged = state === 'MERGED';
  // rc≠0 yet MERGED = a post-merge step (notice/refresh) failed — the land itself happened.
  const graph: Action = cls === null || merged ? 'land' : cls === 'no-receipt' || cls === 'focused-unreadable' ? 'wait' : cls === 'held' ? 'hold' : 'refuse';
  const actual = merged ? 'MERGED' : `STOP rc=${rc}`;
  const match = (graph === 'land') === merged;
  return { pr, attempt, actualRc: rc, actual, graph, ...(cls && !merged ? { cls } : {}), match, ...(!match && docOnly ? { note: 'intended: L0 doc-only lane lands with receipt' } : {}) };
}
