// THROUGHPUT-CONTROLLER — the hourly «착지 10 · 초록 10» control step inside the OP pulse (CEO 11-26 23:4x · LLM 0).
//
// S: the target is 10 lands/h and 10 greens/h (FEATURE-SHIP-ACCELERATION §1). On 11-26 main took 115 merges in 23 h
//    (peaks 12/h at 07 · 19 · 20 KST) but 0.3.38 had 1 green of 116 cells. The land graph sat dead until 19:44 (a
//    launchd python3.9 crash refused ~45 PRs as «baseline-failing-focused»). After that it landed one PR per tick
//    (slots 1 · a tick every 4–10 min) while ~15 els PRs on the same files (attach-app.ts · server.ts · elements/index.ts)
//    bounced on merge conflicts (#40285 refused 5×). 228 pregate receipts covered 129 PRs (1.8 runs per PR). 18 hands sat
//    idle behind an unanswered ✋ and a blanket ban.
// C: each of these is one stage of the same pipeline, and each has its own lever. The hourly check named «a bottleneck»
//    by reading. It did not say which stage binds now, and it pulled no lever on its own.
// Q: from state alone, which ONE constraint binds the hour, and which lever moves it — by machine now, or by OP?
// A: decideThroughput() measures (lands/h · greens/h · ready supply · pregate waits · churn refusals by file · idle and
//    frozen hands). It walks the stages back to front (green → land → pregate → supply → hands — FEATURE-SHIP-ACCELERATION
//    §11c-2: the furthest-back constrained stage binds). The chain it walks is the one whose target misses by more. It
//    returns ONE verdict + ONE lever from LEVERS. Machine-doable levers (JUD green batch card · merge-main request to the
//    hot-lane PRs · pregate re-route card · tsc-blind re-run card) are executed by executeThroughput() through injected
//    actuators. Everything else becomes «OP NEXT ACTION» with the exact command. A tsc-blind receipt always gets its card
//    (safety), even when it is not the binding constraint.
//
// 세 얼굴:
//   관측 = `eln pulse throughput` · the «처리량 제어» block at the top of `eln pulse next` and of every pulse table ·
//          seat-state/OP/pulse/THROUGHPUT-NOW.md (the board line) · {stateRoot}/loops/throughput-controller.jsonl
//   판단 근거 = each constraint's signal line (counts · ids · ages from the snapshot) · the walk order · LEVERS row
//   수복과 인계 = machine levers run at once (deduped per PR head · 6 h). OP levers lead the OP turn with the command
//          and done-when. An unmeasured probe is «?». It is never read as zero and never counted as on target.
import { filterInWindow, median, MINUTE_MS } from '../kit/kpi/index.js';
import { recipeHintLine } from '../kit/recipe-book/index.js';
import { branchCellIds, cellRefs } from '../land-graph/cell-link.js';
import type { SweepRow } from '../land-graph/main-cell-link.js';
import { isVerifiedSignable, type GreenTriageReadiness, type GreenTriageReadinessCounts } from '../release-loop/green-triage.js';
import { readHandStuckPolicy, summarizeStuckHands, type StuckHandEventIn, type StuckHandsSummary } from '../kit/hand-stuck/index.js';
import { resolveWriterSeat } from '../kit/writer-seat/index.js';
import { liveWriterRules } from '../kit/writer-seat/live.js';

export type ConstraintKind =
  | 'green-judge' | 'green-linkage'
  | 'land-dead' | 'conflict-backlog' | 'hot-file-churn' | 'land-slots'
  | 'pregate-blind' | 'pregate-wait'
  | 'hands-frozen' | 'ready-drought'
  | 'on-target';

export type LeverActor = 'machine' | 'op';

export interface TpRefusal { readonly pr: number; readonly cls: string; readonly at: string; readonly files: readonly string[] }
export interface TpOpenPr { readonly pr: number; readonly head: string; readonly author: string; readonly files: readonly string[]; readonly draft: boolean; readonly updatedAt?: string; readonly body?: string; readonly headRefName?: string; readonly boardOwner?: string }
export interface TpReceipt { readonly pr: number; readonly head: string; readonly host: string; readonly at: string; readonly tscExit: number | null; readonly author?: string; readonly red?: boolean }

export type JudgeVerdictDecision = 'NOT_SIGNED' | 'SIGNABLE' | 'UNKNOWN';

export interface JudgeVerdictRecord {
  readonly version: string | null;
  readonly cell: string;
  readonly head: string | null;
  readonly decision: JudgeVerdictDecision;
  readonly remaining: readonly string[];
  /** Confirmed repair owner when known; null when absent or unconfirmed. */
  readonly repairOwner: string | null;
  readonly repairOwnerRaw?: string | null;
  readonly recordedAt?: string | null;
  readonly source?: string;
}

export type JudgeCandidateVerdictStatus = 'signable' | 'not-signed' | 'unverified';

export interface JudgeCandidateVerdictEvaluation {
  readonly cell: string;
  readonly prs: readonly number[];
  readonly head: string | null;
  readonly status: JudgeCandidateVerdictStatus;
  readonly remaining?: readonly string[];
  readonly repairOwner?: string | null;
  readonly repairOwnerConfirmed?: boolean;
  readonly reason: string;
  readonly source?: string;
}

export interface JudgeVerdictLedgerState {
  readonly ledgerStatus: 'loaded' | 'absent' | 'read-error';
  readonly error?: string;
  readonly evaluated: readonly JudgeCandidateVerdictEvaluation[];
}

export interface JudgeVerdictSummary {
  readonly ledgerStatus: 'loaded' | 'absent' | 'read-error';
  readonly error?: string;
  readonly signable: readonly string[];
  readonly notSigned: readonly JudgeCandidateVerdictEvaluation[];
  readonly unverified: readonly JudgeCandidateVerdictEvaluation[];
}

export interface CellLinkChecklistRef {
  readonly id: string;
  readonly evidence?: string;
  readonly source?: string;
  readonly body?: string;
}

export interface CellLinkBoardInput {
  readonly version: string;
  readonly items: readonly CellLinkChecklistRef[] | null;
  readonly readError?: string;
}

export interface CellLinkSweepRecord {
  readonly pr: number;
  readonly version?: string;
  readonly action: SweepRow['action'] | string;
  readonly cells: readonly string[];
  readonly basis?: string;
  readonly unknown?: readonly string[];
}

export interface CellLinkPrMeta {
  readonly number: number;
  readonly title: string;
  readonly body?: string | null;
  readonly headRef?: string | null;
}

export interface CellLinkSourceError {
  readonly pr?: number;
  readonly source: string;
  readonly error: string;
}

export interface CellLinkOtherBoardEntry {
  readonly pr: number;
  readonly version: string;
  readonly cell?: string;
  readonly basis: 'checklist-cite' | 'sweep-ledger' | 'pr-ref';
}

export interface CellLinkBoardScopeInput {
  readonly currentVersion: string | null;
  readonly landedPrs: readonly number[] | null;
  readonly landedReadError?: string;
  readonly currentBoardItems: readonly CellLinkChecklistRef[] | null;
  readonly currentBoardReadError?: string;
  readonly otherBoards?: readonly CellLinkBoardInput[];
  readonly sweepRows?: readonly CellLinkSweepRecord[];
  readonly sweepReadError?: string;
  readonly prMetaByNumber?: ReadonlyMap<number, CellLinkPrMeta>;
  readonly prReadErrors?: readonly CellLinkSourceError[];
}

export interface CellLinkBoardScope {
  readonly currentVersion: string | null;
  readonly comparedBoards: readonly string[];
  readonly missingBoards: readonly { readonly version: string; readonly error: string }[];
  readonly currentBoardLinked: readonly number[];
  readonly otherBoardLinked: readonly CellLinkOtherBoardEntry[];
  readonly unattributed: readonly number[];
  readonly sourceReadFailed: readonly CellLinkSourceError[];
  readonly boardUnknown: readonly number[];
  readonly currentBoardDenominator: number | null;
  readonly currentBoardUnlinked: number | null;
}

