import { mock } from 'bun:test';

// GOAL-CLEAR-FU-49307-PROOF fixture — replaces ONLY the global board boundary (liveBoard →
// release-loop addItem on the live working version) with a recording fake. The sweep path
// under test (land-graph/train/clear-sweep.ts clearNode('review')) stays the real code and
// reads a real review ledger file from the temp stateRoot. Import this module BEFORE
// clear-sweep.js so the mock is registered when the module graph loads (VERB-DECIDE-BRAIN-
// DECIDER.fixture.ts pattern).
export const boardAdds: Array<Record<string, unknown>> = [];
let known = new Set<string>();

export function resetBoard(): void {
  boardAdds.length = 0;
  known.clear();
}

mock.module('../../../ux-sim/elan-sim/sweep/board.js', () => ({
  liveBoard: () => ({
    has: (id: string) => known.has(id),
    add: (cell: Record<string, unknown>) => { boardAdds.push(cell); known.add(String(cell.id)); },
  }),
  cellStatuses: (ids: readonly string[]) =>
    Object.fromEntries(ids.map(id => [id, known.has(id) ? 'yellow' : null])),
}));
