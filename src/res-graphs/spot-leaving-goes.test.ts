import { expect, test } from 'bun:test';
import { loadSpotPolicy, retirementDemandHold, type SpotFacts, type SpotWorker } from './spot-workers.js';

const now = new Date('2026-12-24T05:00:00Z');
const shipped = loadSpotPolicy(), policy = { ...shipped, fleet: { ...shipped.fleet, leave: undefined } };   // the slow way out has its own scene
const worker = { host: 'spot-sim', market: 'spot', state: 'draining', burstDraining: true, stage: 'test', launchedAt: now.toISOString() } as SpotWorker;
const facts = { at: now.toISOString(), leases: [], demand: { plan: [{ stage: 'test', servable: 45, forecast: 45, workers: 1 }] } } as unknown as SpotFacts;

test('leaving supply is not held by servable demand but ready supply is', () => {
  expect(retirementDemandHold(worker, facts, policy, now, { workers: [] })).toBeUndefined();
  expect(retirementDemandHold({ ...worker, state: 'ready' }, facts, policy, now, { workers: [] })).toContain('Servable demand 45');
});

test('leaving supply still requires a fresh, valid demand observation', () => {
  expect(retirementDemandHold(worker, null, policy, now, { workers: [] })).toContain('unavailable');
  expect(retirementDemandHold(worker, { ...facts, at: '2020-01-01T00:00:00Z' }, policy, now, { workers: [] })).toContain('stale');
  const bad = { ...facts, demand: { ...facts.demand!, plan: [{ stage: 'test', servable: -1 }] } } as unknown as SpotFacts;
  expect(retirementDemandHold(worker, bad, policy, now, { workers: [] })).toContain('invalid');
});
