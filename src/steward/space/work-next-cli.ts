// `eln work next [--scope <space>] [--seat <seat>] [--json]` — live wiring for work-next.ts (ledger · ladder · activity clock).
import { liveSeatFit, liveSeatRoles, seatRuleOf } from '../../kit/seat-area/index.js';
import { extractDataPointer, formatDataPointerLine } from '../../kit/cell-data-pointer/index.js';
import { bindRestrictionRequest } from '../../kit/restriction-policy/restrictions.js';
import { workScopeOf } from '../../kit/seat-area/contract.js';
import { fileLearningStore } from '../../kit/work-pull/stimulus-learning.js';
import { recordFact } from '../../fed-state/ledger.js';
import { liveSeatUsage } from '../../fed-state/work-event.js'; // HAND-POOL-LEDGER-SCALE — runtime on the claim row
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { homedir, hostname } from 'node:os';
import { join } from 'node:path';
import { debug } from '../../debug/log.js';
import { elanousStateRoot } from '../../autopilot/state-paths.js';
import { reserveRepair } from '../../kit/work-pull/repair-reservation.js';
import { readRepairCellClaims } from '../../worker/assign.js';
import { effectiveInstanceRoot } from '../../instance/resolve.js';
import { readActiveIncident } from '../../ops/incident-mode.js';
import { loadFederationLadder } from '../../msg/hand-raise-ladder.js';
import { isJudgeRole } from '../../seat/hand-pool.js';
import { livePullRequiresDoneWhen } from '../../seat/seat-assign-wip1.js';
import { listChecklist, setItem, setWriterIf, swapOwnerIf } from '../../release-loop/checklist.js';
import { closedRepairDeps } from '../../kit/work-pull/closed-repair-live.js';
import { acquireLease, activeLease, fileLeaseStore, releaseLease, sweepSilent, writerLeaseSilenceMin, type CellWriterLease } from '../../nexus/cell-writer-lease.js';
import { claimCell, loadAssignPolicy, offerable } from '../../worker/assign.js';
import type { WorkingVersion } from '../../release-loop/working-version.js';
import { cellWaitOf, prDoneTodo, prNamesCell, type AuthorTree, type CellLanes, type CellWait } from './cell-wait.js';
import { autoParkOf, type AutoPark } from '../../kit/work-pull/autopark.js';
import { autoParkMarksPath, markAutoPark } from '../../kit/work-pull/autopark-live.js';
import { blockKindRefusal, freshPullHint, hasCoordinatorAuthority, livePullPolicy, openPrHolder, recentDeclaredPr, rosterRank, type BlockResolve } from '../../kit/work-pull/index.js';
import { blockWipRefusal, canonSeat, liveWriterPolicy, ownPrCells } from '../../kit/work-pull/seat-wip.js';
import { liveSeatWip } from '../../kit/work-pull/seat-wip-live.js';
import { liveWorkNext, liveWorkNextContext, type WorkNextContext } from '../../kit/work-pull/board-walk-live.js';
import { workNextJsonLine, workPullPrFactsNote } from '../../kit/work-pull/pr-facts-note.js';
import { authorOfBranch, type PrView } from './model.js';
import { liveBusyOf } from '../../kit/cell-busy/live.js';
import { claimRecheck } from '../../kit/work-pull/claim-recheck-live.js';
import { pullLedgerPath } from './sources.js';
import { type BoardCell, type WorkNextDeps } from './work-next.js';
import { appendDatedLedger } from '../../kit/audit-ledger/dated.js';
import { onHandWorkEnded, pullRowEvents, workEventFact } from '../../fed-state/work-event.js';
import { cellBlocksPath, readCellBlockRows, workBlock, type CellBlockRow } from './cell-block.js';
import { closeCellBlock, withCellBlockLedger } from '../../kit/work-pull/block-close.js';
import { unverifiedPathConflict } from '../../kit/work-pull/stale-pr-facts.js';
import { defaultMsgStorePath, openMsgStore, openMsgStoreReadOnly } from '../../msg/msg-store.js';
import { localHandModel } from '../../kit/work-pull/hand-model.js';
import { llmActivePool } from '../../kit/resource-facts/llm-pack.js';
import { activePoolModelAllowed } from '../../kit/resource-facts/llm-active-pool.js';
import { panesCachePath, readPanesCache } from '../../kit/work-pull/panes-cache.js';
import { PANES_CACHE_DEFAULT } from '../../kit/work-pull/policy.js';

function paneModel(seat: string, maxStaleMs: number): string | null {
  const hit = readPanesCache(panesCachePath(), Date.now());
  if (!hit || hit.ageMs > maxStaleMs) return null;
  const panes = (hit.body as { panes?: unknown }).panes;
  if (!Array.isArray(panes)) return null;
  const rows = panes.filter((p) => typeof p?.seat === 'string' && p.seat.trim().toUpperCase() === seat);
  if (!rows.length) return null;
  const models = rows.map((p) => typeof p.model === 'string' ? p.model.trim() : '');
  return models[0] && models.every((m) => m === models[0]) ? models[0] : null;
}

// HAND-MODEL-MIX — every claim door sets the hand model (seat/model-by-difficulty claimModelDirective · read at call time).
const claimModelDirective = (...a: Parameters<typeof import('../../seat/model-by-difficulty.js').claimModelDirective>) =>
  (require('../../seat/model-by-difficulty.js') as typeof import('../../seat/model-by-difficulty.js')).claimModelDirective(...a);

// BLOCK-CHURN-AT-DOOR — the PR writer policy (land-steward pack), read once per process.
let writerPolicyMemo: { p: ReturnType<typeof liveWriterPolicy> } | undefined;
const writerPolicy = (): ReturnType<typeof liveWriterPolicy> => (writerPolicyMemo ??= { p: liveWriterPolicy() }).p;

/** CELL-WRITER-LEASE-LEDGER — one nexus row per claim (seat · worktree · head · start). A second live seat refuses the claim.
 *  WORKER-UNIFY-ONE-DOOR — through the one door (src/worker/assign.ts claimCell): the row names worker ⊕ brain ⊕ host ⊕ door
 *  (`hand-pull` — DSP's claimFor rides this same pull). An unreadable door policy keeps the pre-door lease (no assignment). */
function noteCellWriterLease(version: string, cell: BoardCell, seat: string, takeOverFrom?: string): { ok: true } | { ok: false; holder: string } {
  const root = join(effectiveInstanceRoot(), 'nexus', 'cell-writer-leases.jsonl');
  const store = fileLeaseStore(root);
  const nowMs = Date.now();
  const silenceMin = writerLeaseSilenceMin();
  try { sweepSilent(store, nowMs, silenceMin); } catch { /* a sweep miss only delays the return */ }
  // WORK-NEXT-LEASE-PRECHECK — an orphan lease (work-next.ts leaseBinding) is closed for its holder before this seat acquires.
  if (takeOverFrom) { try { releaseLease(store, { version, cell: cell.id, seat: takeOverFrom, nowMs }); } catch { /* acquire below still refuses a live holder */ } }
  const worktree = process.env.ELANOUS_WORKTREE?.trim() || process.cwd();
  let head = 'unknown';
  try {
    const git = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: worktree, encoding: 'utf8', timeout: 5_000 });
    if (git.status === 0 && git.stdout.trim()) head = git.stdout.trim();
  } catch { /* head unknown still records the seat and worktree */ }
  const policy = assignPolicy();
  if (!policy) {
    const got = acquireLease(store, { version, cell: cell.id, seat, worktree, head, nowMs }, silenceMin);
    return got.ok ? { ok: true } : { ok: false, holder: got.holder.seat };
  }
  // the pull door has already filtered never-offer kinds (umbrella · decision) out of its candidates — the lease is the check here.
  const got = claimCell(store, {
    cell: { id: cell.id, version }, seat, worktree, head,
    assignment: { worker: seat, brain: process.env.ELANOUS_MODEL?.trim() || null, host: hostname(), door: 'hand-pull' },
  }, { nowMs, silenceMin, policy });
  return got.ok ? { ok: true } : { ok: false, holder: got.why === 'lease-held' ? got.holder : 'never-offer' };
}

