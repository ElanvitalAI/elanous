// HAND-RELEASE-SANITIZE — the live deps of the return ritual (kit/hand-release/index.ts releaseHand) and its two doors:
// the completion hook (fed-state/work-event.ts onHandWorkEnded) and `eln work release <cell>`.
// Every live dep touches only the hand's own things: its board claim (compare-and-swap), its seat folder's worktrees, processes
// whose cwd is inside those worktrees (exact PID · never self or an ancestor), and mail addressed to it.
import { closeCellBlock } from '../work-pull/block-close.js';
import { appendFileSync, lstatSync, mkdirSync, readdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { elanousStateRoot } from '../../autopilot/state-paths.js';
import { stateDirSourceForChild } from '../../agent/identity-env.js';
import { effectiveInstanceRoot, prodInstanceRoot } from '../../instance/resolve.js';
import { recordFact } from '../../fed-state/ledger.js';
import {
  clearWriterWithLease, formatReleaseClaim, heldOnBoards, loadHandReleasePolicy, releaseHand, releaseHeldBoards, releaseWorkingVersion,
  type HandBlockRow, type HandMail, type HandReleaseDeps, type HandReleaseEvent, type HandReleasePolicy, type HandReleaseReport,
} from './index.js';
import { archiveWorktree, findWorktrees, removeLinkedWorktree, trustedHandDir } from './worktrees.js';
import { processesUnder, stopPid } from './processes.js';

export { archiveWorktree, findWorktrees, removeLinkedWorktree, trustedHandDir, worktreeBranchFromFiles, type FindWorktreesOpts } from './worktrees.js';
export { processesUnder, stopPid } from './processes.js';

export function ritualLedgerPath(stateRoot = elanousStateRoot()): string { return join(stateRoot, 'hand-release', 'rituals.jsonl'); }

/** Every live entry point (hook · CLI · live deps) refuses inside a test run — a test never sanitizes a real seat (must-fix 3). */
export const inTestUniverse = (): boolean => process.env.NODE_ENV === 'test';
const TEST_REFUSAL = 'refused in a test run (NODE_ENV=test) — the live ritual never touches a real seat from a test';

const firstSeat = (v: string | null | undefined): string => (v ?? '').trim().split(/[/:\s]/u)[0]!.toUpperCase();

/** LAND-REPAIR-43630 — the live ritual's board wiring as one pure function: the boards it reads (called-for · the live
 *  working version · every scheduled board) and the hand's other-WIP reader over them. An unreadable working version is
 *  fail-closed (other WIP unknown → no session reset). `liveHandReleaseDeps` uses exactly this; tests inject the readers. */
export function releaseBoardWiring(input: {
  readonly calledFor: string; readonly liveWorking: () => string; readonly scheduled: () => readonly string[];
  readonly isBoard: (v: string) => boolean; readonly canon: (seat: string) => string; readonly boards?: readonly string[];
  readonly items: (version: string) => ReadonlyArray<{ id: string; status: string; owner?: string; writer?: { seat: string } }>;
}): { readonly boards: readonly string[]; readonly working: string | undefined; readonly heldCells: (seat: string, except: string) => string[] } {
  const working = releaseWorkingVersion(input.liveWorking);
  const boards = input.boards ?? releaseHeldBoards(input.calledFor, working ?? '', input.scheduled(), input.isBoard);
  const heldCells = (seat: string, except: string): string[] => heldOnBoards(boards, input.items,
    (i) => [i.owner, i.writer?.seat].some((s) => !!firstSeat(s) && input.canon(firstSeat(s)) === input.canon(seat)), except, working !== undefined);
  return { boards, working, heldCells };
}

/** The live deps (the board of the working version · the seat folder beside <seat-state> · the msg store · fed-state). */
export function liveHandReleaseDeps(policy: HandReleasePolicy, opts: { version?: string; seatStateRoot?: string; boards?: readonly string[] } = {}): HandReleaseDeps {
  if (inTestUniverse()) throw new Error(TEST_REFUSAL);
  const remote = new Map<string, ReturnType<typeof import('../stall-elan/tab-recovery.js').remoteInventory>>();
  const req = <T>(p: string): T => require(p) as T;
  const checklist = req<typeof import('../../release-loop/checklist.js')>('../../release-loop/checklist.js');
  const version = opts.version ?? req<typeof import('../../release-loop/working-version.js')>('../../release-loop/working-version.js').liveWorkingVersion().version;
  const { defaultSeatStateRoot } = req<typeof import('../../knowledge/docs-roots.js')>('../../knowledge/docs-roots.js');
  const instance = effectiveInstanceRoot();
  const prod = prodInstanceRoot();
  const seatStateRoot = opts.seatStateRoot ?? defaultSeatStateRoot(instance === prod ? process.env : { ELANOUS_STATE_DIR: instance, ELANOUS_STATE_DIR_SOURCE: stateDirSourceForChild(instance) });
  const seatRoots = new Set([join(dirname(seatStateRoot), policy.seatsDir)]);
  // A production state stamp masks HQ. Never widen an isolated or explicitly supplied root.
  if (!opts.seatStateRoot && instance === prod && dirname(seatStateRoot) === prod) {
    seatRoots.add(join(dirname(defaultSeatStateRoot({})), policy.seatsDir));
  }
  const msg = req<typeof import('../../msg/msg-store.js')>('../../msg/msg-store.js');
  // HAND-RELEASE-MULTI-BOARD ① — every board the ritual reads: the one it was called for, the working board, every
  // scheduled board (releaseHeldBoards · liveCellBoard already walks the same boards for the version resolution).
  const walk = req<typeof import('../work-pull/board-walk-live.js')>('../work-pull/board-walk-live.js');
  const isBoardVersion = (v: string): boolean => req<typeof import('../../release-loop/current-board.js')>('../../release-loop/current-board.js').isBoardVersion(v);
  const cb = req<typeof import('../../steward/space/cell-block.js')>('../../steward/space/cell-block.js');
  const bq = req<typeof import('../work-pull/block-question.js')>('../work-pull/block-question.js');
  const canon = (s: string): string => { try { return msg.canonicalSeatId(s); } catch { return s.trim().toUpperCase(); } };
  // LAND-REPAIR-43630 — the boards and the held-cells reader come from one pure wiring (releaseBoardWiring) the tests run as is.
  const wiring = releaseBoardWiring({
    calledFor: version,
    liveWorking: () => req<typeof import('../../release-loop/working-version.js')>('../../release-loop/working-version.js').liveWorkingVersion().version,
    scheduled: () => walk.liveScheduledVersions(), isBoard: isBoardVersion,
    items: (v) => checklist.listChecklist(v).items as Array<{ id: string; status: string; owner?: string; writer?: { seat: string } }>,
    canon, ...(opts.boards ? { boards: opts.boards } : {}),
  });
  const boards = wiring.boards;
  const versionOfClaim = (vs: readonly string[], cell: string): string | undefined => {
    for (const v of vs) {
      try { if ((checklist.listChecklist(v).items as Array<{ id: string }>).some((i) => i.id === cell)) return v; } catch { /* a board that cannot be read is skipped */ }
    }
    return undefined;
  };
  const cellBlockPath = (): string => cb.cellBlocksPath(effectiveInstanceRoot());
  return {
    now: () => new Date(),
    // HAND-RELEASE-MULTI-BOARD ① — the ritual was called for ONE board, but the hand's claim may sit on another: read
    // the claim from every active board (the one whose cell id matches wins; a 0.4.3 fallthrough cell with the working
    // 0.4.2 board no longer answers «claim writer=not-held»).
    claim: (cell) => {
      for (const v of boards) {
        const board = checklist.listChecklist(v);
        const items = board.items;
        const item = items.find((i) => i.id === cell);
        if (item) {
          const previous = [...board.history].reverse().find((h) => h.id === cell && h.field === 'claim' && typeof h.to === 'string' && canon(firstSeat(h.to)) === canon(firstSeat(item.owner)));
          return { cell, status: item.status, owner: item.owner ?? null, writer: item.writer?.seat ?? null, previousOwner: typeof previous?.from === 'string' ? previous.from : null };
        }
      }
      return null;
    },
    // HAND-RELEASE-MULTI-BOARD ① — CAS writes stay on the board the claim came from (releaseHeldBoards order = the board
    // the cell lives on first): setWriterIf/swapOwnerIf already read their own row again, so the target version is right.
    clearWriter: (c, actor) => {
      const claimVersion = versionOfClaim(boards, c.cell) ?? version;
      return clearWriterWithLease(c, (writer) => {
        const leaseMod = req<typeof import('../../nexus/cell-writer-lease.js')>('../../nexus/cell-writer-lease.js');
        leaseMod.releaseLease(leaseMod.fileLeaseStore(join(effectiveInstanceRoot(), 'nexus', 'cell-writer-leases.jsonl')), { version: claimVersion, cell: c.cell, seat: writer, nowMs: Date.now() });
      }, () => checklist.setWriterIf(claimVersion, c.cell, { expectedOwner: c.owner, expectedWriter: c.writer, to: null, actor, reason: 'hand-release: the hand returned the cell' }).outcome,
      (writer) => {
        const back = checklist.setWriterIf(claimVersion, c.cell, { expectedOwner: c.owner, expectedWriter: null, to: writer, actor, reason: 'hand-release: lease close failed — writer restored for retry' }).outcome;
        if (back !== 'swapped') throw new Error(`restore ${back}`);
      });
    },
    returnOwner: (c, to, actor) => checklist.swapOwnerIf(versionOfClaim(boards, c.cell) ?? version, c.cell, { expectedOwner: c.owner, to, actor, reason: 'hand-release: restore the previous owner' }).outcome,
    // HAND-RELEASE-MULTI-BOARD ① — every active board, not the one board: a hand holding a 0.4.5 cell while its 0.4.3
    // cell is released keeps the 0.4.5 cell's trees (othersHeld sees it, the worktree filter spares it).
    heldCells: wiring.heldCells,
    canonSeat: canon,
    coordinatorOf: (seat, c) => {
      const owner = firstSeat(c?.owner);
      if (owner && canon(owner) !== canon(seat)) return owner;
      return req<typeof import('../../msg/hand-raise-ladder.js')>('../../msg/hand-raise-ladder.js').loadFederationLadder().parentOf(seat);
    },
    seatDir: (seat) => {
      if (seat.includes('/') || seat.includes('\\')) throw new Error('invalid hand folder name');
      const reg = req<typeof import('../../loops/seat-registry.js')>('../../loops/seat-registry.js');
      const read = reg.readSeatRegistry(reg.seatRegistryPath(seatStateRoot));
      const row = read.status === 'ready' && read.registry.seats.find(r => r.address === seat);
      if (row && row.host !== 'local' && row.target?.startsWith('els:')) {
        const { remoteInventory } = req<typeof import('../stall-elan/tab-recovery.js')>('../stall-elan/tab-recovery.js');
        const { tabDir, recentTab } = req<typeof import('../host-readiness/hand-tab.js')>('../host-readiness/hand-tab.js');
        const f = recentTab(elanousStateRoot(), seat);
        if (!f || f.ref !== row.host + ':' + row.target.slice(4)) throw Error('Remote seat layout not observed by GUARDIAN');
        const dir = tabDir(f, policy.seatsDir);
        remote.set(dir, remoteInventory(f, false));
        return dir;
      }
      // A registry binding on another host must never resolve to a same-named local folder.
      // Only the observed ELS holder above supplies a verified remote directory.
      if (row && row.host !== 'local') throw new Error(`remote seat directory for ${seat} on ${row.host} is not observed`);
      for (const root of seatRoots) {
        // Only the seat folder itself being absent permits fallback; a broken or unreadable parent `seats` link must throw.
        if (!lstatSync(root, { throwIfNoEntry: false })) continue;
        if (!statSync(root).isDirectory()) throw new Error(`seats root ${root} is not a directory`);
        const dir = join(root, seat);
        // Only absence permits fallback. A link or an unreadable folder must fail closed.
        if (!lstatSync(dir, { throwIfNoEntry: false })) continue;
        trustedHandDir(dir, root);
        return dir;
      }
      throw new Error(`no seat directory for ${seat} under ${[...seatRoots].join(' or ')}`);
    },
    worktrees: (dir) => {
      const remoteTrees = remote.get(dir)?.trees.map(t => ({ ...t, remote: true as const }));
      if (remoteTrees) return remoteTrees;
      const root = dirname(dir);
      if (!seatRoots.has(root)) throw new Error('untrusted seats root');
      return findWorktrees(dir, policy.worktreeDepth, root);
    },
    archive: (wt, branch) => archiveWorktree(wt, branch, `hand-release: kept unsaved work (${branch})`),
    removeWorktree: removeLinkedWorktree,
    processesUnder: (roots) => processesUnder(roots),
    stop: stopPid,
    unreadMail: (seat) => {
      const store = msg.openMsgStore(msg.defaultMsgStorePath());
      try { return store.list(seat, store.getCursor(seat)).map((m) => ({ id: m.id, from: m.from, body: m.body, ...(m.refs ? { refs: m.refs } : {}) })); } finally { store.close(); }
    },
    forwardMail: (seat, m: HandMail, to, cell) => {
      const store = msg.openMsgStore(msg.defaultMsgStorePath());
      try {
        const sent = store.append({ from: seat, to, kind: 'coord', intent: 'info', refs: [cell, `msg:${m.id}`],
          body: `[hand-release] ${seat} returned ${cell} — unhandled mail #${m.id} from ${m.from}: ${m.body.slice(0, 400)}` });
        store.ackMessage(seat, m.id);
        return sent.id;
      } finally { store.close(); }
    },
    runtimeOf: (seat) => {
      const reg = req<typeof import('../../loops/seat-registry.js')>('../../loops/seat-registry.js');
      const read = reg.readSeatRegistry(reg.seatRegistryPath(seatStateRoot));
      return read.status === 'ready' ? read.registry.seats.find((b) => b.address.toUpperCase() === seat)?.runtime : undefined;
    },
    requestReset: (seat, how) => recordFact({ type: 'hand', seat, state: 'reset-requested', kind: how, source: 'hand-release' }),
    // HAND-RELEASE-BLOCK-RESUME ② — the open block on the released cell (any board · cell-blocks.jsonl at the instance
    // root). A park row is the hand's own wait: never resumed, never removed.
    openBlock: (cell): HandBlockRow | undefined => {
      const rows = cb.readCellBlockRows(cellBlockPath()).filter((row) => row.cell === cell);
      const board = versionOfClaim(boards, cell) ?? version;
      for (const candidate of new Set([board, ...rows.map((row) => row.version)])) {
        const block = cb.openBlocks(rows, candidate).get(cell);
        if (block && !block.park) return block;
      }
      return undefined;
    },
    resumeBlock: (block, actor, reason) => closeCellBlock(cellBlockPath(), {
      disposition: 'pool',
      blockAt: block.at,
      row: bq.buildResumeBlockRow(block, { at: new Date().toISOString(), by: actor, reason, closeStatus: 'closed-unanswered' }),
    }),
    listDir: (dir) => { try { return remote.get(dir)?.files ?? readdirSync(dir); } catch { return []; } },
    record: (report) => recordRitual(report),
  };
}

/** The path ledger row ⊕ the fed-state fact `hand:released` (ref = the archive branches). Fail-open. */
export function recordRitual(report: HandReleaseReport, ledger = ritualLedgerPath()): void {
  try {
    if (!(process.env.NODE_ENV === 'test' && !process.env.ELANOUS_FED_STATE_IN_TEST)) { mkdirSync(dirname(ledger), { recursive: true }); appendFileSync(ledger, `${JSON.stringify(report)}\n`); }
  } catch { /* fail-open */ }
  const kept = (report.worktrees ?? []).flatMap((w) => (w.archived ? [w.archived] : []));
  recordFact({ type: 'hand', seat: report.seat, cell: report.cell, state: report.status === 'skipped' ? 'release-skipped' : report.status === 'partial' ? 'release-partial' : 'released', ...(kept.length ? { ref: kept.join(' ') } : {}), source: 'hand-release' });
}

/** The completion hook body: run the ritual for a pool hand when the policy names the event. Never throws. */
export function releaseHandLive(e: { seat: string; cell: string; event: HandReleaseEvent }): HandReleaseReport | null {
  try {
    if (inTestUniverse()) return null; // unit tests never sanitize a real seat
    const policy = loadHandReleasePolicy();
    // WORK-NEXT-ALL-ACTIVE-VERSIONS ① — the board the cell is on (a fallthrough cell lives on a later board).
    let version: string | undefined;
    try { version = (require('../work-pull/board-walk-live.js') as typeof import('../work-pull/board-walk-live.js')).liveCellBoard(e.cell).version; } catch { version = undefined; }
    return releaseHand(e, policy, liveHandReleaseDeps(policy, version ? { version } : {}));
  } catch { return null; }
}

/** Format a hand-release ritual result for CLI callers (`runWorkReleaseCli` & `hand stop`). */
export async function runWorkReleaseWithReport(cellId: string, opts: { seat?: string; version?: string; json?: boolean }): Promise<{ readonly exitCode: number; readonly report?: HandReleaseReport }> {
  if (inTestUniverse()) { console.error(`work release: ${TEST_REFUSAL}`); return { exitCode: 2 }; }
  const { resolveSeatId } = await import('../../tui/seat-mail-boot.js');
  const seat = (opts.seat ?? process.env.ELANOUS_TRACK ?? resolveSeatId(process.cwd()) ?? '').trim().toUpperCase();
  if (!seat) { console.error('work release: no seat (run from seats/<SEAT>, set ELANOUS_TRACK, or pass --seat)'); return { exitCode: 2 }; }
  let policy: HandReleasePolicy;
  try { policy = loadHandReleasePolicy(); } catch (e) { console.error(`work release: ${(e as Error).message}`); return { exitCode: 2 }; }
  // WORK-NEXT-ALL-ACTIVE-VERSIONS ① — no --version: the board the cell is on (12-01: a 0.4.3 cell answered «claim writer=not-held»
  // because the ritual read the working 0.4.2 board).
  const version = (await import('../work-pull/board-walk-live.js')).liveCellBoard(cellId, opts.version ? { version: opts.version } : {}).version;
  const report = releaseHand({ seat, cell: cellId, event: 'released' }, policy, liveHandReleaseDeps(policy, { version }));
  if (opts.json) console.log(JSON.stringify(report));
  else {
    console.log(`hand-release ${report.status} · ${seat} · ${cellId}${report.reason ? ` · ${report.reason}` : ''}`);
    if (report.status !== 'skipped') {
      if (report.othersHeld?.length) console.log(`  still holding ${report.othersHeld.join(', ')} — only ${cellId} trees cleared`);
      console.log(formatReleaseClaim(report));
      for (const w of report.worktrees ?? []) console.log(`  ② ${w.removed ? 'removed' : 'KEPT'}${w.kept ? ` (${w.kept} — keep by hand)` : ''} ${w.path}${w.archived ? ` · kept on ${w.archived} (${w.sha?.slice(0, 12)})` : ''}${w.error ? ` · ${w.error}` : ''}`);
      console.log(`  ③ reset ${report.othersHeld?.length ? 'deferred while other WIP may be active' : `${report.reset?.how ?? '?'} ${report.reset?.requested ? 'requested' : 'NOT recorded'}`} · ④ stopped ${report.stopped?.length ?? 0}${report.stopFailed?.length ? ` · failed ${report.stopFailed.join(',')}` : ''}`);
      console.log(`  ⑤ secret files ${report.secretFiles?.length ? report.secretFiles.join(', ') : 'none'} · ⑥ mail forwarded ${report.mailForwarded?.length ?? 0}${report.coordinator ? ` · coordinator=${report.coordinator}` : ''}`);
      for (const e of report.errors) console.log(`  ! ${e}`);
    }
  }
  return { exitCode: report.status === 'partial' ? 1 : 0, report };
}

export type HandReleaseStopSummaryInput = Partial<Pick<
  HandReleaseReport,
  'claim' | 'tagsDropped' | 'worktrees' | 'stopped' | 'stopFailed' | 'mailForwarded' | 'reset' | 'secretFiles' | 'errors'
>>;

/** Format a release status string for `eln hand stop` without mislabeling an already-released cell as `released (partial)`. */
export function summarizeReleaseForHandStop(exitCode: number, report?: HandReleaseStopSummaryInput): string {
  if (exitCode === 0) return 'released';
  if (exitCode === 1) {
    const unchangedNotHeld =
      report?.claim?.writer === 'not-held' &&
      report?.claim?.owner === 'not-held' &&
      (report.errors?.length ?? 0) === 0 &&
      (report.tagsDropped?.length ?? 0) === 0 &&
      (report.worktrees?.length ?? 0) === 0 &&
      (report.stopped?.length ?? 0) === 0 &&
      (report.stopFailed?.length ?? 0) === 0 &&
      (report.mailForwarded?.length ?? 0) === 0 &&
      !report.reset?.requested &&
      (report.secretFiles?.length ?? 0) === 0;
    if (unchangedNotHeld) {
      return 'already-released (unchanged)';
    }
    return 'released (partial — the ritual lines above name the step it skipped)';
  }
  return `release exit ${exitCode}`;
}

/** `eln work release <cell>` — the hand returns its cell and itself to the pool (event `released`). */
export async function runWorkReleaseCli(cellId: string, opts: { seat?: string; version?: string; json?: boolean }): Promise<number> {
  return (await runWorkReleaseWithReport(cellId, opts)).exitCode;
}
