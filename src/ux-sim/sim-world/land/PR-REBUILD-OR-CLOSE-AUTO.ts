import { queuePrRebuild } from '../../../autopilot/runner.js';
import { listHarnessQueue, removeHarnessQueue } from '../../../harness/harness-queue.js';
import { appendRepairRow, loadRepairPolicy } from '../../../kit/smart-merge/repair-lane.js';
import { sweepMainCellLinks } from '../../../land-graph/main-cell-link.js';
import type { ChecklistItem } from '../../../release-loop/checklist.js';
import { readRebuildLandings, repairRun } from '../../../land-graph/repair-run.js';
import type { PrInfo } from '../../../land-graph/land-graph.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PR-REBUILD-OR-CLOSE-AUTO',
  title: 'Exhausted repair closes a landed cell and rebuilds an unlanded PR once',
  async run(ctx) {
    const stateRoot = ctx.universeRoot;
    const policy = loadRepairPolicy();
    if (!policy) throw new Error('repair policy unavailable');
    const now = new Date('2026-12-12T00:00:00Z');
    const open = (number: number, cell: string): PrInfo => ({
      number, head: String(number).repeat(40), state: 'OPEN', base: 'main', draft: false,
      title: cell, body: `칸: ${cell}`, author: 'fixture', files: ['src/example.ts'],
    });
    const stale = open(1, 'LANDED-CELL');
    const pending = open(2, 'PENDING-CELL');
    const mergedAt = now.toISOString();
    const version = 'test-release';
    const items = [stale.title, pending.title].map(id => ({ id, status: 'yellow' } as ChecklistItem));
    await sweepMainCellLinks({
      stateRoot, now: () => now, checklist: () => ({ version, items }),
      listMerged: () => [{ ...open(3, stale.title), state: 'MERGED', mergedAt }],
      attach: () => {}, post: () => {},
    });
    const replacement = { ...pending, head: 'a'.repeat(40) };
    const seed = (p: PrInfo) => appendRepairRow(stateRoot, {
      at: now.toISOString(), pr: p.number, head: p.head, synthetic: true, result: 'needs-rebuild', why: 'repair budget exhausted',
    });
    [stale, pending, replacement].forEach(seed);
    const closed: string[] = [];
    const rebuildPolicy = { base: 'main', seat: 'OP' };
    const target = { repo: 'fixture/landing', cwd: stateRoot };
    const launch = (pr: PrInfo) => queuePrRebuild(pr, target, rebuildPolicy, stateRoot, { onBase: paths => paths }); // fixture: its one file is on base
    const tick = (prs: PrInfo[]) => {
      const deps = {
        stateRoot, now, prs, policy, synthetic: true, incident: null, behind: () => null,
        repair: () => { throw new Error('exhausted heads must not be repaired'); }, post: () => {},
        rebuild: {
          base: 'main',
          landed: () => readRebuildLandings(stateRoot, version),
          knownCells: () => items.map(item => item.id),
          close: (pr: PrInfo, body: string) => { closed.push(`#${pr.number} ${body}`); return true; },
          launch,
        },
      };
      return repairRun(deps);
    };
    const first = await tick([stale, pending]);
    const queue = listHarnessQueue({ root: stateRoot });
    const duplicate = await launch(replacement);
    for (const item of queue) await removeHarnessQueue(item.id, { root: stateRoot });
    const next = await tick([replacement]);
    const after = listHarnessQueue({ root: stateRoot });
    const goal = queue[0];
    const ok = closed.length === 1 && closed[0]?.startsWith('#1 ') && closed[0]?.includes('#3')
      && queue.length === 1 && goal?.input.includes('PR #2') && goal.launchArgs?.includes('--base')
      && goal.launchArgs[goal.launchArgs.indexOf('--base') + 1] === rebuildPolicy.base
      && first.rebuildActions.some(action => action.pr === 2 && action.action === 'queued')
      && duplicate.existing && duplicate.id === goal.id && after.length === 0 && next.rebuildActions.length === 0;
    const trace = { closed, goals: queue.map(item => item.launchArgs?.slice(0, 2)), duplicate: duplicate.existing, after: after.length };
    ctx.recorder.event('repair-lane.rebuild-or-close', trace);
    return ok ? { ok: true } : { ok: false, reason: 'expected close #1 citing #3 and one rebuild #2', diff: JSON.stringify(trace) };
  },
}];