let assignPolicyMemo: { p: ReturnType<typeof loadAssignPolicy> } | undefined;
const assignPolicy = (): ReturnType<typeof loadAssignPolicy> => (assignPolicyMemo ??= { p: loadAssignPolicy() }).p;

/** WORKER-UNIFY-ONE-DOOR — the door's offer rule over ONE read of the lease ledger per work-next call. */
function leaseHeldReader(version: string, nowMs: number): (cell: BoardCell, seat: string) => string | undefined {
  let rows: readonly CellWriterLease[] | undefined;
  let silenceMin = 0;
  return (cell, seat) => {
    const policy = assignPolicy();
    if (!policy) return undefined;
    if (rows === undefined) {
      try { silenceMin = writerLeaseSilenceMin(); rows = fileLeaseStore(join(effectiveInstanceRoot(), 'nexus', 'cell-writer-leases.jsonl')).read(); } catch { rows = []; }
    }
    const o = offerable({ id: cell.id, version }, { rows, nowMs, silenceMin, policy, asker: seat });
    return !o.ok && o.why === 'lease-held' ? o.holder : undefined;
  };
}

/** Sender of the block exception mail — the steward's own address (tick.ts STEWARD_SENDER). */
const BLOCK_MAIL_SENDER = 'ORCHESTRATOR';

/** The msg_messages columns the reply rule reads. */
export interface BlockReplyRow { readonly id: number; readonly sender: string; readonly recipient: string; readonly reply_to: number | null; readonly created_at: string; readonly refs_json?: string | null }

const refsOf = (row: BlockReplyRow): string[] => { try { const r = JSON.parse(row.refs_json ?? '[]') as unknown; return Array.isArray(r) ? r.map(String) : []; } catch { return []; } };

/** One open block to resolve: the cell, its block row, and the holder's board coordinator. */
export interface BlockReplyQuery { readonly cell: string; readonly block: CellBlockRow; readonly board: string }

/** The open PRs with their authors. Every cell of a walk asks for the same list, so it is made once per list and set of seats. */
let authored: { prs: readonly PrView[]; seats: ReadonlySet<string>; rows: Array<PrView & { author: string | null }> } | undefined;
const authoredPrs = (prs: readonly PrView[], seats: ReadonlySet<string>) => {
  if (authored?.prs !== prs || authored.seats !== seats) authored = { prs, seats, rows: prs.map((pr) => ({ ...pr, author: authorOfBranch(pr.branch, seats) })) };
  return authored.rows;
};

/**
 * When the awaited seat answered each open block (epoch ms), or undefined: the first mail FROM `on` after the block's
 * exception mail (id order) that answers it under `resolve` (graphs/policies/work-pull.yaml block.resolve_on): reply-to =
 * replies to the exception mail · cell-ref = its refs carry cell:<ID> · addressed-mail = goes to the holder / its board
 * coordinator (the pre-policy rule · default here). Structured (sender ⊕ id ⊕ reply_to ⊕ refs ⊕ recipient), over `rows`
 * already read. Pure; {@link blockRepliesAtMs} feeds it one query. (cell-touch reads the board, not mail — the caller.)
 */
export function firstBlockReplies(queries: readonly BlockReplyQuery[], rows: readonly BlockReplyRow[], resolve: readonly BlockResolve[] = ['reply-to', 'addressed-mail']): Map<string, number | undefined> {
  const bySender = new Map<string, BlockReplyRow[]>();
  for (const row of [...rows].sort((a, b) => a.id - b.id)) {
    const k = String(row.sender ?? '').toUpperCase();
    const list = bySender.get(k);
    if (list) list.push(row); else bySender.set(k, [row]);
  }
  const out = new Map<string, number | undefined>();
  for (const { cell, block, board } of queries) {
    const since = block.mailId ?? 0;
    const to = new Set([block.by.toUpperCase(), board.toUpperCase()]);
    const hit = (bySender.get(block.on.toUpperCase()) ?? []).find((r) => r.id > since && r.created_at >= block.at
      && ((resolve.includes('reply-to') && block.mailId !== undefined && r.reply_to === block.mailId)
        || (resolve.includes('cell-ref') && refsOf(r).includes(`cell:${cell}`))
        || (resolve.includes('addressed-mail') && to.has(String(r.recipient ?? '').toUpperCase()))));
    const at = hit ? Date.parse(hit.created_at) : NaN;
    out.set(cell, Number.isFinite(at) ? at : undefined);
  }
  return out;
}

/**
 * LAND10-SUPPLY (0.3.39 P0 · hands' `eln work next` hit the 30 s tool limit — ✋ #199671 · #199748): every open block's
 * reply in ONE msg-store read. It was one query per blocked cell, each a rowid range scan from the exception mail
 * (UPPER(sender) has no index) — ~100 ms × 263 open blocks = 12–26 s on a 201k-row store. Now: one created_at-indexed
 * read of the awaited seats' mails since the oldest block, the rule applied in memory ({@link firstBlockReplies}).
 */
export function blockRepliesAtMs(db: { query: (sql: string) => { all: (...params: Array<string | number>) => unknown[] } }, queries: readonly BlockReplyQuery[], resolve?: readonly BlockResolve[]): Map<string, number | undefined> {
  if (!queries.length) return new Map();
  const seats = [...new Set(queries.map((q) => q.block.on.toUpperCase()))];
  const oldest = queries.map((q) => q.block.at).reduce((a, b) => (b < a ? b : a));
  // refs_json only when the cell-ref rule reads it (a store without the column still answers reply-to / addressed-mail).
  const cols = `id, sender, recipient, reply_to, created_at${resolve?.includes('cell-ref') ? ', refs_json' : ''}`;
  const rows = db.query(`SELECT ${cols} FROM msg_messages WHERE created_at >= ?
    AND UPPER(sender) IN (${seats.map(() => '?').join(', ')})`).all(oldest, ...seats) as BlockReplyRow[]; // no ORDER BY id: it turns the created_at index search into a table scan · firstBlockReplies orders by id
  return firstBlockReplies(queries, rows, resolve);
}

/** One block's reply (the single-block form of {@link blockRepliesAtMs}). */
export function blockRepliedAtMs(block: CellBlockRow, board: string): number | undefined {
  const store = openMsgStoreReadOnly(defaultMsgStorePath());
  try { return blockRepliesAtMs(store.db, [{ cell: block.cell, block, board }]).get(block.cell); } finally { store.close(); }
}

/**
 * Per-child deadline for the two subprocess reads of `eln work next` (`eln side ls --json` · `gh pr list`). A read past it
 * fails like an unreadable source (panes → every owner counts as active, no lease is taken · PRs → every cell counts as
 * active, nothing is skipped) instead of holding a hand past its tool limit (the steward tick keeps the 60 s default).
 */
// 출처: #40619 — LAND10-SUPPLY: hands run `eln work next` under a 30 s tool limit; two reads stay well inside it.
export const WORK_NEXT_CHILD_TIMEOUT_MS = 8_000;

/**
 * The live deps of `eln work next` for `seat` — ONE wiring shared by the CLI and the TUI idle pull knock
 * (seat-work-pull.ts · KNOCK-USES-WORK-NEXT 11-25): ledger · ladder · activity clock · waits · blocks · priorityOrder.
 * `ctx` = the shared reads of a multi-board / multi-seat pull (absent = a fresh one for this call).
 */
