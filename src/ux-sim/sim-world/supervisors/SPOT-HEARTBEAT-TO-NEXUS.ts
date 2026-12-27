// The real ingress must bind the claimed worker to the transport peer, not merely a live fleet row.
import { join } from 'node:path';
import { makePregatePullHandlers } from '../../../llm/brain-relay/pregate-pull.js';
import { healSpot, spotDrain } from '../../../worker/spot-park.js';
import { loadGrantPolicy } from '../../../kit/compute-grant/policy.js';
import { readGoingAwayFacts } from '../../../worker/fleet-pool-live.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SPOT-HEARTBEAT-TO-NEXUS',
  title: 'A spot notice cannot impersonate another live spot',
  async run(ctx) {
    const hosts = ['fixture-spot-a', 'fixture-spot-b'];
    const addresses = ['192.0.2.1', '192.0.2.2'];
    const now = Date.now(), time = new Date(now + loadGrantPolicy().spot!.ttl).toISOString();
    const root = join(ctx.universeRoot, 'spot-ingress'), facts = join(root, 'facts');
    let online = false;
    const handler = makePregatePullHandlers({
      stateRoot: () => root,
      peers: async () => hosts.map((host, i) => ({ hostName: host, dnsName: host, ips: [addresses[i]!], online: i === 0 || online })),
      hosts: () => hosts.map(host => ({ host, state: 'active', hq: false, tags: ['billing:spot'], preemptible: true })),
      healSpot: (r, h, signal, t) => healSpot(r, h, signal, t, { goingAwayDir: facts, now: () => now, reserve: () => {} }),
    });
    const signal = new AbortController().signal;
    const spoof = await handler.spotNotice(addresses[0]!, { host: hosts[1], signal: 'interrupt', time }, signal);
    const spoofed = spotDrain(root, hosts[1]!);
    if (spoof.ok || spoofed || readGoingAwayFacts(facts, now).size) return { ok: false, reason: 'another worker was accepted', diff: JSON.stringify({ spoof, spoofed }) };
    const offline = await handler.spotNotice(addresses[1]!, { host: hosts[1], signal: 'interrupt', time }, signal);
    if (offline.ok || spotDrain(root, hosts[1]!) || readGoingAwayFacts(facts, now).size) return { ok: false, reason: 'offline peer was accepted', diff: JSON.stringify(offline) };
    online = true;
    const valid = await handler.spotNotice(addresses[1]!, { host: hosts[1], signal: 'interrupt', time }, signal);
    const drain = spotDrain(root, hosts[1]!);
    const fact = readGoingAwayFacts(facts, now).get(hosts[1]!);
    if (!valid.ok || drain?.signal !== 'interrupt' || fact?.goneBy !== time) return { ok: false, reason: 'own notice was not recorded', diff: JSON.stringify({ valid, drain, fact }) };
    ctx.recorder.event('spot-notice-peer', { rejected: !spoof.ok, recorded: fact.host });
    return { ok: true };
  },
}];
