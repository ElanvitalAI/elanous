// ROOM-READS-THE-WORK-DISK — placement capacity follows the work-folder disk.
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { localDiskFreeMb } from '../../../kit/resource-facts/capacity.js';
import { fleetResourceRoom } from '../../../kit/gate-desk/placement.js';
import { missionFact } from './GOAL-FLEET-COMMON-RESOURCE-CHECK-V2-PROOF.js';
import { liveHandWtAgeDeps, loadHandWtAgePolicy, runHandWtAge } from '../../../kit/reap/hand-wt-age.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ROOM-READS-THE-WORK-DISK',
  title: 'Placement capacity follows the work disk',
  async run(ctx) {
    const at = Date.parse('2026-12-24T00:10:00.000Z');
    const host = `split-disk-${ctx.seed}`;
    const home = join(ctx.universeRoot, 'placement-home');
    mkdirSync(join(home, 'fleet-work'), { recursive: true });
    const measured = localDiskFreeMb(home, path => path === home ? 51 * 1024 : 183 * 1024);
    const fact = { ...missionFact(host, at, false), paid: false, ncpu: 64, memAvailGb: 512, diskFreeMb: measured };
    const room = fleetResourceRoom(host, 0, 'codex-mission', at, ctx.universeRoot,
      { facts: [fact], evidence: [fact], slots: null }, { event() {} });
    if (measured !== 187392) return { ok: false, diff: `work disk reading was ${measured}, expected 187392 MiB` };
    if (room.cap !== 42) return { ok: false, diff: `work disk placement capacity was ${room.cap}, expected 42` };
    const rootCache = join(home, 'root-cache');
    const workCache = join(home, 'fleet-work', 'work-cache');
    const hands = join(home, 'hands');
    mkdirSync(hands, { recursive: true });
    const original = loadHandWtAgePolicy();
    const policy = { ...original, pressure: { ...original.pressure, freeMbBelow: 65536, caches: ['~/root-cache', '~/fleet-work/work-cache'] } };
    for (const [rootFree, workFree, expected] of [[52224, 187392, 'root'], [187392, 52224, 'work']] as const) {
      mkdirSync(rootCache, { recursive: true }); mkdirSync(workCache, { recursive: true });
      const result = runHandWtAge({ root: hands, homeDir: home, stateRoot: join(home, 'state'), apply: true, policy }, {
        ...liveHandWtAgeDeps, busyPaths: () => [],
        device: path => path.startsWith(join(home, 'fleet-work')) ? 2 : 1,
        freeMb: path => path.startsWith(join(home, 'fleet-work')) ? workFree : rootFree,
        removeDir: path => { rmSync(path, { recursive: true, force: true }); return true; },
      });
      const wanted = expected === 'root' ? rootCache : workCache;
      const kept = expected === 'root' ? workCache : rootCache;
      if (result.caches.length !== 1 || result.caches[0] !== wanted || existsSync(wanted) || !existsSync(kept)) {
        return { ok: false, diff: `cleanup expected ${expected} disk only; removed ${JSON.stringify(result.caches)}` };
      }
    }
    mkdirSync(rootCache, { recursive: true }); mkdirSync(workCache, { recursive: true });
    const unknown = runHandWtAge({ root: hands, homeDir: home, stateRoot: join(home, 'state'), apply: true, policy }, {
      ...liveHandWtAgeDeps, busyPaths: () => [], device: path => path.startsWith(join(home, 'fleet-work')) ? 2 : 1,
      freeMb: path => path.startsWith(join(home, 'fleet-work')) ? null : 65536,
    });
    if (unknown.caches.length || !existsSync(rootCache) || !existsSync(workCache)) return { ok: false, diff: 'unknown or at-threshold disk was cleaned' };
    ctx.recorder.event('split-disk-placement', { measured, capacity: room.cap });
    return { ok: true };
  },
}];
