import { emptyFleet, loadSpotPolicy, massHold, massHoldScopes, offerHold, rankOffers, type SpotFleet, type SpotWorker } from '../../../res-graphs/spot-workers.js';
import type { SimWorldScenario } from '../types.js';

/** SPOT-PREEMPT-HOLD-PER-PROVIDER (12-17 02:06Z live): two AWS ap-northeast-2 pools reclaimed inside 30 min → the mass hold skipped
 *  every spot offer, GCP included, for 60 min → fleet 0 · test-run userns room 0. The hold is per provider/region: the reclaimed
 *  region waits, the other cloud replaces the capacity. A reclaim whose worker row is unknown still holds everything (fail closed). */
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SPOT-PREEMPT-HOLD-PER-PROVIDER',
  title: 'A reclaim wave in one cloud region holds only that region; other providers stay open',
  async run(ctx) {
    const policy = loadSpotPolicy();
    const now = new Date('2026-12-17T02:20:00Z');
    const worker = (host: string, type: string, zone: string): SpotWorker => ({ host, offerId: 'o', provider: 'aws', market: 'spot', region: 'ap-northeast-2',
      zone, type, instanceId: null, publicIp: null, tailnetIp: null, hourlyUsd: 0.1, state: 'gone', launchedAt: '2026-12-17T00:00:00Z', stateAt: '2026-12-17T02:06:42Z' } as SpotWorker);
    const fleet: SpotFleet = { ...emptyFleet(), workers: [worker('aws-a', 'c8g.2xlarge', 'ap-northeast-2a'), worker('aws-d', 'r7g.2xlarge', 'ap-northeast-2d')],
      preemptions: [{ host: 'aws-a', t: '2026-12-17T01:39:23Z', source: 'seen' }, { host: 'aws-d', t: '2026-12-17T02:06:42Z', source: 'seen' }] };
    const onDemand = Object.fromEntries(policy.offers.map(o => [o.type, o.maxHourlyUsd]));
    const prices = Object.fromEntries(policy.offers.map(o => [o.id, o.maxHourlyUsd / 2]));
    const rank = (f: SpotFleet) => rankOffers(policy, { prices, onDemand, hold: massHold(f, policy, now), heldScopes: massHoldScopes(f, policy, now), spentUsd: 0 });
    const scoped = rank(fleet);
    const spot = policy.offers.filter(o => o.market === 'spot');
    const awsHeld = spot.filter(o => o.provider === 'aws' && o.region === 'ap-northeast-2').every(o => scoped.skipped.some(s => s.id === o.id && s.why.startsWith('mass preemption')));
    const gcpOpen = spot.filter(o => o.provider === 'gcp').every(o => scoped.usable.some(u => u.offer.id === o.id));
    const globalStatus = massHold(fleet, policy, now)?.startsWith('mass preemption') ?? false;
    const unknown = rank({ ...fleet, workers: [] });
    const unknownHoldsAll = spot.every(o => unknown.skipped.some(s => s.id === o.id && s.why.startsWith('mass preemption')));
    // r1 must: known 1 (aws/ap-northeast-2) + unknown 1 inside one window = 2 pools → '*' holds every scope (the old global answer)
    const mixed = { ...fleet, workers: [fleet.workers[0]!] };
    const mixedScopes = massHoldScopes(mixed, policy, now);
    const gcp = spot.find(o => o.provider === 'gcp')!;
    const mixedHoldsAll = mixedScopes.has('*') && spot.every(o => rank(mixed).skipped.some(s => s.id === o.id && s.why.startsWith('mass preemption')))
      && gcp !== undefined;
    // r1b: an unknown row OUTSIDE the wave's window (rows live 24 h) does not turn the AWS wave back into a global hold
    const oldUnknown = { ...fleet, preemptions: [{ host: 'gone-row', t: '2026-12-16T22:00:00Z', source: 'seen' }, ...fleet.preemptions] };
    const oldScopes = massHoldScopes(oldUnknown, policy, now);
    const oldUnknownScoped = !oldScopes.has('*') && [...oldScopes.keys()].join(',') === 'aws/ap-northeast-2' && offerHold(gcp, oldScopes) === null
      && rank(oldUnknown).usable.some(u => u.offer.id === gcp.id);
    const observed = { awsHeld, gcpOpen, gcpOffers: spot.some(o => o.provider === 'gcp'), globalStatus, unknownHoldsAll, mixedHoldsAll, oldUnknownScoped };
    ctx.recorder.event('spot-hold-scope', observed);
    return Object.values(observed).every(v => v === true)
      ? { ok: true }
      : { ok: false, diff: `expected every edge true, got ${JSON.stringify(observed)}` };
  },
}];
