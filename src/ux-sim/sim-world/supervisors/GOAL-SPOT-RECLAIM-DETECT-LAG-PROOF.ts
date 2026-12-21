import { deepStrictEqual, equal, ok } from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { recordLeaseProbes } from '../../../kit/host-liveness/observations.js';
import { emptyFleet, liveDeps, loadFleet, nodeWatch, saveFleet, spotHostName } from '../../../res-graphs/spot-workers.js';
import type { SimWorldScenario } from '../types.js';

export async function replayReclaim(stateRoot: string, insideKeepalive = false) {
  const d = liveDeps({ input: { vars: { stateRoot, seatState: stateRoot } } });
  const now = d.now = new Date('2026-12-17T19:02:00Z');
  const offer = d.policy.offers.find(o => o.market === 'spot')!;
  const host = (i: number) => spotHostName(offer, now, String(i));
  const terminated = Array.from({ length: 14 }, (_, i) => host(i));
  const unavailable = host(terminated.length);
  const running = host(terminated.length + 1);
  const transient = host(terminated.length + 2);
  const hosts = [...terminated, unavailable, running, transient];
  const depth = d.policy.watch.reclaimFailures;
  // Exercise both the original spaced observations and consecutive pulses within one keepalive.
  const at = (ago: number) => new Date(now.getTime() - ago * (insideKeepalive ? 1 : 6) * 60_000).toISOString();
  saveFleet(d, { ...emptyFleet(), workers: hosts.map(host => ({
    host, offerId: offer.id, provider: offer.provider, market: offer.market, region: offer.region, zone: offer.zone,
    type: offer.type, instanceId: null, publicIp: null, tailnetIp: null, hourlyUsd: offer.maxHourlyUsd,
    state: 'ready', launchedAt: at(depth), stateAt: at(depth),
  })) });
  const calls: string[] = [];
  d.facts = { register() {}, retire() {} };
  d.meter = () => {};
  d.spotAsync = async (step, h) => {
    calls.push(step + '/' + h);
    // No SSH response from reclaimed machines. A failed CLI can still have output.
    if (step === 'notice' && h === transient) return { status: 1, stdout: '', stderr: '' };
    if (step !== 'cloud') throw new Error('SSH unavailable');
    return { status: h === unavailable ? 1 : 0, stderr: '', stdout: JSON.stringify(
      h === running || h === transient ? { state: 'running' } : { state: 'terminated', reason: 'Server.SpotInstanceTermination' }) };
  };
  if (insideKeepalive) {
    equal(depth, 3);
    // Two failures, a recovery and a single failure must not add up to three.
    ok(recordLeaseProbes([{ host: transient, reachable: false }], new Date(at(depth)), d.worldLedgerPath));
  }
  for (let ago = depth - 1; ago >= 0; ago--) {
    const probes = hosts.map(host => ({ host, reachable: host === transient && (insideKeepalive ? ago === 1 : ago > 0) }));
    d.now = new Date(at(ago));
    ok(recordLeaseProbes(probes, d.now, d.worldLedgerPath));
    if (insideKeepalive && ago > 0) {
      ok(recordLeaseProbes(probes, d.now, d.worldLedgerPath)); // replay the same pulse
      deepStrictEqual((await nodeWatch(d, 'lease')).wrote, []);
      deepStrictEqual(calls, []);
    }
  }
  if (insideKeepalive) {
    const rows = readFileSync(d.worldLedgerPath!, 'utf8').trim().split('\n').map(line => JSON.parse(line));
    equal(rows.filter(r => r.host === terminated[0] && r.source === 'guardian:lease-probe').length, 1);
  }
  const tick = await nodeWatch(d, 'lease');
  const expected = [...terminated, unavailable, running].map(h => 'cloud/' + h).sort();
  deepStrictEqual(calls.sort(), expected);
  deepStrictEqual(tick.unmeasured, [unavailable]);
  const dir = join(d.root, d.policy.goingAway.dir);
  deepStrictEqual(readdirSync(dir).sort(), terminated.map(h => h + '.json').sort());
  for (const h of terminated) {
    const row = JSON.parse(readFileSync(join(dir, h + '.json'), 'utf8'));
    equal(row.host, h);
    equal(row.source, 'cloud-api:terminated:Server.SpotInstanceTermination');
  }
  const fleet = loadFleet(d.root);
  equal(fleet.preemptions.length, terminated.length);
  deepStrictEqual(fleet.workers.filter(w => w.state === 'ready').map(w => w.host), [unavailable, running, transient]);
  const leaseCalls = calls.length;
  calls.length = 0;
  const watch = await nodeWatch(d);
  ok(calls.includes('cloud/' + transient));
  deepStrictEqual(watch.wrote, []);
  equal(loadFleet(d.root).preemptions.length, terminated.length);
  return { goingAway: terminated.length, unmeasured: tick.unmeasured, leaseCalls };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SPOT-RECLAIM-DETECT-LAG-PROOF',
  title: 'Lease failures wake the cloud check in the same tick',
  async run(ctx) {
    ctx.recorder.event('lease-reclaim', await replayReclaim(ctx.universeRoot));
    return { ok: true };
  },
}];