export function liveWorkNextDeps(seatRaw: string, opts: { version?: string; now?: number; ctx?: WorkNextContext; stateRoot?: string } = {}): WorkNextDeps & { readonly prsNaming: (cell: BoardCell) => readonly number[] } {
  const seat = seatRaw.trim().toUpperCase();
  const ctx = opts.ctx ?? liveWorkNextContext(opts.now ?? Date.now());
  const now = ctx.now;
  // WORK-NEXT-AFTER-CUT — the working version (the next scheduled board once the current board's cut is done); --version wins.
  const working: WorkingVersion | null = opts.version ? null : ctx.working();
  const version = opts.version ?? working!.version;
  const { ladder, roles, pull } = ctx;
  const handPool = ctx.handPool;
  const namedModel = handPool?.model || null;
  const model = handPool ? namedModel ?? paneModel(seat, (pull.policy.panesCache ?? PANES_CACHE_DEFAULT).maxStaleMs) : null;
  const modelSource = model ? (namedModel ? 'hand' : 'pane') : undefined;
  const activePool = handPool ? llmActivePool() : null;
  const boardCells = (): readonly BoardCell[] => ctx.cells(version);
  const laneMap = (): CellLanes | undefined => ctx.lanes(version);
  // WIP-GUARD-AUTOPARK — the cell's own evidence PR ready ⊕ same-head green receipt (local facts only · cell-wait.ts autoParkOf).
  const parkOf = (cell: BoardCell): AutoPark | null => { const pf = ctx.parkFacts(); return pf ? autoParkOf(cell, pf) : null; };
  const waitOf = (cell: BoardCell): CellWait | null => {
    const f = ctx.waitFacts(); const l = laneMap();
    // Unknown PR/verdict facts cannot justify assigning or taking over a cell.
    if (!f) return 'awaiting-verdict';
    const named = f || l ? cellWaitOf(cell.id, { prs: f?.prs ?? [], receipts: f?.receipts ?? [], verdicts: f?.verdicts ?? [], ...(l ? { lanes: l } : {}) }) : null;
    if (named) return named;
    // WORK-NEXT-STALE-PR-SNAPSHOT-CLAIMABLE-ZERO — PR facts from an old snapshot file: a cell whose declared paths a listed PR
    // touches is unconfirmed (awaiting-verdict) · a cell no listed PR touches stays claimable.
    if (f.prFacts?.mode === 'unverified' && unverifiedPathConflict(cell, f.prs as readonly { number: number; files?: readonly string[] }[])) return 'awaiting-verdict';
    // A cell the gh-side facts call active (or cannot read) but whose evidence PR waits on the land line / judge is parked:
    // never offered to another hand, never the writer's WIP. Only when the gh facts do not name the cell's PR at all —
    // a PR they read as red / FAIL keeps the cell active.
    try { return f && f.prs.some((pr) => prNamesCell(pr, cell.id)) ? null : parkOf(cell)?.wait ?? null; } catch { return null; }
  };
  const prDone = (cell: BoardCell): string | null => { const f = ctx.waitFacts(); return f ? prDoneTodo(cell.id, f, authorTreeOf)?.line ?? null : null; };
  const blockOf = (cell: BoardCell) => ctx.blocks(version).stateOf(cell, seat, now);
  // pr-update progress: the latest update of an open PR naming the cell (the PR read above · unreadable → none).
  const prUpdatedMs = (cell: BoardCell): number | undefined => {
    const f = ctx.waitFacts();
    const t = (f?.prs ?? []).filter((pr) => prNamesCell(pr, cell.id)).map((pr) => Date.parse((pr as { updatedAt?: string }).updatedAt ?? '')).filter((x) => Number.isFinite(x));
    return t.length ? Math.max(...t) : undefined;
  };
  // BLOCK-CHURN-AT-DOOR ① — the caller's own open PRs (writer by the #40846 rule) and the board cells they name · unreadable → none.
  const ownPrs = (): readonly { pr: number; cell: string }[] => {
    try { return ownPrCells(seat, ctx.openPrs(), boardCells(), writerPolicy(), canonSeat); } catch { return []; }
  };
  let openPrNumsMemo: ReadonlySet<number> | null | undefined;
  const openPrNums = (): ReadonlySet<number> => {
    if (openPrNumsMemo !== undefined) return openPrNumsMemo ?? new Set();
    try { openPrNumsMemo = new Set(ctx.openPrs().map((pr) => pr.number)); } catch { openPrNumsMemo = null; }
    return openPrNumsMemo ?? new Set();
  };
  let landedPrsMemo: ReadonlySet<number> | undefined;
  const landedPrSet = (): ReadonlySet<number> => {
    if (landedPrsMemo !== undefined) return landedPrsMemo;
    const set = new Set<number>();
    try {
      const { readLedgerIndex } = require('../../land-graph/land-graph.js') as typeof import('../../land-graph/land-graph.js');
      for (const pr of readLedgerIndex(effectiveInstanceRoot()).landedHeads().keys()) {
        if (pr > 0) set.add(pr);
      }
    } catch { /* fail open */ }
    landedPrsMemo = set;
    return set;
  };
  const mergedPrCache = new Map<number, boolean>();
  let localLandedCtxMemo: {
    target: import('../../kit/gh-governor/open-pr-snapshot.js').SnapshotTarget;
    repo: string;
    policy: import('../../kit/gh-governor/index.js').GhGovernorPolicy;
    detect: typeof import('../../kit/gh-governor/open-pr-snapshot.js').detectLocalPrLanded;
  } | null | undefined;
  const localLandedCtx = () => {
    if (localLandedCtxMemo !== undefined) return localLandedCtxMemo;
    try {
      const gov = require('../../kit/gh-governor/index.js') as typeof import('../../kit/gh-governor/index.js');
      const snap = require('../../kit/gh-governor/open-pr-snapshot.js') as typeof import('../../kit/gh-governor/open-pr-snapshot.js');
      const { resolveGhTarget, liveGhTargetDeps } = require('./sources.js') as typeof import('./sources.js');
      const { snapshotTargetOf, DEFAULT_LATEST_CHECKOUT } = require('../../kit/work-pull/autopark-live.js') as typeof import('../../kit/work-pull/autopark-live.js');
      const policy = gov.liveGhGovernorPolicy();
      const target = snapshotTargetOf(resolveGhTarget(undefined, liveGhTargetDeps()));
      const repo = target.cwd && existsSync(target.cwd) ? target.cwd : DEFAULT_LATEST_CHECKOUT;
      localLandedCtxMemo = policy && existsSync(repo)
        ? { target, repo, policy, detect: snap.detectLocalPrLanded }
        : null;
    } catch { localLandedCtxMemo = null; }
    return localLandedCtxMemo;
  };
  /** `read` answers for a PR the merge history cannot tell (a short or unreadable history). */
  const mergedOf = (pr: number, read: (pr: number) => boolean | null): boolean => {
    if (mergedPrCache.has(pr)) return mergedPrCache.get(pr)!;
    if (landedPrSet().has(pr)) { mergedPrCache.set(pr, true); return true; }
    if (openPrNumsMemo !== null && openPrNums().has(pr)) { mergedPrCache.set(pr, false); return false; }
    const known = ctx.mergedPrs?.();
    if (known && (known.complete || known.prs.has(pr))) { const landed = known.prs.has(pr); mergedPrCache.set(pr, landed); return landed; }
    const merged = read(pr);
    if (merged === null) return false; // not known here: nothing to remember
    mergedPrCache.set(pr, merged);
    return merged;
  };
  // Asks the latest checkout, then GitHub (bounded per pull · MERGED is cached for good).
  const prMerged = (pr: number): boolean => mergedOf(pr, () => {
    let merged = false;
    try {
      const c = localLandedCtx();
      if (c) {
        const res = c.detect(c.target, pr, { stateRoot: effectiveInstanceRoot(), repo: c.repo, now: () => now, policy: c.policy });
        merged = res.ok && res.landed;
      }
    } catch { merged = false; }
    return merged || prClosed.merged(pr);
  });
  // `fileOnly` = the open PRs from the shared snapshot FILE, however old: a look never refreshes it.
  const overlapDoor = (fileOnly: boolean): NonNullable<WorkNextDeps['overlapAtClaim']> => {
    let cached: {
      map: import('../../kit/feature-overlap/index.js').OverlapMap;
      policy: import('../../kit/feature-overlap/index.js').OverlapPolicy;
      ops: import('../../kit/feature-overlap/claim-ops.js').OverlapOpsPolicy;
      featureContextOf: (pr: number) => import('../../kit/feature-map/index.js').FeatureContext | null;
    } | null | undefined;
    return (claimSeat: string, cell: BoardCell) => {
      try {
        if (cached === undefined) {
          const fo = require('../../kit/feature-overlap/index.js') as typeof import('../../kit/feature-overlap/index.js');
          const live = require('../../kit/feature-overlap/live.js') as typeof import('../../kit/feature-overlap/live.js');
          const co = require('../../kit/feature-overlap/claim-ops.js') as typeof import('../../kit/feature-overlap/claim-ops.js');
          const fm = require('../../kit/feature-map/index.js') as typeof import('../../kit/feature-map/index.js');
          const policy = fo.loadOverlapPolicy();
          const ops = co.loadOverlapOpsPolicy();
          // WORK-NEXT-GIT-SINGLE-FLIGHT — the claim-time map is git-free (snapshot files · ledgers · cached commit times):
          // per-PR diff / rev-parse / worktree reads ran on mshq for every remote hand's poll (12-02 load 150) · shared
          // per process for share_ttl_ms (FED-SNAPSHOT-SINGLE-FLIGHT · every walked board and every peeked seat).
          const root = effectiveInstanceRoot();
          const { snapshotTargetOf } = require('../../kit/work-pull/autopark-live.js') as typeof import('../../kit/work-pull/autopark-live.js');
          const { resolveGhTarget, liveGhTargetDeps } = require('./sources.js') as typeof import('./sources.js');
          const rows = fileOnly ? (require('../../kit/gh-governor/open-pr-snapshot.js') as typeof import('../../kit/gh-governor/open-pr-snapshot.js'))
            .readOpenPrSnapshotFile(root, snapshotTargetOf(resolveGhTarget(undefined, liveGhTargetDeps())))?.prs ?? []
            : ctx.openPrs().length === 0 && ctx.prFacts?.()?.mode === 'fresh' ? [] : undefined;
          const { map } = live.sharedLiveOverlapMap(fileOnly ? `${root}#file` : root, now, policy.shareTtlMs ?? 0, () => live.liveOverlapMap({ stateRoot: root, nowMs: now, policy, fetch: false, gitFree: true, ...(rows ? { openPrs: rows } : {}) }));
          const fmDeps = fm.liveFeatureDeps(rows ? { openPrs: () => rows } : {});
          const ctxCache = new Map<number, import('../../kit/feature-map/index.js').FeatureContext | null>();
          cached = {
            map,
            policy,
            ops,
            featureContextOf: (pr) => {
              if (!ctxCache.has(pr)) {
                try { ctxCache.set(pr, fm.featureContext(pr, fmDeps, fo.overlapPeersOf(map, pr))); } catch { ctxCache.set(pr, null); }
              }
              return ctxCache.get(pr) ?? null;
            },
          };
        }
        if (!cached) return undefined;
        const co = require('../../kit/feature-overlap/claim-ops.js') as typeof import('../../kit/feature-overlap/claim-ops.js');
        return co.assessClaimOverlap({
          cell: { id: cell.id, title: cell.title, doneCriterion: cell.doneCriterion ?? null, body: cell.body ?? null, ...(cell.refs ? { refs: cell.refs } : {}) },
          seat: claimSeat,
          map: cached.map,
          policy: cached.policy,
          ops: cached.ops,
          featureContextOf: cached.featureContextOf,
        });
      } catch {
        cached = null;
        return undefined;
      }
    };
  };
  const localReads: NonNullable<WorkNextDeps['localReads']> = (onUnknown) => {
    const stateOf = (pr: number) => { const s = prClosed.known(pr); if (s === 'unknown') onUnknown(pr); return s; };
    return { prMerged: (pr) => mergedOf(pr, () => { const s = stateOf(pr); return s === 'unknown' ? null : s === 'merged'; }), prClosed: (pr) => stateOf(pr) === 'closed', overlapAtClaim: overlapDoor(true) };
  };
  // LAND-REPAIR-CLOSED-PR-CLAIMABLE — CLOSED (unmerged) is read positively (gh, bounded per pull, terminal answers cached on
  // disk); a PR the open snapshot lists is never closed, and an unreadable answer is «not closed» (the pre-fix behaviour).
  const { prClosed, successorPrOf, closedConfirmed, closeObsoleteRepair } = closedRepairDeps({
    pullKey: ctx, version, seat, now,
    cachePath: join(effectiveInstanceRoot(), 'work-pull', 'closed-prs.json'),
    openPrs: () => ctx.openPrs(),
    stateOf: (pr, timeoutMs) => {
      const { resolveGhTarget, liveGhTargetDeps, ghJson } = require('./sources.js') as typeof import('./sources.js');
      const v = ghJson(['pr', 'view', String(pr), '--json', 'state'], resolveGhTarget(undefined, liveGhTargetDeps()), timeoutMs) as { state?: string };
      return typeof v?.state === 'string' ? v.state : null;
    },
  });
  const restrictionRequest = (() => {
    try { return { ok: true as const, bound: bindRestrictionRequest(join(import.meta.dir, '../../../graphs/policies/judging.yaml'), new Date(now)) }; }
    catch (error) { return { ok: false as const, error: error instanceof Error ? error.message : String(error) }; }
  })();
  const tabHeld = seat.startsWith('HAND-') && (require('../../kit/host-readiness/hand-tab.js') as typeof import('../../kit/host-readiness/hand-tab.js'))
    .recentTab(opts.stateRoot ?? effectiveInstanceRoot(), seat, now)?.state === 'quarantined';
  const out: WorkNextDeps & { readonly prsNaming: (cell: BoardCell) => readonly number[] } = {
    ownPrCells: ownPrs,
    prMerged,
    prClosed,
    successorPrOf,
    closedConfirmed,
    closeObsoleteRepair,
    localReads,
    openPrNumbers: openPrNums,
    ...(ctx.hostDisk ? { hostDisk: ctx.hostDisk } : {}),
    restrictionOf: (hand, cell) => tabHeld ? { version: 'GUARDIAN', ids: ['hand-tab'] } : restrictionRequest.ok
      ? { version: restrictionRequest.bound.version, ids: restrictionRequest.bound.matching({ hand, cell }).map((entry) => entry.id) }
      : { version: 'read-error', ids: [], error: restrictionRequest.error },
    // HAND-TAB-ONE-CONTRACT ⓒ — the open non-draft PRs naming a cell (pr-opened events · the context's PR read · unreadable → none).
    prsNaming: (cell) => (ctx.waitFacts()?.prs ?? []).filter((pr) => !pr.draft && prNamesCell(pr, cell.id)).map((pr) => pr.number),
    now: () => now,
    version,
    versionReason: working ? working.reason : 'explicit',
    ...(working && working.reason !== 'board' ? { versionLine: working.line } : {}),
    cells: boardCells,
    ...(ctx.crossVersionStatus ? { crossVersionStatus: ctx.crossVersionStatus } : {}),
    lanes: laneMap,
    policy: () => pull.policy,
    rosterRank: () => rosterRank(ctx.roster(), version),
    setWriter: (id, input) => setWriterIf(version, id, input),
    reserveRepair: pr => {
      const stateRoot = effectiveInstanceRoot();
      const lock = reserveRepair(stateRoot, pr);
      if (!lock) return null;
      const held = readRepairCellClaims({ stateRoot, nowMs: Date.now() }).claims.get(pr);
      if (held && held.seat !== seat) { lock[Symbol.dispose](); return null; }
      return lock;
    },
    noteLease: (cell, hand, opts) => noteCellWriterLease(version, cell, hand, opts?.takeOverFrom),
    leaseHeldBy: leaseHeldReader(version, now),
    leaseOf: (() => {
      // one read of the lease ledger per pull (WORK-NEXT-LEASE-PRECHECK) — the claim's own noteLease re-reads before writing
      let rows: ReturnType<ReturnType<typeof fileLeaseStore>['read']> | undefined;
      return (cell: BoardCell) => {
        rows ??= fileLeaseStore(join(effectiveInstanceRoot(), 'nexus', 'cell-writer-leases.jsonl')).read();
        const held = activeLease(rows, version, cell.id, Date.now());
        return held ? { seat: held.seat, startedAt: held.startedAt } : undefined;
      };
    })(),
    prUpdatedMs,
    busyOf: liveBusyOf(seat, version, now, ctx, opts.stateRoot),
    claimRecheck: claimRecheck({
      seat, version, now, ctx, policy: pull.policy, ...(opts.stateRoot ? { stateRoot: opts.stateRoot } : {}),
      newest: ctx.newestPrs ?? ((limit) => {
        const { resolveGhTarget, liveGhTargetDeps, ghJson, parsePrs } = require('./sources.js') as typeof import('./sources.js');
        return parsePrs(ghJson(['pr', 'list', '--state', 'open', '--limit', String(limit), '--json', 'number,title,headRefName,headRefOid,body,isDraft,updatedAt'],
          resolveGhTarget(undefined, liveGhTargetDeps()), WORK_NEXT_CHILD_TIMEOUT_MS));
      }),
    }),
    prProtected: (cell) => {
      try {
        const prs = ctx.openPrs();
        if (recentDeclaredPr(cell.id, prs, now, pull.policy)) return true;
        // ASSIGN-SINGLE-WRITER-AT-DOOR — an open PR (draft too) naming the cell from ANOTHER seat holds it (door.open_pr_hold_min).
        return openPrHolder(cell.id, seat, authoredPrs(prs, ctx.knownSeats()), now, pull.policy) !== undefined;
      }
      catch { return false; } // Unreadable PRs retain the pre-existing pull policy, rather than aborting work next.
    },
    // HAND-TAB-ONE-CONTRACT ⓐ ⊕ 3/3 (OP decision 11-29 «하나의 정의»): coordinator authority · judge side · home scope AND a
    // cell OWNER's scope (who may reclaim its stale cell) all read the ONE coordinator definition (`ladder` = the ladder ⊕
    // seat-roles.yaml) — a TC hand whose pane sits outside the TC workspace is reclaimed by TC hands, not OP's.
    scopeOf: (s) => ladder.parentOf(s).toUpperCase(),
    // HAND-TAB-ONE-CONTRACT — the caller pulls from its declared board (UX → UX · TC-H-* → TC wherever the pane sits), not
    // the els workspace it happens to sit in (11-29: UX resolved to «OP or the pool»). Unreadable roles = the ladder.
    homeScope: (() => { try { return workScopeOf(seat, liveSeatRoles().policy, ladder).scope; } catch { return ladder.parentOf(seat).toUpperCase(); } })(),
    lastActiveMs: (s) => { const active = ctx.active(); return active ? active.get(s) : now; },
    waitOf,
    prDone,
    swap: (id, input) => swapOwnerIf(version, id, input),
    // HAND-TAB-ONE-CONTRACT ⓒ — the one pull row every door writes (CLI · TUI knock · DSP · board walk; a peek writes
    // none) also writes the hand work events: a claim = `claimed`, a row naming waiting cells = check them for `pr-opened`.
    // HAND-MODEL-MIX — a claim row first sets the hand's model for the cell, so the claim event carries runtime AND model.
    parkOf,
    record: (row) => {
      // WIP-GUARD-AUTOPARK — one park line per cell ⊕ PR ⊕ head (the marks file dedupes the row every pull would repeat).
      if (row.outcome === 'auto-park' && !markAutoPark(autoParkMarksPath(effectiveInstanceRoot()), { at: String(row.at ?? new Date(now).toISOString()), seat, cell: String(row.cell), pr: Number(row.pr), head12: String(row.head12), wait: String(row.wait), owner: String(row.owner), ...(typeof row.readyAt === 'string' ? { readyAt: row.readyAt } : {}) })) return;
      if (model) row = { ...row, handModel: model, handModelSource: modelSource };
      if (handPool && !model && !handPool.unknownRecorded) {
        row = { ...row, handModel: 'unknown', event: row.event ?? 'model-unknown', reason: row.reason ?? 'The hand model is unknown, so active_pool allows this pull.' };
        handPool.unknownRecorded = true;
      }
      appendDatedLedger(pullLedgerPath(effectiveInstanceRoot()), `${JSON.stringify(row)}\n`);
      const claimed = row.outcome === 'claimed' && typeof row.cell === 'string' ? row.cell : null;
      const plannedModel = claimed ? claimModelDirective(seat, claimed, boardCells().find((c) => c.id === claimed), { root: effectiveInstanceRoot() })?.model : undefined;
      pullRowEvents(seat, row, out, { usage: (s) => { const u = liveSeatUsage(s); return plannedModel ? { ...(u ?? {}), model: plannedModel } : u; } });
    },
    // WORK-PULL-REACHES-ROSTER — coordinator authority from the ladder × policy `coordinator_depths` (HQ ⊕ coordinators).
    isCoordinator: (s) => hasCoordinatorAuthority(ladder.depthOf(s), pull.policy),
    // SEAT-AREA-GUARD — seat roles ⊕ areas through the one reader (kit/seat-area · graphs/policies/seat-roles.yaml).
    seatFit: (s, cell) => liveSeatFit()(s, cell),
    ...(handPool && activePool && model && !activePoolModelAllowed({ model }, activePool) ? {
      handCapacityReason: `Model ${model} cannot take a new cell under hands.yaml active_pool.`,
      newCellRefusal: (cell: BoardCell) => {
        try { if (readActiveIncident(opts.stateRoot ?? effectiveInstanceRoot())?.emergencyCells.includes(cell.id)) return null; } catch { /* no known emergency */ }
        return `Model ${model} cannot take a new cell under hands.yaml active_pool.`;
      },
    } : {}),
    // WORK-STIMULUS-PULL — per-(seat, area) skill reinforcement & contract thresholds from seat-roles.yaml.
    ...(() => {
      try {
        const sr = liveSeatRoles().policy;
        const th = seatRuleOf(seat, sr).rule.thresholds;
        return { seatRoles: sr, ...(th ? { seatThresholds: th } : {}) };
      } catch { return {}; }
    })(),
    // FEATURE-OVERLAP-AT-CLAIM ①② — read live overlap map + featureContext once lazily (fail-open if unreadable):
    // bundle same-seat overlaps, gate cross-seat overlaps as predecessors, demote over-WIP hot areas.
    overlapAtClaim: overlapDoor(false),
    stimulusCompletions: (s, area) => fileLearningStore(effectiveInstanceRoot()).count(s, area),
    isJudge: (s) => isJudgeRole(s, { parentOf: (x) => ladder.parentOf(x), roleOf: (x) => roles[x.toUpperCase()] }),
    priorityOrder: () => prependEmergencyIncidentCells(ctx.priority().order, opts.stateRoot ?? effectiveInstanceRoot()),
    hintOf: (cell) => freshPullHint((ctx.priority().hints ?? {})[cell.id], now),
    lend: (row) => debug.log('pool', 'lend', row),
    blockOf,
    // WORK-BLOCK-CLOCK ③ — which seat a skipped blocked cell waits on, and since when (work-next.jsonl skipped.blocked).
    blockInfo: (cell) => { const b = ctx.blocks(version).open.get(cell.id); return b ? { on: b.on, by: b.by, at: b.at } : undefined; },
    requireDoneWhen: livePullRequiresDoneWhen,
    resume: (cell, by) => {
      const block = ctx.blocks(version).open.get(cell.id);
      if (block) closeCellBlock(cellBlocksPath(effectiveInstanceRoot()), {
        disposition: 'close-only', blockAt: block.at,
        row: { op: 'resume', at: new Date(now).toISOString(), version, cell: cell.id, by, on: block.on },
      });
    },
  };
  return out;
}

