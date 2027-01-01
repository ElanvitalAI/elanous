import type { ChecklistItem } from '../../../release-loop/checklist.js';
import type { HandPoolEntry } from '../../../seat/hand-pool.js';
import { seatAssign, type SeatAssignDeps } from '../../../seat/seat-assign.js';
import { loadSeatAssignPolicy } from '../../../seat/seat-assign-policy.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FINDING-REPAIR-POOL-ASSIGN-PICKS-BUSY-HAND',
  title: 'POOL excludes both holders and fails closed without the board',
  async run(ctx) {
    const now = new Date(Date.parse('2026-12-19T00:00:00Z') + ctx.seed);
    const item: ChecklistItem = { id: 'NEXT', title: 'Next', status: 'yellow', priority: 'P0', updatedAt: now.toISOString(), updatedBy: 'HQ' };
    const idle = (seat: string, since: number): HandPoolEntry =>
      ({ seat, since, home: 'HQ', state: 'idle', pane: 'IDLE', lent: false, closeCandidate: false });
    const effects: string[] = [];
    const deps: SeatAssignDeps = {
      now: () => now, coordinators: () => ({ hq: 'HQ', spaces: [] }),
      federationSeats: () => new Set(['OWNER', 'WRITER', 'FREE']),
      findCell: () => ({ version: '0.4.23', item }), writers: () => [],
      handPool: () => [idle('OWNER', 1), idle('WRITER', 2), idle('FREE', 3)],
      heldCells: () => [{ ...item, id: 'OLD', owner: 'owner/sub', writer: { seat: 'writer/sub', at: now.toISOString(), by: 'HQ' } }],
      wip1Policy: () => loadSeatAssignPolicy().wip1,
      assign: (_version, _id, seat) => { effects.push('write ' + seat); return { from: null, outcome: 'assigned' }; },
      post: mail => { effects.push('mail ' + mail.to); return { id: 1 }; },
      wake: async seat => { effects.push('wake ' + seat); return { result: 'injected' }; },
      pool: () => ({ hosts: [], scope: 'test', source: 'code-default' }),
    };
    const input = { seat: 'POOL', actor: 'HQ', cellId: item.id };
    const picked = await seatAssign(input, deps);
    const firstEffects = [...effects];
    effects.length = 0;
    const { heldCells: _heldCells, ...withoutBoard } = deps;
    const unavailable = await seatAssign(input, withoutBoard);
    const observed = { picked: picked.ok ? picked.seat : picked.code, effects: firstEffects,
      unavailable: unavailable.ok ? unavailable.seat : unavailable.code, unavailableEffects: [...effects] };
    ctx.recorder.event('finding-repair-pool-assign', observed);
    const expected = { picked: 'FREE', effects: ['write FREE', 'mail FREE', 'wake FREE'],
      unavailable: 'pool-empty', unavailableEffects: [] };
    if (JSON.stringify(observed) !== JSON.stringify(expected)) {
      return { ok: false, reason: 'POOL WIP verification failed', diff: `expected ${JSON.stringify(expected)}; observed ${JSON.stringify(observed)}` };
    }
    return { ok: true };
  },
}];
