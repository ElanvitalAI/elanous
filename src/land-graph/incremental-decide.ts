/**
 * LAND-DECIDE-INCREMENTAL (0.4.3 P0):
 * Incremental decide cache + single-PR immediate re-decide after smart-merge / repair push.
 *
 * Instead of re-evaluating all ~250-300 open PRs every tick (which spent 5-6 min in `decide`),
 * a PR is re-decided ONLY when:
 *   1. It has no prior cached decision (`cache-miss`),
 *   2. Its head SHA changed (`head-changed`),
 *   3. Its base/draft/state/body/labels/files metadata changed (`meta-changed`),
 *   4. Its receipt or review/hold files changed (`receipt-changed` / `hold-changed`),
 *   5. `origin/main` moved AND touched at least one file of the PR (`main-touched-files`), or
 *   6. The repair lane has excluded the cached PR·head, or
 *   7. Its finisher job is active/just settled or re-evaluation was forced (`finisher-changed` / `forced`).
 *
 * Unchanged PRs reuse their cached pure decision in O(1) (0 git/ssh/disk scans).
 * When smart-merge / repair / finisher pushes a new head, `redecideSinglePr` immediately re-evaluates
 * ONLY that PR, appends a fresh `decision` row to `ledger.jsonl`, and updates `decide-cache.json`
 * so `eln land graph status` shows the new head within seconds instead of waiting for a full tick.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readExcludedRepairHeads } from '../kit/smart-merge/repair-lane.js';
import { security4Hits } from '../judge-butler/done-when.js';
import { landRefusalRecipient } from '../org/land-authority.js';
import { finishKindFor } from './finisher.js';
import {
  appendLedger,
  decide,
  fixFor,
  holdVerdict,
  landHome,
  readHolds,
  readLedgerIndex,
  refusalContext,
  reviewHoldOf,
  contractUnknownOf,
  repairOffClassDecision,
  stickyRefusal,
  type Action,
  type BaselineDiff,
  type Card,
  type Decision,
  type Facts,
  type LandDeps,
  type PrInfo,
  type Receipt,
  type RefusalClass,
} from './land-graph.js';
import { nextAction, type NextAction } from './red-receipt.js';

// Recompute decisions written before the shared review admission could clear a legacy functional refusal.
export const DECIDE_CACHE_SCHEMA = 'land-decide-cache/2';
export const DECIDE_CACHE_FILENAME = 'decide-cache.json';

export type DirtyReason =
  | 'cache-miss'
  | 'head-changed'
  | 'meta-changed'
  | 'receipt-changed'
  | 'hold-changed'
  | 'main-touched-files'
  | 'finisher-changed'
  | 'forced';

export interface DecideCacheEntry {
  readonly pr: number;
  readonly head: string;
  readonly base: string;
  readonly draft: boolean;
  readonly state: PrInfo['state'];
  readonly metaHash: string;
  readonly receiptFp: string;
  readonly holdFp: string;
  /** LAND-DECIDE-BUDGET-STARVATION: `holdFp` without the review-hold component (rh:…) — lets a review-only change skip a re-measure
   *  for a verdict a review cannot turn into a land (`decide_review_independent`). Absent on entries written before it = old rule. */
  readonly holdFpNoReview?: string;
  readonly mainSha: string | null;
  readonly action: Action;
  readonly cls?: RefusalClass;
  readonly why: string;
  readonly lane?: Decision['lane'];
  readonly decidedLand: boolean;
  readonly receipt: Receipt | null;
  readonly baselineDiff: BaselineDiff | null;
  readonly refusalCtx: string;
  readonly card?: Card;
  readonly decidedAt: string;
}

export interface DecideCacheFile {
  readonly schema: typeof DECIDE_CACHE_SCHEMA;
  readonly mainSha: string | null;
  readonly updatedAt: string;
  readonly entries: Record<string, DecideCacheEntry>;
}