export async function runWorkNextCli(opts: { scope?: string; seat?: string; version?: string; json?: boolean; ctx?: WorkNextContext; write?: (line: string) => void }): Promise<number> {
  const out = opts.write ?? console.log;
  const { resolveSeatId } = await import('../../tui/seat-mail-boot.js');
  const localSeat = (process.env.ELANOUS_TRACK ?? resolveSeatId(process.cwd()) ?? '').trim().toUpperCase();
  const seat = (opts.seat ?? localSeat).trim().toUpperCase();
  if (!seat) { console.error('work next: no seat (run from seats/<SEAT>, set ELANOUS_TRACK, or pass --seat)'); return 2; }
  // SUBAGENT-WIP-INVISIBLE — a seat waiting on its own live subagents (this host's registry) continues: exit 4, never a claim.
  const { liveSeatWaitingOn, waitingOnLine } = await import('../../worker/waiting-on-children.js');
  const waiting = liveSeatWaitingOn(seat);
  if (waiting && waiting.waitingOn > 0) {
    const line = waitingOnLine(waiting);
    recordFact({ type: 'work', seat, state: 'continue', source: 'work-next' });
    out(opts.json ? JSON.stringify({ code: 4, line, waitingOn: waiting.waitingOn, childIds: waiting.childIds }) : line);
    return 4;
  }
  // WORK-NEXT-CURRENT-BOARD-FIRST — the working board first, the next scheduled boards only when it has 0 claimable.
  // WORK-NEXT-NO-SIDE-LS-CHILD — owners' activity: the shared pane file, refreshed in process when older than panes.ttl_s.
  if (!opts.ctx) {
    const { primePanes } = await import('../../kit/work-pull/panes-cache.js'); const { livePullPolicy: lp, PANES_CACHE_DEFAULT } = await import('../../kit/work-pull/policy.js');
    await primePanes(lp().policy.panesCache ?? PANES_CACHE_DEFAULT);
  }
  const pullStartedMs = Date.now();
  const forwardedModel = process.env.ELANOUS_REMOTE_HOST ? process.env.ELANOUS_HAND_MODEL : undefined;
  const model = forwardedModel !== undefined
    ? forwardedModel.trim() === '-' ? null : forwardedModel.trim() || null
    : seat === localSeat ? localHandModel() : null;
  const walkCtx = { ...(opts.ctx ?? liveWorkNextContext(pullStartedMs)), handPool: { model, unknownRecorded: false } };
  const result = liveWorkNext(seat, { ...(opts.version ? { version: opts.version } : {}), ...(opts.scope ? { scope: opts.scope } : {}), ctx: walkCtx });
  // HAND-TAB-ONE-CONTRACT ⓒ — a claim's `claimed` event is written by the pull row (liveWorkNextDeps record · every door);
  // empty / continue stay pull outcomes here.
  if (result.code !== 0) recordFact({ type: 'work', seat, state: result.code === 3 ? 'empty' : 'continue', ...('cell' in result ? { cell: result.cell.id } : {}), source: 'work-next' });
  // DEV-REVIEW-COMMON: a claim starts cell-review@1 ⊕ pre-impl@1 on the claimed cell — detached, the hand never waits for it
  // (graphs/policies/dev-review.yaml cell_review.max_block_ms · once per criterion text · results on the board ⊕ dev-review ledger).
  // CLI-LAZY-IMPORT — the review web (LLM judge · ~1,900 modules) loads only on a real claim; «일감 0» / continue never pays for it.
  if (result.code === 0 && 'cell' in result && result.cell) {
    try { (await import('../../kit/dev-review/live.js')).onWorkClaimed(result, result.version); } catch { /* review never blocks a claim */ }
  }
  // PREDICTIVE-PREFETCH (0.4.7): consume/discard any prefetched bundle for the chosen cell and pre-bundle next candidate context.
  let prefetchHitLine: string | null = null;
  let prefetchedRecallLine: string | null = null;
  if (result.code === 0) {
    try {
      const pf = await import('../../kit/predictive-prefetch/live.js');
      const candidates = pf.boardCellsToPrefetchCandidates(walkCtx.cells(result.version), result.version);
      const pref = pf.consumeOrPrepareWorkPrefetchLive({
        stateRoot: elanousStateRoot(),
        handSeat: seat,
        chosenCellId: result.cell.id,
        candidates,
        ...(result.cell.owner ? { preferredOwner: result.cell.owner } : {}),
      });
      if (pref.evaluation.outcome === 'hit') {
        prefetchHitLine = `⚡ [prefetch hit · bundle ready · est -${pref.evaluation.savedLatencyMs}ms · kpi ${(pref.kpi.hitRate * 100).toFixed(0)}%]`;
        const hint = pref.consumedBundle?.context.recallHints.find((h) => !h.startsWith('pointer:'));
        if (hint) prefetchedRecallLine = hint;
      }
    } catch { /* predictive prefetch never blocks a claim */ }
  }
  // PRINCIPLES-LINT claim stage (구현 전 점검) — the one principles checker on the claimed cell; a finding here is a line the
  // hand reads before it starts (the policy's claim column is warn · the cell door already refuses new violations).
  let principleLines: string[] = [];
  if (result.code === 0) {
    try {
      const { principlesDoor } = await import('../../kit/principles-lint/live.js');
      const c = result.cell as import('../../release-loop/checklist.js').ChecklistItem;
      principlesDoor('claim', { subject: 'cell', id: c.id, contract: c.contract, doneCriterion: c.doneCriterion, goalText: [c.title, c.body, c.doneCriterion].filter(Boolean).join('\n'), ...(c.owner ? { owner: c.owner } : {}), ...(c.kind ? { kind: c.kind } : {}), ...(c.dispatchKind ? { dispatchKind: c.dispatchKind } : {}), ...(c.doneProof ? { doneProof: c.doneProof } : {}) },
        { warn: (line) => { principleLines.push(line); } });
    } catch { principleLines = []; /* the claim never waits on the checker */ }
  }
  // LAND-SMART-MERGE-NOT-REFUSE ③ (DSP · assignment): predict the cell's hot files onto the ONE overlap record (kit/feature-overlap
  // hot-record) and give the hand one brief line — «registry → auto-merged» or «semantic risk → land after #N». Never blocks.
  let hotLine: string | null = null;
  if (result.code === 0) {
    try {
      const hr = await import('../../kit/feature-overlap/hot-record.js');
      const { predictedPaths } = await import('../../kit/feature-overlap/live.js');
      const { hotFileSets } = await import('../../kit/smart-merge/registry-merge.js');
      const c = result.cell as { id: string; title?: string; body?: string; doneCriterion?: string | null };
      const sets = hotFileSets();
      const root = effectiveInstanceRoot();
      const cellPaths = predictedPaths([c.title, c.body, c.doneCriterion].join('\n'));
      const { dispatchOverlap } = await import('../../kit/feature-overlap/inventory.js');
      const brief = dispatchOverlap(root).brief({ files: cellPaths }, null).trim();
      const p = hr.dspPredict(hr.readHotRows(root), { cell: c.id, seat, cellPaths, hot: sets.hot, registries: sets.registries }, new Date());
      if (p) hr.appendHotRow(root, p.row);
      hotLine = brief || p?.line || null;
    } catch { hotLine = null; /* the prediction never blocks a claim */ }
  }
  // MODEL-BY-DIFFICULTY: a claim sets the hand's model for the cell (applied at its next turn start · same tab) — written by the
  // claim row (HAND-MODEL-MIX · every door); here only its line, computed now if this result is not a fresh claim row.
  const modelLine: string | null = result.code === 0 ? claimModelDirective(seat, result.cell.id, result.cell, { root: effectiveInstanceRoot() })?.line ?? null : null;
  const pointerLine: string | null = result.code === 0 ? formatDataPointerLine(extractDataPointer(result.cell)) : null;
  // WORK-NEXT-STALE-PR-SNAPSHOT-CLAIMABLE-ZERO ⓒ — a degraded / unreadable open-PR read is named in the answer and leaves one
  // ledger row (gh-governor/work-pull-pr-facts.jsonl) for GATE-DESK ⊕ GUARDIAN: the snapshot producer needs a restart / backoff look.
  const prFactsNote = workPullPrFactsNote(walkCtx, seat, result.code);
  if (opts.json) out(workNextJsonLine(hotLine ? { ...result, overlap: hotLine } : result, prFactsNote, walkCtx));
  else {
    out(result.line);
    if (pointerLine) out(pointerLine);
    if (result.versionLine) out(`(${result.versionLine})`);
    if (result.tried.length > 1 && result.code !== 3) out(`(board ${result.version} — ${result.versionReason ?? 'fallthrough'})`);
    if (modelLine) out(modelLine);
    for (const line of principleLines) out(`⚠ ${line}`);
    if (hotLine) out(`🔥 ${hotLine}`);
    if (prefetchHitLine) out(prefetchHitLine);
    if (result.code === 3 && result.breakdown) out(`(${result.breakdown})`);
    if (prFactsNote) out(`(${prFactsNote})`);
    if (result.code === 0 && result.lentTo) out(`(pool.lend — borrowed into ${result.lentTo}; you return to the pool when the cell closes)`);
    if (result.code === 0 && result.waiting?.length) out(`(handed to land line: ${result.waiting.join(' · ')} — the land line takes the receipt and the main merge; you come back only if it is refused)`);
    // RECIPE-REACH — every hand (eln · agy · Claude Code) reads this output: prefer pre-action recall hints on prefetch hit,
    // else resolve live signals ⊕ this result line (kit/recipe-book/live · fail-open).
    try { out(prefetchedRecallLine ?? (await import('../../kit/recipe-book/live.js')).liveRecipeReachLine({ text: result.line, door: true })); } catch { /* fail-open */ }
  }
  return result.code;
}

