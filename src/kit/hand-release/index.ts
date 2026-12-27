// HAND-RELEASE-SANITIZE (0.3.40 P0 · 대표 11-29 12:0x) — the return ritual of a shared pool hand, ONE kit function.
//
// S: a shared hand (HAND-<nn> · <scope>-H-<nn>) that finished a cell kept everything that cell left behind: its claim, the
//    borrowed coordinator tag, the worktree (with or without unpushed work), child processes started inside it, unread mail
//    about the cell and its session context. The next coordinator's cell started on top of those leftovers.
// C: «다 쓰고 나면 태그 등 메타데이터만 새로 붙여서 사용» only holds when the return leaves nothing of the previous cell.
// Q: what does one hand have to give back, and how does the next coordinator know it did?
// A: `releaseHand` — on a completion event (fed-state/work-event.ts onHandWorkEnded · policy graphs/policies/hand-release.yaml):
//    ① claim release ⊕ borrowed tags dropped  ⑥ unread cell mail → the cell's coordinator  ④ exact-PID stop of processes inside
//    the hand's worktrees  ② unpushed work archived, worktree removed (path ledger)  ③ session reset requested  ⑤ secret files
//    listed  — and `readbackAfterRelease` (⑦) reuses the #40819 first-turn readback: no first turn = the hand is quarantined.
// 세 얼굴: 관측 = the ritual report (rituals.jsonl path ledger ⊕ fed-state fact hand:released) · 판단 근거 = the policy YAML and
//          the hand's own seat folder (never another seat's tree) · 수복과 인계 = each step is fail-open and named in the report;
//          a worktree whose archive failed is kept (never removed without its work saved); ⑦ failure → hand:quarantined fact.
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { parse } from 'yaml';
import { globMatch } from '../seat-area/index.js';

export const HAND_RELEASE_EVENTS = ['blocked', 'done', 'released'] as const;
export type HandReleaseEvent = typeof HAND_RELEASE_EVENTS[number];

export interface HandReleasePolicy {
  readonly on: readonly HandReleaseEvent[];
  readonly seats: readonly string[];
  readonly seatsDir: string;
  /** How many folder levels under the seat folder are searched for linked worktrees. */
  readonly worktreeDepth: number;
  readonly archivePrefix: string;
  readonly reset: Readonly<Record<string, string>>;
  readonly secretGlobs: readonly string[];
}

export const handReleasePolicyPath = (root = resolve(import.meta.dir, '../../..')): string => join(root, 'graphs', 'policies', 'hand-release.yaml');

const words = (v: unknown, key: string): string[] => {
  if (!Array.isArray(v) || !v.every((x) => typeof x === 'string' && x.trim().length > 0)) throw new Error(`hand-release policy: ${key} must be a list of words`);
  return (v as string[]).map((x) => x.trim());
};

export function parseHandReleasePolicy(text: string): HandReleasePolicy {
  const raw = parse(text) as Record<string, unknown> | null;
  if (!raw || typeof raw !== 'object') throw new Error('hand-release policy: not a mapping');
  if (raw.version !== 1) throw new Error('hand-release policy: version must be 1');
  const on = words(raw.on, 'on');
  for (const e of on) if (!(HAND_RELEASE_EVENTS as readonly string[]).includes(e)) throw new Error(`hand-release policy: on «${e}» is not one of ${HAND_RELEASE_EVENTS.join(' · ')}`);
  const str = (k: string): string => { const v = raw[k]; if (typeof v !== 'string' || !v.trim()) throw new Error(`hand-release policy: ${k} must be a word`); return v.trim(); };
  const seatsDir = str('seats_dir');
  if (seatsDir.includes('/')) throw new Error('hand-release policy: seats_dir must be one folder name');
  const worktreeDepth = raw.worktree_depth;
  if (!Number.isInteger(worktreeDepth) || (worktreeDepth as number) < 1) throw new Error('hand-release policy: worktree_depth must be a positive whole number');
  const reset = raw.reset ?? {};
  if (typeof reset !== 'object' || Array.isArray(reset) || !Object.values(reset as object).every((x) => typeof x === 'string' && x)) throw new Error('hand-release policy: reset must map runtime → word');
  return { on: on as HandReleaseEvent[], seats: words(raw.seats, 'seats').map((s) => s.toUpperCase()), seatsDir, worktreeDepth: worktreeDepth as number, archivePrefix: str('archive_prefix').replace(/\/+$/u, ''),
    reset: reset as Record<string, string>, secretGlobs: words(raw.secret_globs ?? [], 'secret_globs') };
}

