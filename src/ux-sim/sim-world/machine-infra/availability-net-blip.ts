import { liveAvailabilityPolicy } from '../../../kit/resource-facts/availability.js';
import { join } from 'node:path';
import { type HqCheck, runHostAvailabilityPulse } from '../../../kit/resource-facts/availability-pulse.js';
import type { HostProbe } from '../../../guardian-agent/hosts.js';
import { resolveFacts } from '../../../kit/resource-facts/facts.js';
import { factGet } from '../../../kit/resource-facts/get.js';
import { foldWorld } from '../../../resource-ledger/world-registry.js';
import { readResourceLedger } from '../../../resource-ledger/resource-ledger.js';
import type { SimWorldScenario } from '../types.js';

export const TEST_POOL = ['worker-a', 'worker-b', 'worker-c'];
export function netBlipWorld(root: string, record: (event: string, data: Record<string, unknown>) => void = () => {}) {
  const ledger = join(root, 'events.jsonl');
  const policy = { hosts: Object.fromEntries(TEST_POOL.map(host => [host, { roles: ['gate' as const] }])) };
  const events: string[] = [];
  const cards: string[] = [];
  let now = new Date('2026-12-07T05:15:00Z');
  let probes: HostProbe[] = [];
  const probe = (host: string): HostProbe => probes.find(p => p.host === host) ??
    { host, reachable: false, load1: null, ncpu: null };
  const facts = () => resolveFacts({ actors: foldWorld(readResourceLedger(ledger), now).actors, policy, now });
  const pool = () => (factGet(facts(), 'hosts.pregate', probe) as string[]).filter(h => TEST_POOL.includes(h)).sort();
  return {
    events, cards, pool, facts, probe,
    pulse(minute: number, failed: readonly string[] = [], hqFailure: HqCheck = null,
      options: { transientPeer?: (host: string) => boolean; probes?: HostProbe[]; checkHq?: (url: string) => HqCheck; diskFreeMb?: number | null; ledgerPath?: string; hosts?: readonly string[] } = {}) {
      now = new Date(Date.parse('2026-12-07T05:15:00Z') + minute * 60_000);
      probes = options.probes ?? (options.hosts ?? TEST_POOL).map(host => failed.includes(host)
        ? { host, reachable: false, load1: null, ncpu: null }
        : { host, reachable: true, load1: 2, ncpu: 8, diskFreeMb: options.diskFreeMb === undefined ? 50_000 : options.diskFreeMb });
      record('probe-batch', { minute, failed, hqFailure });
      runHostAvailabilityPulse(probes, now, root, {
        transientPeer: options.transientPeer,
        checkHq: options.checkHq ?? (() => hqFailure),
        poolSize: () => pool().length,
        publish: (event, data) => { events.push(event); record(event, data); },
        card: key => { cards.push(key); return cards.length; },
      }, options.ledgerPath ?? ledger);
    },
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HOSTFACTS-HQ-NET-BLIP',
  title: 'A five-minute HQ network outage preserves the pregate pool and clears on recovery',
  async run(ctx) {
    const world = netBlipWorld(ctx.universeRoot, (name, data) => ctx.recorder.event(name, data));
    world.pulse(0);
    const skipped = TEST_POOL[0]!;
    world.pulse(1, [skipped]);
    world.pulse(2, [skipped], 'HQ DNS unavailable');
    const initial = world.pool();
    world.pulse(5, ['worker-a', 'worker-b'], 'HQ DNS unavailable');
    const held = world.pool();
    const unhealthy = world.facts().hosts.filter(h => TEST_POOL.includes(h.host) && h.health === 'unhealthy').length;
    world.pulse(6, [], null, { ledgerPath: join(ctx.universeRoot, 'events.jsonl', 'blocked') });
    const heldAfterWriteFailure = world.events.join(',') === 'hq-network-degraded';
    world.pulse(7, [], null, { hosts: [] });
    const heldAfterEmptyBatch = world.events.join(',') === 'hq-network-degraded';
    world.pulse(8, [], null, { hosts: TEST_POOL.slice(1), diskFreeMb: null });
    world.pulse(9 + liveAvailabilityPolicy().unreachableAfterMin, [skipped]);
    const recovered = world.pool();
    const observed = { initial, held, recovered, unhealthy, heldAfterWriteFailure, heldAfterEmptyBatch, events: world.events, cards: world.cards };
    ctx.recorder.event('pregate-pool-verified', observed);
    return [initial, held, recovered].every(pool => pool.join(',') === 'worker-a,worker-b,worker-c') &&
      heldAfterWriteFailure && heldAfterEmptyBatch && unhealthy === 0 && world.events.join(',') === 'hq-network-degraded,hq-network-cleared' && world.cards.length === 0
      ? { ok: true }
      : { ok: false, reason: 'HQ network outage changed host routing or incident lifecycle', diff: JSON.stringify(observed) };
  },
}];
