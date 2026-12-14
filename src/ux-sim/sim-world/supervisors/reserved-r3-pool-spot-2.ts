import { liveBurstActuators } from '../../../loops/op-pulse-live.js';
import { liveBurstActuatorPolicy } from '../../../loops/op-pulse-burst-actuate.js';
import type { BurstState } from '../../../loops/op-pulse-burst.js';
import { spotWorld } from '../fleet/guardian-spot-workers.js';
import { nodeFacts, nodeLaunch, loadSpotPolicy, loadFleet } from '../../../res-graphs/spot-workers.js';
import { parseReservations } from '../../../kit/resource-facts/availability.js';
import { resolveFacts } from '../../../kit/resource-facts/facts.js';
import { newWorkHold } from '../../../kit/resource-facts/route.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RESERVED-R3-POOL-SPOT-2', title: 'Burst and spot starts reject reserved hosts',
  async run(ctx) {
    const host = 'spot-synthetic-held';
    const now = new Date('2026-12-15T01:00:00Z');
    const actor = { id: `host:${host}`, kind: 'host', host, declaredState: 'live', state: 'live', reason: null,
      meta: { roles: ['burst'], paid: true, health: 'healthy' } };
    const reservations = parseReservations(`reservations:\n  - host: ${host}\n    reason: capture\n    device: capture\n    starts_at: '2026-12-14T00:00:00Z'\n    expires_at: null\n`);
    const facts = resolveFacts({ actors: [actor] as never, policy: null, ledger: null, tagSchema: null, now, reservations });
    const started: string[] = [];
    const peer = 'spot-synthetic-held-peer';
    const burst = liveBurstActuators(liveBurstActuatorPolicy(), {
      paidHostsFor: () => [host, peer],
      newWorkHold: target => newWorkHold(target, facts),
      start: target => { started.push(target); return { status: 0 }; },
    });
    const burstResult = await burst.up.vm!({ lane: 'vm', count: 2, now, state: { launches: [] } as unknown as BurstState });
    const offer = loadSpotPolicy().drillOffer;
    const world = spotWorld(ctx.universeRoot, { prices: { [offer.id]: offer.maxHourlyUsd / 2 } });
    const d = world.deps();
    d.newHost = () => host;
    const replacementFacts = resolveFacts({ actors: [], policy: null, tagSchema: null, now, reservations });
    d.reservedHosts = () => [];
    d.newWorkHold = target => newWorkHold(target, replacementFacts);
    await nodeFacts(d);
    const refused = await nodeLaunch(d, offer);
    const before = world.calls.filter(c => c.startsWith('launch:')).length;
    const heldWorkers = loadFleet(d.root).workers.length;
    d.newHost = () => peer;
    const allowed = await nodeLaunch(d, offer);
    const actual = { burst: burstResult.units.map(u => u.host), started, hold: !!newWorkHold(host, facts), refused: refused.outcome, before, heldWorkers, allowed: allowed.outcome,
      after: world.calls.filter(c => c.startsWith('launch:')).length };
    const expected = { burst: [peer], started: [peer], hold: true, refused: 'none', before: 0, heldWorkers: 0, allowed: 'ok', after: 1 };
    ctx.recorder.event('reserved-spot-start', { actual, expected });
    return JSON.stringify(actual) === JSON.stringify(expected) ? { ok: true } : { ok: false, reason: 'reserved-spot-start', diff: JSON.stringify({ actual, expected }) };
  },
}];