export function loadHandReleasePolicy(path = handReleasePolicyPath()): HandReleasePolicy {
  if (!existsSync(path)) throw new Error(`hand-release policy missing: ${path}`);
  return parseHandReleasePolicy(readFileSync(path, 'utf8'));
}

/** Is `seat` a shared pool hand the ritual may sanitize? Only the policy's hand globs — never a coordinator or named seat. */
export function isReleasableHand(seat: string, policy: Pick<HandReleasePolicy, 'seats'>): boolean {
  const s = seat.trim().toUpperCase();
  return !!s && policy.seats.some((g) => globMatch(g, s));
}

/** The archive branch name for one worktree: `<prefix>/<seat>/<cell>-<UTC yyyymmddThhmm>` (lower-case, ref-safe). */
export function archiveBranchName(prefix: string, seat: string, cell: string, now: Date): string {
  const safe = (x: string): string => x.toLowerCase().replace(/[^a-z0-9._-]+/gu, '-').replace(/^-+|-+$/gu, '') || 'x';
  const stamp = now.toISOString().replace(/[-:]/gu, '').slice(0, 13).toLowerCase();
  return `${prefix}/${safe(seat)}/${safe(cell)}-${stamp}`;
}

/** Is `path` the folder `root` or inside it (separator-aware — `/a/HAND-1` never contains `/a/HAND-10`). */
export function isInside(path: string, root: string): boolean {
  const p = resolve(path); const r = resolve(root);
  return p === r || p.startsWith(r.endsWith(sep) ? r : r + sep);
}

/** HAND-RELEASE-MULTI-BOARD ① — every board a return ritual reads for the hand's OTHER WIP: the board it was called for,
 *  the working board and every scheduled board, deduped. A cell held on a later board (a 0.4.3 fallthrough claim with the
 *  working board at 0.4.2) still protects its trees — the release that follows a fallthrough claim no longer clears them. */
export function releaseHeldBoards(calledFor: string, working: string, scheduled: readonly string[], isBoard: (v: string) => boolean): readonly string[] {
  const out = [calledFor.trim(), working.trim()].filter(Boolean);
  for (const v of scheduled) {
    const t = v.trim();
    if (t && isBoard(t) && !out.includes(t)) out.push(t);
  }
  return out;
}

/** LAND-REPAIR-43630 (Terra must 1) — the working board is the live working version, not the board the ritual was called
 *  for. Fail-closed: a working version that cannot be read is `undefined` (never the called-for board in disguise) and the
 *  ritual then treats the hand's other WIP as unknown, so no session reset is requested. */
export function releaseWorkingVersion(liveWorking: () => string): string | undefined {
  try { const w = liveWorking().trim(); return w || undefined; } catch { return undefined; }
}

/** The marker `heldCells` returns when the working board could not be read: other WIP may exist, so reset is withheld. */
export const WORKING_BOARD_UNKNOWN = 'working-board-unknown';

/** The hand's other yellow cells on every board read (`holds` = this hand owns or writes it) · an unread working board adds
 *  {@link WORKING_BOARD_UNKNOWN}, so the ritual keeps the session (fail-closed). */
export function heldOnBoards<I extends { readonly id: string; readonly status: string }>(
  boards: readonly string[], items: (version: string) => readonly I[], holds: (item: I) => boolean, except: string, workingKnown: boolean,
): string[] {
  const held = new Set<string>();
  for (const v of boards) for (const i of items(v)) if (i.id !== except && i.status === 'yellow' && holds(i)) held.add(i.id);
  if (!workingKnown) held.add(WORKING_BOARD_UNKNOWN);
  return [...held];
}

