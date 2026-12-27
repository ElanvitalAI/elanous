import { describe, expect, test } from 'bun:test';

// The idle knock uses the same unsolicited hand-pull contract as eln work next.
import { createSeatWorkPull, fileWipKnockStore, type WipKnockStore } from './seat-work-pull.js';
import { wireWorkPullKnock } from './work-pull-knock.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BoardCell, WorkNextDeps } from '../steward/space/work-next.js';

const NOW = Date.parse('2026-11-25T20:45:00Z');
const OLD = '2026-11-25T18:00:00Z';

// Federation in this test universe: TC = coordinator, TC-H-1/TC-H-2 = hands, JUD = judge coordinator, JUD-1 = judge hand.
const SCOPE: Record<string, string> = { 'TC-H-1': 'TC', 'TC-H-2': 'TC', 'JUD-1': 'JUD', TC: 'OP', JUD: 'OP' };

function universe(cells: BoardCell[], extra: Partial<WorkNextDeps> = {}) {
  const board = cells.map((c) => ({ ...c }));
  const swaps: Array<{ id: string; to: string; reason: string }> = [];
  const deps = (): WorkNextDeps => ({
    now: () => NOW,
    version: '9.9.9',
    cells: () => board,
    scopeOf: (s) => SCOPE[s] ?? 'OP',
    lastActiveMs: () => NOW,
    isCoordinator: (s) => s === 'TC' || s === 'JUD',
    isJudge: (s) => s === 'JUD' || s.startsWith('JUD-'),
    swap: (id, input) => {
      const cell = board.find((c) => c.id === id);
      if (!cell) return { outcome: 'missing' };
      if ((cell.owner ?? null) !== input.expectedOwner) return { outcome: 'lost' };
      (cell as { owner?: string }).owner = input.to;
      swaps.push({ id, to: input.to, reason: input.reason });
      return { outcome: 'swapped' };
    },
    ...extra,
  });
  return { board, swaps, deps };
}

const memStore = (): WipKnockStore => { const m = new Map<string, number>(); return { last: (k) => m.get(k), mark: (k, at) => { m.set(k, at); } }; };

function knock(seat: string, deps: () => WorkNextDeps, store: WipKnockStore = memStore(), now: () => number = () => NOW) {
  const notices: string[] = [];
  let injects = 0;
  const pull = createSeatWorkPull({
    seat, busy: () => false, workNextDeps: deps, wipStore: store, now,
    enqueueNotice: (text) => { notices.push(text); }, injectKey: () => { injects += 1; }, queueWake: 'WAKE',
  });
  return { pull, notices, injects: () => injects };
}

const leaderCells = (): BoardCell[] => ['L-1', 'L-2', 'L-3', 'L-4', 'L-5'].map((id) => ({ id, title: `leader cell ${id}`, status: 'yellow', owner: 'TC', priority: 'P1', updatedAt: OLD }));

