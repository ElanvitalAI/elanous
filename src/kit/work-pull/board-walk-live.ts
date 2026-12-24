// kit/work-pull/board-walk-live — WORK-NEXT-CURRENT-BOARD-FIRST live wiring: the shared reads of one pull
// ({@link liveWorkNextContext}), the boards a seat walks ({@link liveWorkNextBoards} · release schedule rows ⊕ policy
// `fallthrough.next_boards`), the walk itself ({@link liveWorkNext} — `eln work next` and the TUI knock) and the KPI's
// «has work?» ({@link liveSeatHasWork} — the same walk, peek).
// 세 얼굴: 관측 = work-next.jsonl rows ⊕ `pool work-pull-policy-unreadable` log · 판단 근거 = board-walk.ts ·
//          수복과 인계 = unreadable schedule = the working board only · unreadable panes/PRs = the pre-fix fail-open reads.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { debug } from '../../debug/log.js';
import { effectiveInstanceRoot } from '../../instance/resolve.js';
import { loadDeclaredSeatRoles, loadFederationLadder } from '../../msg/hand-raise-ladder.js';
import { listChecklist } from '../../release-loop/checklist.js';
import { claimsFromHistory, type CellClaim } from '../cell-busy/index.js';
import { liveWorkingVersion, type WorkingVersion } from '../../release-loop/working-version.js';
import type { CellLanes, WaitFacts } from '../../steward/space/cell-wait.js';
import type { ParkFacts, ParkPr } from './autopark.js';
import { localParkHeads, readLocalOpenPrs } from './autopark-live.js';
import { gitReadTtlMs, sharedRead } from '../git-read-cache/index.js';
import { DEFAULT_RECEIPTS_DIR, liveCellLanes, liveGhTargetDeps, liveSources, parsePanes, parsePrs, resolveGhTarget } from '../../steward/space/sources.js';
import { liveWorkNextDisk } from './host-disk.js';
import type { BoardCell, WorkNextDiskSnapshot } from '../../steward/space/work-next.js';
import { liveBlockView } from './block-view.js';
import { boardOfCell, cellLookupBoards, workNextAcrossBoards, type BoardWorkNextResult, type WorkNextBoards } from './board-walk.js';
import { compareBoardVersions, isBoardVersion } from '../../release-loop/current-board.js';
import { panesForWalk } from './panes-cache.js';
import { PANES_CACHE_DEFAULT } from './policy.js';
import { livePullPolicy, pullBoards, readRoster, hasCoordinatorAuthority, rosterRank } from './index.js';
import { liveSeatRoles } from '../seat-area/index.js';
import { readWorkPullOpenPrs } from './open-pr-pages.js';
import type { ClaimRecheckInput } from './claim-recheck-live.js';
import type { PrFactsState } from './stale-pr-facts.js';
import { liveIncidentIo, msgStoreMail } from '../incident/live.js';
import type { IncidentIo } from '../incident/index.js';
import { detectSupplyHoles, syncSupplyHoleIncidentsWithResolveGuard, type SupplyHole, type SyncSupplyHolesResult } from './stimulus-incident.js';

type WorkNextCli = typeof import('../../steward/space/work-next-cli.js');
// work-next-cli imports this module — read it at call time.
const cli = (): WorkNextCli => require('../../steward/space/work-next-cli.js') as WorkNextCli;

export interface MergedPrs { readonly prs: ReadonlySet<number>; readonly complete: boolean }

/**
 * WORK-NEXT-CURRENT-BOARD-FIRST — the seat-independent reads of one pull, shared by every board it walks and every seat it
 * asks for (the federation KPI asks each idle hand): ladder · roles · policy · owners' activity · open PRs ⊕ receipts ⊕
 * verdicts · per board: cells · lanes · open blocks · the roster and priority ledgers. Each is read once, on first use.
 */