export interface ThroughputSnapshot {
  readonly now: string;
  readonly version: string | null;
  /** WORK-NEXT-AFTER-CUT — the board `readyCells` counts (release-loop/working-version.ts) · absent = `version`. */
  readonly supplyVersion?: { readonly version: string; readonly reason: string; readonly line: string };
  readonly targets: { readonly landsPerH: number; readonly greensPerH: number };
  /** Squash merges on origin/main in the last hour (all paths: land graph · direct · train). null = unmeasured. */
  readonly landsLastHour: number | null;
  /** The land graph's own lands in the last hour (ledger `landed`). */
  readonly graphLandsLastHour: number | null;
  readonly greensLastHour: number | null;
  /** green-triage bucket (a) candidates — when `readiness` is populated, only `verified-pass` / `preexisting-only` are signable. */
  readonly judgeReady: readonly { readonly cell: string; readonly prs: readonly number[]; readonly readiness?: GreenTriageReadiness; readonly readinessDetail?: string }[] | null;
  /** PULSE-LEVER-RESPECTS-VERDICT: verdict ledger evaluation for judgeReady candidates (absent = legacy fixture without verdict ledger). */
  readonly judgeVerdicts?: JudgeVerdictLedgerState;
  /** PRs that landed in the last hour and no cell of the version cites. */
  readonly landsWithoutCell: number | null;
  /** THROUGHPUT-CELL-LINK-BOARD-SCOPE: board-scoped breakdown of recent lands (current/other/unattributed/sourceReadFailed). */
  readonly cellLinkScope?: CellLinkBoardScope | null;
  readonly land: { readonly readyToLand: number | null; readonly slots: number | null; readonly mode: string | null; readonly lastTickAgeMin: number | null; readonly avgTickMin: number | null;
    /** Latest skip/merge-conflict decisions for current open PR heads. Missing or null means unmeasured. */
    readonly conflictBacklog?: number | null;
    /** LAND-TICK-CEILING: the last tick's longest phase (decide · land · finisher · post) and its minutes. */
    readonly longestPhase?: { readonly name: string; readonly min: number } | null } | null;
  /** Churn refusals (merge conflict · stale-base revert · same-files overlap) in the last 2 h, with the PR's files. */
  readonly churn: readonly TpRefusal[] | null;
  readonly openPrs: readonly TpOpenPr[] | null;
  /** PR-ZOMBIE-AGING: non-draft open PRs left out of supply (head older than pr-aging.yaml supply.fresh_head_max_days) · absent = unmeasured. */
  readonly staleExcluded?: readonly number[] | null;
  /** PRs the land graph is waiting on for a pregate receipt of their current head (no-receipt · stale-head), with age. */
  readonly awaitingPregate: readonly { readonly pr: number; readonly sinceMin: number }[] | null;
  /** Pregate receipts written in the last 2 h. */
  readonly receipts: readonly TpReceipt[] | null;
  /** Pregate hosts in routing order (local first: msb1 → minim5 → mbp — OPS-RULES §착지 가속 · local-hosts-before-paid-vm). */
  readonly pregateHosts: readonly string[];
  readonly hands: { readonly free: readonly string[]; readonly holdingIdle: readonly string[]; readonly working: number } | null;
  /** IDLE-WITH-WORK-WAKE-ELS — judge seats whose els panes are all idle (null = unmeasured). The green batch then asks (request). */
  readonly judgesIdle?: readonly string[] | null;
  /** Hands with an open ✋ older than FROZEN_MIN (blanket bans and unanswered hand-raises freeze them). */
  readonly frozen: readonly { readonly seat: string; readonly to: string; readonly ageMin: number; readonly msgId: number }[] | null;
  /** STUCK-HAND-DETECTION — recent blocked hand events (including <30m waits so 5-hand OP blocks surface within 10m). */
  readonly blockedHands?: readonly StuckHandEventIn[] | null;
  /** Yellow cells nobody owns with a done-when (what `eln work next` can hand out). */
  readonly readyCells: number | null;
  /** Verified live maximum number of recipient cards per run; unknown fails closed. */
  readonly throughputCards?: number | null;
  readonly unmeasured?: readonly string[];
}

export interface Constraint { readonly kind: ConstraintKind; readonly signal: string }

export interface LeverAction {
  /** Dedupe key (kind + PR + head). */
  readonly key: string;
  readonly do: 'jud-green-batch' | 'merge-main-request' | 'pregate-route' | 'tsc-rerun' | 'stuck-decision-card';
  readonly to: readonly string[];
  readonly body: string;
  /** Exact PR identity for a pregate route; the abbreviated dedupe key is not a checkout target. */
  readonly pr?: number;
  readonly head?: string;
  readonly writerBody?: string;
  readonly writerBranch?: string;
  /** Mail kind (absent = info: rides the digest). `request` opens the receiver's turn — only when the work waits on an idle seat. */
  readonly kind?: 'request';
}

export interface Lever {
  readonly id: string;
  readonly actor: LeverActor;
  readonly owner: string;
  readonly what: string;
  readonly commands: readonly string[];
  readonly doneWhen: string;
  /** Machine actions (cards) the controller sends itself. Empty for OP levers. */
  readonly actions: readonly LeverAction[];
}

export interface ThroughputVerdict {
  readonly at: string;
  readonly measured: { readonly lands: number | null; readonly greens: number | null; readonly targets: ThroughputSnapshot['targets']; readonly ceilingLandsPerH: number | null; readonly pipeline: number | null; readonly staleExcluded?: number;
    /** LAND-TICK-CEILING: tick spacing (min) and the last tick's longest phase — the board's «틱 간격 · 가장 긴 단계». */
    readonly tickMin?: number | null; readonly longestPhase?: { readonly name: string; readonly min: number } | null;
    /** PULSE-PREGATE-WAIT-RED-RECEIPT-2: awaiting PRs excluded from pregate-wait because their current head has a measured RED receipt. */
    readonly redRepairPrs?: readonly number[] };
  /** Which target the walk followed (the one missing by more, relative). */
  readonly chain: 'green' | 'land';
  readonly active: readonly Constraint[];
  readonly binding: Constraint;
  readonly lever: Lever;
  /** Safety cards that go out regardless of the binding constraint (tsc-blind receipts). */
  readonly safety: readonly LeverAction[];
  readonly throughputCards?: number | null;
  readonly hotFiles: readonly { readonly file: string; readonly prs: readonly number[] }[];
  readonly unmeasured: readonly string[];
  /** GREEN-TRIAGE-READY-SEMANTICS: separated judge candidates vs verified-signable / unverified / blocked counts when readiness is present. */
  readonly judgeReadiness?: GreenTriageReadinessCounts;
  /** STUCK-HAND-DETECTION: deduplicated stuck-hand count, waiting owners, and max wait age in minutes. */
  readonly stuckHands?: StuckHandsSummary;
  /** PULSE-LEVER-RESPECTS-VERDICT: verdict-aware breakdown of signable vs excluded NOT_SIGNED (with remaining+owner) vs unverified. */
  readonly judgeVerdictSummary?: JudgeVerdictSummary;
  /** THROUGHPUT-CELL-LINK-BOARD-SCOPE: board-scoped breakdown of recent lands for L-CELL-LINK. */
  readonly cellLinkScope?: CellLinkBoardScope;
}

// ── thresholds (each names its source) ──────────────────────────────────────────────────────────────────────────
// The hourly targets live in ONE place: graphs/policies/throughput-targets.yaml (STAGE-SLOTS-AUTO · CEO 11-30 «시간당 목표수만 정하면») —
// the live snapshot reads them (kit/stage-slots liveThroughputTargets) and the slot allocator follows the same numbers.
/** green-triage (a) rows worth one JUD batch card (a batch below this is OP's signature window, not a constraint). */
export const JUDGE_READY_MIN = 3;
/** Churn: any PR refused this often in 2 h, or a file shared by this many refused PRs, is a hot lane (11-26: #40285 ×5). */
export const CHURN_PR_REPEAT = 2;
export const CHURN_FILE_PRS = 2;
export const CHURN_TOTAL_MIN = 3;
/** Land graph silent this long with PRs ready = dead (the 20-min land-graph cadence × 2 — 11-26 python crash). */
export const LAND_DEAD_TICK_MIN = 40;
/** pregate: this many PRs waiting with a median wait over this = capacity (OPS-RULES §32 «pregate 대기 10분↑» + one rerun). */
export const PREGATE_WAIT_N = 3;
export const PREGATE_WAIT_MIN = 15;
/** A ✋ open this long freezes its hand (hand-raise ladder hold 15 min × 2). */
export const FROZEN_MIN = 30;
export const FROZEN_HANDS_MIN = 2;
/** Ready supply per idle hand (BOARD-STEWARD READY_PER_HAND · rhythm ready_per_hand 2). */
export const READY_PER_IDLE_HAND = 2;
/** Machine cards per verdict (a card storm floods the hands' mail — op-next-action MAX_ASSIGN_PER_PLAN). */
export const MAX_CARDS = 8;
/** tsc exits that are tsc's own verdict (0 clean · 1/2 diagnostics). Anything else (134 abort · 137 kill · null) = blind. */
export const TSC_OWN_EXITS = [0, 1, 2];

/** Measured RED pregate verdict (tsc diagnostic exit 1/2, or PREGATE-RED receipt with measured tsc exit 0). Blind exits (null/134/137) remain blind. */
export function isMeasuredRedReceipt(r: TpReceipt): boolean {
  return r.tscExit === 1 || r.tscExit === 2 || (r.red === true && r.tscExit === 0);
}
export const CHURN_CLASSES = ['stale-base-revert', 'merge-conflict', 'main-moved-overlap'];

/** The lever table — the doc's §1 table in code (constraint → lever → owner → mechanism).
 *  OP-TURN-KPI-FIRST: `wake` = the liaison-map actor OP wakes when a machine lever does not move (the pulse's first-line suggestion). */
export const LEVERS: Readonly<Record<ConstraintKind, { readonly id: string; readonly actor: LeverActor; readonly owner: string; readonly mechanism: string; readonly wake: string }>> = {
  // JUD-KINGDOM-LOOP-TAKEOVER (대표 12-01 «JUD 탭 0»): the batch goes to the judge butler (its voice `sign` door), not a judge tab
  'green-judge': { id: 'L-GREEN-BATCH', actor: 'machine', owner: 'JUDGE-BUTLER', mechanism: 'one card to the judge butler listing the green-triage (a) cells — same-head receipt ⊕ focused 0 ⊕ merged = sign green now', wake: 'JUDGE-BUTLER' },
  'green-linkage': { id: 'L-CELL-LINK', actor: 'op', owner: 'OP → authors', mechanism: 'landed PRs that cite no cell: add the PR to its cell (evidence add) · PR body «칸 닫음: <ID>»', wake: 'BRD' },
  'land-dead': { id: 'L-LAND-TICK', actor: 'machine', owner: 'next-action (d) · TRAIN-MANAGER', mechanism: 'one land-graph tick + outcome alarm (planner rule (d)); one refusal class on every PR = a tool fault, not the PRs', wake: 'TRAIN-MANAGER' },
  'conflict-backlog': { id: 'L-REPAIR', actor: 'op', owner: 'TC', mechanism: 'repair conflicted open PR heads through the landing repair lane', wake: 'TC' },
  'hot-file-churn': { id: 'L-HOT-LANE', actor: 'machine', owner: 'authors · land graph', mechanism: 'merge-main request to every open PR in the hot lane now · land order = churn victims first (land-graph landOrder)', wake: 'TRAIN-MANAGER' },
  'land-slots': { id: 'L-SLOTS', actor: 'op', owner: 'OP', mechanism: 'consider increasing land.graph.slots (the overlap guard still serializes same-file PRs)', wake: 'GUARDIAN' },
  'pregate-blind': { id: 'L-TSC-BLIND', actor: 'machine', owner: 'author · GUARDIAN', mechanism: 'card: re-run pregate on another host — a tsc exit outside 0/1/2 or an empty tsc output is a failure, never «clean»', wake: 'GUARDIAN' },
  'pregate-wait': { id: 'L-PREGATE-ROUTE', actor: 'machine', owner: 'authors · GUARDIAN', mechanism: 'send each waiting writer a batch for the least-used local host: pregate.py <PR> --light --host <h>', wake: 'GUARDIAN' },
  'hands-frozen': { id: 'L-UNFREEZE', actor: 'op', owner: 'OP · coordinator', mechanism: 'answer the ✋ / turn a blanket ban into named cells + expiry', wake: 'COS' },
  'ready-drought': { id: 'L-SUPPLY', actor: 'op', owner: 'BRD', mechanism: 'harvest drafts with a PASS receipt to ready · split the top P0 into ≤45-min cells (planner (b)/(c) assigns)', wake: 'BRD' },
  'on-target': { id: 'L-NONE', actor: 'machine', owner: '-', mechanism: 'both targets met — heartbeat line only', wake: '-' },
};