// PR-DONE — the author's local worktree of a PR branch (pregate's AUTHOR_TREE_DIRTY lookup: repo.git worktree list).
let worktrees: Map<string, string> | null = null;
function authorTreeOf(branch: string): AuthorTree | null {
  // WORK-NEXT-GIT-SINGLE-FLIGHT — worktree list ⊕ status ⊕ rev-list per PR-done cell ran in every hand's poll: one shared
  // read per branch per TTL (kit/git-read-cache · author_tree).
  try {
    const kit = require('../../kit/git-read-cache/index.js') as typeof import('../../kit/git-read-cache/index.js');
    return kit.sharedRead(`author-tree:${branch}`, { ttlMs: kit.gitReadTtlMs('author_tree') }, () => authorTreeRead(branch));
  } catch { return authorTreeRead(branch); }
}
function authorTreeRead(branch: string): AuthorTree | null {
  const repo = join(homedir(), 'elanous-hq', 'repo.git');
  if (!worktrees) {
    worktrees = new Map();
    const r = spawnSync('git', ['-C', repo, 'worktree', 'list', '--porcelain'], { encoding: 'utf8', timeout: 10_000 });
    let cur: string | null = null;
    for (const l of (r.status === 0 ? r.stdout : '').split('\n')) {
      if (l.startsWith('worktree ')) cur = l.slice(9);
      else if (l.startsWith('branch ') && cur) worktrees.set(l.slice(7).replace('refs/heads/', ''), cur);
    }
  }
  const path = worktrees.get(branch);
  if (!path || !existsSync(path)) return null;
  const status = spawnSync('git', ['-C', path, 'status', '--porcelain'], { encoding: 'utf8', timeout: 10_000 });
  if (status.status !== 0) return null;
  const ahead = spawnSync('git', ['-C', path, 'rev-list', '--count', `origin/${branch}..HEAD`], { encoding: 'utf8', timeout: 10_000 });
  return { path, dirty: status.stdout.trim().length > 0, unpushed: ahead.status === 0 ? Number(ahead.stdout.trim()) || 0 : 0 };
}

