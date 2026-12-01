// SIM-WORLD supervisors · WORK-NEXT-AFTER-CUT (0.3.40 · 대표 11-29 05:1x «지금 버전 발행과 상관없이 3.40 계속 진행»).
// The 11-29 shape: the 0.3.39 cut ran 04:02 KST, the board pointer stays 0.3.39 until publish (board-flip step), and every
// hand's `eln work next` read «일감 0» for ~4 h while the 0.3.40 board held 326 🟡 cells.
// Per seed (ctx.seed … ctx.seed+4) one test universe (config-dir override — no operating ledger is opened): a schedule of
// four versions (one older, the cut board, the next, a later one — literal triples, numeric order on purpose), the
// current-board record on the cut board, and three REAL checklist boards. Twelve TC hands pull with the REAL workNext over
// the REAL ledger (listChecklist ⊕ swapOwnerIf compare-and-set), on the version the REAL resolver answers:
//   before the cut (cutAt ahead)              → working = the board · hands claim exactly the board's ready cells
//   cutAt passed, no cut.json (late cut)      → still the board
//   cut done (cutAt passed ⊕ cut.json)        → working = next · hands claim exactly the next board's ready cells, none of
//                                               the board's leftovers or the later board's · SeatAssign's target and the
//                                               DSP's board say next · the line names the cut and the reason
//   publish flips the board to next           → working = next, reason board (one value before and after the flip)
// Expected sets come from how the world was built (rule 11), never from the code under test.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getElanousConfigDirOverride, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { addItem, listChecklist, swapOwnerIf } from '../../../release-loop/checklist.js';
import { setBoard } from '../../../release-loop/current-board.js';
import { writeSchedule } from '../../../release-loop/feature-store.js';
import { liveWorkingVersion, workingBoardVersion } from '../../../release-loop/working-version.js';
import { liveSeatAssignDeps } from '../../../seat/seat-assign-live.js';
import { liveHandTitleReporter, shortCell } from '../../../seat/hand-tab-title.js';
import { routeHandMail, workingBoardHandCellLookups } from '../../../kit/mail-route/index.js';
import { workNext, type BoardCell } from '../../../steward/space/work-next.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });
/** Per seed: [older, cut board, next, later] — literal, never computed by the code under test. */
const VERSIONS: ReadonlyArray<readonly [string, string, string, string]> = [
  ['0.3.9', '0.3.39', '0.3.40', '0.4.1'],
  ['0.3.39', '0.3.40', '0.4.1', '0.4.2'],
  ['0.4.8', '0.4.9', '0.4.10', '0.4.11'],
  ['0.9.9', '1.0.0', '1.0.1', '1.0.2'],
  ['0.3.98', '0.3.99', '0.3.100', '0.4.1'],
];
const HANDS = Array.from({ length: 12 }, (_, i) => `TC-${i + 1}`);
const HOUR = 3_600_000;

function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

interface World { readonly root: string; readonly ready: Record<string, string[]>; readonly versions: readonly [string, string, string, string] }

/** One universe: schedules ⊕ board record on the cut board ⊕ three boards (ready = unowned yellow with a done-when). */
function build(ctx: SimWorldScenarioContext, seed: number): World {
  const versions = VERSIONS[((seed % 5) + 5) % 5]!;
  const [older, board, next, later] = versions;
  const root = join(ctx.universeRoot, `s${seed}`);
  mkdirSync(root, { recursive: true });
  setElanousConfigDir(root, 'programmatic');
  const now = Date.now();
  writeSchedule(older, { cutAt: new Date(now - 72 * HOUR).toISOString() }, 'SIM', root);
  writeSchedule(board, { cutAt: new Date(now + 2 * HOUR).toISOString() }, 'SIM', root);
  writeSchedule(next, { cutAt: new Date(now + 26 * HOUR).toISOString() }, 'SIM', root);
  writeSchedule(later, { cutAt: new Date(now + 50 * HOUR).toISOString() }, 'SIM', root);
  setBoard({ to: board, by: 'OP', cause: `sim WORK-NEXT-AFTER-CUT s${seed}`, ledgerRoot: root });
  const r = rng(seed);
  const ready: Record<string, string[]> = { [board]: [], [next]: [], [later]: [] };
  for (const [v, tag, nReady, nHeld] of [[board, 'CUT', 1 + Math.floor(r() * 4), 2], [next, 'NXT', 3 + Math.floor(r() * 6), 1], [later, 'LTR', 2, 0]] as const) {
    for (let i = 0; i < nReady; i++) {
      const id = `WNAC-${tag}-${seed}-${i}`;
      addItem(v, { id, title: `${tag} ready ${i}`, priority: (['P0', 'P1', 'P2'] as const)[Math.floor(r() * 3)]!, doneCriterion: `focused test ${i} green` });
      ready[v]!.push(id);
    }
    // held by a live hand of another space — never READY for a TC hand (the 11-29 cut board was all held/green)
    for (let i = 0; i < nHeld; i++) addItem(v, { id: `WNAC-${tag}-${seed}-H${i}`, title: `${tag} held ${i}`, owner: 'UX-1', doneCriterion: 'held' });
  }
  return { root, ready, versions };
}