export interface IncrementalDecideDeps {
  /** Current `origin/main` commit SHA (called once per tick); null = unknown (fail-safe: re-evaluate). */
  mainSha(): string | null;
  /** Files changed between `fromSha` and `toSha` on main; null = unreadable (fail-safe: mark dirty). */
  mainChangedFiles(fromSha: string, toSha: string): ReadonlySet<string> | null;
  /** Cheap O(1) fingerprint of this PR's receipts + review-results on disk (detects new receipts / reviews). */
  receiptFingerprint(pr: number, head: string): string;
  /** Optional cheap O(1) fingerprint of external JUD hold files for this PR·head. */
  holdFingerprint?(pr: number, head: string): string;
  /** LAND-DECIDE-BUDGET-MEMO: the changed files from every `fromSha` to `toSha` in ONE read of main's first-parent log (a sha it
   *  cannot place is left out → the per-sha `mainChangedFiles` answers it). Absent = one `git diff` per distinct sha (the old cost). */
  mainChangedFilesMany?(fromShas: readonly string[], toSha: string): ReadonlyMap<string, ReadonlySet<string>>;
}

/**
 * LAND-DECIDE-BUDGET-MEMO (12-09 16:3x 실측: 608 cache entries on 80 distinct main shas — budget-parked entries keep their old sha,
 * so every main move adds one more `git diff` spawn per tick · 80 serial diffs = 35 s at load 37, before any PR is measured):
 * fold main's first-parent log (`--format=@<sha> --name-only`, newest first) into «files changed since <sha>» for each wanted sha.
 * The union of per-commit files is a superset of the net diff (a file touched then reverted still counts) — a superset only ever
 * re-decides more, never skips a PR the diff would have flagged.
 */
export function mainChangedFilesFromLog(log: string, wanted: ReadonlySet<string>): Map<string, ReadonlySet<string>> {
  const out = new Map<string, ReadonlySet<string>>();
  if (!wanted.size) return out;
  const acc = new Set<string>();
  for (const raw of log.split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith('@')) {
      const sha = line.slice(1);
      if (wanted.has(sha) && !out.has(sha)) {
        out.set(sha, new Set(acc));
        if (out.size === wanted.size) break;
      }
      continue;
    }
    acc.add(line);
  }
  return out;
}

export interface IncrementalDecideStats {
  readonly evaluated: number;
  readonly reused: number;
  readonly mainSha: string | null;
  readonly reasons: Readonly<Partial<Record<DirtyReason, number>>>;
  readonly singlePrRedecided: number;
}

/** LAND-DECIDE-BUDGET-STARVATION observation (last-tick.json `remeasured`): the PRs a tick re-measured inline — why · previous verdict
 *  class · whether the verdict came out the same (a same-verdict re-measure is budget spent for nothing — the next cache rule to write). */
export interface DecideRemeasured {
  readonly sameVerdict: number;
  readonly rows: ReadonlyArray<{ readonly pr: number; readonly reason: DirtyReason; readonly prevCls: string | null; readonly cls: string | null; readonly same: boolean }>;
}

export interface SinglePrRedecideResult {
  readonly pr: number;
  readonly head: string;
  readonly action: Action;
  readonly cls?: RefusalClass;
  readonly why: string;
  readonly next?: NextAction;
  readonly trigger: string;
  readonly elapsedMs: number;
}

export const decideCachePath = (stateRoot: string): string => join(landHome(stateRoot), DECIDE_CACHE_FILENAME);

/** Deterministic hash of PR metadata that `decide()` inspects besides `head`. */
export function prMetaHash(pr: Pick<PrInfo, 'base' | 'draft' | 'state' | 'body' | 'labels' | 'files'>): string {
  const body = (pr.body ?? '').replace(/\r\n/g, '\n').trim();
  const labels = [...(pr.labels ?? [])].sort();
  const files = [...pr.files].sort();
  return createHash('sha256')
    .update(JSON.stringify([pr.base, pr.draft, pr.state, body, labels, files]))
    .digest('hex')
    .slice(0, 16);
}

/** Deterministic hold fingerprint combining `holds.json` entry and optional external JUD hold fingerprint. */
export function prHoldFingerprint(
  hold: { readonly reason: string; readonly by: string } | undefined,
  externalFp = '',
): string {
  return `${hold ? `${hold.by}:${hold.reason}` : ''}|${externalFp}`;
}

