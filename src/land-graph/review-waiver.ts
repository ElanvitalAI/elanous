// LAND-REVIEW-WAIVER-DELEGATION (0.4.6 P0 · 대표 12-05 15:31 KST «위임도 자동승인으로 되게끔 하고 필요시 텔레그램으로 대표 결정
// 플랫폼에서 YES, NO 버튼으로 서명이 되게끔» · 15:52 «리뷰 웨이버는 이유도 넣어야 · 텔레그램 HITL 인터페이스도 보강») — the
// handlers of graphs/land/review-waiver.yaml and its run entry. Policy = graphs/policies/review-waiver-delegation.yaml (this file
// holds no numbers, names, labels or dates of its own).
//
// S: a review FAIL blocks its head until a waiver row exists (#42837); the only waiver door took a person's terminal, so every
//    over-strict review cost 대표 one manual command.
// C: 대표's standing delegation (12-05 11:43 «과한 지적은 알아서 진행») covers non-security residual findings; security-4 binds.
//    Every waiver needs a reason (15:52).
// A: judgeWaiver() — pure: delegation active ⊕ pregate GREEN on this PR-own diff ⊕ no security-4 finding (the existing review
//    classifier: readTerraReview securityFindings) ⊕ a rationale comment ⊕ the reviewed diff is this diff → auto-waive as
//    `DELEGATION:<id>` with a composed reason (rationale link ⊕ each finding with OP's class ⊕ the delegation id) → audit row ⊕
//    PR comment ⊕ daily digest. Confirmed security findings → one v2 decision card (decision ledger → Telegram: 3-line summary · findings with
//    their class · links · YES / NO with reason chips · 🔍 자세히 · ⏸ 나중에 · private owner chat · one-time nonce). The answer
//    is read back on a later tick: YES = a CROWN waiver for exactly the card's head (still the open PR's head), NO = back to the
//    owner — both only from 대표's own Telegram id and only with a reason · a head change voids the card («head 바뀜 · 무효»).
//    DELEGATION-SEC4-EDGE (대표 12-06 15:4x «언제까지 제가 터미널에서 타이핑해야 하나요?»): a PR touching a security-4 path with no
//    security finding is auto-waived only after the guard (`security4_rule`): no always-crown file ⊕ every finding has a disposition ⊕
//    an independent LLM of another model family classifies every finding edge (runSec4Check · rule fallback = doubt) — else the
//    same one-tap 대표 card. The waiver row ⊕ audit row carry the check's evidence and one OP notice goes out.
// 세 얼굴: 관측 = audit ledger rows ⊕ debug `land.review-waiver` ⊕ the card's status lines · 판단 근거 = the YAML ⊕ review ledger ⊕
//          pregate receipt ⊕ PR comments · 수복과 인계 = auto-waiver → the train boards it · card → 대표 · NO → the owner.
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parse } from 'yaml';
import type { InProcessHandler, InProcessHandlerResult } from '../graph-runner/in-process-registry.js';
import type { DecisionEntry, RaiseInput } from '../decisions/decision-types.js';
import { CARD_BATCH_REF_PREFIX, CARD_DETAIL_MARKER, CARD_V2_REF, CROWN_SIGN_PRIVATE_REF } from '../decisions/decision-cards.js';
import { appendLedger, readLedger, type LedgerRow, type PrInfo } from './land-graph.js';
import { loadReviewHoldPolicy, readReviewWaivers, writeReviewWaiver, type ReviewAdmission, type ReviewHoldPolicy } from './review-hold.js';
import { security4Hits } from '../judge-butler/done-when.js';
import { dispositionKeyOf } from '../kit/receipt-identity/index.js';
import { findingClaim, loadInterRoundPolicy, readSavedRounds, sameFinding, triageRound } from '../kit/review-loop/inter-round.js';
import { repairOwnerHandlers, repairOwnerLine, type CoreRepair, type OwnerOutcome, type RepairOwnerPorts } from './review-reject-owner.js';
import { contractTokens, hardBlocking, parseShortstat, recheckTargets, reviewerRowFor, triageFindings, triageRationale, triageRepairReasons, TRIAGE_AUTHOR, type ReviewerClassification, type ReviewTriagePolicy, type Triage, type TriageContract } from './review-finding-triage.js';

export const REVIEW_WAIVER_POLICY_FILE = resolve(import.meta.dir, '../../graphs/policies/review-waiver-delegation.yaml');
export const REVIEW_WAIVER_GRAPH = resolve(import.meta.dir, '../../graphs/land/review-waiver.yaml');
/** Card source ref: one card per PR ⊕ head ⊕ generation (a new FAIL can advance the generation). */
export const REVIEW_WAIVER_REF_PREFIX = 'review-waiver-v1:';
/** Card ref naming the head the FAIL was measured on when it is an earlier head of the same PR-own diff. */
export const FAIL_HEAD_REF_PREFIX = 'review-fail-head:';
/** Card ref naming the FAIL it answers (its review time) — a newer FAIL on the same diff voids the answer and is judged again. */
export const FAIL_AT_REF_PREFIX = 'review-fail-at:';
/** FAIL time of a card raised on an unreadable review: its answer counts only while the review is still unreadable. */
export const FAIL_AT_UNKNOWN = 'unknown';
/** LAND-GATE-WAIVER-NOT-REVIEW-WAIVER C2: the FAIL keys the card showed (review-hold.ts reviewFailKey · comma-joined) — the YES answers
 *  exactly these · a FAIL key on file at the YES that the card did not show voids it (judged again). */
export const FAIL_KEYS_REF_PREFIX = 'review-fail-keys:';
/** Card ref: the card's default reason is the template (the AI failed) — a one-tap answer with it records `template`, not `ai`. */
export const REASON_TEMPLATE_REF = 'reason-source:template';
export const reviewWaiverRef = (pr: number, head: string, gen = 0): string => `${REVIEW_WAIVER_REF_PREFIX}${pr}:${head}${gen ? `:${gen}` : ''}`;
/** LAND-GATE-WAIVER-NOT-REVIEW-WAIVER C2 (#46778 r3): the FAIL keys a signature for `pr` at its head adjudicates now — the FAILs of that
 *  head ⊕ of the head its blocking FAIL was carried from (the admission's `carried.fromHead` · an equal-identity head), so a FAIL with an
 *  unreadable time measured before a main merge is named too. The break-glass CLI signs with these · unreadable = none (time rule alone). */
export function signedFailKeys(ports: Pick<ReviewWaiverPorts, 'failKeys' | 'admission'>, pr: PrInfo): string[] {
  let a: ReviewAdmission | null = null;
  try { a = ports.admission(pr); } catch { a = null; }
  const heads = [pr.head, ...(a && !a.admit && a.carried ? [a.carried.fromHead] : [])];
  try { return [...(ports.failKeys?.(pr.number, heads) ?? [])]; } catch { return []; }
}

export function parseReviewWaiverRef(refs: readonly string[] | undefined): { pr: number; head: string; gen: number } | null {
  for (const r of refs ?? []) {
    const m = /^review-waiver-v1:(\d+):([0-9a-f]{40})(?::(\d+))?$/.exec(r);
    if (m) return { pr: Number(m[1]), head: m[2]!, gen: m[3] ? Number(m[3]) : 0 };
  }
  return null;
}

