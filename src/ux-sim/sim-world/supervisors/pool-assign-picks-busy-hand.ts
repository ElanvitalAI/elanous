import { HandPushWipError, type ChecklistItem } from '../../../release-loop/checklist.js';
import type { HandPoolEntry } from '../../../seat/hand-pool.js';
import { seatAssign, type SeatAssignDeps } from '../../../seat/seat-assign.js';
import { loadSeatAssignPolicy } from '../../../seat/seat-assign-policy.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'POOL-ASSIGN-PICKS-BUSY-HAND',
  title: 'POOL skips unavailable hands and retries a WIP refusal without displacing work',
  async run(ctx) {
    const policy = loadSeatAssignPolicy().wip1;
    const now = Date.parse('2026-12-19T00:00:00Z') + ctx.seed;
    const item: ChecklistItem = { id: 'NEXT', title: 'Next', status: 'yellow', priority: 'P0',
      updatedAt: new Date(now).toISOString(), updatedBy: 'HQ' };
    const idle = (seat: string, since: number): HandPoolEntry =>
      ({ seat, since, home: 'HQ', state: 'idle', pane: 'IDLE', lent: false, closeCandidate: false });
    const { pane: _, ...unknown } = idle('UNKNOWN', 0);
    const unavailable = [unknown, { ...idle('STALLED', 1), stalled: true },
      { ...idle('BUSY', 2), cell: 'CLAIM' }, idle('HELD', 3)];
    const effects: string[] = [];
    const deps: SeatAssignDeps = {
      now: () => new Date(now), coordinators: () => ({ hq: 'HQ', spaces: [] }),
      federationSeats: () => new Set([...unavailable.map(h => h.seat), 'RACE', 'FREE']),
      findCell: () => ({ version: '0.4.23', item }), writers: () => [],
      handPool: () => [...unavailable, idle('FREE', 5), idle('RACE', 4)],
      heldCells: () => [{ ...item, id: 'OLD', owner: 'HELD/sub', priority: 'P1',
        updatedAt: new Date(now - policy.activeWindowMs - 1).toISOString() }],
      wip1Policy: () => policy,
      returnToBoard: id => { effects.push('return ' + id); return { ok: true, line: id }; },
      assign: (_v, _id, seat) => {
        effects.push('try ' + seat);
        if (seat === 'RACE') throw new HandPushWipError('WIP changed under lock');
        return { from: null, outcome: 'assigned' };
      },
      post: mail => { effects.push('mail ' + mail.to); return { id: 1 }; },
      wake: async seat => { effects.push('wake ' + seat); return { result: 'injected' }; },
      pool: () => ({ hosts: [], scope: 'test', source: 'code-default' }),
    };
    const input = { seat: 'POOL', actor: 'HQ', cellId: item.id };
    const picked = await seatAssign(input, deps);
    const empty = await seatAssign(input, { ...deps, handPool: () => unavailable });
    const refused = await seatAssign(input, { ...deps, handPool: () => [idle('RACE', 4)] });
    const checks: string[] = [];
    const global = await seatAssign(input, { ...deps, directiveRefusal: ({ seat }) => {
      checks.push(seat);
      return 'Assignment paused';
    } });
    const observed = { checks, global: !global.ok && global.code, picked: picked.ok && picked.seat, empty: !empty.ok && empty.code,
      refused: !refused.ok && refused.code, effects };
    ctx.recorder.event('pool-assign', observed);
    if (observed.global !== 'crown-directive' || checks.join(',') !== 'RACE'
      || observed.picked !== 'FREE' || observed.empty !== 'pool-empty' || observed.refused !== 'wip-1'
      || effects.join(',') !== 'try RACE,try FREE,mail FREE,wake FREE,try RACE') {
      return { ok: false, reason: 'Unexpected POOL assignment or side effects', diff: JSON.stringify(observed) };
    }
    return { ok: true };
  },
}];