export interface WorkNextContext {
  readonly handPool?: { readonly model: string | null; unknownRecorded: boolean };
  readonly now: number;
  readonly hostDisk?: () => WorkNextDiskSnapshot;
  readonly ladder: ReturnType<typeof loadFederationLadder>;
  readonly roles: ReturnType<typeof loadDeclaredSeatRoles>;
  readonly pull: ReturnType<typeof livePullPolicy>;
  /** Owners' last activity; null = panes unreadable (every owner counts as active · no lease is taken). */
  readonly active: () => Map<string, number> | null;
  /** Every open PR; throws when the source is unavailable. */
  readonly openPrs: () => import('../../steward/space/model.js').PrView[];
  readonly waitFacts: () => WaitFacts | null;
  /** WORK-NEXT-STALE-PR-SNAPSHOT-CLAIMABLE-ZERO — the open PRs' freshness (fresh · stale-served · unverified) · null = unreadable / not read. */
  readonly prFacts?: () => PrFactsState | null;
  /** Why the open-PR facts were unreadable (null = they were read) — the note names it. */
  readonly prFactsError?: () => string | null;
  /** The newest open PRs, read right before a claim made on an old copy (claim-recheck-live.ts) · absent = GitHub. */
  readonly newestPrs?: ClaimRecheckInput['newest'];
  /** WIP-GUARD-AUTOPARK — local-only park facts (receipts · verdicts · the open-PR snapshot FILE · local PR refs · no gh). */
  readonly parkFacts: () => ParkFacts | null;
  /** WORK-NEXT-ONE-MERGE-READ — the PRs origin/main landed, from the shared merge log · `complete` false = a shallow clone's short
   *  history (a PR it does not name is unknown, not «not landed») · null = unreadable. */
  readonly mergedPrs?: () => MergedPrs | null;
  readonly cells: (version: string) => readonly BoardCell[];
  /** FLEET-SKIP-CLAIMED-CELLS — each cell's current claim from the board's claim ledger rows (src/kit/cell-busy) · absent = none. */
  readonly claims?: (version: string) => ReadonlyMap<string, CellClaim>;
  readonly crossVersionStatus?: () => ReadonlyMap<string, string>;
  readonly crossVersionStatusFailed?: () => boolean;
  readonly lanes: (version: string) => CellLanes | undefined;
  readonly blocks: (version: string) => ReturnType<typeof liveBlockView>;
  readonly knownSeats: () => ReadonlySet<string>;
  readonly priority: () => ReturnType<WorkNextCli['readPriorityOrder']>;
  readonly roster: () => ReturnType<typeof readRoster>;
  /** The working version (resolver · read once). */
  readonly working: () => WorkingVersion;
}

/**
 * DSP-OBSERVE-HOT-PATH r3 — the environment reads under a work-next context, replaceable for a test universe (the board cells
 * always come from the real checklist ledger of the active config dir). Absent = the live source: the shared open-PR snapshot ·
 * pregate receipts ⊕ review verdicts (liveSources) · green-triage lanes · the federation panes' activity clock.
 */
export interface WorkNextContextIo {
  /** Raw open-PR rows (the `gh pr list` / snapshot shape that parsePrs reads). */
  readonly readOpenPrs?: () => unknown;
  /** WORK-NEXT-STALE-PR-SNAPSHOT-CLAIMABLE-ZERO — rows ⊕ freshness state (a test universe's snapshot reader); readOpenPrs wins. */
  readonly readWorkPullPrs?: () => { readonly prs: unknown; readonly state: PrFactsState };
  /** The open PRs from this host's copy only, never a refresh: a copy too old leaves the facts unread (`prFactsError`). */
  readonly localPrsOnly?: boolean;
  readonly newestPrs?: ClaimRecheckInput['newest'];
  readonly receipts?: () => WaitFacts['receipts'];
  /** origin/main's `git log --first-parent` text (`<sha>\t<subject>` lines) and whether the clone is shallow; throws = unreadable. */
  readonly mergeLog?: () => { readonly log: string; readonly shallow: boolean };
  readonly verdicts?: () => WaitFacts['verdicts'];
  readonly lanes?: (version: string, cells: readonly BoardCell[]) => CellLanes | undefined;
  readonly active?: () => Map<string, number> | null;
}

/** Read on first use, once; a failed read is tried again by the next caller. */
function once<T>(read: () => T): () => T {
  let got: { v: T } | undefined;
  return () => (got ??= { v: read() }).v;
}