function repairExclusions(stateRoot: string): ReturnType<typeof readExcludedRepairHeads> {
  try { return readExcludedRepairHeads(stateRoot); }
  catch { return new Map(); } // Same fallback as the tick when repair state cannot be read.
}

function eligibleCacheEntries(stateRoot: string, entries: DecideCacheFile['entries']): DecideCacheFile['entries'] {
  const excluded = repairExclusions(stateRoot);
  if (!excluded.size) return entries;
  return Object.fromEntries(Object.entries(entries).filter(([, entry]) => !excluded.has(`${entry.pr}@${entry.head}`)));
}

export function readDecideCache(stateRoot: string): DecideCacheFile {
  const path = decideCachePath(stateRoot);
  if (!existsSync(path)) {
    return { schema: DECIDE_CACHE_SCHEMA, mainSha: null, updatedAt: '', entries: {} };
  }
  try {
    const raw = JSON.parse(readFileSync(path, 'utf8')) as Partial<DecideCacheFile>;
    if (raw.schema !== DECIDE_CACHE_SCHEMA || !raw.entries || typeof raw.entries !== 'object' || Array.isArray(raw.entries)) {
      return { schema: DECIDE_CACHE_SCHEMA, mainSha: null, updatedAt: '', entries: {} };
    }
    return {
      schema: DECIDE_CACHE_SCHEMA,
      mainSha: typeof raw.mainSha === 'string' ? raw.mainSha : null,
      updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : '',
      entries: eligibleCacheEntries(stateRoot, raw.entries),
    };
  } catch {
    return { schema: DECIDE_CACHE_SCHEMA, mainSha: null, updatedAt: '', entries: {} };
  }
}

