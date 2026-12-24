import { join } from 'node:path';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { closedRepairDeps } from '../../../kit/work-pull/closed-repair-live.js';
import { addItem, listChecklist, swapOwnerIf } from '../../../release-loop/checklist.js';
import { workNext, type WorkNextDeps } from '../../../steward/space/work-next.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAND-REPAIR-CLOSED-PR-CLAIMABLE',
  title: 'Closed repair is not offered or continued; an open rebuild preserves its author’s work',
  async run(ctx) {
    const prev = getElanousConfigDirOverride(), source = getElanousConfigDirOverrideSource();
    setElanousConfigDir(ctx.universeRoot);
    try {
      const now = Date.parse('2026-12-20T00:00:00Z');
      const run = (version: string, successor: boolean) => {
        const rows: Record<string, unknown>[] = [];
        const deps: WorkNextDeps = {
          version, now: () => now, cells: () => listChecklist(version).items,
          scopeOf: () => 'OP', lastActiveMs: () => undefined,
          isCoordinator: () => false, isJudge: () => false,
          swap: (id, input) => swapOwnerIf(version, id, input),
          record: row => { rows.push(row); }, prMerged: () => false,
          ...closedRepairDeps({ pullKey: {}, version, seat: 'HAND-01', now,
            cachePath: join(ctx.universeRoot, `${version}-closed.json`),
            openPrs: () => successor ? [{ number: 902, title: 'Rebuild', branch: 'hand/01/land-repair-905' }] : [],
            stateOf: () => 'CLOSED' }),
        };
        const result = workNext('HAND-01', deps, { handPull: true });
        return { code: result.code, cell: result.code === 0 || result.code === 4 ? result.cell.id : null, rows, items: listChecklist(version).items };
      };
      addItem('9.8.1', { id: 'LAND-REPAIR-901', title: 'Closed repair', priority: 'P0' });
      const pool = run('9.8.1', false);
      if (pool.code !== 3 || pool.cell !== null) return { ok: false, diff: `C1 closed repair was offered: expected code 3 and no cell, observed code ${pool.code} and ${pool.cell}` };
      addItem('9.8.2', { id: 'LAND-REPAIR-903', title: 'Closed repair', priority: 'P0', owner: 'HAND-01' });
      const held = run('9.8.2', false);
      const release = held.rows.find(row => row.outcome === 'obsolete-repair-release');
      if (held.code !== 3 || held.items[0]?.status !== 'done' || JSON.stringify(release?.cells) !== '["LAND-REPAIR-903:#903:closed"]') return { ok: false, diff: `C1 closed WIP was not released: expected code 3, done and closed release, observed ${JSON.stringify({ code: held.code, status: held.items[0]?.status, release: release?.cells })}` };
      addItem('9.8.3', { id: 'LAND-REPAIR-905', title: 'Closed repair', priority: 'P0', owner: 'HAND-01' });
      const rebuild = run('9.8.3', true);
      if (rebuild.code !== 4 || rebuild.cell !== 'LAND-REPAIR-905' || rebuild.items[0]?.status !== 'yellow' || rebuild.items[0]?.owner !== 'HAND-01') return { ok: false, diff: `E1 rebuild did not stay with its author: expected code 4, LAND-REPAIR-905, yellow, HAND-01; observed ${JSON.stringify({ code: rebuild.code, cell: rebuild.cell, status: rebuild.items[0]?.status, owner: rebuild.items[0]?.owner })}` };
      return { ok: true };
    } finally {
      if (prev && source) setElanousConfigDir(prev, source); else resetElanousConfigDir();
    }
  },
}];
