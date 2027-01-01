import { mainReceiptStore, resolveMainReceiptProof, sweepMainReceiptReads } from '../land-graph/main-receipt-store.js';
import { readMainReceiptProof } from '../land-graph/main-receipt-proof.js';
import { mainReceiptBudget, type MainReceiptBudget } from '../land-graph/main-receipt-budget.js';
// 판정 집사 — helpers (fed-sim: 2 per agent = collector graph LLM 0 ⊕ capsule slot).
//   ① collector: for the merged PRs that yellow cells cite → landed head ⊕ files ⊕ same-head receipt ⊕ focused ⊕ Terra security.
//      Merged PRs never change, so head/files are cached per PR under the butler home (batched GraphQL).
//      JUDGE-GREEN-PR-BINDING: ⊕ title · body · head branch (same call · same cache) → the PR's own binding to cells
//      (src/land-graph/cell-link.ts prCellBinding) ⊕ its post-merge sweep cells. A cache row from before (no body) is read
//      again, at most `metaFetchPerTick` per call; until then the PR is unbound (never signs a cell).
//      JUDGE-GREEN-PR-BINDING-LEGACY: the binding is built by the kit's bindingOf (src/land-graph/pr-binding.ts) — the same
//      function green-triage uses — ⊕ the cells' evidence trail (`trail`) for a legacy PR's own-evidence basis.
//   ② capsule slot: a leased sub-agent that would PRODUCE missing evidence («영수 칸 → 영수 생성 판»). The capsule runner is not
//      on main yet → the default slot leases nothing and the cell stays «missing» with its exact step (the ✋ answer names it).
import { mainReceiptForLanded, type MainReceiptProof } from '../land-graph/receipt-rules.js';
import { joinSceneCovers } from '../kit/review-loop/proof.js';
import type { SceneCover } from '../kit/review-loop/proof.js';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { factsOfLanding, landingReaderOf, readMetaPr, writeMetaPr } from '../kit/pr-facts/meta-batch.js';
import { sceneIndexStamp } from '../kit/pr-facts/sign-cache.js';
import { join } from 'node:path';
import type { CellTrail, OwnCell } from '../land-graph/cell-link.js';
import { bindingOf, type PrBindingPolicy } from '../land-graph/pr-binding.js';
import { security4Hits, type CellIn, type PrFacts, type ReceiptFacts } from './done-when.js';
import { diffScenesOf, sceneDiffNames, loadSimEvidencePolicy, scenesInOwnDiff, scenesNamed, simSceneIndex, simTestsInReceipt, type SimEvidencePolicy } from '../kit/requirement-judge/sim-evidence.js';

import { budget, tickHasTime, TickBudgetExpired, withTickBudget } from '../kit/tick-clock/index.js';
import { writeTickRecord } from '../kit/tick-clock/progress.js';
import type { ImmutablePrFacts } from '../kit/pr-facts/envelope.js';
import { captureRuleReads, currentRuleReads, currentRuleRoot, invalidateRuleReads, policyDocuments, readsMatch, replayRuleReads, withRuleReads, type RuleReads } from '../kit/pr-facts/rule-reads.js';

/** `body` absent = a cache row from before JUDGE-GREEN-PR-BINDING (re-read) · null = the PR has no body. */
export interface PrMeta { readonly head: string | null; readonly files: readonly string[] | null; readonly title?: string; readonly body?: string | null; readonly headRef?: string | null;
  /** Last complete GitHub read of the landed PR text, in milliseconds. */
  readonly textReadAt?: number;
  readonly base?: string; readonly baseRef?: string; readonly state?: string; readonly reviewDecision?: string | null;
  readonly labels?: readonly string[]; readonly snapshot?: true; readonly changedFiles?: number; readonly additions?: number; readonly deletions?: number;
  /** SIM-SCENES-OWN-DIFF: the registered scene ids in the PR-own change lines of `ownScenesHead` (cached · a merged head never changes). */
  readonly ownScenes?: readonly string[]; readonly ownScenesHead?: string; readonly ownScenesScoped?: boolean;
  /** JUDGE-SCENE-FROM-PR-DIFF: the scenes the PR-own change registers under sim_evidence.scene_paths at `diffScenesHead` (cached). */
  readonly diffScenes?: readonly string[]; readonly diffScenesHead?: string; readonly diffScenesScoped?: boolean; readonly diffNames?: readonly string[];
  /** JUDGE-GREEN-ZERO-1209: the scene registry (`sceneIndexStamp`) the two cached scene sets were read against — a merged head
   *  never changes, but the registry does: a PR whose own pack row was not yet in the installed build's registry cached `[]`
   *  forever (#44562 · #44585 «PR diff 에 등록 장면 없음» for 14h while their scenes were registered). Absent = read again. */
  readonly ownScenesIndex?: string; readonly diffScenesIndex?: string; readonly diffScenesPolicy?: string;
  /** Git main used for the cached scene diff, when the reader supplies a basis. */
  readonly ownScenesMain?: string; readonly diffScenesMain?: string;
  /** JUDGE-READS-THE-FILES-THAT-LANDED: the landing commit on main against whose parent `files` was read (cached once per landed PR). */
  readonly filesLanding?: string; }

