// OWN-ENDINGS-ARE-NO-RECLAIMS: the guardian ends its own broken spots. AWS says who ended a machine, and only the cloud's own ending is a sign
// that a region is short. The real watch node runs over a simulated cloud.
import { afterEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { massHold, nodeRetire, runSpotNode } from './spot-workers.js';
import { spotWorld } from '../ux-sim/sim-world/fleet/guardian-spot-workers.js';

const cleanup: Array<() => void> = [];
afterEach(() => { for (const f of cleanup.splice(0)) f(); });

async function endAll(reason: string) {
  const root = mkdtempSync(join(tmpdir(), 'own-ending-')), w = spotWorld(root), d = w.deps(), dir = join(d.root, 'spot-workers');
  cleanup.push(() => { w.restoreEnv(); rmSync(root, { recursive: true, force: true }); });
  const offer = d.policy.offers.find(o => o.provider === 'aws' && o.market === 'spot')!, at = d.now.toISOString();
  const hosts = Array.from({ length: d.policy.massPreemption.count }, (_, i) => `spot-aws-end-${i}`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'fleet.json'), JSON.stringify({ workers: hosts.map((host, i) => ({ ...offer, offerId: offer.id, zone: `${offer.zone}-${i}`,
    host, state: 'draining', stateAt: at, launchedAt: at, instanceId: `i-${i}`, publicIp: null, tailnetIp: null, hourlyUsd: 0.1 })) }));
  for (const host of hosts) w.cloud[host] = { state: 'terminated', reason };
  await runSpotNode('watch', w.deps());
  return { gone: w.fleet().workers.filter(x => x.state === 'gone').length, of: hosts.length, hold: massHold(w.fleet(), d.policy, w.deps().now) };
}

test('spots we ended ourselves in several pools do not hold launches; the same endings by the cloud do', async () => {
  const own = await endAll('instance-terminated-by-user');
  expect([own.gone, own.hold]).toEqual([own.of, null]);
  for (const reason of ['Server.SpotInstanceTermination', 'instance-terminated-no-capacity']) {
    const taken = await endAll(reason);
    expect([taken.gone, taken.hold]).toEqual([taken.of, expect.stringContaining('mass preemption')]);
  }
});

test('the watch of every minute starts the packs of a new version, once; the end of a launch round does not', async () => {
  const root = mkdtempSync(join(tmpdir(), 'packs-early-')), w = spotWorld(root), made: string[][] = [];
  cleanup.push(() => { w.restoreEnv(); rmSync(root, { recursive: true, force: true }); });
  const d = { ...w.deps(), hqSha: () => 'a'.repeat(40), packMakers: () => ['fixed-1'], packsDone: () => false, makePacks: (hosts: readonly string[]) => { made.push([...hosts]); } };
  await runSpotNode('report', d); expect(made).toEqual([]);
  await runSpotNode('watch', d); await runSpotNode('watch', d);
  expect(made).toEqual([['fixed-1']]);
});

test('a machine we ended whose network name could not be removed keeps its own ending', async () => {
  const root = mkdtempSync(join(tmpdir(), 'own-name-left-')), w = spotWorld(root), dir = join(w.root, 'spot-workers'), host = 'spot-aws-end-0';
  cleanup.push(() => { w.restoreEnv(); rmSync(root, { recursive: true, force: true }); });
  let stuck = true;
  const d = { ...w.deps(), removeTailnet: async () => { if (stuck) throw new Error('timed out'); } };
  const offer = d.policy.offers.find(o => o.provider === 'aws' && o.market === 'spot')!, at = d.now.toISOString();
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'fleet.json'), JSON.stringify({ workers: [{ ...offer, offerId: offer.id, host, state: 'joining', stateAt: at, launchedAt: at, instanceId: 'i-0', publicIp: null, tailnetIp: null, hourlyUsd: 0.1 }], preemptions: [] }));
  w.cloud[host] = { state: 'running' };
  await nodeRetire(d, host);
  w.cloud[host] = { state: 'terminated', reason: 'Client.UserInitiatedShutdown' };
  await runSpotNode('watch', d);
  const row = () => w.fleet().workers[0]!;
  expect([row().state, row().failureAt, row().tailnetDeletePending, w.fleet().preemptions]).toEqual(['draining', at, true, []]);
  stuck = false;
  await runSpotNode('report', d);
  expect([row().state, row().tailnetDeletePending]).toEqual(['failed', undefined]);
});