export function liveWorkNextContext(now: number = Date.now(), io: WorkNextContextIo = {}): WorkNextContext {
  const ladder = loadFederationLadder();
  const roles = loadDeclaredSeatRoles();
  const pull = livePullPolicy();
  if (pull.error) debug.log('pool', 'work-pull-policy-unreadable', { error: pull.error });
  // Owners' activity: the session clock (activity.ts). Panes unreadable → every owner counts as active (no lease is taken).
  let active: Map<string, number> | null | undefined;
  const activeOf = (): Map<string, number> | null => {
    if (active !== undefined) return active;
    if (io.active) { try { active = io.active(); } catch { active = null; } return active; }
    try {
      // WORK-NEXT-NO-SIDE-LS-CHILD — the federation pane list in process, shared for panes.ttl_s (never an `eln side ls` child).
      const body = panesForWalk(pull.policy.panesCache ?? PANES_CACHE_DEFAULT);
      if (body === null) { active = null; return active; }
      const sources = liveSources(undefined, now, { childTimeoutMs: cli().WORK_NEXT_CHILD_TIMEOUT_MS });
      active = new Map(parsePanes(body, now, sources.sessionActivity).flatMap((s) =>
        s.lastActiveMs !== undefined ? [[s.seat, s.lastActiveMs] as const] : s.activity === 'idle' && s.idleForMs !== null ? [[s.seat, now - s.idleForMs] as const] : s.activity === 'working' ? [[s.seat, now] as const] : []));
    } catch { active = null; }
    return active;
  };
  // Waiting facts (open PRs ⊕ same-head receipts ⊕ verdicts), read once on first use. Unreadable → every cell counts as
  // active (the pre-rail-30 behaviour: WIP 1 holds, nothing is skipped) — never a wrong claim.
  // A governor-served stale snapshot is usable within stale_max_sec; failed reads still null the facts and fail closed.
  let openPrs: import('../../steward/space/model.js').PrView[] | null | undefined;
  let prState: PrFactsState | null = null;
  let prError: string | null = null;
  const readOpenPrs = (): import('../../steward/space/model.js').PrView[] => {
    if (openPrs === null) throw new Error(`open PR source unavailable${prError ? `: ${prError}` : ''}`);
    if (openPrs !== undefined) return openPrs;
    try {
      if (io.readOpenPrs) { openPrs = parsePrs(io.readOpenPrs()); prState = { mode: 'fresh', ageSec: 0 }; return openPrs; }
      const deadline = Number(process.env.ELANOUS_HQ_DEADLINE_MS);
      const remaining = Number.isFinite(deadline) && deadline > 0 ? Math.max(1, deadline - Date.now()) : Infinity;
      const got = io.readWorkPullPrs ? io.readWorkPullPrs() : readWorkPullOpenPrs(resolveGhTarget(undefined, liveGhTargetDeps()), Math.min(cli().WORK_NEXT_CHILD_TIMEOUT_MS, remaining), { fileOnly: io.localPrsOnly === true });
      openPrs = parsePrs(got.prs);
      prState = got.state;
      if (prState.mode !== 'fresh') debug.log('pool', 'work-pull-pr-facts-degraded', { ...prState });
      return openPrs;
    } catch (error) {
      openPrs = null; prError = error instanceof Error ? error.message : String(error);
      debug.log('pool', 'work-pull-pr-facts-unreadable', { error: prError });
      throw error;
    }
  };
  // WORK-NEXT-CPU: one `eln work next` took 3.9 CPU-seconds on HQ, 290 times an hour, mostly for facts every other caller had
  // just read. Receipts and verdicts are read once per call; receipts and lanes are shared between processes (policy ttl_ms).
  const shared = <T>(kind: string, key: string, read: () => T): T => sharedRead(`${kind}:${key}`, { ttlMs: gitReadTtlMs(kind) }, read);
  const local = once(() => liveSources(undefined, now, { childTimeoutMs: cli().WORK_NEXT_CHILD_TIMEOUT_MS }));
  const receiptsOf = once(() => io.receipts ? io.receipts() : shared('receipts', DEFAULT_RECEIPTS_DIR, () => local().receipts()));
  const verdictsOf = once(() => io.verdicts ? io.verdicts() : local().verdicts());
  let facts: WaitFacts | null | undefined;
  const waitFacts = (): WaitFacts | null => {
    if (facts !== undefined) return facts;
    try {
      const prs = readOpenPrs();
      facts = { prs, ...(prState ? { prFacts: prState } : {}),
        receipts: receiptsOf(), verdicts: verdictsOf() };
    } catch { facts = null; }
    return facts;
  };
  // WIP-GUARD-AUTOPARK — the same receipts ⊕ verdicts, the open-PR snapshot as a FILE (never a gh refresh) and the local PR
  // refs. Unreadable → null: nothing is parked by evidence (the pre-fix behaviour), never a wrong park.
  let park: ParkFacts | null | undefined;
  const parkFacts = (): ParkFacts | null => {
    if (park !== undefined) return park;
    try {
      const target = resolveGhTarget(undefined, liveGhTargetDeps());
      const prs: ReadonlyMap<number, ParkPr> = readLocalOpenPrs(effectiveInstanceRoot(), target);
      const heads = localParkHeads(effectiveInstanceRoot(), target);
      park = { receipts: receiptsOf(), verdicts: verdictsOf(), prOf: (n) => prs.get(n), localHeadOf: (n) => heads().get(n) };
    } catch { park = null; }
    return park;
  };
  // WORK-NEXT-ONE-MERGE-READ — «did PR N land?» was asked with two git children per PR, for every seat and every board (12-23:
  // 128 children a pull, all of them in the installed package folder, which is no repository, so all of them failed).
  const mergedPrs = once((): MergedPrs | null => {
    try {
      const { defaultGreenTriageGitLog, mergedPrNumbers } = require('../../release-loop/green-triage.js') as typeof import('../../release-loop/green-triage.js');
      const read = io.mergeLog ? io.mergeLog() : defaultGreenTriageGitLog();
      return { prs: mergedPrNumbers(read.log), complete: !read.shallow };
    } catch (error) {
      debug.log('pool', 'work-pull-merge-log-unreadable', { error: error instanceof Error ? error.message : String(error) }, { level: 'warn' });
      return null;
    }
  });
  // Per board, read once (claims re-read nothing: swapOwnerIf checks the owner it ranked on).
  const items = new Map<string, readonly BoardCell[]>();
  const claimMaps = new Map<string, ReadonlyMap<string, CellClaim>>();
  const cells = (v: string): readonly BoardCell[] => {
    let c = items.get(v);
    if (!c) {
      const list = listChecklist(v);
      c = list.items as readonly BoardCell[]; items.set(v, c);
      // FLEET-SKIP-CLAIMED-CELLS — the claim ledger rows of the same read (no second board read)
      try { claimMaps.set(v, claimsFromHistory(list.history ?? [])); } catch { claimMaps.set(v, new Map()); }
    }
    return c;
  };
  const claims = (v: string) => { cells(v); return claimMaps.get(v) ?? new Map(); };
  // STEWARD-READY-LANES — green-triage lanes (git log ⊕ receipt dirs · no network), independent of the PR read: an
  // unreadable gh still keeps lane a off the board. Unreadable lanes → none (the pre-lane board).
  const laneMaps = new Map<string, CellLanes | null>();
  const lanes = (v: string): CellLanes | undefined => {
    if (!laneMaps.has(v)) { try { laneMaps.set(v, (io.lanes ? io.lanes(v, cells(v)) : shared('cell_lanes', v, () => liveCellLanes(v, cells(v)))) ?? null); } catch { laneMaps.set(v, null); } }
    return laneMaps.get(v) ?? undefined;
  };
  // HAND-PULL-ON-BLOCK — cells parked by `eln work block` (unreadable ledger/mail → no block facts: the cell is a plain board cell).
  const blockViews = new Map<string, ReturnType<typeof liveBlockView>>();
  const blocks = (v: string): ReturnType<typeof liveBlockView> => {
    let b = blockViews.get(v);
    if (!b) { b = liveBlockView(v, { parentOf: (s) => ladder.parentOf(s) }, pull.policy.blockResolve); blockViews.set(v, b); }
    return b;
  };
  let known: ReadonlySet<string> | undefined;
  const knownSeats = (): ReadonlySet<string> => {
    if (known) return known;
    try {
      const { declaredFederationSeats } = require('../../msg/seat-mail-trust.js') as typeof import('../../msg/seat-mail-trust.js');
      known = new Set([...declaredFederationSeats(), ...Object.keys(roles)].map((s) => s.toUpperCase()));
    } catch { known = new Set(Object.keys(roles).map((s) => s.toUpperCase())); }
    return known;
  };
  let priority: ReturnType<WorkNextCli['readPriorityOrder']> | undefined;
  let roster: { v: ReturnType<typeof readRoster> } | undefined;
  let working: WorkingVersion | undefined;
  let crossStatus: ReadonlyMap<string, string> | undefined;
  let crossStatusFailed = false;
  const crossVersionStatus = (): ReadonlyMap<string, string> => {
    if (crossStatus) return crossStatus;
    try {
      const { crossVersionStatusMap } = require('../../release-loop/feature-store.js') as typeof import('../../release-loop/feature-store.js');
      crossStatus = crossVersionStatusMap(undefined, { throwOnMissing: true });
      crossStatusFailed = false;
    } catch (error) {
      crossStatusFailed = true;
      debug.log('pool', 'cross-version-status-unreadable', { error: error instanceof Error ? error.message : String(error) });
      crossStatus = new Map();
    }
    return crossStatus;
  };
  let disk: WorkNextDiskSnapshot | undefined;
  return {
    hostDisk: () => (disk ??= liveWorkNextDisk(now)),
    now, ladder, roles, pull, active: activeOf, openPrs: readOpenPrs, waitFacts, prFacts: () => prState, prFactsError: () => prError, parkFacts, mergedPrs, cells, claims, crossVersionStatus, crossVersionStatusFailed: () => crossStatusFailed, lanes, blocks, knownSeats,
    ...(io.newestPrs ? { newestPrs: io.newestPrs } : {}),
    priority: () => (priority ??= cli().readPriorityOrder(effectiveInstanceRoot())),
    roster: () => (roster ??= { v: readRoster(effectiveInstanceRoot()) }).v,
    working: () => (working ??= liveWorkingVersion()),
  };
}

