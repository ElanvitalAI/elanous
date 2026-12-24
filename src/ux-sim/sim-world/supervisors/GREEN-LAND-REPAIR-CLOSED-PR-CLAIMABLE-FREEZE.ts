import { join } from 'node:path';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { closedRepairDeps } from '../../../kit/work-pull/closed-repair-live.js';
import { addItem, listChecklist, swapOwnerIf } from '../../../release-loop/checklist.js';
import { readSchedule, writeSchedule } from '../../../release-loop/feature-store.js';
import { workNext, type WorkNextDeps } from '../../../steward/space/work-next.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GREEN-LAND-REPAIR-CLOSED-PR-CLAIMABLE-FREEZE',
  title: 'During freeze only the open repair is offered',
  async run(ctx) {
    const prev = getElanousConfigDirOverride(), source = getElanousConfigDirOverrideSource();
    setElanousConfigDir(ctx.universeRoot);
    try {
      const version = '9.8.7', now = Date.parse('2026-12-20T12:00:00Z');
      writeSchedule(version, { cutAt: '2026-12-21T00:00:00Z', freezeFrom: '2026-12-20T00:00:00Z', freezeUntil: '2026-12-21T00:00:00Z' }, 'OP', ctx.universeRoot);
      const schedule = readSchedule(version, ctx.universeRoot);
      if (!schedule?.freezeFrom || !schedule.freezeUntil || !(Date.parse(schedule.freezeFrom) <= now && now < Date.parse(schedule.freezeUntil))) return { ok: false, diff: 'freeze was not recorded in the release store' };
      for (const n of [901, 902, 903, 904]) addItem(version, { id: `LAND-REPAIR-${n}`, title: `Repair ${n}`, priority: 'P0' });
      const offered: string[] = [];
      for (const seat of ['HAND-01', 'HAND-02', 'HAND-03', 'HAND-04']) {
        const deps: WorkNextDeps = {
          version, now: () => now, cells: () => listChecklist(version).items,
          scopeOf: () => 'OP', lastActiveMs: () => undefined, isCoordinator: () => false, isJudge: () => false,
          swap: (id, input) => swapOwnerIf(version, id, input), record: () => {}, prMerged: () => false,
          ...closedRepairDeps({ pullKey: {}, version, seat, now, cachePath: join(ctx.universeRoot, `${seat}-closed.json`),
            openPrs: () => [{ number: 904, title: 'Open repair', branch: 'hand/04/land-repair-904' }], stateOf: () => 'CLOSED' }),
        };
        const result = workNext(seat, deps, { handPull: true });
        if (result.code === 0 || result.code === 4) offered.push(result.cell.id);
      }
      if (JSON.stringify(offered) !== JSON.stringify(['LAND-REPAIR-904'])) return { ok: false, diff: `freeze offers only open repair: expected LAND-REPAIR-904, got ${JSON.stringify(offered)}` };
      return { ok: true };
    } finally { if (prev && source) setElanousConfigDir(prev, source); else resetElanousConfigDir(); }
  },
}];
