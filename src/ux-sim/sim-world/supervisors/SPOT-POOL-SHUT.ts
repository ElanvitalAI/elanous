import { join } from 'node:path';
import { emptyFleet, loadSpotPolicy, poolLoss, rankOffers, saveFleet, shutPools } from '../../../res-graphs/spot-workers.js';
import { spotWorld } from '../fleet/guardian-spot-workers.js';
import type { SimWorldScenario } from '../types.js';

// Synthetic cloud reclaim events; the policy, pool restriction and offer ordering are product code.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SPOT-POOL-SHUT',
  title: 'Two reclaims put the 64GB pool behind 32GB until two hours pass',
  async run(ctx) {
    const policy = loadSpotPolicy();
    const offers = policy.offers.filter(o => ['aws-spot-r8g-2xl-a', 'aws-spot-m7g-2xl-a'].includes(o.id));
    const fleet = emptyFleet();
    const at = '2026-12-23T08:00:00.000Z';
    fleet.workers = ['host-1', 'host-2'].map((host, i) => ({
      host, provider: 'aws', market: 'spot', type: 'r8g.2xlarge', zone: 'ap-northeast-2a',
      instanceId: `i-${i}`, launchedAt: '2026-12-23T07:46:00.000Z', endedAt: at, state: 'gone',
    })) as typeof fleet.workers;
    fleet.preemptions = ['host-1', 'host-2'].map(host => ({ host, at, t: at, source: 'aws-instance-action' })) as typeof fleet.preemptions;
    const order = (time: string, f = fleet) => {
      const now = new Date(time);
      return rankOffers({ ...policy, offers }, {
        prices: { 'aws-spot-r8g-2xl-a': 0.2, 'aws-spot-m7g-2xl-a': 0.2 },
        onDemand: { 'r8g.2xlarge': 0.5, 'm7g.2xlarge': 0.5 }, hold: null, spentUsd: 0,
        tscFloorGb: 48, poolLoss: poolLoss(f, policy, now), shut: shutPools(f, policy, now),
      }).usable.map(row => row.offer.id);
    };
    const single = { ...fleet, preemptions: fleet.preemptions.slice(0, 1) };
    const observed = {
      one: order('2026-12-23T08:00:00.000Z', single),
      two: order('2026-12-23T08:00:00.000Z'),
      beforeExpiry: order('2026-12-23T09:59:59.999Z'),
      atExpiry: order('2026-12-23T10:00:00.000Z'),
    };
    const expected = {
      one: ['aws-spot-r8g-2xl-a', 'aws-spot-m7g-2xl-a'],
      two: ['aws-spot-m7g-2xl-a', 'aws-spot-r8g-2xl-a'],
      beforeExpiry: ['aws-spot-m7g-2xl-a', 'aws-spot-r8g-2xl-a'],
      atExpiry: ['aws-spot-r8g-2xl-a', 'aws-spot-m7g-2xl-a'],
    };
    ctx.recorder.event('spot.pool-shut', { observed, expected });
    if (JSON.stringify(observed) !== JSON.stringify(expected)) return { ok: false, reason: 'reclaim pool order or expiry differs', diff: JSON.stringify({ observed, expected }) };
    const launch = async (time: string, name: string) => {
      const world = spotWorld(join(ctx.universeRoot, name), {
        now: new Date(time), offerIds: ['aws-spot-r8g-2xl-a', 'aws-spot-m7g-2xl-a'],
        prices: { 'aws-spot-r8g-2xl-a': 0.2, 'aws-spot-m7g-2xl-a': 0.2 },
        rates: 'vm\tm7g.2xlarge\tap-northeast-2\tlinux\t0.5\n',
        stageSlots: () => ({ stages: { judge: { queueDepth: 6 } } }),
      });
      try {
        saveFleet(world.deps(), fleet);
        await world.walk('guardian-spot-workers');
        return world.calls.filter(c => c.startsWith('launch:')).map(c => c.split(':')[2])[0] ?? null;
      } finally { world.restoreEnv(); }
    };
    const actualLaunch = await launch('2026-12-23T08:00:00.000Z', 'closed');
    ctx.recorder.event('spot.pool-shut.launch', { actualLaunch });
    if (actualLaunch !== 'aws-spot-m7g-2xl-a') return { ok: false, reason: 'guardian launch did not follow the restriction', diff: JSON.stringify(actualLaunch) };
    return { ok: true };
  },
}];