/**
 * DSP-OBSERVE-HOT-PATH — the contexts of a dispatch door over one tick (`now` = the tick's clock object): every observe-time
 * question shares ONE context; a re-check right before a side effect (`fresh`) re-reads the facts a seat's WIP can change by
 * in between — the board cells ⊕ their claims and the open PRs (the wait facts' PR list included) — and reuses the tick
 * snapshot's slow derived facts (lanes · receipts · verdicts · parks · panes · blocks · disk · schedule). A cell claimed or a PR
 * opened by another actor after observe is therefore seen by the next re-check; a full fresh context per re-check re-read lanes
 * ⊕ receipts at 10–20 s each (r1 #46562 kept one fresh context per tick — a WIP made between two re-checks went unseen).
 * A receipt or verdict that wakes an already-waiting cell is read at the next tick; the claim door (`eln work next`) re-checks
 * WIP itself before any claim.
 */
export function workNextDoorContexts(make: (nowMs: number) => WorkNextContext = liveWorkNextContext): (now: Date, fresh: boolean) => WorkNextContext {
  let snap: { at: Date; ctx: WorkNextContext } | undefined;
  return (now, fresh) => {
    if (snap?.at !== now) snap = { at: now, ctx: make(now.getTime()) };
    const base = snap.ctx;
    if (!fresh) return base;
    const wip = make(now.getTime());
    return {
      ...base,
      cells: wip.cells,
      ...(wip.claims ? { claims: wip.claims } : {}),
      openPrs: wip.openPrs,
      ...(wip.prFacts ? { prFacts: wip.prFacts } : {}),
      waitFacts: () => {
        const facts = base.waitFacts();
        if (!facts) return null;
        try {
          const prs = wip.openPrs(); const state = wip.prFacts?.() ?? null;
          return { prs, receipts: facts.receipts, verdicts: facts.verdicts, ...(facts.lanes ? { lanes: facts.lanes } : {}), ...(state ? { prFacts: state } : {}) };
        } catch { return null; }
      },
    };
  };
}