/** Clear the board before closing the lease. An ambiguous restoration failure must not trigger another close:
 *  the restore may have committed before its caller saw an error, leaving a live writer that needs its lease.
 *  Report both failures for reconciliation; an orphaned lease may still require operator recovery. */
export function clearWriterWithLease(
  claim: HandClaim,
  closeLease: (writer: string) => void,
  setWriter: () => 'swapped' | 'lost' | 'missing',
  restoreWriter: (writer: string) => void,
): 'swapped' | 'lost' | 'missing' {
  const out = setWriter();
  if (out !== 'swapped' || !claim.writer) return out;
  try { closeLease(claim.writer); } catch (e) {
    const why = e instanceof Error ? e.message : String(e);
    try { restoreWriter(claim.writer); } catch (r) {
      const restoreWhy = r instanceof Error ? r.message : String(r);
      throw new Error(`lease close failed (${why}), writer restore failed (${restoreWhy}); reconciliation required`);
    }
    throw new Error(`lease close failed — writer restored for retry: ${why}`);
  }
  return out;
}

// ── the ritual ──────────────────────────────────────────────────────────────────────────────────────

export interface HandClaim { readonly cell: string; readonly status: string; readonly owner: string | null; readonly writer: string | null; readonly previousOwner?: string | null }
/** HAND-RELEASE-BLOCK-RESUME ② — the cell's open block row (steward/space/cell-block.ts CellBlockRow, trimmed): a park
 *  (`park: true` — the hand's own wait, not the board's) is never resumed. */
export interface HandBlockRow {
  readonly version: string; readonly cell: string; readonly by: string; readonly on: string; readonly at: string;
  readonly reason?: string; readonly park?: boolean; readonly cause?: string; readonly dependsOn?: string; readonly decisionOwner?: string;
}
/** `ignored` = the tree holds git-ignored files (`git status --porcelain --ignored` «!!») — an archive branch cannot keep them,
 *  so such a tree is never removed (Terra #40824 must-fix 1). Absent = unknown → treated as present. */
export interface HandWorktree { readonly remote?: true; readonly path: string; readonly branch: string | null; readonly head: string; readonly dirty: boolean; readonly unpushed: number; readonly ignored?: boolean }
export interface HandProcess { readonly pid: number; readonly cwd: string }
export interface HandMail { readonly id: number; readonly from: string; readonly body: string; readonly refs?: readonly string[] }

