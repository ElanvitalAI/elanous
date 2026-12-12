// STEWARD-ORG-TABLE-MISSING-OWNERS — a block on a liaison-map owner (DSP · TC · GUARDIAN) stays on that owner even when the
// seat registry is absent and the workspace file lists no such seat (12-12: «DSP 은 조직표에 없음 → OP» for every owner exception).
import { loadLiaisonMap } from '../../../kit/liaison/index.js';
import { knownBlockSeats } from '../../../kit/work-pull/block-known-seats.js';
import { workBlock, type CellBlockRow } from '../../../steward/space/cell-block.js';
import type { SimWorldScenario } from '../types.js';

function blockOn(on: string, known: Set<string>) {
  const rows: CellBlockRow[] = [];
  const mailedTo: string[] = [];
  const result = workBlock('SIM-HAND', 'SIM-CELL', { on, reason: 'writer handoff' }, {
    targetPane: 'unknown', isKnownSeat: (s) => known.has(s),
    now: () => 0, version: '0.4.13',
    cells: () => [{ id: 'SIM-CELL', status: 'yellow', owner: 'SIM-HAND' }],
    scopeOf: () => 'OP', blocks: () => rows, swap: () => ({ outcome: 'swapped' }),
    mail: ({ to }) => { mailedTo.push(to); return 1; },
    record: (row) => { rows.push(row); },
  });
  return { result, row: rows[0], mailedTo };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'STEWARD-ORG-TABLE-MISSING-OWNERS',
    title: 'Org table carries liaison-map owners — a block on DSP/TC/GUARDIAN is not rerouted to OP; an unknown address still is',
    async run(ctx) {
      // the 12-12 world: registry absent at ~/.elanous/seat-state · workspace lists only hands
      const known = knownBlockSeats({ registry: [], workspace: ['SIM-HAND'], liaison: loadLiaisonMap() });
      const cases: { on: string; expectOn: string; rerouted: boolean }[] = [
        { on: 'DSP', expectOn: 'DSP', rerouted: false },
        { on: 'TC', expectOn: 'TC', rerouted: false },
        { on: 'GUARDIAN', expectOn: 'GUARDIAN', rerouted: false },
        { on: 'SIM-NOBODY', expectOn: 'OP', rerouted: true },
      ];
      let reroutedToOp = 0;
      for (const c of cases) {
        const { result, row, mailedTo } = blockOn(c.on, known);
        ctx.recorder.event('work-block', { on: c.on, code: result.code, rowOn: row?.on, reroutedFrom: row?.reroutedFrom, mailedTo });
        if (row?.reroutedFrom) reroutedToOp++;
        if (result.code !== 0 || row?.on !== c.expectOn || Boolean(row?.reroutedFrom) !== c.rerouted) {
          return { ok: false, diff: `on ${c.on}: expected ${c.expectOn} rerouted=${c.rerouted}, observed ${row?.on} rerouted=${Boolean(row?.reroutedFrom)} (${result.line})` };
        }
      }
      ctx.recorder.event('simkit.metric', { reroutedToOp, cases: cases.length });
      if (reroutedToOp !== 1) return { ok: false, diff: `expected 1 reroute to OP, observed ${reroutedToOp}` };
      return { ok: true };
    },
  },
];