function readScheduledVersionsWithStatus(): { versions: string[]; failed: boolean } {
  try {
    const { releaseLedgerRoot } = require('../../instance/resolve.js') as typeof import('../../instance/resolve.js');
    const root = releaseLedgerRoot();
    if (!existsSync(join(root, 'release', 'features.sqlite'))) {
      debug.log('pool', 'scheduled-versions-unreadable', { error: 'features.sqlite missing' });
      return { versions: [], failed: true };
    }
    const versions = (require('../../release-loop/feature-store.js') as typeof import('../../release-loop/feature-store.js')).readSchedules(root).map((r) => r.version);
    return { versions, failed: false };
  } catch (error) {
    debug.log('pool', 'scheduled-versions-unreadable', { error: error instanceof Error ? error.message : String(error) });
    return { versions: [], failed: true };
  }
}

/** Scheduled board versions (release schedule rows · the ledger). Unreadable = none (the working board only). */
export function liveScheduledVersions(): string[] {
  return readScheduledVersionsWithStatus().versions;
}

/**
 * WORK-NEXT-CURRENT-BOARD-FIRST — the live boards one pull walks for `seat`: an explicit `version` = that board only;
 * else the working board, then the next `fallthrough.next_boards` scheduled boards (kit/work-pull pullBoards).
 */