export function writeDecideCache(stateRoot: string, cache: DecideCacheFile): void {
  mkdirSync(landHome(stateRoot), { recursive: true });
  const path = decideCachePath(stateRoot);
  const tmp = `${path}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmp, JSON.stringify({ ...cache, entries: eligibleCacheEntries(stateRoot, cache.entries) }));
  renameSync(tmp, path);
}

/** Atomically merge one PR's updated cache entry without clobbering concurrent entries for other PRs. */
export function mergeSinglePrCacheEntry(
  stateRoot: string,
  entry: DecideCacheEntry,
  mainSha: string | null,
  updatedAt: string,
): void {
  const current = readDecideCache(stateRoot);
  // A tick can checkpoint after a newer single-PR event has already committed.
  if (current.entries[String(entry.pr)]?.decidedAt > entry.decidedAt) return;
  writeDecideCache(stateRoot, {
    schema: DECIDE_CACHE_SCHEMA,
    mainSha: mainSha ?? current.mainSha,
    updatedAt,
    entries: { ...current.entries, [String(entry.pr)]: entry },
  });
}

/**
 * Determine whether a PR must be re-evaluated this tick (`DirtyReason`) or can reuse its cached decision (`null`).
 */
export function classifyPrDirtyReason(input: {
  readonly pr: Pick<PrInfo, 'number' | 'head' | 'base' | 'draft' | 'state' | 'files'>;
  readonly prev: DecideCacheEntry | undefined;
  readonly metaHash: string;
  readonly receiptFp: string;
  readonly holdFp: string;
  readonly mainSha: string | null;
  readonly mainChangedFiles: ReadonlySet<string> | null | (() => ReadonlySet<string> | null);
  readonly finisherChanged?: boolean;
  readonly forceDirty?: boolean;
  /** LAND-DECIDE-BUDGET-STARVE (12-09 실측: 156 of 291 dirty PRs were «main-touched», 47 of them on a verdict main cannot change):
   *  the previous verdict's classes a main move never changes (train-manager agent.yaml `decide_main_independent` — e.g. no-receipt ·
   *  pregate-red · review-must-fix). Such a PR is not re-measured just because main moved; a new head · receipt · review · hold still
   *  re-decides it. Absent / empty = every main move that touches its files re-decides (the old rule). */
  readonly mainIndependent?: ReadonlySet<string>;
  /** LAND-DECIDE-BUDGET-STARVATION (12-12 10:40Z tick: 6 of 32 re-measures were pregate-red PRs re-decided on «hold-changed» — a new
   *  review row of some head moved the review-hold fingerprint · 44504 alone 24.7 s): the previous verdict's classes a review / waiver
   *  never turns into a land (train-manager agent.yaml `decide_review_independent` — e.g. no-receipt · pregate-red). Such a PR is not
   *  re-measured when only the review-hold part of its hold fingerprint moved; an own hold · JUD hold · base · incident change still
   *  re-decides it. Needs `holdFpNoReview` on both sides — an entry without it keeps the old rule. */
  readonly reviewIndependent?: ReadonlySet<string>;
  readonly holdFpNoReview?: string;
}): DirtyReason | null {
  const { pr, prev } = input;
  if (!prev) return 'cache-miss';
  if (input.forceDirty) return 'forced';
  if (prev.head !== pr.head) return 'head-changed';
  if (prev.base !== pr.base || prev.draft !== pr.draft || prev.state !== pr.state || prev.metaHash !== input.metaHash) {
    return 'meta-changed';
  }
  // LAND-DECIDE-DRAFT-MAIN-INDEPENDENT (12-17 06:35Z: 51 of 81 re-measures were drafts dirty only by «main-touched-files» · 06:41Z: 44
  // of 96 by main / receipt / hold): decide() returns `skip · draft` before any receipt · hold · main fact, and a draft flip, a new head
  // or a state change is caught above — nothing below can change a draft's verdict.
  if (prev.draft && pr.draft) return null;
  if (prev.receiptFp !== input.receiptFp) return 'receipt-changed';
  if (prev.holdFp !== input.holdFp) {
    const reviewOnly = prev.cls !== undefined && !!input.reviewIndependent?.has(prev.cls)
      && prev.holdFpNoReview !== undefined && input.holdFpNoReview !== undefined && prev.holdFpNoReview === input.holdFpNoReview;
    if (!reviewOnly) return 'hold-changed';
  }
  if (input.finisherChanged) return 'finisher-changed';
  if (prev.mainSha !== input.mainSha) {
    if (prev.cls && input.mainIndependent?.has(prev.cls)) return null;
    if (input.mainSha === null || prev.mainSha === null) {
      return 'main-touched-files';
    }
    const changed = typeof input.mainChangedFiles === 'function' ? input.mainChangedFiles() : input.mainChangedFiles;
    if (changed === null) {
      return 'main-touched-files';
    }
    if (pr.files.length === 0 || pr.files.some((file) => changed.has(file))) {
      return 'main-touched-files';
    }
  }
  return null;
}

/**
 * Re-decide a single PR immediately (event-driven right after a smart-merge / repair / finisher push).
 * Appends a fresh `decision` row for `(pr.number, pr.head)` to `ledger.jsonl` and updates `decide-cache.json`
 * so `eln land graph status` projects the new head immediately without waiting for the next full tick.
 */
export function redecideSinglePr(
  d: Pick<
    LandDeps,
    'stateRoot' | 'mode' | 'receipt' | 'olderReceiptHead' | 'focused' | 'security' | 'terra' | 'baselineDiff' | 'judHold' | 'org' | 'cardSeat' | 'finisher' | 'incremental' | 'dry' | 'synthetic' | 'gateFixes' | 'reviewHold' | 'contractUnknown'
  >,
  pr: PrInfo,
  opts: { readonly trigger: string; readonly now?: Date; readonly mainSha?: string | null },
): SinglePrRedecideResult {
  const started = Date.now();
  const now = opts.now ?? new Date();
  const at = now.toISOString();
  const off = !d.synthetic && pr.state === 'OPEN' ? repairExclusions(d.stateRoot).get(`${pr.number}@${pr.head}`) : undefined;
  if (off) {
    const classified = repairOffClassDecision(off);
    return {
      pr: pr.number, head: pr.head, action: 'skip', cls: classified?.cls ?? 'merge-conflict',
      ...(classified ? { next: classified.next } : {}),
      why: off.why, trigger: opts.trigger, elapsedMs: Date.now() - started,
    };
  }
  const rows = readLedgerIndex(d.stateRoot).rows(!!d.synthetic);
  const holds = readHolds(d.stateRoot);
  const landedBefore = d.mode === 'live' && rows.some((r) => r.event === 'landed' && r.pr === pr.number);

  const ownHold = holdVerdict(holds[String(pr.number)], d.org).block;
  const jud = ownHold ? null : (() => { try { return d.judHold?.(pr.number, pr.head) ?? null; } catch { return null; } })();
  const hold = ownHold ?? (jud ? holdVerdict(jud, d.org).block : null);

  const receipt = d.receipt(pr.number, pr.head);
  const focused = receipt && receipt.focused.length && !(receipt.grade === 'L0' && receipt.focusedExit == null)
    ? d.focused(receipt)
    : null;
  const failing = !!focused && typeof focused === 'object' && ('swept' in focused ? focused.exit !== 0 : focused.fail > 0);
  const baselineDiff = failing && d.baselineDiff ? d.baselineDiff(pr.number, pr.head) : null;

  const facts: Facts = {
    pr,
    receipt,
    olderReceiptHead: receipt ? null : d.olderReceiptHead(pr.number, pr.head),
    focused,
    hold,
    security: d.security(pr.number, pr.head),
    ...(d.org ? { org: d.org } : {}),
    ...(receipt && d.terra && security4Hits(pr.files).length ? { terra: d.terra(pr.number, pr.head) } : {}),
    ...(baselineDiff ? { baselineDiff } : {}),
    ...(d.reviewHold ? { reviewHold: reviewHoldOf(d, pr, receipt) } : {}),
    ...contractUnknownOf(d, pr),
    landedBefore,
    ...(d.cardSeat ? { cardSeat: d.cardSeat } : {}),
  };

  let dec = decide(facts);
  const decidedLand = dec.action === 'land';
  const refusalCtx = refusalContext(pr, receipt, baselineDiff);
  const gateFixes = (() => { try { return d.gateFixes?.() ?? []; } catch { return []; } })();
  const { binding: gateRefusal } = stickyRefusal(rows, pr.number, pr.head, refusalCtx, gateFixes);
  if (dec.action === 'land' && gateRefusal) {
    dec = { action: 'refuse', cls: gateRefusal.cls!, why: `gate refused this head: ${gateRefusal.why ?? ''}` };
  }

  const redSteps = dec.cls === 'pregate-red' && receipt?.red ? receipt.red.failed.map((s) => s.name) : undefined;
  const fk = d.finisher
    ? finishKindFor(dec.cls, {
      why: dec.why,
      noBaselineInReceipt: !!receipt && !receipt.focusedBaseline,
      ...(pr.crossRepo || !pr.headRef ? { crossRepo: true } : {}),
      ...(redSteps && !receipt?.reusedFrom ? { redSteps, autofix: !!d.finisher.autofix } : {}),
    })
    : null;
  const next: NextAction | undefined = dec.action === 'land'
    ? undefined
    : dec.cls
      ? (nextAction(dec.cls, pr, { finisher: fk, landingOwner: landRefusalRecipient(d.org), fixTo: fixFor(dec.cls, pr).to }) ?? undefined)
      : { owner: 'land-graph', action: 'retry next tick' };

  const why = `${dec.why} · event: ${opts.trigger}`;
  if (!d.dry) {
    appendLedger(d.stateRoot, {
      at,
      mode: d.mode,
      pr: pr.number,
      head: pr.head,
      event: 'decision',
      action: dec.action,
      ...(dec.cls ? { cls: dec.cls } : {}),
      why,
      ...(dec.action === 'refuse' && gateRefusal?.autoMerge ? { autoMerge: true } : {}),
      ...(next ? { next } : {}),
      ...(d.synthetic ? { synthetic: true } : {}),
    });

    const inc = d.incremental;
    const mainSha = opts.mainSha !== undefined ? opts.mainSha : (inc ? (() => { try { return inc.mainSha(); } catch { return null; } })() : null);
    const receiptFp = inc ? (() => { try { return inc.receiptFingerprint(pr.number, pr.head); } catch { return ''; } })() : '';
    const externalHoldFp = inc?.holdFingerprint ? (() => { try { return inc.holdFingerprint!(pr.number, pr.head); } catch { return ''; } })() : '';
    const entry: DecideCacheEntry = {
      pr: pr.number,
      head: pr.head,
      base: pr.base,
      draft: pr.draft,
      state: pr.state,
      metaHash: prMetaHash(pr),
      receiptFp,
      holdFp: prHoldFingerprint(holds[String(pr.number)], externalHoldFp),
      mainSha,
      action: decidedLand ? 'land' : dec.action,
      ...(dec.cls ? { cls: dec.cls } : {}),
      why: dec.why,
      ...(dec.lane ? { lane: dec.lane } : {}),
      decidedLand,
      receipt,
      baselineDiff,
      refusalCtx,
      ...(dec.card ? { card: dec.card } : {}),
      decidedAt: at,
    };
    try {
      mergeSinglePrCacheEntry(d.stateRoot, entry, mainSha, at);
    } catch {
      /* fail-open: ledger row already stands; next full tick refreshes cache */
    }
  }

  return {
    pr: pr.number,
    head: pr.head,
    action: dec.action,
    ...(dec.cls ? { cls: dec.cls } : {}),
    why,
    ...(next ? { next } : {}),
    trigger: opts.trigger,
    elapsedMs: Date.now() - started,
  };
}

/**
 * LAND-DECIDE-BUDGET-STARVATION (12-12 10Z: 57 of 100 land-ledger decisions «decide budget 180 s spent» · 16 of 38 harvested fleet
 * PRs last read that verdict · 2 landed · a docs-only p0 (#45653) parked for hours): under a decide budget the pass measures the
 * cars that can land first, then the budget-parked tail (oldest park first · never starved), then the other re-measures, and the
 * cache hits last — a cache hit is never parked (it costs no re-measure), so its fixed per-PR cost must not eat the budget ahead of a
 * car that could land. Lower rank = decided earlier; the caller keeps the land order inside a rank.
 *   0 · could land: same head last decided «land» · a same-head GREEN receipt not already refused on this very receipt · docs only
 *   1 · budget-parked by an earlier tick
 *   2 · any other re-measure
 *   3 · cache hit (same head ⊕ receipt fingerprint · its verdict is reused unless a hold / main move re-decides it)
 */
export function decideBudgetRank(input: {
  readonly pr: Pick<PrInfo, 'number' | 'head' | 'draft'>;
  readonly prev: DecideCacheEntry | undefined;
  readonly receiptFp: string;
  readonly parked: boolean;
  readonly docsOnly: boolean;
  /** meta ⊕ main-dependence unchanged since the cached verdict (a hold-only move is still found by the pass · a car it parks is
   *  rank 1 next tick). Absent = true. */
  readonly unchanged?: boolean;
}): 0 | 1 | 2 | 3 {
  const { pr, prev, receiptFp } = input;
  const sameHead = !!prev && prev.head === pr.head;
  const green = receiptFp.includes(`g:${pr.number}-${pr.head.slice(0, 12)}`);
  if (sameHead && prev!.action === 'land') return 0;
  if (green && !(sameHead && prev!.action === 'refuse' && prev!.receiptFp === receiptFp)) return 0;
  if (input.docsOnly && !pr.draft) return 0;
  if (input.parked) return 1;
  if (sameHead && prev!.receiptFp === receiptFp && input.unchanged !== false) return 3;
  return 2;
}

/** LAND-DECIDE-BUDGET-STARVATION (#45701 review r1): the explicit held mark of a review-hold fingerprint (`rh:[heldMark, …]`) — decide
 *  reads it before the receipt, so it stays in `holdFpNoReview`. Unparseable = the whole fingerprint (re-measure on any move). */
export function reviewHeldPart(rhFp: string): string {
  if (!rhFp) return '';
  if (!rhFp.startsWith('rh:')) return rhFp;
  try {
    const v = JSON.parse(rhFp.slice(3)) as unknown;
    return Array.isArray(v) ? `rhheld:${JSON.stringify(v[0] ?? null)}` : rhFp;
  } catch { return rhFp; }
}