export type ReceiptIn = ReceiptFacts;
export interface CollectorDeps {
  /** A PR whose facts could not be read (live: one mail per PR and cause, kit/pr-facts/unread-report.ts). A batch goes on without it, but only when somebody is told here; a read for a signature still throws, which defers the cell. */
  readonly onSourceError?: (pr: number, cause: unknown) => void;
  /** Immutable git reads for main-measured receipts; absent fails closed. */
  readonly mainReceiptBudget?: MainReceiptBudget;
  readonly mainReceiptGit?: import('../git-fs/smart-run.js').GitRun;
  /** JUDGE-READS-THE-FILES-THAT-LANDED: changed files of `landingCommit` against its parent on main · null = unreadable (keep the PR-page list, and the cell for a person). */
  readonly landingFiles?: (pr: number, landingCommit: string) => readonly string[] | null;
  /** Only fresh reads publish. Capture the generation before reading any mutable evidence. */
  readonly signingCache?: ReturnType<typeof import('../kit/pr-facts/sign-cache.js').signingCache>;
  /** SECURITY-REVIEW-POST-LAND-ALIGN: is graphs/policies/security-review.yaml post-land now? (absent = no → the blocking rule) */
  readonly securityPostLand?: () => boolean;
  /** PRs merged on origin/main (number → merge sha). */
  readonly merged: ReadonlyMap<number, string>;
  /** The head that landed per the land-graph ledger («landed» rows). */
  readonly landedHead: (pr: number) => string | null;
  /** JUDGE-FACTS-LOCAL-BATCH: GitHub's head of a merged PR the ledger has no row for (the PR meta cache) · absent = ledger only.
   *  It fills `landedHead` of the facts, never `ledgerHead`: rules that ask for a ledger landing keep asking for one. */
  readonly mergedHead?: (pr: number) => string | null;
  /** A batch miss waits for the next window, including during the signing reread. */
  readonly deferMissingMeta?: boolean;
  readonly prMeta: (pr: number) => PrMeta | null;
  /** A receipt that counts for `head`: same head, or an older head reused by patch-id (land-graph-cli receipt · #40358). */
  readonly receipt: (pr: number, head: string) => ReceiptIn | null;
  /** What the PR's receipt folders look like now: the same mark = nothing new to ask `receipt` about. Absent = always asked. */
  readonly receiptMark?: (pr: number) => string;
  /** The newest GREEN receipt head ≠ `head` (only read when no receipt counts — names the refusal). */
  readonly olderReceiptHead?: (pr: number, head: string) => string | null;
  /** RECEIPT-VALIDITY: the delta verdict of that older receipt for `head` (judge-standards receiptValidity) — names the delta gate. */
  readonly envelope?: (pr: number, head: string, old: string | null, prefetch: boolean) => ImmutablePrFacts | undefined;
  readonly receiptDelta?: (pr: number, oldHead: string, head: string) => PrFacts['receiptDelta'];
  readonly security: (pr: number, head: string) => string[];
  /** JUD-LOOP-STANDARDS: the review verdict of `head` (the land graph's Terra read · security-4 paths only) · absent = none on file. */
  readonly contractReview?: (pr: number, head: string, supplies?: readonly SceneCover[], cellScope?: import('../kit/requirement-judge/contract-review.js').ReviewCellScope) => { reviewCoreClear: boolean; securityClear: boolean; reviewLeft?: readonly string[]; reviewCarriedFrom?: string; reviewCarryWhy?: string; reviewSceneAbsent?: readonly string[]; reviewOpenCore?: readonly string[]; reviewEdgeRuled?: PrFacts['reviewEdgeRuled']; reviewMarkedEdges?: PrFacts['reviewMarkedEdges']; reviewFirstRound?: PrFacts['reviewFirstRound'] };
  readonly terra?: (pr: number, head: string) => { readonly verdict: string } | null;
  readonly cacheDir?: string;
  /** JUDGE-GREEN-PR-BINDING: the release's cells (ids for the «칸»/title/branch match · `source` «PR #N» = registered from it). Absent → every PR unbound. */
  readonly cells?: ReadonlyArray<OwnCell & { readonly source?: string; readonly status?: string; readonly body?: string; readonly contract?: CellIn['contract'] }>;
  /** JUDGE-GREEN-PR-BINDING-LEGACY: a cell's evidence writes ⊕ the seats that held it (features.sqlite) · absent → no own-evidence basis. */
  readonly trail?: (cellId: string) => CellTrail | undefined;
  readonly policy?: PrBindingPolicy;
  /** Cells the PR's own post-merge sweep bound it to (land-graph cell-link.jsonl · pipelineCellsByPr). */
  readonly pipelineCells?: (pr: number) => readonly string[];
  /** SIM-SCENES-OWN-DIFF: the PR-own change lines of `head` (src/kit/smart-merge/delta.ts prDelta → ownChangeLines) · null = unreadable
   *  (the body's scenes stay required) · absent = the body's scenes as named. */
  readonly ownChange?: (pr: number, head: string) => string | null;
  /** When supplied, cached scene sets are usable only on this readable main. */
  readonly ownChangeMain?: () => string | null;
  /** Is a reading made against the main `then` still good for a PR whose landing commit is `landing`? Absent = only for the same main. */
  readonly ownChangeSettled?: (then: string, landing: string | undefined) => boolean;
  /** PR metas fetched per call (goal.yaml green_rules.pr_meta_fetch_per_tick) · absent = no cap. The same cap bounds the
   *  JUDGE-SCENE-FROM-PR-DIFF own-change reads per call (cached per merged head, so each PR is read once). */
  readonly metaFetchPerTick?: number;
  /** judging.yaml sim_evidence (scene_paths) · absent = the policy file. */
  readonly simPolicy?: SimEvidencePolicy;
  /** JUDGE-COLLECT-BUDGET: the wall-clock budget of one collect pass (agent.yaml collect_budget_sec · collect_carry_max_min).
   *  Absent = no budget (manual reads · the fresh read before a sign). */
  readonly budget?: CollectBudget;
  /** Root directory containing graphs/policies/{judging,judge-standards}.yaml for carried-fact rule checks. */
  readonly rulesRoot?: string;
}

