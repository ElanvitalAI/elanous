import { collectMachines } from './machine-bundles.js';
import { inSimScene } from '../kit/sim-scene-mark/index.js';
import { readBudgetStop, type BudgetStop } from './review-budget.js';
import { winPolicy, winStore } from './win-real-machine.js';
import { openCore, coreProofSettled, readReviewProof, reviewScenePass, legacyReviewSecurityCount, type ReviewProof } from '../kit/review-loop/proof.js';
import { isUnparsedFailPlaceholder } from '../kit/review-loop/unparsed-placeholder.js';
import { landGateWaiverFile } from '../kit/review-loop/land-gate-waiver.js';
import { dispositionSummary, judgeOpCoreWaiver, readOpCoreWaiver, selectOpCoreStamp, recordOpCoreWaiver, type OpCoreScopePolicy, type OpCoreWaiverRow } from './op-core-waiver.js';
// LAND-TRAIN-HOLD-REVIEW-REQUIRED (0.4.6 P0 · 12-05 incident) — the one review admission gate of the land graph and the land
// train. Policy = graphs/policies/land-review-hold.yaml (this file holds no numbers or names of its own).
//
// S: #42819 · #42826 · #42831 landed with a same-head review FAIL, #42829 with no review — every light pregate receipt said
//    security=REVIEW_REQUIRED. The PR triage readied OP's blocking drafts; the train overruled a FAIL and let a later WARN by a
//    second reviewer clear a head that had failed.
// A: reviewAdmission() — pure: held mark → hold · review not required → admit · waiver on this head → admit · a FAIL on this head
//    → blocked until a new head clears · a clear review of this head (or of an older head with the same PR-own diff) → admit ·
//    else review-required. Live readers below: the review ledger (every result row, not only the latest), the legacy review-results
//    files, the waiver ledger, the pregate receipt's `security` block.
// 세 얼굴: 관측 = decision cls review-required / review-must-fix / held ⊕ train.review-blocked · 판단 근거 = the YAML ⊕ ledgers ·
//          수복과 인계 = new head ⊕ review, or `eln land graph waive-review` (CROWN / OP).
import { appendFileSync, closeSync, existsSync, fstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parse } from 'yaml';
import { isNonExecutablePath, security4Hits } from '../judge-butler/done-when.js';
import { DEFAULT_CORE_PATHS } from '../agent-mission/review-depth.js';
import { liveSecurityReviewState } from './security-review-policy.js';
import type { IdentityMatch, ReceiptKind } from '../kit/receipt-identity/index.js';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { gitAt, type GitRun } from '../git-fs/smart-run.js';
import { loadReceiptIdentityPolicy } from '../kit/receipt-identity/index.js';

