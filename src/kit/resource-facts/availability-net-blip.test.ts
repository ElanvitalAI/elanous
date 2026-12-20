import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { netBlipWorld, TEST_POOL } from '../../ux-sim/sim-world/machine-infra/availability-net-blip.js';
import { hqNetworkDegraded, interpretTailnetStatus, liveAvailabilityPolicy } from './availability.js';
import { statusBufferBytes } from '../tailnet-status.js';
import { checkHqNetwork } from './availability-pulse.js';
import { filterRoutable, pickHost } from './route.js';

function withWorld(run: (world: ReturnType<typeof netBlipWorld>, root: string) => void) {
  const root = mkdtempSync(join(tmpdir(), 'availability-net-blip-'));
  try { run(netBlipWorld(root), root); } finally { rmSync(root, { recursive: true, force: true }); }
}

test('HQ DNS failure holds every host across a five-minute outage and opens one event', () => withWorld((world, root) => {
  world.pulse(0);
  world.pulse(1, ['worker-a']);
  // The first host had already been failing for longer than the isolated-host threshold.
  world.pulse(11, ['worker-a'], 'HQ DNS unavailable');
  world.pulse(15, ['worker-a', 'worker-b'], 'HQ DNS unavailable');
  expect(world.pool()).toEqual(['worker-a', 'worker-b', 'worker-c']);
  const facts = world.facts();
  const hosts = ['worker-a', 'worker-b', 'worker-c'];
  expect(facts.hosts.filter(h => hosts.includes(h.host)).map(h => h.health)).toEqual(['healthy', 'healthy', 'healthy']);
  expect(filterRoutable(hosts, 'pregate', facts, world.probe)).toEqual(hosts);
  const picked = pickHost('pregate', { facts, stateRoot: root, probe: world.probe, leaseFull: new Set(), inflight: {}, capacities: {}, recordDispatch: false });
  expect(picked.ranked.map(h => h.host).filter(h => hosts.includes(h)).sort()).toEqual(hosts);
  expect(world.events).toEqual(['hq-network-degraded']);
  expect(world.cards).toEqual([]);
}));

test('one isolated host leaves the pool only after ten minutes', () => withWorld(world => {
  world.pulse(0);
  world.pulse(1, ['worker-a']);
  world.pulse(10, ['worker-a']);
  expect(world.pool()).toEqual(['worker-a', 'worker-b', 'worker-c']);
  world.pulse(11, ['worker-a']);
  expect(world.pool()).toEqual(['worker-b', 'worker-c']);
  expect(world.events).toEqual([]);
}));

test('majority failure opens an incident, escalates once after the policy window, and clears once', () => withWorld(world => {
  world.pulse(0);
  world.pulse(1, ['worker-a', 'worker-b']);
  world.pulse(21, ['worker-a', 'worker-b']);
  expect(world.cards).toEqual([]);
  world.pulse(22, ['worker-a', 'worker-b']);
  world.pulse(23, ['worker-a', 'worker-b']);
  expect(world.pool()).toEqual(['worker-a', 'worker-b', 'worker-c']);
  expect(world.cards).toHaveLength(1);
  world.pulse(24, ['worker-a']);
  world.pulse(25, ['worker-a']);
  expect(world.pool()).toEqual(['worker-a', 'worker-b', 'worker-c']);
  expect(world.events).toEqual(['hq-network-degraded', 'hq-network-cleared']);
}));

