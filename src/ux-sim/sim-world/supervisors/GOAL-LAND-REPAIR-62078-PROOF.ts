import { mkdirSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { localDiskFreeMb } from '../../../kit/resource-facts/capacity.js';
import { simWorldScenarios as diskScenes } from './room-reads-the-work-disk.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-62078-PROOF', title: 'Work capacity and root safety stay independent',
  async run(ctx) {
    const home = join(ctx.universeRoot, 'fallback-home');
    mkdirSync(home, { recursive: true });
    if (localDiskFreeMb(home, path => { if (path !== home) throw new Error('absent'); return 52224; }) !== 52224) return { ok: false, diff: 'absent work directory must use home capacity' };
    symlinkSync(join(home, 'missing'), join(home, 'fleet-work'));
    if (localDiskFreeMb(home, () => { throw new Error('unreadable'); }) !== null) return { ok: false, diff: 'unreadable work disk must remain unknown' };
    return diskScenes[0]!.run(ctx);
  },
}];