// ── policy ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface Delegation {
  readonly id: string; readonly grantedBy: string; readonly grantedAt: string; readonly directive: string; readonly approval: string;
  readonly expiresAt: string; readonly functionalMustFix: boolean; readonly security4PathContact: boolean;
}
export interface ReviewWaiverPolicy {
  readonly delegations: readonly Delegation[];
  /** DELEGATION-SEC4-EDGE: the extra checks for a PR touching a security-4 path · null = section absent (no extra checks). */
  readonly security4Rule: Sec4Rule | null;
  readonly pregateStatus: readonly string[];
  readonly pregateCarriedOk: boolean;
  readonly rationaleMarkers: readonly string[];
  readonly rationaleAfterReview: boolean;
  readonly rationaleGraceMin: number;
  readonly rationaleMinChars: number;
  /** GitHub logins whose rationale comment counts (OP · owner accounts) — a marker comment from anyone else never enables a waiver. */
  readonly rationaleAuthors: readonly string[];
  /** REVIEW-WAIVER-OWN-TICK ③: no rationale comment after the grace → the train manager posts an AI-drafted rationale (comment carrying
   *  `marker`, never counted as a human rationale) · `afterMin` later, still no human rationale and still the same FAIL → that draft is
   *  the rationale of a delegation waiver. A security finding never takes this path (it escalates first). */
  readonly autoRationale: { readonly enabled: boolean; readonly afterMin: number; readonly marker: string };
  /** The AI reason (graphs/land/review-waiver-reason.yaml): brain grade or route (role-llm agentVoiceLlm) · hard timeout · length cap. */
  readonly ai: { readonly brain: string; readonly timeoutMs: number; readonly reasonChars: number };
  /** Finding classes OP writes in the rationale comment (`[<id>]` per line, in finding order) → their Korean label. */
  readonly classes: Readonly<Record<string, string>>;
  readonly unclassifiedLabel: string;
  /** Finding classes eligible for a crown decision. */
  readonly crownEscalationClasses: readonly 'security'[];
  readonly card: {
    readonly raisedBy: string; readonly tier: string; readonly voidOnHeadChange: boolean;
    readonly voidReason: string; readonly crownVia: readonly string[]; readonly maxFindings: number; readonly findingLines: number;
    readonly lineChars: number; readonly rationaleChars: number; readonly yesReasons: readonly string[]; readonly noReasons: readonly string[];
    readonly batchGroup: string;
    /** Decision kind ref (`kind:<kind>` · `eln decisions list --kind <kind>`). */
    readonly kind: string;
  };
  readonly auditLedger: string;
  readonly statePath: string;
  readonly digest: { readonly hourKst: number; readonly kind: string; readonly sendWhenEmpty: boolean };
  /** REVIEW-WAIVER-COLLECT-THROUGHPUT (12-11 03:39 · 3/406 PRs measured a run · p0 ⊕ over-strict PRs never judged): the PRs measured
   *  and judged first, on their current head, outside the budget deferral (at most `maxPerRun`) · null = section absent (no priority). */
  readonly priority: {
    /** Tags of a land lane queue line (`<pr>|<text>`) that make the PR a priority (e.g. p0). */
    readonly laneTags: readonly string[];
    /** A FAIL PR with an authorized rationale comment (require.rationale_*) written after its newest FAIL is a priority. */
    readonly overStrict: boolean;
    /** Comment reads (one PR each) per run spent finding over-strict PRs · a read is reused until the PR's activity or FAIL changes. */
    readonly commentReadsPerRun: number;
    /** Priority PRs measured ⊕ judged ⊕ waived regardless of the budget per run (the rest of the priority set waits like any PR). */
    readonly maxPerRun: number;
    /** Maximum time to start priority admission measurements, counted after discovery and head refresh. */
    readonly measureBudgetSec?: number;
  } | null;
  /** One run's health: a run at least `slowAfterMs` long is named in the tick line · the run lock is broken by age only after
   *  `lockStaleMs` (a dead holder is broken at once). */
  readonly run: {
    readonly slowAfterMs: number; readonly lockStaleMs: number;
    /** REVIEW-WAIVER-OWN-TICK: the waiver's own trigger cadence (graphs/triggers/review-waiver.yaml max_wait mirrors it · contract test). */
    readonly tickEveryMin: number;
    /** No completed run for this long = stale → one channel line on loop:train-manager (KPI review_waiver_decision_age_min). */
    readonly staleAlarmMin: number;
    /** The land tick runs the waiver inline when its own tick is stale (the device never stops while the own trigger is missing). */
    readonly landTickFallback: boolean;
    /** REVIEW-WAIVER-BUDGET (12-06 02:36Z: first own-tick run timed out at 15 min — 57 FAIL PRs × 3–12 s admission each): collect ⊕
     *  judge stop starting new PRs after this many seconds (waive gets as much again) · the rest go first next run (fair order). */
    readonly budgetSec: number;
    /** REVIEW-FAIL-AUTO-CLASSIFY-DELEGATE (12-12 21:41Z «deferred judge 52» · 46 of 58 terra-FAIL PRs never judged): the judge's own
     *  window, measured from the judge's start (collect can no longer starve it) · absent = budgetSec. */
    readonly judgeBudgetSec?: number;
    /** A measured admission is reused while the PR's head ⊕ review/waiver fingerprint is unchanged, for at most this long. */
    readonly admissionCacheMin: number;
    /** DELEGATION-SEC4-EDGE: at least this many admissions are measured every run (absent = 0) · the measure window starts when
     *  measuring starts (listing the open PRs is not measuring). */
    readonly measureMinPerRun: number;
    /** Between sweeps, only recent FAILs enter the background admission queue. */
    readonly recentFailH?: number;
    readonly sweepEveryMin?: number;
  };
}
/** DELEGATION-SEC4-EDGE (graphs/policies/review-waiver-delegation.yaml `security4_rule`). */
export interface Sec4Rule {
  readonly enabled: boolean;
  readonly alwaysCrownClasses: readonly string[];
  readonly alwaysCrownPaths: readonly RegExp[];
  /** SECURITY-PRE-LAND-GATE-REMOVE: the files that still need the Crown's signature BEFORE landing while security is post-land —
   *  the policies that define the delegation's own scope (`pre_sign_paths` · absent = alwaysCrownPaths). Everything else of the
   *  guard (security-4 classes · waiver code · the independent check) moves after landing. */
  readonly preSignPaths: readonly RegExp[];
  readonly requireDispositions: boolean;
  readonly check: {
    readonly timeoutMs: number; readonly reasonChars: number;
    readonly reviewerFamilies: readonly { readonly family: string; readonly re: RegExp }[];
    readonly forbiddenFamilies: readonly string[];
    readonly brainByReviewerFamily: Readonly<Record<string, string>>;
    readonly cacheMin: number;
  };
  readonly noticeTo: string;
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const fail = (m: string): never => { throw new Error(`review-waiver-delegation policy: ${m}`); };
const sect = (o: Record<string, unknown>, k: string): Record<string, unknown> => (isObj(o[k]) ? o[k] as Record<string, unknown> : fail(`${k} section missing`));
const str = (o: Record<string, unknown>, k: string, w: string): string => (typeof o[k] === 'string' && (o[k] as string).trim() ? (o[k] as string).trim() : fail(`${w}${k} must be a non-empty string`));
const bool = (o: Record<string, unknown>, k: string, w: string): boolean => (typeof o[k] === 'boolean' ? o[k] as boolean : fail(`${w}${k} must be true/false`));
const int = (o: Record<string, unknown>, k: string, w: string, min = 0): number => (typeof o[k] === 'number' && Number.isInteger(o[k]) && (o[k] as number) >= min ? o[k] as number : fail(`${w}${k} must be an integer ≥ ${min}`));
const strs = (o: Record<string, unknown>, k: string, w: string): string[] => {
  const v = o[k];
  if (!Array.isArray(v) || !v.length || v.some(x => typeof x !== 'string' || !x.trim())) fail(`${w}${k} must be a non-empty list of strings`);
  return v as string[];
};
const time = (o: Record<string, unknown>, k: string, w: string): string => {
  const s = str(o, k, w);
  if (!Number.isFinite(Date.parse(s))) fail(`${w}${k} is not an ISO time`);
  return s;
};

/** Parse the YAML text — every key is required (a missing knob is an error, never a silent default). */
export function parseReviewWaiverPolicy(text: string): ReviewWaiverPolicy {
  const p = parse(text) as unknown;
  if (!isObj(p)) fail('not a mapping');
  const root = p as Record<string, unknown>;
  if (!Array.isArray(root.delegations)) fail('delegations must be a list');
  const delegations = (root.delegations as unknown[]).map((d, i): Delegation => {
    if (!isObj(d)) return fail(`delegations[${i}] must be a mapping`);
    const w = `delegations[${i}].`;
    const scope = isObj(d.scope) ? d.scope : fail(`${w}scope missing`);
    const id = str(d, 'id', w);
    if (!/^[a-z0-9][a-z0-9-]*$/.test(id)) fail(`${w}id must be lower-case letters, digits and dashes`);
    return { id, grantedBy: str(d, 'granted_by', w), grantedAt: time(d, 'granted_at', w), directive: str(d, 'directive', w), approval: str(d, 'approval', w),
      expiresAt: time(d, 'expires_at', w), functionalMustFix: bool(scope, 'functional_must_fix', `${w}scope.`), security4PathContact: bool(scope, 'security4_path_contact', `${w}scope.`) };
  });
  if (new Set(delegations.map(d => d.id)).size !== delegations.length) fail('delegation ids must be unique');
  const req = sect(root, 'require'); const card = sect(root, 'card'); const audit = sect(root, 'audit'); const digest = sect(root, 'digest');
  const classesRaw = sect(root, 'classes');
  const classes: Record<string, string> = {};
  for (const [k, v] of Object.entries(classesRaw)) {
    if (!/^[a-z][a-z-]*$/.test(k) || typeof v !== 'string' || !v.trim()) fail(`classes.${k} must map a lower-case id to a label`);
    classes[k] = (v as string).trim();
  }
  if (!Object.keys(classes).length) fail('classes must not be empty');
  const crownEscalationClasses = strs(root, 'crown_escalation_classes', '');
  if (crownEscalationClasses.some(cls => cls !== 'security')) fail('crown_escalation_classes only accepts security');
  const hourKst = int(digest, 'hour_kst', 'digest.');
  if (hourKst > 23) fail('digest.hour_kst must be 0..23');
  const chips = (k: string): string[] => {
    const v = strs(card, k, 'card.');
    if (v.length > 6 || v.some(x => Array.from(x).length > 40)) fail(`card.${k} must be 1..6 chips of ≤ 40 characters`);
    return v;
  };
  const security4Rule = ((): Sec4Rule | null => {
    if (root.security4_rule === undefined) return null;
    const r = sect(root, 'security4_rule'); const c = sect(r, 'check'); const w = 'security4_rule.';
    const fams = sect(c, 'reviewer_families');
    const reviewerFamilies = Object.entries(fams).map(([family, re]) => {
      if (typeof re !== 'string' || !re.trim()) fail(`${w}check.reviewer_families.${family} must be a regex string`);
      try { return { family, re: new RegExp(re as string, 'i') }; } catch { return fail(`${w}check.reviewer_families.${family} is not a valid regex`); }
    });
    if (!reviewerFamilies.length) fail(`${w}check.reviewer_families must not be empty`);
    const brains = sect(c, 'brain_by_reviewer_family');
    const brainByReviewerFamily: Record<string, string> = {};
    for (const [fam, b] of Object.entries(brains)) {
      if (typeof b !== 'string' || !b.trim()) fail(`${w}check.brain_by_reviewer_family.${fam} must be a grade or route id`);
      if (!reviewerFamilies.some(f => f.family === fam)) fail(`${w}check.brain_by_reviewer_family.${fam} names no reviewer family`);
      brainByReviewerFamily[fam] = (b as string).trim();
    }
    const forbiddenFamilies = Array.isArray(c.forbidden_families) ? (c.forbidden_families as unknown[]).map(String) : fail(`${w}check.forbidden_families must be a list`);
    const paths = Array.isArray(r.always_crown_paths) ? (r.always_crown_paths as unknown[]) : fail(`${w}always_crown_paths must be a list`);
    const rx = (key: string, list: unknown[]) => list.map((x, i) => { if (typeof x !== 'string' || !x.trim()) fail(`${w}${key}[${i}] must be a regex string`); try { return new RegExp(x as string, 'i'); } catch { return fail(`${w}${key}[${i}] is not a valid regex`); } });
    const preSign = r.pre_sign_paths === undefined ? paths : Array.isArray(r.pre_sign_paths) ? (r.pre_sign_paths as unknown[]) : fail(`${w}pre_sign_paths must be a list`);
    return {
      enabled: bool(r, 'enabled', w),
      alwaysCrownClasses: strs(r, 'always_crown_classes', w),
      alwaysCrownPaths: paths.map((x, i) => { if (typeof x !== 'string' || !x.trim()) fail(`${w}always_crown_paths[${i}] must be a regex string`); try { return new RegExp(x as string, 'i'); } catch { return fail(`${w}always_crown_paths[${i}] is not a valid regex`); } }),
      preSignPaths: rx('pre_sign_paths', preSign),
      requireDispositions: bool(r, 'require_dispositions', w),
      check: { timeoutMs: int(c, 'timeout_ms', `${w}check.`, 1000), reasonChars: int(c, 'reason_chars', `${w}check.`, 40), reviewerFamilies, forbiddenFamilies,
        brainByReviewerFamily, cacheMin: int(c, 'cache_min', `${w}check.`, 1) },
      noticeTo: str(r, 'notice_to', w),
    };
  })();
  const batchGroup = str(card, 'batch_group', 'card.');
  if (!/^[a-z0-9-]{1,32}$/.test(batchGroup)) fail('card.batch_group must be lower-case letters, digits and dashes');
  return {
    delegations,
    security4Rule,
    pregateStatus: strs(req, 'pregate_status', 'require.'),
    pregateCarriedOk: bool(req, 'pregate_carried_ok', 'require.'),
    rationaleMarkers: strs(req, 'rationale_markers', 'require.').map(s => s.toLowerCase()),
    rationaleAfterReview: bool(req, 'rationale_after_review', 'require.'),
    rationaleGraceMin: int(req, 'rationale_grace_min', 'require.'),
    rationaleMinChars: int(req, 'rationale_min_chars', 'require.', 1),
    rationaleAuthors: strs(req, 'rationale_authors', 'require.').map(a => a.toLowerCase()),
    autoRationale: (() => { const a = sect(req, 'auto_rationale'); return { enabled: bool(a, 'enabled', 'require.auto_rationale.'), afterMin: int(a, 'after_min', 'require.auto_rationale.'), marker: str(a, 'marker', 'require.auto_rationale.').toLowerCase() }; })(),
    ai: (() => { const a = sect(root, 'ai'); return { brain: str(a, 'brain', 'ai.'), timeoutMs: int(a, 'timeout_ms', 'ai.', 1000), reasonChars: int(a, 'reason_chars', 'ai.', 40) }; })(),
    classes, unclassifiedLabel: str(root, 'unclassified_label', ''), crownEscalationClasses: crownEscalationClasses as 'security'[],
    card: { raisedBy: str(card, 'raised_by', 'card.'), tier: str(card, 'tier', 'card.'),
      voidOnHeadChange: bool(card, 'void_on_head_change', 'card.'), voidReason: str(card, 'void_reason', 'card.'), crownVia: strs(card, 'crown_via', 'card.'),
      maxFindings: int(card, 'max_findings', 'card.', 1), findingLines: int(card, 'finding_lines', 'card.', 1), lineChars: int(card, 'line_chars', 'card.', 10),
      rationaleChars: int(card, 'rationale_chars', 'card.', 20), yesReasons: chips('yes_reasons'), noReasons: chips('no_reasons'), batchGroup,
      kind: (() => { const k = str(card, 'kind', 'card.'); if (!/^[a-z0-9-]{1,32}$/.test(k)) fail('card.kind must be lower-case letters, digits and dashes'); return k; })() },
    auditLedger: str(audit, 'ledger', 'audit.'),
    statePath: str(audit, 'state', 'audit.'),
    digest: { hourKst, kind: str(digest, 'kind', 'digest.'), sendWhenEmpty: bool(digest, 'send_when_empty', 'digest.') },
    priority: root.priority === undefined ? null : (() => { const r = sect(root, 'priority'); const w = 'priority.';
      return { laneTags: strs(r, 'lane_tags', w).map(t => t.trim().toLowerCase()), overStrict: bool(r, 'over_strict', w),
        commentReadsPerRun: int(r, 'comment_reads_per_run', w), maxPerRun: int(r, 'max_per_run', w, 1),
        measureBudgetSec: r.measure_budget_sec === undefined ? undefined : int(r, 'measure_budget_sec', w, 1) }; })(),
    run: (() => { const r = sect(root, 'run'); return { slowAfterMs: int(r, 'slow_after_sec', 'run.', 1) * 1000, lockStaleMs: int(r, 'lock_stale_min', 'run.', 1) * 60_000,
      tickEveryMin: int(r, 'tick_every_min', 'run.', 1), staleAlarmMin: int(r, 'stale_alarm_min', 'run.', 1), landTickFallback: bool(r, 'land_tick_fallback', 'run.'),
      budgetSec: int(r, 'budget_sec', 'run.', 10), admissionCacheMin: int(r, 'admission_cache_min', 'run.'),
      ...(r.judge_budget_sec === undefined ? {} : { judgeBudgetSec: int(r, 'judge_budget_sec', 'run.', 10) }),
      measureMinPerRun: r.measure_min_per_run === undefined ? 0 : int(r, 'measure_min_per_run', 'run.'),
      recentFailH: r.recent_fail_h === undefined ? undefined : int(r, 'recent_fail_h', 'run.', 1),
      sweepEveryMin: r.sweep_every_min === undefined ? undefined : int(r, 'sweep_every_min', 'run.', 1) }; })(),
  };
}

export function loadReviewWaiverPolicy(path = process.env.ELANOUS_REVIEW_WAIVER_POLICY ?? REVIEW_WAIVER_POLICY_FILE): ReviewWaiverPolicy {
  return parseReviewWaiverPolicy(readFileSync(path, 'utf8'));
}

/** Unreadable delegation file or a missing/invalid `at` is not a card. Callers wait fail-closed. */
export function tryLoadReviewWaiverPolicy(path = process.env.ELANOUS_REVIEW_WAIVER_POLICY ?? REVIEW_WAIVER_POLICY_FILE): { ok: true; policy: ReviewWaiverPolicy } | { ok: false; why: string } {
  try {
    return { ok: true, policy: loadReviewWaiverPolicy(path) };
  } catch (e) {
    return { ok: false, why: e instanceof Error ? e.message : String(e) };
  }
}

/** The delegation in force at `now` (granted · not expired) — null = none. */
export function activeDelegation(policy: ReviewWaiverPolicy, now: Date): Delegation | null {
  const t = now.getTime();
  return policy.delegations.find(d => Date.parse(d.grantedAt) <= t && t < Date.parse(d.expiresAt)) ?? null;
}

// ── pure judgement ──────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface PregateFact { readonly status: string; readonly head: string; readonly carried: boolean }
export interface ReviewFact { readonly securityFindings: readonly string[]; readonly mustFix: readonly string[]; readonly reviewer: string; readonly failAt: string | null }
export interface RationaleFact { readonly at: string; readonly author: string; readonly text: string; readonly url?: string }
export interface WaiverFacts {
  readonly pr: number; readonly head: string;
  /** The head the blocking FAIL was measured on and whether it is this head or an equal PR-own diff (kit/receipt-identity). */
  readonly failHead: string; readonly reviewed: 'same-head' | 'carried' | 'changed';
  readonly pregate: PregateFact | null;
  /** null = the review row could not be read (unknown shape → repair). */
  readonly review: ReviewFact | null;
  readonly securityPathContact: boolean;
  /** null = no rationale comment (or comments unreadable). */
  readonly rationale: RationaleFact | null;
  /** DELEGATION-SEC4-EDGE: the security-4 guard facts (read only when the PR touches a security-4 path and the rule is enabled) ·
   *  `check` undefined = not run yet (the judge asks for it once everything else holds). */
  readonly sec4?: { readonly alwaysCrown: readonly string[]; readonly check?: Sec4Check;
    /** SECURITY-PRE-LAND-GATE-REMOVE: `waiver:<file>` for every PR file matching `pre_sign_paths` — read on its own, not through alwaysCrown. */
    readonly preSign?: readonly string[] };
  /** SECURITY-PRE-LAND-GATE-REMOVE: graphs/policies/security-review.yaml is post-land this run — security never escalates before
   *  landing (security findings · security-4 classes · waiver code · the independent check → after landing: security FU window ⊕ the
   *  daily auto-waiver digest to 대표); only `pre_sign_paths` (the delegation's own scope policies) still ask the Crown first. */
  readonly postLand?: boolean;
}
/** The independent check of a security-4 PR's residual findings (graphs/land/review-waiver-sec4-check.yaml). */
export interface Sec4Check {
  readonly verdict: 'edge' | 'doubt';
  /** Why (doubt) or a summary (edge). */
  readonly why: string;
  readonly reviewerFamily: string | null;
  /** The route asked · the model that answered («provider/model») · its family. */
  readonly route: string | null; readonly model: string | null; readonly family: string | null;
  /** One per residual finding, in review order. */
  readonly findings: readonly { readonly cls: 'edge' | 'security' | null; readonly reason: string }[];
  readonly at: string;
}
export type WaiverJudgement =
  | { readonly kind: 'waive'; readonly delegation: Delegation; readonly why: string;
      /** SECURITY-PRE-LAND-GATE-REMOVE: waived on the post-land rule with security contact → the OP notice still goes out (no check ran). */
      readonly postLandSecurity?: boolean }
  | { readonly kind: 'escalate'; readonly reasons: readonly string[] }
  | { readonly kind: 'repair'; readonly reasons: readonly string[] }
  | { readonly kind: 'wait'; readonly why: string }
  /** DELEGATION-SEC4-EDGE: everything holds except the independent check, which has not run yet → run it, then judge again. */
  | { readonly kind: 'check' };

/** R1-EDGE-JUDGEMENT-HONORED: the reviewer seat's r1 classification row saved beside the review
 *  (`review-results/pr-<pr>-<head12>.json` field `reviewerClassification`). Only a row for this head written by the reviewer seat
 *  is returned; a missing file, a row for an older head, or a row another writer left is no row (the engine core stands). */
export function readReviewerClassification(stateRoot: string, pr: number, head: string): ReviewerClassification | null {
  let row: Record<string, unknown> | null = null;
  try {
    const parsed = JSON.parse(readFileSync(join(stateRoot, 'review-results', `pr-${pr}-${head.slice(0, 12)}.json`), 'utf8')) as unknown;
    row = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null;
  } catch { return null; }
  const raw = row?.reviewerClassification;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  if (typeof rec.head !== 'string' || typeof rec.by !== 'string' || !Array.isArray(rec.lines)) return null;
  const lines = rec.lines.flatMap(line => {
    if (!line || typeof line !== 'object' || Array.isArray(line)) return [];
    const item = line as Record<string, unknown>;
    if (typeof item.cls !== 'string' || !item.cls.trim()) return [];
    return [{ cls: item.cls, ...(typeof item.reason === 'string' ? { reason: item.reason } : {}) }];
  });
  return reviewerRowFor({ head: rec.head, by: rec.by, lines }, head);
}

/** The rationale comment for a FAIL: the newest comment carrying a marker (written at/after the FAIL when the policy asks). */
const CONTRADICTION_RATIONALE = '[review-waiver:contradiction]';

export function pickRationale(comments: readonly RationaleFact[], failAt: string | null, policy: ReviewWaiverPolicy, head?: string): RationaleFact | null {
  const failMs = failAt ? Date.parse(failAt) : NaN;
  // A marker alone is no rationale: the comment must say why, in at least rationale_min_chars characters besides the markers.
  const substance = (t: string) => {
    let rest = t.toLowerCase();
    for (const m of policy.rationaleMarkers) rest = rest.split(m).join(' ');
    return Array.from(rest.replace(/[\s\p{P}\p{S}]+/gu, '')).length;
  };
  // Only an authorized author's comment counts (policy rationale_authors) — anyone can comment on a PR.
  const hits = comments.filter(c => policy.rationaleAuthors.includes(c.author.toLowerCase())
    // The train manager's own AI-drafted rationale is posted under the same account: never a human rationale.
    && !c.text.toLowerCase().includes(policy.autoRationale.marker)
    && (!c.text.startsWith(CONTRADICTION_RATIONALE)
      || (head && failAt && c.text.startsWith(`${CONTRADICTION_RATIONALE} ${head} ${failAt}\n`)))
    && policy.rationaleMarkers.some(m => c.text.toLowerCase().includes(m)) && substance(c.text) >= policy.rationaleMinChars
    && (!policy.rationaleAfterReview || (Number.isFinite(failMs) && Date.parse(c.at) >= failMs)));
  return hits.sort((a, b) => Date.parse(a.at) - Date.parse(b.at)).at(-1) ?? null;
}

/** OP's class of each non-security finding, in finding order: the `[<class id>]` tags of the rationale comment, one per line, in
 *  the order written (the comment format the policy documents) · a finding with no tag left = unclassified (null). */
export function classifyFindings(mustFix: readonly string[], rationale: RationaleFact | null, policy: ReviewWaiverPolicy): (string | null)[] {
  const ids = Object.keys(policy.classes);
  const tags: string[] = [];
  for (const line of (rationale?.text ?? '').split('\n')) {
    const low = line.toLowerCase();
    const hit = ids.map(id => ({ id, at: low.indexOf(`[${id}]`) })).filter(x => x.at >= 0).sort((a, b) => a.at - b.at)[0];
    if (hit) tags.push(hit.id);
  }
  return mustFix.map((_, i) => tags[i] ?? null);
}

/** ALL conditions or nothing: auto-waive · wait (only the rationale is missing, inside the grace) · escalate confirmed security findings or record repair. */
export const NO_RATIONALE = 'The pull request has no rationale comment';

export function judgeWaiver(f: WaiverFacts, policy: ReviewWaiverPolicy, now: Date): WaiverJudgement {
  const reasons: string[] = [];
  const delegation = activeDelegation(policy, now);
  if (!delegation) reasons.push('No active standing delegation');
  if (!f.pregate) reasons.push('No verification receipt for this commit');
  else if (!policy.pregateStatus.includes(f.pregate.status)) reasons.push(`Pre-landing checks did not pass (${f.pregate.status})`);
  else if (f.pregate.head !== f.head && !f.pregate.carried) reasons.push('The verification receipt belongs to a different commit with unverified changes');
  else if (f.pregate.carried && !policy.pregateCarriedOk) reasons.push('The passing receipt belongs to a different commit');
  if (f.reviewed === 'changed') reasons.push('The current changes differ from the reviewed changes');
  const security = !f.postLand && !!f.review && f.review.securityFindings.length > 0;
  if (!f.review) reasons.push('Review findings could not be read');
  else {
    if (security) reasons.push(`Security findings: ${f.review.securityFindings.slice(0, 2).join('; ')}`.slice(0, 200));
    if (delegation && !delegation.functionalMustFix && f.review.mustFix.length) reasons.push('Required functional fixes fall outside the standing delegation');
  }
  if (delegation && !f.postLand && f.securityPathContact && !delegation.security4PathContact) reasons.push('Changes to security-sensitive files fall outside the standing delegation');
  let wait: string | null = null;
  if (!f.rationale) {
    const failMs = f.review?.failAt ? Date.parse(f.review.failAt) : NaN;
    const graceEnd = failMs + policy.rationaleGraceMin * 60_000;
    if (Number.isFinite(failMs) && now.getTime() < graceEnd) wait = `Waiting for a rationale comment until ${new Date(graceEnd).toISOString()}`;
    else reasons.push(NO_RATIONALE);
  }
  if (reasons.length) return { kind: security && policy.crownEscalationClasses.includes('security') ? 'escalate' : 'repair', reasons };
  if (wait) return { kind: 'wait', why: wait };
  // DELEGATION-SEC4-EDGE: a security-4 path with no security finding — the guard decides between the waiver and one 대표 card.
  const rule = policy.security4Rule;
  let sec4Why = '';
  const always = f.sec4?.alwaysCrown ?? [];
  if (rule?.enabled && f.postLand) {
    // SECURITY-PRE-LAND-GATE-REMOVE: post-land, only a delegation-scope policy file asks the Crown before landing.
    // pre_sign_paths is its own list: a file only there (not in always_crown_paths) still asks for the signature.
    const preSign = [...new Set([...(f.sec4?.preSign ?? []), ...always.filter(a => a.startsWith('waiver:') && rule.preSignPaths.some(re => re.test(a.slice('waiver:'.length))))])];
    if (preSign.length) return { kind: 'escalate', reasons: [`Delegation-scope policy files need the Crown's signature before landing: ${preSign.slice(0, 3).join(', ')}`] };
    const post = f.review!.securityFindings.length || f.securityPathContact || always.length;
    return { kind: 'waive', delegation: delegation!, why: `과한 리뷰(지적 ${f.review!.mustFix.length}건) · pregate ${f.pregate!.status} · 근거 ${f.rationale!.author}${post ? ' · 보안 사후(security-review.yaml post-land · 창 점수 FU)' : ''}`,
      ...(post ? { postLandSecurity: true } : {}) };
  }
  // An always-crown file (e.g. the waiver machinery, which is no security-4 path) brings the guard even without a security-4 contact.
  if (rule?.enabled && (f.securityPathContact || always.length)) {
    const guard: string[] = [];
    if (!f.sec4) guard.push('Security-path guard facts were not read');
    if (always.length) guard.push(`Files that always need the Crown's signature: ${always.slice(0, 3).join(', ')}`);
    if (rule.requireDispositions && classifyFindings(f.review!.mustFix, f.rationale, policy).some(c => c === null)) guard.push('Not every finding has a disposition in the rationale comment');
    if (!guard.length && f.sec4 && !f.sec4.check) return { kind: 'check' };
    if (!guard.length && f.sec4?.check?.verdict !== 'edge') guard.push(`Independent check: ${f.sec4?.check?.why ?? 'not run'}`.slice(0, 200));
    if (guard.length) return { kind: 'escalate', reasons: guard };
    sec4Why = ` · 보안4 경로 독립 판정 edge ${f.review!.mustFix.length}건 (${f.sec4!.check!.model})`;
  }
  return { kind: 'waive', delegation: delegation!, why: `과한 리뷰(보안 아닌 지적 ${f.review!.mustFix.length}건) · pregate ${f.pregate!.status} · 근거 ${f.rationale!.author}${sec4Why}` };
}

/** DELEGATION-SEC4-EDGE: files of the PR a waiver never covers (always_crown_classes of security4-paths.yaml ⊕ always_crown_paths). */
/** SECURITY-PRE-LAND-GATE-REMOVE: the PR files under `pre_sign_paths` (as `waiver:<file>`) — independent of always_crown_paths. */
export function sec4PreSign(files: readonly string[], rule: Sec4Rule): string[] {
  return [...new Set(files.filter(f => rule.preSignPaths.some(re => re.test(f))).map(f => `waiver:${f}`))];
}

export function sec4AlwaysCrown(files: readonly string[], rule: Sec4Rule): string[] {
  const byClass = security4Hits(files).filter(h => rule.alwaysCrownClasses.includes(h.split(':')[0]!));
  const byPath = files.filter(f => rule.alwaysCrownPaths.some(re => re.test(f))).map(f => `waiver:${f}`);
  return [...new Set([...byClass, ...byPath])];
}

/** The model family of a reviewer id or an answering «provider/model» (first matching reviewer_families regex) · null = none. */
export function modelFamily(id: string | null | undefined, rule: Sec4Rule): string | null {
  if (!id?.trim()) return null;
  return rule.check.reviewerFamilies.find(f => f.re.test(id.trim()))?.family ?? null;
}

export const REVIEW_WAIVER_SEC4_CHECK_GRAPH = resolve(import.meta.dir, '../../graphs/land/review-waiver-sec4-check.yaml');
/** The LLM of the independent check for one route / grade: answers the text and the model that answered · null = no route. */
export type Sec4Llm = (brain: string) => ((prompt: string) => Promise<{ text: string; model: string }>) | null;
export interface Sec4CheckInput {
  readonly pr: number; readonly title: string; readonly files: readonly string[]; readonly mustFix: readonly string[];
  readonly rationale: string | null; readonly reviewer: string;
}

/** Run the independent check (an LLM node of another family ⊕ a rule decision). Rule fallback: anything short of «every finding edge
 *  with a reason, answered by a model of another, allowed family inside the timeout» is a doubt. Never throws. */
export async function runSec4Check(i: Sec4CheckInput, rule: Sec4Rule, llmFor: Sec4Llm | null, o: { root: string; now: Date; graphPath?: string; runGraph?: RunReviewWaiverOptions['runGraph'] }): Promise<Sec4Check> {
  const reviewerFamily = modelFamily(i.reviewer, rule);
  const at = o.now.toISOString();
  const route = reviewerFamily ? rule.check.brainByReviewerFamily[reviewerFamily] ?? null : null;
  let model: string | null = null;
  const doubt = (why: string, findings: Sec4Check['findings'] = []): Sec4Check => ({ verdict: 'doubt', why, reviewerFamily, route, model, family: modelFamily(model, rule), findings, at });
  if (!reviewerFamily) return doubt(`reviewer family unknown (${i.reviewer || '?'})`);
  if (!route) return doubt(`no independent brain for reviewer family ${reviewerFamily}`);
  if (!i.mustFix.length) return doubt('no residual findings to classify');
  let llm: ReturnType<Sec4Llm> = null;
  try { llm = llmFor ? llmFor(route) : null; } catch { llm = null; }
  if (!llm) return doubt(`independent LLM unavailable (${route})`);
  try {
    const input = { pr: i.pr, title: i.title, files: i.files.slice(0, 40), findings: i.mustFix, rationale: i.rationale };
    const { state, outputOf, model: answered } = await runCheckGraph(o.graphPath ?? REVIEW_WAIVER_SEC4_CHECK_GRAPH, input, llm, rule.check.timeoutMs, o);
    model = answered;
    // The run must have ended in `done` (never `failed` or cut short) …
    if (state.status !== 'done') return doubt(`check graph ended ${String(state.status)}`);
    const parsed = outputOf('classify');
    if (!parsed || typeof parsed.verdicts !== 'string') return doubt('malformed answer (no verdicts)');
    // The graph must have ended at `done` through the rule decision `decide`, and that decision must be edge.
    const path = Array.isArray(state.path) ? state.path : [];
    const decided = path.at(-1) === 'done' && path.at(-2) === 'decide' ? outputOf('decide')?.choice : undefined;
    const verdicts = String(parsed.verdicts).split(',').map(v => v.trim().toLowerCase()).filter(Boolean);
    const reasons = typeof parsed.reasons === 'string' ? parsed.reasons.split('||').map(r => cut(r, rule.check.reasonChars)) : [];
    const findings = i.mustFix.map((_, k) => {
      const v = verdicts[k];
      return { cls: v === 'edge' || v === 'security' ? v : null, reason: reasons[k] ?? '' } as const;
    });
    const fam = modelFamily(model, rule);
    if (!model || !fam) return doubt(`answering model family unknown (${model ?? 'none'})`, findings);
    if (fam === reviewerFamily) return doubt(`answered by the reviewer's own family (${model})`, findings);
    if (rule.check.forbiddenFamilies.includes(fam)) return doubt(`answered by a forbidden family (${model})`, findings);
    if (verdicts.length !== i.mustFix.length) return doubt(`${verdicts.length} verdicts for ${i.mustFix.length} findings`, findings);
    const sec = findings.findIndex(f => f.cls !== 'edge');
    if (sec >= 0) return doubt(`finding ${sec + 1} classified ${findings[sec]!.cls ?? 'unknown'}: ${findings[sec]!.reason || '(no reason)'}`, findings);
    if (findings.some(f => !f.reason)) return doubt('a finding has no reason', findings);
    // … and the model's own outcome must say edge (verdicts and outcome that disagree are a doubt).
    if (parsed.outcome !== 'edge') return doubt(`the check's outcome is ${String(parsed.outcome ?? 'missing')} although every verdict is edge`, findings);
    if (decided !== 'edge') return doubt(`the check graph's decision is ${String(decided ?? 'missing')}`, findings);
    return { verdict: 'edge', why: `${findings.length} findings edge`, reviewerFamily, route, model, family: fam, findings, at };
  } catch (error) {
    return doubt(`check failed: ${error instanceof Error ? error.message.slice(0, 120) : 'unknown'}`);
  }
}

type CheckOutput = { verdicts?: unknown; reasons?: unknown; outcome?: unknown; choice?: unknown } | null;
/** One run of an independent-check graph (the security-4 check · the triage recheck) inside the timeout: the run state, each node's
 *  last ok output by node id (`classify` = the LLM's answer · `decide` = the rule decision) and the model that answered · throws on
 *  a timeout or a runner error (the callers turn that into their fail-closed answer). */
async function runCheckGraph(graphPath: string, input: unknown, ask: (prompt: string) => Promise<{ text: string; model: string }>, timeoutMs: number,
  o: { root: string; runGraph?: RunReviewWaiverOptions['runGraph'] }) {
  let model: string | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const run = o.runGraph ?? (await import('../graph-runner/runner.js')).runGraph;
    const callLLM = async (prompt: string): Promise<string> => { const r = await ask(prompt); model = r.model; return r.text; };
    const graph = run(graphPath, { quiet: true, input: JSON.stringify(input), deps: { root: o.root, callLLM } } as Parameters<typeof run>[1]);
    const late = new Promise<never>((_, rej) => { timer = setTimeout(() => rej(new Error(`timeout ${timeoutMs}ms`)), timeoutMs); });
    const state = await Promise.race([graph, late]);
    const outputOf = (id: string): CheckOutput => {
      const n = [...state.nodes].reverse().find(x => (x as { nodeId?: string }).nodeId === id && x.ok);
      if (!n) return null;
      try { return JSON.parse(typeof n.output === 'string' ? n.output : JSON.stringify(n.output ?? null)) as CheckOutput; } catch { return null; }
    };
    return { state, outputOf, model: model as string | null };
  } finally { if (timer) clearTimeout(timer); }
}

