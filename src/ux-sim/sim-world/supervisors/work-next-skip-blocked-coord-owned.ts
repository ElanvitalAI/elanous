import { workNextAcrossBoards } from '../../../kit/work-pull/board-walk.js';
import type { BoardCell, WorkNextDeps } from '../../../steward/space/work-next.js';

import { blockState, type CellBlockRow } from '../../../steward/space/cell-block.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const ID = 'WORK-NEXT-SKIP-BLOCKED-COORD-OWNED';

async function run({ recorder }: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const updatedAt = '2026-12-06T01:00:00Z';
  const cell = (id: string, priority: string, owner?: string): BoardCell =>
    ({ id, title: id, priority, status: 'yellow', updatedAt, ...(owner ? { owner } : {}) });
  const cells = [cell('BLOCKED', 'P0'), cell('COORDINATOR', 'P0', 'TEST-LEAD'), cell('READY', 'P1')];
  const hand = 'TEST-HAND';
  const block: CellBlockRow = { op: 'block', at: updatedAt, version: '0.4.7', cell: 'BLOCKED', by: hand, on: 'TEST-LEAD' };
  const now = Date.parse('2026-12-06T03:00:00Z');
  const writes: string[] = [];
  const rows: Record<string, unknown>[] = [];
  recorder.event('cell-blocked', block);
  recorder.event('coordinator-owned', { cell: 'COORDINATOR', owner: 'TEST-LEAD' });
  const deps: WorkNextDeps = {
    version: '0.4.7',
    now: () => now,
    cells: () => cells,
    scopeOf: () => 'TEST-LEAD',
    isCoordinator: (seat) => seat === 'TEST-LEAD',
    isJudge: () => false,
    lastActiveMs: () => undefined,
    blockOf: (c) => c.id === block.cell ? blockState(block, hand, undefined, now) : undefined,
    blockInfo: (c) => c.id === block.cell ? block : undefined,
    // WORK-NEXT-HINTED-COORD-CELL-PULL — a coordinator cell hinted to THIS hand is its writer's now; one hinted to another hand stays out.
    hintOf: (c) => c.id === 'COORDINATOR' ? 'OTHER-HAND' : undefined,
    record: (row) => { rows.push(row); },
    swap: (id) => { writes.push(`owner:${id}`); return { outcome: 'swapped' }; },
    setWriter: (id) => { writes.push(`writer:${id}`); return { outcome: 'swapped' }; },
  };
  const result = workNextAcrossBoards(hand, { versions: [deps.version], depsFor: () => deps });
  recorder.event('work-next-result', { result, writes, rows });
  if (result.code !== 0 || result.cell.id !== 'READY' || writes.length !== 1 || writes[0] !== 'owner:READY') {
    return { ok: false, reason: 'Unexpected hand assignment', diff: JSON.stringify({ result, writes }) };
  }
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: ID,
  title: 'Hand pull skips blocked and coordinator-owned cells',
  run,
}];
