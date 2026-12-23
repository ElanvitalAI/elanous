// Partial evidence: work-next refuses an unreadable PR snapshot.
import { liveBusyOf } from '../../../kit/cell-busy/live.js';
import type { WorkNextContext } from '../../../kit/work-pull/board-walk-live.js';
import type { BoardCell } from '../../../steward/space/work-next.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CELL-PR-LINK-READ-BY-ASSIGN',
  title: 'Work next blocks an unreadable PR snapshot',
  async run(ctx) {
    const source = { knownSeats: () => new Set<string>(), openPrs: () => { throw new Error('offline'); } } as unknown as WorkNextContext;
    const busy = liveBusyOf('HAND-1', '0.4.25', 0, source, ctx.universeRoot);
    const result = busy?.({ id: 'CELL-A' } as BoardCell, 'HAND-1');
    ctx.recorder.event('unreadable-pr-list', { result });
    return result === 'PR status unknown' ? { ok: true } : { ok: false, diff: `expected PR status unknown, got ${String(result)}` };
  },
}];
