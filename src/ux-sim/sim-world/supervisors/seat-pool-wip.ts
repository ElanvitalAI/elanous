import { buildMatchingTable } from '../../../resource-opt/matching-table.js';
import { buildHandPool, handPoolBoardLine, pickPoolHand } from '../../../seat/hand-pool.js';
import { loadSeatAssignPolicy } from '../../../seat/seat-assign-policy.js';
import { wip1Decide } from '../../../seat/seat-assign-wip1.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SEAT-POOL-IDLE-IGNORES-WIP-SUPERVISORS',
  title: 'An idle pane holding a writer lease leaves the hand pool until the hold expires',
  async run(ctx) {
    const start = Date.parse('2026-12-06T12:00:00Z');
    const policy = loadSeatAssignPolicy().wip1;
    const writerWindowMs = policy.activeWindowMs;
    const seats = new Set(['HAND-A', 'HAND-B']);
    const ladder = { hq: 'HQ', parentOf: () => 'SPACE', depthOf: () => 3 };
    const panes = [
      { seat: 'HAND-A', state: 'IDLE', since: start - 60_000 },
      { seat: 'HAND-B', state: 'IDLE', since: start },
    ];
    const held = {
      id: 'HELD', title: 'Held cell', status: 'yellow', priority: 'P1', owner: 'SPACE',
      updatedAt: new Date(start).toISOString(), writer: { seat: 'HAND-A', at: new Date(start).toISOString(), by: 'HAND-A' },
    } as const;
    const next = { id: 'NEXT', title: 'Next cell', status: 'yellow', priority: 'P1', updatedAt: held.updatedAt } as const;
    const observe = (now: number) => {
      const pool = buildHandPool({ now, seats, ladder, cells: [held], history: [],
        panes: new Map(panes.map(pane => [pane.seat, pane])), writerWindowMs });
      const table = buildMatchingTable({ now, version: '0.4.7', hqSeat: ladder.hq, panes, cells: [held, next],
        prs: [], greenLanes: [], judgeQueue: [], writerWindowMs });
      return {
        writer: pool.find(entry => entry.seat === 'HAND-A'),
        board: handPoolBoardLine(pool, now),
        pick: pickPoolHand(pool, 'SPACE')?.seat,
        idle: table.summary.idle,
        assignments: table.rows.flatMap(row => row.kind === 'assign' ? [{ seat: row.seat, cell: row.cell }] : []),
        guard: wip1Decide({ seat: 'HAND-A', cell: next, held: [held], pool, nowMs: now, policy }).kind,
      };
    };
    const live = observe(start + writerWindowMs);
    ctx.recorder.event('writer-hold-live', live);
    const expired = observe(start + writerWindowMs + 1);
    ctx.recorder.event('writer-hold-expired', expired);

    if (live.writer?.state !== 'working' || live.writer.cell !== held.id || live.writer.closeCandidate
      || !live.board.includes('idle 1 · working 1') || live.pick !== 'HAND-B' || live.idle !== 1 || live.guard !== 'refuse'
      || live.assignments.length !== 1 || live.assignments[0]?.seat !== 'HAND-B' || live.assignments[0]?.cell !== next.id
      || expired.writer?.state !== 'idle' || expired.idle !== 2 || expired.pick !== 'HAND-A' || expired.guard !== 'clear') {
      return { ok: false, reason: 'writer hold disagrees with pool or matching', diff: JSON.stringify({ live, expired }) };
    }
    return { ok: true };
  },
}];