export interface HandReleaseDeps {
  readonly now: () => Date;
  /** ① the cell's current claim (board row) · null = no such cell. */
  readonly claim: (cell: string) => HandClaim | null;
  /** ① clear the writer when it is the hand (compare-and-swap) — 'lost' = someone else holds it now. */
  readonly clearWriter: (claim: HandClaim, actor: string) => 'swapped' | 'lost' | 'missing';
  /** ① return owner when the hand owns the cell (compare-and-swap). */
  readonly returnOwner: (claim: HandClaim, to: string | null, actor: string) => 'swapped' | 'lost' | 'missing';
  /** ② the other yellow cells the hand still holds (owner or writer) — while any is held, only this cell's trees are cleared.
   *  HAND-RELEASE-MULTI-BOARD ① — the hand's WIP may sit on ANOTHER board than the one this ritual was called for (a 0.4.3
   *  fallthrough cell with the working board at 0.4.2): the LIVE deps walk every active board ({@link releaseHeldBoards}),
   *  so the other cell's trees are still protected. A stub deps answers for the boards it knows. */
  readonly heldCells: (seat: string, except: string) => readonly string[];
  /** ① the cell's coordinator: the board owner when it is not the hand, else the hand's ladder parent. */
  readonly coordinatorOf: (seat: string, claim: HandClaim | null) => string;
  /** ① borrowed coordinator tags on the hand's registry row → dropped (returns what was dropped). Absent = no tag store yet. */
  readonly dropTags?: (seat: string) => readonly string[];
  /** WORK-NEXT-ALL-ACTIVE-VERSIONS ③ — one seat under its other names (registry aliases · msg-store canonicalSeatId): a claim
   *  held as TC-H-CX-5 is HAND-11's. Absent = names compare as written. */
  readonly canonSeat?: (seat: string) => string;
  /** ② the hand's seat folder (its worktrees live under it). */
  readonly seatDir: (seat: string) => string;
  /** ② every git worktree under `dir`. */
  readonly worktrees: (dir: string) => readonly HandWorktree[];
  /** ② keep a worktree's unsaved/unpushed work on `branch` (commit of the dirty tree ⊕ branch at HEAD) · returns the kept sha. */
  readonly archive: (wt: HandWorktree, branch: string) => string;
  readonly removeWorktree: (wt: HandWorktree) => void;
  /** ④ processes whose cwd is inside one of `roots` (self and ancestors already excluded). */
  readonly processesUnder: (roots: readonly string[]) => readonly HandProcess[];
  /** ④ SIGTERM one exact PID — true when the signal was delivered. */
  readonly stop: (pid: number) => boolean;
  /** ⑥ the hand's unread mail. */
  readonly unreadMail: (seat: string) => readonly HandMail[];
  /** ⑥ forward one mail to `to` (returns the new mail id) then ack it on the hand. */
  readonly forwardMail: (seat: string, mail: HandMail, to: string, cell: string) => number;
  /** ③ the hand's runtime (eln · codex · claude-code) · undefined = unknown. */
  readonly runtimeOf: (seat: string) => string | undefined;
  /** ③ ask for a session reset (`how` = the policy's reset word) — true when the request was recorded. */
  readonly requestReset: (seat: string, how: string) => boolean;
  /** ⑤ file names at the top of the seat folder. */
  readonly listDir: (dir: string) => readonly string[];
  /** HAND-RELEASE-BLOCK-RESUME ② — the open block on the released cell, any board (cell-blocks.jsonl). Absent = no block
   *  ledger (nothing to resume); a park row is the hand's own wait and is never resumed. */
  readonly openBlock?: (cell: string) => HandBlockRow | undefined;
  /** HAND-RELEASE-BLOCK-RESUME ② — append one `op: 'resume'` row (closeStatus closed-unanswered — the awaited seat never
   *  answered, the hand is gone). true = the row was taken. Fail-open like every step. */
  readonly resumeBlock?: (block: HandBlockRow, actor: string, reason: string) => boolean;
  /** the path ledger + fact. */
  readonly record: (report: HandReleaseReport) => void;
}

export interface HandReleaseReport {
  readonly at: string;
  readonly seat: string;
  readonly cell: string;
  readonly event: HandReleaseEvent;
  readonly status: 'done' | 'skipped' | 'partial';
  readonly reason?: string;
  readonly coordinator?: string;
  readonly claim?: { readonly writer: string; readonly owner: string; readonly returnedOwner?: string | null };
  readonly tagsDropped?: readonly string[];
  readonly othersHeld?: readonly string[];
  readonly worktrees?: ReadonlyArray<{ readonly path: string; readonly branch: string | null; readonly archived?: string; readonly sha?: string; readonly removed: boolean; readonly kept?: 'ignored-files' | 'remote'; readonly error?: string }>;
  readonly stopped?: readonly number[];
  readonly stopFailed?: readonly number[];
  readonly mailForwarded?: ReadonlyArray<{ readonly id: number; readonly to: string; readonly as: number }>;
  /** Omitted when other WIP or an unreadable WIP ledger protects the hand session. */
  readonly reset?: { readonly how: string; readonly requested: boolean };
  readonly secretFiles?: readonly string[];
  /** HAND-RELEASE-BLOCK-RESUME ② — the open blocks this return closed (closed-unanswered). */
  readonly blocksResumed?: ReadonlyArray<{ readonly cell: string; readonly version: string; readonly on: string }>;
  readonly errors: readonly string[];
}