// ── federation.priorityOrder — the OP pulse's ranking of pool P0 work (demo P0 · main red · landing bottleneck …) ──
// A small ledger the OP pulse rewrites each pulse; `eln work next` reads it on every call. Unreadable/absent = [] (P0 by
// version then age) — a broken ledger never blocks a claim.
function prependEmergencyIncidentCells(order: readonly string[], stateRoot: string): string[] {
  let active: ReturnType<typeof readActiveIncident> = null;
  try { active = readActiveIncident(stateRoot); }
  catch { active = null; }
  if (!active || active.emergencyCells.length === 0) return [...order];
  const seen = new Set<string>();
  const merged: string[] = [];
  for (const id of [...active.emergencyCells, ...order]) {
    if (!seen.has(id)) {
      seen.add(id);
      merged.push(id);
    }
  }
  return merged;
}

export const priorityOrderPath = (root: string): string => join(root, 'steward', 'priority-order.json');

export interface PullHint { readonly seat: string; readonly until: string; readonly by?: string }

export function readPriorityOrder(root: string): { order: string[]; at?: string; by?: string; hints?: Record<string, PullHint> } {
  try {
    const path = priorityOrderPath(root);
    if (!existsSync(path)) return { order: [] };
    const raw = JSON.parse(readFileSync(path, 'utf8')) as { order?: unknown; at?: unknown; by?: unknown; hints?: unknown };
    const order = Array.isArray(raw.order) ? raw.order.filter((x): x is string => typeof x === 'string' && !!x.trim()).map((x) => x.trim()).slice(0, 32) : [];
    const hints: Record<string, PullHint> = {};
    if (raw.hints && typeof raw.hints === 'object') {
      for (const [cell, h] of Object.entries(raw.hints as Record<string, unknown>)) {
        const v = h as { seat?: unknown; until?: unknown; by?: unknown };
        if (typeof v?.seat === 'string' && typeof v.until === 'string') hints[cell] = { seat: v.seat, until: v.until, ...(typeof v.by === 'string' ? { by: v.by } : {}) };
      }
    }
    return { order, ...(typeof raw.at === 'string' ? { at: raw.at } : {}), ...(typeof raw.by === 'string' ? { by: raw.by } : {}), ...(Object.keys(hints).length ? { hints } : {}) };
  } catch { return { order: [] }; }
}

