import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { emptyFleet, loadFleet, runSpotNode, saveFleet, type SpotCandidate, type SpotWorker } from '../../../res-graphs/spot-workers.js';
import { spotWorld } from '../fleet/guardian-spot-workers.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'A-SPOT-COUNTS-ONLY-FOR-WORK-IT-CAN-DO',
  title: 'An idle spot only reserves work it can do',
  async run(ctx) {
    const w = spotWorld(join(ctx.universeRoot, `spot-capability-${ctx.seed}`));
    try {
      const d = w.deps();
      const offer = d.policy.offers.find(o => o.market === 'spot' && o.imageFamily)!;
      const worker: SpotWorker = { ...offer, offerId: offer.id, host: 'spot-one', instanceId: 'i-one', publicIp: null, tailnetIp: null,
        hourlyUsd: 0.1, state: 'ready', stage: 'impl', roles: ['gate', 'test'], launchedAt: d.now.toISOString(), stateAt: d.now.toISOString() };
      saveFleet(d, { ...emptyFleet(), workers: [worker] });
      const dir = join(d.root, 'spot-workers'); mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'facts.json'), JSON.stringify({ at: d.now.toISOString(), autoscale: null, monthSpendUsd: 0, spotMonthUsd: 0,
        runRateUsd: 0, hoursLeft: 400, load: { 'spot-one': 0 }, leases: [], placed: {}, desk: {}, provenImages: [offer.imageFamily],
        demand: { stageLocal: true, plan: [{ stage: 'impl', forecast: 1, servable: 1, workers: 1 }], extra: 1, why: 'one implementation worker' } }));
      const look = async (label: string) => {
        await runSpotNode('guard', d);
        const candidates = JSON.parse(readFileSync(join(dir, 'candidates.json'), 'utf8')).candidates as SpotCandidate[];
        const launch = candidates.find(c => c.action === 'launch');
        const observed = { label, launch: launch?.allowed ?? false, why: launch?.why ?? null };
        ctx.recorder.event('spot-capability-look', observed);
        return observed;
      };
      const without = await look('checks-only');
      const fleet = loadFleet(d.root); fleet.workers[0]!.roles = ['gate', 'test', d.policy.onboard.hand!.role]; saveFleet(d, fleet);
      const withHand = await look('hand');
      fleet.workers[0]!.roles = ['gate', 'test']; fleet.workers[0]!.state = 'launching'; saveFleet(d, fleet);
      const starting = await look('starting');
      if (!without.launch || !without.why?.includes('spot 1 → want 2') || withHand.why !== null || starting.why !== null)
        return { ok: false, diff: JSON.stringify({ without, withHand, starting }) };
      return { ok: true };
    } finally { w.restoreEnv(); }
  },
}];
