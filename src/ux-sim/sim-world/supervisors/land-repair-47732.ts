import { landSignalOf, stageDemandOf, stageSlotsTick } from '../../../kit/stage-slots/index.js';
import { liveStageSlotsPolicy } from '../../../kit/stage-slots/live.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-47732-PROOF',
  title: 'Fresh land demand can expand only into available remote leases',
  async run(ctx) {
    const at = new Date('2026-12-19T00:00:00Z');
    const now = at.getTime();
    const policy = liveStageSlotsPolicy();
    const demand = stageDemandOf({ now, policy, deskScale: null, stageTable: {
      schema: 'stage-capacity-desired@1', at: at.toISOString(),
      stages: [{ id: 'land', doctorStage: 'land', red: true, queue: 1, queueNeed: 0 }],
    } });
    const signalRows = [landSignalOf({ landed: [], decisions: [] }, [], 1, at, at)];
    const tick = (active: number) => stageSlotsTick({
      now, policy, signalRows, demand, prev: null, ghShareLeft: 1,
      hosts: [
        { host: 'first', capacity: 1, active: 0, ok: true, why: '' },
        { host: 'second', capacity: 1, active, ok: true, why: '' },
      ],
    });
    const full = tick(1);
    const free = tick(0);
    const observed = { held: full.plan?.cap, reason: full.lane?.closed[0]?.why,
      raised: free.plan?.cap, hosts: free.lane?.open.map(row => row.host) };
    ctx.recorder.event('land.remote-leases', observed);
    return observed.held === 1 && observed.reason === 'host-slot leases full (1/1)'
      && observed.raised === 2 && observed.hosts?.join() === 'first,second'
      ? { ok: true } : { ok: false, diff: JSON.stringify(observed) };
  },
}];