// OP-PULL-HINT (11-27 · OP-PUSH-BUDGET: the OP planner sent 27 [SEAT-ASSIGN] mails in one burst at 15:24Z — CEO: «OP stops
// direct-assign; reorder with eln work priority»). The planner raises a cell in priorityOrder and hints it to an idle hand;
// the hand claims it on its next `eln work next`. A hint lives one work-pull lease.
// 출처: LEASE_MINUTES (45 · work-next.ts) — a hint older than one lease is stale.
export const PULL_HINT_TTL_MIN = 45;

/** Raise `entries` to the front of priorityOrder (deduped, ≤32) and hint each cell to its seat. Expired hints drop. */
export function addPullHints(root: string, entries: readonly { cell: string; seat: string }[], by: string, nowMs: number): { order: string[]; hints: Record<string, PullHint> } {
  const cur = readPriorityOrder(root);
  const until = new Date(nowMs + PULL_HINT_TTL_MIN * 60_000).toISOString();
  const hints: Record<string, PullHint> = {};
  for (const [cell, h] of Object.entries(cur.hints ?? {})) if (Date.parse(h.until) > nowMs) hints[cell] = h;
  for (const e of entries) hints[e.cell] = { seat: e.seat.toUpperCase(), until, by: by.toUpperCase() };
  const order = [...new Set([...entries.map((e) => e.cell), ...cur.order])].slice(0, 32);
  const row = { order, at: new Date(nowMs).toISOString(), by: by.toUpperCase(), hints };
  const path = priorityOrderPath(root);
  mkdirSync(join(root, 'steward'), { recursive: true });
  writeFileSync(`${path}.tmp`, `${JSON.stringify(row)}\n`);
  renameSync(`${path}.tmp`, path);
  debug.log('pool', 'pull-hint', { by: row.by, cells: entries.map((e) => `${e.cell}→${e.seat}`) });
  return { order, hints };
}

export function runWorkPriorityCli(entries: readonly string[], opts: { clear?: boolean; by?: string; json?: boolean }): number {
  const root = effectiveInstanceRoot();
  const path = priorityOrderPath(root);
  if (entries.length || opts.clear) {
    const order = opts.clear ? [] : entries.flatMap((e) => e.split(',')).map((e) => e.trim()).filter(Boolean).slice(0, 32);
    const prior = readPriorityOrder(root).hints; // a manual reorder keeps the planner's pull hints
    const row = { order, at: new Date().toISOString(), by: (opts.by ?? process.env.ELANOUS_TRACK ?? 'OP').toUpperCase(), ...(prior ? { hints: prior } : {}) };
    mkdirSync(join(root, 'steward'), { recursive: true });
    writeFileSync(`${path}.tmp`, `${JSON.stringify(row)}\n`);
    renameSync(`${path}.tmp`, path);
    debug.log('pool', 'priority-order', row);
  }
  const now = readPriorityOrder(root);
  if (opts.json) console.log(JSON.stringify(now));
  else console.log(now.order.length ? `priorityOrder (${now.by ?? '?'} · ${now.at ?? '?'}): ${now.order.map((e, i) => `${i + 1}. ${e}`).join(' · ')}` : 'priorityOrder: (default) P0 by version then age');
  return 0;
}

