// SUPPLY-AUTO-PULL-NEXT-VERSIONS — when the current board's queue is below the
// depth bar and a fleet lane is empty, the next board's yellow cells are
// dispatched with no person in the loop. Seed only moves cell ids that cannot
// change the verdict.
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const DEPTH_BAR = 8;
const BATCH = 20;

export interface SupplyCell {
  readonly id: string;
  readonly board: 'current' | 'next' | 'after-next';
  readonly priority: 'P0' | 'P1' | 'P2';
  readonly landed: boolean;
  readonly openPr: boolean;
  readonly needsPerson: boolean;
}

export interface SupplyDispatch {
  readonly cellId: string;
  readonly board: SupplyCell['board'];
  readonly lane: string;
  readonly by: 'auto';
}

/** Eligible = not landed, no open PR, no person required. P0 before P1; later boards only after the current one is empty of those. */
export function pullNextVersionCells(input: {
  readonly queueDepth: number;
  readonly emptyLanes: readonly string[];
  readonly cells: readonly SupplyCell[];
}): readonly SupplyDispatch[] {
  if (input.queueDepth >= DEPTH_BAR || input.emptyLanes.length === 0) return [];
  const eligible = (board: SupplyCell['board'], priority: SupplyCell['priority']) =>
    input.cells.filter((cell) => cell.board === board && cell.priority === priority && !cell.landed && !cell.openPr && !cell.needsPerson);
  const ordered = [
    ...eligible('current', 'P0'), ...eligible('current', 'P1'),
    ...eligible('next', 'P0'), ...eligible('next', 'P1'),
    ...eligible('after-next', 'P0'), ...eligible('after-next', 'P1'),
  ];
  const take = Math.min(BATCH, input.emptyLanes.length, ordered.length);
  return ordered.slice(0, take).map((cell, index) => ({
    cellId: cell.id,
    board: cell.board,
    lane: input.emptyLanes[index]!,
    by: 'auto',
  }));
}

const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });

const CELLS: readonly SupplyCell[] = [
  { id: 'CUR-P0-LANDED', board: 'current', priority: 'P0', landed: true, openPr: false, needsPerson: false },
  { id: 'CUR-P0-PR', board: 'current', priority: 'P0', landed: false, openPr: true, needsPerson: false },
  { id: 'CUR-P0-HUMAN', board: 'current', priority: 'P0', landed: false, openPr: false, needsPerson: true },
  { id: 'NEXT-P0-A', board: 'next', priority: 'P0', landed: false, openPr: false, needsPerson: false },
  { id: 'NEXT-P1-B', board: 'next', priority: 'P1', landed: false, openPr: false, needsPerson: false },
  { id: 'NEXT-P0-PR', board: 'next', priority: 'P0', landed: false, openPr: true, needsPerson: false },
  { id: 'AFTER-P0-C', board: 'after-next', priority: 'P0', landed: false, openPr: false, needsPerson: false },
  { id: 'AFTER-P2-SKIP', board: 'after-next', priority: 'P2', landed: false, openPr: false, needsPerson: false },
];

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'auto-pull-next-versions',
    title: 'queue depth below the bar and an empty lane dispatches the next board cell with no person',
    async run(ctx) {
      const depth = Math.floor(ctx.random() * DEPTH_BAR);
      const lane = `lane-${1 + Math.floor(ctx.random() * 3)}`;
      const dispatched = pullNextVersionCells({ queueDepth: depth, emptyLanes: [lane], cells: CELLS });
      const held = pullNextVersionCells({ queueDepth: DEPTH_BAR, emptyLanes: [lane], cells: CELLS });
      const full = pullNextVersionCells({ queueDepth: depth, emptyLanes: [], cells: CELLS });
      ctx.recorder.event('supply:auto-pull', {
        depth,
        lane,
        dispatched: dispatched.map((row) => row.cellId),
        held: held.length,
        full: full.length,
      });
      if (dispatched.length !== 1) return fail('no-dispatch', JSON.stringify(dispatched));
      const row = dispatched[0]!;
      if (row.cellId !== 'NEXT-P0-A' || row.board !== 'next' || row.lane !== lane || row.by !== 'auto') {
        return fail('wrong-cell', JSON.stringify(row));
      }
      if (held.length !== 0 || full.length !== 0) return fail('fired-when-supplied', `held=${held.length} full=${full.length}`);
      return { ok: true };
    },
  },
];
