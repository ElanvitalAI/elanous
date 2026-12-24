import { expect, test } from 'bun:test';
import { emptyFleet, guardSpot, loadSpotPolicy, type SpotFacts, type SpotWorker } from '../../../res-graphs/spot-workers.js';

test('idle spots cover only their share of a sustained shortfall', () => {
  const now = new Date('2026-12-13T08:17:00Z');
  const policy = loadSpotPolicy();
  const worker = (host: string): SpotWorker => ({
    host, offerId: 'offer', provider: 'aws', market: 'spot', region: 'r', zone: 'z', type: 'r8g.2xlarge',
    instanceId: null, publicIp: null, tailnetIp: null, hourlyUsd: 0.213, state: 'ready',
    launchedAt: '2026-12-13T07:00:00Z', stateAt: '2026-12-13T07:00:00Z',
    lastBusyAt: new Date(+now - policy.fleet.idleMin * 60_000).toISOString(),
    lastDeskObservationAt: new Date(+now - Math.min(policy.fleet.idleMin, policy.launchWhen.maxFactAgeMin) * 60_000).toISOString(),
  });
  const facts: SpotFacts = {
    at: now.toISOString(), autoscale: { at: now.toISOString(), pressureOn: true, sustained: true, why: 'test pressure', onDemandStartAllowed: false },
    monthSpendUsd: 0, load: { 'spot-a': 0.02, 'spot-b': 0.02 }, leases: [], desk: {},
    demand: { extra: 3, why: 'waiting work' }, runRateUsd: 0, hoursLeft: 400,
  };
  const decide = (extra: number) => guardSpot({ ...emptyFleet(), workers: [worker('spot-a'), worker('spot-b')] },
    { ...facts, demand: { extra, why: 'waiting work' } }, policy, now).find(c => c.action === 'launch');
  expect(decide(5)?.allowed).toBe(true);
  expect(decide(4)?.allowed).toBe(false);
  expect(decide(4)?.deny).toContain('no add above the floor');
});