/** `eln work block <cell> --on <seat> --reason <text>` — park my cell on the board as blocked-on:<seat>, then `work next`. */
export async function runWorkBlockCli(cellId: string, opts: { on?: string; reason?: string; kind?: string; about?: string; ref?: string[]; seat?: string; version?: string; json?: boolean }): Promise<number> {
  const { resolveSeatId } = await import('../../tui/seat-mail-boot.js');
  const seat = (opts.seat ?? process.env.ELANOUS_TRACK ?? resolveSeatId(process.cwd()) ?? '').trim().toUpperCase();
  if (!seat) { console.error('work block: no seat (run from seats/<SEAT>, set ELANOUS_TRACK, or pass --seat)'); return 2; }
  // WORK-NEXT-ALL-ACTIVE-VERSIONS — no --version: the walked board that carries the cell (work next continues a WIP on any of them).
  const version = opts.version ?? (await import('../../kit/work-pull/board-walk-live.js')).liveBoardCarrying(cellId);
  const ladder = loadFederationLadder();
  const blocksFile = cellBlocksPath(effectiveInstanceRoot());
  const pull = livePullPolicy().policy;
  // BLOCK-AUTO-ANSWER — `--about` is a structured topic from the mail steward's table (steward-mail.yaml blockAnswer.topics).
  const answerPolicy = (await import('../../kit/mail-route/block-answer-live.js')).liveBlockAnswerPolicy();
  // BLOCK-ANSWER-RUNNER-STATUS ③ — no --about (77% of blocks): inferred from structure (blockAnswer.inferAbout · the cell's writer
  // · an open PR naming it) so the table can answer; a receipt / approval / decision / hold kind is never inferred.
  const kindIn = (opts.kind ?? '').trim().toLowerCase() || pull.blockDefaultKind || 'question';
  const about = (opts.about ?? '').trim().toLowerCase() || (await import('../../kit/mail-route/block-answer-live.js')).liveInferBlockAbout(cellId, version, seat, kindIn);
  if (about && answerPolicy.topics.size && !answerPolicy.topics.has(about)) { console.error(`work block: --about ${about} is not one of ${[...answerPolicy.topics].join(' · ')}`); return 2; }
  // BLOCK-ANSWER-RUNNER-STATUS — `--ref` is structured (pr:<n> · run:<id> · cell:<id>): what the runner lookup (E) reads.
  const { BLOCK_REF_SHAPE } = await import('../../kit/mail-route/runner-status.js');
  const refs = (opts.ref ?? []).map((r) => r.trim()).filter(Boolean);
  const badRef = refs.find((r) => !BLOCK_REF_SHAPE.test(r));
  if (badRef) { console.error(`work block: --ref ${badRef} is not pr:<n> · run:<id> · cell:<id>`); return 2; }
  const { liveBlockTargetPane } = await import('../../kit/work-pull/block-target.js');
  const targetPane = await liveBlockTargetPane(opts.on ?? '');
  const { canonicalSeatId } = await import('../../msg/msg-store.js');
  // STEWARD-ORG-TABLE-MISSING-OWNERS — registry at the canonical seat-state root ⊕ workspace ⊕ liaison-map actors (TC · DSP · GUARDIAN …).
  const known = await (await import('../../kit/work-pull/block-known-seats.js')).liveKnownBlockSeats(process.cwd(), homedir(), { canon: canonicalSeatId });
  const isKnownSeat = (s: string): boolean => {
    try { return known.has(canonicalSeatId(s)); } catch { return false; }
  };
  let effectiveOn = (opts.on ?? '').trim().toUpperCase();
  const result = withCellBlockLedger(blocksFile, (record) => workBlock(seat, cellId, { on: opts.on ?? '', reason: opts.reason ?? '', ...(opts.kind ? { kind: opts.kind } : {}), ...(about ? { about } : {}), ...(refs.length ? { refs } : {}) }, {
    hq: ladder.hq,
    targetPane,
    isKnownSeat,
    refuseWip: (s, id) => blockWipRefusal(s, id, liveSeatWip(s, id, version), pull),
    refuseKind: (kind, id) => blockKindRefusal(kind, id, pull),
    defaultKind: pull.blockDefaultKind,
    now: () => Date.now(),
    version,
    cells: () => listChecklist(version).items as readonly BoardCell[],
    scopeOf: (s) => ladder.parentOf(s).toUpperCase(),
    blocks: () => readCellBlockRows(blocksFile),
    swap: (id, input) => swapOwnerIf(version, id, { ...input, captureParkedRevision: true }),
    setWriter: (id, input) => setWriterIf(version, id, { ...input, captureParkedRevision: true }),
    mail: ({ to, body, refs }) => {
      const store = openMsgStore(defaultMsgStorePath());
      try { return store.append({ from: BLOCK_MAIL_SENDER, to, body, kind: 'steward-exception', intent: 'request', refs }).id; } finally { store.close(); }
    },
    record: (row) => { record(row); effectiveOn = row.on; },
  }));
  if (result.code === 0) recordFact({ ...workEventFact({ seat, cell: cellId, event: 'blocked', source: 'work-block' }), to: effectiveOn, kind: (opts.reason ?? '').slice(0, 120) });
  if (result.code === 0) onHandWorkEnded({ seat, cell: cellId, event: 'blocked' }); // HAND-RELEASE-SANITIZE — a shared hand returns to the pool
  // HOLD-AUTO-REGISTER (rail 80 · the HOLD ledger stayed empty 4 cycles): a block that names a HOLD by another seat registers
  // it on that cell (owner = the seat it waits on · 2 h · fail-open) unless a registered HOLD of that owner already covers it.
  if (result.code === 0 && opts.on?.trim() && /\bHOLD\b/u.test(opts.reason ?? '')) {
    try {
      const hl = await import('../../hold-ledger/hold-ledger.js');
      const { effectiveInstanceRoot } = await import('../../instance/resolve.js');
      const root = effectiveInstanceRoot(); const owner = effectiveOn; const now = new Date();
      if (!hl.holdsCovering(hl.readHolds(root, now), cellId, now).some(h => h.owner === owner)) {
        const h = hl.addHold(root, { owner, cells: [cellId], reason: `auto from work block by ${seat}: ${(opts.reason ?? '').slice(0, 160)}`, unlock: `${owner} lifts it (eln hold lift)`, by: 'HOLD-AUTO' }, { now });
        if (!opts.json) console.log(`HOLD registered ${h.id} (${owner} · ${cellId} · until ${h.expiresAt.slice(11, 16)}Z) — eln hold ls --cell ${cellId}`);
      }
    } catch { /* fail-open: the block stands */ }
  }
  // BLOCK-AUTO-ANSWER ② — the mail steward answers a block on one of its recipients at once, by its table (A WIP → pool ·
  // B receipt standard · C writer · D launch path · crown stakes → one wake to the recipient · no rule → it waits).
  let answer: Awaited<ReturnType<typeof import('../../kit/mail-route/block-answer-live.js')['answerAtBlockDoor']>> = null;
  // BLOCK-ANSWER-RUNNER-STATUS — a lookup topic (--about runner · board) is answered at the door whatever the awaited seat.
  if (result.code === 0 && (answerPolicy.answerFor.has(effectiveOn) || (about !== '' && answerPolicy.lookups[about] !== undefined))) {
    try { answer = (await import('../../kit/mail-route/block-answer-live.js')).answerAtBlockDoor(cellId, version); } catch { answer = null; }
  }
  if (opts.json) console.log(JSON.stringify(answer ? { ...result, answer: answer.decision } : result));
  else {
    (result.code === 0 ? console.log : console.error)(result.line);
    const d = answer?.decision;
    if (d?.verdict === 'answer') console.log(`${d.voice ?? 'steward:mail'} 자동 답 ${d.pattern} (${d.action === 'release' ? '칸은 풀로' : '칸은 너에게 먼저 돌아간다 — eln work next'}): ${d.text}`);
    else if (d?.verdict === 'crown') console.log(`steward:mail: ${(opts.on ?? '').toUpperCase()} 의 결정으로 올렸다 (${d.why}) — 다음 칸으로 간다(eln work next).`);
    // RECIPE-REACH — the parked hand's answer carries the recipe for its own reason (or the find door).
    try { console.log((await import('../../kit/recipe-book/live.js')).liveRecipeReachLine({ text: `${opts.reason ?? ''} ${result.line}`, door: true })); } catch { /* fail-open */ }
  }
  return result.code;
}
