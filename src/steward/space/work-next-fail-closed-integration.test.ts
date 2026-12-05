import { expect, test } from 'bun:test';
import { liveWorkNextContext } from '../../kit/work-pull/board-walk-live.js';
import { liveWorkNextDeps } from './work-next-cli.js';
import { workNext } from './work-next.js';

// Exercise the real work-next wait adapter and selection, while replacing I/O and mutation at the boundary.
test('unavailable wait facts do not resume own WIP or claim pool work', () => {
  const now = Date.parse('2026-12-01T03:00:00Z');
  const own = { id: 'OWN', title: 'own', status: 'yellow', owner: 'HAND-1', updatedAt: '2026-12-01T00:00:00Z' };
  const pool = { id: 'POOL', title: 'pool', status: 'yellow', updatedAt: '2026-12-01T00:00:00Z' };
  const base = liveWorkNextContext(now);
  const ctx = { ...base, cells: () => [own, pool], waitFacts: () => null, lanes: () => undefined, parkFacts: () => null };
  const live = liveWorkNextDeps('HAND-1', { version: '9.9.9', ctx });
  let writes = 0;
  const result = workNext('HAND-1', { now: live.now, version: live.version, cells: live.cells, waitOf: live.waitOf,
    scopeOf: () => 'TC', isCoordinator: () => false, isJudge: () => false, lastActiveMs: () => undefined,
    swap: () => { writes++; return { outcome: 'swapped' as const }; } });
  expect(live.waitOf!(own)).toBe('awaiting-verdict');
  expect(live.waitOf!(pool)).toBe('awaiting-verdict');
  expect(result.code).toBe(3);
  expect(writes).toBe(0);

  // Positive controls ensure the same cells are genuinely selectable when facts are complete.
  const healthy = liveWorkNextDeps('HAND-1', { version: '9.9.9', ctx: { ...ctx, waitFacts: () => ({ prs: [], receipts: [], verdicts: [] }) } });
  for (const cell of [own, pool]) {
    let selected = 0;
    const control = workNext('HAND-1', { now: healthy.now, version: healthy.version, cells: () => [cell], waitOf: healthy.waitOf,
      scopeOf: () => 'TC', isCoordinator: () => false, isJudge: () => false, lastActiveMs: () => undefined,
      swap: () => { selected++; return { outcome: 'swapped' as const }; } });
    expect(healthy.waitOf!(cell)).toBeNull();
    expect(control.code).toBe(cell === own ? 4 : 0);
    expect(selected).toBe(cell === own ? 0 : 1);
  }
});