/** JUDGE-COLLECT-BUDGET (대표 12-06 19:1x «감독 루프는 왜 또 고장»): 12-06 the butler's collect pass made ~5–10 serial git calls per
 *  cited merged PR (receipt identity · delta · own diff); at HQ load 120 one git call took ~1.3 s, so the pass alone ran past
 *  the 30-min sub-thread cap — 5 ticks killed in 2 h, no tick finished after 02:26Z, nothing signed. The pass now refreshes the
 *  stalest PRs first (never-read first) and, past `budgetMs`, carries each remaining PR's last collected facts (same landed
 *  head · younger than `carryMaxMs`). Facts are flushed as they are read, so a killed pass still makes progress. A carried fact
 *  never signs on its own: the sign step re-reads the cell's PRs fresh (ports.freshFacts · no budget). */
export interface CollectBudget {
  readonly budgetMs: number;
  /** Past this nothing is read — a PR with no carryable facts is left out of the view (read first next pass). */
  readonly hardBudgetMs: number;
  readonly carryMaxMs: number;
  /** The clock the budget reads (tests drive it) · absent = Date.now. */
  readonly clock?: () => number;
  /** One row per pass (observation): fresh reads · carried · never-read past the budget (still read) · elapsed. */
  readonly onPr?: (sub: { pr: number; index: number; total: number }) => void;
  /** `cached` = PRs served from the signing cache (head ⊕ land/review generation unchanged · refresh not yet due). */
  readonly onPass?: (row: { prs: number; fresh: number; carried: number; overBudgetFresh: number; deferred: number; cached: number; ms: number }) => void;
}

type StoredFacts = Omit<PrFacts, 'binding'>;
interface FactsRow { readonly at: number; readonly facts: StoredFacts; readonly rules?: RuleReads }
const FACTS_FILE = 'pr-facts.json';
const FLUSH_EVERY_MS = 20_000; // not-policy: how often a long pass persists its progress (a killed pass keeps what it read)

export interface ImmutableRead {
  own?: readonly string[] | null;
  diff?: readonly string[] | null;
  delta?: PrFacts['receiptDelta'];
  rules?: RuleReads;
}

interface ImmutableAttempt {
  facts: Map<string, ImmutableRead>;
  reread: boolean;
}