test.each([
  { status: 1, stdout: '{"BackendState":"Running"}' },
  { status: null, stdout: null, error: Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' }) },
  { status: 0, stdout: '{' },
  { status: 0, stdout: '{}' },
])('unusable tailnet status leaves HQ available with successful host probes (%j)', result => withWorld((world, root) => {
  world.pulse(0);
  world.pulse(1, [], interpretTailnetStatus(result).probeError);
  expect(world.events).toEqual(['hq-network-probe-error']);
  expect(hqNetworkDegraded(root)).toBe(false);
}));

test('a failed disk probe retains cached disk, and an actual zero replaces it', () => withWorld(world => {
  world.pulse(0);
  const initial = world.facts().hosts.find(f => f.host === 'worker-a')!.diskFreeMb;
  world.pulse(6, [], null, { diskFreeMb: null });
  expect(world.facts().hosts.find(f => f.host === 'worker-a')!.diskFreeMb).toBe(initial);
  expect(world.pool()).toContain('worker-a');
  const picked = pickHost('pregate', {
    facts: world.facts(), probe: world.probe, leaseFull: new Set(), recordDispatch: false,
  });
  expect(picked.ranked.map(p => p.host)).toContain('worker-a');
  world.pulse(7, [], null, { diskFreeMb: 0 });
  expect(world.facts().hosts.find(f => f.host === 'worker-a')!.diskFreeMb).toBe(0);
  expect(world.pool()).not.toContain('worker-a');
}));

test('a failed recovery write leaves the hold active until the ledger accepts a retry', () => withWorld((world, root) => {
  world.pulse(0);
  world.pulse(1, ['worker-a']);
  world.pulse(11, ['worker-a'], 'HQ DNS unavailable');
  world.pulse(12, ['worker-a'], null, { ledgerPath: join(root, 'events.jsonl', 'blocked') });
  expect(hqNetworkDegraded(root)).toBe(true);
  expect(world.events).toEqual(['hq-network-degraded']);
  world.pulse(13, ['worker-a']);
  expect(hqNetworkDegraded(root)).toBe(false);
  expect(world.events).toEqual(['hq-network-degraded', 'hq-network-cleared']);
  expect(world.pool()).toContain('worker-a');
}));

test('cached reachability applies only to pregate during the HQ hold', () => withWorld((world, root) => {
  world.pulse(0);
  world.pulse(1, ['worker-a']);
  const opts = { stateRoot: root, probe: world.probe, leaseFull: new Set<string>(), recordDispatch: false };
  const ranksWorker = (purpose: 'pregate' | 'full-gate') =>
    pickHost(purpose, { ...opts, facts: world.facts() }).ranked.some(p => p.host === 'worker-a');
  expect(ranksWorker('pregate')).toBe(false);
  world.pulse(2, ['worker-a'], 'HQ DNS unavailable');
  expect(ranksWorker('pregate')).toBe(true);
  expect(ranksWorker('full-gate')).toBe(false);
}));

test('an empty probe batch cannot clear the HQ hold', () => withWorld((world, root) => {
  world.pulse(0);
  world.pulse(1, [], 'HQ DNS unavailable');
  world.pulse(2, [], null, { hosts: [] });
  expect(hqNetworkDegraded(root)).toBe(true);
  expect(world.events).toEqual(['hq-network-degraded']);
  world.pulse(3);
  expect(world.events).toEqual(['hq-network-degraded', 'hq-network-cleared']);
}));

test('a host skipped during HQ recovery gets a fresh grace period on its next failure', () => withWorld((world, root) => {
  const skipped = TEST_POOL[0]!;
  const grace = liveAvailabilityPolicy().unreachableAfterMin;
  world.pulse(0);
  world.pulse(1, [skipped]);
  world.pulse(1 + grace, [], 'HQ DNS unavailable');
  world.pulse(2 + grace, [], null, { hosts: TEST_POOL.slice(1) });
  expect(hqNetworkDegraded(root)).toBe(false);
  const firstFailure = 3 + grace;
  world.pulse(firstFailure, [skipped]);
  expect(world.pool()).toContain(skipped);
  world.pulse(firstFailure + grace, [skipped]);
  expect(world.pool()).not.toContain(skipped);
}));

test('status buffer applies both safety bounds and rejects invalid policy values', () => {
  expect(statusBufferBytes(-1)).toBe(4 * 1024 ** 2);
  expect(statusBufferBytes(NaN)).toBe(statusBufferBytes(-1));
  expect(statusBufferBytes(24)).toBe(24 * 1024 ** 2);
  expect(statusBufferBytes(999)).toBe(128 * 1024 ** 2);
});

test('an independent HTTPS failure still opens a hold and records the status error', () => withWorld((world, root) => {
  const error = interpretTailnetStatus({ status: 0, stdout: '{' }).probeError;
  world.pulse(0, [], null, { checkHq: url => checkHqNetwork(url, error, () => ({ status: 7 })) });
  expect(world.events).toEqual(['hq-network-probe-error', 'hq-network-degraded']);
  expect(hqNetworkDegraded(root)).toBe(true);
}));