const ids = (xs: readonly number[], n = 6) => `${xs.slice(0, n).map(x => `#${x}`).join(' ')}${xs.length > n ? ` (+${xs.length - n})` : ''}`;

/** Files shared by ≥ CHURN_FILE_PRS refused PRs, most PRs first. */
export function hotFiles(churn: readonly TpRefusal[]): { file: string; prs: number[] }[] {
  const by = new Map<string, Set<number>>();
  for (const r of churn) for (const f of r.files) { const s = by.get(f) ?? new Set<number>(); s.add(r.pr); by.set(f, s); }
  return [...by].filter(([, s]) => s.size >= CHURN_FILE_PRS).map(([file, s]) => ({ file, prs: [...s].sort((a, b) => a - b) }))
    .sort((a, b) => b.prs.length - a.prs.length || a.file.localeCompare(b.file));
}

/** The least-used pregate host (fewest receipts in the last 30 min), ties broken by routing order. */
export function freestHost(hosts: readonly string[], receipts: readonly TpReceipt[], nowMs: number): string | null {
  if (!hosts.length) return null;
  const recent = filterInWindow(receipts, r => r.at, nowMs, 30 * MINUTE_MS);
  return [...hosts].map((h, i) => ({ h, i, n: recent.filter(r => r.host === h).length })).sort((a, b) => a.n - b.n || a.i - b.i)[0]!.h;
}

const normalizeVersion = (v: string | null | undefined): string => (v ?? '').trim().replace(/-.*$/u, '').toLowerCase();

/** PULSE-LEVER-RESPECTS-VERDICT: normalize raw JUD decision/judgment values without assuming unknown means signable. */
export function classifyVerdictDecision(raw: unknown): JudgeVerdictDecision {
  const text = typeof raw === 'string' ? raw.trim().toUpperCase() : '';
  if (!text) return 'UNKNOWN';
  if (/(?:^|[^A-Z0-9])(?:NOT[_ -]?SIGNED|NOT[_ -]?SIGNABLE|FAIL|FAILED|MUST[_ -]?FIX|VETO|REJECTED|PARTIAL)(?:$|[^A-Z0-9])/u.test(text)) {
    return 'NOT_SIGNED';
  }
  if (/(?:^|[^A-Z0-9])(?:SIGNABLE|SIGN[_ -]?READY|GREEN[_ -]?READY|READY[_ -]?TO[_ -]?SIGN|PASS|PASSED|APPROVED|SIGNED)(?:$|[^A-Z0-9])/u.test(text)) {
    return 'SIGNABLE';
  }
  return 'UNKNOWN';
}

const UNKNOWN_OWNER_ONLY = /^(?:미상|주인\s*미상|미확인|미확정|수리\s*주인\s*미(?:상|확인|확정)|작성자(?:·수리\s*기한)?\s*미확정|unknown|unassigned|none|n\/a|tbd|\?|-)$/iu;

/** PULSE-LEVER-RESPECTS-VERDICT: distinguish a confirmed repair owner from absent/placeholder/unknown text. */
export function classifyRepairOwner(raw: string | null | undefined): { readonly owner: string | null; readonly confirmed: boolean } {
  const text = (raw ?? '').trim();
  if (!text || UNKNOWN_OWNER_ONLY.test(text)) return { owner: null, confirmed: false };
  return { owner: text, confirmed: true };
}

function verdictHeadsMatch(expected: string, actual: string): boolean {
  const a = expected.trim().toLowerCase();
  const b = actual.trim().toLowerCase();
  if (!/^[0-9a-f]{7,40}$/u.test(a) || !/^[0-9a-f]{7,40}$/u.test(b)) return false;
  return a === b || a.startsWith(b) || b.startsWith(a);
}

function verdictVersionsMatch(candidateVersion: string | null, recordVersion: string | null): boolean {
  const a = normalizeVersion(candidateVersion);
  const b = normalizeVersion(recordVersion);
  return Boolean(a && b && a === b);
}

/**
 * PULSE-LEVER-RESPECTS-VERDICT: evaluate each candidate against the verdict ledger for the same (version, cell, head).
 * - Valid same-(version, cell, head) NOT_SIGNED (+ remaining items) → 'not-signed' (excluded from immediate signing).
 * - Latest same-(version, cell, head) SIGNABLE (with 0 remaining items) → 'signable'.
 * - Verdict absent, ledger read failure, unknown candidate HEAD, or new HEAD without a current verdict → 'unverified' (미확인; never assumed signable).
 */
export function evaluateJudgeCandidateVerdicts(input: {
  readonly version: string | null;
  readonly candidates: readonly { readonly cell: string; readonly prs: readonly number[]; readonly head?: string | null }[];
  readonly ledger: { readonly status: 'loaded' | 'absent' | 'read-error'; readonly records: readonly JudgeVerdictRecord[]; readonly error?: string };
}): JudgeVerdictLedgerState {
  const { version, candidates, ledger } = input;
  if (ledger.status === 'read-error') {
    return {
      ledgerStatus: 'read-error',
      ...(ledger.error ? { error: ledger.error } : {}),
      evaluated: candidates.map(c => ({
        cell: c.cell,
        prs: c.prs,
        head: c.head ?? null,
        status: 'unverified' as const,
        reason: `판정 원장 읽기 실패 — 미확인${ledger.error ? ` (${ledger.error})` : ''}`,
      })),
    };
  }
  if (ledger.status === 'absent') {
    return {
      ledgerStatus: 'absent',
      evaluated: candidates.map(c => ({
        cell: c.cell,
        prs: c.prs,
        head: c.head ?? null,
        status: 'unverified' as const,
        reason: '판정 부재 — 미확인',
      })),
    };
  }

  const indexed = ledger.records.map((rec, index) => ({
    rec,
    index,
    ts: rec.recordedAt ? Date.parse(rec.recordedAt) : Number.NaN,
  }));

  const evaluated: JudgeCandidateVerdictEvaluation[] = candidates.map(c => {
    const head = c.head?.trim() || null;
    if (!head) {
      return {
        cell: c.cell,
        prs: c.prs,
        head: null,
        status: 'unverified' as const,
        reason: '후보 HEAD 미확인 — 서명 가능 추정 금지',
      };
    }
    const sameCell = indexed.filter(x => x.rec.cell === c.cell && verdictVersionsMatch(version, x.rec.version));
    const sameHead = sameCell.filter(x => x.rec.head !== null && verdictHeadsMatch(head, x.rec.head));
    if (sameHead.length === 0) {
      const hadOtherHead = sameCell.some(x => x.rec.head !== null);
      return {
        cell: c.cell,
        prs: c.prs,
        head,
        status: 'unverified' as const,
        reason: hadOtherHead
          ? '새 HEAD 현행 판정 부재 — 미확인 (이전 HEAD 판정 비적용)'
          : '판정 부재 — 미확인',
      };
    }
    sameHead.sort((a, b) => {
      const aOk = Number.isFinite(a.ts);
      const bOk = Number.isFinite(b.ts);
      if (aOk && bOk && a.ts !== b.ts) return a.ts - b.ts;
      return a.index - b.index;
    });
    const latest = sameHead[sameHead.length - 1]!.rec;
    const remaining = latest.remaining.map(item => item.trim()).filter(Boolean);
    if (latest.decision === 'NOT_SIGNED') {
      const ownerInfo = classifyRepairOwner(latest.repairOwner ?? latest.repairOwnerRaw);
      const shownRemaining = remaining.length > 0 ? remaining : ['남은 항목 미확인'];
      return {
        cell: c.cell,
        prs: c.prs,
        head,
        status: 'not-signed' as const,
        remaining: shownRemaining,
        repairOwner: ownerInfo.owner,
        repairOwnerConfirmed: ownerInfo.confirmed,
        reason: ownerInfo.confirmed
          ? `NOT_SIGNED (미완료 ${shownRemaining.length}건 · 수리 주인 ${ownerInfo.owner})`
          : `NOT_SIGNED (미완료 ${shownRemaining.length}건 · 수리 주인 미확인)`,
        ...(latest.source ? { source: latest.source } : {}),
      };
    }
    if (latest.decision === 'SIGNABLE') {
      if (remaining.length > 0) {
        return {
          cell: c.cell,
          prs: c.prs,
          head,
          status: 'unverified' as const,
          remaining,
          reason: `서명 가능 판정에 미완료 ${remaining.length}건 공존 — 미확인`,
          ...(latest.source ? { source: latest.source } : {}),
        };
      }
      return {
        cell: c.cell,
        prs: c.prs,
        head,
        status: 'signable' as const,
        reason: '현행 판정 서명 가능',
        ...(latest.source ? { source: latest.source } : {}),
      };
    }
    return {
      cell: c.cell,
      prs: c.prs,
      head,
      status: 'unverified' as const,
      reason: '판정 값 미확인 — 서명 가능 추정 금지',
      ...(latest.source ? { source: latest.source } : {}),
    };
  });

  return { ledgerStatus: 'loaded', evaluated };
}