export const REVIEW_TRIAGE_RECHECK_GRAPH = resolve(import.meta.dir, '../../graphs/land/review-triage-recheck.yaml');
/** REVIEW-TRIAGE-DEFAULT-NOT-EDGE ① — the second judgment of the findings no triage rule decided. */
export interface TriageRecheck {
  /** One per finding of the FAIL, in review order: `edge` · `core` · null (not asked · fail-closed). */
  readonly verdicts: readonly ('edge' | 'core' | null)[];
  readonly reasons: readonly string[];
  /** Why the answer was refused (fail-closed) · null = accepted. */
  readonly refused: string | null;
  readonly route: string | null; readonly model: string | null; readonly at: string;
}
export interface TriageRecheckInput {
  readonly pr: number; readonly title: string; readonly files: readonly string[]; readonly reviewer: string;
  readonly findings: readonly string[];
  /** The indexes of `findings` asked about (recheckTargets) — the others stay null. */
  readonly targets: readonly number[];
  /** The brain route per reviewer family (review-finding-triage.yaml recheck.brain_by_reviewer_family). */
  readonly routes: Readonly<Record<string, string>>;
}

/** ① Ask an independent brain (the recheck route for the reviewer's family · the security-4 check's family rules: an answer of another,
 *  allowed family only · its timeout) whether each target finding is `core` or `edge` (graphs/land/review-triage-recheck.yaml).
 *  Anything short of «one `edge` / `core` verdict per target with a reason, by an allowed independent family, inside the timeout»
 *  refuses the whole answer (every verdict null → the findings keep blocking). Never throws. */
export async function runTriageRecheck(i: TriageRecheckInput, rule: Sec4Rule | null, llmFor: Sec4Llm | null,
  o: { root: string; now: Date; graphPath?: string; runGraph?: RunReviewWaiverOptions['runGraph'] }): Promise<TriageRecheck> {
  const at = o.now.toISOString();
  const none = i.findings.map(() => null);
  let route: string | null = null; let model: string | null = null;
  const refuse = (why: string): TriageRecheck => ({ verdicts: none, reasons: [], refused: why, route, model, at });
  if (!rule) return refuse('no independent brain policy (security4_rule)');
  const reviewerFamily = modelFamily(i.reviewer, rule);
  if (!reviewerFamily) return refuse(`reviewer family unknown (${i.reviewer || '?'})`);
  route = i.routes[reviewerFamily] ?? null;
  if (!route) return refuse(`no independent brain for reviewer family ${reviewerFamily}`);
  const targets = [...new Set(i.targets)].filter(k => k >= 0 && k < i.findings.length).sort((a, b) => a - b);
  if (!targets.length) return refuse('no finding to judge');
  let llm: ReturnType<Sec4Llm> = null;
  try { llm = llmFor ? llmFor(route) : null; } catch { llm = null; }
  if (!llm) return refuse(`independent LLM unavailable (${route})`);
  try {
    const input = { pr: i.pr, title: i.title, files: i.files.slice(0, 40), findings: targets.map(k => i.findings[k]) };
    const run = await runCheckGraph(o.graphPath ?? REVIEW_TRIAGE_RECHECK_GRAPH, input, llm, rule.check.timeoutMs, o);
    model = run.model;
    if (run.state.status !== 'done') return refuse(`recheck graph ended ${String(run.state.status)}`);
    const path = Array.isArray(run.state.path) ? run.state.path : [];
    if (!(path.at(-1) === 'done' && path.at(-2) === 'decide' && run.outputOf('decide')?.choice === 'ok')) return refuse('recheck graph did not record an answer');
    const parsed = run.outputOf('classify');
    if (!parsed || typeof parsed.verdicts !== 'string') return refuse('malformed answer (no verdicts)');
    const fam = modelFamily(model, rule);
    if (!model || !fam) return refuse(`answering model family unknown (${model ?? 'none'})`);
    if (fam === reviewerFamily) return refuse(`answered by the reviewer's own family (${model})`);
    if (rule.check.forbiddenFamilies.includes(fam)) return refuse(`answered by a forbidden family (${model})`);
    // #46224 terra r2 #2: no empty item is dropped — «edge,,edge» for two findings is malformed, never two edges.
    const words = parsed.verdicts.split(',').map(v => v.trim().toLowerCase());
    const reasons = typeof parsed.reasons === 'string' ? parsed.reasons.split('||').map(r => cut(r, rule.check.reasonChars)) : [];
    if (words.length !== targets.length) return refuse(`${words.length} verdicts for ${targets.length} findings`);
    if (targets.some((_, n) => !reasons[n])) return refuse('a finding has no reason');
    // #46224 terra r1 #2: one malformed verdict refuses the whole batch (never a partial answer).
    const bad = words.findIndex(w => w !== 'edge' && w !== 'core');
    if (bad >= 0) return refuse(`verdict ${bad + 1} is «${words[bad]}» (edge | core only)`);
    const verdicts: ('edge' | 'core' | null)[] = [...none];
    const why: string[] = i.findings.map(() => '');
    targets.forEach((k, n) => { verdicts[k] = words[n] as 'edge' | 'core'; why[k] = reasons[n] ?? ''; });
    return { verdicts, reasons: why, refused: null, route, model, at };
  } catch (error) {
    return refuse(`recheck failed: ${error instanceof Error ? error.message.slice(0, 120) : 'unknown'}`);
  }
}

/** The reason of an auto-waiver: the rationale comment (linked) ⊕ every finding with OP's class ⊕ the delegation id. */
export function composeAutoReason(o: { delegation: Delegation; rationale: RationaleFact; review: ReviewFact; classes: readonly (string | null)[] }, policy: ReviewWaiverPolicy): string {
  const label = (c: string | null) => (c ? policy.classes[c] ?? c : policy.unclassifiedLabel);
  return [
    `Automatic waiver under delegation ${o.delegation.id}`,
    `Rationale: ${o.rationale.url ?? 'pull request comment'} — ${o.rationale.author}`,
    ...o.review.mustFix.map((f, i) => `${i + 1}) [${label(o.classes[i] ?? null)}] ${f.replace(/\s+/g, ' ').slice(0, 200)}`),
  ].join('\n');
}

// ── AI reason ───────────────────────────────────────────────────────────────────────────────────────────────────────────────

export const REVIEW_WAIVER_REASON_GRAPH = resolve(import.meta.dir, '../../graphs/land/review-waiver-reason.yaml');
export type ReasonSource = 'ai' | 'custom' | 'template';
export interface AiReasonInput {
  readonly pr: number; readonly title: string; readonly securityFindings: readonly string[]; readonly mustFix: readonly string[];
  readonly rationale: string | null; readonly diffStats: string | null;
  /** The review row could not be read: nothing about the findings is known (never «0 findings»). */
  readonly unreadable?: boolean;
}
export interface AiReason { readonly reason: string; readonly classes: readonly (string | null)[]; readonly source: 'ai' | 'template'; readonly error?: string }
export type CallLlm = (prompt: string) => Promise<string>;

/** The reason when the AI is unavailable: counts ⊕ OP's rationale (never blocks a card or a waiver). */
export function templateReason(i: AiReasonInput, policy: ReviewWaiverPolicy): string {
  // States the facts only (no claim that the findings are harmless — that is the signer's judgement or the delegation's conditions).
  const head = i.unreadable ? 'Review findings could not be read. Verify them before signing.' : i.securityFindings.length ? `Verify the ${i.securityFindings.length} security findings before signing.` : `Open non-security findings: ${i.mustFix.length}.`;
  return cut(`${head}${i.rationale ? ` Rationale: ${i.rationale}` : ''}`, policy.ai.reasonChars);
}

/** Draft the reason with the LLM node of graphs/land/review-waiver-reason.yaml — hard timeout (policy ai.timeout_ms) · any failure
 *  (no LLM · timeout · malformed answer) = the template reason with source `template`. Never throws. */
export async function draftAiReason(i: AiReasonInput, policy: ReviewWaiverPolicy, callLLM: CallLlm | null, o: { root: string; graphPath?: string; runGraph?: RunReviewWaiverOptions['runGraph'] }): Promise<AiReason> {
  const fallback = (error: string): AiReason => ({ reason: templateReason(i, policy), classes: [], source: 'template', error });
  if (!callLLM) return fallback('no LLM');
  if (i.unreadable) return fallback('review unreadable');
  const ids = Object.keys(policy.classes);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const run = o.runGraph ?? (await import('../graph-runner/runner.js')).runGraph;
    const input = { pr: i.pr, title: i.title, security_findings: i.securityFindings, findings: i.mustFix, rationale: i.rationale, diff_stats: i.diffStats, allowed_classes: ids };
    const graph = run(o.graphPath ?? REVIEW_WAIVER_REASON_GRAPH, { quiet: true, input: JSON.stringify(input), deps: { root: o.root, callLLM } } as Parameters<typeof run>[1]);
    const late = new Promise<never>((_, rej) => { timer = setTimeout(() => rej(new Error(`timeout ${policy.ai.timeoutMs}ms`)), policy.ai.timeoutMs); });
    const state = await Promise.race([graph, late]);
    // The graph has one LLM node: its answer is the last successful node output that carries a `reason`.
    const parsed = [...state.nodes].reverse().filter(n => n.ok).map((n) => {
      try { return JSON.parse(typeof n.output === 'string' ? n.output : JSON.stringify(n.output ?? null)) as { reason?: unknown; classes?: unknown } | null; } catch { return null; }
    });
    const j = parsed.find(x => x && typeof x.reason === 'string') ?? {};
    const reason = typeof j.reason === 'string' ? j.reason.replace(/\s+/g, ' ').trim() : '';
    if (!reason) return fallback('empty AI reason');
    const classes = (typeof j.classes === 'string' ? j.classes.split(',') : []).map(c => { const t = c.trim().toLowerCase(); return ids.includes(t) ? t : null; });
    return { reason: cut(reason, policy.ai.reasonChars), classes: i.mustFix.map((_, k) => classes[k] ?? null), source: 'ai' };
  } catch (error) {
    return fallback(error instanceof Error ? error.message.slice(0, 120) : 'unknown');
  } finally { if (timer) clearTimeout(timer); }
}

/** Break-glass reason: a typed reason wins (custom) · else the AI draft (ai) · else the template (template). Keeps the AI draft. */
export async function resolveWaiverReason(custom: string | undefined, draft: () => Promise<AiReason>): Promise<{ reason: string; reasonSource: ReasonSource; aiDraft?: string }> {
  if (custom?.trim()) return { reason: custom.trim(), reasonSource: 'custom' };
  const d = await draft();
  return d.source === 'ai' ? { reason: d.reason, reasonSource: 'ai', aiDraft: d.reason } : { reason: d.reason, reasonSource: 'template' };
}