/** Human-readable claim outcome for work release. Keep the raw CAS results in JSON. */
export function formatReleaseClaim(report: HandReleaseReport): string {
  const owner = report.claim?.owner === 'swapped' ? (report.claim.returnedOwner ?? 'cleared') : report.claim?.owner;
  return `  ① claim writer=${report.claim?.writer} owner=${owner} · tags dropped ${report.tagsDropped?.length ?? 0}`;
}

const err = (e: unknown): string => (e instanceof Error ? e.message : String(e)).split('\n')[0]!.slice(0, 160);
const firstSeat = (v: string | null): string => (v ?? '').trim().split(/[/:\s]/u)[0]!.toUpperCase();
const mentions = (m: HandMail, cell: string): boolean => {
  const re = new RegExp(`(^|[^A-Za-z0-9-])${cell.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}($|[^A-Za-z0-9-])`, 'u');
  return re.test(m.body) || (m.refs ?? []).some((r) => r === cell || re.test(r));
};

/** Does a branch / folder name carry the cell id (case-folded · `_`/`/` read as `-`)? */
export function namesCell(name: string, cell: string): boolean {
  const fold = (x: string): string => x.toLowerCase().replace(/[_/\s]+/gu, '-');
  const c = fold(cell); const n = fold(name);
  return !!c && new RegExp(`(^|[^a-z0-9])${c.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}($|[^a-z0-9])`, 'u').test(n);
}