describe('KNOCK-USES-WORK-NEXT', () => {
  test('the knock leaves coordinator-owned cells on the board', () => {
    const u = universe(leaderCells());
    const k = knock('TC-H-1', u.deps);
    expect(k.pull()).toMatchObject({ noWork: expect.stringContaining('coordinator-owned 5') });
    expect(u.swaps).toEqual([]);
    expect(k.notices).toEqual([]);
    expect(k.injects()).toBe(0);
  });

  test('judge seat never claims an implementation cell → «일감 0» with the work-next breakdown', () => {
    const u = universe(leaderCells());
    const k = knock('JUD-1', u.deps);
    const out = k.pull() as { noWork: string };
    expect(u.swaps).toEqual([]);
    expect(k.injects()).toBe(0);
    expect(out.noWork.startsWith('일감 0 — no READY cell in JUD or the pool (9.9.9) — board 5 · yellow 5 · done 0')).toBe(true);
    expect(out.noWork).toContain('claimable 0 · side judge');
  });

  test('an answered block in the pool is re-offered ahead of higher priority work', () => {
    const u = universe([
      { id: 'HI', title: 'p0 pool cell', status: 'yellow', priority: 'P0', updatedAt: OLD },
      { id: 'BLK', title: 'blocked earlier', status: 'yellow', priority: 'P2', updatedAt: OLD },
    ], { blockOf: (c) => (c.id === 'BLK' ? 'reoffer' : undefined), resume: () => {} });
    const out = knock('TC-H-1', u.deps).pull();
    expect(out).toEqual({ claimed: 'BLK' });
    expect(u.swaps.map((swap) => swap.id)).toEqual(['BLK']);
  });

  test('an unanswered own block does not reopen the turn through PR-DONE or an open PR', () => {
    const u = universe([
      { id: 'WAIT', title: 'waiting for an answer', status: 'yellow', owner: 'TC-H-1', priority: 'P0', updatedAt: OLD },
      { id: 'READY', title: 'ready pool cell', status: 'yellow', priority: 'P1', updatedAt: OLD },
    ], {
      blockOf: (cell) => cell.id === 'WAIT' ? 'blocked' : undefined,
      prDone: (cell) => cell.id === 'WAIT' ? 'push commits' : null,
      ownPrCells: () => [{ pr: 1, cell: 'WAIT' }],
    });
    expect(knock('TC-H-1', u.deps).pull()).toEqual({ claimed: 'READY' });
    expect(u.swaps.map((swap) => swap.id)).toEqual(['READY']);
  });

  test('idle hand holding a cell → one wip-continue turn; repeat within 15 min (even after restart) → none; after 15 min → one more', () => {
    const dir = mkdtempSync(join(tmpdir(), 'wip-continue-'));
    try {
      const u = universe([{ id: 'MINE', title: 'my cell', status: 'yellow', owner: 'TC-H-1', priority: 'P1', updatedAt: OLD }]);
      const store = () => fileWipKnockStore(join(dir, 'wip-continue-knocks.json'));
      let now = NOW;
      const k1 = knock('TC-H-1', u.deps, store(), () => now);
      expect(k1.pull()).toEqual({ claimed: 'MINE', wip: true });
      expect(k1.notices.length).toBe(1);
      expect(k1.notices[0]!.startsWith('[SEAT-WORK-PULL · wip-continue] continue your cell MINE: take the next step toward its done-when.')).toBe(true);
      expect(k1.notices[0]).toContain('close it green with that evidence');
      expect(k1.notices[0]).toContain('eln work block MINE --on <seat>');
      now = NOW + 14 * 60_000;
      const k2 = knock('TC-H-1', u.deps, store(), () => now); // a restarted TUI reads the same file
      expect((k2.pull() as { noWork: string }).noWork).toContain('wip-continue knocked 14 min ago');
      expect(k2.injects()).toBe(0);
      now = NOW + 15 * 60_000;
      expect(k2.pull()).toEqual({ claimed: 'MINE', wip: true });
      expect(u.swaps).toEqual([]);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  test('the knock logs a wip-continue as claimed:wip-continue with the cell', () => {
    const logs: unknown[] = [];
    let fire: () => void = () => {};
    wireWorkPullKnock({ pull: () => ({ claimed: 'MINE', wip: true }), personTurnStarted: () => true, schedule: (f) => { fire = f; return () => {}; }, log: (_e, d) => { logs.push(d); } });
    fire();
    expect(logs).toEqual([{ claimed: 'wip-continue', cell: 'MINE' }]);
  });

  test('deps failure → noWork line, no notice (knock never throws)', () => {
    const k = knock('TC-H-1', () => { throw new Error('ladder unreadable'); });
    expect(k.pull()).toEqual({ noWork: '일감 조회 실패 — ladder unreadable' });
    expect(k.notices).toEqual([]);
  });

  test('SEAT-WORK-PULL-SKIP-COORDINATOR — unmet-predecessor own cell and writer-less coordinator board cells never fire wip-continue', () => {
    // 1. Hand holding a cell whose predecessor is still yellow → does NOT fire wip-continue; claims READY cell instead.
    const uHand = universe([
      { id: 'PRE-OPEN', title: 'open predecessor', status: 'yellow', owner: 'TC-H-2', priority: 'P1', updatedAt: OLD },
      { id: 'WAIT-PRE', title: 'blocked by predecessor', status: 'yellow', owner: 'TC-H-1', predecessors: ['PRE-OPEN'], priority: 'P0', updatedAt: OLD },
      { id: 'READY-CELL', title: 'ready cell', status: 'yellow', priority: 'P1', updatedAt: OLD },
    ]);
    const kHand = knock('TC-H-1', uHand.deps);
    expect(kHand.pull()).toEqual({ claimed: 'READY-CELL' });
    expect(kHand.notices[0]).toContain('[SEAT-WORK-PULL · eln work next] READY-CELL');
    expect(kHand.notices[0]).not.toContain('wip-continue');

    // 2. Coordinator owning board cells without writer → skips the pull altogether, even on repeat.
    const uCoord = universe(leaderCells());
    let coordReads = 0;
    const kCoord = knock('TC', () => { coordReads += 1; return uCoord.deps(); });
    expect(kCoord.pull()).toBeNull();
    expect(kCoord.pull()).toBeNull();
    expect(coordReads).toBe(0);
    expect(uCoord.swaps).toEqual([]);
    expect(kCoord.notices).toEqual([]);
    expect(kCoord.injects()).toBe(0);

    // 3. Board read failure thrown inside workNext.cells() is observed cleanly as noWork without throws, notices, or swaps.
    const uBoardFail = universe([], { cells: () => { throw new Error('board read failed: sqlite busy'); } });
    const kFail = knock('TC-H-1', uBoardFail.deps);
    expect(kFail.pull()).toEqual({ noWork: '일감 조회 실패 — board read failed: sqlite busy' });
    expect(uBoardFail.swaps).toEqual([]);
    expect(kFail.notices).toEqual([]);
    expect(kFail.injects()).toBe(0);
  });
});