export function liveWorkNextBoards(seatRaw: string, opts: { version?: string; now?: number; ctx?: WorkNextContext } = {}): WorkNextBoards {
  const ctx = opts.ctx ?? liveWorkNextContext(opts.now ?? Date.now());
  if (opts.version) return { versions: [opts.version], depsFor: (v) => cli().liveWorkNextDeps(seatRaw, { version: v, ctx }) };
  const working = ctx.working().version;
  const versions = pullBoards(working, liveScheduledVersions(), ctx.pull.policy.fallthroughBoards);
  return { versions, depsFor: (v) => cli().liveWorkNextDeps(seatRaw, v === working ? { ctx } : { version: v, ctx }) };
}

/** `eln work next` for `seat`, live — the walk over {@link liveWorkNextBoards}. `peek` = no write (the KPI's question). */
export function liveWorkNext(seatRaw: string, opts: { version?: string; now?: number; scope?: string; peek?: boolean; wipOnly?: boolean; ctx?: WorkNextContext } = {}): BoardWorkNextResult {
  const boards = liveWorkNextBoards(seatRaw, { ...(opts.version ? { version: opts.version } : {}), ...(opts.now !== undefined ? { now: opts.now } : {}), ...(opts.ctx ? { ctx: opts.ctx } : {}) });
  return workNextAcrossBoards(seatRaw, boards, { ...(opts.scope ? { scope: opts.scope } : {}), ...(opts.peek ? { peek: true } : {}), ...(opts.peek && opts.wipOnly ? { wipOnly: true } : {}) });
}

/**
 * WORK-NEXT-CURRENT-BOARD-FIRST — «does this hand have work?» = the same walk `eln work next` makes, without a write
 * (code 0 = a claimable cell on a walked board · 4 = its own active cell · 3 = «일감 0»). One context for every seat
 * asked. An unanswerable seat counts as having work (the pre-fix KPI: idle unless it said otherwise).
 */
export function liveSeatHasWork(now: number = Date.now()): (seat: string) => boolean {
  let ctx: WorkNextContext | null | undefined;
  return (seat) => {
    try {
      ctx ??= liveWorkNextContext(now);
      return liveWorkNext(seat, { ctx, peek: true }).code !== 3;
    } catch { return true; }
  };
}

/**
 * WORK-NEXT-ALL-ACTIVE-VERSIONS ① — the board of ONE named cell for `eln work release` · `eln work who` (`eln work block` uses liveBoardCarrying below):
 * an explicit `version` wins; else the working board when the cell is on it, else the first scheduled board that carries
 * it (later boards first — where `work next` falls through to). Not found = the working board (its «no cell» answer stands).
 */
export function liveCellBoard(cellId: string, opts: { version?: string; working?: string } = {}): { version: string; found: boolean; reason: 'explicit' | 'board' | 'lookup' | 'not-found' } {
  if (opts.version?.trim()) return { version: opts.version.trim(), found: true, reason: 'explicit' };
  const working = opts.working ?? liveWorkingVersion().version;
  const boards = cellLookupBoards(working, liveScheduledVersions(), compareBoardVersions, isBoardVersion);
  const hit = boardOfCell(cellId, boards, (v) => listChecklist(v).items as readonly BoardCell[]);
  if (!hit) return { version: working, found: false, reason: 'not-found' };
  return { version: hit, found: true, reason: hit === working ? 'board' : 'lookup' };
}