// ── ports ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface CardLedger {
  list(filters: { status?: 'open' | 'decided' | 'all' }): DecisionEntry[];
  raiseOnce(input: RaiseInput, ref: string): DecisionEntry;
  withdraw(id: string, reason: string): DecisionEntry;
}
export type PrState = 'OPEN' | 'MERGED' | 'CLOSED';
export interface ReviewWaiverPorts {
  now(): Date;
  /** Land state root: the waiver ledger, the audit ledger and the run state live under it. */
  readonly stateRoot: string;
  listPrs(): Promise<PrInfo[]>;
  /** The live review admission of this PR@head (review-hold.ts) · null = not wired. */
  admission(pr: PrInfo): ReviewAdmission | null;
  /** REVIEW-WAIVER-COLLECT-PREFILTER: does the review ledger hold any FAIL for this PR (any head)? A cheap index read · `false` = the
   *  admission can never be `review-fail`, so collect skips the costly admission (receipt identity = git per head) · absent / throws =
   *  measure the admission as before. */
  hasFail?(pr: number): boolean;
  /** REVIEW-WAIVER-BUDGET: a cheap key of what the admission reads besides the receipt (head ⊕ review/waiver fingerprint) · null /
   *  absent = never cached. */
  admissionKey?(pr: PrInfo): string | null;
  /** Wall clock for the run budget (ms) — tests drive it · default Date.now. */
  clock?(): number;
  /** REVIEW-WAIVER-COLLECT-THROUGHPUT: the land lane queue lines (`<pr>|<text>`) · absent / throws = no lane priority. */
  laneLines?(): readonly string[];
  /** REVIEW-WAIVER-COLLECT-THROUGHPUT: the newest FAIL time of this PR in the review ledger (any head) · null = none / unknown. */
  lastFailAt?(pr: number): string | null;
  pregate(pr: PrInfo): PregateFact | null;
  /** The residual findings of the FAIL measured on `failHead` (existing classifier) · null = unreadable. */
  review(pr: number, failHead: string): ReviewFact | null;
  /** LAND-GATE-WAIVER-NOT-REVIEW-WAIVER C2: the keys of the FAILs on file for this PR measured on `heads` (review-hold.ts reviewFailKeys ·
   *  PR · head · content) — recorded on the card when it is raised, and the YES signs exactly that set (`answers`) · absent / throws =
   *  none recorded (the signature keeps the time rule alone). */
  failKeys?(pr: number, heads: readonly string[]): readonly string[];
  securityPathContact(pr: PrInfo): boolean;
  /** SECURITY-PRE-LAND-GATE-REMOVE: is security post-land this run? (live = graphs/policies/security-review.yaml · absent = no) */
  securityPostLand?(): boolean;
  /** PR comments (issue comments, every page) · throws = unreadable (treated as «no rationale»). */
  comments(pr: number): Promise<RationaleFact[]>;
  /** One bot comment on the PR → posted? */
  comment(pr: number, body: string): Promise<boolean>;
  /** The PR's state when it is no longer in the open list (merged · closed) · null = unknown. */
  prState(pr: number): Promise<PrState | null>;
  /** The PR as it is right now (fresh read · its current head) · null = unreadable. */
  prNow(pr: number): Promise<PrInfo | null>;
  /** REVIEW-WAIVER-FRESH-HEAD (audit 12-11 §2 ⑧): the PR-own diff identity of `head` (the identity door's patch-id · kit/receipt-identity)
   *  when the policy keys dispositions by it (identity.disposition_key: own-diff) · null = unmeasured or keyed by head · absent = by head.
   *  Dispositions (AI rationale · triage · independent check · crown answer · repair row) are filed under pr@ownDiffId, so a
   *  main-merge-only head keeps them and an open / signed card is not voided by it. */
  ownDiffId?(pr: number, head: string): string | null;
  /** PR page URL (the card links the PR, its diff and the rationale) · null = unknown. */
  prUrl(pr: number): string | null;
  /** «+A −D · N files» of the PR-own diff · null = unmeasured. */
  diffStats(pr: PrInfo): string | null;
  readonly ledger: CardLedger;
  /** The Telegram message id of the decision card (the card service's state) · null = unknown. */
  cardMessage(decisionId: string): string | null;
  /** A status line on the card (the card service edits the message on its next tick). */
  cardStatus(decisionId: string, line: string): void;
  /** Platform user ids of the CROWN (the Telegram decision owner). */
  crownIds(): readonly string[];
  /** NO: hand the PR back to its owner with the reason and the findings (mail when `mail` · PR comment) → what went out. */
  sendBack(pr: { number: number; author: string; title: string }, head: string, reason: string, findings: readonly string[], decisionId: string, o: { mail: boolean; comment: boolean }): Promise<{ mailed: boolean; commented: boolean }>;
  /** One report line to the CROWN (Telegram report route) → delivered? */
  digest(text: string, kind: string): Promise<boolean>;
  /** Observation (debug log). */
  event?(row: Record<string, unknown>): void;
  reviewHoldPolicy?(): ReviewHoldPolicy;
  /** REVIEW-FAIL-AUTO-CLASSIFY-DELEGATE: the finding triage policy (graphs/policies/review-finding-triage.yaml · the live ports load
   *  the shipped file) · absent / null = no triage (the comment path only). */
  reviewTriagePolicy?(): ReviewTriagePolicy | null;
  /** REVIEW-FAIL-AUTO-CLASSIFY-DELEGATE: the goal-contract@1 lines of the PR's cell (core claims · edge cases ⊕ universe events) · null =
   *  no cell / no contract (the marker rules alone). */
  contractOf?(pr: PrInfo): TriageContract | null;
  /** The LLM of the AI reason node (brain door · policy ai.brain) · null = none (template reasons). */
  readonly callLLM?: CallLlm | null;
  /** DELEGATION-SEC4-EDGE: the independent check's LLM per brain (security4_rule.check) · null / absent = none (doubt → card). */
  readonly sec4Llm?: Sec4Llm | null;
  /** REVIEW-TRIAGE-DEFAULT-NOT-EDGE ①: the triage recheck's LLM per brain (the same security4_rule.check routes) · null / absent = none
   *  (the unclassified findings keep blocking · fail-closed). */
  readonly triageRecheckLlm?: Sec4Llm | null;
  /** OP 12-14 20:5x: «the same claim as an r1 core» word overlap (graphs/policies/review-r1-eval.yaml regression_overlap · the hand
   *  door's one value) · null / absent = no r1 comparison (a carried must stays core · the old rule). */
  r1ClaimOverlap?(): number | null;
  /** DELEGATION-SEC4-EDGE: one notice line to a seat (security4_rule.notice_to) after a security-4 auto-waiver. */
  notice?(to: string, text: string, correlationId: string): void;
  /** Graph runner seam for the AI reason graph (tests). */
  readonly runGraph?: RunReviewWaiverOptions['runGraph'];
  /** REVIEW-REJECT-AUTO-REPAIR-OWNER: the owner nodes' ports (cells · board · leases · PR card · fleet batch door · close) · absent = the
   *  owner nodes decide nothing (old wiring · scenes of other goals). */
  readonly repairOwner?: RepairOwnerPorts;
}

export interface ReviewWaiverResult {
  status: string; path: string[];
  waived: { pr: number; head: string; delegation: string; reason: string }[];
  escalated: { pr: number; head: string; decision: string; reasons: readonly string[]; batchYes: boolean }[];
  repair: { pr: number; head: string; reasons: readonly string[] }[];
  /** REVIEW-REJECT-AUTO-REPAIR-OWNER: the core repairs the judge recorded or still holds this run (triage blocking findings only). */
  coreRepair?: CoreRepair[];
  /** REVIEW-REJECT-AUTO-REPAIR-OWNER: what the owner nodes decided / did per PR. */
  owners?: OwnerOutcome[];
  waiting: { pr: number; head: string; why: string }[];
  signed: { pr: number; head: string; decision: string; message: string | null; reason: string }[];
  sentBack: { pr: number; head: string; decision: string; reason: string }[];
  voided: { pr: number; head: string; decision: string; why: string }[];
  refused: { pr: number; head: string; decision: string; why: string }[];
  landed: { pr: number; decision: string; state: PrState }[];
  digest: { sent: boolean; count: number } | null;
  /** How the run spent its time: open PRs ⊕ admissions measured ⊕ collect / whole-run milliseconds (the tick line shows a slow run). */
  timing?: { prs: number; measured: number; collectMs: number; totalMs?: number; slow?: boolean; cached?: number; deferred?: { measure: number; judge: number; waive: number };
    /** REVIEW-WAIVER-COLLECT-THROUGHPUT: the priority set this run (lane-tagged · over-strict) · measured · heads refreshed to the current one. */
    priority?: { lane: number; overStrict: number; measured: number; cached: number; refreshed: number; held: number; commentReads: number;
      /** REVIEW-WAIVER-PRIORITY-SLOT-WASTE: priority PRs left out because their admission on this head is already settled (not review-fail). */
      settled?: number } };
  /** `locked`: who holds the review-waiver lock and for how long (a run stuck behind it is visible in the tick line, not silent). */
  lockHeld?: { pid: number | null; ageMin: number };
}
export const emptyReviewWaiverResult = (): ReviewWaiverResult => ({ status: 'unstarted', path: [], waived: [], escalated: [], repair: [], coreRepair: [], owners: [], waiting: [], signed: [], sentBack: [], voided: [], refused: [], landed: [], digest: null });

/** `sending-back` = a valid NO whose mail or PR comment is still being retried — already an answer (never re-judged). */
type Settled = 'signed' | 'sent-back' | 'sending-back' | 'refused' | 'void' | 'held';
/** An AI-drafted rationale posted for one FAIL (`pr:head:failAt`): when it was posted and what it says. */
interface AutoRationale { at: string; text: string }
/** REVIEW-WAIVER-BUDGET: one measured admission (reused while its key holds and it is younger than run.admission_cache_min). */
interface CachedAdmission { key: string; at: string; a: ReviewAdmission }
interface RunState { triaged?: Record<string, string>; settled: Record<string, Settled>; mailed: Record<string, true>; commented?: Record<string, true>; finished: Record<string, PrState>; digestDay?: string; autoRationale?: Record<string, AutoRationale>;
  admissions?: Record<string, CachedAdmission>; measuredAt?: Record<string, string>; judgedAt?: Record<string, string>;
  /** #45984 r3: the head a repair request was last carried to (`repair-carried` audit row written once per change ⊕ head). */
  repairCarried?: Record<string, string>;
  /** REVIEW-WAIVER-COLLECT-THROUGHPUT: the last over-strict comment read per PR (key = activity ⊕ newest FAIL). */
  overStrict?: Record<string, { key: string; at: string; hit: boolean }>;
  /** REVIEW-WAIVER-COLLECT-THROUGHPUT: when each PR last took a priority slot (the slots rotate · oldest first). */
  priorityAt?: Record<string, string>;
  lastSweepAt?: string;
  /** DELEGATION-SEC4-EDGE: the independent check per `pr:head:failAt` (reused for security4_rule.check.cache_min). */
  sec4Checks?: Record<string, Sec4Check>;
  /** REVIEW-TRIAGE-DEFAULT-NOT-EDGE ①: the triage recheck per `pr:head:failAt` (same cache window). */
  triageRechecks?: Record<string, TriageRecheck>;
  /** DELEGATION-SEC4-EDGE: OP notices not delivered yet (correlation id → notice) — retried every run until delivered. */
  sec4Notices?: Record<string, { pr: number; head: string; to: string; text: string }> }
