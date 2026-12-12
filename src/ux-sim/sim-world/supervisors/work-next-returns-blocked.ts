import { workNextAcrossBoards } from '../../../kit/work-pull/board-walk.js';
import type { BoardCell, WorkNextDeps } from '../../../steward/space/work-next.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const ID = 'WORK-NEXT-RETURNS-BLOCKED';
const at = '2026-12-06T01:00:00Z';
const hand = 'TEST-HAND';
const cell = (id: string, extra: Partial<BoardCell> = {}): BoardCell =>
  ({ id, title: id, status: 'yellow', priority: 'P0', updatedAt: at, ...extra });

async function run({ recorder }: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  // The production board walk and selectors run against deterministic board snapshots.
  // Checklist disposition=block is distinct from the separate blocked-on ledger.
  const held = cell('HELD-BLOCKED', { owner: hand, disposition: 'block' });
  const pool = cell('POOL-BLOCKED', { disposition: 'block' });
  const free = cell('FREE', { priority: 'P1' });
  const execute = (name: string, cells: BoardCell[]) => {
    const writes: string[] = [];
    const rows: Record<string, unknown>[] = [];
    const deps: WorkNextDeps = {
      version: '0.4.7', now: () => Date.parse('2026-12-06T03:00:00Z'), cells: () => cells,
      scopeOf: () => 'TEST-LEAD', isCoordinator: (seat) => seat === 'TEST-LEAD',
      isJudge: () => false, lastActiveMs: () => undefined,
      swap: (id) => { writes.push(`owner:${id}`); return { outcome: 'swapped' }; },
      setWriter: (id) => { writes.push(`writer:${id}`); return { outcome: 'swapped' }; },
      record: (row) => { rows.push(row); },
    };
    const result = workNextAcrossBoards(hand, { versions: [deps.version], depsFor: () => deps });
    recorder.event(name, { result, writes, rows });
    return { result, writes };
  };
  const selection = execute('blocked-skipped', [held, pool, free]);
  const empty = execute('blocked-only', [held, pool]);
  const releasedHeld = execute('held-released', [{ ...held, disposition: 'move' }, pool]);
  const releasedPool = execute('pool-released', [held, { ...pool, disposition: 'move' }]);
  if (selection.result.code !== 0 || selection.result.cell.id !== 'FREE' || selection.writes.join() !== 'owner:FREE'
      || empty.result.code !== 3 || empty.writes.length !== 0
      || releasedHeld.result.code !== 4 || releasedHeld.result.cell.id !== held.id || releasedHeld.writes.length !== 0
      || releasedPool.result.code !== 0 || releasedPool.result.cell.id !== pool.id || releasedPool.writes.join() !== 'owner:POOL-BLOCKED') {
    return { ok: false, reason: 'Blocked disposition was offered or an unblocked cell was not returned', diff: JSON.stringify({ selection, empty, releasedHeld, releasedPool }) };
  }
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: ID, title: 'Work next skips disposition-blocked held and pool cells', run }];
