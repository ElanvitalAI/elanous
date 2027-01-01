import { inMaintenance, maintStateEvent, maintStateOf } from '../../../guardian-agent/maintenance.js';
import { resolveFacts, type ActorLike } from '../../../kit/resource-facts/facts.js';
import { hostsFor } from '../../../kit/resource-facts/route.js';
import type { SimWorldScenario } from '../types.js';

const at = '2026-11-27T04:00:00.000Z';
type Phase = 'pool' | 'draining' | 'maintenance';

function row(host: string, phase: Phase): ActorLike {
  const event = maintStateEvent(host, { phase, defers: 0 }, at);
  return { id: event.actor.id, kind: 'host', host, declaredState: 'live', state: 'live', reason: null,
    meta: { roles: ['gate'], registryHealth: 'ready', ...event.actor.meta } };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-MAIN-2946DBEB371E58F8EDC2-REST-REMAINING',
  title: 'Maintenance windows remove hosts from routing without duplicate answers',
  async run(ctx) {
    const route = (actors: ActorLike[]) => hostsFor('pregate', {
      facts: resolveFacts({ ledger: null, actors, policy: null, now: new Date(at) }),
      capacity: null, nowMs: Date.parse(at), stateRoot: ctx.universeRoot,
      probe: host => ({ host, reachable: true, load1: 0, ncpu: 1, diskFreeMb: Number.MAX_SAFE_INTEGER }),
    });
    const a = row('host-a', 'draining'), b = row('host-b', 'pool'), c = row('host-c', 'maintenance');
    const results = {
      window: route([a, b, c]),
      repeated: route([a, b, b, c]),
      pools: route([row('host-a', 'pool'), b, row('host-c', 'pool')]),
      empty: route([]),
      poolHealth: b.meta.health ?? null,
      poolInMaintenance: inMaintenance({ maintenance: { phase: 'pool' } }),
      invalidState: maintStateOf({ maintenance: 'junk' }),
    };
    const expected = { window: ['host-b'], repeated: ['host-b'], pools: ['host-a', 'host-b', 'host-c'],
      empty: [], poolHealth: null, poolInMaintenance: false, invalidState: { phase: 'pool', defers: 0 } };
    ctx.recorder.event('maintenance-routing', results);
    return JSON.stringify(results) === JSON.stringify(expected)
      ? { ok: true } : { ok: false, reason: 'maintenance-routing-mismatch', diff: JSON.stringify({ results, expected }) };
  },
}];