function readState(p: string): RunState {
  try {
    const j = JSON.parse(readFileSync(p, 'utf8')) as Partial<RunState>;
    return { settled: isObj(j.settled) ? j.settled as Record<string, Settled> : {}, mailed: isObj(j.mailed) ? j.mailed as Record<string, true> : {},
      finished: isObj(j.finished) ? j.finished as Record<string, PrState> : {}, ...(isObj(j.commented) ? { commented: j.commented as Record<string, true> } : {}), ...(typeof j.digestDay === 'string' ? { digestDay: j.digestDay } : {}), ...(isObj(j.autoRationale) ? { autoRationale: j.autoRationale as Record<string, AutoRationale> } : {}),
      ...(isObj(j.admissions) ? { admissions: j.admissions as Record<string, CachedAdmission> } : {}), ...(isObj(j.measuredAt) ? { measuredAt: j.measuredAt as Record<string, string> } : {}),
      ...(isObj(j.judgedAt) ? { judgedAt: j.judgedAt as Record<string, string> } : {}),
      ...(isObj(j.triaged) ? { triaged: j.triaged as Record<string, string> } : {}),
      ...(isObj(j.repairCarried) ? { repairCarried: j.repairCarried as Record<string, string> } : {}),
      ...(isObj(j.overStrict) ? { overStrict: j.overStrict as RunState['overStrict'] & object } : {}),
      ...(typeof j.lastSweepAt === 'string' ? { lastSweepAt: j.lastSweepAt } : {}),
      ...(isObj(j.priorityAt) ? { priorityAt: j.priorityAt as Record<string, string> } : {}),
      ...(isObj(j.sec4Checks) ? { sec4Checks: j.sec4Checks as Record<string, Sec4Check> } : {}),
      ...(isObj(j.triageRechecks) ? { triageRechecks: j.triageRechecks as Record<string, TriageRecheck> } : {}),
      ...(isObj(j.sec4Notices) ? { sec4Notices: j.sec4Notices as RunState['sec4Notices'] & object } : {}) };
  } catch { return { settled: {}, mailed: {}, finished: {} }; }
}
function writeState(p: string, s: RunState): void {
  mkdirSync(dirname(p), { recursive: true });
  const tmp = `${p}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(s, null, 2));
  renameSync(tmp, p);
}

export interface AuditRow { at: string; pr: number; head: string; actor: string; outcome: string; [k: string]: unknown }
export function readAudit(stateRoot: string, policy: ReviewWaiverPolicy): AuditRow[] {
  const p = join(stateRoot, policy.auditLedger);
  if (!existsSync(p)) return [];
  return readFileSync(p, 'utf8').split('\n').flatMap((l) => { try { const j = JSON.parse(l) as AuditRow; return typeof j.pr === 'number' ? [j] : []; } catch { return []; } });
}

/** One clause, at most `max` characters, never more than one sentence (decision SCQA fields: ≤ 2 sentences · ≤ 240 chars). */
/** Whitespace folded and cut to `max` characters — sentences kept (the AI reason is one or two sentences by design). */
const cut = (s: string, max: number): string => {
  const flat = s.replace(/\s+/g, ' ').trim();
  return Array.from(flat).length > max ? `${Array.from(flat).slice(0, max - 1).join('')}…` : flat;
};
const clause = (s: string, max: number): string => {
  const flat = s.replace(/\s+/g, ' ').replace(/[.!?。！？]+(?=\s|$)/g, ' ·').trim();
  return Array.from(flat).length > max ? `${Array.from(flat).slice(0, max - 1).join('')}…` : flat;
};
/** A finding collapsed to at most `lines` lines of `width` characters (mobile card). */
const collapse = (s: string, lines: number, width: number): string => {
  const chars = Array.from(s.replace(/\s+/g, ' ').trim());
  const out: string[] = [];
  for (let i = 0; i < chars.length && out.length < lines; i += width) out.push(chars.slice(i, i + width).join(''));
  if (chars.length > lines * width) out[out.length - 1] = `${Array.from(out.at(-1)!).slice(0, width - 1).join('')}…`;
  return out.join('\n   ');
};
const kstDay = (d: Date): string => new Date(d.getTime() + 9 * 3600_000).toISOString().slice(0, 10);
const kstHour = (d: Date): number => new Date(d.getTime() + 9 * 3600_000).getUTCHours();
const kstClock = (d: Date): string => new Date(d.getTime() + 9 * 3600_000).toISOString().slice(11, 16);

// ── handlers ────────────────────────────────────────────────────────────────────────────────────────────────────────────────

interface Candidate { pr: PrInfo; failHead: string; reviewed: WaiverFacts['reviewed']; why: string }

/** REVIEW-WAIVER-COLLECT-THROUGHPUT: the PRs whose land lane queue line (`<pr>|<text>`) carries one of `tags` as a word. */
export function lanePriorityPrs(lines: readonly string[], tags: readonly string[]): Set<number> {
  const out = new Set<number>();
  for (const line of lines) {
    const m = /^\s*(\d+)\|(.*)$/.exec(line);
    if (!m) continue;
    const words = m[2]!.toLowerCase().split(/[\s·|,]+/);
    if (tags.some(t => words.includes(t))) out.add(Number(m[1]));
  }
  return out;
}

/** The handlers bound to one run (exported for the graph runner registry and tests). */
export function reviewWaiverHandlers(ports: ReviewWaiverPorts, policy: ReviewWaiverPolicy, out: ReviewWaiverResult): Record<string, InProcessHandler> {
  const ok = (result: Record<string, unknown>, outcome = 'ok'): InProcessHandlerResult => ({ ok: true, outcome, result });
  const now = ports.now();
  // REVIEW-WAIVER-BUDGET: the run's wall-clock budget (never the scene clock `now`).
  const clock = () => (ports.clock ? ports.clock() : Date.now());
  const startedMs = clock();
  const overBudget = (factor = 1) => clock() - startedMs >= policy.run.budgetSec * 1000 * factor;
  const deferred = { measure: 0, judge: 0, waive: 0 };
  /** Oldest first (never = first): a PR deferred by the budget goes first next run — nothing starves. */
  const fairOrder = <T>(xs: readonly T[], pr: (x: T) => number, at: Record<string, string> | undefined): T[] =>
    [...xs].sort((a, b) => (Date.parse(at?.[pr(a)] ?? '') || 0) - (Date.parse(at?.[pr(b)] ?? '') || 0));
  const at = now.toISOString();
  const statePath = join(ports.stateRoot, policy.statePath);
  const state = readState(statePath);
  let dirty = false;
  const save = () => { if (dirty) { writeState(statePath, state); dirty = false; } };
  const audit = (row: Omit<AuditRow, 'at'>): void => {
    const p = join(ports.stateRoot, policy.auditLedger);
    mkdirSync(dirname(p), { recursive: true });
    appendFileSync(p, JSON.stringify({ at, ...row }) + '\n');
    try { ports.event?.({ event: `review-waiver.${row.outcome}`, pr: row.pr, head: row.head, actor: row.actor }); } catch { /* observation only */ }
  };
  let repairHistory: Map<number, LedgerRow[]> | undefined;
  const lastRepairByPr = new Map<number, Map<string, { ctx: string; head: string }>>();
  /** REVIEW-REJECT-AUTO-REPAIR-OWNER: a triage core repair is handed to the owner nodes whenever it stands this run (written now or
   *  already recorded for the same change ⊕ context) — never an edge-only or a non-triage repair. */
  const holdCore = (c: Candidate, head: string, reasons: readonly string[], failAt: string | null) =>
    (out.coreRepair ??= []).push({ pr: c.pr.number, head, failAt, reasons: [...reasons], info: { ...c.pr, head } });
  const recordRepair = async (c: Candidate, reasons: readonly string[], failAt: string | null, pregate: PregateFact | null, core = false): Promise<void> => {
    if (!repairHistory) {
      repairHistory = new Map();
      for (const row of readLedger(ports.stateRoot)) {
        if (row.event !== 'review-waiver-repair') continue;
        const rows = repairHistory.get(row.pr) ?? [];
        rows.push(row);
        repairHistory.set(row.pr, rows);
      }
    }
    let lastRepair = lastRepairByPr.get(c.pr.number);
    if (!lastRepair) {
      lastRepair = new Map();
      for (const row of repairHistory.get(c.pr.number) ?? []) {
        const key = dispositionKeyOf(row.pr, row.head, row.patch_id ?? ownDiff(row.pr, row.head));
        lastRepair.set(key, { ctx: row.ctx ?? '', head: row.head });
      }
      lastRepairByPr.set(c.pr.number, lastRepair);
    }
    const key = dkey(c.pr.number, c.pr.head);
    const receiptMissing = !pregate || ['UNREADABLE', 'OTHER-HEAD'].includes(pregate.status)
      || (pregate.head !== c.pr.head && !pregate.carried);
    const ctx = JSON.stringify([failAt, pregate?.status, reasons]);
    // One repair request per change ⊕ context (OP 12-13 #45984 r3: by design — a second row for a main-merge-only head would call the
    // repair hand twice). The carry to the head the PR shows now is observable: one audit row `repair-carried {from_head, to_head}`.
    const prior = lastRepair.get(key);
    if (prior?.ctx === ctx) {
      if (prior.head !== c.pr.head && state.repairCarried?.[key] !== c.pr.head) {
        audit({ pr: c.pr.number, head: c.pr.head, actor: 'system', owner: policy.card.raisedBy, outcome: 'repair-carried', from_head: prior.head, to_head: c.pr.head, failAt });
        (state.repairCarried ??= {})[key] = c.pr.head; dirty = true;
      }
      if (core) holdCore(c, c.pr.head, reasons, failAt);
      return;
    }
    // REVIEW-WAIVER-FRESH-HEAD (#45150 · 12-10: a repair row was written for the list snapshot's head e55cffea after the PR had moved to
    // 83e416f9): a NEW repair row is written only for the head the PR carries now (or one of the same PR-own diff) — a moved head is
    // judged again next run on its own facts.
    const fresh = await ports.prNow(c.pr.number).catch(() => null);
    if (!fresh || !fresh.head || fresh.state !== 'OPEN') {
      out.waiting.push({ pr: c.pr.number, head: c.pr.head, why: !fresh || !fresh.head ? 'current head unreadable · repair held · judged again next run' : `PR ${fresh.state} · no repair row` });
      return;
    }
    if (!sameDiff(c.pr.number, c.pr.head, fresh.head)) {
      out.waiting.push({ pr: c.pr.number, head: c.pr.head, why: `head moved to ${fresh.head.slice(0, 12)} since the list · judged again next run` });
      return;
    }
    // The row names the head the PR carries now (the listed head or a main-merge-only head of the same change).
    const head = fresh.head;
    const id = ownDiff(c.pr.number, head);
    appendLedger(ports.stateRoot, {
      at, pr: c.pr.number, head, mode: 'live', event: 'review-waiver-repair', ctx, ...(id ? { patch_id: id } : {}), ...(core ? { core: true } : {}),
      why: reasons.join(' · '),
      next: receiptMissing
        ? { owner: 'land-graph', action: 'Run pregate for this head' }
        : { owner: c.pr.author || policy.card.raisedBy, action: 'Resolve the blocking checks and review findings' },
    });
    lastRepair.set(key, { ctx, head });
    out.repair.push({ pr: c.pr.number, head, reasons });
    if (core) holdCore(c, head, reasons, failAt);
    audit({ pr: c.pr.number, head, actor: 'system', owner: policy.card.raisedBy, outcome: 'repair', reasons, failAt });
  };
  const holdPolicy = (): ReviewHoldPolicy => ports.reviewHoldPolicy?.() ?? loadReviewHoldPolicy();
  /** REVIEW-WAIVER-FRESH-HEAD: the disposition key of PR@head (pr@ownDiffId · or the legacy pr:head when unmeasured / keyed by head). */
  const idMemo = new Map<string, string | null>();
  const ownDiff = (n: number, head: string): string | null => {
    const k = `${n}:${head}`;
    if (!idMemo.has(k)) idMemo.set(k, (() => { try { return ports.ownDiffId?.(n, head) ?? null; } catch { return null; } })());
    return idMemo.get(k)!;
  };
  const dkey = (n: number, head: string): string => dispositionKeyOf(n, head, ownDiff(n, head));
  /** Same change: the same head, or two heads the identity door measured to the same PR-own diff (unmeasured = different · fail closed). */
  const sameDiff = (n: number, a: string, b: string): boolean => a === b || (() => { const x = ownDiff(n, a); return !!x && x === ownDiff(n, b); })();
  // ↑ ownDiff = the door's identity key (kit/receipt-identity identityKey): equal keys ⇔ the door's `same` (own change lines ⊕ patch-id).
  /** A state map read under the disposition key first, then under a legacy `pr:<head>:tail` key (state written before the key moved) of
   *  this head or of any head the identity door calls the same change (an AI rationale posted on A before the upgrade still answers B). */
  const keyed = <T>(m: Record<string, T> | undefined, n: number, head: string, tail: string): T | undefined => {
    if (!m) return undefined;
    const hit = m[`${dkey(n, head)}:${tail}`] ?? m[`${n}:${head}:${tail}`];
    if (hit !== undefined) return hit;
    const prefix = `${n}:`; const suffix = `:${tail}`;
    for (const [k, v] of Object.entries(m)) {
      if (!k.startsWith(prefix) || !k.endsWith(suffix)) continue;
      const h = k.slice(prefix.length, k.length - suffix.length);
      if (/^[0-9a-f]{40}$/u.test(h) && h !== head && sameDiff(n, h, head)) return v;
    }
    return undefined;
  };
  const label = (c: string | null) => (c ? policy.classes[c] ?? c : policy.unclassifiedLabel);
  let prs: PrInfo[] = [];
  const candidates: Candidate[] = [];
  /** REVIEW-WAIVER-COLLECT-THROUGHPUT: this run's priority PRs (measured ⊕ judged ⊕ waived first and outside the budget deferral). */
  const priority = new Set<number>();
  let cards: DecisionEntry[] = [];
  const toWaive: { c: Candidate; j: Extract<WaiverJudgement, { kind: 'waive' }>; review: ReviewFact; rationale: RationaleFact }[] = [];
  const toEscalate: { c: Candidate; j: Extract<WaiverJudgement, { kind: 'escalate' }>; review: ReviewFact; rationale: RationaleFact | null }[] = [];
  const findingsOf = (r: ReviewFact | null): string[] => (r ? [...r.securityFindings.map(s => `[보안 4종] ${s}`), ...r.mustFix] : [])
    .slice(0, policy.card.maxFindings).map(s => clause(s, policy.card.findingLines * policy.card.lineChars));
  /** A crown answer = a human decision on a crown surface by the CROWN's own platform id. */
  const crownSigned = (e: DecisionEntry): boolean => {
    const by = e.decidedBy;
    return by?.kind === 'human' && !!by.via && policy.card.crownVia.includes(by.via) && !!by.platformUserId && ports.crownIds().includes(by.platformUserId);
  };
  const draft = (pr: PrInfo, review: ReviewFact | null, rationale: RationaleFact | null): Promise<AiReason> => draftAiReason({
    pr: pr.number, title: pr.title, securityFindings: review?.securityFindings ?? [], mustFix: review?.mustFix ?? [], unreadable: !review,
    rationale: rationale ? clause(rationale.text, policy.card.rationaleChars) : null, diffStats: (() => { try { return ports.diffStats(pr); } catch { return null; } })(),
  }, policy, ports.callLLM ?? null, { root: join(ports.stateRoot, dirname(policy.statePath), 'review-waiver-reason-runs'), ...(ports.runGraph ? { runGraph: ports.runGraph } : {}) });
  /** The newest FAIL blocking this PR's current head now (live admission: this head or the equal-diff head it carries from) — its
   *  review time · `none` = no FAIL blocks it any more · unknown = unreadable. */
  const currentFailAt = (pr: PrInfo | undefined, fallbackHead: string, prNumber: number): string => {
    let head = fallbackHead;
    if (pr) {
      let a: ReviewAdmission | null = null;
      try { a = ports.admission(pr); } catch { a = null; }
      if (a && (a.admit || a.cls !== 'review-fail')) return 'none';
      if (a) head = a.carried?.fromHead ?? pr.head;
    }
    try { return ports.review(prNumber, head)?.failAt ?? FAIL_AT_UNKNOWN; } catch { return FAIL_AT_UNKNOWN; }
  };
  const cardFailAtOf = (e: DecisionEntry): string | undefined =>
    e.refs?.find(r => r.startsWith(FAIL_AT_REF_PREFIX))?.slice(FAIL_AT_REF_PREFIX.length);
  const newerThanCardFail = (failAt: string, card: DecisionEntry): boolean => {
    const cardFailMs = Date.parse(cardFailAtOf(card) ?? '');
    // Older cards without a known FAIL timestamp retain the creation-time comparison.
    const baseline = Number.isFinite(cardFailMs) ? cardFailMs : Date.parse(card.raisedAt ?? card.importedAt ?? '');
    return Date.parse(failAt) > baseline;
  };
  /** ③ One AI-drafted rationale per FAIL: posted once (a failed post retries next run) · counted only `afterMin` after it was posted ·
   *  a newer FAIL has its own key (failAt), so an old draft never answers it. */
  const autoRationale = async (c: Candidate, review: ReviewFact): Promise<{ kind: 'wait'; why: string } | { kind: 'ready'; rationale: RationaleFact }> => {
    const key = `${dkey(c.pr.number, c.pr.head)}:${review.failAt ?? FAIL_AT_UNKNOWN}`;
    const posted = keyed(state.autoRationale, c.pr.number, c.pr.head, review.failAt ?? FAIL_AT_UNKNOWN);
    if (!posted) {
      const ai = await draft(c.pr, review, null);
      // The class id tag (`[<id>]`) makes the draft's dispositions machine-readable (classifyFindings · security4_rule.require_dispositions).
      const lines = review.mustFix.map((f, i) => `${i + 1}. [${label(ai.classes[i] ?? null)}]${ai.classes[i] ? ` [${ai.classes[i]}]` : ''} ${f.replace(/\s+/g, ' ').slice(0, 160)}`);
      const text = [`${policy.autoRationale.marker} No rationale comment was written for the failed review of ${c.pr.head.slice(0, 12)}.`,
        `${ai.source === 'ai' ? '🤖 AI-drafted rationale' : 'Summary'}: ${ai.reason}`, ...lines,
        `Unless a human rationale or a newer review appears, this commit is waived under the standing delegation in ${policy.autoRationale.afterMin} min. Security findings are never waived this way.`].join('\n');
      const ok2 = await ports.comment(c.pr.number, text).catch(() => false);
      if (!ok2) return { kind: 'wait', why: 'AI-drafted rationale comment could not be posted · retried next run' };
      (state.autoRationale ??= {})[key] = { at, text }; dirty = true; save();
      audit({ pr: c.pr.number, head: c.pr.head, actor: 'system', owner: policy.card.raisedBy, outcome: 'auto-rationale-posted', failAt: review.failAt, reasonSource: ai.source, ...(ai.error ? { aiError: ai.error } : {}) });
      return { kind: 'wait', why: `AI-drafted rationale posted · waived after ${policy.autoRationale.afterMin} min unless a human answers` };
    }
    const dueMs = Date.parse(posted.at) + policy.autoRationale.afterMin * 60_000;
    if (now.getTime() < dueMs) return { kind: 'wait', why: `AI-drafted rationale posted ${posted.at} · waiver due ${new Date(dueMs).toISOString()}` };
    return { kind: 'ready', rationale: { at: posted.at, author: 'auto-rationale', text: posted.text } };
  };
  /** DELEGATION-SEC4-EDGE: the independent check of one FAIL — reused while younger than security4_rule.check.cache_min. */
  const sec4Of = new Map<number, Sec4Check>();
  const sec4Check = async (c: Candidate, review: ReviewFact, rationale: RationaleFact | null): Promise<Sec4Check> => {
    const rule = policy.security4Rule!;
    const key = `${dkey(c.pr.number, c.pr.head)}:${review.failAt ?? FAIL_AT_UNKNOWN}`;
    const hit = keyed(state.sec4Checks, c.pr.number, c.pr.head, review.failAt ?? FAIL_AT_UNKNOWN);
    if (hit && now.getTime() - Date.parse(hit.at) < rule.check.cacheMin * 60_000) return hit;
    const check = await runSec4Check({ pr: c.pr.number, title: c.pr.title, files: c.pr.files ?? [], mustFix: review.mustFix, reviewer: review.reviewer,
      rationale: rationale ? clause(rationale.text, policy.card.rationaleChars) : null }, rule, ports.sec4Llm ?? null,
    { root: join(ports.stateRoot, dirname(policy.statePath), 'review-waiver-sec4-runs'), now, ...(ports.runGraph ? { runGraph: ports.runGraph } : {}) });
    (state.sec4Checks ??= {})[key] = check; dirty = true;
    audit({ pr: c.pr.number, head: c.pr.head, actor: 'system', owner: policy.card.raisedBy, outcome: `sec4-check-${check.verdict}`, why: check.why, route: check.route, model: check.model, findings: check.findings, failAt: review.failAt });
    return check;
  };
  /** REVIEW-TRIAGE-DEFAULT-NOT-EDGE ①: the triage recheck of one FAIL — reused while younger than security4_rule.check.cache_min (a
   *  refused answer is asked again after it) · audited `triage-recheck` with every verdict ⊕ reason. */
  const triageRecheck = async (c: Candidate, review: ReviewFact, targets: readonly number[], routes: Readonly<Record<string, string>>): Promise<TriageRecheck> => {
    const rule = policy.security4Rule ?? null;
    const key = `${dkey(c.pr.number, c.pr.head)}:${review.failAt ?? FAIL_AT_UNKNOWN}`;
    const hit = keyed(state.triageRechecks, c.pr.number, c.pr.head, review.failAt ?? FAIL_AT_UNKNOWN);
    if (hit && rule && now.getTime() - Date.parse(hit.at) < rule.check.cacheMin * 60_000) return hit;
    const r = await runTriageRecheck({ pr: c.pr.number, title: c.pr.title, files: c.pr.files ?? [], reviewer: review.reviewer, findings: review.mustFix, targets, routes },
      rule, ports.triageRecheckLlm ?? null,
      { root: join(ports.stateRoot, dirname(policy.statePath), 'review-triage-recheck-runs'), now, ...(ports.runGraph ? { runGraph: ports.runGraph } : {}) });
    (state.triageRechecks ??= {})[key] = r; dirty = true;
    audit({ pr: c.pr.number, head: c.pr.head, actor: 'system', owner: policy.card.raisedBy, outcome: r.refused ? 'triage-recheck-refused' : 'triage-recheck',
      why: r.refused ?? `${r.verdicts.filter(v => v === 'edge').length} edge · ${r.verdicts.filter(v => v === 'core').length} core`, route: r.route, model: r.model,
      findings: targets.map(k => ({ k, verdict: r.verdicts[k] ?? null, reason: r.reasons[k] ?? '' })), failAt: review.failAt });
    return r;
  };
  /** DELEGATION-SEC4-EDGE: deliver the queued OP notices (this run's and any earlier failed ones) · each outcome is audited. */
  const flushNotices = (): void => {
    for (const [cid, n] of Object.entries(state.sec4Notices ?? {})) {
      // Only a waiver that was actually written is announced (a run interrupted between the queue and the row drops its notice).
      // A read error is not «no row»: the notice stays queued (audited) and is tried again next run.
      const written = ((): boolean | 'unreadable' => { try { const hp = holdPolicy(); const pre = hp.delegatedActorPrefix; return !!pre && readReviewWaivers(ports.stateRoot, hp, n.pr).some(w => w.head === n.head && w.by.startsWith(pre)); } catch { return 'unreadable'; } })();
      if (written === 'unreadable') {
        audit({ pr: n.pr, head: n.head, actor: 'system', owner: policy.card.raisedBy, outcome: 'sec4-notice-failed', to: n.to, why: 'waiver ledger unreadable · retried next run' });
        continue;
      }
      if (!written) {
        audit({ pr: n.pr, head: n.head, actor: 'system', owner: policy.card.raisedBy, outcome: 'sec4-notice-dropped', why: 'no delegated waiver row for this head' });
        delete state.sec4Notices![cid]; dirty = true; continue;
      }
      let sent = false; let why = 'no notice port';
      if (ports.notice) { try { ports.notice(n.to, n.text, cid); sent = true; } catch (e) { why = e instanceof Error ? e.message.slice(0, 160) : String(e); } }
      audit({ pr: n.pr, head: n.head, actor: 'system', owner: policy.card.raisedBy, outcome: sent ? 'sec4-notice-sent' : 'sec4-notice-failed', to: n.to, ...(sent ? {} : { why }) });
      if (sent) { delete state.sec4Notices![cid]; dirty = true; }
    }
  };
  const actorOf = (e: DecisionEntry): string => (e.decidedBy?.kind === 'auto' ? `auto:${e.decidedBy.agent}` : e.decidedBy?.kind === 'human' ? `human:${e.decidedBy.via ?? '?'}` : 'unknown');

  return {
    'review-waiver-collect': async () => {
      const t0 = clock();
      prs = (await ports.listPrs()).filter(p => p.state === 'OPEN');
      let measured = 0, cached = 0;
      const open = new Set(prs.map(p => String(p.number)));
      for (const k of Object.keys(state.admissions ?? {})) if (!open.has(k)) { delete state.admissions![k]; dirty = true; }
      for (const k of Object.keys(state.overStrict ?? {})) if (!open.has(k)) { delete state.overStrict![k]; dirty = true; }
      for (const k of Object.keys(state.priorityAt ?? {})) if (!open.has(k)) { delete state.priorityAt![k]; dirty = true; }
      const failMemo = new Map<number, boolean>();
      const hasFailOf = (n: number): boolean => {
        if (!failMemo.has(n)) { let f = true; try { f = ports.hasFail ? ports.hasFail(n) : true; } catch { f = true; } failMemo.set(n, f); }
        return failMemo.get(n)!;
      };
      const failTimeMemo = new Map<number, string | null>();
      const failTimeOf = (n: number): string | null => {
        if (!failTimeMemo.has(n)) {
          let timestamp: string | null = null;
          try { timestamp = ports.lastFailAt?.(n) ?? null; } catch { /* Unknown age remains eligible. */ }
          failTimeMemo.set(n, timestamp);
        }
        return failTimeMemo.get(n) ?? null;
      };
      const { recentFailH, sweepEveryMin } = policy.run;
      const lastSweep = Date.parse(state.lastSweepAt ?? '');
      const sweep = recentFailH !== undefined && sweepEveryMin !== undefined &&
        (!Number.isFinite(lastSweep) || now.getTime() - lastSweep >= sweepEveryMin * 60_000);
      const recentEnough = (n: number): boolean => {
        if (sweep || recentFailH === undefined || sweepEveryMin === undefined) return true;
        const failMs = Date.parse(failTimeOf(n) ?? '');
        return !Number.isFinite(failMs) || now.getTime() - failMs <= recentFailH * 3_600_000;
      };
      // REVIEW-WAIVER-COLLECT-THROUGHPUT: the priority set — lane-tagged (p0) ∪ over-strict rationale after the newest FAIL — is read
      // on the PR's current head (prNow · the land's own latest source) and measured first, outside the budget deferral.
      const pol = policy.priority;
      const pstat = { lane: 0, overStrict: 0, measured: 0, cached: 0, refreshed: 0, held: 0, commentReads: 0, settled: 0 };
      if (pol) {
        const lane = (() => { try { return lanePriorityPrs(ports.laneLines?.() ?? [], pol.laneTags); } catch { return new Set<number>(); } })();
        const eligible = prs.filter(p => !p.draft && hasFailOf(p.number));
        const laneHit = eligible.filter(p => lane.has(p.number));
        const overHit: PrInfo[] = [];
        if (pol.overStrict) {
          // The longest unread first (never read = first · every read moves a PR to the back: the reads rotate through all FAIL PRs),
          // then the most recently active (a new rationale comment bumps the PR's activity).
          const seenAt = (n: number) => Date.parse(state.overStrict?.[n]?.at ?? '') || 0;
          const active = (p: PrInfo) => Date.parse(p.updatedAt ?? '') || 0;
          for (const p of eligible.filter(x => !lane.has(x.number)).sort((a, b) => seenAt(a.number) - seenAt(b.number) || active(b) - active(a))) {
            const failAt = failTimeOf(p.number);
            const key = `${p.updatedAt ?? ''}|${failAt ?? ''}`;
            const prev = state.overStrict?.[p.number];
            // Reused while the PR's activity (a new comment bumps it) ⊕ newest FAIL are unchanged · without an activity time, up to admission_cache_min.
            const fresh = !!prev && prev.key === key && (!!p.updatedAt || now.getTime() - Date.parse(prev.at) < policy.run.admissionCacheMin * 60_000);
            // A cached hit counts only while its key holds: a changed activity / FAIL is no priority until the comments are read again.
            let hit = fresh ? prev!.hit : false;
            if (!fresh && pstat.commentReads < pol.commentReadsPerRun) {
              pstat.commentReads++;
              try { hit = !!pickRationale(await ports.comments(p.number), failAt, policy); (state.overStrict ??= {})[p.number] = { key, at, hit }; dirty = true; } catch {
                // Unreadable → no hit · its read time still moves it to the back (an empty key never matches: read again on its next turn).
                hit = false; (state.overStrict ??= {})[p.number] = { key: '', at, hit }; dirty = true;
              }
            }
            if (hit) overHit.push(p);
          }
        }
        pstat.lane = laneHit.length; pstat.overStrict = overHit.length;
        // The slots rotate: the PR that took a slot longest ago first (lane before over-strict on a tie) — more than max_per_run
        // priority PRs all get their turn.
        const slotAt = (n: number) => Date.parse(state.priorityAt?.[n] ?? '') || 0;
        const ranked = [...laneHit.map((p, k) => ({ p, k })), ...overHit.map((p, k) => ({ p, k: laneHit.length + k }))]
          .sort((a, b) => slotAt(a.p.number) - slotAt(b.p.number) || a.k - b.k).map(x => x.p);
        // REVIEW-WAIVER-PRIORITY-SLOT-WASTE (12-10 22:27Z: 6 slots went to PRs already waived on their head · not-required · another
        // class → measured 6 · judged 0, while the p0 review-fail PRs held at 22:03 had lost their turn):
        //   ② a PR whose admission on this head (same key: head ⊕ reviews ⊕ waivers) is already settled — admitted (waiver ·
        //     not-required) or any class but review-fail — takes no slot: nothing to judge. The normal measure re-reads it in
        //     fair order, and a changed key (new head · review · waiver) makes it a candidate again.
        //   ① a slot is stamped only after its current head was read: a held PR keeps its turn for the next run.
        const settledOn = (pr: PrInfo): boolean => {
          let key: string | null = null;
          try { key = ports.admissionKey ? ports.admissionKey(pr) : null; } catch { key = null; }
          const hit = key ? state.admissions?.[pr.number] : undefined;
          if (!hit || hit.key !== key || !hit.a) return false;
          const a = hit.a;
          return a.admit || a.cls !== 'review-fail';
        };
        let used = 0;
        for (const p of ranked) {
          if (used >= pol.maxPerRun) break;
          if (settledOn(p)) { pstat.settled++; continue; }
          used++;
          const fresh = await ports.prNow(p.number).catch(() => null);
          const i = prs.findIndex(x => x.number === p.number);
          // No current head (unreadable · empty) → held this run, never measured on the snapshot head · read again next run.
          if (!fresh || !fresh.head) { if (i >= 0) prs.splice(i, 1); pstat.held++; continue; }
          if (fresh.state !== 'OPEN') { if (i >= 0) prs.splice(i, 1); continue; }
          const cur: PrInfo = fresh.head !== p.head ? { ...p, ...fresh, files: fresh.files?.length ? fresh.files : p.files } : p;
          if (cur !== p && settledOn(cur)) { if (i >= 0) prs[i] = cur; pstat.settled++; pstat.refreshed++; continue; }
          if (cur !== p && i >= 0) { prs[i] = cur; pstat.refreshed++; }
          priority.add(p.number);
        }
      }
      const keyOf = (pr: PrInfo): string | null => { try { return ports.admissionKey ? ports.admissionKey(pr) : null; } catch { return null; } };
      const take = (pr: PrInfo, a: ReviewAdmission | null) => {
        if (!a || a.admit || a.cls !== 'review-fail') return;
        candidates.push({ pr, failHead: a.carried?.fromHead ?? pr.head, reviewed: a.carried ? 'carried' : 'same-head', why: a.why });
      };
      const markPriority = (n: number) => { (state.priorityAt ??= {})[n] = at; dirty = true; };
      const misses: { pr: PrInfo; key: string | null }[] = [];
      for (const pr of prs) {
        if (pr.draft) continue;
        // Only a PR with a FAIL somewhere in the review ledger can be `review-fail` (review-hold.ts reviewAdmission): the rest skip
        // the admission, whose receipt identity costs several git calls per head (12-06: 219 open PRs · 49 with a FAIL · collect 15m+).
        if (!hasFailOf(pr.number) || (!priority.has(pr.number) && !recentEnough(pr.number))) continue;
        // REVIEW-WAIVER-BUDGET: an admission measured on this head with the same reviews ⊕ waivers is reused (bounded age).
        const key = keyOf(pr);
        const hit = key ? state.admissions?.[pr.number] : undefined;
        if (hit && hit.key === key && now.getTime() - Date.parse(hit.at) < policy.run.admissionCacheMin * 60_000) {
          cached++;
          if (priority.has(pr.number)) { pstat.cached++; markPriority(pr.number); }
          take(pr, hit.a);
          continue;
        }
        misses.push({ pr, key });
      }
      // DELEGATION-SEC4-EDGE (12-06 06:33Z «measured 0 · deferred 89»): the measure window starts here — listing the open PRs is not
      // measuring — and at least run.measure_min_per_run admissions are measured every run (the oldest first: nothing starves).
      const measureStart = clock();
      const priorityBudget = (pol?.measureBudgetSec ?? Infinity) * 1000;
      const first = fairOrder(misses.filter(m => priority.has(m.pr.number)), m => m.pr.number, state.measuredAt);
      for (const { pr, key } of [...first, ...fairOrder(misses.filter(m => !priority.has(m.pr.number)), m => m.pr.number, state.measuredAt)]) {
        // Collect gets half the budget: judge always keeps the other half (re-measuring can never starve the decisions).
        // Priority has its own measurement window, independent of listing and head refresh.
        const prio = priority.has(pr.number);
        const elapsed = clock() - measureStart;
        // A scheduled sweep keeps its background minimum even when priority has consumed the normal window.
        const backgroundProgress = sweep ? measured - pstat.measured : measured;
        if (prio ? elapsed >= priorityBudget : backgroundProgress >= policy.run.measureMinPerRun && elapsed >= policy.run.budgetSec * 500) {
          deferred.measure++;
          continue;
        }
        measured++;
        if (prio) { pstat.measured++; markPriority(pr.number); }
        let a: ReviewAdmission | null;
        try { a = ports.admission(pr); } catch { a = null; }
        (state.measuredAt ??= {})[pr.number] = at; dirty = true;
        if (a && key) (state.admissions ??= {})[pr.number] = { key, at, a };
        take(pr, a);
      }
      if (sweep) { state.lastSweepAt = at; dirty = true; }
      cards = ports.ledger.list({ status: 'all' }).filter(e => parseReviewWaiverRef(e.refs));
      out.timing = { prs: prs.length, measured, cached, collectMs: clock() - t0, deferred, ...(pol ? { priority: pstat } : {}) };
      save();
      return ok({ prs: prs.length, measured, candidates: candidates.length, cards: cards.length });
    },
    'review-waiver-settle': async () => {
      const byNumber = new Map(prs.map(p => [p.number, p]));
      // REVIEW-WAIVER-SETTLE-HELD-NOT-CLOSED: a PR missing from this run's list (the priority refresh drops a PR whose head it could
      // not read) is read again — closed only when it reads as not OPEN (state first: a closed PR may carry no head) · no read or an
      // OPEN PR without a head = unreadable (the card waits for the next run) · OPEN = settle on the fresh PR.
      const relist = async (n: number): Promise<PrInfo | 'closed' | 'unreadable'> => {
        const fresh = await ports.prNow(n).catch(() => null);
        if (!fresh) return 'unreadable';
        if (fresh.state !== 'OPEN') return 'closed';
        if (!fresh.head) return 'unreadable';
        byNumber.set(n, fresh);
        return fresh;
      };
      for (const e of cards) {
        const ref = parseReviewWaiverRef(e.refs)!;
        if (e.status === 'decided' && (!state.settled[e.id] || state.settled[e.id] === 'sending-back' || state.settled[e.id] === 'held')) {
          const message = ports.cardMessage(e.id);
          const reason = (e.note ?? '').trim();
          let pr = byNumber.get(ref.pr);
          // The signature names its Telegram message: until the card service has recorded it, the answer waits (next tick).
          if (!message && crownSigned(e)) { out.waiting.push({ pr: ref.pr, head: ref.head, why: `decision ${e.id}: card message id not recorded yet` }); continue; }
          // Fail closed: only the CROWN's own Telegram answer, only with a reason. An invalid answer leaves the review blocked.
          const refuse = (why: string) => {
            out.refused.push({ pr: ref.pr, head: ref.head, decision: e.id, why });
            audit({ pr: ref.pr, head: ref.head, actor: actorOf(e), outcome: 'signature-refused', decision: e.id, why });
            ports.cardStatus(e.id, `⛔ 서명으로 인정 안 됨 — ${why}`);
            state.settled[e.id] = 'refused'; dirty = true;
          };
          if (!crownSigned(e)) { refuse(`대표 텔레그램 서명 아님(${actorOf(e)})`); continue; }
          if (!reason) { refuse('사유 없음 — 사유는 필수'); continue; }
          const via = (e.decidedBy as { via: string }).via;
          const platformUserId = (e.decidedBy as { platformUserId: string }).platformUserId;
          {
            // REVIEW-WAIVER-SETTLE-HELD-NOT-CLOSED (12-12 06:45Z D-20261211-07 · #45472 OPEN on the card's head, YES voided as
            // «PR 이 더 이상 열려 있지 않음»): a PR missing from this run's list is not a closed PR — the priority refresh drops a PR
            // whose head it could not read («held (head unreadable)»). Read it again: unreadable → the answer waits (next run) ·
            // only a PR read as not OPEN voids it.
            if (!pr) {
              const r = await relist(ref.pr);
              if (r === 'unreadable') { out.waiting.push({ pr: ref.pr, head: ref.head, why: `decision ${e.id}: PR unreadable at settle · retried` }); continue; }
              if (r !== 'closed') pr = r;
            }
            // The answer covers exactly the card's head of the still-open PR (YES and NO): a head change or a closed PR in between voids it.
            // REVIEW-WAIVER-FRESH-HEAD: a main-merge-only head (same PR-own diff) is the same change — the answer stands.
            if (!pr || !sameDiff(ref.pr, ref.head, pr.head)) {
              const why = !pr ? 'PR 이 더 이상 열려 있지 않음' : `${policy.card.voidReason} (${ref.head.slice(0, 12)} → ${pr.head.slice(0, 12)})`;
              out.voided.push({ pr: ref.pr, head: ref.head, decision: e.id, why });
              audit({ pr: ref.pr, head: ref.head, actor: 'CROWN', via, outcome: 'signature-void', decision: e.id, choice: e.choice ?? null, why, reason });
              ports.cardStatus(e.id, `↩️ ${why}`);
              state.settled[e.id] = 'void'; dirty = true;
              continue;
            }
            // … and exactly the FAIL on the card: a newer FAIL (e.g. a new security finding) since the card voids it — judged again.
            const cardFailAt = cardFailAtOf(e) ?? null;
            const failHead0 = e.refs?.find(r => r.startsWith(FAIL_HEAD_REF_PREFIX))?.slice(FAIL_HEAD_REF_PREFIX.length) ?? ref.head;
            // Re-read through the current head's admission: a newer FAIL on the current head (not only on the carried one) counts.
            const nowFailAt = currentFailAt(pr, failHead0, ref.pr);
            if (cardFailAt === FAIL_AT_UNKNOWN && nowFailAt !== FAIL_AT_UNKNOWN) {
              // A card raised on an unreadable review: once the review reads again (or no FAIL blocks) the answer is void and judged again
              // on what the review really says — never signed blind, never stuck.
              const why = nowFailAt === 'none' ? '이 head 를 막는 FAIL 이 더는 없음 · 무효' : '리뷰를 다시 읽음 · 새로 판정 · 무효';
              out.voided.push({ pr: ref.pr, head: ref.head, decision: e.id, why });
              audit({ pr: ref.pr, head: ref.head, actor: 'CROWN', via, outcome: 'signature-void', decision: e.id, choice: e.choice ?? null, why, reason });
              ports.cardStatus(e.id, `↩️ ${why}`);
              state.settled[e.id] = 'void'; dirty = true;
              continue;
            }
            const unconfirmed = !cardFailAt || cardFailAt === FAIL_AT_UNKNOWN || nowFailAt === FAIL_AT_UNKNOWN;
            if (unconfirmed && e.choice === 'a') {
              // The FAIL's identity cannot be confirmed (unreadable review · a card without its FAIL time): a YES is held, never signed
              // blind (a NO only sends the PR back to its owner, so it is processed — it waives nothing).
              out.waiting.push({ pr: ref.pr, head: ref.head, why: `decision ${e.id}: FAIL identity unconfirmed (card ${cardFailAt ?? '-'} · now ${nowFailAt ?? '-'})` });
              if (state.settled[e.id] !== 'held') { ports.cardStatus(e.id, '⏳ 리뷰를 읽을 수 없어 YES 보류 · 리뷰가 다시 읽히면 새 카드'); state.settled[e.id] = 'held'; dirty = true; }
              continue;
            }
            if (!unconfirmed && cardFailAt !== nowFailAt) {
              const why = nowFailAt === 'none' ? '이 head 를 막는 FAIL 이 더는 없음 · 무효' : `카드 이후 새 리뷰 FAIL (${nowFailAt}) · 무효`;
              out.voided.push({ pr: ref.pr, head: ref.head, decision: e.id, why });
              audit({ pr: ref.pr, head: ref.head, actor: 'CROWN', via, outcome: 'signature-void', decision: e.id, choice: e.choice ?? null, why, reason });
              ports.cardStatus(e.id, `↩️ ${why}`);
              state.settled[e.id] = 'void'; dirty = true;
              continue;
            }
          }
          // The AI draft rides on the card's option (defaultReason): the one-tap «AI 사유로» = ai · a chip or a typed reply = custom.
          const aiDraft = e.options.find(o => o.key === e.choice)?.defaultReason;
          const reasonSource: ReasonSource = aiDraft && reason === aiDraft ? (e.refs?.includes(REASON_TEMPLATE_REF) ? 'template' : 'ai') : 'custom';
          if (e.choice === 'a') {
            // Read the PR again right before the signature is written: a head that moved (or a PR closed) since collect voids the YES.
            const fresh = await ports.prNow(ref.pr).catch(() => null);
            if (!fresh || fresh.state !== 'OPEN' || !sameDiff(ref.pr, ref.head, fresh.head)) {
              if (!fresh) { out.waiting.push({ pr: ref.pr, head: ref.head, why: `decision ${e.id}: PR unreadable before signing · retried` }); continue; }
              const why = fresh.state !== 'OPEN' ? `PR ${fresh.state} · 무효` : `${policy.card.voidReason} (${fresh.head.slice(0, 12)})`;
              out.voided.push({ pr: ref.pr, head: ref.head, decision: e.id, why });
              audit({ pr: ref.pr, head: ref.head, actor: 'CROWN', via, outcome: 'signature-void', decision: e.id, choice: e.choice ?? null, why, reason });
              ports.cardStatus(e.id, `↩️ ${why}`);
              state.settled[e.id] = 'void'; dirty = true;
              continue;
            }
            // REVIEW-WAIVER-FRESH-HEAD: the signature is written for the head the PR carries now — the card's head, or a main-merge-only
            // head of the same PR-own diff (evidence names the signed head and the carry).
            const signedFor = fresh.head;
            // LAND-GATE-WAIVER-NOT-REVIEW-WAIVER C2: the YES answers exactly the FAILs the card showed (FAIL_KEYS_REF_PREFIX) — a FAIL on file
            // now that the card did not show (stored after it · whatever its time) voids the YES and the PR is judged again · a card without
            // the ref (raised before it · no port) signs with no `answers` (the time rule alone).
            const cardKeysRef = e.refs?.find(r => r.startsWith(FAIL_KEYS_REF_PREFIX));
            const cardKeys = cardKeysRef ? cardKeysRef.slice(FAIL_KEYS_REF_PREFIX.length).split(',').filter(Boolean) : [];
            if (cardKeysRef) {
              const failHead1 = e.refs?.find(r => r.startsWith(FAIL_HEAD_REF_PREFIX))?.slice(FAIL_HEAD_REF_PREFIX.length) ?? ref.head;
              let nowKeys: readonly string[] | null;
              try { nowKeys = ports.failKeys?.(ref.pr, [ref.head, failHead1, signedFor]) ?? null; } catch { nowKeys = null; }
              const unseen = nowKeys === null ? null : nowKeys.filter(k => !cardKeys.includes(k));
              if (unseen === null || unseen.length) {
                const why = unseen === null ? 'FAIL 목록을 읽을 수 없음 · 무효' : `카드 이후 새 리뷰 FAIL ${unseen.length}건 · 무효`;
                out.voided.push({ pr: ref.pr, head: ref.head, decision: e.id, why });
                audit({ pr: ref.pr, head: ref.head, actor: 'CROWN', via, outcome: 'signature-void', decision: e.id, choice: e.choice ?? null, why, reason });
                ports.cardStatus(e.id, `↩️ ${why}`);
                state.settled[e.id] = 'void'; dirty = true;
                continue;
              }
            }
            const answers = cardKeys;
            writeReviewWaiver(ports.stateRoot, holdPolicy(), {
              pr: ref.pr, head: signedFor, by: 'CROWN', via, ref: `${e.id}${message ? `:msg:${message}` : ''}`, ...(answers.length ? { answers } : {}),
              reason: `대표 ${via} 서명 · 사유: ${reason} · decision ${e.id}${message ? ` · message ${message}` : ''}`.slice(0, 300),
              reasonSource, ...(aiDraft ? { aiDraft } : {}),
              ...(signedFor !== ref.head ? { evidence: { signedHead: ref.head, carriedVia: 'own-diff', ownDiffId: ownDiff(ref.pr, ref.head) } } : {}),
            }, now);
            if (signedFor !== ref.head) audit({ pr: ref.pr, head: signedFor, actor: 'CROWN', via, outcome: 'signature-carried', decision: e.id, from_head: ref.head, to_head: signedFor, patch_id: ownDiff(ref.pr, ref.head) });
            out.signed.push({ pr: ref.pr, head: ref.head, decision: e.id, message, reason });
            audit({ pr: ref.pr, head: ref.head, actor: 'CROWN', via, outcome: 'crown-signed', decision: e.id, message, platformUserId, reason, reasonSource, aiDraft: aiDraft ?? null });
            void ports.comment(ref.pr, `[리뷰 면제 · 대표 서명] head ${ref.head.slice(0, 12)} · 사유${reasonSource === 'ai' ? '(🤖 AI 사유)' : ''}: ${reason} · 결정 ${e.id} (${via}${message ? ` · message ${message}` : ''})`).catch(() => false);
            ports.cardStatus(e.id, `✅ 서명됨 ${kstClock(now)} · 사유: ${reason} · 열차 탑승`);
            state.settled[e.id] = 'signed'; dirty = true;
          } else {
            // The FAIL may have been measured on an earlier head of the same diff (the card records it).
            const failHead = e.refs?.find(r => r.startsWith(FAIL_HEAD_REF_PREFIX))?.slice(FAIL_HEAD_REF_PREFIX.length) ?? ref.head;
            // The owner gets every finding in full (the card's cut is for display only).
            const findings = (() => { try { const r = ports.review(ref.pr, failHead); return r ? [...r.securityFindings.map(x => `[보안 4종] ${x}`), ...r.mustFix] : []; } catch { return []; } })();
            const commented0 = !!state.commented?.[e.id];
            const sent = await ports.sendBack({ number: ref.pr, author: pr?.author ?? '', title: pr?.title ?? e.title }, ref.head, reason, findings, e.id, { mail: !state.mailed[e.id], comment: !commented0 })
              .catch(() => ({ mailed: false, commented: false }));
            if (sent.mailed) { state.mailed[e.id] = true; dirty = true; }
            if (sent.commented && !commented0) { (state.commented ??= {})[e.id] = true; dirty = true; }
            sent.commented = !!state.commented?.[e.id];
            // Settled only when the owner has both the mail and the PR comment — otherwise the next tick retries the missing part.
            if (!state.mailed[e.id] || !sent.commented) { state.settled[e.id] = 'sending-back'; dirty = true; audit({ pr: ref.pr, head: ref.head, actor: 'CROWN', via, outcome: 'send-back-retry', decision: e.id, mailed: !!state.mailed[e.id], commented: sent.commented }); continue; }
            out.sentBack.push({ pr: ref.pr, head: ref.head, decision: e.id, reason });
            audit({ pr: ref.pr, head: ref.head, actor: 'CROWN', via, outcome: 'sent-back', decision: e.id, message, platformUserId, reason, reasonSource, aiDraft: aiDraft ?? null, findings });
            ports.cardStatus(e.id, `❌ 반송됨 ${kstClock(now)} · 사유: ${reason} · 주인에게`);
            state.settled[e.id] = 'sent-back'; dirty = true;
          }
          continue;
        }
        // A signed card follows its PR to the end: «착지됨» once merged.
        if (e.status === 'decided' && state.settled[e.id] === 'signed' && !state.finished[e.id] && !byNumber.has(ref.pr)) {
          const s = await ports.prState(ref.pr).catch(() => null);
          if (s && s !== 'OPEN') {
            ports.cardStatus(e.id, s === 'MERGED' ? `🚆 착지됨 ${kstClock(now)}` : `PR 닫힘 ${kstClock(now)}`);
            out.landed.push({ pr: ref.pr, decision: e.id, state: s });
            state.finished[e.id] = s; dirty = true;
          }
          continue;
        }
        if (e.status !== 'open') continue;
        let pr = byNumber.get(ref.pr);
        if (!pr) {
          const r = await relist(ref.pr);
          if (r === 'unreadable') { out.waiting.push({ pr: ref.pr, head: ref.head, why: `decision ${e.id}: PR unreadable at settle · card kept` }); continue; }
          if (r !== 'closed') pr = r;
        }
        const openFailHead = e.refs?.find(r => r.startsWith(FAIL_HEAD_REF_PREFIX))?.slice(FAIL_HEAD_REF_PREFIX.length) ?? ref.head;
        const newFail = (): boolean => newerThanCardFail(currentFailAt(pr, openFailHead, ref.pr), e);
        // A head change, a closed PR, or a newer FAIL than the one on the card (stale findings) → void · the next card shows the new FAIL.
        const legacyWithoutSecurity = !e.refs?.includes('class:security') && (() => {
          try { return ports.review(ref.pr, openFailHead)?.securityFindings.length === 0; } catch { return false; }
        })();
        const why = !pr ? 'Pull request is closed' : policy.card.voidOnHeadChange && !sameDiff(ref.pr, ref.head, pr.head) ? policy.card.voidReason
          : newFail() ? 'A newer failed review superseded this card' : legacyWithoutSecurity ? 'Returned to the landing train for repair' : null;
        if (!why) continue;
        try { cards[cards.indexOf(e)] = ports.ledger.withdraw(e.id, why); } catch { continue; }
        out.voided.push({ pr: ref.pr, head: ref.head, decision: e.id, why });
        audit({ pr: ref.pr, head: ref.head, actor: 'system', outcome: 'card-void', decision: e.id, why, ...(pr ? { newHead: pr.head } : {}) });
      }
      save();
      return ok({ signed: out.signed.length, sentBack: out.sentBack.length, voided: out.voided.length, refused: out.refused.length });
    },
    'review-waiver-judge': async () => {
      // A FAIL whose card got a valid crown answer (YES is admitted by now · NO stays with the owner) is not judged again on that head.
      // Keyed on the FAIL too: an answer covers the FAIL on its card, never a newer one.
      // An answer held by settle (FAIL identity unconfirmed) also covers its FAIL: no second card while it waits.
      const answered = new Set(cards.filter(e => state.settled[e.id] === 'signed' || state.settled[e.id] === 'sent-back' || state.settled[e.id] === 'sending-back'
        || (e.status === 'decided' && (!state.settled[e.id] || state.settled[e.id] === 'held')))
        .map(e => { const r = parseReviewWaiverRef(e.refs)!; return `${dkey(r.pr, r.head)}:${cardFailAtOf(e) ?? FAIL_AT_UNKNOWN}`; }));
      let judgedThisRun = 0;
      // SECURITY-PRE-LAND-GATE-REMOVE: the one switch (graphs/policies/security-review.yaml) — read once per judge run.
      // The live port (land-graph-cli) reads the switch · a port that throws = the standing post-land rule · no port = the blocking guard.
      const securityPostLand = (() => { try { return ports.securityPostLand?.() === true; } catch { return true; } })();
      // REVIEW-FAIL-AUTO-CLASSIFY-DELEGATE: the judge's own window (collect spent 98–528 s of a 120 s budget on 12-12 → 1 PR judged a run).
      const judgeStart = clock();
      const judgeOver = () => clock() - judgeStart >= (policy.run.judgeBudgetSec ?? policy.run.budgetSec) * 1000;
      const triagePolicy = (() => { try { return ports.reviewTriagePolicy?.() ?? null; } catch { return null; } })();
      const prioFirst = [...fairOrder(candidates.filter(x => priority.has(x.pr.number)), x => x.pr.number, state.judgedAt),
        ...fairOrder(candidates.filter(x => !priority.has(x.pr.number)), x => x.pr.number, state.judgedAt)];
      for (const c of prioFirst) {
        // At least one candidate is judged every run, whatever collect spent · a priority PR is always judged.
        if (!priority.has(c.pr.number) && judgedThisRun > 0 && judgeOver()) { deferred.judge++; continue; }
        judgedThisRun++;
        (state.judgedAt ??= {})[c.pr.number] = at; dirty = true;
        let review: ReviewFact | null; try { review = ports.review(c.pr.number, c.failHead); } catch { review = null; }
        if (answered.has(`${dkey(c.pr.number, c.pr.head)}:${review?.failAt ?? FAIL_AT_UNKNOWN}`)) continue;
        const pregate = (() => { try { return ports.pregate(c.pr); } catch { return null; } })();
        const contact = (() => { try { return ports.securityPathContact(c.pr); } catch { return true; } })();
        // REVIEW-FAIL-AUTO-CLASSIFY-DELEGATE (대표 12-13 «terra 리뷰여도 문제없이 착지» · «핵심이 아닌 지적은 거절 · 코어/엣지 분리»): the
        // residual findings are classified by policy first — no core defect = the triage is the rationale (no comment, no grace) ·
        // a core defect = repair with only the core findings named. Structured security findings keep their own path (judgeWaiver).
        let triage: Triage | null = null;
        if (review && triagePolicy?.enabled && review.failAt) {
          const size = (() => { try { return parseShortstat(ports.diffStats(c.pr)); } catch { return null; } })();
          const contract = (() => { try { return ports.contractOf?.(c.pr) ?? null; } catch { return null; } })();
          // REVIEW-TRIAGE-DEFAULT-NOT-EDGE ②: the saved FAIL rounds of the PR (read once) — the must of the heads before the FAIL head
          // carry a re-raised claim (a full re-review repeats it without the «앞 지적» prefix) · unreadable = no earlier must.
          // #46224 terra r1 #4: history that exists but cannot be read (or no sameFinding rule while earlier must exist) is unknown —
          // every finding then counts as carried (fail-closed) · no history directory at all = nothing saved yet.
          const history = (() => {
            try { return statSync(join(ports.stateRoot, 'review-results')).isDirectory() ? 'ok' : 'unreadable'; } catch (e) { return (e as NodeJS.ErrnoException).code === 'ENOENT' ? 'none' : 'unreadable'; }
          })();
          const saved = history === 'ok' ? (() => { try { return readSavedRounds(c.pr.number, ports.stateRoot); } catch { return null; } })() : null;
          const sameHead = (h: string) => !!h && (h.startsWith(c.failHead) || c.failHead.startsWith(h));
          const fails = (saved?.rounds ?? []).filter(r => r.verdict.toLowerCase() === 'fail');
          const idx = fails.findIndex(r => sameHead(r.head));
          const priorMust = (idx >= 0 ? fails.slice(0, idx) : fails.filter(r => !sameHead(r.head))).flatMap(r => r.mustFix);
          const interRound = priorMust.length ? (() => { try { return loadInterRoundPolicy(); } catch { return null; } })() : null;
          const unknown = history === 'unreadable' || (history === 'ok' && !saved) || (saved?.unreadable ?? 0) > 0 || (priorMust.length > 0 && !interRound);
          const prior = unknown ? { must: ['<earlier FAIL rounds unreadable>'], same: () => true }
            : interRound ? { must: priorMust, same: (a: string, b: string) => sameFinding(a, b, interRound) } : null;
          // OP 12-14 20:5x ⊕ 대표 19:0x: the PR's r1 evaluation (hand door #46362) — same claim = exact claim key or word overlap ≥ the
          // door's regression_overlap over the larger word set (the triage tokenizer). Unknown history or no overlap value = old rule.
          const overlapMin = (() => { try { return ports.r1ClaimOverlap?.() ?? null; } catch { return null; } })();
          const r1 = !unknown && saved?.r1 && overlapMin !== null && overlapMin > 0 && overlapMin <= 1 ? (() => {
            const tmin = triagePolicy.contract.tokenMin;
            const same = (a: string, b: string): boolean => {
              const x = findingClaim(a); const y = findingClaim(b);
              if (x === y) return true;
              const A = contractTokens(x, tmin); const B = contractTokens(y, tmin);
              let n = 0; for (const w of A) if (B.has(w)) n += 1;
              return n / Math.max(1, A.size, B.size) >= overlapMin;
            };
            const cores = [...saved.r1.core, ...(saved.r1.open ?? [])];
            return { isCore: (t: string) => cores.some(c => same(c, t)), edgeCls: (t: string) => saved.r1!.edges.find(e => same(e.text, t))?.cls ?? null };
          })() : null;
          // R1-EDGE-JUDGEMENT-HONORED: the reviewer seat's row for this FAIL head, before the engine label.
          const reviewer = (() => { try { return readReviewerClassification(ports.stateRoot, c.pr.number, c.failHead); } catch { return null; } })();
          const reviewerHead = c.failHead;
          triage = triageFindings({ findings: review.mustFix, size, contract, prior, r1, reviewer, reviewerHead }, triagePolicy);
          // ① every blocking finding is one no rule decided → judged once more (cached per FAIL) · a refused answer keeps them blocking.
          const targets = recheckTargets(triage.findings, triagePolicy);
          let recheck: TriageRecheck | null = null;
          if (targets.length) {
            recheck = await triageRecheck(c, review, targets, triagePolicy.recheck.brainByReviewerFamily);
            triage = triageFindings({ findings: review.mustFix, size, contract, prior, r1, recheck: recheck.verdicts, reviewer, reviewerHead }, triagePolicy);
          }
          // A core defect on a PR that already failed an earlier round is split.
          if (triage.verdict === 'repair') {
            const failRounds = saved ? fails.length : 1;
            triage = triageFindings({ findings: review.mustFix, size, failRounds, contract, prior, r1, recheck: recheck?.verdicts ?? null, reviewer, reviewerHead }, triagePolicy);
          }
          const key = `${dkey(c.pr.number, c.pr.head)}:${review.failAt}`;
          if (keyed((state.triaged ??= {}), c.pr.number, c.pr.head, review.failAt) !== triage.summary) {
            state.triaged[key] = triage.summary; dirty = true;
            const reviewerRows = [...new Set(triage.findings.flatMap(f => f.reviewerRow ? [f.reviewerRow] : []))];
            audit({ pr: c.pr.number, head: c.pr.head, actor: 'system', owner: policy.card.raisedBy, outcome: 'triaged', failAt: review.failAt,
              verdict: triage.verdict, counts: triage.counts, findings: triage.findings.map(f => ({ cls: f.cls, rule: f.rule, ...(f.reviewerRow ? { reviewerRow: f.reviewerRow } : {}) })),
              ...(reviewerRows.length ? { reviewerRow: reviewerRows[0] } : {}),
              // REVIEW-WAIVER-NO-CORE-DEMOTION E1: a refusal names the reviewer and the core must that blocks (no waiver row is written)
              ...(triage.verdict !== 'delegate' ? { reviewer: review.reviewer, blockingMust: triage.blocking.map(f => f.text.replace(/\s+/g, ' ').slice(0, 160)) } : {}) });
          }
        }
        // #46224 terra r1 #3: a blocking triage finding goes to repair whatever the comments say — only `person_may_answer` classes (none
        // shipped) keep the seat's rationale path.
        if (review && triage && triagePolicy && hardBlocking(triage, triagePolicy).length) {
          await recordRepair(c, triageRepairReasons(triage), review.failAt, pregate, true);
          continue;
        }
        // Comments are read for every readable FAIL the triage did not settle: they decide the auto-waiver and put OP's rationale and
        // classes on the card (a security finding still never auto-waives nor batch-signs).
        let rationale: RationaleFact | null = null;
        const delegation0 = activeDelegation(policy, now);
        if (review && triage?.verdict === 'delegate' && delegation0) rationale = triageRationale(triage, delegation0.id, at);
        if (review && !rationale) {
          try {
            rationale = pickRationale(await ports.comments(c.pr.number), review.failAt, policy,
              c.failHead === c.pr.head && !contact && !review.securityFindings.length ? c.pr.head : undefined);
          } catch { rationale = null; }
        }
        const rule = policy.security4Rule;
        const facts: WaiverFacts = { pr: c.pr.number, head: c.pr.head, failHead: c.failHead, reviewed: c.reviewed, pregate, review,
          securityPathContact: contact, rationale, ...(rule?.enabled ? { sec4: { alwaysCrown: sec4AlwaysCrown(c.pr.files ?? [], rule), preSign: sec4PreSign(c.pr.files ?? [], rule) } } : {}),
          ...(securityPostLand ? { postLand: true } : {}) };
        if (!rationale && review?.failAt && c.failHead === c.pr.head && !contact && !review.securityFindings.length) {
          const saved = readSavedRounds(c.pr.number, ports.stateRoot);
          const latest = saved.rounds.at(-1);
          if (latest?.head === c.pr.head && latest.verdict.toLowerCase() === 'fail'
            && latest.mustFix.length === review.mustFix.length
            && latest.mustFix.every((finding, i) => finding === review.mustFix[i])) {
            const triage = triageRound({ pr: c.pr.number, ...saved }, loadInterRoundPolicy(), now);
            if (triage?.verdict === 'delegate' && triage.findings.every(finding => finding.contradiction)) {
              const text = [`${CONTRADICTION_RATIONALE} ${c.pr.head} ${review.failAt}`, '[review-over-strict]',
                ...triage.findings.map(finding => `[over-strict] ${finding.contradiction!.replace(/\s+/g, ' ')}`)].join('\n');
              const proposed = { at, author: 'review-loop', text };
              if (judgeWaiver({ ...facts, rationale: proposed }, policy, now).kind === 'waive'
                && await ports.comment(c.pr.number, text).catch(() => false)) {
                try { rationale = pickRationale(await ports.comments(c.pr.number), review.failAt, policy, c.pr.head); } catch { /* retry on the next tick */ }
                if (rationale?.text === text) {
                  try { ports.event?.({ event: 'review-waiver.contradiction', status: 'rationale-accepted', pr: c.pr.number, head: c.pr.head }); } catch { /* observation only */ }
                }
              }
            }
          }
        }
        let j = judgeWaiver({ ...facts, rationale }, policy, now);
        // REVIEW-FAIL-AUTO-CLASSIFY-DELEGATE: a core defect with no human rationale goes to repair at once (core findings only) — never the
        // blanket AI-drafted rationale below.
        // terra r1 #1: the rationale grace never delays a core repair (the triage already named the core findings).
        if (review && triage && triage.verdict !== 'delegate' && ((j.kind === 'repair' && j.reasons.length === 1 && j.reasons[0] === NO_RATIONALE) || (j.kind === 'wait' && !rationale))) {
          await recordRepair(c, triageRepairReasons(triage), review.failAt, pregate, true);
          continue;
        }
        // REVIEW-WAIVER-OWN-TICK ③: the only thing missing is a rationale → an AI-drafted one (posted, then waited on).
        if (j.kind === 'repair' && review && policy.autoRationale.enabled && j.reasons.length === 1 && j.reasons[0] === NO_RATIONALE) {
          const auto = await autoRationale(c, review);
          if (auto.kind === 'wait') { out.waiting.push({ pr: c.pr.number, head: c.pr.head, why: auto.why }); continue; }
          rationale = auto.rationale;
          j = judgeWaiver({ ...facts, rationale }, policy, now);
        }
        // DELEGATION-SEC4-EDGE: everything else holds on a security-4 PR → the independent check (cached per FAIL) → judged again.
        if (j.kind === 'check' && review && facts.sec4 && policy.security4Rule) {
          const check = await sec4Check(c, review, rationale);
          j = judgeWaiver({ ...facts, rationale, sec4: { ...facts.sec4, check } }, policy, now);
          if (j.kind === 'waive') sec4Of.set(c.pr.number, check);
        }
        if (j.kind === 'waive') toWaive.push({ c, j, review: review!, rationale: rationale! });
        else if (j.kind === 'escalate') toEscalate.push({ c, j, review: review!, rationale });
        else if (j.kind === 'repair') await recordRepair(c, j.reasons, review?.failAt ?? null, pregate);
        else if (j.kind === 'wait') out.waiting.push({ pr: c.pr.number, head: c.pr.head, why: j.why });
        else if (j.kind === 'check') out.waiting.push({ pr: c.pr.number, head: c.pr.head, why: 'security-path check not run' });
      }
      save();
      return ok({ act: toWaive.length + toEscalate.length, waive: toWaive.length, escalate: toEscalate.length, waiting: out.waiting.length });
    },
    'review-waiver-waive': async () => {
      // REVIEW-FAIL-AUTO-CLASSIFY-DELEGATE (terra r1 #4): the waive step's own window from its start (judge_budget_sec) — a long collect
      // can no longer defer every non-priority waiver forever · a triage waiver costs no LLM call, so it is always written this run.
      const waiveStart = clock();
      const waiveOver = () => clock() - waiveStart >= (policy.run.judgeBudgetSec ?? policy.run.budgetSec) * 1000;
      for (const { c, j, review, rationale } of [...toWaive.filter(x => priority.has(x.c.pr.number)), ...toWaive.filter(x => !priority.has(x.c.pr.number))]) {
        // The AI reason may take tens of seconds per PR: past twice the budget the rest wait for the next run (judged again first) ·
        // a priority PR is waived in this run.
        if (!priority.has(c.pr.number) && rationale.author !== TRIAGE_AUTHOR && (policy.run.judgeBudgetSec !== undefined ? waiveOver() : overBudget(2))) { deferred.waive++; out.waiting.push({ pr: c.pr.number, head: c.pr.head, why: 'run budget spent · waived next run' }); continue; }
        const actor = `delegation:${j.delegation.id}`;
        // Always the AI reason on the delegation path (template when the AI fails) · OP's classes first, the AI's for the rest.
        // A triage rationale is its own reason (no LLM call: the waive step no longer waits tens of seconds per PR).
        const ai: AiReason = rationale.author === TRIAGE_AUTHOR
          ? { reason: rationale.text.split('\n')[0]!.slice(0, policy.ai.reasonChars), classes: [], source: 'template' }
          : await draft(c.pr, review, rationale);
        // Re-verify right before writing (the draft took time): still the same FAIL on this head and the delegation still in force.
        // The PR is read again (its head may have moved while drafting): the waiver is written only for the head that is still current.
        const fresh = await ports.prNow(c.pr.number).catch(() => null);
        const headOk = !!fresh && fresh.state === 'OPEN' && fresh.head === c.pr.head;
        const stillAt = headOk ? currentFailAt(fresh, c.failHead, c.pr.number) : 'head-moved';
        // An unknown FAIL identity (either side unreadable) is never «the same FAIL»: held and judged again.
        const sameFail = !!review.failAt && stillAt !== FAIL_AT_UNKNOWN && stillAt === review.failAt;
        if (!headOk || !sameFail || !activeDelegation(policy, ports.now())) {
          const why = headOk ? `FAIL ${stillAt}` : `head ${fresh ? `${fresh.state} ${fresh.head.slice(0, 12)}` : 'unreadable'}`;
          out.waiting.push({ pr: c.pr.number, head: c.pr.head, why: `state changed while drafting (${why}) · judged again next tick` });
          audit({ pr: c.pr.number, head: c.pr.head, actor: `delegation:${j.delegation.id}`, outcome: 'auto-waive-skipped', why });
          continue;
        }
        const op = classifyFindings(review.mustFix, rationale, policy);
        const classes = op.map((x, k) => x ?? ai.classes[k] ?? null);
        const reasonSource: ReasonSource = ai.source;
        const sec4 = sec4Of.get(c.pr.number) ?? null;
        const sec4Line = sec4 ? `\nSecurity-path check (${sec4.model}, independent of ${review.reviewer}): ${sec4.findings.map((f, k) => `${k + 1}) ${f.cls} — ${f.reason}`).join(' ')}` : '';
        const reason = `${ai.source === 'ai' ? '🤖 AI-proposed reason' : 'Summary'}: ${ai.reason}\n${composeAutoReason({ delegation: j.delegation, rationale, review, classes }, policy)}${sec4Line}`;
        if (!sec4 && j.postLandSecurity && policy.security4Rule) {
          // SECURITY-PRE-LAND-GATE-REMOVE: post-land skips the independent check, never the OP notice of a security-touching waiver.
          (state.sec4Notices ??= {})[`review-waiver-sec4:${c.pr.number}:${c.pr.head.slice(0, 12)}`] = { pr: c.pr.number, head: c.pr.head, to: policy.security4Rule.noticeTo,
            text: `[기차 매니저 · 보안 사후 위임 면제] #${c.pr.number}@${c.pr.head.slice(0, 12)} «${c.pr.title.slice(0, 80)}» — 보안 지적 ${review.securityFindings.length} · 남은 지적 ${review.mustFix.length}건 · 사후 창 점수 FU(security-review.yaml post-land) · 위임 ${j.delegation.id}` };
          dirty = true;
        }
        if (sec4 && policy.security4Rule) {
          // One OP notice per waiver: queued and saved BEFORE the waiver row (an interrupted run never loses it), delivered below (a failed delivery is audited and retried next run).
          (state.sec4Notices ??= {})[`review-waiver-sec4:${c.pr.number}:${c.pr.head.slice(0, 12)}`] = { pr: c.pr.number, head: c.pr.head, to: policy.security4Rule.noticeTo,
            text: `[기차 매니저 · 보안4 경로 위임 면제] #${c.pr.number}@${c.pr.head.slice(0, 12)} «${c.pr.title.slice(0, 80)}» — 보안 지적 0 · 남은 지적 ${review.mustFix.length}건 모두 edge (독립 판정 ${sec4.model} · 리뷰어 ${review.reviewer}) · 위임 ${j.delegation.id}` };
          dirty = true;
        }
        save();
        // The security-4 evidence leads the row (the 300-character cap never cuts it away) and rides whole in `evidence`.
        const rowHead = sec4 ? `sec4 edge ${sec4.findings.length}/${sec4.findings.length} by ${sec4.model} · reviewer ${review.reviewer} · 0 security · ` : '';
        // R1-EDGE-JUDGEMENT-HONORED: a waiver that lowered an engine core names the reviewer row it read.
        const reviewerRow = (() => { try { return readReviewerClassification(ports.stateRoot, c.pr.number, c.failHead); } catch { return null; } })();
        const evidence = {
          ...(sec4 ? { sec4: { reviewer: review.reviewer, reviewerFamily: sec4.reviewerFamily, model: sec4.model, family: sec4.family, securityFindings: review.securityFindings.length, findings: sec4.findings } } : {}),
          ...(reviewerRow ? { reviewerRow: reviewerRow.head.slice(0, 12) } : {}),
        };
        writeReviewWaiver(ports.stateRoot, holdPolicy(), { pr: c.pr.number, head: c.pr.head, by: `DELEGATION:${j.delegation.id}`, reason: `${rowHead}${reason.replace(/\n/g, ' · ')}`.slice(0, 300), via: 'policy', ref: j.delegation.id,
          reasonSource, ...(ai.source === 'ai' ? { aiDraft: ai.reason } : {}),
          ...(Object.keys(evidence).length ? { evidence } : {}) }, now);
        out.waived.push({ pr: c.pr.number, head: c.pr.head, delegation: j.delegation.id, reason });
        audit({ pr: c.pr.number, head: c.pr.head, actor, outcome: 'auto-waived', title: c.pr.title.slice(0, 120), why: j.why, reason, reasonSource, aiDraft: ai.source === 'ai' ? ai.reason : null, ...(ai.error ? { aiError: ai.error } : {}), rationale: rationale.url ?? null, expiresAt: j.delegation.expiresAt,
          ...(reviewerRow ? { reviewerRow: reviewerRow.head.slice(0, 12) } : {}),
          ...(sec4 ? { sec4: { reviewer: review.reviewer, reviewerFamily: sec4.reviewerFamily, model: sec4.model, family: sec4.family, findings: sec4.findings, securityFindings: review.securityFindings.length, pregate: c.pr.head } } : {}) });
        const posted = await ports.comment(c.pr.number, `Review waived under standing delegation for commit ${c.pr.head.slice(0, 12)}.\n${reason}\nDelegation: ${j.delegation.id} (expires ${j.delegation.expiresAt})`).catch(() => false);
        if (!posted) audit({ pr: c.pr.number, head: c.pr.head, actor, outcome: 'comment-failed' });
        // An open card for this head is answered by the delegation now.
        for (const e of cards) {
          const r = parseReviewWaiverRef(e.refs)!;
          if (e.status === 'open' && r.pr === c.pr.number && r.head === c.pr.head) { try { ports.ledger.withdraw(e.id, `위임 자동 면제 (${actor})`); } catch { /* closed meanwhile */ } }
        }
      }
      flushNotices();
      save();
      return ok({ waived: out.waived.length, deferred: deferred.waive });
    },
    'review-waiver-escalate': async () => {
      for (const { c, j, review, rationale } of toEscalate) {
        const history = cards.filter(e => {
          const ref = parseReviewWaiverRef(e.refs)!;
          return ref.pr === c.pr.number && sameDiff(c.pr.number, ref.head, c.pr.head);
        });
        const previous = history.reduce<DecisionEntry | undefined>((latest, entry) =>
          !latest || parseReviewWaiverRef(entry.refs)!.gen > parseReviewWaiverRef(latest.refs)!.gen ? entry : latest, undefined);
        // A withdrawal or rejected signature closes this generation until a newer FAIL supersedes the one on the card.
        if (previous && (previous.status === 'open' || !newerThanCardFail(review.failAt ?? FAIL_AT_UNKNOWN, previous))) continue;
        const gen = previous ? parseReviewWaiverRef(previous.refs)!.gen + 1 : 0;
        const ref = reviewWaiverRef(c.pr.number, c.pr.head, gen);
        const ai = await draft(c.pr, review, rationale);
        const security = review.securityFindings;
        const opClasses = classifyFindings(review.mustFix, rationale, policy);
        const classes = opClasses.map((x, k) => x ?? ai.classes[k] ?? null);
        const batchYes = false;
        // DELEGATION-SEC4-EDGE: a security-path guard card (no security finding) recommends YES; a security finding recommends NO.
        const guardCard = security.length === 0;
        const url = ports.prUrl(c.pr.number);
        const lines = [
          ...security.slice(0, policy.card.maxFindings).map(s => `• [Security] ${collapse(s, policy.card.findingLines, policy.card.lineChars)}`),
          ...review.mustFix.slice(0, Math.max(0, policy.card.maxFindings - security.length)).map((f, i) => `• [${label(classes[i] ?? null)}] ${collapse(f, policy.card.findingLines, policy.card.lineChars)}`),
        ];
        const more = (security.length + review.mustFix.length) - lines.length;
        const body = [
          `PR #${c.pr.number} · head ${c.pr.head.slice(0, 12)}${c.reviewed === 'carried' ? ` (reviewed commit ${c.failHead.slice(0, 12)}, same changes)` : ''} · Failed review by ${review.reviewer}`,
          '', `Open findings (${security.length + review.mustFix.length})`, ...lines, ...(more > 0 ? [`• ${more} more in the details`] : []),
          '', `${ai.source === 'ai' ? '🤖 AI-proposed reason' : 'Summary'}: ${ai.reason}`,
          '', ...(url ? [`🔗 PR ${url}`, `🔗 diff ${url}/files`] : []), `🔗 Rationale ${rationale?.url ?? '(no rationale comment)'}`,
        ].join('\n');
        const detail = [
          `PR #${c.pr.number} «${c.pr.title}»`, `head ${c.pr.head}`, `diff ${ports.diffStats(c.pr) ?? '(unavailable)'}`,
          '', 'All findings', ...security.map(s => `- [Security] ${s}`), ...review.mustFix.map((f, i) => `- [${label(classes[i] ?? null)}] ${f}`),
          '', 'Why an automatic waiver was unavailable', ...j.reasons.map(r => `- ${r}`),
          '', `Rationale: ${rationale ? `${clause(rationale.text, policy.card.rationaleChars)} — ${rationale.author}` : '(없음)'}`,
          '', 'YES signs a waiver for this commit and requires a reason. NO returns the findings to the pull request owner. The card expires when the commit changes.',
        ].join('\n');
        try {
          const e = ports.ledger.raiseOnce({
            title: clause(`${guardCard ? 'Security-path waiver' : 'Security review'} · #${c.pr.number} ${c.pr.title}`, 80),
            // The existing private signing flow requires a reason on both choices.
            category: 'other',
            scqa: { s: clause(c.pr.title, 200), c: clause(j.reasons.join(' / '), 220) },
            options: [
              { key: 'a', label: '✅ YES · Sign waiver', consequence: `Sign a waiver for commit ${c.pr.head.slice(0, 12)}`, reasons: [...policy.card.yesReasons], defaultReason: ai.reason },
              { key: 'b', label: '❌ NO · Return for fixes', consequence: 'Return the reason and findings to the pull request owner', reasons: [...policy.card.noReasons] },
            ],
            recommendation: guardCard ? { option: 'a', why: 'No security findings — the security-path guard needs your signature for this commit' } : { option: 'b', why: 'Fix the security findings before landing' },
            raisedBy: { agent: policy.card.raisedBy },
            refs: [ref, 'class:security', `pr:${c.pr.number}`, `kind:${policy.card.kind}`, `tier:${policy.card.tier}`, CROWN_SIGN_PRIVATE_REF, CARD_V2_REF, `${CARD_BATCH_REF_PREFIX}${policy.card.batchGroup}`,
              ...(c.failHead !== c.pr.head ? [`${FAIL_HEAD_REF_PREFIX}${c.failHead}`] : []),
              `${FAIL_AT_REF_PREFIX}${review?.failAt ?? FAIL_AT_UNKNOWN}`,
              ...(() => { try { const k = ports.failKeys?.(c.pr.number, [c.pr.head, c.failHead]); return k?.length ? [`${FAIL_KEYS_REF_PREFIX}${[...k].sort().join(',')}`] : []; } catch { return []; } })(),
              ...(ai.source === 'template' ? [REASON_TEMPLATE_REF] : [])],
            pendingQuestion: `${body}${CARD_DETAIL_MARKER}${detail}`,
          }, ref);
          // Answered or voided before, or already open: never a second card (or a second audit row) for one head ⊕ generation.
          if (e.status !== 'open' || cards.some(x => x.id === e.id)) continue;
          out.escalated.push({ pr: c.pr.number, head: c.pr.head, decision: e.id, reasons: j.reasons, batchYes });
          audit({ pr: c.pr.number, head: c.pr.head, actor: 'system', outcome: 'escalated', decision: e.id, reasons: j.reasons, batchYes, gen, aiDraft: ai.source === 'ai' ? ai.reason : null, reasonSource: ai.source, ...(ai.error ? { aiError: ai.error } : {}) });
          ports.cardStatus(e.id, `📨 카드 올림 ${kstClock(now)}`);
        } catch (err) {
          audit({ pr: c.pr.number, head: c.pr.head, actor: 'system', outcome: 'escalate-failed', why: String(err).slice(0, 200) });
        }
      }
      return ok({ escalated: out.escalated.length });
    },
    'review-waiver-digest': async () => {
      // A notice that failed on an earlier run is retried even on a run with nothing to waive.
      if (Object.keys(state.sec4Notices ?? {}).length) { flushNotices(); save(); }
      const today = kstDay(now);
      if (state.digestDay === today || kstHour(now) < policy.digest.hourKst) return ok({ digest: 'not-due' });
      const yesterday = kstDay(new Date(now.getTime() - 24 * 3600_000));
      // Every day since the last digest that went out (a stamp on day D covered up to D-1) — an outage across midnight loses nothing.
      const from = state.digestDay && state.digestDay < yesterday ? state.digestDay : yesterday;
      const rows = readAudit(ports.stateRoot, policy).filter(r => { const d = kstDay(new Date(r.at)); return r.outcome === 'auto-waived' && d >= from && d <= yesterday; });
      let sent = false;
      if (rows.length || policy.digest.sendWhenEmpty) {
        const lines = [`[리뷰 면제 위임 · 일일 요약 ${from === yesterday ? yesterday : `${from}~${yesterday}`} KST] 자동 면제 ${rows.length}건`,
          ...rows.map(r => `- #${r.pr} ${String(r.head).slice(0, 12)} ${String(r.title ?? '')} · ${r.actor} · 근거 ${String(r.rationale ?? '-')}`.slice(0, 300))];
        try { sent = await ports.digest(lines.join('\n'), policy.digest.kind); } catch { sent = false; }
        if (!sent) return ok({ digest: 'send-failed' }); // retried next tick (digestDay not stamped)
      }
      state.digestDay = today; dirty = true;
      save();
      out.digest = { sent, count: rows.length };
      return ok({ digest: sent ? 'sent' : 'empty', count: rows.length });
    },
    // REVIEW-REJECT-AUTO-REPAIR-OWNER: the judge's core repairs of this run → a repair owner (src/land-graph/review-reject-owner.ts).
    ...repairOwnerHandlers({ ports: ports.repairOwner && { prNow: n => ports.prNow(n), ...ports.repairOwner }, stateRoot: ports.stateRoot, now: () => now, repairs: () => out.coreRepair ?? [],
      owners: (out.owners ??= []), ...(ports.event ? { event: ports.event } : {}) }),
  };
}