/** A check that names the value it wants, and one that only asks that something is there or how big it is. */
const VALUE_CHECK = /\.(?:toBe|toEqual|toStrictEqual|toMatchObject|toContain|toContainEqual|toMatch|toThrow|toHaveBeenCalledWith|resolves\.toBe|rejects\.toThrow)\((?!\s*\))|\bassert\.(?:equal|strictEqual|deepEqual|deepStrictEqual|match|throws|rejects)\s*\(/g;
const LOOSE_CHECK = /\.(?:toBeTruthy|toBeDefined|toBeGreaterThan(?:OrEqual)?|toBeLessThan(?:OrEqual)?)\(|\.not\.(?:toBeNull|toBeUndefined|toBeFalsy)\(|\.toThrow\(\s*\)|\bexpect\.any(?:thing)?\(|\bassert\.(?:ok|notEqual|notStrictEqual)\s*\(|\bassert\s*\(/g;

/** Read the actual PR-own diff, or only its part in `paths`; unknown is never a clean measurement. */
export function weakerTestsDiff(git: GitRun, head: string, mainRef: string, paths: readonly string[] = []): string | null {
  if (!/^[0-9a-f]{40}$/i.test(head)) return 'test diff unreadable';
  try {
    const base = git(['merge-base', mainRef, head]);
    const sha = base.stdout.trim();
    if (base.status !== 0 || !/^[0-9a-f]{40}$/i.test(sha)) return 'test diff unreadable';
    const diff = git(['diff', '--no-ext-diff', '--no-renames', '--unified=0', sha, head, '--', ...paths.map(p => `:(literal)${p}`)]);
    if (diff.status !== 0 || !/^diff --git a\/.+ b\/.+$/m.test(diff.stdout) || !diff.stdout.startsWith('diff --git ') || /^(Binary files |GIT binary patch)/m.test(diff.stdout)) return 'test diff unreadable';
    if (/^deleted file mode [0-7]+$/m.test(diff.stdout)) return 'deleted test file';
    if (!/^@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@/m.test(diff.stdout)) return 'test diff unreadable';
    let before = 0; let after = 0; let skipsAfter = 0; let values = 0; let loose = 0;
    for (const line of diff.stdout.split('\n')) {
      if (!/^[+-]/.test(line) || /^(\+\+\+|---)/.test(line)) continue;
      const count = [...line.matchAll(/\b(?:test|it|expect|assert\w*)(?:\.[\w]+)*\s*\(|\bassert\s+(?!\()/g)].length;
      const skips = [...line.matchAll(/\b(?:test|it|describe)\.(?:skip|todo)\s*\(|\b(?:xit|xtest|xdescribe)\s*\(|@(?:pytest\.mark\.|unittest\.)?skip(?:If|Unless)?\b|\bpytest\.skip\s*\(/g)].length;
      const side = line[0] === '-' ? -1 : 1;
      values += side * [...line.matchAll(VALUE_CHECK)].length; loose += side * [...line.matchAll(LOOSE_CHECK)].length;
      if (side < 0) before += count;
      else { after += count; skipsAfter += skips; }
    }
    if (skipsAfter > 0) return 'added test skip';
    if (after < before) return 'fewer test checks';
    if (values < 0 && loose > 0) return 'looser test checks';
    return null;
  } catch { return 'test diff unreadable'; }
}

/** The expected results whose value or state this head changes. A person may want to read them; it holds nothing. */
export function expectChanges(git: GitRun, head: string, mainRef: string): string[] {
  const diff = git(['diff', '--no-ext-diff', '--no-renames', '--unified=0', `${mainRef}...${head}`, '--', 'src/ux-sim/worlds/expect']);
  if (diff.status !== 0) return ['unread'];
  return diff.stdout.split(/^diff --git /m).slice(1).filter(part => /^-(?!--).*(?::\s*-?\d|"expect"\s*:)/m.test(part)).map(part => / b\/(.+)$/m.exec(part.split('\n')[0]!)?.[1] ?? 'unread');
}

export function isTestFilePath(file: string): boolean {
  const normalized = file.replace(/\\/g, '/').replace(/^\.\//, '');
  if (!normalized) return false;
  if (/(?:^|\/)(?:test_[^/]+|[^/]+[._-](?:test|spec))\.[^/]+$/i.test(normalized)) return true;
  if (/(?:^|\/)__tests__\//i.test(normalized)) return true;
  return /(?:^|\/)(?:test|tests)\//i.test(normalized) && !/(?:^|\/)src\/(?:test|tests)\//i.test(normalized);
}

/** What proves the product: test files, and the scenes and ratchets that run it. Same reach as the kind `tests` of land-train.yaml#system_lands. */
export const isProofPath = (file: string): boolean => isTestFilePath(file) || /^(?:src\/ux-sim|scripts\/ratchets)\//.test(file.replace(/\\/g, '/').replace(/^\.\//, ''));

export const LAND_REVIEW_HOLD_POLICY_FILE = resolve(import.meta.dir, '../../graphs/policies/land-review-hold.yaml');

export interface ReviewHoldPolicy {
  readonly requireStatuses: readonly string[];
  readonly minCandidates: number;
  readonly security4PathContact: boolean;
  /** TRAIN-LANES ① (12-07 #43837): path prefixes whose changes cannot carry a security-4 defect (docs). A PR whose every changed
   *  path sits under one of them and touches no security-4 path is security-4 not-applicable — the pregate heuristic
   *  (REVIEW_REQUIRED candidates · no candidate scan) does not bind it. An unreadable receipt still fails closed. Absent = []. */
  readonly heuristicExemptPrefixes?: readonly string[];
  readonly clearVerdicts: readonly string[];
  readonly failVerdicts: readonly string[];
  readonly failBlocksHead: boolean;
  /** REVIEW-FAIL-SECURITY-ONLY (대표 «Terra 지적은 보안4 실결함만 구속 · 나머지는 알아서 진행»): a FAIL whose review counted 0
   *  security-4 findings admits the head (its must stays on the review ledger as FU) · unknown count = still blocks (fail closed). */
  readonly failBlocksSecurityOnly: boolean;
  /** REVIEW-LEGACY-SEC-COUNT: minutes a legacy projection and a ledger row of the same head, verdict, reviewer, and must count may lie apart and still be one
   *  review (the projection then takes the ledger's security-4 count) · null = never paired (an omitted count that needs a pair stays unknown). */
  readonly legacyPairMin: number | null;
  /** SEC4-REVIEW-PATH-ONLY (대표 12-07 21:5x «PASS/WARN 이면 clear»): true = a classified (#43779 proof) review whose verdict is a clear
   *  verdict still blocks until its core proof settles · false = a PASS/WARN with 0 security-4 findings clears (the unsettled core
   *  proof stays on the review ledger as FU). Absent = true (the #43779 rule). */
  readonly proofBlocksClearVerdict: boolean;
  readonly waiverLedger: string;
  readonly waiverActors: readonly string[];
  /** LAND-REVIEW-WAIVER-DELEGATION: `by` prefix of a waiver written by a signed standing delegation (graphs/policies/
   *  review-waiver-delegation.yaml · only src/land-graph/review-waiver.ts writes it) · null = delegated waivers not admitted. */
  readonly delegatedActorPrefix: string | null;
  /** The signed delegations a `DELEGATION:<id>` row must name (graphs/policies/review-waiver-delegation.yaml · read through
   *  waiver.delegation_policy): the row counts only when its id is listed and it was written inside [granted_at, expires_at). */
  readonly delegations: readonly DelegationWindow[];
  /** Waiver `via` values that stand for their exact head only — never carried to another head of the same PR-own diff
   *  (a Telegram YES signs exactly the head on the card). */
  readonly headExactVia: readonly string[];
  /** OP-WAIVER-CORE-SCOPE (CEO 12-19 standing grant): an OP stamp with a disposition ⊕ evidence on every must admits a FAIL head
   *  (core or security · post-land cover = FU cell ⊕ audit) · null / absent = off (src/land-graph/op-core-waiver.ts). */
  readonly opCoreScope?: OpCoreScopePolicy | null;
  /** REVIEW-WAIVER-FRESH-HEAD (대표 12-13 15:5x «head 가 바뀌었다고 다 무효» · 11-28 «자기 diff 가 같으면 유효»): true = a `headExactVia`
   *  waiver (a Telegram YES) also stands for a head of the SAME PR-own diff identity (a main-merge-only head) — any own-diff change
   *  still needs a new signature · absent / false = exactly the signed head (the old rule). */
  readonly headExactSameDiff?: boolean;
  readonly heldLabels: readonly string[];
  readonly heldTitleMarkers: readonly string[];
  /** RECEIPT-REPAIR-PARK: identical receipt-security repairs of one (PR · head · why · receipt source) before the head is parked
   *  (no more verification · rehome · ledger rows until the head or the receipt source changes) · 0 / absent = never park. */
  readonly securityRepairParkAfter?: number;
  /** OP-AUTO-WAIVER-EXPIRE (대표 12-12 06:2x «(가) 즉시 만료») ⊕ CROWN-ABSENCE-DELEGATION-1215 (대표 12-15 11:5x «제 부재중 리뷰 면제»):
   *  the 대표 absence delegation on file (require_review.absence_delegation · its id names the grant) under which a PR no rule above
   *  asked a review for lands without one (the direct-land waiver node stamps «OP waiver · approvedBy OP(대표 <id> 부재 위임)» on it).
   *  Inside [granted_at, expires_at) that path stays · outside it (before granted_at · from expires_at) every PR needs a clearing
   *  review of its PR-own diff (or a CROWN / OP / DELEGATION waiver row) · null / absent = no such delegation on file (the rules above alone). */
  readonly absenceDelegation?: DelegationWindow | null;
  /** DOCS-ONLY-EXEMPT (대표 12-12 07:3x «문서만 바꾼 PR 은 리뷰 예외» · require_review.docs_only_exempt): after the absence delegation's
   *  expiry, a PR whose EVERY changed file sits under one of `prefixes` AND ends with one of `suffixes` still needs no review
   *  (a goal contract yaml under docs/goals/ is not a doc — it needs the review) · null / absent = no exemption. */
  readonly docsOnlyExempt?: { readonly prefixes: readonly string[]; readonly suffixes: readonly string[] } | null;
  /** GATE-CODE-REVIEW-IN-ABSENCE (0.4.18 P0 · OP 12-17 · #47446 · require_review.gate_code_paths): the landing gate's own code (land
   *  guard · land graph · review triage · waiver judge · their policies). A PR touching one needs a clearing review even while the
   *  absence delegation is in force — the gate decides every other PR's landing · null / absent = no such scope (the live load refuses that). */
  readonly gateCodePaths?: readonly RegExp[] | null;
  /** LAND-REVIEW-FIRST-PATHS (require_review.review_first): product paths that need a clearing review whatever the absence delegation
   *  says · `skip` = files that never count (tests, scenes, docs) · null / absent = no such scope (the live load refuses that). */
  readonly reviewFirst?: { readonly paths: readonly RegExp[]; readonly skip: readonly RegExp[] } | null;
  /** KEY-CODE-READ-BEFORE-LANDING (require_review.director_first): files DIRECTOR reads before they land, on exactly the head that lands.
   *  null / absent = no such scope (the live load refuses that). */
  readonly directorFirst?: readonly RegExp[] | null;
  /** REVIEW-BUDGET-STOPS-ONE-PR: a changed file on one of these paths keeps waiting for its review when the rounds are used up
   *  (security-4 paths and the gate code always do) · null / absent = no PR passes on a spent budget. */
  readonly budgetSpentExcept?: readonly RegExp[] | null;
  /** One whole review of exactly the head that landed, over the round cap and over its saved verdict. */
  readonly landedRecheck?: boolean;
  /** TRAIN-MANAGER-REVIEW-FAIL-REPAIR-LEVER (#47545 · OP 12-17): the absence delegation does not cover a head the review-reject auto repair
   *  pushed (its head commit carries the trailer `<trailer>: <value>` · the capsule writes it — capsule-repair-target.ts) on a PR with a
   *  FAIL on file — it needs a new clearing review · an unreadable mark = needs it (fail closed) · null / absent = no such rule (the live
   *  load refuses that). */
  readonly absenceRepairPush?: { readonly trailer: string; readonly value: string;
    /** #47545 r1c: a marked head admits only on a clear (or waiver) of ITS OWN — nothing carries to it from an earlier head of the same
     *  PR-own diff (the empty mark commit keeps the diff, so an earlier PASS would otherwise stand for it). */
    readonly ownClearOnly: boolean } | null;
  /** REVIEW-UNKNOWN-COUNT-FAIL-CLOSED (OP 12-14 20시대 ② · `unknown_count_reread`): same-head re-reads a FAIL whose finding count is
   *  unknown gets before it goes to the delegation judgement list — unknown-count readings of one PR-own diff ≤ this = `review-required`
   *  (the review loop reads the head again · no person) · more = `review-fail` · absent = 0 (no re-read: the first one is `review-fail`). */
  readonly unknownCountReread?: number;
  /** REVIEW-SAME-HEAD-SCOPED-NO-OVERWRITE (`scoped_review.kinds`): the scopes `eln self review --scope <kind>` accepts — such a review is
   *  saved beside the head's verdict (scopedReviewFile) and only its FAIL counts · null / absent = no scoped review accepted. */
  readonly scopedReview?: { readonly kinds: readonly string[] } | null;
  /** REVIEW-FAIL-HISTORY-CORE-REREVIEW (0.4.19 P1 · 대표 12-18 12:5x 결정 B · require_review.fail_history_rereview): a PR with a review FAIL
   *  on an earlier head whose changed files touch a core / security path (the named EXISTING path sets — no path literal of its own)
   *  needs a review of the new head, in any window (the absence delegation does not cover it) · clearScope = which clears count:
   *  'own-diff' = a clear of this PR-own diff identity (a main-merge-only head keeps it — the smart receipt) · 'head' = only a clear /
   *  waiver of THIS exact head · an edge-only PR keeps the ordinary path · null / absent = no such rule (the live load refuses that). */
  readonly failHistoryRereview?: { readonly pathSets: readonly FailHistoryPathSet[]; readonly clearScope: 'own-diff' | 'head' } | null;
}

/** REVIEW-FAIL-HISTORY-CORE-REREVIEW: the existing core / security path tables the rule may name (each has ONE owner elsewhere):
 *  security4 = graphs/policies/security4-paths.yaml (security4Hits) · gate_code = require_review.gate_code_paths (this file) ·
 *  review_core = src/agent-mission/review-depth.ts DEFAULT_CORE_PATHS (the heavy-review core). */
export const FAIL_HISTORY_PATH_SETS = ['security4', 'gate_code', 'review_core'] as const;
export type FailHistoryPathSet = typeof FAIL_HISTORY_PATH_SETS[number];
/** The reason code every refusal of this rule carries (admission why · decision ledger · train events). */
export const FAIL_HISTORY_REREVIEW_CODE = 'FAIL-HISTORY-CORE-REREVIEW';

/** REVIEW-SAME-HEAD-SCOPED-NO-OVERWRITE: the file a scoped review of one head is saved in (beside `pr-<PR>-<head12>.json`, never at it). */
export const SCOPED_REVIEW_PREFIX = 'scoped';
/** The scope the save gives an undeclared same-head clear that would lower a known-count FAIL with open musts (kept beside, never counted). */
export const SAME_HEAD_REREVIEW_SCOPE = 'same-head-rereview';
/** A late older review stays beside the newer verdict unless it adds an open FAIL to a head without one. */
export const LATE_OLDER_REVIEW_SCOPE = 'late-older-review';
/** When a saved review row started: its `at` (finish) minus `reviewDurationMs` · null = not measurable (then nothing is decided by it). */
export function reviewStartedAtMs(row: Readonly<Record<string, unknown>> | null | undefined): number | null {
  if (!row) return null;
  const at = typeof row.at === 'string' ? Date.parse(row.at) : NaN;
  const dur = row.reviewDurationMs;
  if (!Number.isFinite(at) || typeof dur !== 'number' || !Number.isFinite(dur) || dur < 0) return null;
  return at - dur;
}
export function scopedReviewFile(kind: string, pr: number | string, head: string): string {
  if (!/^[a-z][a-z-]*$/.test(kind)) throw new Error(`scoped review: invalid scope «${kind}»`);
  return `${SCOPED_REVIEW_PREFIX}-${kind}-${pr}-${head.slice(0, 12).toLowerCase()}.json`;
}
/** `scoped-<kind>-<PR>-<head12>[.<uuid>].json` → its kind and PR · null = not a scoped review file. */
export function parseScopedReviewFile(name: string): { kind: string; pr: number } | null {
  const m = /^scoped-([a-z][a-z-]*?)-(\d+)-[0-9a-f]+(?:\.[0-9a-f-]{36})?\.json$/.exec(name);
  return m ? { kind: m[1]!, pr: Number(m[2]) } : null;
}
/** REVIEW-SAME-HEAD-FULL-NO-LOWER: `route-<route>-<PR>-<head12>.json` — the review router's copy of a verdict (llm-route/route-cli.ts ·
 *  written after the head re-check) → its route, PR and head12 · null = not a route review file. */
export function parseRouteReviewFile(name: string): { route: string; pr: number; head12: string } | null {
  const m = /^route-(.+)-(\d+)-([0-9a-f]{12})\.json$/.exec(name);
  return m ? { route: m[1]!, pr: Number(m[2]), head12: m[3]! } : null;
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
function strs(o: Record<string, unknown>, key: string, where: string): string[] {
  const v = o[key];
  if (!Array.isArray(v) || v.some(x => typeof x !== 'string')) throw new Error(`land-review-hold policy: ${where}${key} must be a list of strings`);
  return v as string[];
}
function bool(o: Record<string, unknown>, key: string, where: string): boolean {
  if (typeof o[key] !== 'boolean') throw new Error(`land-review-hold policy: ${where}${key} must be true/false`);
  return o[key] as boolean;
}
function sect(o: Record<string, unknown>, key: string): Record<string, unknown> {
  if (!isObj(o[key])) throw new Error(`land-review-hold policy: ${key} section missing`);
  return o[key] as Record<string, unknown>;
}

export interface DelegationWindow { readonly id: string; readonly grantedAt: string; readonly expiresAt: string }
/** The delegation windows of the review-waiver delegation policy (id · granted_at · expires_at only · malformed rows dropped). */
export function parseDelegationWindows(text: string): DelegationWindow[] {
  const p = parse(text) as { delegations?: unknown } | null;
  if (!Array.isArray(p?.delegations)) return [];
  return p.delegations.flatMap((d) => {
    if (!isObj(d) || typeof d.id !== 'string' || typeof d.granted_at !== 'string' || typeof d.expires_at !== 'string') return [];
    if (!Number.isFinite(Date.parse(d.granted_at)) || !Number.isFinite(Date.parse(d.expires_at))) return [];
    return [{ id: d.id.toLowerCase(), grantedAt: d.granted_at, expiresAt: d.expires_at }];
  });
}

/** Parse the YAML text — every key is required (a missing knob is an error, never a silent default). `delegationsText` = the
 *  delegation policy named by waiver.delegation_policy (loadReviewHoldPolicy reads it · tests pass it literally). */
export function parseReviewHoldPolicy(text: string, opts: { delegationsText?: string } = {}): ReviewHoldPolicy {
  const p = parse(text) as unknown;
  if (!isObj(p)) throw new Error('land-review-hold policy: not a mapping');
  const req = sect(p, 'require_review');
  const waiver = sect(p, 'waiver');
  const held = sect(p, 'held');
  const min = req.min_candidates;
  if (typeof min !== 'number' || !Number.isInteger(min) || min < 0) throw new Error('land-review-hold policy: require_review.min_candidates must be an integer ≥ 0');
  if (typeof waiver.ledger !== 'string' || !waiver.ledger.trim()) throw new Error('land-review-hold policy: waiver.ledger missing');
  return {
    requireStatuses: strs(req, 'pregate_status', 'require_review.'),
    minCandidates: min,
    security4PathContact: bool(req, 'security4_path_contact', 'require_review.'),
    heuristicExemptPrefixes: req.heuristic_exempt_prefixes === undefined ? [] : strs(req, 'heuristic_exempt_prefixes', 'require_review.').filter(x => x.trim() !== ''),
    clearVerdicts: strs(p, 'clear_verdicts', '').map(s => s.toLowerCase()),
    failVerdicts: strs(p, 'fail_verdicts', '').map(s => s.toLowerCase()),
    failBlocksHead: bool(p, 'fail_blocks_head', ''),
    failBlocksSecurityOnly: p.fail_blocks_security_only === undefined ? false : bool(p, 'fail_blocks_security_only', ''),
    legacyPairMin: typeof p.legacy_pair_min === 'number' && Number.isFinite(p.legacy_pair_min) && p.legacy_pair_min > 0 ? p.legacy_pair_min : null,
    proofBlocksClearVerdict: p.proof_blocks_clear_verdict === undefined ? true : bool(p, 'proof_blocks_clear_verdict', ''),
    waiverLedger: waiver.ledger,
    waiverActors: strs(waiver, 'actors', 'waiver.').map(s => s.toUpperCase()),
    delegatedActorPrefix: waiver.delegated_actor_prefix === undefined ? null
      : typeof waiver.delegated_actor_prefix === 'string' && waiver.delegated_actor_prefix.trim() ? waiver.delegated_actor_prefix.trim().toUpperCase()
      : (() => { throw new Error('land-review-hold policy: waiver.delegated_actor_prefix must be a non-empty string'); })(),
    delegations: opts.delegationsText ? parseDelegationWindows(opts.delegationsText) : [],
    headExactVia: waiver.head_exact_via === undefined ? [] : strs(waiver, 'head_exact_via', 'waiver.'),
    headExactSameDiff: waiver.head_exact_same_diff === undefined ? false : bool(waiver, 'head_exact_same_diff', 'waiver.'),
    opCoreScope: (() => {
      const o = waiver.op_core_scope;
      if (o === undefined || o === null) return null;
      if (!isObj(o) || typeof o.approved_by_marker !== 'string' || !o.approved_by_marker.trim() || typeof o.audit_ledger !== 'string' || !/^land-graph\/[\w.-]+\.jsonl$/.test(o.audit_ledger))
        throw new Error('land-review-hold policy: waiver.op_core_scope must be {approved_by_marker, audit_ledger: land-graph/<name>.jsonl}');
      return { approvedByMarker: o.approved_by_marker.trim(), auditLedger: o.audit_ledger };
    })(),
    heldLabels: strs(held, 'labels', 'held.'),
    heldTitleMarkers: strs(held, 'title_markers', 'held.').map(s => s.toLowerCase()),
    absenceDelegation: (() => {
      const d = req.absence_delegation;
      if (d === undefined || d === null) return null;
      const ok = isObj(d) && typeof d.id === 'string' && d.id.trim() !== '' && typeof d.granted_at === 'string' && typeof d.expires_at === 'string'
        && Number.isFinite(Date.parse(d.granted_at)) && Number.isFinite(Date.parse(d.expires_at))
        && Date.parse(d.granted_at) < Date.parse(d.expires_at);
      if (ok) return { id: (d.id as string).toLowerCase(), grantedAt: d.granted_at as string, expiresAt: d.expires_at as string };
      throw new Error('land-review-hold policy: require_review.absence_delegation needs id · granted_at · expires_at (ISO times)');
    })(),
    docsOnlyExempt: (() => {
      const d = req.docs_only_exempt;
      if (d === undefined || d === null) return null;
      if (!isObj(d)) throw new Error('land-review-hold policy: require_review.docs_only_exempt must be a mapping {prefixes, suffixes}');
      const prefixes = strs(d, 'prefixes', 'require_review.docs_only_exempt.').filter(x => x.trim() !== '');
      const suffixes = strs(d, 'suffixes', 'require_review.docs_only_exempt.').filter(x => x.trim() !== '');
      if (!prefixes.length || !suffixes.length) throw new Error('land-review-hold policy: require_review.docs_only_exempt needs prefixes and suffixes');
      return { prefixes, suffixes };
    })(),
    absenceRepairPush: (() => {
      const r = req.absence_excludes_repair_push;
      if (r === undefined || r === null) return null;
      const ok = isObj(r) && typeof r.trailer === 'string' && /^[A-Za-z][A-Za-z0-9-]*$/u.test(r.trailer) && typeof r.value === 'string' && /^[A-Za-z0-9._-]+$/u.test(r.value)
        && typeof r.own_clear_only === 'boolean';
      if (!ok) throw new Error('land-review-hold policy: require_review.absence_excludes_repair_push needs trailer (a git trailer key) · value (a word) · own_clear_only (true/false)');
      return { trailer: r.trailer as string, value: r.value as string, ownClearOnly: r.own_clear_only as boolean };
    })(),
    gateCodePaths: (() => {
      const g = req.gate_code_paths;
      if (g === undefined || g === null) return null;
      const list = strs(req, 'gate_code_paths', 'require_review.').filter(x => x.trim() !== '');
      if (!list.length) throw new Error('land-review-hold policy: require_review.gate_code_paths must list at least one path regex');
      return list.map((x, i) => { try { return new RegExp(x, 'iu'); } catch (e) { throw new Error(`land-review-hold policy: require_review.gate_code_paths[${i}] is no regex: ${String(e)}`); } });
    })(),
    reviewFirst: (() => {
      const r = req.review_first;
      if (r === undefined || r === null) return null;
      if (!isObj(r)) throw new Error('land-review-hold policy: require_review.review_first needs paths and skip');
      const list = (key: 'paths' | 'skip') => {
        const out = strs(r, key, 'require_review.review_first.').filter(x => x.trim() !== '');
        if (!out.length) throw new Error(`land-review-hold policy: require_review.review_first.${key} must list at least one path regex`);
        return out.map(x => new RegExp(x, 'iu'));
      };
      return { paths: list('paths'), skip: list('skip') };
    })(),
    directorFirst: (() => {
      if (req.director_first === undefined || req.director_first === null) return null;
      const list = strs(req, 'director_first', 'require_review.').filter(x => x.trim() !== '');
      if (!list.length) throw new Error('land-review-hold policy: require_review.director_first must list at least one path regex');
      return list.map(x => new RegExp(x, 'iu'));
    })(),
    landedRecheck: (() => {
      if (req.landed_recheck === undefined || req.landed_recheck === 'off') return false;
      if (req.landed_recheck !== 'once') throw new Error('land-review-hold policy: require_review.landed_recheck must be once or off');
      return true;
    })(),
    budgetSpentExcept: (() => {
      if (req.budget_spent === undefined || req.budget_spent === null) return null;
      if (!isObj(req.budget_spent)) throw new Error('land-review-hold policy: require_review.budget_spent must be a mapping {except_paths}');
      return strs(req.budget_spent, 'except_paths', 'require_review.budget_spent.').map(x => new RegExp(x, 'iu'));
    })(),
    failHistoryRereview: (() => {
      const r = req.fail_history_rereview;
      if (r === undefined || r === null) return null;
      if (!isObj(r) || (r.clear_scope !== 'own-diff' && r.clear_scope !== 'head')) throw new Error('land-review-hold policy: require_review.fail_history_rereview needs path_sets (list) · clear_scope (own-diff | head)');
      const sets = strs(r, 'path_sets', 'require_review.fail_history_rereview.');
      const bad = sets.filter(x => !(FAIL_HISTORY_PATH_SETS as readonly string[]).includes(x));
      if (!sets.length || bad.length) throw new Error(`land-review-hold policy: require_review.fail_history_rereview.path_sets must name one or more of ${FAIL_HISTORY_PATH_SETS.join(' · ')}${bad.length ? ` (unknown: ${bad.join(', ')})` : ''}`);
      return { pathSets: sets as FailHistoryPathSet[], clearScope: r.clear_scope as 'own-diff' | 'head' };
    })(),
    scopedReview: (() => {
      const s0 = p.scoped_review;
      if (s0 === undefined || s0 === null) return null;
      if (!isObj(s0)) throw new Error('land-review-hold policy: scoped_review must be a mapping {kinds}');
      const kinds = strs(s0, 'kinds', 'scoped_review.');
      if (!kinds.length || !kinds.every(k => /^[a-z][a-z-]*$/.test(k)) || kinds.includes(SAME_HEAD_REREVIEW_SCOPE)) {
        throw new Error('land-review-hold policy: scoped_review.kinds must be lower-case kebab names (not same-head-rereview)');
      }
      return { kinds };
    })(),
    ...(() => {
      const n = p.unknown_count_reread;
      if (n === undefined) return {};
      if (typeof n !== 'number' || !Number.isInteger(n) || n < 0) throw new Error('land-review-hold policy: unknown_count_reread must be an integer ≥ 0');
      return { unknownCountReread: n };
    })(),
    securityRepairParkAfter: (() => {
      const r = p.receipt_security_repair;
      if (r === undefined) return 0;
      const n = isObj(r) ? r.park_after_identical : undefined;
      if (typeof n !== 'number' || !Number.isInteger(n) || n < 0) throw new Error('land-review-hold policy: receipt_security_repair.park_after_identical must be an integer ≥ 0');
      return n;
    })(),
  };
}

let policyCache: {
  path: string;
  statKey: string;
  delegationPath: string | null;
  delegationKey: string;
  policy: ReviewHoldPolicy;
} | null = null;
/** The live policy (re-read when the file or the delegation policy it names changes). Throws when unreadable — callers fail closed. */
/** SCENE-HAS-NO-REVIEW-WINDOW: the sim kernel marks the time a scene runs (src/ux-sim/sim-world/kernel.ts). Inside a scene the shipped
 *  absence delegation is not read on the wall clock: a scene has no window unless it states one, so its answer never turns when the
 *  operating window opens or ends (12-30 00:00 KST two scenes went red that way). Operating code outside a scene reads the file as before. */
const sceneView = (policy: ReviewHoldPolicy): ReviewHoldPolicy => !inSimScene() || !policy.absenceDelegation ? policy
  : { ...policy, absenceDelegation: { ...policy.absenceDelegation, expiresAt: policy.absenceDelegation.grantedAt } };

export function loadReviewHoldPolicy(path = process.env.ELANOUS_LAND_REVIEW_HOLD_POLICY ?? LAND_REVIEW_HOLD_POLICY_FILE): ReviewHoldPolicy {
  return sceneView(readReviewHoldPolicyFile(path));
}

function readReviewHoldPolicyFile(path: string): ReviewHoldPolicy {
  const pStat = statSync(path);
  const statKey = `${pStat.size}:${pStat.mtimeMs}`;
  if (policyCache && policyCache.path === path && policyCache.statKey === statKey) {
    const delKey = policyCache.delegationPath
      ? (() => { const ds = statSync(policyCache.delegationPath!); return `${ds.size}:${ds.mtimeMs}`; })()
      : '-';
    if (delKey === policyCache.delegationKey) return policyCache.policy;
  }
  const text = readFileSync(path, 'utf8');
  const named = (parse(text) as { waiver?: { delegation_policy?: unknown } } | null)?.waiver?.delegation_policy;
  const delegationPath = typeof named === 'string' && named.trim() ? resolve(import.meta.dir, '../..', named) : null;
  const delegationKey = delegationPath ? (() => { const ds = statSync(delegationPath); return `${ds.size}:${ds.mtimeMs}`; })() : '-';
  const delegationsText = delegationPath ? readFileSync(delegationPath, 'utf8') : undefined;
  const policy = parseReviewHoldPolicy(text, delegationsText ? { delegationsText } : {});
  // OP-AUTO-WAIVER-EXPIRE (review #45511 r1): the live policy must carry the absence delegation row — a dropped row must never
  // reopen «review not required» (callers fail closed on this throw → review-required · the waiver node → STOP).
  if (!policy.absenceDelegation) throw new Error('land-review-hold policy: require_review.absence_delegation missing (fail closed)');
  // GATE-CODE-REVIEW-IN-ABSENCE: the delegation never covers the gate's own code — a dropped scope must never let it land unreviewed.
  if (!policy.gateCodePaths?.length) throw new Error('land-review-hold policy: require_review.gate_code_paths missing (fail closed)');
  if (!policy.reviewFirst) throw new Error('land-review-hold policy: require_review.review_first missing (fail closed)');
  if (!policy.directorFirst) throw new Error('land-review-hold policy: require_review.director_first missing (fail closed)');
  // #47545: a dropped repair-push rule must never let an auto-repaired head land unreviewed inside the window.
  if (!policy.absenceRepairPush) throw new Error('land-review-hold policy: require_review.absence_excludes_repair_push missing (fail closed)');
  // REVIEW-FAIL-HISTORY-CORE-REREVIEW: a dropped rule must never let a core / security head land on an earlier head's receipt after a FAIL.
  if (!policy.failHistoryRereview) throw new Error('land-review-hold policy: require_review.fail_history_rereview missing (fail closed)');
  policyCache = { path, statKey, delegationPath, delegationKey, policy };
  return policy;
}

/** One completed review of one head. */
// The split stores a core-class should as an edge. Later rounds copy r1Eval, so only
// its own head can inherit that finding. A model FAIL with genuine edges stays advisory.
function demotedCore(row: Record<string, unknown>, head: string, file: string): string | undefined {
  if (String(row.modelVerdict).toLowerCase() !== 'fail' || String(row.verdict).toLowerCase() !== 'warn') return;
  const r1 = row.r1Eval;
  const edge = isObj(r1) && (!r1.head || r1.head === head) && Array.isArray(r1.edges)
    ? r1.edges.find(e => isObj(e) && e.cls === 'core' && e.source === 'should' && typeof e.text === 'string')
    : undefined;
  const text = openCore(readReviewProof(row))[0]?.text ?? edge?.text;
  return text ? `model fail · demoted core in ${file}: ${text}` : undefined;
}

export interface ReviewRecord { readonly head: string; readonly verdict: string; readonly reviewer: string; readonly at: string;
  readonly demotedCore?: string;
  /** REVIEW-FAIL-SECURITY-ONLY: the review's security-4 finding count · absent = unknown (a FAIL then still blocks). */
  readonly security?: number;
  /** The review's must-fix count (the FU the non-security FAIL leaves behind · shown in the admission line). */
  readonly must?: number; readonly proof?: ReviewProof; readonly settled?: boolean;
  /** SECURITY-PRE-LAND-GATE-REMOVE: the proof with its security findings taken out (the writer stores them as `core`) — what a
   *  post-land settlement reads, so only the review's non-security core holds the head. */
  readonly postLandProof?: ReviewProof;
  /** REVIEW-UNKNOWN-COUNT-FAIL-CLOSED: this FAIL's finding count is unknown (findings unparsed · must = the parse placeholder only ·
   *  must list unreadable · unclassified with no security-4 count) — set by the index (reviewCountUnknown) · a FAIL so marked never clears. */
  readonly unknownCount?: true;
  /** Unknown-count readings of this head the record stands for (the index keeps one classified review per head) · absent = 1. */
  readonly unknownReads?: number;
  /** REVIEW-SAME-HEAD-SCOPED-NO-OVERWRITE: a scoped review's scope (merge-resolution · delta · excerpt …) — the index reads only its FAIL. */
  readonly scope?: string }

/** REVIEW-UNKNOWN-COUNT-FAIL-CLOSED: the saved review's own finding list cannot be read — (b) the findings did not parse
 *  (`findingsUnparsed` · every must row is the parse placeholder) or (c) the must list itself is unreadable. `saved` = a legacy
 *  review-results file (`mustFix`) or a review ledger row's meta (`must`). Verdict-blind (reviewCountUnknown binds it to a FAIL). */
export function findingsUnreadable(saved: Record<string, unknown>): boolean {
  const must = saved.mustFix !== undefined ? saved.mustFix : saved.must;
  if (saved.findingsUnparsed === true || !Array.isArray(must)) return true;
  return must.length > 0 && must.every(m => typeof m === 'string' && isUnparsedFailPlaceholder(m));
}

/** REVIEW-UNKNOWN-COUNT-FAIL-CLOSED (OP 12-14 20시대 ② «지적 개수를 모르는 FAIL(파싱 실패·잘린 출력)은 admit 하지 말 것 — 코어 유무를 모르는
 *  상태라 fail closed»): is this a FAIL whose finding count is unknown? = the index's mark (findingsUnreadable) · or (a) an UNCLASSIFIED
 *  review with no security-4 count. A classified review is judged on its open core (① «열린 core 가 없으면 admit») — its security count
 *  alone never makes it unknown. The one judgement: the admission · the review index · the review door's same-head reuse. */
export function reviewCountUnknown(r: Pick<ReviewRecord, 'verdict' | 'security' | 'proof' | 'unknownCount'>, policy: Pick<ReviewHoldPolicy, 'failVerdicts'>): boolean {
  return policy.failVerdicts.includes(r.verdict.toLowerCase()) && (r.unknownCount === true || (!r.proof && r.security === undefined));
}

/** Both submission and landing bind the stamp to the same open texts, counts and review times. */
export function opCoreFailOf(r: ReviewRecord, policy: Pick<ReviewHoldPolicy, 'failVerdicts'>) {
  const proof = r.proof?.findings && r.proof.invalidFindings !== true ? r.proof : undefined;
  const musts = proof ? openCore(proof).map(f => f.text) : undefined;
  const count = musts?.length || (r.must ?? proof?.findings?.length ?? null);
  return { security: r.security, count, unknown: reviewCountUnknown(r, policy), at: r.at, head: r.head, musts };
}

/** REVIEW-UNKNOWN-COUNT-FAIL-CLOSED: the same judgement on one saved review file (the review door must read such a head again, never
 *  reuse or carry its verdict). An unreadable policy = false (the door keeps its reuse · the admission itself fails closed). */
export function savedReviewCountUnknown(saved: Record<string, unknown>, policy?: Pick<ReviewHoldPolicy, 'failVerdicts'>): boolean {
  let p = policy;
  if (!p) { try { p = loadReviewHoldPolicy(); } catch { return false; } }
  if (typeof saved.verdict !== 'string') return false;
  const proof = readReviewProof(saved);
  const security = legacyReviewSecurityCount(saved);
  return reviewCountUnknown({ verdict: saved.verdict, ...(security !== undefined ? { security } : {}), ...(proof.findings ? { proof } : {}),
    ...(findingsUnreadable(saved) ? { unknownCount: true as const } : {}) }, p);
}
/** One waiver row (CROWN / OP) for one head. */
export interface ReviewWaiver {
  readonly pr: number; readonly head: string; readonly by: string; readonly reason: string; readonly at: string;
  /** LAND-REVIEW-WAIVER-DELEGATION: signing surface (tty · telegram · policy) and its reference (decision id ⊕ message id · delegation id). */
  readonly via?: string; readonly ref?: string;
  /** Where the reason came from (ai = the AI draft as is · custom = typed or a chip · template = the AI failed) ⊕ the AI draft. */
  readonly reasonSource?: 'ai' | 'custom' | 'template'; readonly aiDraft?: string;
  /** DELEGATION-SEC4-EDGE: structured evidence of a delegated waiver (e.g. the independent security-4 check) — kept on the row whole. */
  readonly evidence?: Readonly<Record<string, unknown>>;
  /** LAND-GATE-WAIVER-NOT-REVIEW-WAIVER C2: the FAILs this signature adjudicated — `reviewFailKey` (PR · head · content) of each FAIL the
   *  signer saw: the break-glass CLI = the FAILs on file for the signed head when it signs · the CROWN card = the FAILs on file when the
   *  card was raised (a FAIL stored after that voids the YES instead). A FAIL so named stays answered whatever its time (unreadable · the
   *  same review saved again · a scoped copy of it on that head); a FAIL on another head — a recurrence after a main merge — is not. */
  readonly answers?: readonly string[];
}

/** LAND-GATE-WAIVER-NOT-REVIEW-WAIVER C2: a FAIL's identity for a signature's `answers` — bound to its PR and head (a head that changes
 *  asks again). A classified FAIL = its content on that head: verdict ⊕ its findings (text ⊕ class · order- and spacing-free · the writer
 *  stores security-4 findings among them) — neither time, counts nor the reviewer string (the ledger row and the legacy projection of one
 *  review name the reviewer differently), so the same review saved again or carried as a scoped copy on that head is the same FAIL and a
 *  review that found anything else is another. An unclassified FAIL (no findings) adds reviewer · counts · its time string. */
export function reviewFailKey(pr: number, r: Pick<ReviewRecord, 'head' | 'reviewer' | 'verdict' | 'must' | 'security' | 'proof' | 'at'>): string {
  const findings = (r.proof?.findings ?? []).map(x => `${x.class}:${x.text.replace(/\s+/g, ' ').trim()}`).sort();
  const what = findings.length ? ['c', r.verdict.toLowerCase(), findings] : ['u', r.reviewer, r.verdict.toLowerCase(), r.must ?? null, r.security ?? null, r.at];
  return `rf2:${createHash('sha256').update(JSON.stringify([pr, r.head.toLowerCase(), ...what])).digest('hex').slice(0, 20)}`;
}

/** The keys of the FAILs of one PR measured on `heads` — what a signer writes into `answers` (CROWN card at raise · break-glass CLI). */
export function reviewFailKeys(pr: number, reviews: readonly ReviewRecord[], failVerdicts: readonly string[], heads: readonly string[]): string[] {
  const on = new Set(heads.map(h => h.toLowerCase()));
  return [...new Set(reviews.filter(r => on.has(r.head.toLowerCase()) && failVerdicts.includes(r.verdict.toLowerCase())).map(r => reviewFailKey(pr, r)))];
}
/** LAND-RULING-ONE-LEDGER: parse a ruling key / leading @<head12> from a waiver reason; it matches only this PR, this head (12 to 40 characters) and a direct writer. */
export function rulingMatch(w: Pick<ReviewWaiver, 'pr' | 'head' | 'by' | 'reason' | 'evidence'>, pr: number, head: string, policy: ReviewHoldPolicy):
  { readonly isRuling: boolean; readonly isTestDelete: boolean; readonly matches: boolean } {
  const headTag = /^\s*@([^\s:·,]*)/.exec(w.reason)?.[1]?.toLowerCase() ?? null;  // any leading @ is a head mark, a short or wrong one too
  const reviewEdge = /\bREVIEW-(\d+)-EDGE\b/i.exec(w.reason);
  const testDelete = /\bTEST-DELETE-(\d+)\b/i.exec(w.reason);
  const isTestDelete = Boolean(testDelete) || w.reason.includes('LAND-WEAKER-TESTS-WAIT');
  const isRuling = headTag !== null || Boolean(reviewEdge || testDelete);
  if (!isRuling) return { isRuling: false, isTestDelete, matches: false };
  if (!isDirectWaiverActor(w.by, policy)) return { isRuling: true, isTestDelete, matches: false };
  if (reviewEdge && Number(reviewEdge[1]) !== pr) return { isRuling: true, isTestDelete, matches: false };
  if (testDelete && Number(testDelete[1]) !== pr) return { isRuling: true, isTestDelete, matches: false };
  const h = head.toLowerCase();
  const wh = w.head.toLowerCase();
  const prefixLen = Math.min(12, wh.length, h.length);
  if (prefixLen < 12 || wh.slice(0, prefixLen) !== h.slice(0, prefixLen)) return { isRuling: true, isTestDelete, matches: false };
  if (headTag !== null && headTag !== h.slice(0, 12)) return { isRuling: true, isTestDelete, matches: false };
  const signed = typeof w.evidence?.signedHead === 'string' ? w.evidence.signedHead.toLowerCase() : null;
  if (signed && signed.slice(0, 12) !== h.slice(0, 12)) return { isRuling: true, isTestDelete, matches: false };
  return { isRuling: true, isTestDelete, matches: true };
}

/** Direct human/operator signer check: DIRECTOR is the renamed OP seat (SEAT-RENAME-DIRECTOR). */
export function isDirectWaiverActor(by: string, policy: ReviewHoldPolicy): boolean {
  const u = by.toUpperCase();
  return policy.waiverActors.includes(u) || (u === 'DIRECTOR' && policy.waiverActors.includes('OP'));
}

/** Is `by` a signer the policy admits (CROWN / OP / DIRECTOR · or a delegated waiver when the policy names the prefix)? */
export function isWaiverActor(by: string, policy: ReviewHoldPolicy, at?: string): boolean {
  const u = by.toUpperCase();
  if (isDirectWaiverActor(u, policy)) return true;
  if (!policy.delegatedActorPrefix || !u.startsWith(policy.delegatedActorPrefix)) return false;
  // A delegated row names a signed delegation of the policy and was written while it was in force — any other id is refused.
  const id = u.slice(policy.delegatedActorPrefix.length).toLowerCase();
  const d = policy.delegations.find(x => x.id === id);
  const t = at ? Date.parse(at) : NaN;
  return !!d && Number.isFinite(t) && Date.parse(d.grantedAt) <= t && t < Date.parse(d.expiresAt);
}
/** The pregate receipt's security block · `unreadable` = a receipt was named but its security block could not be read (fail closed). */
export type PregateSecurity = { readonly status: string; readonly candidates: number; readonly scanned?: false } | 'unreadable';

export interface ReviewHoldFacts {
  readonly pr: number;
  readonly head: string;
  readonly title: string;
  readonly labels: readonly string[];
  readonly files: readonly string[];
  /** A land hold on file (holds.json · JUD veto) — null = none. */
  readonly landHold: string | null;
  /** null = no receipt (the land graph waits on the receipt itself) · 'unreadable' = named but unreadable → review required. */
  readonly pregateSecurity: PregateSecurity | null;
  /** SECURITY-REVIEW-POST-LAND-ALIGN (대표 12-07 21:5x · 12-09 14:5x «평소에는 체크만 · 일반 리뷰만»): while the security-review policy
   *  is post-land, security never asks for or waits on a review before landing — no path-contact wait, no «no candidate scan»
   *  wait, and a FAIL counting security-4 findings leaves a post-land security FU instead of a hold. */
  readonly postLand?: boolean;
  /** Every completed review of this PR, any head, oldest first. */
  readonly reviews: readonly ReviewRecord[];
  readonly waivers: readonly ReviewWaiver[];
  /** The decision instant (ms) — absent = now (OP-AUTO-WAIVER-EXPIRE: is the absence delegation still in force?). */
  readonly now?: number;
  /** LAND-GATE-WAIVER-NOT-REVIEW-WAIVER E1: the landing door's gate stamp on this head (review-results/opwaiver-<PR>-<head12>.json) —
   *  its file name · null / absent = none. Asked only for a refusal on an open must (it is named there · it never admits). */
  readonly gateWaiver?: () => string | null;
  /** REVIEW-BUDGET-STOPS-ONE-PR: the review door's refusal of this head over the round cap (review-budget.ts) · null / absent = none. */
  readonly budgetStop?: () => BudgetStop | null;
  /** OP-WAIVER-CORE-SCOPE: the newest OP core stamp for this PR-own diff (review-results/opwaiver-core-<PR>-<head12>.json) · null = none / unreadable. */
  readonly opCoreWaiver?: (carries: (head: string) => boolean) => unknown;
  /** LAND-SMART-RECEIPT-PATCHID: does a receipt of `kind` measured on `oldHead` stand for the current head? (kit/receipt-identity:
   *  same PR-own diff identity ⊕ the policy's carry switch · unreadable = not the same). */
  carries(kind: ReceiptKind, oldHead: string): IdentityMatch;
  /** #47545: does this head carry the auto-repair push mark (policy absence_excludes_repair_push)? true · false · null = unreadable ·
   *  absent = unreadable (asked only for a PR with a FAIL on another head inside the absence window — fail closed). */
  readonly repairPush?: () => boolean | null;
  /** GUARDED-REPAIR: does this head carry the fleet's repair of a guarded pull request (receipt-identity/guarded-mark.ts)? null = unreadable. */
  readonly guardedRepair?: () => boolean | null;
  /** KEY-CODE-READ-BEFORE-LANDING: did DIRECTOR read exactly this head? Asked only for a file of `director_first` · absent = no. */
  readonly directorRead?: () => boolean;
}

/** The receipt an admission rests on when it was measured on an older head of the same identity (→ `receipt.carried`). */
export interface CarriedReceipt { readonly kind: ReceiptKind; readonly fromHead: string; readonly patchId: string; readonly via: string }

export type ReviewAdmission =
  | { readonly admit: true; readonly why: string; readonly via: 'not-required' | 'waiver' | 'clear' | 'carried' | 'post-check'; readonly carried?: CarriedReceipt; readonly nonBlockingFailure?: true;
      /** LAND-RULING-ONE-LEDGER: the waiver is a ruling its signer wrote for exactly this head — the only waiver that also answers functional findings. */
      readonly ruled?: true;
      /** OP-WAIVER-CORE-SCOPE: the OP stamp that admitted this FAIL head (→ audit ledger ⊕ security FU). */
      readonly opCoreWaiver?: OpCoreWaiverRow }
  | { readonly admit: false; readonly cls: 'held' | 'review-fail' | 'review-required' | 'receipt-security-repair'; readonly why: string; readonly carried?: CarriedReceipt;
      /** LAND-SINGLE-RESPECTS-HOLDS: review-required because an earlier head's FAIL left core open and this head has no verdict yet. */
      readonly openCore?: true;
      /** FAIL-NEVER-HIDDEN-BY-RECEIPT: review-required because a FAIL of this very diff could not be counted and is read once more. */
      readonly uncountedFail?: true;
      /** OP-WAIVER-CORE-SCOPE: why the OP stamp on this head did not cover its FAIL. */
      readonly opCoreRefused?: string;
    };

/** PREGATE-AUTO-READY-RESPECTS-REVIEW C9: the open review must an admission reports for the head — a blocking FAIL (review-fail) or an
 *  open core awaiting its delta verdict — its why · null = none (admitted, held, or only waiting for a first review). The PR triage
 *  reads this to never ready such a draft (graphs/policies/pr-aging.yaml triage.ready_hold). */
export function openReviewMust(a: ReviewAdmission): string | null {
  return !a.admit && (a.cls === 'review-fail' || a.openCore === true) ? a.why : null;
}

/** The explicit hold mark of a PR (label · title marker) — null = none. */
export function heldMark(pr: { readonly title: string; readonly labels?: readonly string[] }, policy: ReviewHoldPolicy): string | null {
  const label = (pr.labels ?? []).find(l => policy.heldLabels.includes(l));
  if (label) return `label ${label}`;
  const t = pr.title.toLowerCase();
  const marker = policy.heldTitleMarkers.find(m => t.includes(m));
  return marker ? `title ${marker}` : null;
}

/** The admission of a PR whose title or label holds it · null = no mark. The first question of every admission, and the only one that needs no receipt. */
export function markedHeld(pr: { readonly title: string; readonly labels?: readonly string[] }, policy: ReviewHoldPolicy): ReviewAdmission | null {
  const mark = heldMark(pr, policy);
  return mark ? { admit: false, cls: 'held', why: `held (${mark}) — explicit hold, never auto-readied or landed; remove the mark to release` } : null;
}

/** TRAIN-LANES ①: every changed path is under an exempt prefix and none is a security-4 path (the one canonical table · docs are
 *  never security-4 there). An empty file list is never not-applicable (nothing to judge = fail closed to the receipt). */
export function securityNotApplicable(files: readonly string[], policy: Pick<ReviewHoldPolicy, 'heuristicExemptPrefixes'>): boolean {
  const prefixes = policy.heuristicExemptPrefixes ?? [];
  return files.length > 0 && prefixes.length > 0 && files.every(f => prefixes.some(p => f.startsWith(p))) && security4Hits([...files]).length === 0;
}

/** Does this PR need a clearing review before it lands? */
export function reviewRequired(f: Pick<ReviewHoldFacts, 'pregateSecurity' | 'files' | 'postLand' | 'now'> & Partial<Pick<ReviewHoldFacts, 'head' | 'reviews' | 'repairPush' | 'guardedRepair'>>, policy: ReviewHoldPolicy): string | null {
  return securityReviewRequired(f, policy) ?? gateCodeNeed(f.files, policy) ?? reviewFirstNeed(f.files, policy) ?? guardedRepairNeed(f, policy) ?? repairPushNeed(f, policy)
    ?? (docsOnly(f.files, policy) ? null : absenceExpiredNeed(f.now ?? Date.now(), policy));
}

/** GUARDED-REPAIR (DIRECTOR 12-31): «a head repaired that way needs a new review». Earlier clears and waivers do not reach it (receipt-identity). Only a
 *  pull request with a guarded file is asked; a mark that cannot be read there needs the review too. */
export function guardedRepairNeed(f: Pick<ReviewHoldFacts, 'files'> & Partial<Pick<ReviewHoldFacts, 'guardedRepair'>>, policy: Pick<ReviewHoldPolicy, 'budgetSpentExcept'>): string | null {
  if (!f.guardedRepair || (f.files.length && !security4Hits([...f.files]).length && !f.files.some(file => policy.budgetSpentExcept?.some(x => x.test(file))))) return null;
  let mark: boolean | null = null;
  try { mark = f.guardedRepair(); } catch { /* unreadable */ }
  return mark === false ? null : `review (${mark ? 'the fleet repaired this guarded pull request' : 'whether the fleet repaired this guarded pull request could not be read'})`;
}

/** #47545 — the proof scene's mutation switches only, never set live: `nullCarriesOutsideWindow` = the r1c rule (an unreadable mark
 *  outside the absence window kept the ordinary carry) · `earlyAdmit` = the r1d rule (an own-clear-only head still took «review not
 *  required» when no rule asked a review). */
export const repairOwnClearMutation = { nullCarriesOutsideWindow: false, earlyAdmit: false };

/** #47545 r1c ⊕ r1d — must this head be cleared on itself (no clear / waiver carried from an earlier head)? A PR with a FAIL on another
 *  head whose head carries the auto-repair mark in its range (policy own_clear_only) — or whose mark cannot be read (head not fetched ·
 *  no merge-base · git error) — in ANY window: r1d found the r1c exception (unreadable outside the window = ordinary carry) fail-open —
 *  an unreadable auto-repair head of the same PR-own diff then landed on an earlier PASS without a review of its own. A PR with no FAIL
 *  on file is untouched. Returns the reason · null = no. */
export function repairOwnClearOnly(f: Partial<Pick<ReviewHoldFacts, 'head' | 'reviews' | 'repairPush' | 'now'>>, policy: Pick<ReviewHoldPolicy, 'absenceDelegation' | 'absenceRepairPush' | 'failVerdicts'>): string | null {
  const rule = policy.absenceRepairPush;
  if (!rule?.ownClearOnly) return null;
  if (!(f.reviews ?? []).some(r => r.head !== f.head && policy.failVerdicts.includes(r.verdict.toLowerCase()))) return null;
  let mark: boolean | null = null;
  try { mark = f.repairPush ? f.repairPush() : null; } catch { mark = null; }
  if (mark === true) return `only a clear of this head counts (${rule.trailer}: ${rule.value} in its range)`;
  if (mark === false) return null;
  if (repairOwnClearMutation.nullCarriesOutsideWindow && !(!!policy.absenceDelegation && absenceExpiredNeed(f.now ?? Date.now(), policy) === null)) return null;
  return `only a clear of this head counts (${rule.trailer} unreadable on a PR with a FAIL on file — fail closed)`;
}

/** TRAIN-MANAGER-REVIEW-FAIL-REPAIR-LEVER (#47545 · OP 12-17 decision): inside the absence window, a head the review-reject auto repair
 *  pushed onto a PR that already has a FAIL (on another head) needs a new clearing review — the delegation frees only a PR with no
 *  review yet, and an auto-pushed head may carry a red child gate. The mark is the head commit's trailer; unreadable = needs it.
 *  Outside the window every PR needs a review anyway (absenceExpiredNeed) · no FAIL on file = not a review-reject repair. */
export function repairPushNeed(f: Partial<Pick<ReviewHoldFacts, 'head' | 'reviews' | 'repairPush' | 'now'>>, policy: Pick<ReviewHoldPolicy, 'absenceDelegation' | 'absenceRepairPush' | 'failVerdicts'>): string | null {
  const rule = policy.absenceRepairPush;
  if (!rule || !policy.absenceDelegation || absenceExpiredNeed(f.now ?? Date.now(), policy) !== null) return null;
  const failedBefore = (f.reviews ?? []).some(r => r.head !== f.head && policy.failVerdicts.includes(r.verdict.toLowerCase()));
  if (!failedBefore) return null;
  let mark: boolean | null = null;
  try { mark = f.repairPush ? f.repairPush() : null; } catch { mark = null; }
  if (mark === false) return null;
  return mark === true
    ? `review (auto-repair push ${rule.trailer}: ${rule.value} on a PR with a FAIL on file — absence delegation ${policy.absenceDelegation.id} does not cover it)`
    : `review (auto-repair push mark ${rule.trailer} unreadable on a PR with a FAIL on file — fail closed)`;
}

/** REVIEW-FAIL-HISTORY-CORE-REREVIEW: the first changed file in one of the rule's core / security path sets — «set:path» · an EMPTY
 *  file list (files unreadable) counts as a hit (fail closed) · null = edge only (or no rule). Paths normalised like gateCodeNeed. */
export function failHistoryCoreHit(files: readonly string[], policy: Pick<ReviewHoldPolicy, 'failHistoryRereview' | 'gateCodePaths'>): string | null {
  const rule = policy.failHistoryRereview;
  if (!rule) return null;
  if (!files.length) return 'files unknown (fail closed)';
  const norm = (f: string) => f.replace(/\\/g, '/').replace(/^(\.\/)+/, '').replace(/^\/+/, '');
  const list = files.map(norm);
  for (const set of rule.pathSets) {
    const hit = set === 'security4' ? security4Hits([...list])[0]
      : set === 'gate_code' ? list.find(f => (policy.gateCodePaths ?? []).some(r => r.test(f)))
      : list.find(f => DEFAULT_CORE_PATHS.some(p => f.startsWith(p) || f.includes(p)));
    if (hit) return `${set}:${typeof hit === 'string' ? hit : String(hit)}`;
  }
  return null;
}

/** REVIEW-FAIL-HISTORY-CORE-REREVIEW (대표 12-18 12:5x 결정 B «리뷰 FAIL 이력 PR 의 새 head — 코어·보안 경로는 새 head 에 새 리뷰(clear)
 *  필수 · 나머지(엣지)는 스마트 영수증 승계 유지»): S: 12-16 #46741 (security-4 authz) landed with r1's 3 core musts open; and inside
 *  the absence window a fix head of a FAILed core PR with a changed own diff is «review not required» — the r1 FAIL does not carry to
 *  it, so nothing asks anyone to read the fix. A: a PR with a FAIL on another head whose files hit a core / security path set needs a
 *  review of the new head (any window) — a clear of its own PR-own diff (clear_scope own-diff: a main-merge-only head keeps it ·
 *  head: only THIS exact head) · edge-only = untouched.
 *  Returns the reason (starts with the code) · null = the rule does not bind. */
export function failHistoryRereviewNeed(f: Partial<Pick<ReviewHoldFacts, 'head' | 'reviews' | 'files'>>, policy: Pick<ReviewHoldPolicy, 'failHistoryRereview' | 'gateCodePaths' | 'failVerdicts'>): string | null {
  if (!policy.failHistoryRereview) return null;
  const failed = (f.reviews ?? []).filter(r => r.head !== f.head && policy.failVerdicts.includes(r.verdict.toLowerCase()));
  if (!failed.length) return null;
  const hit = failHistoryCoreHit(f.files ?? [], policy);
  if (!hit) return null;
  const r0 = failed.at(-1)!;
  return `${FAIL_HISTORY_REREVIEW_CODE}: review ${r0.verdict} by ${r0.reviewer} on ${r0.head.slice(0, 12)} · core/security path ${hit} — a new review of this head is required`;
}

/** GATE-CODE-REVIEW-IN-ABSENCE (#47446): the review need of a PR that touches the landing gate's own code — whatever the absence
 *  delegation says (it frees the wait of an ordinary unreviewed PR, never the gate that judges all of them) · null = no gate path.
 *  #47474 r1: paths are normalised (backslash → slash · leading «./» dropped · the policy regexes are case-insensitive) and an EMPTY
 *  file list (the PR's files unreadable — e.g. the prNow fallback) with the scope on file needs the review (fail closed). */
export function gateCodeNeed(files: readonly string[], policy: Pick<ReviewHoldPolicy, 'gateCodePaths'>): string | null {
  const paths = policy.gateCodePaths ?? [];
  if (!paths.length) return null;
  if (!files.length) return 'review (land gate code scope on file but the PR files are unknown — fail closed)';
  const norm = (f: string) => f.replace(/\\/g, '/').replace(/^(\.\/)+/, '').replace(/^\/+/, '');
  const hit = files.find(f => paths.some(r => r.test(norm(f))));
  return hit ? `review (land gate code ${norm(hit)} — the absence delegation does not cover the gate itself)` : null;
}

/** LAND-REVIEW-FIRST-PATHS: the first product file on a review-first path · an empty file list needs the review (fail closed). */
export function reviewFirstNeed(files: readonly string[], policy: Pick<ReviewHoldPolicy, 'reviewFirst'>): string | null {
  const r = policy.reviewFirst;
  if (!r) return null;
  if (!files.length) return 'review (review-first paths on file but the PR files are unknown, fail closed)';
  const hit = files.map(f => f.replace(/\\/g, '/').replace(/^(\.\/)+/, '').replace(/^\/+/, '')).find(f => !r.skip.some(x => x.test(f)) && r.paths.some(x => x.test(f)));
  return hit ? `review (review-first path ${hit})` : null;
}

/** KEY-CODE-READ-BEFORE-LANDING: the first file that waits for DIRECTOR's own reading · null = none. Unknown files wait for a review already. */
export function directorFirstHit(files: readonly string[], policy: Pick<ReviewHoldPolicy, 'directorFirst'>): string | null {
  return files.map(f => f.replace(/\\/g, '/').replace(/^(\.\/)+/, '').replace(/^\/+/, ''))
    .find(f => !isNonExecutablePath(f) && (policy.directorFirst ?? []).some(r => r.test(f))) ?? null;
}

/** DOCS-ONLY-EXEMPT: every changed file is a doc by the policy (prefix ∧ suffix) · an empty list is never docs-only (fail closed). */
export function docsOnly(files: readonly string[], policy: Pick<ReviewHoldPolicy, 'docsOnlyExempt'>): boolean {
  const d = policy.docsOnlyExempt;
  return !!d && files.length > 0 && files.every(f => d.prefixes.some(p => f.startsWith(p)) && d.suffixes.some(x => f.endsWith(x)));
}

/** OP-AUTO-WAIVER-EXPIRE ⊕ CROWN-ABSENCE-DELEGATION-1215: the need outside the absence delegation's window [granted_at, expires_at)
 *  — before granted_at (a renewed row does not reach back over the gap it left) or from expires_at on · null while it is in force or
 *  none is on file. The one window edge: src/land-guard/absence-delegation.ts (the direct-land waiver node) asks this function too. */
export function absenceExpiredNeed(nowMs: number, policy: Pick<ReviewHoldPolicy, 'absenceDelegation'>): string | null {
  const d = policy.absenceDelegation;
  if (!d) return null;
  if (nowMs < Date.parse(d.grantedAt)) return `review (absence delegation ${d.id} not in force before ${d.grantedAt} — every PR needs a clearing review)`;
  if (nowMs < Date.parse(d.expiresAt)) return null;
  return `review (absence delegation ${d.id} expired ${d.expiresAt} — every PR needs a clearing review)`;
}

function securityReviewRequired(f: Pick<ReviewHoldFacts, 'pregateSecurity' | 'files' | 'postLand'>, policy: ReviewHoldPolicy): string | null {
  // SECURITY-PRE-LAND-GATE-REMOVE (대표 12-07 21:5x · 12-13 08:0x): post-land, security never asks for anything before landing — not a
  // path contact, not a «no candidate scan», and not an unreadable receipt security block either (12-12: the unreadable check ran
  // BEFORE the post-land return, so a receipt without its security block still waited `review-required — re-run pregate`).
  if (f.postLand) return null;
  if (policy.security4PathContact) {
    const hit = security4Hits([...f.files]);
    if (hit.length) return `security-4 ${hit.slice(0, 3).join(', ')}`;
  }
  const s = f.pregateSecurity;
  if (s === 'unreadable') return 'pregate receipt security block unreadable (fail closed)';
  if (securityNotApplicable(f.files, policy)) return null;
  if (s && s.scanned === false) return 'Security review required because the receipt has no candidate scan';
  if (s && policy.requireStatuses.includes(s.status) && s.candidates >= policy.minCandidates) return `pregate security=${s.status} (${s.candidates} candidates)`;
  return null;
}

/** A clear verdict with explicit zero counts and an edge-only proof can clear without scene settlement. */
function proofAdvisory(r: ReviewRecord, policy: ReviewHoldPolicy): boolean {
  const verdict = r.verdict.toLowerCase();
  return r.settled !== true && r.must === 0 && r.security === 0
    && policy.clearVerdicts.includes(verdict) && !policy.failVerdicts.includes(verdict)
    && r.proof?.invalidFindings !== true && r.proof?.findings?.every(f => f.class === 'edge') === true;
}

/** REVIEW-UNKNOWN-COUNT-FAIL-CLOSED: how many readings these unknown-count FAILs are — a record folds `unknownReads` same-head readings
 *  (the index keeps one classified review per head) · one review read twice (its ledger row ⊕ its legacy projection: same head ·
 *  reviewer · verdict · must count · within legacy_pair_min minutes) is ONE reading. */
function unknownReadings(fails: readonly ReviewRecord[], pairMin: number | null): number {
  const seen: ReviewRecord[] = [];
  let n = 0;
  for (const r of fails) {
    const t = Date.parse(r.at);
    const twin = pairMin !== null && Number.isFinite(t) && seen.some(s => s.head === r.head && s.reviewer === r.reviewer && s.must === r.must
      && s.verdict.toLowerCase() === r.verdict.toLowerCase() && Math.abs(Date.parse(s.at) - t) <= pairMin * 60_000);
    seen.push(r);
    if (!twin) n += r.unknownReads ?? 1;
  }
  return n;
}

/** The admission decision (reviewAdmissionOf below) ⊕ LAND-GATE-WAIVER-NOT-REVIEW-WAIVER E1: when the head stays held on an open review
 *  must and the landing door left its gate stamp on it (a land attempt that passed the bundled preflight, then did not merge), the
 *  refusal names both — the gate waiver released only the preflight it names, never the review. */
export function reviewAdmission(f: ReviewHoldFacts, policy: ReviewHoldPolicy): ReviewAdmission {
  const a = reviewAdmissionOf(f, policy);
  if (a.admit || (!a.opCoreRefused && openReviewMust(a) === null)) return a;
  // OP-WAIVER-CORE-SCOPE: a refused OP core stamp names why (survives the 300 cut like the gate note)
  const opNote = a.opCoreRefused ? ` · op core waiver refused: ${a.opCoreRefused}` : '';
  let gate: string | null = null;
  if (f.gateWaiver) try { gate = f.gateWaiver(); } catch { gate = null; } // an unreadable stamp names nothing — the refusal stands as it is
  // the stamp's note always survives (the refusal itself is cut at 300 as before)
  if (!gate && !opNote) return a;
  return { ...a, why: `${a.why.slice(0, 300)}${gate ? ` · gate waiver ${gate} (bundled preflight only · not a review waiver)` : ''}${opNote}` };
}

/** REVIEW-BUDGET-STOPS-ONE-PR: why this PR waits for its review although its rounds are used up · null = it may pass to a post-check.
 *  Secrets, permissions, deletion (security-4 paths or a security-4 finding · an unknown count too), the gate code, and the policy's own
 *  paths (money, real input, what a customer's PC receives). An empty file list hits the gate-code rule, so unknown files wait. */
export function budgetSpentWait(files: readonly string[], last: Pick<ReviewRecord, 'security'>, policy: Pick<ReviewHoldPolicy, 'budgetSpentExcept' | 'gateCodePaths'>): string | null {
  if (!policy.budgetSpentExcept) return 'no budget_spent rule';
  if (last.security !== 0) return `security-4 findings ${last.security ?? 'unknown'}`;
  const hit = security4Hits([...files])[0] ?? gateCodeNeed(files, policy)
    ?? files.map(f => f.replace(/\\/g, '/').replace(/^(\.?\/)+/, '')).find(f => policy.budgetSpentExcept!.some(r => r.test(f)));
  return hit ? `protected ${typeof hit === 'string' ? hit : JSON.stringify(hit)}` : null;
}

/** Pure admission decision (order: held → waiver → FAIL → not required → clear → wait). LAND-SMART-RECEIPT-PATCHID: «this head»
 *  means every head with the same PR-own diff identity (`carries`) — a waiver, a FAIL and a clear all carry across a main merge,
 *  symmetrically; only a real own-diff change starts the head over. */
function reviewAdmissionOf(f: ReviewHoldFacts, policy: ReviewHoldPolicy): ReviewAdmission {
  const marked = markedHeld(f, policy);
  if (marked) return marked;
  if (f.landHold) return { admit: false, cls: 'held', why: `held (land hold: ${f.landHold})` };
  // KEY-CODE-READ-BEFORE-LANDING: before any waiver, clear or carried receipt — none of them is DIRECTOR's reading of this head
  const readFirst = directorFirstHit(f.files, policy);
  if (readFirst && f.directorRead?.() !== true) return { admit: false, cls: 'held', why: `held (DIRECTOR reads ${readFirst} before it lands: row REVIEW-${f.pr}-EDGE «@${f.head.slice(0, 12)} …»)` };
  // #47545 r1c: an auto-repair head (mark in its PR range) on a PR with a FAIL on file admits only on its own clear / waiver — a clear or
  // waiver of an earlier head never carries to it (a FAIL still does: it blocks)
  // REVIEW-FAIL-HISTORY-CORE-REREVIEW: a core / security PR with a FAIL on an earlier head — the need stands in any window (an earlier
  // own diff's clear never stands for a changed one · clear_scope head: nothing carries to this head at all — a FAIL still does: it
  // blocks) · an edge-only PR keeps the ordinary path.
  const failHist = failHistoryRereviewNeed(f, policy);
  const ownOnly = repairOwnClearOnly(f, policy) ?? (failHist && policy.failHistoryRereview?.clearScope === 'head' ? failHist : null);
  // #47545 r1e: and it is never «review not required» — every early admit below (`!need`: docs-only · post-land security · no absence row
  // on file · any rule that asks nothing) would otherwise admit it with no review of its own. With ownOnly the need always stands, so the
  // only admits left are a waiver signed on THIS head and a clear of THIS head (the carry is cut in ident above).
  const baseNeed = reviewRequired(f, policy) ?? (ownOnly && !repairOwnClearMutation.earlyAdmit ? `review (${ownOnly})` : null);
  // the reason code is always named when the rule binds (another need may have come first — e.g. gate code · files unknown)
  const need = failHist && !baseNeed?.includes(FAIL_HISTORY_REREVIEW_CODE)
    ? (baseNeed ? `review (${failHist}) · ${baseNeed}` : `review (${failHist})`) : baseNeed;
  const memo = new Map<string, IdentityMatch>();
  const ident = (kind: ReceiptKind, h: string): IdentityMatch => {
    if (h === f.head) return { same: true, via: 'same-head', patchId: '' };
    if (ownOnly && (kind === 'review-clear' || kind === 'waiver')) return { same: false, unmeasured: false, reason: `own clear only — ${ownOnly}` };
    const k = `${kind}\0${h}`;
    if (!memo.has(k)) { let m: IdentityMatch; try { m = f.carries(kind, h); } catch (e) { m = { same: false, unmeasured: true, reason: String(e).slice(0, 80) }; } memo.set(k, m); }
    return memo.get(k)!;
  };
  const carriedOf = (kind: ReceiptKind, h: string): CarriedReceipt | undefined => {
    if (h === f.head) return undefined;
    const m = ident(kind, h);
    return m.same ? { kind, fromHead: h, patchId: m.patchId, via: m.via } : undefined;
  };
  const on = (h: string) => (h === f.head ? 'this head' : `${h.slice(0, 12)} (same PR-own diff)`);
  // A FAIL on this head (or an equal-identity head) blocks it whether or not the receipt asked for a review.
  const verdict = (r: ReviewRecord) => r.verdict.toLowerCase();
  // REVIEW-FAIL-SECURITY-ONLY: a FAIL with a counted 0 security-4 findings is a non-blocking FAIL — it clears like a WARN.
  // SECURITY-REVIEW-POST-LAND-ALIGN: post-land, a counted security-4 finding is a post-land security FU too (an unknown count still blocks).
  // SECURITY-PRE-LAND-GATE-REMOVE: an UNKNOWN count is a post-land security FU too (12-12: an omitted count still blocked — a
  // security wait before landing in all but name); only a counted 0 is «non-security».
  const postLandSecurityFail = (r: ReviewRecord) => f.postLand === true && r.security !== 0;
  // REVIEW-FAIL-AUTO-CLASSIFY-DELEGATE (SEG2 R6 · 12-13: 381/381 FAILs carry the core/edge proof, so `r.proof === undefined` made this
  // line dead and an edge-only FAIL blocked): a classified FAIL with a counted 0 security-4 findings is non-blocking when no core finding
  // is open (edge only · core all fixed) — a FAIL with an open core finding still blocks (the waiver tick triages it) · an invalid or
  // empty classification fails closed.
  const noOpenCore = (p: ReviewProof | undefined, allowEmpty: boolean) => !!p && p.invalidFindings !== true
    && (allowEmpty ? Array.isArray(p.findings) : !!p.findings?.length) && (p.findings ?? []).every(x => x.class !== 'core' || x.fixed === true);
  const edgeOnly = (r: ReviewRecord) => noOpenCore(r.proof, false);
  // REVIEW-UNKNOWN-COUNT-FAIL-CLOSED (OP 12-14 20시대 ②): a FAIL whose finding count is unknown is never non-blocking — before this an
  // unclassified FAIL with no security count passed post-land as a «security FU» (`r.security !== 0` above is true for undefined).
  const unknown = (r: ReviewRecord) => reviewCountUnknown(r, policy);
  const nonSecurityFail = (r: ReviewRecord) => !unknown(r) && ((r.proof === undefined || edgeOnly(r)) && policy.failBlocksSecurityOnly && policy.failVerdicts.includes(verdict(r))
    && (r.security === 0 || postLandSecurityFail(r)))
    // SECURITY-PRE-LAND-GATE-REMOVE: a classified review whose only open core is its security findings (the writer stores them as core ·
    // `postLandProof` takes them out) hands the security part to the post-land window — a non-security open core still blocks.
    || (!unknown(r) && !!r.proof && postLandSecurityFail(r) && (r.settled === true || noOpenCore(r.postLandProof, true)));
  // SEC4-REVIEW-PATH-ONLY: a classified PASS/WARN with 0 security-4 findings clears when the policy says so (core proof → FU) ·
  // post-land the security count never holds it (SECURITY-PRE-LAND-GATE-REMOVE).
  const proofClear = (r: ReviewRecord) => proofAdvisory(r, policy)
    || (!!r.proof && !policy.proofBlocksClearVerdict && policy.clearVerdicts.includes(verdict(r)) && (r.security === 0 || f.postLand === true));
  // REVIEW-UNKNOWN-COUNT-FAIL-CLOSED (#46381 r1 core): an unknown finding count beats a settled / clear proof — a coreClear proof with an
  // empty or edge-only list on a FAIL whose findings never parsed (or whose must is missing) is not a cleared review.
  const isFail = (r: ReviewRecord) => !!r.demotedCore || (r.proof ? unknown(r) || (r.settled !== true && !proofClear(r) && !nonSecurityFail(r)) : policy.failVerdicts.includes(verdict(r)) && !nonSecurityFail(r));
  const mine = f.reviews.filter(r => r.head === f.head || ident(isFail(r) ? 'review-fail' : 'review-clear', r.head).same);
  // REVIEW-UNKNOWN-COUNT-FAIL-CLOSED: with a re-read allowed (unknown_count_reread ≥ 1), an unknown-count FAIL answered by a LATER reading
  // of a known count on the same PR-own diff is superseded by it (that reading is the re-read · an unreadable time never supersedes).
  const reread = policy.unknownCountReread ?? 0;
  const atMs = (r: ReviewRecord) => Date.parse(r.at);
  const superseded = (r: ReviewRecord) => reread > 0 && unknown(r) && Number.isFinite(atMs(r))
    // A re-read can supply a count, but cannot close an explicit core finding on unchanged code.
    && mine.some(x => x !== r && !unknown(x) && Number.isFinite(atMs(x)) && atMs(x) > atMs(r)
      && (x.head !== r.head || !r.proof || !openCore(r.proof).length));
  // REVIEW-DELTA-PR-OWN-DIFF FU (OP 12-15 · #46280): the newest verdict of one PR-own diff identity stands across its heads — a FAIL
  // measured on ANOTHER head is overruled by a later clear review of a head other than that FAIL's own (the train readback's rule ·
  // reviewSettledOn). fail_blocks_head still binds a FAIL on its own head (no reviewer shopping on one head); a main merge alone makes
  // no new verdict, so it never lifts a FAIL. An unreadable time never overrules.
  const clearRow = (r: ReviewRecord) => r.proof ? !unknown(r) && (r.settled === true || proofClear(r) || nonSecurityFail(r))
    : policy.clearVerdicts.includes(verdict(r)) || nonSecurityFail(r);
  const overruled = (r: ReviewRecord) => r.head !== f.head && Number.isFinite(atMs(r))
    && mine.some(x => x.head !== r.head && !isFail(x) && clearRow(x) && Number.isFinite(atMs(x)) && atMs(x) > atMs(r));
  const fails = mine.filter(r => isFail(r) && !superseded(r) && !overruled(r));
  const newestFailMs = fails.length ? Math.max(...fails.map(r => Date.parse(r.at)).filter(Number.isFinite)) : -Infinity;
  // A delegated waiver answers only the FAILs strictly before it: a FAIL reviewed after it — or at the very same millisecond, where
  // the order is unknowable — blocks again (a new security finding is never covered by an older auto-waiver · ties void).
  const delegated = (w: ReviewWaiver) => !!policy.delegatedActorPrefix && w.by.toUpperCase().startsWith(policy.delegatedActorPrefix);
  const unreadableFailAt = fails.some(r => !Number.isFinite(Date.parse(r.at)));
  // LAND-GATE-WAIVER-NOT-REVIEW-WAIVER C2 (0.4.17 P0 · 12-16): a CROWN / OP signature answers the FAILs it adjudicated and no other —
  // each blocking FAIL is answered when the row names it (`answers` · reviewFailKey = PR · head · content: the same review on that head,
  // whatever its time — unreadable, re-saved after the signature, or a scoped copy) or when its time is readable and strictly before
  // the signature. A FAIL that is
  // neither (a different review after it · at the same millisecond · at an unreadable time the row does not name) holds the head until
  // a new signature (which names it) or a clearing review. No blocking FAIL = the row admits as before (a wait for a first review).
  // The landing door's gate stamp (review-results/opwaiver-*) is never a row here (kit/review-loop/land-gate-waiver.ts).
  const answered = (w: ReviewWaiver, r: ReviewRecord) => (w.answers?.includes(reviewFailKey(f.pr, r)) ?? false)
    || (Number.isFinite(atMs(r)) && Number.isFinite(Date.parse(w.at)) && atMs(r) < Date.parse(w.at));
  // Waiver: this head first, then the newest non-ruling waiver of an equal-identity head (a head-pinned ruling never carries).
  const waivers = f.waivers.filter(w => {
    if (w.pr !== f.pr || !isWaiverActor(w.by, policy, w.at)) return false;
    const rm = rulingMatch(w, f.pr, f.head, policy);
    if (rm.isTestDelete) return false;
    if (rm.isRuling && !rm.matches) return false;
    return delegated(w) ? (!unreadableFailAt && Date.parse(w.at) > newestFailMs) : fails.every(r => answered(w, r));
  });
  // REVIEW-WAIVER-FRESH-HEAD: a head-exact signature (Telegram YES) carries only to a head of the same PR-own diff, and only when the
  // policy says so (waiver.head_exact_same_diff) — never across an own-diff change.
  const ruling = waivers.find(w => rulingMatch(w, f.pr, f.head, policy).matches);
  const waiver = ruling ?? waivers.find(w => w.head.toLowerCase() === f.head.toLowerCase())
    ?? [...waivers].reverse().find(w => !rulingMatch(w, f.pr, f.head, policy).isRuling && (!policy.headExactVia.includes(w.via ?? '') || policy.headExactSameDiff === true) && ident('waiver', w.head).same);
  if (waiver) return { admit: true, via: 'waiver', why: `${need ?? 'review'} · waived by ${waiver.by} on ${on(waiver.head)}: ${waiver.reason}`.slice(0, 240), ...(ruling ? { ruled: true as const } : {}), ...(carriedOf('waiver', waiver.head) ? { carried: carriedOf('waiver', waiver.head)! } : {}) };
  // OP-WAIVER-CORE-SCOPE (CEO 12-19 15:4x · 16:0x «사후로만 커버 · 슈퍼 웨이버»): an OP stamp on this PR-own diff that disposes every must
  // (evidence / FU cell) admits the FAIL head, core or security alike — the cover is post-land (FU cell ⊕ daily audit) · op-core-waiver.ts.
  let opCoreRefused: string | undefined;
  if (policy.opCoreScope && f.opCoreWaiver && (fails.length || !mine.length)) {
    const carries = (h: string) => ident('waiver', h).same;
    let stamp: unknown = null;
    try { stamp = f.opCoreWaiver(carries); } catch { stamp = null; }
    if (stamp) {
      const j = judgeOpCoreWaiver(stamp, { carries, pr: f.pr, head: f.head, policy: policy.opCoreScope,
        fails: fails.map(r => opCoreFailOf(r, policy)) });
      if (j.ok) {
        const stampHead = j.row.stampHead ?? f.head;
        return { admit: true, via: 'waiver', opCoreWaiver: j.row, carried: carriedOf('waiver', stampHead),
          why: `OP core waiver on ${on(stampHead)} (${dispositionSummary(j.row.dispositions)}${j.row.security ? ' · security → post-land FU' : ''}) · ${j.row.approvedBy} · ${need ?? 'review'}`.slice(0, 240) };
      }
      opCoreRefused = j.why;
    }
  }
  const latest = mine.at(-1);
  if (fails.length && (policy.failBlocksHead || (latest && isFail(latest)))) {
    const f0 = fails.find(r => r.demotedCore) ?? fails.at(-1)!;
    const c = carriedOf('review-fail', f0.head);
    // REVIEW-UNKNOWN-COUNT-FAIL-CLOSED (OP 12-14 20시대 ② «같은 head 재판독 1회(사람 허용 없이 자동) → 그래도 모르면 위임 판정 목록»): when
    // every blocking FAIL is an unknown-count one, readings ≤ unknown_count_reread → review-required (the review loop reads the head
    // again) · more → review-fail (the delegation tick judges it). A counted blocking FAIL beside them is the review-fail below.
    if (f0.demotedCore) return { admit: false, cls: 'review-fail', ...(opCoreRefused ? { opCoreRefused } : {}), why: f0.demotedCore.slice(0, 240), ...(c ? { carried: c } : {}) };
    if (fails.every(unknown)) {
      const reads = unknownReadings(fails, policy.legacyPairMin);
      const why = reads <= reread
        ? `review ${f0.verdict} by ${f0.reviewer} on ${on(f0.head)} — finding count unknown (parse failure / truncated) — re-read this head once (no person) · unknown readings ${reads}/${reread}`
        : `review ${f0.verdict} by ${f0.reviewer} on ${on(f0.head)} — finding count still unknown after ${reads} reading(s) (re-read ${reread}) — delegation judgement list (or a CROWN/OP waiver)`;
      return { admit: false, cls: reads <= reread ? 'review-required' : 'review-fail', ...(reads <= reread ? { uncountedFail: true as const } : {}), ...(opCoreRefused ? { opCoreRefused } : {}), why: `${why}${need ? ` · ${need}` : ''}`.slice(0, 240), ...(c ? { carried: c } : {}) };
    }
    // REVIEW-SAME-HEAD-SCOPED-NO-OVERWRITE C2: the refusal names the open must and the review that raised it (the FAIL with an open core
    // when there is one — a later scoped FAIL beside it does not hide the r1 core).
    const coreOpen = (r: ReviewRecord) => (r.proof?.findings ?? []).filter(x => x.class === 'core' && x.fixed !== true).map(x => x.text);
    const raiser = [...fails].reverse().find(r => coreOpen(r).length > 0) ?? f0;
    const open = coreOpen(raiser);
    const named = open.length ? ` · open core ${open.length}: «${open[0]!.replace(/\s+/g, ' ').slice(0, 56)}» (${raiser.reviewer} ${raiser.at.slice(0, 16)}${raiser.scope ? ` · ${raiser.scope}` : ''})`
      : raiser.must ? ` · must ${raiser.must} (${raiser.reviewer} ${raiser.at.slice(0, 16)})` : '';
    return { admit: false, cls: 'review-fail', why: `review ${raiser.verdict} by ${raiser.reviewer} on ${on(raiser.head)} — blocks until a new PR-own diff clears (or a CROWN/OP waiver)${named}${need ? ` · ${need}` : ''}`.slice(0, 300), ...(c ? { carried: c } : {}), ...(opCoreRefused ? { opCoreRefused } : {}) };
  }
  // LAND-SINGLE-RESPECTS-HOLDS (OP 12-15 23:1x · #46701 22:25 KST): a head that claims to fix an open core finding enters only after a
  // delta verdict — when this head (and every head of its PR-own diff) has no stored verdict yet while the PR's newest verdict on
  // another head is a FAIL with an open core finding, the head waits for its delta review (review-required · the review loop reads it
  // once), also while the absence delegation would admit an unreviewed PR. A later clear on any head closes that FAIL; a CROWN/OP
  // waiver above still releases it.
  if (!mine.length) {
    const others = f.reviews.filter(r => Number.isFinite(atMs(r))).sort((a, b) => atMs(a) - atMs(b));
    const last = others.at(-1);
    // open core = a classified core finding not fixed · an unclassified / unreadable FAIL is unconfirmed → it needs the delta verdict too
    const openCore = (r: ReviewRecord) => !!r.demotedCore || !r.proof || r.proof.invalidFindings === true || unknown(r) || !!r.proof.findings?.some(x => x.class === 'core' && x.fixed !== true);
    // REVIEW-FAIL-NEW-HEAD: `isFail` leaves out a FAIL with 0 security findings and no classes, so #50404 landed on a new head with four open
    // core findings (12-22 18:22). The security-only FAILs that the post-land window owns stay out.
    // Without classes, only a FAIL whose every must is a security finding is theirs; one other must is unconfirmed core.
    const onlySecurity = (r: ReviewRecord) => postLandSecurityFail(r) && r.must !== undefined && r.must <= (r.security ?? 0);
    const postLandOwns = (r: ReviewRecord) => r.settled === true || (nonSecurityFail(r) && (!!r.proof || onlySecurity(r)));
    if (last && (isFail(last) || (policy.failVerdicts.includes(verdict(last)) && !postLandOwns(last))) && openCore(last)) {
      const stop = f.budgetStop?.() ?? null;
      const wait = stop ? budgetSpentWait(f.files, last, policy) : null;
      if (stop && !wait) return { admit: true, via: 'post-check', why: `review rounds used up (${stop.rounds}) · review ${last.verdict} on ${last.head.slice(0, 12)} answered by a new head · checked after landing` };
      // A closed-r1 cap refusal cannot be sent back to the review door: route the unresolved FAIL to delegation.
      if (stop?.why === 'r1-core-closed') return { admit: false, cls: 'review-fail', openCore: true, why: `${FAIL_HISTORY_REREVIEW_CODE}: review cap refused this head · ${wait} — unresolved FAIL requires delegation judgement`.slice(0, 240) };
      if (stop) return { admit: false, cls: 'review-required', openCore: true, why: `${FAIL_HISTORY_REREVIEW_CODE}: review rounds used up (${stop.rounds}) · ${wait} — a new review of this head is required`.slice(0, 240) };
      return { admit: false, cls: 'review-required', ...(opCoreRefused ? { opCoreRefused } : {}), openCore: true, why: `${FAIL_HISTORY_REREVIEW_CODE}: core fix awaiting delta verdict — review ${last.verdict} by ${last.reviewer} on ${last.head.slice(0, 12)} left core open · this head has no verdict yet (the absence delegation does not admit it)`.slice(0, 240) };
    }
  }
  const clears = mine.filter(r => r.proof ? !unknown(r) && (r.settled === true || proofClear(r) || nonSecurityFail(r)) : policy.clearVerdicts.includes(verdict(r)) || nonSecurityFail(r));
  const clear = [...clears].reverse().find(r => r.head === f.head) ?? clears.at(-1);
  if (!need) {
    // When post-land advisory skips path contact (`!need`), a cleared non-security FAIL already on file still needs
    // `nonBlockingFailure: true` so land-graph `decide()` honors `fail_blocks_security_only` instead of refusing mustFix.
    if (clear && nonSecurityFail(clear)) {
      const c = carriedOf('review-clear', clear.head);
      const fu = postLandSecurityFail(clear)
        ? ` (security-4 findings ${clear.security ?? '?'} · post-land · must ${clear.must ?? '?'} → security FU)`
        : ` (security-4 findings 0 · non-blocking · must ${clear.must ?? '?'} → FU on the review ledger)`;
      return {
        admit: true,
        via: 'not-required',
        why: `review not required · review ${clear.verdict}${fu} by ${clear.reviewer}`.slice(0, 240),
        ...(c ? { carried: c } : {}),
        nonBlockingFailure: true,
      };
    }
    return { admit: true, via: 'not-required', why: 'review not required' };
  }
  // An unreadable receipt security block is not cleared by a review either: re-run pregate (or a CROWN/OP waiver above).
  // SECURITY-PRE-LAND-GATE-REMOVE: post-land the security block is information — a general review need (e.g. the expired absence
  // delegation) is cleared by a review, never by «re-run pregate» for a missing security block.
  if (f.pregateSecurity === 'unreadable' && !f.postLand) return { admit: false, cls: 'review-required', why: `${need} — re-run pregate on this head` };
  // A closed-r1 cap refusal pins the review door's decision to this exact head. Only a
  // strictly newest, counted PASS may carry; unreadable ordering or repair marks fail closed.
  if (!clear && failHist && !mine.length && f.budgetStop?.()?.why === 'r1-core-closed' && f.repairPush?.() === false) {
    const ordered = [...f.reviews].sort((a, b) => atMs(a) - atMs(b));
    const last = ordered.at(-1), previous = ordered.at(-2);
    if (ordered.every(r => Number.isFinite(atMs(r))) && last && (!previous || atMs(last) > atMs(previous)) &&
        verdict(last) === 'pass' && last.security === 0 && last.must === 0 && !isFail(last) && clearRow(last)) {
      return { admit: true, via: 'clear', why: `review cap refused this head · last PASS on ${last.head.slice(0, 12)} carried from ${last.reviewer}` };
    }
  }
  if (clear) {
    const c = carriedOf('review-clear', clear.head);
    const nonBlockingFailure = nonSecurityFail(clear);
    const fu = !nonBlockingFailure ? '' : postLandSecurityFail(clear)
      ? ` (security-4 findings ${clear.security ?? '?'} · post-land · must ${clear.must ?? '?'} → security FU)`
      : ` (security-4 findings 0 · non-blocking · must ${clear.must ?? '?'} → FU on the review ledger)`;
    const evidence = nonBlockingFailure ? { nonBlockingFailure: true as const } : {};
    return c
      ? { admit: true, via: 'carried', why: `${need} · review ${clear.verdict}${fu} by ${clear.reviewer} on ${clear.head.slice(0, 12)} carried (PR-own diff unchanged · ${c.via})`.slice(0, 240), carried: c, ...evidence }
      : { admit: true, via: 'clear', why: `${need} · review ${clear.verdict}${fu} by ${clear.reviewer} on this head`.slice(0, 240), ...evidence };
  }
  return { admit: false, cls: 'review-required', ...(opCoreRefused ? { opCoreRefused } : {}), why: `${need} · no clearing review on this PR-own diff — \`elanous self review ${f.pr}\`` };
}

// ── live readers ───────────────────────────────────────────────────────────────────────────────────────────────────────────

type Accept = (r: { respondedModel?: unknown; model?: unknown }) => boolean;

function legacyReviewAt(row: Record<string, unknown>, fd: number): string {
  for (const value of [row.at, row.reviewedAt]) {
    if (typeof value === 'string' && Number.isFinite(Date.parse(value))) return value;
    if (typeof value === 'number') {
      const date = new Date(value);
      if (Number.isFinite(date.getTime())) return date.toISOString();
    }
  }
  // Use metadata from the same open file so a replacement cannot lend its time to this verdict.
  try { return fstatSync(fd).mtime.toISOString(); } catch { return ''; }
}

/** Review rows of the review ledger (`<configRoot>/stage-ledger/review.jsonl`) ⊕ legacy `<configRoot>/review-results/pr-N-*.json`,
 *  by PR — every completed result, oldest first. Cached on the files' size ⊕ mtime. */
/** Pure: the ledger row (security counted) that is the same review as a legacy projection of `head` (same verdict · written within
 *  `pairMin` minutes — land-review-hold.yaml legacy_pair_min · same reviewer model · same must count) · undefined when none pairs, more than one
 *  review could be the pair (ambiguous), the pair did not count its findings, or pairing is off. */
export function ledgerPairOf(ledgerRows: readonly ReviewRecord[], head: string, verdict: string, at: string, pairMin: number | null,
  reviewer?: string, must?: number): ReviewRecord | undefined {
  const t = Date.parse(at);
  if (pairMin === null || !Number.isFinite(t)) return undefined;
  const near = ledgerRows.filter(r => r.head === head && r.verdict.toLowerCase() === verdict.toLowerCase()
    && (reviewer === undefined || r.reviewer === reviewer)
    // the finding list is the review's fingerprint: the projection and its ledger row carry the same must count (both known)
    && must !== undefined && r.must === must
    && Number.isFinite(Date.parse(r.at)) && Math.abs(Date.parse(r.at) - t) <= pairMin * 60_000);
  // exactly one candidate, and it counted its findings · two or more reviews in the window = ambiguous → unknown (fail closed)
  return near.length === 1 && near[0]!.security !== undefined ? near[0] : undefined;
}

export function createReviewIndex(configRoot: string, accept: Accept,
  pairMin: () => number | null = () => { try { return loadReviewHoldPolicy().legacyPairMin; } catch { return null; } },
  failVerdicts: () => readonly string[] = () => { try { return loadReviewHoldPolicy().failVerdicts; } catch { return []; } }, now: () => number = Date.now) {
  // REVIEW-UNKNOWN-COUNT-FAIL-CLOSED: mark a FAIL whose finding count is unknown (reviewCountUnknown · the admission's one judgement).
  const markUnknown = <R extends ReviewRecord>(r: R, unreadable: boolean, fv: readonly string[]): R =>
    reviewCountUnknown({ ...r, ...(unreadable ? { unknownCount: true as const } : {}) }, { failVerdicts: fv }) ? { ...r, unknownCount: true as const } : r;
  const ledger = join(configRoot, 'stage-ledger', 'review.jsonl');
  const legacyDir = join(configRoot, 'review-results');
  // LAND-DECIDE-REVIEWS-NEW-ROWS (12-23: the ledger is 10 MB and gets a row every 2 s; each row made the next read parse all of it, 0.65 s
  // — 490 s of one decide tick): a longer ledger is read from where the last read ended. Another file, a shorter one, or one whose first or
  // last read bytes differ is read from the start; so is one last read whole over FULL_READ_MS ago, because `accept` follows a policy.
  interface Read { readonly ino: number; readonly full: number; readonly fv: string; key: string; end: number; edges: string; readonly byPr: Map<number, ReviewRecord[]>;
    readonly rows: Map<number, Array<{ at: string; m: Record<string, unknown> }>>; readonly firstOf: Map<string, { at: string; m: Record<string, unknown> }> }
  const FULL_READ_MS = 600_000, EDGE = 256;
  let cache: Read | null = null;
  const build = (): Map<number, ReviewRecord[]> => {
    if (!existsSync(ledger)) { cache = null; return new Map(); }
    const fd = openSync(ledger, 'r');
    try { return read(fd); } finally { closeSync(fd); }
  };
  const read = (fd: number): Map<number, ReviewRecord[]> => {
    const s = fstatSync(fd), key = `${s.size}:${s.mtimeMs}`;
    const fv = failVerdicts(), current = !!cache && cache.ino === s.ino && cache.fv === fv.join() && now() - cache.full < FULL_READ_MS;
    if (current && cache!.key === key) return cache!.byPr;
    const bytes = (from: number, to: number): Buffer => { const b = Buffer.alloc(Math.max(0, to - from)); let n = 0; while (n < b.length) { const got = readSync(fd, b, n, b.length - n, from + n); if (!got) break; n += got; } return b.subarray(0, n); };
    const edgesAt = (end: number): string => Buffer.concat([bytes(0, Math.min(EDGE, end)), bytes(Math.max(0, end - EDGE), end)]).toString('latin1');
    // REVIEW-RESULT-FIRST-AT: one review id = one review. REVIEW-LOOP writes the same id's result again on a later tick (12-13: the
    // graph agent at 16:01:17 · REVIEW-LOOP at 16:10:33). Read as a NEW fail, that re-record voided every delegated waiver signed in
    // between (`Date.parse(w.at) > newestFailMs` · 36 waivers in 24h · #45750 #46039 #44433). Pass 1 settles each review id: its newest
    // row's content at its FIRST result time, in first-seen order (a row without an id is its own review). Pass 2 reads those reviews in
    // that order exactly as before — so a newer classified review still supersedes an older one on the head, whatever re-records follow.
    const goesOn = current && s.size >= cache!.end && edgesAt(cache!.end) === cache!.edges;
    const c: Read = goesOn ? cache! : { ino: s.ino, full: now(), fv: fv.join(), key: '', end: 0, edges: '', byPr: new Map(), rows: new Map(), firstOf: new Map() };
    const more = bytes(c.end, s.size), touched = new Set<number>();
    // A last line without its newline is still being written: the next read starts at it again.
    const whole = more.lastIndexOf(10) + 1;
    for (const line of more.toString('utf8', 0, whole).split('\n')) {
      if (!line.trim()) continue;
      let row: Record<string, unknown>;
      try { row = JSON.parse(line) as Record<string, unknown>; } catch { continue; }
      if (row.phase !== 'result' || !isObj(row.meta)) continue;
      const m = row.meta;
      if (m.reviewed !== true || m.failed === true || typeof m.verdict !== 'string' || typeof m.pr !== 'number' || typeof m.head !== 'string') continue;
      if (!accept({ respondedModel: m.model, model: m.reviewer })) continue;
      touched.add(m.pr);
      const id = typeof row.id === 'string' && row.id ? `${m.pr}\u0000${row.id}` : null;
      const seen = id ? c.firstOf.get(id) : undefined;
      if (seen) { seen.m = m; continue; }
      const r = { at: String(row.at ?? ''), m };
      const of = c.rows.get(m.pr); if (of) of.push(r); else c.rows.set(m.pr, [r]);
      if (id) c.firstOf.set(id, r);
    }
    for (const pr of touched) {
      const list: ReviewRecord[] = [];
      for (const { at, m } of c.rows.get(pr)!) {
        const head = m.head as string;
        // Same rule as readLandReview: a FAIL the triage cleared (no security finding · no mustFix · disposition clear) reads WARN.
        const must = Array.isArray(m.must) ? m.must.length : 0;
        const sec = Array.isArray(m.securityFindings) ? m.securityFindings.length : 0;
        const verdict = m.disposition === 'clear' && !must && !sec ? 'warn' : m.verdict as string;
        const proof = readReviewProof(m);
        let replaced: ReviewRecord | undefined;
        if (proof.findings) {
          const previous = list.findIndex(r => r.head === head && r.proof && !r.demotedCore);
          if (previous >= 0) replaced = list.splice(previous, 1)[0];
        }
        const postLandProof = postLandProofOf(proof, m.securityFindings);
        const rec = markUnknown({ head, verdict, demotedCore: demotedCore(m, head, 'stage-ledger/review.jsonl'), reviewer: String(m.reviewer ?? m.model ?? '?'), at,
          ...(Array.isArray(m.securityFindings) ? { security: sec } : {}), ...(!proof.findings || Array.isArray(m.must) ? { must } : {}), ...(proof.findings ? { proof } : {}),
          ...(postLandProof ? { postLandProof } : {}) } as ReviewRecord, findingsUnreadable(m), fv);
        // REVIEW-UNKNOWN-COUNT-FAIL-CLOSED: a classified review replaces the older one of its head — an unknown-count reading replacing an
        // unknown-count reading keeps the count of readings (the admission's «re-read once, then the delegation list»).
        const reads = rec.unknownCount && replaced?.unknownCount ? (replaced.unknownReads ?? 1) + 1 : 1;
        list.push(reads > 1 ? { ...rec, unknownReads: reads } : rec);
      }
      c.byPr.set(pr, list);
    }
    c.end += whole; c.edges = edgesAt(c.end); c.key = key;
    cache = c;
    return c.byPr;
  };
  // Legacy file names by PR (the dir holds tens of thousands of files — listed once per dir mtime, never per PR).
  let legacy: { mtimeMs: number; core: Map<number, string[]>; byPr: Map<number, string[]> } | null = null;
  const legacyNames = (pr: number): string[] => {
    try {
      const m = statSync(legacyDir).mtimeMs;
      if (!legacy || legacy.mtimeMs !== m) {
        const byPr = new Map<number, string[]>();
        const core = new Map<number, string[]>();
        for (const name of readdirSync(legacyDir)) {
          const stamp = /^opwaiver-core-(\d+)-([0-9a-f]{12})\.json$/.exec(name);
          if (stamp) {
            const n = Number(stamp[1]);
            core.set(n, [...(core.get(n) ?? []), stamp[2]!]);
            continue;
          }
          // REVIEW-SAME-HEAD-SCOPED-NO-OVERWRITE: a scoped review file of the PR is read beside its head files (only its FAIL counts).
          // REVIEW-SAME-HEAD-FULL-NO-LOWER C2: so is every route file of the PR (the router's copy · only its FAIL counts).
          const hit = /^pr-(\d+)-[0-9a-f]+\.json$/.exec(name);
          const scoped = hit ? null : parseScopedReviewFile(name);
          const routed = hit || scoped ? null : parseRouteReviewFile(name);
          if (!hit && !scoped && !routed) continue;
          const n = hit ? Number(hit[1]) : scoped ? scoped.pr : routed!.pr;
          const list = byPr.get(n);
          if (list) list.push(name);
          else byPr.set(n, [name]);
        }
        legacy = { mtimeMs: m, byPr, core };
      }
      return legacy.byPr.get(pr) ?? [];
    } catch { legacy = null; return []; }
  };
  type CachedLegacyFile = {
    readonly key: string;
    readonly parsed: {
      readonly demotedCore?: string;
      readonly headCommit: string;
      readonly verdict: string;
      readonly reviewer: string;
      readonly respondedModel: unknown;
      readonly model: unknown;
      readonly at: string;
      readonly must?: number;
      readonly ownSecurity: number | undefined;
      readonly securityFindingsUndefined: boolean;
      readonly proof: ReviewProof;
      readonly postLandProof?: ReviewProof;
      readonly findingsUnreadable: boolean;
      readonly scope?: string;
    } | null;
  };
  const legacyFileCache = new Map<string, CachedLegacyFile>();
  const index = (pr: number): ReviewRecord[] => {
    const ledgerRows = build().get(pr) ?? [];
    const rows = [...ledgerRows];
    const fv = failVerdicts();
    // Legacy projection files (one per head · may carry a review the ledger does not).
    const order = (name: string) => (name.startsWith('scoped-') ? 1 : parseRouteReviewFile(name) ? 2 : 0);
    try {
      // the head's own files first, scoped and route files beside them after (the order never changes which records stand)
      for (const name of [...legacyNames(pr)].sort((a, b) => order(a) - order(b))) {
        try {
          const filePath = join(legacyDir, name);
          const st = statSync(filePath);
          const key = `${st.size}:${st.mtimeMs}`;
          const cached = legacyFileCache.get(name);
          const entry: CachedLegacyFile = cached && cached.key === key ? cached : (() => {
            const fd = openSync(filePath, 'r');
            try {
              const j: unknown = JSON.parse(readFileSync(fd, 'utf8'));
              const next: CachedLegacyFile = !isObj(j) || j.reviewed !== true || j.invalid === true || typeof j.verdict !== 'string' || typeof j.headCommit !== 'string'
                ? { key, parsed: null }
                : {
                    key,
                    parsed: {
                      headCommit: j.headCommit,
                      verdict: j.verdict,
                      demotedCore: demotedCore(j, j.headCommit, name),
                      reviewer: String(j.model ?? '?'),
                      respondedModel: j.respondedModel,
                      model: j.model,
                      at: legacyReviewAt(j, fd),
                      ...(Array.isArray(j.mustFix) ? { must: j.mustFix.length } : {}),
                      ownSecurity: legacyReviewSecurityCount(j),
                      securityFindingsUndefined: j.securityFindings === undefined,
                      proof: readReviewProof(j),
                      postLandProof: postLandProofOf(readReviewProof(j), j.securityFindings),
                      findingsUnreadable: findingsUnreadable(j),
                      // REVIEW-LEDGER-WRITE-GAP-FU ①: a verdict saved without its ledger row (stageLedgerGap) reads like a scoped file —
                      // its clear never clears the head (fail closed) · its FAIL still counts.
                      ...(typeof j.stageLedgerGap === 'string' && j.stageLedgerGap.trim() ? { scope: 'stage-ledger-gap' }
                        : parseScopedReviewFile(name) ? { scope: typeof j.reviewScope === 'string' && j.reviewScope ? j.reviewScope : parseScopedReviewFile(name)!.kind }
                        : parseRouteReviewFile(name) ? { scope: `route-${parseRouteReviewFile(name)!.route}` } : {}),
                    },
                  };
              legacyFileCache.set(name, next);
              return next;
            } finally { closeSync(fd); }
          })();
          const parsed = entry.parsed;
          if (!parsed) continue;
          if (!accept({ respondedModel: parsed.respondedModel, model: parsed.model })) continue;
          // REVIEW-SAME-HEAD-SCOPED-NO-OVERWRITE: a scoped review never clears its head (a clear is skipped) · its FAIL is one more FAIL of the
          // head (the strictest verdict holds), read on its own — never folded into the head's classified review.
          // REVIEW-SAME-HEAD-FULL-NO-LOWER C2 (12-16 #46780: a route file FAIL with M3 open hid behind a later head-file warn): a route file
          // (the router's copy · scope `route-<route>`) is read the same way — its FAIL is one more FAIL of its head (a same-head re-review
          // never lowers it · a new head's delta clear moves past it) · a route clear is never a clear record.
          if (parsed.scope !== undefined) {
            if (!parsed.demotedCore && !fv.includes(parsed.verdict.toLowerCase())) continue;
            rows.unshift(markUnknown({ ...(parsed.proof.findings ? { proof: parsed.proof } : {}), head: parsed.headCommit, verdict: parsed.verdict, reviewer: parsed.reviewer, ...(parsed.demotedCore ? { demotedCore: parsed.demotedCore } : {}),
              at: parsed.at, scope: parsed.scope, ...(parsed.ownSecurity !== undefined ? { security: parsed.ownSecurity } : {}), ...(parsed.must !== undefined ? { must: parsed.must } : {}),
              ...(parsed.postLandProof ? { postLandProof: parsed.postLandProof } : {}) } as ReviewRecord, parsed.findingsUnreadable, fv));
            continue;
          }
          // Only deduplicate an open head-file FAIL if the ledger still holds every open core.
          const open = fv.includes(parsed.verdict.toLowerCase()) ? openCore(parsed.proof) : [];
          if (!parsed.demotedCore && ledgerRows.some(r => {
            if (r.head !== parsed.headCommit || !r.proof) return false;
            if (!open.length) return true;
            const held = openCore(r.proof);
            return fv.includes(r.verdict.toLowerCase()) && open.every(f => held.some(other => other.text === f.text));
          })) continue;
          // A standalone legacy file retains the writer's empty-list convention. With ledger evidence
          // for this head, an omitted count needs an unambiguous pair before it can clear a FAIL.
          const security = parsed.securityFindingsUndefined && parsed.ownSecurity === 0 && ledgerRows.some(r => r.head === parsed.headCommit)
            ? ledgerPairOf(ledgerRows, parsed.headCommit, parsed.verdict, parsed.at, pairMin(), parsed.reviewer, parsed.must)?.security
            : parsed.ownSecurity;
          rows.unshift(markUnknown({ ...(parsed.proof.findings ? { proof: parsed.proof } : {}), head: parsed.headCommit, demotedCore: parsed.demotedCore, verdict: parsed.verdict, reviewer: parsed.reviewer, at: parsed.at,
            ...(security !== undefined ? { security } : {}), ...(parsed.must !== undefined ? { must: parsed.must } : {}),
            ...(parsed.postLandProof ? { postLandProof: parsed.postLandProof } : {}) } as ReviewRecord, parsed.findingsUnreadable, fv));
        } catch { continue; }
      }
    } catch { /* no legacy dir */ }
    // SECURITY-PRE-LAND-GATE-REMOVE: post-land, the security count never holds a classified review's core proof open — only its core
    // findings do (the security part is the post-land window's FU).
    const postLand = securityPostLandNow();
    return rows.map(r => r.proof ? { ...r,
      settled: postLand ? coreProofSettled(r.postLandProof ?? r.proof, [], reviewScenePass(pr, r.head))
        : coreProofSettled(r.proof, r.security === 0 ? [] : [r.security], reviewScenePass(pr, r.head)),
    } : r);
  };
  // Share the directory scan, but re-read contents so in-place stamp edits invalidate admission.
  return Object.assign(index, { coreStamps(pr: number) {
    legacyNames(pr);
    return (legacy?.core.get(pr) ?? []).map(h => {
      const stamp = readOpCoreWaiver(configRoot, pr, h);
      return isObj(stamp) && typeof stamp.headCommit === 'string' && stamp.headCommit.startsWith(h) ? stamp : {};
    });
  } });
}

/** SECURITY-PRE-LAND-GATE-REMOVE: a classified proof with its security findings taken out (the review writer stores them as `core`) —
 *  the same split for the review ledger row and the legacy review file. */
export function postLandProofOf(proof: ReviewProof, securityFindings: unknown): ReviewProof | undefined {
  if (!proof.findings) return undefined;
  const texts = new Set((Array.isArray(securityFindings) ? securityFindings : []).flatMap((f: unknown) =>
    typeof f === 'string' ? [f] : isObj(f) && typeof f.text === 'string' ? [f.text] : []));
  return { ...proof, findings: proof.findings.filter(f => !texts.has(f.text)), securityClear: true };
}

/** SECURITY-PRE-LAND-GATE-REMOVE: the one switch, read where no admission fact carries it (a reader fault = the standing post-land rule). */
function securityPostLandNow(): boolean {
  try { return liveSecurityReviewState(new Date()).advisory; } catch { return true; }
}

/** Waiver rows of one PR from `<stateRoot>/<policy.waiver.ledger>`. */
// LAND-DECIDE-HOLD-CHANGED-COST (12-09 21:3x 실측: review-waivers.jsonl 169 KB re-read and re-parsed for every PR, twice per decide —
// the review-hold fingerprint ⊕ the admission — 8.8 ms of a PR's fixed cost): one parse per file version (size ⊕ mtime), indexed by PR.
// A new waiver row changes the size, so the next read sees it (same rows, same order as the full read).
const waiverIndex = new Map<string, { key: string; byPr: Map<number, ReviewWaiver[]> }>();
export function readReviewWaivers(stateRoot: string, policy: ReviewHoldPolicy, pr: number): ReviewWaiver[] {
  const p = join(stateRoot, policy.waiverLedger);
  let key: string;
  try { const st = statSync(p); key = `${st.size}:${st.mtimeMs}`; } catch { return []; }
  const hit = waiverIndex.get(p);
  if (hit && hit.key === key) return [...(hit.byPr.get(pr) ?? [])];
  const byPr = new Map<number, ReviewWaiver[]>();
  for (const l of readFileSync(p, 'utf8').split('\n')) {
    try {
      const j = JSON.parse(l) as Record<string, unknown>;
      if (typeof j.pr !== 'number' || typeof j.head !== 'string' || typeof j.by !== 'string') continue;
      const w: ReviewWaiver = { pr: j.pr, head: j.head, by: j.by, reason: String(j.reason ?? ''), at: String(j.at ?? ''), ...(typeof j.via === 'string' ? { via: j.via } : {}), ...(typeof j.ref === 'string' ? { ref: j.ref } : {}),
        ...(j.reasonSource === 'ai' || j.reasonSource === 'custom' || j.reasonSource === 'template' ? { reasonSource: j.reasonSource } : {}),
        ...(typeof j.aiDraft === 'string' ? { aiDraft: j.aiDraft } : {}),
        ...(isObj(j.evidence) ? { evidence: j.evidence } : {}),
        ...(Array.isArray(j.answers) ? { answers: j.answers.filter((x): x is string => typeof x === 'string') } : {}) };
      const l2 = byPr.get(j.pr); if (l2) l2.push(w); else byPr.set(j.pr, [w]);
    } catch { /* a torn line is skipped, as before */ }
  }
  waiverIndex.set(p, { key, byPr });
  return [...(byPr.get(pr) ?? [])];
}

/** Append one waiver row (CROWN / OP only — the policy's actors). Full 40-hex head required: a waiver is for exactly one head. */
export function writeReviewWaiver(stateRoot: string, policy: ReviewHoldPolicy, w: Omit<ReviewWaiver, 'at'>, now = new Date()): ReviewWaiver {
  if (!isWaiverActor(w.by, policy, now.toISOString())) throw new Error(`review waiver: ${w.by} is not a waiver actor (${policy.waiverActors.join(', ')})`);
  if (!/^[0-9a-f]{40}$/.test(w.head)) throw new Error('review waiver: --head must be the full 40-hex head sha');
  if (!w.reason.trim()) throw new Error('review waiver: --reason required');
  const rm = rulingMatch(w, w.pr, w.head, policy);
  if (rm.isRuling && !rm.matches) throw new Error('review waiver: ruling requires DIRECTOR/CROWN, the matching PR and @<the first 12 characters of this head>');
  const row: ReviewWaiver = { ...w, by: w.by.toUpperCase(), at: now.toISOString() };
  const p = join(stateRoot, policy.waiverLedger);
  mkdirSync(dirname(p), { recursive: true });
  appendFileSync(p, JSON.stringify(row) + '\n');
  return row;
}

function parsePregateSecurity(s: unknown): PregateSecurity {
  if (!isObj(s) || typeof s.status !== 'string' || !s.status.trim() || !Array.isArray(s.candidates)) return 'unreadable';
  return { status: s.status, candidates: s.candidates.length, ...(s.scanned === false ? { scanned: false as const } : {}) };
}

export function readPregateSecurity(receiptDir: string): PregateSecurity {
  try {
    return parsePregateSecurity(JSON.parse(readFileSync(join(receiptDir, 'receipt.json'), 'utf8')).security);
  } catch { return 'unreadable'; }
}

/** The repair reason of a verified receipt that lacks its security block (blocking only · post-land it is information). */
export const SECURITY_BLOCK_MISSING = 'Original receipt lacks security information';
/** SECURITY-PRE-LAND-GATE-REMOVE: a verified receipt that carries no security block, read post-land (information only · no ask). */
export const NO_SECURITY_BLOCK = { status: 'NOT_RECORDED', candidates: 0 } as const satisfies Exclude<PregateSecurity, 'unreadable'>;
type ReceiptSecurityRecovered = { kind: 'refetched'; security: Exclude<PregateSecurity, 'unreadable'> };
type ReceiptSecurityRepair = { kind: 'repair'; why: string };
type ReceiptSecurityVerification =
  | { kind: 'local'; head: string; security: Exclude<PregateSecurity, 'unreadable'> }
  | (ReceiptSecurityRecovered & { head: string; raw: string })
  | ReceiptSecurityRepair;

export type FetchReceiptSource = (host: string, path: string) => string | null;

function receiptJson(raw: string | null): unknown {
  try { return raw === null ? undefined : JSON.parse(raw); } catch { return undefined; }
}

/** Verify the receipt against the retained run digest. If the local receipt is
 * readable, its other fields must agree with the source because they may already
 * have been used to check focused results. */
export function verifyReceiptSecurity(dir: string, pr: number, fetch?: FetchReceiptSource, opts: { securityOptional?: boolean } = {}): ReceiptSecurityVerification {
  // SECURITY-PRE-LAND-GATE-REMOVE: post-land, the receipt's security block is information — a verified receipt without one is a
  // verified receipt (its digest ⊕ head ⊕ run still bind: that is the test proof, not a security gate).
  const noSecurity = (head: string): ReceiptSecurityVerification => opts.securityOptional
    ? { kind: 'local', head, security: NO_SECURITY_BLOCK }
    : { kind: 'repair', why: SECURITY_BLOCK_MISSING };
  try {
    let localRaw: string | null = null;
    try { localRaw = readFileSync(join(dir, 'receipt.json'), 'utf8'); } catch { /* recover from the source */ }
    const decoded = receiptJson(localRaw);
    if (isObj(decoded) && typeof decoded.pr === 'number' && decoded.pr !== pr) {
      return { kind: 'repair', why: 'Receipt belongs to a different pull request' };
    }
    // These are the fields receipt selection needs to have used the local proof.
    const local = isObj(decoded) && decoded.pr === pr && typeof decoded.head === 'string' ? decoded : null;
    const summary = receiptJson(readFileSync(join(dir, 'SUMMARY.json'), 'utf8'));
    if (!isObj(summary) || typeof summary.head !== 'string' || !/^[a-f0-9]{40}$/.test(summary.head) || typeof summary.status !== 'string' ||
        typeof summary.host !== 'string' || typeof summary.receipt !== 'string' ||
        typeof summary.receiptSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(summary.receiptSha256) ||
        (summary.pr !== undefined && summary.pr !== pr) ||
        (local && (local.head !== summary.head || local.host !== summary.host || local.status !== summary.status))) {
      return { kind: 'repair', why: 'Receipt source could not be verified' };
    }
    const hash = summary.receiptSha256;
    const matchesDigest = (bytes: string | null): bytes is string =>
      bytes !== null && createHash('sha256').update(bytes).digest('hex') === hash;
    if (local && matchesDigest(localRaw)) {
      const security = parsePregateSecurity(local.security);
      if (security !== 'unreadable') return { kind: 'local', head: summary.head, security };
      return noSecurity(summary.head);
    }

    let raw: string | null = null;
    try { raw = readFileSync(join(dir, 'runs', hash, 'receipt.json'), 'utf8'); } catch { /* try the source host */ }
    if (!matchesDigest(raw)) raw = fetch?.(summary.host, summary.receipt) ?? null;
    if (!matchesDigest(raw)) return { kind: 'repair', why: 'Original receipt unavailable or its checksum changed' };
    const source = receiptJson(raw);
    if (!isObj(source) || source.pr !== pr || source.head !== summary.head ||
        source.host !== summary.host || source.status !== summary.status) {
      return { kind: 'repair', why: 'Original receipt identity could not be verified' };
    }
    const { security, ...sourceRun } = source;
    const recovered = parsePregateSecurity(security);
    if (local) {
      const { security: _localSecurity, ...localRun } = local;
      if (!isDeepStrictEqual(localRun, sourceRun)) return { kind: 'repair', why: 'Original receipt belongs to a different run' };
    }
    if (recovered === 'unreadable') {
      // The digest-verified source stays the receipt the land reads (its raw is kept) — only the security block is information.
      return opts.securityOptional ? { kind: 'refetched', head: summary.head, security: NO_SECURITY_BLOCK, raw } : noSecurity(summary.head);
    }
    return { kind: 'refetched', head: summary.head, security: recovered, raw };
  } catch { return { kind: 'repair', why: 'Receipt or its source record is unreadable' }; }
}

// RECEIPT-REPAIR-PARK (12-06 · land ledger: `receipt.security-repair` ~26/h for 12-05 23Z → the same 15 PRs · same heads · same
// why «Receipt source could not be verified»). The gate-desk light pregate wrote SUMMARY.json without the receipt digest before
// #42911 (12-06 09:29 KST); those receipt dirs can never verify, the desk's re-gate for that pr ⊕ head is spent (dedupe), and the
// tick re-verified · re-requested the rehome · wrote a row for each of them every tick, forever (tick budget spent 5/h).
// A: after `receipt_security_repair.park_after_identical` identical repairs of one (PR · head · why · receipt source) the head
//    is parked: one admission line «Parked …», no verification, no rehome, no ledger row — until the head or the receipt source
//    (a new or rewritten same-head receipt dir) changes. The land graph writes ONE `receipt.security-parked` row ⊕ one line to the
//    PR author / landing owner.
// 세 얼굴: 관측 = land ledger `receipt.security-parked` ⊕ decision why «Parked …» · 판단 근거 = land-review-hold.yaml ⊕ the park
//          book (land-graph/security-repair-park.json) · 수복과 인계 = a new head or a fresh same-head pregate (gate desk) unparks.
export const SECURITY_REPAIR_PARKED = 'Parked';
export function isParkedRepairWhy(why: string | undefined): boolean { return !!why && why.startsWith(`${SECURITY_REPAIR_PARKED} after `); }

export interface RepairParkEntry {
  readonly head: string; readonly why: string; readonly source: string; readonly attempts: number; readonly parkedAt?: string;
}
/** One entry per PR (the latest head it was judged on) · a file-backed book in live, a Map in tests. */
export interface RepairParkStore {
  get(pr: number): RepairParkEntry | null;
  /** true = the book now holds `e` (confirmed write) · false = the write failed (the caller must not act as if it parked). */
  set(pr: number, e: RepairParkEntry | null): boolean;
}

/** Pure: is this head parked for this receipt source? */
export function repairParked(e: RepairParkEntry | null, head: string, source: string): boolean {
  return !!e?.parkedAt && e.head === head && e.source === source;
}

/** Pure: the book entry after one more repair · `parkedNow` = this repair reached the threshold. */
export function nextRepairPark(prev: RepairParkEntry | null, r: { head: string; why: string; source: string }, after: number, nowIso: string):
  { entry: RepairParkEntry; parkedNow: boolean } {
  const same = !!prev && prev.head === r.head && prev.why === r.why && prev.source === r.source;
  const attempts = same ? prev!.attempts + 1 : 1;
  if (same && prev!.parkedAt) return { entry: prev!, parkedNow: false };
  const park = after > 0 && attempts >= after;
  return { entry: { head: r.head, why: r.why, source: r.source, attempts, ...(park ? { parkedAt: nowIso } : {}) }, parkedNow: park };
}

/** The admission line of a parked head (the decide/rehome/tick readers key on its prefix · isParkedRepairWhy). */
export function parkedRepairWhy(e: RepairParkEntry): string {
  return `${SECURITY_REPAIR_PARKED} after ${e.attempts} identical failures: ${e.why}. Re-run the checks for this commit (a new receipt unparks it) or push a new head.`;
}

/** Live book: one JSON file `{ "<pr>": entry }` under the land state root (best effort — an unwritable book never parks). */
export function fileRepairParkStore(file: string): RepairParkStore {
  let cache: { mtime: number; book: Record<string, RepairParkEntry> } | null = null;
  const load = (): Record<string, RepairParkEntry> => {
    let mtime = -1;
    try { mtime = statSync(file).mtimeMs; } catch { return (cache = { mtime: -1, book: {} }).book; }
    if (cache && cache.mtime === mtime) return cache.book;
    try { const j = JSON.parse(readFileSync(file, 'utf8')) as unknown; cache = { mtime, book: isObj(j) ? j as Record<string, RepairParkEntry> : {} }; }
    catch { cache = { mtime, book: {} }; }
    return cache.book;
  };
  return {
    get: pr => load()[String(pr)] ?? null,
    set(pr, e) {
      const book = { ...load() };
      if (e) book[String(pr)] = e; else if (book[String(pr)]) delete book[String(pr)]; else return true;
      try {
        mkdirSync(dirname(file), { recursive: true });
        const tmp = `${file}.${process.pid}.tmp`;
        writeFileSync(tmp, JSON.stringify(book));
        renameSync(tmp, file);
        cache = { mtime: statSync(file).mtimeMs, book };
        return true;
      } catch { return false; /* unwritable book: the caller keeps retrying (never parks without a record) */ }
    },
  };
}

/** The receipt source of one head: every same-head receipt dir with its receipt / summary mtimes (a re-gate or a rewrite changes it). */
export function receiptSourceFp(dirs: readonly string[]): string {
  const mt = (f: string) => { try { return Math.trunc(statSync(f).mtimeMs); } catch { return 0; } };
  return [...new Set(dirs)].sort().map(d => `${d.split('/').pop()}:${mt(join(d, 'receipt.json'))}:${mt(join(d, 'SUMMARY.json'))}`).join(',');
}

/** A short fingerprint of everything the admission reads besides the receipt (incremental decide cache key). */
export function reviewHoldFingerprint(f: Pick<ReviewHoldFacts, 'title' | 'labels' | 'reviews' | 'waivers' | 'now'> & { readonly files?: readonly string[] }, policy: ReviewHoldPolicy): string {
  // OP-AUTO-WAIVER-EXPIRE: a cached «review not required» decision must not outlive the absence delegation's expiry ·
  // CROWN-ABSENCE-DELEGATION-1215: nor a cached «review-required» survive a renewed row (its id is part of the key).
  const absence = policy.absenceDelegation ? [policy.absenceDelegation.id, absenceExpiredNeed(f.now ?? Date.now(), policy) !== null] : [];
  // GATE-CODE-REVIEW-IN-ABSENCE (#47474 r1): a cached decision flips when the gate-code need of the PR's files does.
  const gate = f.files ? [gateCodeNeed(f.files, policy) !== null, reviewFirstNeed(f.files, policy) !== null, failHistoryCoreHit(f.files, policy) !== null] : [];
  return `rh:${JSON.stringify([heldMark(f, policy), ...absence, ...gate,
    f.reviews.map(r => [r.head, r.verdict, r.at, r.security ?? null, r.settled ?? null, ...(r.demotedCore ? [r.demotedCore] : []),
      ...(r.proof ? [proofAdvisory(r, policy)] : []), ...(r.unknownCount ? [`unknown:${r.unknownReads ?? 1}`] : [])]),
    f.waivers.map(w => [w.head, w.by, w.via, w.at])])}`;
}

/** The live gate both writers share (land graph tick · land train intake/review): ledgers read through cached indexes. */
export interface LiveReviewHold {
  /** `alt` = the other same-head receipt dirs (a sibling whose source verifies stands for the security block · RECEIPT-REPAIR-PARK). */
  admission(pr: { readonly number: number; readonly head: string; readonly title: string; readonly labels?: readonly string[]; readonly files: readonly string[] },
    receiptDir: string | null, landHold: string | null, alt?: readonly string[]): ReviewAdmission;
  /** Does this head wait only for its second reading: an earlier head's FAIL left core open and this head has no verdict yet? The same
   *  decision as `admission`, asked without its writes (no receipt, no post-check request). A held PR answers no. */
  awaitsSecondReading(pr: Parameters<LiveReviewHold['admission']>[0], landHold: string | null): boolean;
  fp(pr: { readonly head?: string; readonly files?: readonly string[]; readonly number: number; readonly title: string; readonly labels?: readonly string[] }): string;
}
export function createLiveReviewHold(o: {
  readonly winRepo?: string;
  readonly winPatchId?: (head: string) => string | null;
  readonly windowsPolicy?: typeof winPolicy;
  readonly stateRoot: string; readonly configRoot: string; readonly accept: Accept;
  readonly carries: (kind: ReceiptKind, oldHead: string, head: string, pr: number) => IdentityMatch; readonly policy?: () => ReviewHoldPolicy;
  readonly fetchReceiptSource?: FetchReceiptSource;
  readonly verifiedSmartMergeCarry?: (pr: number, oldHead: string, head: string) => boolean;
  /** #47545: the auto-repair push mark of a head (its commit's trailer · repairPushMarkOf) · true · false · null = unreadable. */
  readonly repairPushMark?: (head: string, policy: ReviewHoldPolicy) => boolean | null;
  /** GUARDED-REPAIR: the same question for the fleet's repair of a guarded pull request. */
  readonly guardedRepairMark?: (head: string) => boolean | null;
  readonly onReceiptSecurity?: (pr: number, head: string, result: ReceiptSecurityRecovered | ReceiptSecurityRepair) => void;
  /** RECEIPT-REPAIR-PARK: the park book (absent = never park) ⊕ the parked sink (called once when a head is parked). */
  readonly repairPark?: RepairParkStore;
  readonly onRepairParked?: (pr: number, head: string, e: RepairParkEntry) => void;
  /** The park book refused a write: the head is NOT parked (it keeps being re-judged) · observation sink. */
  readonly onRepairParkWriteFailed?: (pr: number, head: string, e: RepairParkEntry | null) => void;
  readonly nowIso?: () => string;
  /** `receipt.carried` sink (called on every admission resting on an older head's receipt · dedupe in the sink). */
  readonly onCarried?: (pr: number, head: string, c: CarriedReceipt) => void;
  /** REVIEW-BUDGET-STOPS-ONE-PR: put this head on the post-check list (idempotent · throws when it could not) · absent = no such pass. */
  readonly onPostCheck?: (pr: number, head: string) => void;
  /** KEY-CODE-READ-BEFORE-LANDING: DIRECTOR's reading of one head (train/director-read.ts readByDirector) · absent = never read. */
  readonly directorRead?: (pr: number, head: string) => boolean;
  /** Is the security-review policy post-land this tick? (absent = graphs/policies/security-review.yaml, live) */
  readonly postLand?: () => boolean;
}): LiveReviewHold {
  const reviews = createReviewIndex(o.configRoot, o.accept), weaker = new Map<string, string | null>();
  let windows: ReturnType<typeof winStore> | undefined;
  let lastPolicy: ReturnType<typeof winPolicy> | undefined;
  function windowsGate() {
    const policy = (o.windowsPolicy ?? winPolicy)();
    if (!windows || policy !== lastPolicy) {
      windows = winStore(o.stateRoot, o.winPatchId ?? (() => null), policy, o.winRepo);
      lastPolicy = policy;
    }
    return windows;
  }
  const pol = o.policy ?? (() => loadReviewHoldPolicy());
  const factsOf = (pr: Parameters<LiveReviewHold['admission']>[0], landHold: string | null, policy: ReviewHoldPolicy, postLand: boolean, pregateSecurity: PregateSecurity): ReviewHoldFacts => ({
    pr: pr.number, head: pr.head, title: pr.title, labels: pr.labels ?? [], files: pr.files, landHold,
    // No receipt named = unreadable (fail closed): the land graph waits on the receipt before it reads this anyway.
    pregateSecurity,
    postLand,
    reviews: reviews(pr.number), waivers: readReviewWaivers(o.stateRoot, policy, pr.number),
    gateWaiver: () => { const n = landGateWaiverFile(pr.number, pr.head); return existsSync(join(o.configRoot, 'review-results', n)) ? n : null; },
    ...(o.onPostCheck ? { budgetStop: () => readBudgetStop(o.configRoot, pr.number, pr.head) } : {}),
    opCoreWaiver: carries => selectOpCoreStamp(reviews.coreStamps(pr.number), carries),
    carries: (kind, old) => o.carries(kind, old, pr.head, pr.number),
    ...(o.repairPushMark ? { repairPush: () => o.repairPushMark!(pr.head, policy) } : {}),
    ...(o.guardedRepairMark ? { guardedRepair: () => o.guardedRepairMark!(pr.head) } : {}),
    ...(o.directorRead ? { directorRead: () => o.directorRead!(pr.number, pr.head) } : {}),
    ...(o.nowIso ? { now: Date.parse(o.nowIso()) } : {}),
  });
  const postLandNow = () => (o.postLand ?? (() => liveSecurityReviewState(new Date()).advisory))();
  return {
    awaitsSecondReading(pr, landHold) {
      const policy = pol();
      const a = reviewAdmission(factsOf(pr, landHold, policy, postLandNow(), 'unreadable'), policy);
      return !a.admit && a.cls === 'review-required' && a.openCore === true;
    },
    admission(pr, receiptDir, landHold, alt = []) {
      try { collectMachines(o.stateRoot, pr, windowsGate().applies(pr.files)); }
      catch (error) { console.error('Machine bundle intake failed', error); }
      const policy = pol();
      const postLand = postLandNow();
      // LESS-TESTS-MEANS-FEWER-CHECKS: a file of the product beside them let a PR drop its checks unseen (12-24: none of three such PRs was read here).
      const proofs = pr.files.filter(isProofPath);
      if (proofs.length) {
        let reason: string | null = 'test diff unreadable';
        // One reading per head: every pass of both lines asks this of every PR. What could not be read is read again.
        const read = weaker.get(pr.head);
        try { if (read !== undefined) reason = read; else if (o.winRepo) reason = weakerTestsDiff(gitAt(o.winRepo, { timeoutMs: 30_000 }), pr.head, loadReceiptIdentityPolicy().mainRef, proofs); }
        catch { reason = 'test diff unreadable'; }
        if (reason !== 'test diff unreadable') weaker.set(pr.head, reason);
        if (reason) {
          const ruled = readReviewWaivers(o.stateRoot, policy, pr.number).some(w =>
            w.pr === pr.number && w.head.toLowerCase() === pr.head.toLowerCase() &&
            rulingMatch(w, pr.number, pr.head, policy).isTestDelete && rulingMatch(w, pr.number, pr.head, policy).matches);
          if (!ruled) return { admit: false, cls: 'review-required', why: `LAND-WEAKER-TESTS-WAIT: ${reason} — awaiting named exact-head ruling` };
        }
      }
      const asked = (pregateSecurity: PregateSecurity, more: Partial<ReviewHoldFacts> = {}): ReviewAdmission =>
        reviewAdmission({ ...factsOf(pr, landHold, policy, postLand, pregateSecurity), ...more }, policy);
      // FAIL-NEVER-HIDDEN-BY-RECEIPT (12-28): a receipt whose security record cannot be read answered `receipt-security-repair` before the reviews were
      // asked, and the fast lane boards every answer but `held` and `review-fail`: a core FAIL on file rode. The FAIL is the answer; the repair
      // of the receipt is named beside it. Without an open FAIL the answer is the repair, as before. (Whether DIRECTOR has read the code does
      // not change what the review said, so that hold does not stand in front of the FAIL here.)
      const repairOr = (why: string): ReviewAdmission => {
        const f = asked('unreadable', { directorRead: () => true });
        if (f.admit || (openReviewMust(f) === null && !f.uncountedFail)) return { admit: false, cls: 'receipt-security-repair', why };
        if (f.carried) try { o.onCarried?.(pr.number, pr.head, f.carried); } catch (e) { console.error('Carried review observation failed', e); }
        return { ...f, why: `${f.why} · receipt: ${why}` };
      };
      let security: PregateSecurity = 'unreadable';
      if (receiptDir) {
        const parkAfter = policy.securityRepairParkAfter ?? 0;
        const book = parkAfter > 0 ? o.repairPark : undefined;
        const source = book ? receiptSourceFp([receiptDir, ...alt]) : '';
        const parked = book ? book.get(pr.number) : null;
        // SECURITY-PRE-LAND-GATE-REMOVE: a head parked only for a missing security block (a blocking-era park) is re-verified post-land.
        if (book && parked && repairParked(parked, pr.head, source) && !(postLand && parked.why === SECURITY_BLOCK_MISSING)) {
          const mark = heldMark(pr, policy);
          if (mark || landHold) return { admit: false, cls: 'held', why: `Held (${mark ?? landHold})` };
          return repairOr(parkedRepairWhy(parked));
        }
        const verifyOne = (dir: string): ReceiptSecurityVerification => {
          const verified = verifyReceiptSecurity(dir, pr.number, o.fetchReceiptSource, { securityOptional: postLand });
          return verified.kind !== 'repair' && verified.head !== pr.head &&
            !o.verifiedSmartMergeCarry?.(pr.number, verified.head, pr.head) &&
            !o.carries('pregate-green', verified.head, pr.head, pr.number).same
            ? { kind: 'repair', why: 'Receipt does not match this commit or a verified earlier commit' }
            : verified;
        };
        let verification = verifyOne(receiptDir);
        // RECEIPT-REPAIR-PARK: the chosen receipt (preferred for its local focused raw) may be an unverifiable desk receipt while a
        // same-head sibling's source verifies — the sibling's security block stands for this head (the same commit's scan).
        if (verification.kind === 'repair') {
          for (const d of alt) {
            if (d === receiptDir) continue;
            const v = verifyOne(d);
            if (v.kind !== 'repair') { verification = v; break; }
          }
        }
        if (verification.kind === 'refetched') {
          o.onReceiptSecurity?.(pr.number, pr.head, { kind: 'refetched', security: verification.security });
        }
        if (verification.kind === 'repair') {
          o.onReceiptSecurity?.(pr.number, pr.head, verification);
          let why = `${verification.why}. Restore the original receipt or re-run the checks for this commit.`;
          if (book) {
            const next = nextRepairPark(parked, { head: pr.head, why: verification.why, source }, parkAfter, (o.nowIso ?? (() => new Date().toISOString()))());
            let wrote = false;
            try { wrote = book.set(pr.number, next.entry) === true; } catch { wrote = false; }
            if (!wrote) { try { o.onRepairParkWriteFailed?.(pr.number, pr.head, next.entry); } catch { /* observation only */ } }
            // Park only on a confirmed write: an unrecorded park would stop the tick's re-judge/rehome with no book to unpark from.
            if (next.parkedNow && wrote) {
              try { o.onRepairParked?.(pr.number, pr.head, next.entry); } catch { /* observation only */ }
              why = parkedRepairWhy(next.entry);
            }
          }
          const mark = heldMark(pr, policy);
          if (mark || landHold) return { admit: false, cls: 'held', why: `Held (${mark ?? landHold})` };
          return repairOr(why);
        }
        if (book && parked) book.set(pr.number, null);
        security = verification.security;
      }
      const a = asked(security);
      if (a.carried) try { o.onCarried?.(pr.number, pr.head, a.carried); } catch { /* observation only */ }
      if (a.admit && a.via === 'post-check') {
        try { o.onPostCheck!(pr.number, pr.head); }
        catch (e) { return { admit: false, cls: 'review-required', openCore: true, why: `post-check list write failed, retried next tick: ${String(e).slice(0, 80)}` }; }
      }
      // OP-WAIVER-CORE-SCOPE: the post-land cover — one audit row (COS daily list) ⊕ a post-land security FU row for a security waiver
      // #48239 r1: no admission without its cover — a failed write refuses this tick (the next tick writes and admits)
      if (a.admit && a.opCoreWaiver && policy.opCoreScope) {
        try { recordOpCoreWaiver(o.stateRoot, policy.opCoreScope, a.opCoreWaiver, o.nowIso ? new Date(o.nowIso()) : new Date()); }
        catch (e) { return { admit: false, cls: 'review-fail', opCoreRefused: `post-land cover write failed: ${String(e).slice(0, 80)}`, why: `OP core waiver on this head — post-land cover (audit / security FU) write failed, retried next tick: ${String(e).slice(0, 80)}`.slice(0, 300) }; }
      }
      return a;
    },
    fp(pr) {
      const policy = pol();
      // OP-WAIVER-CORE-SCOPE (#48239 r1): a cached decision flips when this head's OP stamp or the op_core_scope policy changes
      const scopeKey = policy.opCoreScope ? `${policy.opCoreScope.approvedByMarker}|${policy.opCoreScope.auditLedger}` : 'off';
      const stamps = reviews.coreStamps(pr.number);
      const op = stamps.length ? `op:${createHash('sha256').update(JSON.stringify(stamps)).digest('hex').slice(0, 16)}:${scopeKey}/` : policy.opCoreScope ? '' : 'op:off/';
      const stop = o.onPostCheck && pr.head ? readBudgetStop(o.configRoot, pr.number, pr.head) : null;
      const read = pr.head && pr.files && directorFirstHit(pr.files, policy) ? `read:${o.directorRead?.(pr.number, pr.head) === true}/` : '';
      return op + read + (stop ? `budget:${stop.head}/` : '') + reviewHoldFingerprint({ title: pr.title, labels: pr.labels ?? [], reviews: reviews(pr.number), waivers: readReviewWaivers(o.stateRoot, policy, pr.number),
        ...(pr.files ? { files: pr.files } : {}), ...(o.nowIso ? { now: Date.parse(o.nowIso()) } : {}) }, policy);
    },
  };
}

/** #47545 — does `head` carry an auto-repair push? Any commit of the PR's own range merge-base(`mainRef`, head)..head whose message
 *  carries the trailer `<trailer>: <value>` (git's own trailer parser) — so an author's unmarked push on top of a marked repair is still
 *  a head carrying it (#47545 r3 risk ②: the head-only read let that push ride the absence window) · null = the commits cannot be read
 *  here (head not fetched · no merge-base · git error) — the caller fails closed. `headOnly` = the old head-only read (the proof
 *  scene's mutation only). */
export function repairPushMarkOf(git: (args: readonly string[]) => { status: number | null; stdout: string }, head: string,
  rule: { readonly trailer: string; readonly value: string }, mainRef: string, o: { readonly headOnly?: boolean; /** merge-base(main, head) already measured for this main */ readonly base?: string } = {}): boolean | null {
  if (!/^[0-9a-f]{40}$/iu.test(head)) return null;
  try {
    let range: string[] = ['-1', head];
    if (!o.headOnly) {
      const mb = o.base ? { status: 0, stdout: o.base } : git(['merge-base', mainRef, head]);
      const base = mb.stdout.trim();
      if (mb.status !== 0 || !/^[0-9a-f]{40}$/iu.test(base)) return null;
      range = [`${base}..${head}`];
    }
    const r = git(['log', `--format=%(trailers:key=${rule.trailer},valueonly)`, ...range]);
    if (r.status !== 0) return null;
    return r.stdout.split('\n').some(l => l.trim() === rule.value);
  } catch { return null; }
}

/** LAND-DECIDE-READS-ONCE: the mark of `base..head` for one rule — fixed commits, so it is read once. Unreadable is asked again. */
export function createRepairPushMark(git: Parameters<typeof repairPushMarkOf>[0], baseOf: (head: string) => string | null, mainRef: () => string) {
  const known = new Map<string, boolean>();
  return (head: string, rule: Parameters<typeof repairPushMarkOf>[2]): boolean | null => {
    const base = baseOf(head);
    if (!base) return repairPushMarkOf(git, head, rule, mainRef());
    const key = [head, base, rule.trailer, rule.value].join('\0');
    const hit = known.get(key);
    if (hit !== undefined) return hit;
    const mark = repairPushMarkOf(git, head, rule, mainRef(), { base });
    if (mark !== null) known.set(key, mark);
    return mark;
  };
}
