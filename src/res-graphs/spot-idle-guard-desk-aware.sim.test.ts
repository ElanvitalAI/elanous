import { expect, test } from 'bun:test';
import { emptyFleet, guardSpot, loadSpotPolicy, type SpotFacts, type SpotWorker } from './spot-workers.js';

const now = new Date('2026-12-13T08:17:00Z');
const workers = ['236a593c', 'spot-b'].map(host => ({ host, offerId: 'offer', provider: 'aws', market: 'spot', region: 'r', zone: 'z', type: 'r8g.2xlarge', instanceId: null, publicIp: null, tailnetIp: null, hourlyUsd: 0.213, state: 'ready', launchedAt: '2026-12-13T07:00:00Z', stateAt: '2026-12-13T07:00:00Z', idleSince: '2026-12-13T07:00:00Z' }) as SpotWorker);
const facts: SpotFacts = { at: now.toISOString(), autoscale: null, monthSpendUsd: 0, load: { '236a593c': 0.02, 'spot-b': 0.02 }, leases: [], desk: { '236a593c': 3, 'spot-b': 3 }, demand: { extra: 0, why: 'queue 203 > target', desk: { workers: 1, why: 'queue' } }, runRateUsd: 0, hoursLeft: 400 };
const launch = (f: SpotFacts) => guardSpot({ ...emptyFleet(), workers: structuredClone(workers) }, f, loadSpotPolicy(), now).find(c => c.action === 'launch');

test('low-load desk jobs permit launch; a genuinely idle spot still denies', () => {
  expect(launch(facts)?.allowed).toBe(true);
  expect(launch({ ...facts, desk: { '236a593c': 3 } })?.deny).toBe('spot spot-b idle (no desk job or lease) — no add above the floor');
});

test('an active lease is work even without desk jobs', () => {
  const lease = { id: 'l', host: 'spot-b', state: 'active', requestedAt: now.toISOString(), startedAt: now.toISOString(), endsAt: '2026-12-13T09:17:00Z', ttlMin: 60, budgetUsd: null, reason: 'test', requester: 'test' } as const;
  expect(launch({ ...facts, desk: { '236a593c': 3 }, leases: [lease] })?.allowed).toBe(true);
});
