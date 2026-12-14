import { getElanousConfigDirOverride, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { addItem, listChecklist, swapOwnerIf } from '../../../release-loop/checklist.js';
import { workNext, type WorkNextDeps } from '../../../steward/space/work-next.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const previous = getElanousConfigDirOverride();
  const version = '0.4.13';
  setElanousConfigDir(ctx.universeRoot, 'programmatic');
  try {
    addItem(version, { id: 'LAND-REPAIR-101', title: 'Merged PR', priority: 'P0', doneCriterion: 'Repair ready' });
    addItem(version, { id: 'LAND-REPAIR-102', title: 'Open PR', priority: 'P1', doneCriterion: 'Repair ready' });
    addItem(version, { id: 'LAND-REPAIR-103', title: 'Unknown PR state', priority: 'P2', doneCriterion: 'Repair ready' });

    const attempts: string[] = [];
    const deps: WorkNextDeps = {
      now: () => Date.parse('2026-12-13T00:00:00Z'),
      version,
      cells: () => listChecklist(version).items,
      scopeOf: () => 'OP',
      lastActiveMs: () => Date.parse('2026-12-13T00:00:00Z'),
      isCoordinator: () => false,
      isJudge: () => false,
      prMerged: (pr) => {
        if (pr === 101) return true;
        if (pr === 102) return false;
        throw new Error('PR state unavailable');
      },
      swap: (id, input) => {
        attempts.push(id);
        return swapOwnerIf(version, id, input);
      },
    };
    const pulls = ['HAND-91', 'HAND-92', 'HAND-93'].map((seat) => {
      const result = workNext(seat, deps, { handPull: true });
      return [result.code, result.code === 0 ? result.cell.id : null];
    });
    const observed = { attempts, pulls };
    const expected = {
      attempts: ['LAND-REPAIR-102', 'LAND-REPAIR-103'],
      pulls: [[0, 'LAND-REPAIR-102'], [0, 'LAND-REPAIR-103'], [3, null]],
    };
    ctx.recorder.event('land-repair-candidate-filter', observed);
    return JSON.stringify(observed) === JSON.stringify(expected)
      ? { ok: true }
      : { ok: false, diff: `Expected ${JSON.stringify(expected)}, got ${JSON.stringify(observed)}` };
  } finally {
    resetElanousConfigDir();
    if (previous) setElanousConfigDir(previous, 'programmatic');
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WIP1-RELEASE-MERGED-LAND-REPAIR-2',
  title: 'Work next excludes merged LAND-REPAIR pull requests',
  run,
}];