/** Every hand pulls once on `version` (the REAL ledger) → the claimed ids, sorted, and how many said «일감 0». */
function pullAll(version: string): { claimed: string[]; empty: number } {
  const claimed: string[] = []; let empty = 0;
  for (const seat of HANDS) {
    const res = workNext(seat, {
      now: () => Date.now(), version, cells: () => listChecklist(version).items as readonly BoardCell[],
      scopeOf: (s) => s.split('-')[0]!, lastActiveMs: () => Date.now(), isCoordinator: (s) => s === 'TC', isJudge: () => false,
      swap: (id, input) => swapOwnerIf(version, id, input),
    });
    if (res.code === 0) claimed.push(res.cell.id); else if (res.code === 3) empty++;
  }
  return { claimed: claimed.sort(), empty };
}

const same = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((x, i) => x === b[i]);

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const prev = getElanousConfigDirOverride();
  const rows: Array<Record<string, unknown>> = [];
  try {
    for (let k = 0; k < 5; k++) {
      const seed = (ctx.seed + k) >>> 0;
      const w = build(ctx, seed);
      const [, board, next, later] = w.versions;
      // ① before the cut — the board
      const before = liveWorkingVersion();
      if (before.version !== board || before.reason !== 'board') return fail('before-cut-not-board', `seed ${seed}: ${before.line}`);
      if (liveSeatAssignDeps().targetVersion?.() !== board) return fail('before-cut-target', `seed ${seed}: ${liveSeatAssignDeps().targetVersion?.()}`);
      // WORK-NEXT-AFTER-CUT-READERS: a hand seat holding a cell on the next board is still idle on the cut board,
      // and mail-route lookups prime their cache on the cut board before the cut happens.
      const readerSeat = 'WK-H-SIM-1';
      mkdirSync(join(w.root, 'seat-state'), { recursive: true });
      writeFileSync(
        join(w.root, 'seat-state', 'seat-registry.json'),
        `${JSON.stringify({ version: 1, seats: [{ address: readerSeat, host: 'local', wake: 'none', replyBody: 'agent', optIn: false }] })}\n`,
      );
      const readerCell = `WNAC-NXT-${seed}-READER`;
      addItem(next, { id: readerCell, title: 'next board reader cell', owner: readerSeat, doneCriterion: 'title + mail route see next cell' });
      const titleSent: Array<{ title: string; model?: string }> = [];
      const titleReporter = liveHandTitleReporter({
        cwd: w.root,
        seat: () => readerSeat,
        spaceOf: () => 'TC',
        model: () => 'synth-terra',
        emit: (m) => { titleSent.push(m); },
      });
      const mailLookups = workingBoardHandCellLookups();
      const titleBeforeCut = await titleReporter.refresh('before-cut');
      if (titleBeforeCut !== `${readerSeat} · idle · terra`) return fail('before-cut-tab-title', `seed ${seed}: ${String(titleBeforeCut)}`);
      if (mailLookups.claimedCellOf(readerSeat) !== null) return fail('before-cut-mail-cell', `seed ${seed}: ${String(mailLookups.claimedCellOf(readerSeat))}`);
      const pre = pullAll(workingBoardVersion());
      if (!same(pre.claimed, [...w.ready[board]!].sort())) return fail('before-cut-claims', `seed ${seed}: ${pre.claimed.join(',')} ≠ ${w.ready[board]!.join(',')}`);
      // ② cutAt passed but no cut.json (the cut is late) — still the board
      writeSchedule(board, { cutAt: new Date(Date.now() - HOUR).toISOString() }, 'SIM', w.root);
      const late = liveWorkingVersion();
      if (late.version !== board || late.reason !== 'board') return fail('late-cut-moved', `seed ${seed}: ${late.line}`);
      // ③ the cut really happened (the cut step writes <release home>/cut.json) — the next scheduled board
      mkdirSync(join(w.root, 'release', board), { recursive: true });
      writeFileSync(join(w.root, 'release', board, 'cut.json'), `{"sha":"sim${seed}"}\n`);
      // a leftover ready cell on the cut board (landed work after the cut goes to the next release anyway)
      addItem(board, { id: `WNAC-CUT-${seed}-LEFT`, title: 'left after cut', doneCriterion: 'left' });
      const cut = liveWorkingVersion();
      if (cut.version !== next || cut.reason !== 'cut-done' || cut.board !== board) return fail('after-cut-not-next', `seed ${seed}: ${cut.line}`);
      if (!cut.line.startsWith(`working version ${next} — board ${board}: ${board} cut done (cutAt `) || !cut.line.endsWith(` passed · cut.json) → next scheduled ${next} (the board flips at publish)`))
        return fail('after-cut-line', `seed ${seed}: ${cut.line}`);
      const target = liveSeatAssignDeps().targetVersion?.();
      if (target !== next) return fail('after-cut-target', `seed ${seed}: SeatAssign target ${target} (want ${next})`);
      const steward = (await import('../../../loop-agent/bodies/hand-steward.js')).liveDeps(join(w.root, 'state'));
      const cells = await steward.readCells();
      if (cells?.version !== next) return fail('after-cut-dsp', `seed ${seed}: DSP board ${cells?.version ?? 'null'} (want ${next})`);
      const post = pullAll(workingBoardVersion());
      if (!same(post.claimed, [...w.ready[next]!].sort())) return fail('after-cut-claims', `seed ${seed}: ${post.claimed.join(',')} ≠ ${w.ready[next]!.join(',')}`);
      if (post.empty !== HANDS.length - w.ready[next]!.length) return fail('after-cut-empty', `seed ${seed}: ${post.empty} empty`);
      const owners = listChecklist(next).items.filter((i) => w.ready[next]!.includes(i.id)).map((i) => i.owner ?? '-');
      if (owners.some((o) => !HANDS.includes(o))) return fail('after-cut-ledger', `seed ${seed}: owners ${owners.join(',')}`);
      if (listChecklist(board).items.find((i) => i.id === `WNAC-CUT-${seed}-LEFT`)?.owner) return fail('after-cut-claimed-cut-board', `seed ${seed}`);
      if (listChecklist(later).items.some((i) => w.ready[later]!.includes(i.id) && i.owner)) return fail('after-cut-claimed-later', `seed ${seed}`);
      // WORK-NEXT-AFTER-CUT-READERS: immediately after the cut (board still unflipped), both hand-tab-title and
      // kit/mail-route/hand-cells must resolve the next scheduled board (invalidating any cut-board cache).
      const titleAfterCut = await titleReporter.refresh('after-cut');
      const expectedTitle = `${readerSeat} · TC · ${shortCell(readerCell)} · terra`;
      if (titleAfterCut !== expectedTitle) return fail('after-cut-tab-title', `seed ${seed}: ${String(titleAfterCut)} ≠ ${expectedTitle}`);
      const mailCellAfterCut = mailLookups.claimedCellOf(readerSeat);
      if (mailCellAfterCut !== readerCell) return fail('after-cut-mail-cell', `seed ${seed}: ${String(mailCellAfterCut)} ≠ ${readerCell}`);
      const mailOwnerAfterCut = mailLookups.cellOwnerOf(readerCell);
      if (mailOwnerAfterCut !== readerSeat) return fail('after-cut-mail-owner', `seed ${seed}: ${String(mailOwnerAfterCut)} ≠ ${readerSeat}`);
      const routed = await routeHandMail({
        from: readerSeat,
        to: 'TC',
        body: 'need scope clarification on my claimed cell',
        refs: ['block:blk-wnac', 'reason:HUMAN_DECISION', 'cause:cell-scope'],
      }, null, {
        claimedCellOf: mailLookups.claimedCellOf,
        cellOwnerOf: mailLookups.cellOwnerOf,
      });
      if (!routed || !routed.refs.includes(`hand-ask:cell-scope:${readerCell}`)) {
        return fail('after-cut-mail-route', `seed ${seed}: ${JSON.stringify(routed)}`);
      }
      // ④ publish flips the board to next — the same answer, now from the board itself
      setBoard({ to: next, by: 'OP', cause: `sim publish s${seed}`, ledgerRoot: w.root });
      const flipped = liveWorkingVersion();
      if (flipped.version !== next || flipped.reason !== 'board') return fail('after-flip', `seed ${seed}: ${flipped.line}`);
      rows.push({
        seed,
        board,
        next,
        readyBoard: w.ready[board]!.length,
        readyNext: w.ready[next]!.length,
        claimedAfterCut: post.claimed.length,
        titleAfterCut,
        mailCellAfterCut,
      });
    }
  } finally { resetElanousConfigDir(); if (prev) setElanousConfigDir(prev, 'programmatic'); }
  ctx.recorder.event('work-next-after-cut', { rows });
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WORK-NEXT-AFTER-CUT',
  title: 'cut done (cutAt passed ⊕ cut.json), board not flipped → work next · SeatAssign target · DSP use the next scheduled board and hands claim its cells · before the cut / a late cut → the current board · after the publish flip → the same next board',
  run,
}];
