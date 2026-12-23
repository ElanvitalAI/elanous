import assert from 'node:assert/strict';
import { join } from 'node:path';
import { resolveFacts } from '../../../kit/resource-facts/facts.js';
import { hqNetworkDegraded, readTailnetStatus } from '../../../kit/resource-facts/availability.js';
import { checkHqNetwork, runHostAvailabilityPulse } from '../../../kit/resource-facts/availability-pulse.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-48550-1', title: 'Spot facts survive missing tailnet peers in the Guardian pulse',
  async run(ctx) {
    const permanent = 'worker-a';
    const spots = ['worker-b', 'worker-c'];
    const facts = resolveFacts({ ledger: null, actors: [], policy: { hosts: {
      [permanent]: { roles: ['gate'], preemptible: false },
      ...Object.fromEntries(spots.map(host => [host, { roles: ['gate'], preemptible: true }])),
    } } }).hosts;
    const path = join(ctx.universeRoot, 'pulse-ledger.jsonl');
    const events: string[] = [];
    const pulse = (status: Parameters<typeof readTailnetStatus>[1], down = false) => {
      const snapshot = readTailnetStatus(undefined, status);
      const probes = [permanent, ...spots].map(host => ({ host, reachable: host === permanent && !down, load1: null, ncpu: null }));
      runHostAvailabilityPulse(probes, new Date('2026-12-23T00:00:00Z'), ctx.universeRoot, {
        hosts: facts, transientPeer: host => snapshot.transient.has(host),
        checkHq: url => checkHqNetwork(url, snapshot.probeError, () => ({ status: 0 })),
        poolSize: () => 1, card: () => null, publish: event => { events.push(event); },
      }, path);
    };
    const empty = { status: 0, stdout: JSON.stringify({ BackendState: 'Running', Peer: {} }) };
    const overflow = { status: null, stdout: '', error: Object.assign(new Error('overflow'), { code: 'ENOBUFS' }) };
    pulse(empty);
    const removedHold = hqNetworkDegraded(ctx.universeRoot);
    pulse(overflow);
    const overflowHold = hqNetworkDegraded(ctx.universeRoot);
    assert.deepEqual({ removedHold, overflowHold }, { removedHold: false, overflowHold: false }, 'missing peers and overflow must not hold HQ');
    pulse(empty, true);
    assert.equal(hqNetworkDegraded(ctx.universeRoot), true, 'permanent host failure must still hold HQ');
    assert(events.includes('hq-network-degraded'));
    ctx.recorder.event('spot-pulse-verified', { events });
    return { ok: true };
  },
}];