export interface RunReviewWaiverOptions { root?: string; graphPath?: string; policyPath?: string; runGraph?: typeof import('../graph-runner/runner.js').runGraph }

/** Run graphs/land/review-waiver.yaml once — serialized per land state root (a concurrent tick skips: status `locked`).
 *  An unreadable delegation file, or a delegation whose `at` is missing, waits fail-closed: zero cards, no waiver. */
export async function runReviewWaiver(ports: ReviewWaiverPorts, policy?: ReviewWaiverPolicy, opts: RunReviewWaiverOptions = {}): Promise<ReviewWaiverResult> {
  const out = emptyReviewWaiverResult();
  let use = policy;
  if (!use) {
    const loaded = tryLoadReviewWaiverPolicy(opts.policyPath);
    if (!loaded.ok) {
      out.status = 'waiting';
      out.waiting.push({ pr: 0, head: '', why: `fail-closed: ${loaded.why}` });
      return out;
    }
    use = loaded.policy;
  }
  const { acquireLockSync } = await import('../storage/file-lock.js');
  const lockPath = join(ports.stateRoot, dirname(use.statePath), 'review-waiver.lock');
  mkdirSync(dirname(lockPath), { recursive: true });
  let release: () => void;
  try { release = acquireLockSync(lockPath, { breakDeadHolder: true, staleMs: use.run.lockStaleMs, maxTries: 1 }); } catch {
    out.status = 'locked';
    // The holder ⊕ how long it has held the lock: a run stuck (or slow) behind it shows in every skipped tick's line.
    try {
      const st = statSync(lockPath);
      const pid = Number.parseInt(readFileSync(lockPath, 'utf8').trim(), 10);
      out.lockHeld = { pid: Number.isFinite(pid) ? pid : null, ageMin: Math.max(0, Math.round((ports.now().getTime() - st.mtimeMs) / 60_000)) };
    } catch { /* released meanwhile */ }
    return out;
  }
  const clock = ports.clock ?? Date.now;
  const started = clock();
  try {
    const handlers = reviewWaiverHandlers(ports, use, out);
    const run = opts.runGraph ?? (await import('../graph-runner/runner.js')).runGraph;
    const state = await run(opts.graphPath ?? REVIEW_WAIVER_GRAPH, { quiet: true, input: { ask: 'review waiver delegation' },
      deps: { ...(opts.root ? { root: opts.root } : {}), inProcessHandlers: handlers } } as Parameters<typeof run>[1]);
    out.status = state.status; out.path = state.path;
    if (out.timing) { out.timing.totalMs = clock() - started; out.timing.slow = out.timing.totalMs >= use.run.slowAfterMs; }
    return out;
  } finally { release(); }
}