export function collectPrFacts(prs: Iterable<number>, d: CollectorDeps, attempt?: ImmutableAttempt): Map<number, PrFacts> {
  // JUDGE-COLLECT-BUDGET: the last collected facts per PR (only with a budget and a cache dir)
  const landingReader = landingReaderOf(d);
  const b = d.budget && d.cacheDir ? d.budget : null;
  const clock = b?.clock ?? Date.now; const t0 = clock();
  const mainLimit = d.mainReceiptBudget ?? mainReceiptBudget(clock);
  sweepMainReceiptReads(d.cacheDir, mainLimit);
  const mainRemaining = () => mainLimit.deadlineMs - mainLimit.clock();
  const hard = b ? budget('collect', { collect: b.hardBudgetMs / 1000 }, { clock, startedMs: t0 }) : undefined;
  const check = () => { if (hard && !tickHasTime()) throw new TickBudgetExpired(); };
  const cachePath = d.cacheDir ? join(d.cacheDir, 'pr-meta.json') : null;
  const cache: Record<string, PrMeta> = {};
  const metaOf = (pr: number): PrMeta | undefined => {
    const k = String(pr);
    if (k in cache) return cache[k];
    const m = cachePath ? readMetaPr(cachePath, pr) : undefined;
    if (m) cache[k] = m;
    return m;
  };
  const dirtyPrs = new Set<number>(); let fetches = 0; let diffReads = 0;
  let memoSim: SimEvidencePolicy | undefined; let memoSimReads: RuleReads | undefined;
  const out = new Map<number, PrFacts>();
  let sceneData: { index: ReturnType<typeof simSceneIndex>; stamp: string } | undefined;
  const factsPath = b ? join(d.cacheDir!, FACTS_FILE) : null;
  const explicitRulesRoot = d.rulesRoot ?? d.signingCache?.rulesRoot?.() ?? currentRuleRoot();
  const docs = b ? (() => { try { return policyDocuments(explicitRulesRoot ?? join(import.meta.dir, '../..')); } catch { return null; } })() : undefined;
  let stored: Record<string, FactsRow> = {};
  try { if (factsPath && existsSync(factsPath)) stored = JSON.parse(readFileSync(factsPath, 'utf8')) as Record<string, FactsRow>; } catch { stored = {}; }
  let factsDirty = false; let lastFlush = t0;
  // a row past the carry age or with changed/missing policy reads is never carried — dropped, so the file holds only the PRs still in play
  if (b) for (const [k, r] of Object.entries(stored)) if (!r || typeof r.at !== 'number' || t0 - r.at > b.carryMaxMs || (docs && !readsMatch(r.rules, docs))) { delete stored[k]; factsDirty = true; }
  const flush = (): void => {
    if (dirtyPrs.size && cachePath) { try { for (const pr of dirtyPrs) { const m = cache[String(pr)]; if (m) writeMetaPr(cachePath, pr, m); } dirtyPrs.clear(); } catch { /* cache only */ } }
    if (factsDirty && factsPath) { try { mkdirSync(d.cacheDir!, { recursive: true }); writeTickRecord(factsPath, stored); factsDirty = false; } catch { /* cache only */ } }
    d.signingCache?.flush();
    lastFlush = clock();
  };
  // Legacy rows could claim completion while a covering diff was quota-deferred. A stamped empty
  // diff is a real read; a nonempty stamped diff missing from the facts also needs rebuilding.
  const incompleteCover = (facts: StoredFacts, meta: PrMeta | undefined): boolean => {
    if (!d.ownChange || !facts.body?.includes('covers #') || facts.diffScenes || facts.diffReadFailed) return false;
    const index = sceneData?.index ?? simSceneIndex();
    const { stamp } = sceneData ??= { index, stamp: sceneIndexStamp(index) };
    return !meta || meta.diffScenesHead !== facts.landedHead || meta.diffScenesScoped !== true ||
      meta.diffScenesIndex !== stamp || !Array.isArray(meta.diffScenes) || meta.diffScenes.length > 0;
  };
  const pass = { fresh: 0, carried: 0, overBudgetFresh: 0, deferred: 0, cached: 0 };
  // SECURITY-REVIEW-POST-LAND-ALIGN: the security-review switch, read once per collect pass (absent probe = blocking rule).
  const readPostLand = () => { try { check(); return d.securityPostLand?.() === true; } catch { return false; } };
  const postLand = hard ? withTickBudget(hard, readPostLand) : readPostLand();
  // stalest first: never-read PRs, then the oldest read — a pass cut by the budget refreshes a different tail next time
  const order = [...new Set(prs)];
  // JUDGE-CACHE-MISS-UNCHANGED-HEAD (12-22 · 444 PRs · 236 fresh reads ≈ 436 s a pass while most heads had not moved for weeks):
  // PRs with activity (new · moved head · changed land/review ledger rows) are read first; an unchanged PR is served from the
  // signing cache (mutable evidence re-checked) and read fresh only once per pr_facts_cache.inactive_refresh_ticks passes.
  const sc = b ? d.signingCache : undefined;
  if (sc) sc.beginPass();
  const rank = { active: 0, due: 1, reuse: 2 } as const;
  const tiers = new Map<number, keyof typeof rank>();
  if (sc) for (const pr of order) { try { tiers.set(pr, sc.tier(pr, d)); } catch { tiers.set(pr, 'active'); } }
  const mainWaiting = (pr: number) => { const check = stored[String(pr)]?.facts.mainReceiptCheck; return check?.accepted === false && ['main-receipt-budget', 'main-receipt-read-too-long'].includes(check.reason) ? 0 : 1; };
  if (b) order.sort((x, y) => (rank[tiers.get(x) ?? 'active'] - rank[tiers.get(y) ?? 'active']) || mainWaiting(x) - mainWaiting(y) ||
    (stored[String(x)]?.at ?? -1) - (stored[String(y)]?.at ?? -1));
  for (const [offset, pr] of order.entries()) {
    b?.onPr?.({ pr, index: offset + 1, total: order.length });
    if (!d.merged.has(pr)) { out.set(pr, { pr, merged: false, landedHead: null, receipt: null, files: null, securityFindings: [], binding: null }); continue; }
    if (sc && tiers.get(pr) === 'reuse') {
      const hit = (() => { try { return sc.lookup(pr, d, false, 'collect'); } catch { return undefined; } })();
      if (hit && !!hit.securityPostLand === postLand && !incompleteCover(hit, metaOf(pr))) { out.set(pr, hit); pass.cached++; continue; }
    }
    let meta: PrMeta | undefined = metaOf(pr);
    if (b) {
      const over = clock() - t0 >= b.budgetMs || !hard?.hasTime() || !tickHasTime();
      const row = stored[String(pr)];
      const head = d.landedHead(pr); // carry only against the ledger's landed head — an unconfirmed head is read fresh (Terra #43107)
      if (over && row && !row.facts.mainReceiptProof && !(row.facts.mainReceiptCheck?.accepted === false && ['main-receipt-budget', 'main-receipt-read-too-long'].includes(row.facts.mainReceiptCheck.reason)) && head && row.facts.landedHead === head && clock() - row.at <= b.carryMaxMs && meta && meta.head === head && (!landingReader || !!factsOfLanding(row.facts, d.merged.get(pr)!, () => landingReader(pr, d.merged.get(pr)!))) && !incompleteCover(row.facts, meta) && docs && readsMatch(row.rules, docs)) {
        const own = !d.cells ? null : bindingOf(pr, meta, { cells: d.cells, ...(d.pipelineCells ? { pipeline: d.pipelineCells } : {}), ...(d.trail ? { trail: d.trail } : {}), ...(d.policy ? { policy: d.policy } : {}) });
        const { securityPostLand: _was, ...carried } = row.facts;
        out.set(pr, { ...carried, carried: true, binding: own, ...(postLand ? { securityPostLand: true } : {}) });
        pass.carried++;
        continue;
      }
      // past the hard budget nothing is read any more: a never-read PR stays out of this view (its cell waits a tick · the
      // stalest-first order reads it first next pass) — the pass itself always ends
      if (!hard?.hasTime() || !tickHasTime()) { pass.deferred++; continue; }
      pass.fresh++; if (over) pass.overBudgetFresh++;
      if (clock() - lastFlush >= FLUSH_EVERY_MS) flush();
    }
    const readFresh = () => {
      const simPolicy = () => {
        if (!memoSim) {
          const loaded = captureRuleReads(() => loadSimEvidencePolicy());
          memoSim = d.simPolicy ?? loaded.value; memoSimReads = loaded.reads;
        }
        replayRuleReads(memoSimReads!);
        return memoSim;
      };
      const publish = d.signingCache?.begin(pr, attempt ? 'sign' : 'collect', d.ownChangeMain, then => !!d.ownChangeSettled?.(then, d.merged.get(pr)));
      const ledgerHead = d.landedHead(pr);
      if (ledgerHead && meta?.head !== ledgerHead) meta = undefined;
      const needHead = !meta?.head || !meta.files;
      if ((needHead || meta?.body === undefined) && (needHead || d.deferMissingMeta || d.metaFetchPerTick === undefined || fetches < d.metaFetchPerTick)) {
        fetches++;
        const fetched = (() => {
          try {
            const row = d.prMeta(pr);
            return ledgerHead && row?.head !== ledgerHead ? null : row;
          } catch { return null; }
        })();
        if (fetched?.head && fetched.files) { meta = fetched; cache[String(pr)] = fetched; dirtyPrs.add(pr); } else meta = needHead ? (fetched ?? { head: null, files: null }) : meta;
      }
      check();
      if (d.deferMissingMeta && (!meta?.head || !meta.files || meta.body === undefined)) { pass.deferred++; return; }
      meta ??= { head: null, files: null };
      const landingCommit = d.merged.get(pr)!;
      const landedHead = ledgerHead ?? meta.head;
      check();
      const receipt = landedHead ? (() => { try { return d.receipt(pr, landedHead); } catch { return null; } })() : null;
      // A main-measured receipt can never substitute for an individual receipt on a
      // guarded PR-page path. Refuse it without reading main, even if the landing
      // might later prove clean; never use the unverified list to sign a cell.
      const guardedMainReceipt = !!receipt?.measuredOn && !!meta.files && security4Hits(meta.files).length > 0;
      let landingFilesUnread = false;
      if (!guardedMainReceipt && landingReader && meta.head && meta.files !== null && meta.filesLanding !== landingCommit) {
        const landed = (() => { try { return landingReader(pr, landingCommit); } catch { return null; } })();
        if (landed !== null) {
          meta = { ...meta, files: landed, filesLanding: landingCommit };
          cache[String(pr)] = meta;
          dirtyPrs.add(pr);
        } else {
          landingFilesUnread = true;
        }
      }
      const own = !d.cells ? null : bindingOf(pr, meta, { cells: d.cells, ...(d.pipelineCells ? { pipeline: d.pipelineCells } : {}), ...(d.trail ? { trail: d.trail } : {}), ...(d.policy ? { policy: d.policy } : {}) });
      let mainReceiptProof: MainReceiptProof | null | undefined;
      let mainReceiptReadWhy: string | undefined;
      let mainReceiptReadCommand: string | undefined;
      const mainPaths = meta.files ? security4Hits(meta.files) : ['unknown'];
      const boundCells = d.cells?.filter(c => own && [...own.declared, ...own.title, ...own.branch, ...own.pipeline].includes(c.id)) ?? [];
      const preflight = receipt?.measuredOn ? mainReceiptForLanded({ receipt, pr, head: landedHead!, cell: boundCells[0]?.id ?? '',
        cellContext: boundCells.map(c => `${c.id} ${c.title ?? ''}`).join(' '), securityPaths: mainPaths }) : undefined;
      // Excluded paths and cells keep their individual receipts; their main history is never read.
      if (receipt?.measuredOn && landedHead && d.mainReceiptGit && preflight && !preflight.accepted && preflight.reason === 'main-receipt-unmeasured') {
        const landedPrs = new Map([...d.merged].map(([n, commit]) => [commit, n]));
        const later = new Map<string, PrMeta | undefined>();
        const store = mainReceiptStore(d.cacheDir, [pr, landedHead, d.merged.get(pr)!, receipt.measuredOn]);
        let metadataFailed = false;
        const metadata = (commit: string) => {
          if (!later.has(commit)) { const n = landedPrs.get(commit); try { later.set(commit, n === undefined ? undefined : d.prMeta(n) ?? metaOf(n) ?? undefined); } catch { metadataFailed = true; later.set(commit, undefined); } }
          return later.get(commit);
        };
        let proof = store.proof;
        if (!proof && mainRemaining() <= 0) mainReceiptReadWhy = 'main-receipt-budget';
        else if (!proof) {
          const laterCommits = new Set<string>();
          proof = readMainReceiptProof(d.mainReceiptGit, pr, landedHead, d.merged.get(pr)!, receipt.measuredOn,
            commit => { laterCommits.add(commit); return {}; }, { clock: mainLimit.clock, remainingMs: mainRemaining, cachedRead: store.cachedRead, saveRead: store.saveRead,
              onFailure: (reason, command) => { mainReceiptReadWhy = reason; mainReceiptReadCommand = command; } }) ?? undefined;
          store.finish(proof ?? null, !proof && !mainReceiptReadWhy, [...laterCommits]);
        }
        if (proof) {
          for (const commit of store.laterCommits) metadata(commit);
          const resolved = resolveMainReceiptProof(proof, metadata);
          mainReceiptProof = metadataFailed ? null : resolved;
        }
      }
      const mainReceiptCheck = mainReceiptReadWhy ? { accepted: false as const, reason: mainReceiptReadWhy, ...(mainReceiptReadCommand ? { detail: mainReceiptReadCommand } : {}) } : receipt?.measuredOn ? mainReceiptForLanded({ receipt, pr, head: landedHead!, cell: boundCells[0]?.id ?? '', proof: mainReceiptProof,
        cellContext: boundCells.map(c => `${c.id} ${c.title ?? ''}`).join(' '), securityPaths: mainPaths }) : undefined;
      // An unavailable security check is not a clean result: route to JUD rather than auto-signing.
      check();
      const securityFindings = landedHead ? (() => { try { return d.security(pr, landedHead); } catch { return ['security check unavailable']; } })() : [];
      check();
      const olderReceiptHead = landedHead && !receipt && d.olderReceiptHead ? (() => { try { return d.olderReceiptHead!(pr, landedHead); } catch { return null; } })() : null;
      const key = JSON.stringify([pr, landedHead, olderReceiptHead]);
      const immutable = attempt?.facts.get(key) ?? {};
      if (attempt?.reread) {
        if (immutable.rules) replayRuleReads(immutable.rules);
        else invalidateRuleReads('memoized immutable facts have no recorded policy reads');
      }
      if (attempt && !attempt.reread) attempt.facts.set(key, immutable);
      check();
      const envelope = landedHead && !attempt?.reread ? d.envelope?.(pr, landedHead, olderReceiptHead, !attempt) : undefined;
      if (envelope) {
        if (envelope.rules) replayRuleReads(envelope.rules);
        else invalidateRuleReads('immutable facts have no recorded policy reads');
      }
      check();
      if (olderReceiptHead && landedHead && !attempt?.reread) {
        immutable.delta = envelope?.receiptDelta ?? (() => {
          try { return d.receiptDelta?.(pr, olderReceiptHead, landedHead) ?? null; } catch { return null; }
        })();
      }
      check();
      const receiptDelta = immutable.delta;
      // JUDGE-SIM-RECEIPT: the PR body's scene table · SIM-SCENES-OWN-DIFF (11-28 11:44Z): only the scenes the PR's OWN change
      // touches — a body that names other PRs' scenes in prose (a status line · a projection · a copied body) bound them too
      // («GRD-FUEL-ALL-DRY · JB-SIM-CARRY-MERGE 영수 없음» on #40715 · «C4·C6·GRD…» on SIM-RECEIPT-CARRY).
      const index = sceneData?.index ?? simSceneIndex();
      const { stamp } = sceneData ??= { index, stamp: sceneIndexStamp(index) };
      const basis = d.ownChangeMain ? (() => { try { return d.ownChangeMain!(); } catch { return null; } })() : undefined;
      const basisMatches = (main: string | undefined) => basis === undefined || (basis !== null && !!main && (main === basis || !!d.ownChangeSettled?.(main, landingCommit)));
      let ownText: string | null | undefined; // read once per PR per call (undefined = not read)
      const readOwn = (head: string): string | null => { check(); if (ownText === undefined) ownText = (() => { try { return d.ownChange!(pr, head); } catch { return null; } })(); return ownText; };
      const declaresCover = !!landedHead && meta.head === landedHead && !!meta.body?.includes('covers #');
      let scenes = meta.body ? scenesNamed(meta.body, index) : [];
      if (scenes.length && landedHead && d.ownChange) {
        const row = metaOf(pr);
        let own: readonly string[] | null = basisMatches(row?.ownScenesMain) && row?.ownScenesHead === landedHead && row.ownScenesScoped === true && row.ownScenesIndex === stamp && Array.isArray(row.ownScenes) ? row.ownScenes : null;
        if (attempt?.reread || !own) {
          if (!attempt?.reread) {
            const text = envelope?.ownScenes === undefined ? readOwn(landedHead) : null;
            immutable.own = envelope?.ownScenes ?? (text === null ? null : scenesInOwnDiff(text, index));
            if (immutable.own && row) { cache[String(pr)] = { ...row, ownScenes: immutable.own, ownScenesHead: landedHead, ownScenesScoped: true, ownScenesIndex: stamp, ...(basis ? { ownScenesMain: basis } : {}) }; dirtyPrs.add(pr); }
          }
          own = immutable.own ?? null;
        }
        if (!attempt?.reread) immutable.own = own;
        if (own) { const mine = new Set(own); scenes = scenes.filter(s => mine.has(s)); }
      }
      // JUDGE-SCENE-FROM-PR-DIFF (11-30 · GH-PROXY-LAYER-FU · HAND-NAME-GENERAL …): the body names no scene of its own → the scenes
      // the PR-own diff registers (pack row · expect key · scene code under sim_evidence.scene_paths) — read only by a sim criterion
      let diffScenes: readonly string[] = [];
      let diffNames: readonly string[] | undefined;
      let diffReadFailed = false;
      if ((!scenes.length || declaresCover) && landedHead && d.ownChange) {
        const row = metaOf(pr);
        const scenePolicy = simPolicy();
        const policyStamp = JSON.stringify([scenePolicy.scenePaths, scenePolicy.diffScenesMax]);
        let ds: readonly string[] | null = basisMatches(row?.diffScenesMain) && row?.diffScenesHead === landedHead && row.diffScenesScoped === true && row.diffScenesIndex === stamp && row.diffScenesPolicy === policyStamp && Array.isArray(row.diffScenes) ? row.diffScenes : null;
        if (basisMatches(row?.diffScenesMain) && row?.diffScenesHead === landedHead && row.diffScenesPolicy === policyStamp) diffNames = row.diffNames;
        if (attempt?.reread) {
          ds = immutable.diff ?? null;
          diffReadFailed = immutable.diff === null;
        } else if (!ds && (d.metaFetchPerTick === undefined || diffReads < d.metaFetchPerTick)) {
          diffReads++;
          const text = envelope?.diffScenes === undefined ? readOwn(landedHead) : null;
          ds = envelope?.diffScenes ?? (text === null ? null : diffScenesOf(text, index, simPolicy()));
          if (text !== null) diffNames = sceneDiffNames(text, simPolicy());
          if (ds && row) { cache[String(pr)] = { ...row, diffScenes: ds, diffNames, diffScenesHead: landedHead, diffScenesScoped: true, diffScenesIndex: stamp, diffScenesPolicy: policyStamp, ...(basis ? { diffScenesMain: basis } : {}) }; dirtyPrs.add(pr); }
          else if (!ds) diffReadFailed = true;
        }
        if (!attempt?.reread && (ds || diffReadFailed)) immutable.diff = ds;
        diffScenes = ds ?? [];
      }
      // JUDGE-SIM-TEST-IN-RECEIPT: the PR's own sim test files its same-head receipt's focused stage ran and passed
      // (JUDGE-MAIN-RED-NOT-BLOCKING: a focused stage red only on main-also failures passed · FOCUSED_PREEXISTING_ONLY)
      const simTests = receipt ? simTestsInReceipt(meta.files, receipt.focusedList, receipt.focused, receipt.focusedExit, simPolicy(), receipt.focusedBaseline) : [];
      check();
      const terraVerdict = landedHead && d.terra && meta.files && security4Hits(meta.files).length ? (() => { try { return d.terra!(pr, landedHead)?.verdict ?? null; } catch { return null; } })() : null;
      check();
      const review = landedHead ? d.contractReview?.(pr, landedHead) : undefined;
      check();
      const facts: PrFacts = { pr, merged: true, landedHead, ...(ledgerHead ? { ledgerHead } : {}), receipt, ...(receipt?.measuredOn ? { mainReceiptProof: mainReceiptProof ?? null, mainReceiptCheck } : {}), files: meta.files, ...(meta.filesLanding ? { filesLanding: meta.filesLanding } : {}), ...(landingFilesUnread ? { landingFilesUnread: true } : {}), securityFindings, ...review, binding: own, ...(terraVerdict ? { terraVerdict } : {}), ...(postLand ? { securityPostLand: true } : {}), ...(olderReceiptHead ? { olderReceiptHead } : {}), ...(receiptDelta ? { receiptDelta } : {}), ...(scenes.length ? { scenes } : {}), ...((!scenes.length || declaresCover) && diffScenes.length ? { diffScenes } : {}), ...(diffNames ? { diffNames } : {}), ...((!scenes.length || declaresCover) && diffReadFailed ? { diffReadFailed: true } : {}), ...(simTests.length ? { simTests } : {}), ...(meta.body !== undefined ? { body: meta.body } : {}), ...(meta.headRef !== undefined ? { headRef: meta.headRef } : {}) };
      out.set(pr, facts);
      // A quota-deferred diff is not a measured empty diff.
      const deferredCoverDiff = declaresCover && !!d.ownChange && immutable.diff === undefined;
      const rules = currentRuleReads();
      if (attempt && !attempt.reread) immutable.rules = rules ?? undefined;
      publish?.(facts, !deferredCoverDiff && !landingFilesUnread && (!d.ownChange || scenes.length > 0 || immutable.diff !== undefined));
      if (b && landedHead && !deferredCoverDiff && !landingFilesUnread && rules && docs && readsMatch(rules, docs)) { const { binding: _b, ...keep } = facts; stored[String(pr)] = { at: clock(), facts: keep, rules }; factsDirty = true; }
      else if (b && stored[String(pr)]) { delete stored[String(pr)]; factsDirty = true; }
    };
    try {
      const collect = () => withRuleReads(explicitRulesRoot, () => d.signingCache ? d.signingCache.track(readFresh) : readFresh());
      if (hard) withTickBudget(hard, collect);
      else collect();
    } catch (err) {
      if (!(err instanceof TickBudgetExpired)) {
        d.onSourceError?.(pr, err);
        if (attempt || !d.onSourceError) throw err;   // left out only when somebody hears it
        out.delete(pr);
      } else if (!hard) throw err;
      pass.deferred++;
    }
  }
  // Join after collection and publication; the derived clear must never enter a cache.
  joinSceneCovers(out, d, reread => {
    try { if (hard) withTickBudget(hard, reread); else reread(); }
    catch (err) { if (!(err instanceof TickBudgetExpired) || !hard) throw err; }
  }, check);
  flush();
  d.signingCache?.flush(!!b); // a budgeted pass saves now · sign-time reads save at most every 20 s
  if (b?.onPass) { try { b.onPass({ prs: out.size, ...pass, ms: clock() - t0 }); } catch { /* observation only */ } }
  return out;
}

export interface CapsuleTask { readonly kind: 'produce-evidence'; readonly cell: string; readonly missing: readonly string[]; readonly ttlMs: number }
export interface CapsuleSlot { lease(task: CapsuleTask): Promise<{ evidenceRef: string } | null> }
/** The capsule runner is not on main — the slot leases nothing (the body names the missing step instead). */
export const NO_CAPSULE: CapsuleSlot = { lease: async () => null };