/** HAND-RELEASE-SANITIZE — the return ritual (one function · every step fail-open and named in the report). */
export function releaseHand(input: { readonly seat: string; readonly cell: string; readonly event: HandReleaseEvent }, policy: HandReleasePolicy, deps: HandReleaseDeps): HandReleaseReport {
  const seat = input.seat.trim().toUpperCase(); const cell = input.cell.trim();
  const at = deps.now().toISOString();
  const base = { at, seat, cell, event: input.event };
  if (!policy.on.includes(input.event)) return { ...base, status: 'skipped', reason: `event ${input.event} not in policy on`, errors: [] };
  if (!isReleasableHand(seat, policy)) return { ...base, status: 'skipped', reason: `${seat} is not a shared pool hand`, errors: [] };
  // Resolve the seat before any destructive step. A missing or inaccessible seat must not
  // release the board claim, forward mail, reset the session, or touch existing files.
  let dir: string;
  try { dir = deps.seatDir(seat); } catch (e) {
    const reason = `seat dir: ${err(e)}`;
    const report: HandReleaseReport = { ...base, status: 'partial', reason, worktrees: [], errors: [reason] };
    try { deps.record(report); } catch { /* the ledger never blocks the return */ }
    return report;
  }
  const errors: string[] = [];

  // ① restore the previous owner and drop borrowed tags.
  let claim: HandClaim | null = null;
  try { claim = deps.claim(cell); } catch (e) { errors.push(`claim: ${err(e)}`); }
  let coordinator = '';
  try { coordinator = deps.coordinatorOf(seat, claim).toUpperCase(); } catch (e) { errors.push(`coordinator: ${err(e)}`); }
  let writer = 'not-held'; let owner = 'not-held'; let returnedOwner: string | null = null;
  const same = (v: string | null): boolean => {
    const raw = firstSeat(v);
    if (!raw || raw === seat) return raw === seat;
    try { return !!deps.canonSeat && deps.canonSeat(raw) === deps.canonSeat(seat); } catch { return false; }
  };
  if (claim && claim.status === 'yellow') {
    if (same(claim.writer)) { try { writer = deps.clearWriter(claim, seat); } catch (e) { writer = 'error'; errors.push(`writer: ${err(e)}`); } }
    const now = writer === 'swapped' ? { ...claim, writer: null } : claim;
    if (same(now.owner)) {
      try {
        const previous = now.previousOwner?.trim() || null;
        const previousSeat = firstSeat(previous);
        const isCoordinator = previousSeat && (previousSeat === firstSeat(coordinator) || (deps.canonSeat && deps.canonSeat(previousSeat) === deps.canonSeat(firstSeat(coordinator))));
        returnedOwner = previous && !same(previous) && !isCoordinator && !isReleasableHand(previousSeat, policy) ? previous : null;
        owner = deps.returnOwner(now, returnedOwner, seat);
      } catch (e) { owner = 'error'; errors.push(`owner: ${err(e)}`); }
    }
  }
  let tagsDropped: readonly string[] = [];
  if (deps.dropTags) { try { tagsDropped = deps.dropTags(seat); } catch (e) { errors.push(`tags: ${err(e)}`); } }

  // HAND-RELEASE-BLOCK-RESUME ② — only an explicit return closes an open block (not a park) as closed-unanswered.
  // A `blocked` event creates the wait and must not immediately erase it while handing back the WIP claim.
  let blocksResumed: ReadonlyArray<{ readonly cell: string; readonly version: string; readonly on: string }> = [];
  if (input.event === 'released' && deps.openBlock && deps.resumeBlock) {
    try {
      const block = deps.openBlock(cell);
      if (block && !block.park) {
        const reason = `hand-release: ${seat} returned ${cell} while the block stayed open`;
        if (deps.resumeBlock(block, seat, reason)) blocksResumed = [{ cell: block.cell, version: block.version, on: block.on }];
        else errors.push(`block resume: ${cell} on ${block.on} — the ledger did not take the row`);
      }
    } catch (e) { errors.push(`block resume: ${err(e)}`); }
  }

  // ⑥ unread mail about the cell → the coordinator (then acked on the hand).
  const mailForwarded: Array<{ id: number; to: string; as: number }> = [];
  if (!coordinator || coordinator === seat) errors.push('coordinator: unknown — the cell mail stays with the hand (not forwarded)');
  else {
    try {
      for (const m of deps.unreadMail(seat)) {
        if (!mentions(m, cell)) continue;
        try { mailForwarded.push({ id: m.id, to: coordinator, as: deps.forwardMail(seat, m, coordinator, cell) }); } catch (e) { errors.push(`mail #${m.id}: ${err(e)}`); }
      }
    } catch (e) { errors.push(`mail: ${err(e)}`); }
  }

  // ④ then ② — stop what runs inside the hand's worktrees, then archive and remove them.
  let trees: readonly HandWorktree[] = [];
  // A hand still holding another cell keeps that cell's trees (and the processes in them): only trees naming this cell go.
  let othersHeld: readonly string[] = [];
  try { othersHeld = deps.heldCells(seat, cell); } catch (e) { errors.push(`held cells: ${err(e)}`); othersHeld = ['unknown']; }
  if (dir) {
    try {
      trees = deps.worktrees(dir).filter((w) => isInside(w.path, dir) && resolve(w.path) !== resolve(dir)
        && (!othersHeld.length || namesCell(`${w.branch ?? ''} ${w.path.split(sep).pop() ?? ''}`, cell)));
    } catch (e) { errors.push(`worktrees: ${err(e)}`); }
  }
  // Ignored files cannot ride an archive branch: such a tree stays (marked for a manual keep) and so do its processes.
  const keptIgnored = trees.filter((t) => t.remote || t.ignored !== false);
  trees = trees.filter((t) => !t.remote && t.ignored === false);
  const stopped: number[] = []; const stopFailed: number[] = [];
  if (trees.length) {
    try {
      for (const p of deps.processesUnder(trees.map((t) => t.path))) {
        if (!trees.some((t) => isInside(p.cwd, t.path))) continue;
        let ok = false; try { ok = deps.stop(p.pid); } catch { ok = false; }
        (ok ? stopped : stopFailed).push(p.pid);
      }
    } catch (e) { errors.push(`processes: ${err(e)}`); }
  }
  const worktrees: Array<{ path: string; branch: string | null; archived?: string; sha?: string; removed: boolean; kept?: 'ignored-files' | 'remote'; error?: string }> =
    keptIgnored.map((t) => ({ path: t.path, branch: t.branch, removed: false, kept: t.remote ? 'remote' : 'ignored-files' }));
  for (const wt of trees) {
    let archived: string | undefined; let sha: string | undefined;
    if (wt.dirty || wt.unpushed > 0) {
      const name = archiveBranchName(policy.archivePrefix, seat, `${cell}-${wt.path.split(sep).pop() ?? 'wt'}`, deps.now());
      try { sha = deps.archive(wt, name); archived = name; } catch (e) {
        // Never remove a tree whose work could not be kept.
        worktrees.push({ path: wt.path, branch: wt.branch, removed: false, error: `archive: ${err(e)}` }); errors.push(`archive ${wt.path}: ${err(e)}`); continue;
      }
    }
    try { deps.removeWorktree(wt); worktrees.push({ path: wt.path, branch: wt.branch, ...(archived ? { archived, sha } : {}), removed: true }); } catch (e) {
      worktrees.push({ path: wt.path, branch: wt.branch, ...(archived ? { archived, sha } : {}), removed: false, error: `remove: ${err(e)}` }); errors.push(`remove ${wt.path}: ${err(e)}`);
    }
  }

  // Reset affects the whole hand. Other WIP (or an unreadable WIP ledger) protects its session.
  let reset: { how: string; requested: boolean } | undefined;
  if (!othersHeld.length) {
    try {
      // An unknown runtime gets no guessed reset word (Terra #40824 must-fix 5): «unknown», nothing requested.
      const rt = deps.runtimeOf(seat); const how = rt ? policy.reset[rt] : undefined;
      if (!how) reset = { how: 'unknown', requested: false };
      else { let requested = false; try { requested = deps.requestReset(seat, how); } catch (e) { errors.push(`reset: ${err(e)}`); } reset = { how, requested }; }
    } catch (e) { errors.push(`runtime: ${err(e)}`); }
  }

  // ⑤ secret / env files — listed (removal is the next step).
  let secretFiles: string[] = [];
  if (dir && policy.secretGlobs.length) {
    try { secretFiles = deps.listDir(dir).filter((f) => policy.secretGlobs.some((g) => globMatch(g.toUpperCase(), f.toUpperCase()))).sort(); } catch (e) { errors.push(`secrets: ${err(e)}`); }
  }

  const report: HandReleaseReport = { ...base, status: errors.length || keptIgnored.length ? 'partial' : 'done', ...(coordinator ? { coordinator } : {}), claim: { writer, owner, ...(owner === 'swapped' && returnedOwner ? { returnedOwner } : {}) },
    tagsDropped, othersHeld, worktrees, stopped, stopFailed, mailForwarded, ...(blocksResumed.length ? { blocksResumed } : {}), ...(reset ? { reset } : {}), secretFiles, errors };
  try { deps.record(report); } catch { /* the ledger never blocks the return */ }
  return report;
}

// ── ⑦ first-turn readback after the return ───────────────────────────────────────────────────────────

/** ⑦ — did the hand take a first turn (a `work next` row) at or after its return? Reuses the #40819 readback (`firstTurnIn`).
 *  'ok' · 'quarantine' (no row by `readbackMin` after the return) · 'wait' (inside the window) · 'unknown' (ledger unreadable). */
export function readbackAfterRelease(input: { readonly seat: string; readonly releasedAt: string; readonly now: Date; readonly readbackMin: number },
  firstTurn: (l: { readonly host: string; readonly at: string }) => boolean | undefined): 'ok' | 'quarantine' | 'wait' | 'unknown' {
  let pulled: boolean | undefined;
  try { pulled = firstTurn({ host: input.seat.trim().toUpperCase(), at: input.releasedAt }); } catch { pulled = undefined; }
  if (pulled === true) return 'ok';
  if (pulled === undefined) return 'unknown';
  return (input.now.getTime() - Date.parse(input.releasedAt)) / 60_000 < input.readbackMin ? 'wait' : 'quarantine';
}