/** One line for the land tick report. */
export function reviewWaiverLine(r: ReviewWaiverResult): string {
  const ids = (xs: { pr: number }[]) => xs.map(w => `#${w.pr}`).join(',');
  const parts = [
    r.waived.length ? `auto-waived ${ids(r.waived)}` : '',
    r.repair.length ? `returned for repair ${ids(r.repair)}` : '',
    repairOwnerLine(r.owners),
    r.escalated.length ? `cards ${ids(r.escalated)}` : '',
    r.signed.length ? `crown signed ${ids(r.signed)}` : '',
    r.sentBack.length ? `sent back ${ids(r.sentBack)}` : '',
    r.voided.length ? `void ${ids(r.voided)}` : '',
    r.refused.length ? `signature refused ${ids(r.refused)}` : '',
    r.landed.length ? `landed ${ids(r.landed)}` : '',
    r.waiting.length ? `waiting ${r.waiting.length}${r.waiting.some(w => w.why.startsWith('fail-closed:')) ? ' (fail-closed)' : ''}` : '',
    r.digest ? `digest ${r.digest.count}` : '',
    r.status === 'locked' ? `skipped (another tick holds the review-waiver lock${r.lockHeld ? ` · pid ${r.lockHeld.pid ?? '?'} · ${r.lockHeld.ageMin}m` : ''})` : '',
    // A slow run is named, not hidden: every waiver waits for it (the land tick runs this first).
    r.timing?.deferred && (r.timing.deferred.measure + r.timing.deferred.judge + r.timing.deferred.waive) > 0
      ? `budget: deferred measure ${r.timing.deferred.measure} · judge ${r.timing.deferred.judge} · waive ${r.timing.deferred.waive} (next run first)` : '',
    r.timing?.priority && (r.timing.priority.lane + r.timing.priority.overStrict) > 0
      ? `priority p0 ${r.timing.priority.lane} · over-strict ${r.timing.priority.overStrict} · measured ${r.timing.priority.measured} · cached ${r.timing.priority.cached} · head refreshed ${r.timing.priority.refreshed}${r.timing.priority.held ? ` · held ${r.timing.priority.held} (head unreadable)` : ''}${r.timing.priority.settled ? ` · settled ${r.timing.priority.settled} (not review-fail on head)` : ''}` : '',
    r.timing?.slow
      ? `slow ${Math.round((r.timing.totalMs ?? r.timing.collectMs) / 60_000)}m (collect ${Math.round(r.timing.collectMs / 1000)}s · ${r.timing.measured}/${r.timing.prs} PRs measured)` : '',
  ].filter(Boolean);
  return parts.length ? `review-waiver: ${parts.join(' · ')}` : '';
}