/**
 * WORK-NEXT-ALL-ACTIVE-VERSIONS (0.4.3 P0 · 12-01) — the board a named cell lives on, for a door that takes a cell id without
 * `--version` (`eln work block`): the first walked board (working board, then the scheduled boards in release order) that
 * carries it; none = the working board (the door then answers «no cell … in <working>»). 12-01: `work next` continued a 0.4.3
 * WIP cell, and `work block <that cell>` looked only at 0.4.2 → exit 5 «no cell» → the hand sat on it.
 */
export function boardCarrying(cellId: string, versions: readonly string[], cellsOf: (version: string) => readonly { readonly id: string }[]): string {
  const id = cellId.trim();
  return versions.find((v) => { try { return cellsOf(v).some((c) => c.id === id); } catch { return false; } }) ?? versions[0]!;
}

/** Live {@link detectSupplyHoles} using the shared WorkNextContext (cross-version ledger statuses · stimulus policy · roster). */
export function liveDetectSupplyHoles(version: string, opts: { now?: number; ctx?: WorkNextContext; boardIndex?: number } = {}): SupplyHole[] {
  const ctx = opts.ctx ?? liveWorkNextContext(opts.now ?? Date.now());
  const stim = ctx.pull.policy.stimulus;
  if (!stim?.enabled) return [];
  const externalStatusById = ctx.crossVersionStatus?.();
  return detectSupplyHoles(ctx.cells(version), {
    nowMs: opts.now ?? ctx.now,
    policy: stim,
    ...(opts.boardIndex !== undefined ? { boardIndex: opts.boardIndex } : {}),
    rosterRank: rosterRank(ctx.roster(), version),
    isCoordinator: (seat) => hasCoordinatorAuthority(ctx.ladder.depthOf(seat), ctx.pull.policy),
    seatRoles: liveSeatRoles().policy,
    ...(externalStatusById ? { externalStatusById } : {}),
  });
}

/** Live supply-hole sweep across active walked boards, opening/resolving `supply-hole:<cellId>` incidents with cross-version predecessor awareness. */
export function liveSyncSupplyHoles(
  now: Date = new Date(),
  opts: { root?: string; io?: IncidentIo | null; ctx?: WorkNextContext } = {},
): SyncSupplyHolesResult | null {
  const ctx = opts.ctx ?? liveWorkNextContext(now.getTime());
  const stim = ctx.pull.policy.stimulus;
  if (!stim?.enabled) return null;
  const io = opts.io !== undefined
    ? opts.io
    : liveIncidentIo(opts.root ?? effectiveInstanceRoot(), msgStoreMail(stim.supplyHole.detector));
  if (!io) return null;
  const scheduled = readScheduledVersionsWithStatus();
  const versions = pullBoards(ctx.working().version, scheduled.versions, ctx.pull.policy.fallthroughBoards);
  const holesByCell = new Map<string, SupplyHole>();
  let boardReadFailed = scheduled.failed;
  for (let i = 0; i < versions.length; i++) {
    const version = versions[i]!;
    try {
      for (const h of liveDetectSupplyHoles(version, { now: now.getTime(), ctx, boardIndex: i })) {
        if (!holesByCell.has(h.cellId)) holesByCell.set(h.cellId, h);
      }
    } catch (error) {
      boardReadFailed = true;
      debug.log('pool', 'supply-hole-board-unreadable', { version, error: error instanceof Error ? error.message : String(error) });
    }
  }
  const allowResolve = !boardReadFailed && !ctx.crossVersionStatusFailed?.();
  return syncSupplyHoleIncidentsWithResolveGuard(io, [...holesByCell.values()], now, stim, allowResolve);
}

/** Live {@link boardCarrying} over the same boards `eln work next` walks. */
export function liveBoardCarrying(cellId: string): string {
  const working = liveWorkingVersion().version;
  const versions = pullBoards(working, liveScheduledVersions(), livePullPolicy().policy.fallthroughBoards);
  return boardCarrying(cellId, versions, (v) => listChecklist(v).items as readonly BoardCell[]);
}