function formatNotSignedItem(e: JudgeCandidateVerdictEvaluation): string {
  const owner = e.repairOwnerConfirmed && e.repairOwner ? e.repairOwner : '미확인';
  const remaining = (e.remaining && e.remaining.length ? e.remaining : ['남은 항목 미확인']).slice(0, 3).join('; ');
  return `${e.cell}[수리 주인: ${owner} · 남은 항목: ${remaining}]`;
}

function formatUnverifiedItem(e: JudgeCandidateVerdictEvaluation): string {
  return `${e.cell}(미확인: ${e.reason})`;
}

const SWEEP_LINKED_ACTIONS = new Set(['linked', 'attach', 'already-green', 'auto-cell']);

function citedPrMap(items: readonly CellLinkChecklistRef[]): Map<number, string> {
  const byPr = new Map<number, string>();
  for (const item of items) {
    const text = `${item.evidence ?? ''} ${item.source ?? ''} ${item.body ?? ''}`;
    for (const m of text.matchAll(/(?:#|pr:|pull\/|PREGATE-GREEN\/)(\d{3,6})\b/giu)) {
      const pr = Number(m[1]);
      if (Number.isInteger(pr) && !byPr.has(pr)) byPr.set(pr, item.id);
    }
  }
  return byPr;
}

function matchPrMetaAgainstBoard(meta: CellLinkPrMeta, items: readonly CellLinkChecklistRef[]): string | null {
  if (!items.length) return null;
  const refs = cellRefs({ title: meta.title, body: meta.body ?? '' }, items);
  if (refs.found.length > 0) return refs.found[0]!.id;
  const br = branchCellIds(meta.headRef, items.map(i => i.id));
  return br.length > 0 ? br[0]! : null;
}

/**
 * THROUGHPUT-CELL-LINK-BOARD-SCOPE: separate recent landed PRs into
 * current-board linked · other-board linked · unattributed · source-read-failed / board-unknown,
 * reusing #40437 (cell-link.jsonl sweep rows) and #40350 (cellRefs/branchCellIds).
 * Other-board lands are excluded from the current-board L-CELL-LINK denominator.
 * Source read failures (including gh refusals) are never converted to 0 or counted as linked.
 */
export function classifyCellLinkBoardScope(input: CellLinkBoardScopeInput): CellLinkBoardScope {
  const curNorm = normalizeVersion(input.currentVersion);
  const comparedBoards: string[] = [];
  const missingBoards: Array<{ version: string; error: string }> = [];
  const sourceReadFailed: CellLinkSourceError[] = [];

  if (input.landedPrs === null) {
    sourceReadFailed.push({ source: 'git-log', error: input.landedReadError ?? 'git log read failed' });
  }
  if (input.currentBoardItems === null) {
    const err = input.currentBoardReadError ?? 'checklist read failed';
    if (input.currentVersion) missingBoards.push({ version: input.currentVersion, error: err });
    sourceReadFailed.push({ source: `checklist(${input.currentVersion ?? '?'})`, error: err });
  } else if (input.currentVersion) {
    comparedBoards.push(input.currentVersion);
  }

  const loadedOtherBoards: Array<{ version: string; norm: string; items: readonly CellLinkChecklistRef[]; cited: Map<number, string> }> = [];
  for (const board of input.otherBoards ?? []) {
    const norm = normalizeVersion(board.version);
    if (curNorm && norm && norm === curNorm) continue;
    if (board.items === null || board.readError) {
      const err = board.readError ?? 'checklist read failed';
      missingBoards.push({ version: board.version, error: err });
      sourceReadFailed.push({ source: `checklist(${board.version})`, error: err });
      continue;
    }
    comparedBoards.push(board.version);
    loadedOtherBoards.push({ version: board.version, norm, items: board.items, cited: citedPrMap(board.items) });
  }

  if (input.sweepReadError) {
    sourceReadFailed.push({ source: 'cell-link.jsonl', error: input.sweepReadError });
  }

  const sweepCurrent = new Map<number, string>();
  const sweepOther = new Map<number, { version: string; cell?: string }>();
  for (const row of input.sweepRows ?? []) {
    if (!SWEEP_LINKED_ACTIONS.has(row.action) || row.cells.length === 0) continue;
    const rowNorm = normalizeVersion(row.version);
    if (curNorm && rowNorm === curNorm) {
      if (!sweepCurrent.has(row.pr)) sweepCurrent.set(row.pr, row.cells[0]!);
    } else if (row.version && (!curNorm || rowNorm !== curNorm)) {
      if (!sweepOther.has(row.pr)) sweepOther.set(row.pr, { version: row.version, cell: row.cells[0] });
    }
  }

  const perPrErrors = new Map<number, CellLinkSourceError[]>();
  for (const err of input.prReadErrors ?? []) {
    if (typeof err.pr === 'number') {
      const list = perPrErrors.get(err.pr) ?? [];
      list.push(err);
      perPrErrors.set(err.pr, list);
    } else {
      sourceReadFailed.push(err);
    }
  }

  if (input.landedPrs === null || input.currentBoardItems === null) {
    for (const errs of perPrErrors.values()) sourceReadFailed.push(...errs);
    return {
      currentVersion: input.currentVersion,
      comparedBoards,
      missingBoards,
      currentBoardLinked: [],
      otherBoardLinked: [],
      unattributed: [],
      sourceReadFailed,
      boardUnknown: input.landedPrs ? [...new Set(input.landedPrs)] : [],
      currentBoardDenominator: null,
      currentBoardUnlinked: null,
    };
  }

  const currentCited = citedPrMap(input.currentBoardItems);
  const uniquePrs = [...new Set(input.landedPrs)];
  const currentBoardLinked: number[] = [];
  const otherBoardLinked: CellLinkOtherBoardEntry[] = [];
  const unattributed: number[] = [];
  const boardUnknown: number[] = [];
  const otherBoardIncomplete = missingBoards.length > 0 || Boolean(input.sweepReadError);

  for (const pr of uniquePrs) {
    const meta = input.prMetaByNumber?.get(pr);

    // 1) Current board linkage: checklist citation -> #40437 sweep ledger -> #40350 PR refs/branch
    if (currentCited.has(pr) || sweepCurrent.has(pr) || (meta && matchPrMetaAgainstBoard(meta, input.currentBoardItems) !== null)) {
      currentBoardLinked.push(pr);
      continue;
    }

    // 2) Other board linkage: checklist citation -> #40437 sweep ledger -> #40350 PR refs/branch
    let matchedOther: CellLinkOtherBoardEntry | null = null;
    for (const ob of loadedOtherBoards) {
      const cell = ob.cited.get(pr);
      if (cell) {
        matchedOther = { pr, version: ob.version, cell, basis: 'checklist-cite' };
        break;
      }
    }
    if (!matchedOther) {
      const sw = sweepOther.get(pr);
      if (sw) {
        matchedOther = { pr, version: sw.version, ...(sw.cell ? { cell: sw.cell } : {}), basis: 'sweep-ledger' };
      }
    }
    if (!matchedOther && meta) {
      for (const ob of loadedOtherBoards) {
        const cell = matchPrMetaAgainstBoard(meta, ob.items);
        if (cell) {
          matchedOther = { pr, version: ob.version, cell, basis: 'pr-ref' };
          break;
        }
      }
    }
    if (matchedOther) {
      otherBoardLinked.push(matchedOther);
      continue;
    }

    // 3) Source read failure for this PR (e.g. gh refusal) — never turn into 0 or linked
    const prErrs = perPrErrors.get(pr);
    if (prErrs && prErrs.length > 0) {
      sourceReadFailed.push(...prErrs);
      boardUnknown.push(pr);
      continue;
    }

    // 4) Other-board or sweep ledger unreadable → board unknown rather than falsely blaming current board
    if (otherBoardIncomplete) {
      boardUnknown.push(pr);
      continue;
    }

    // 5) Genuinely unattributed on current and all compared boards
    unattributed.push(pr);
  }

  // Keep any remaining per-PR read errors for PRs outside uniquePrs surfaced
  const seenPrs = new Set(uniquePrs);
  for (const [pr, errs] of perPrErrors) {
    if (!seenPrs.has(pr)) sourceReadFailed.push(...errs);
  }

  const measuredCurrentCount = currentBoardLinked.length + unattributed.length;
  const allUnmeasuredByFailure = measuredCurrentCount === 0 && (sourceReadFailed.length > 0 || boardUnknown.length > 0);
  const currentBoardDenominator = allUnmeasuredByFailure ? null : measuredCurrentCount;
  const currentBoardUnlinked = allUnmeasuredByFailure ? null : unattributed.length;

  return {
    currentVersion: input.currentVersion,
    comparedBoards,
    missingBoards,
    currentBoardLinked,
    otherBoardLinked,
    unattributed,
    sourceReadFailed,
    boardUnknown,
    currentBoardDenominator,
    currentBoardUnlinked,
  };
}

/** Measure → active constraints → ONE binding constraint (back-to-front walk) → ONE lever. Pure. */
export function decideThroughput(s: ThroughputSnapshot): ThroughputVerdict {
  const nowMs = Date.parse(s.now);
  const unmeasured = [...(s.unmeasured ?? [])];
  const T = s.targets;
  const active: Constraint[] = [];
  const add = (kind: ConstraintKind, signal: string) => active.push({ kind, signal });

  // green chain (GREEN-TRIAGE-READY-SEMANTICS + PULSE-LEVER-RESPECTS-VERDICT)
  const judgeCandidates = s.judgeReady ?? [];
  if (s.judgeReady === null) unmeasured.push('judge-ready');
  const hasReadiness = judgeCandidates.some(j => j.readiness !== undefined);
  const readinessPassed = hasReadiness
    ? judgeCandidates.filter(j => j.readiness !== undefined && isVerifiedSignable(j.readiness))
    : judgeCandidates;

  let judgeVerdictSummary: JudgeVerdictSummary | undefined;
  let judgeReady = readinessPassed;
  if (s.judgeVerdicts) {
    const evalByCell = new Map(s.judgeVerdicts.evaluated.map(e => [e.cell, e] as const));
    const evaluated: JudgeCandidateVerdictEvaluation[] = judgeCandidates.map(c => evalByCell.get(c.cell) ?? {
      cell: c.cell,
      prs: c.prs,
      head: null,
      status: 'unverified' as const,
      reason: '판정 부재 — 미확인',
    });
    const signableSet = new Set(evaluated.filter(e => e.status === 'signable').map(e => e.cell));
    const notSigned = evaluated.filter(e => e.status === 'not-signed');
    const verdictUnverified = evaluated.filter(e => e.status === 'unverified');
    judgeReady = readinessPassed.filter(c => signableSet.has(c.cell));
    judgeVerdictSummary = {
      ledgerStatus: s.judgeVerdicts.ledgerStatus,
      ...(s.judgeVerdicts.error ? { error: s.judgeVerdicts.error } : {}),
      signable: judgeReady.map(j => j.cell),
      notSigned,
      unverified: verdictUnverified,
    };
    if (s.judgeVerdicts.ledgerStatus === 'read-error') unmeasured.push('judge-verdicts(read-error)');
    else if (s.judgeVerdicts.ledgerStatus === 'absent') unmeasured.push('judge-verdicts(absent)');
    if (verdictUnverified.length > 0) unmeasured.push(`judge-verdict-unverified(${verdictUnverified.length})`);
    if (notSigned.some(n => !n.repairOwnerConfirmed)) unmeasured.push('judge-repair-owner-unknown');
  }

  const judgeReadiness: GreenTriageReadinessCounts | undefined = hasReadiness
    ? {
        candidates: judgeCandidates.length,
        verifiedSignable: judgeReady.length,
        verifiedPass: judgeCandidates.filter(j => j.readiness === 'verified-pass').length,
        preexistingOnly: judgeCandidates.filter(j => j.readiness === 'preexisting-only').length,
        unverified: judgeCandidates.filter(j => j.readiness === 'unverified' || j.readiness === undefined).length,
        headMismatch: judgeCandidates.filter(j => j.readiness === 'head-mismatch').length,
        independentFail: judgeCandidates.filter(j => j.readiness === 'independent-fail').length,
      }
    : undefined;
  if (judgeReadiness && judgeReadiness.unverified > 0) unmeasured.push(`judge-unverified(${judgeReadiness.unverified})`);
  if (s.greensLastHour !== null && s.greensLastHour < T.greensPerH && judgeReady.length >= JUDGE_READY_MIN) {
    const verdictNote = judgeVerdictSummary && (judgeVerdictSummary.notSigned.length > 0 || judgeVerdictSummary.unverified.length > 0)
      ? ` · verdict-excluded NOT_SIGNED ${judgeVerdictSummary.notSigned.length} · unverified ${judgeVerdictSummary.unverified.length}`
      : '';
    const breakdown = judgeReadiness
      ? `candidates ${judgeReadiness.candidates} · verified-signable ${judgeReadiness.verifiedSignable}${judgeReadiness.preexistingOnly ? ` (preexisting-only ${judgeReadiness.preexistingOnly})` : ''} · unverified ${judgeReadiness.unverified} · blocked ${judgeReadiness.headMismatch + judgeReadiness.independentFail}${verdictNote}`
      : `${judgeReady.length} cells merged ⊕ same-head receipt, unsigned${verdictNote}`;
    add('green-judge', `greens ${s.greensLastHour}/${T.greensPerH} · ${breakdown} (${judgeReady.slice(0, 4).map(j => j.cell).join(' · ')}${judgeReady.length > 4 ? ' …' : ''})`);
  }
  const scope = s.cellLinkScope ?? undefined;
  if (scope) {
    if (scope.sourceReadFailed.length > 0) unmeasured.push(`cell-link-source-read-failed(${scope.sourceReadFailed.length})`);
    if (scope.missingBoards.length > 0) unmeasured.push(`cell-link-missing-boards(${scope.missingBoards.map(m => m.version).join(',')})`);
    if (scope.boardUnknown.length > 0) unmeasured.push(`cell-link-board-unknown(${scope.boardUnknown.length})`);
    const denom = scope.currentBoardDenominator;
    const unlinked = scope.currentBoardUnlinked;
    if (s.greensLastHour !== null && s.greensLastHour < T.greensPerH && denom !== null && unlinked !== null
        && denom >= T.landsPerH / 2 && unlinked * 2 >= denom) {
      const notes = [
        scope.otherBoardLinked.length ? `타판연결 ${scope.otherBoardLinked.length} 분모 제외` : '',
        scope.sourceReadFailed.length ? `소스읽기실패 ${scope.sourceReadFailed.length} 분리` : '',
      ].filter(Boolean).join(' · ');
      add('green-linkage', `${unlinked} of ${denom} ${s.version ?? ''} lands in the last hour cite no ${s.version ?? ''} cell${notes ? ` (${notes})` : ''} — they can never turn a cell green`);
    }
  } else if (s.greensLastHour !== null && s.greensLastHour < T.greensPerH && s.landsLastHour !== null && s.landsWithoutCell !== null
      && s.landsLastHour >= T.landsPerH / 2 && s.landsWithoutCell * 2 >= s.landsLastHour) {
    add('green-linkage', `${s.landsWithoutCell} of ${s.landsLastHour} lands in the last hour cite no ${s.version ?? ''} cell — they can never turn a cell green`);
  }

  // land chain (back to front)
  const land = s.land;
  if (land && land.readyToLand !== null && land.readyToLand > 0 && s.graphLandsLastHour === 0
      && (land.lastTickAgeMin === null || land.lastTickAgeMin >= LAND_DEAD_TICK_MIN || (s.churn ?? []).length === 0))
    add('land-dead', `${land.readyToLand} PRs ready · land graph landed 0 in 60 min · last tick ${land.lastTickAgeMin ?? '?'} min ago · mode ${land.mode ?? '?'}`);
  const conflictBacklogMin = 20;
  const conflicts = land?.conflictBacklog;
  const repairBlocked = land?.readyToLand === 0 && typeof conflicts === 'number' && Number.isSafeInteger(conflicts) && conflicts >= conflictBacklogMin;
  if (repairBlocked) add('conflict-backlog', `${conflicts} open PRs skipped for merge conflicts · ready 0`);
  const churn = (s.churn ?? []).filter(r => CHURN_CLASSES.includes(r.cls));
  if (s.churn === null) unmeasured.push('churn');
  const hot = hotFiles(churn);
  const perPr = new Map<number, number>(); for (const r of churn) perPr.set(r.pr, (perPr.get(r.pr) ?? 0) + 1);
  const repeat = [...perPr].filter(([, n]) => n >= CHURN_PR_REPEAT).map(([pr]) => pr);
  if (churn.length >= CHURN_TOTAL_MIN && (hot.length > 0 || repeat.length > 0))
    add('hot-file-churn', `${churn.length} churn refusals in 2 h · ${hot.length ? `hot ${hot.slice(0, 3).map(h => `${h.file.split('/').pop()}×${h.prs.length}`).join(' · ')}` : 'no shared file'}${repeat.length ? ` · refused ≥${CHURN_PR_REPEAT}×: ${ids(repeat)}` : ''}`);
  const rawCeiling = land && land.slots !== null && Number.isFinite(land.slots) && land.slots > 0 && land.avgTickMin !== null && Number.isFinite(land.avgTickMin) && land.avgTickMin > 0
    ? land.slots * 60 / land.avgTickMin : null;
  const ceiling = rawCeiling === null ? null : Math.round(rawCeiling * 10) / 10;
  if (land && land.slots !== null && land.readyToLand !== null && s.landsLastHour !== null && s.landsLastHour < T.landsPerH
      && rawCeiling !== null && rawCeiling < T.landsPerH && land.readyToLand > land.slots)
    add('land-slots', `slots ${land.slots} · ${land.readyToLand} ready waiting · a tick every ${land.avgTickMin} min → ceiling ${rawCeiling}/h < ${T.landsPerH}`);
  const blind = (s.receipts ?? []).filter(r => r.tscExit === null || !TSC_OWN_EXITS.includes(r.tscExit));
  if (s.receipts === null) unmeasured.push('receipts');
  if (blind.length) add('pregate-blind', `${blind.length} receipts with a tsc exit outside 0/1/2 (OOM/kill = no verdict): ${blind.slice(0, 4).map(r => `#${r.pr}@${r.host} exit ${r.tscExit ?? 'none'}`).join(' · ')}`);
  // PULSE-PREGATE-WAIT-RED-RECEIPT-2 (12-08): a waiting PR whose current head has a measured RED receipt
  // (tsc exit 1/2 or PREGATE-RED with measured tsc exit 0 — never blind 134/137) is a repair (pregate-red → fix the
  // failing checks), not «awaiting a receipt»: waiting for a receipt the head already has would route it forever.
  // Use the newest measured receipt per (pr, head) so a later same-head GREEN supersedes an earlier RED.
  const latestMeasuredByPrHead = new Map<string, TpReceipt>();
  for (const r of s.receipts ?? []) {
    if (r.tscExit === null || !TSC_OWN_EXITS.includes(r.tscExit)) continue;
    const key = `${r.pr}:${r.head}`;
    const prev = latestMeasuredByPrHead.get(key);
    if (!prev) { latestMeasuredByPrHead.set(key, r); continue; }
    const nextMs = Date.parse(r.at);
    const prevMs = Date.parse(prev.at);
    if ((Number.isFinite(nextMs) ? nextMs : 0) >= (Number.isFinite(prevMs) ? prevMs : 0)) latestMeasuredByPrHead.set(key, r);
  }
  const redReceiptHeads = new Set(
    [...latestMeasuredByPrHead.entries()].filter(([, r]) => isMeasuredRedReceipt(r)).map(([key]) => key),
  );
  const openHeadByPr = new Map((s.openPrs ?? []).map(p => [p.pr, p.head] as const));
  const redRepairPrs: number[] = [];
  const waiting = (s.awaitingPregate ?? []).filter(w => {
    const head = openHeadByPr.get(w.pr);
    if (head !== undefined && redReceiptHeads.has(`${w.pr}:${head}`)) {
      redRepairPrs.push(w.pr);
      return false;
    }
    return true;
  });
  if (s.awaitingPregate === null) unmeasured.push('awaiting-pregate');
  const waitMed = median(waiting.map(w => w.sinceMin));
  if (waiting.length >= PREGATE_WAIT_N && waitMed !== null && waitMed >= PREGATE_WAIT_MIN)
    add('pregate-wait', `${waiting.length} PRs wait for a same-head receipt · median ${Math.round(waitMed)} min (${ids(waiting.map(w => w.pr))})`);
  const frozen = s.frozen ?? [];
  if (s.frozen === null) unmeasured.push('frozen');
  if (s.blockedHands === null) unmeasured.push('blocked-hands');
  const stuckCardMin = (() => { try { return readHandStuckPolicy().detection?.cardHandsMin ?? JUDGE_READY_MIN; } catch { return JUDGE_READY_MIN; } })();
  const stuckHands = (s.blockedHands && s.blockedHands.length > 0) || frozen.length > 0
    ? summarizeStuckHands({
        blockedHands: [
          ...(s.blockedHands ?? []),
          ...frozen.map(f => ({ seat: f.seat, waitingOn: f.to, ageMin: f.ageMin, reason: `✋ #${f.msgId}`, msgId: f.msgId })),
        ],
        nowMs,
      })
    : undefined;
  const stuckCardOwners = (stuckHands?.byOwner ?? []).filter(g => g.owner !== '?' && g.count >= stuckCardMin);
  if (stuckCardOwners.length > 0 && stuckHands) {
    add('hands-frozen', stuckHands.line);
  } else if (frozen.length >= FROZEN_HANDS_MIN) {
    add('hands-frozen', `${frozen.length} hands behind an open ✋ ≥${FROZEN_MIN} min: ${frozen.slice(0, 4).map(f => `${f.seat}→${f.to} ${f.ageMin}m`).join(' · ')}`);
  }
  const pipeline = land?.readyToLand !== null && land?.readyToLand !== undefined && s.awaitingPregate !== null ? land.readyToLand + waiting.length : null;
  const free = s.hands?.free.length ?? null;
  if (s.readyCells === null) unmeasured.push('ready-cells');
  if (s.readyCells === 0) {
    add('ready-drought', `공급 0 (ready cells 0 — 정상 충족 아님) · pipeline ${pipeline ?? '?'} PRs · free hands ${free ?? '?'}${s.supplyVersion && s.supplyVersion.version !== s.version ? ` on ${s.supplyVersion.version} (${s.supplyVersion.reason})` : ''}`);
  } else if (pipeline !== null && pipeline < T.landsPerH && s.landsLastHour !== null && s.landsLastHour < T.landsPerH
      && (free === null || free > 0 || (s.readyCells !== null && s.readyCells < READY_PER_IDLE_HAND * Math.max(1, free))))
    add('ready-drought', `pipeline ${pipeline} PRs (ready ${land?.readyToLand} · awaiting pregate ${waiting.length}) < ${T.landsPerH}/h · free hands ${free ?? '?'} · ready cells ${s.readyCells ?? '?'}${s.supplyVersion && s.supplyVersion.version !== s.version ? ` on ${s.supplyVersion.version} (${s.supplyVersion.reason})` : ''} (want ≥ ${READY_PER_IDLE_HAND}× free hands)`);

  // Which target misses by more (relative)? Unmeasured counts as no gap — «?» is never a reason to act.
  const gap = (v: number | null, t: number) => v === null || t <= 0 ? 0 : Math.max(0, (t - v) / t);
  const landGap = gap(s.landsLastHour, T.landsPerH); const greenGap = gap(s.greensLastHour, T.greensPerH);
  const chain: 'green' | 'land' = !repairBlocked && greenGap > landGap ? 'green' : 'land';
  const LAND_ORDER: ConstraintKind[] = ['land-dead', 'conflict-backlog', 'hot-file-churn', 'land-slots', 'pregate-blind', 'pregate-wait', 'hands-frozen', 'ready-drought'];
  const order: ConstraintKind[] = chain === 'green' ? ['green-judge', 'green-linkage', ...LAND_ORDER] : [...LAND_ORDER, 'green-judge', 'green-linkage'];
  const forceActive = active.some(a => a.kind === 'land-dead' || a.kind === 'conflict-backlog' || a.kind === 'hands-frozen' || a.kind === 'ready-drought');
  const binding = landGap === 0 && greenGap === 0 && !forceActive
    ? { kind: 'on-target' as const, signal: `lands ${s.landsLastHour ?? '?'}/${T.landsPerH} · greens ${s.greensLastHour ?? '?'}/${T.greensPerH}` }
    : order.map(k => active.find(a => a.kind === k)).find((a): a is Constraint => !!a)
      ?? { kind: 'on-target' as const, signal: `below target (lands ${s.landsLastHour ?? '?'} · greens ${s.greensLastHour ?? '?'}) but no constraint signal fired — measure by hand (FEATURE-SHIP-ACCELERATION §1d)` };

  const safety: LeverAction[] = blind.map(r => {
    const other = s.pregateHosts.find(h => h !== r.host) ?? r.host;
    return { key: `tsc-rerun:${r.pr}:${r.head.slice(0, 12)}`, do: 'tsc-rerun', to: [...new Set([r.author ?? 'OP', 'OP'])],   // KPI-OWNERS 11-29: RES has no reader (ABSORBED_SEATS) — OP reads the re-run card with the author
      body: `[Throughput · tsc-blind] #${r.pr} @${r.head.slice(0, 12)} receipt on ${r.host}: tsc exit ${r.tscExit ?? 'none'} — no type verdict (OOM/kill). Re-run: pregate.py ${r.pr} --light --host ${other} (tsc heap 14GB). An empty tsc output or an exit outside 0/1/2 is a failure, never «clean».` };
  });
  const lever = leverFor(binding, s, { hot, waiting, judgeReady, judgeReadiness, judgeVerdictSummary, stuckHands, stuckCardOwners, nowMs, ceiling });
  return {
    at: s.now,
    measured: { lands: s.landsLastHour, greens: s.greensLastHour, targets: T, ceilingLandsPerH: ceiling, pipeline, tickMin: land?.avgTickMin ?? null, longestPhase: land?.longestPhase ?? null, ...(s.staleExcluded ? { staleExcluded: s.staleExcluded.length } : {}), ...(redRepairPrs.length ? { redRepairPrs } : {}) },
    chain,
    active,
    binding,
    lever,
    safety,
    throughputCards: s.throughputCards,
    hotFiles: hot,
    unmeasured: [...new Set(unmeasured)],
    ...(judgeReadiness ? { judgeReadiness } : {}),
    ...(judgeVerdictSummary ? { judgeVerdictSummary } : {}),
    ...(scope ? { cellLinkScope: scope } : {}),
    ...(stuckHands ? { stuckHands } : {}),
  };
}

function leverFor(b: Constraint, s: ThroughputSnapshot, x: { hot: { file: string; prs: number[] }[]; waiting: readonly { pr: number; sinceMin: number }[]; judgeReady: readonly { cell: string; prs: readonly number[]; readiness?: GreenTriageReadiness }[]; judgeReadiness?: GreenTriageReadinessCounts; judgeVerdictSummary?: JudgeVerdictSummary; stuckHands?: StuckHandsSummary; stuckCardOwners: StuckHandsSummary['byOwner']; nowMs: number; ceiling: number | null }): Lever {
  const row = LEVERS[b.kind]; const v = s.version ?? '<version>';
  const base = { id: row.id, actor: row.actor, owner: row.owner };
  switch (b.kind) {
    case 'green-judge': {
      const list = x.judgeReady.slice(0, 10);
      const ask = list.length > 0 && (s.judgesIdle?.length ?? 0) > 0;
      const vs = x.judgeVerdictSummary;
      const scopeNote = x.judgeReadiness
        ? `${list.length} verified-signable of ${x.judgeReadiness.candidates} candidates (unverified ${x.judgeReadiness.unverified} · blocked ${x.judgeReadiness.headMismatch + x.judgeReadiness.independentFail} excluded)`
        : `${list.length} cells are merged with a same-head receipt (green-triage a)`;
      const excludedParts: string[] = [];
      if (vs?.notSigned.length) {
        excludedParts.push(`지금 서명 제외(NOT_SIGNED): ${vs.notSigned.slice(0, 6).map(formatNotSignedItem).join(' · ')}`);
      }
      if (vs?.unverified.length) {
        excludedParts.push(`판정 미확인(서명 추정 금지): ${vs.unverified.slice(0, 6).map(formatUnverifiedItem).join(' · ')}`);
      }
      const excludedSuffix = excludedParts.length ? ` | ${excludedParts.join(' | ')}` : '';
      const whatBase = x.judgeReadiness
        ? `JUD reviews ${list.length} verified-signable cells (${x.judgeReadiness.candidates} candidates)`
        : `JUD signs ${list.length} green-triage (a) cells now`;
      return { ...base, what: `${whatBase}${excludedSuffix}`, commands: [`eln release checklist green-triage --version ${v}`, ...list.slice(0, 3).map(j => `eln release checklist evidence ${j.cell} --version ${v}   # then sign green (JUD)`)],
        doneWhen: `greens next hour ≥ ${Math.min(s.targets.greensPerH, list.length)}`,
        // IDLE-WITH-WORK-WAKE-ELS (11-29 07:3x): an info batch never opens a turn — with judges idle and cells waiting it is a
        // request (one turn now); a busy judiciary keeps the info batch for its next digest.
        // The key carries `:request`, so a batch already sent as info is asked once more when the judges sit idle on it.
        actions: [{ key: `jud-green-batch:${list.map(j => j.cell).join(',')}${ask ? ':request' : ''}`, do: 'jud-green-batch', to: ['JUDGE-BUTLER'],
          ...(ask ? { kind: 'request' as const } : {}),
          body: `[처리량 · 초록 묶음] ${v}: ${scopeNote} — sign them green now (same-head receipt ⊕ focused exit 0 or approved preexisting-only baseline exception ⊕ sim/test-universe evidence = green; veto only with a file:line): ${list.map(j => `${j.cell}(${j.prs.map(p => `#${p}`).join(',')})`).join(' · ')}${excludedSuffix}` }] };
    }
    case 'green-linkage':
      return { ...base, what: 'link the landed PRs to their cells (evidence add) and require «칸 닫음: <ID>» in PR bodies', commands: [`eln release checklist landed-but-yellow --version ${v}`, `eln release checklist evidence add <ID> 'PR #<N>' --version ${v}`],
        doneWhen: `lands without a cell ≤ half of the next hour's lands`, actions: [] };
    case 'land-dead':
      return { ...base, what: 'land graph is not landing — one tick + alarm (planner rule (d)); if every PR is refused with one class, fix the tool, not the PRs', commands: ['eln land graph tick --json', 'eln land graph status'],
        doneWhen: 'the tick lands ≥ 1 PR, or its refusal classes name who fixes what', actions: [] };
    case 'hot-file-churn': {
      const lane = new Set(x.hot.map(h => h.file));
      const targets = (s.openPrs ?? []).filter(p => !p.draft && p.files.some(f => lane.has(f)));
      const writerRules = liveWriterRules();
      return { ...base, what: `hot lane(s) ${x.hot.slice(0, 3).map(h => h.file).join(' · ') || '(repeat refusals)'}: every open PR in the lane merges origin/main now, then light pregate; one writer lane per hot file`,
        commands: ['git fetch origin && git merge origin/main   # in the PR worktree, then:', 'pregate.py <PR> --light --host minim5', '(new PRs on a hot file: wait for the lane — one open writer per hot file)'],
        doneWhen: 'no PR refused twice for churn in the next hour', actions: targets.map(p => {
          const writer = resolveWriterSeat({ pr: { body: p.body, headRef: p.headRefName } }, writerRules);
          return { key: `merge-main:${p.pr}:${p.head.slice(0, 12)}`, do: 'merge-main-request' as const, to: [writer.basis === 'fallback' ? (p.boardOwner || 'OP') : writer.seat],
            body: `[처리량 · 핫 파일 레인] #${p.pr} @${p.head.slice(0, 12)} shares ${p.files.filter(f => lane.has(f)).slice(0, 3).join(', ')} with PRs that keep bouncing (merge conflict / stale base). Merge origin/main into it NOW, then pregate.py ${p.pr} --light — the land graph lands churn victims first. Do not open another PR on these files until this one lands.` };
        }) };
    }
    case 'land-slots': {
      const nextSlots = Math.floor(s.land!.slots!) + 1;
      return { ...base, what: `consider raising land.graph.slots ${s.land!.slots} → ${nextSlots} (estimated ceiling ${x.ceiling ?? '?'}/h; target ${s.targets.landsPerH}/h); same-file PRs still land one per tick`, commands: [`eln config set land.graph.slots ${nextSlots}`],
        doneWhen: `lands/h ≥ ${s.targets.landsPerH}`, actions: [] };
    }
    case 'pregate-blind':
      return { ...base, what: 're-run the tsc-blind receipts on another host (safety cards sent)', commands: ['pregate.py <PR> --light --host <other host>'], doneWhen: 'every receipt of the hour has a tsc exit in 0/1/2', actions: [] };
    case 'pregate-wait': {
      // RES-MAINT-WINDOW-ON-BOARD: pregateHosts already drops reserved hosts (maintenance window) — none left = wait, never a
      // literal host that may be the one in its window.
      const host = freestHost(s.pregateHosts, s.receipts ?? [], x.nowMs);
      if (host === null) return { ...base, what: 'no pregate host routable now (every pregate host is reserved — maintenance window or health); waiting pregates stay queued until one returns', commands: ['eln route host pregate'],
        doneWhen: 'a pregate host is routable again', actions: [] };
      const heads = new Map((s.openPrs ?? []).map(p => [p.pr, p] as const));
      return { ...base, what: `route waiting pregates to ${host} (least used in 30 min)`, commands: [`pregate.py <PR> --light --host ${host}`],
        doneWhen: `median wait for a same-head receipt < ${PREGATE_WAIT_MIN} min`,
        actions: x.waiting.flatMap(w => { const p = heads.get(w.pr); return p ? [{ key: `pregate-route:${p.pr}:${p.head.slice(0, 12)}`, do: 'pregate-route' as const, pr: p.pr, head: p.head, writerBody: p.body, writerBranch: p.headRefName, to: [p.author || 'OP'],
          body: `[Throughput · pregate] #${p.pr} @${p.head.slice(0, 12)} has waited ${Math.round(w.sinceMin)} min for a same-head receipt — run: pregate.py ${p.pr} --light --host ${host} (least-used local host now).` }] : []; }) };
    }
    case 'hands-frozen': {
      const actions: LeverAction[] = x.stuckCardOwners.map(g => ({
        key: `stuck-decision:${g.owner}:${g.hands.join(',')}`,
        do: 'stuck-decision-card' as const,
        to: [g.owner],
        kind: 'request' as const,
        body: `[처리량 · 막힌 손 결정 카드] 막힌 손 ${g.count} · 대기 주인 ${g.owner} · 최장 대기 ${g.maxWaitMin}m (${g.hands.join(', ')}) — 사유: ${g.sampleReason}. 지금 결정하거나 만료/철회를 명시하세요.`,
      }));
      const topOwner = x.stuckCardOwners[0]?.owner ?? row.owner;
      return {
        ...base,
        actor: actions.length > 0 ? 'machine' : row.actor,
        owner: topOwner,
        what: x.stuckHands ? `${x.stuckHands.line} — 결정 카드 발송 및 ✋ 해소` : 'unfreeze the hands: answer each ✋ (resolve/reject) — a ban must name cells and an expiry',
        commands: (s.frozen ?? []).slice(0, 3).map(f => `eln msg hand ${f.msgId} resolve '<decision · which cells · until when>'`),
        doneWhen: 'frozen hands < 2 at the next checkpoint',
        actions,
      };
    }
    case 'conflict-backlog':
      return { ...base, what: 'TC reviews the landing repair queue and resolves or assigns blocked PR heads.',
        commands: ['eln land graph status'], doneWhen: 'Fewer than 20 open PR heads are skipped for merge conflicts.', actions: [] };
    case 'ready-drought':
      return { ...base, what: `supply: ≥ ${s.targets.landsPerH} PRs in the pipeline — harvest PASS drafts to ready, split the top P0 into ≤45-min cells`, commands: ['gh pr list --draft --limit 200 --json number,headRefOid   # drafts with a same-head PASS receipt → gh pr ready', `eln release checklist green-triage --version ${v}   # (c) supply rows`],
        doneWhen: `pipeline ≥ ${s.targets.landsPerH} and ready cells ≥ ${READY_PER_IDLE_HAND}× free hands`, actions: [] };
    case 'on-target':
      return { ...base, what: 'no lever — keep the rhythm', commands: [], doneWhen: '-', actions: [] };
  }
}

// ── execute ───────────────────────────────────────────────────────────────────────────────────────────────────────

/** One pregate card per resolved recipient per tick. Each action retains its own delivery key. */
interface PregateMailBatch {
  readonly recipient: string;
  readonly actions: LeverAction[];
}

const pregateRecipientKey = (action: LeverAction, recipient: string) => `${action.key}:to:${recipient}`;

export interface ThroughputActuators {
  /** Post one card (msg store) and return its id. */
  card(to: string, body: string, kind?: 'request'): Promise<string> | string;
  /** Route unseated PRs through GUARDIAN; null means this PR has a named writer. */
  routeUnseated?(action: LeverAction): Promise<{ launched: boolean; evidence: string } | { seat: string } | null> | { launched: boolean; evidence: string } | { seat: string } | null;
  /** Keys sent in the last 6 h (dedupe — one card per PR head per kind). */
  sentKeys(): ReadonlySet<string>;
  /** Keys sent before the six-hour window. */
  staleKeys?(): ReadonlySet<string>;
  record(row: Record<string, unknown>): void;
}

export interface ThroughputDid { readonly key: string; readonly status: 'did' | 'would' | 'skip' | 'failed'; readonly evidence: string }

/** Send the lever's machine actions and the safety cards (live only); shadow/manual → «would» lines. */
export async function executeThroughput(v: ThroughputVerdict, act: ThroughputActuators | null, stage: string): Promise<ThroughputDid[]> {
  const out: ThroughputDid[] = [];
  const all = [...v.safety, ...(v.lever.actor === 'machine' ? v.lever.actions : [])];
  const cap = Number.isSafeInteger(v.throughputCards) && v.throughputCards! >= 0 ? v.throughputCards! : 0;
  let remaining = cap;
  const batches = new Map<string, PregateMailBatch>();
  const queued = new Map<LeverAction, readonly string[]>();
  const queuedKeys = new Set<string>();
  const sent = act?.sentKeys() ?? new Set<string>();
  const stale = act?.staleKeys?.() ?? new Set<string>();
  for (const a of all) {
    let recipients = a.to;
    if (stage === 'live' && act?.routeUnseated && a.do === 'pregate-route') {
      try {
        const routed = await act.routeUnseated(a);
        if (routed && 'seat' in routed) recipients = [routed.seat];
        else if (routed !== null) {
          act.record({ at: v.at, key: a.key, do: a.do, desk: routed.evidence });
          out.push({ key: a.key, status: routed.launched ? 'did' : 'would', evidence: routed.evidence });
          continue;
        }
      } catch (e) { out.push({ key: a.key, status: 'failed', evidence: (e instanceof Error ? e.message : String(e)).slice(0, 160) }); continue; }
    }
    if (sent.has(a.key)) { out.push({ key: a.key, status: 'skip', evidence: 'sent in the last 6 h' }); continue; }
    if (stage === 'live' && act && stale.has(a.key)) {
      act.record({ key: a.key, outcome: 'no-effect-skip' });
      out.push({ key: a.key, status: 'skip', evidence: 'no effect after 6 h' });
      continue;
    }
    if (a.do === 'pregate-route' || a.do === 'tsc-rerun') {
      if (queuedKeys.has(a.key)) continue;
      recipients = [...new Set(recipients.map(to => to.toUpperCase()))];
      const pending = recipients.filter(to => {
        const key = pregateRecipientKey(a, to);
        return !sent.has(key) && !stale.has(key);
      });
      if (pending.length === 0) {
        out.push({ key: a.key, status: 'skip', evidence: 'no pending pregate recipients' });
        continue;
      }
      const cost = pending.filter(to => !batches.has(to)).length;
      if (cost > remaining) {
        out.push({ key: a.key, status: 'skip', evidence: v.throughputCards == null ? 'steward throughputCards unmeasured' : 'steward throughputCards exhausted' });
        continue;
      }
      remaining -= cost;
      queued.set(a, pending);
      queuedKeys.add(a.key);
      for (const to of pending) {
        const batch = batches.get(to) ?? { recipient: to, actions: [] };
        batch.actions.push(a);
        batches.set(to, batch);
      }
      continue;
    }
    if (recipients.length > remaining) { out.push({ key: a.key, status: 'skip', evidence: v.throughputCards == null ? 'steward throughputCards unmeasured' : 'steward throughputCards exhausted' }); continue; }
    remaining -= recipients.length;
    if (stage !== 'live' || !act) { out.push({ key: a.key, status: 'would', evidence: `${a.do} → ${a.to.join(',')}` }); continue; }
    try {
      const mails: string[] = [];
      for (const to of recipients) mails.push(String(await act.card(to, a.body, a.kind)));
      act.record({ at: v.at, key: a.key, do: a.do, to: recipients, mail: mails });
      out.push({ key: a.key, status: 'did', evidence: `${a.do} → ${recipients.join(',')}${a.kind ? ` [${a.kind}]` : ''} (mail ${mails.join(",")})` });
    } catch (e) { out.push({ key: a.key, status: 'failed', evidence: (e instanceof Error ? e.message : String(e)).slice(0, 160) }); }
  }
  if (stage !== 'live' || !act) {
    for (const [action, recipients] of queued) {
      out.push({ key: action.key, status: 'would', evidence: `${action.do} → ${recipients.join(',')}` });
    }
    return out;
  }

  const delivered = new Map<string, string>();
  const failures = new Map<string, string>();
  for (const { recipient, actions } of batches.values()) {
    const body = actions.map(action => action.body).join('\n\n');
    try {
      const kind = actions.some(action => action.kind === 'request') ? 'request' : undefined;
      delivered.set(recipient, String(await act.card(recipient, body, kind)));
    } catch (e) {
      failures.set(recipient, (e instanceof Error ? e.message : String(e)).slice(0, 160));
    }
  }
  for (const [action, recipients] of queued) {
    const mails = recipients.flatMap(to => delivered.has(to) ? [delivered.get(to)!] : []);
    if (mails.length === recipients.length) {
      act.record({ at: v.at, key: action.key, do: action.do, to: recipients, mail: mails });
      out.push({ key: action.key, status: 'did', evidence: `${action.do} → ${recipients.join(',')} (mail ${mails.join(',')})` });
      continue;
    }
    // Keep successful recipients out of the retry while leaving failed recipients eligible.
    for (const to of recipients) {
      const mail = delivered.get(to);
      if (mail !== undefined) act.record({ at: v.at, key: pregateRecipientKey(action, to), do: action.do, to: [to], mail: [mail] });
    }
    const evidence = recipients.flatMap(to => failures.has(to) ? [`${to}: ${failures.get(to)}`] : []).join('; ');
    out.push({ key: action.key, status: 'failed', evidence });
  }
  return out;
}

/** The board line (THROUGHPUT-NOW.md first line) — one line, both numbers, the binding constraint, the lever. */
export function boardLine(v: ThroughputVerdict): string {
  const n = (x: number | null) => x === null ? '?' : String(x);
  return `${v.at.slice(11, 16)}Z 착지 ${n(v.measured.lands)}/${v.measured.targets.landsPerH} · 초록 ${n(v.measured.greens)}/${v.measured.targets.greensPerH} · 묶는 병목 ${v.binding.kind} → ${v.lever.id} (${v.binding.kind === 'conflict-backlog' ? v.lever.owner : v.lever.actor === 'machine' ? '기계' : 'OP'})`;
}

/** The «처리량 제어» block (pulse table · `eln pulse next` · `eln pulse throughput`). */
export function renderThroughputBlock(v: ThroughputVerdict, did: readonly ThroughputDid[] = []): string {
  const lines = ['## 처리량 제어 (throughput controller)', boardLine(v),
    `측정: 착지 ${v.measured.lands ?? '?'}/h · 초록 ${v.measured.greens ?? '?'}/h · 착지 천장 ${v.measured.ceilingLandsPerH ?? '?'}/h · 틱 간격 ${v.measured.tickMin ?? '?'}분 · 가장 긴 단계 ${v.measured.longestPhase ? `${v.measured.longestPhase.name} ${v.measured.longestPhase.min}분` : '?'} · 파이프라인 ${v.measured.pipeline ?? '?'} PR${v.measured.staleExcluded ? ` (신선 PR 만 · 좀비 ${v.measured.staleExcluded} 제외)` : ''} · 따라간 사슬 ${v.chain}`,
    `묶는 병목: ${v.binding.kind} — ${v.binding.signal}`];
  const others = v.active.filter(a => a.kind !== v.binding.kind);
  if (others.length) lines.push(`함께 켜진 신호: ${others.map(a => a.kind).join(' · ')}`);
  if (v.binding.kind !== 'on-target') {
    lines.push(`${v.binding.kind === 'conflict-backlog' ? 'REPAIR ACTION' : v.lever.actor === 'op' ? 'OP NEXT ACTION' : '기계 지렛대'} ${v.lever.id} (${v.lever.owner}): ${v.lever.what}`, ...v.lever.commands.map(c => `  $ ${c}`), `  done when: ${v.lever.doneWhen}`);
  }
  if (v.judgeVerdictSummary?.notSigned.length) {
    lines.push(`지금 서명 제외 (NOT_SIGNED): ${v.judgeVerdictSummary.notSigned.map(formatNotSignedItem).join(' · ')}`);
  }
  if (v.judgeVerdictSummary?.unverified.length) {
    lines.push(`판정 미확인 (서명 추정 금지): ${v.judgeVerdictSummary.unverified.map(formatUnverifiedItem).join(' · ')}`);
  }
  if (v.cellLinkScope) {
    const c = v.cellLinkScope;
    const missing = c.missingBoards.length ? ` · 누락판 ${c.missingBoards.map(m => m.version).join(',')}` : '';
    const unknown = c.boardUnknown.length ? ` · 판불명 ${c.boardUnknown.length}` : '';
    lines.push(`연결 판 범위(${c.currentVersion ?? '?'} · 비교판 ${c.comparedBoards.join(',') || '없음'}${missing}): 현판연결 ${c.currentBoardLinked.length} · 타판연결 ${c.otherBoardLinked.length}(분모 제외) · 미귀속 ${c.unattributed.length} · 소스읽기실패 ${c.sourceReadFailed.length}${unknown} · 현판분모 ${c.currentBoardDenominator ?? '?'}`);
  }
  // RECIPE-BOOK — the lever id is the recipe id (graphs/recipes): the block names the recipe for the binding constraint.
  const recipe = recipeHintLine([{ source: 'pulse', value: v.binding.kind }, { source: 'pulse', value: v.lever.id }]);
  if (recipe) lines.push(recipe);
  for (const d of did) lines.push(`${d.status} ${d.key} (${d.evidence})`);
  if (v.measured.redRepairPrs?.length) lines.push(`수리 분류 (current-head RED): ${ids(v.measured.redRepairPrs)}`);
  if (v.hotFiles.length) lines.push(`핫 파일: ${v.hotFiles.slice(0, 5).map(h => `${h.file} ${h.prs.map(p => `#${p}`).join(',')}`).join(' · ')}`);
  if (v.stuckHands && v.stuckHands.total > 0) lines.push(v.stuckHands.line);
  if (v.unmeasured.length) lines.push(`unmeasured: ${v.unmeasured.join(', ')}`);
  return lines.join('\n');
}
