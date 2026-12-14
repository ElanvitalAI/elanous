import { dirname } from 'node:path';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { markReady } from '../../../res-graphs/burst.js';
import { emptyFleet, poolBodies, saveFleet } from '../../../res-graphs/spot-workers.js';
import { spotWorld } from './guardian-spot-workers.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SPOT-QUARANTINE-AUTOSTOP',
  title: 'Five quarantined running spots are deleted in one guardian pass',
  engines: ['graph'],
  async run({ universeRoot, seed }) {
    const worldLedgerPath = resourceLedgerPath(universeRoot);
    const world = spotWorld(universeRoot, { worldLedgerPath });
    const deps = world.deps();
    const offers = deps.policy.offers.filter(offer => offer.market === 'spot');
    const workers = Array.from({ length: 6 }, (_, i) => {
      const offer = offers[(i + seed) % offers.length]!;
      const host = `spot-sim-${i}`;
      world.cloud[host] = { state: 'running' };
      world.load[host] = 8;
      world.registry[host] = { paid: true };
      markReady(world.root, host, 'ready', 'fixture', world.now);
      return { ...offer, host, offerId: offer.id, instanceId: `sim-${i}`, publicIp: null, tailnetIp: null,
        hourlyUsd: offer.maxHourlyUsd, state: 'ready' as const, launchedAt: world.now.toISOString(), stateAt: world.now.toISOString() };
    });
    const quarantined = workers.slice(0, 5).map(w => w.host);
    mkdirSync(dirname(worldLedgerPath), { recursive: true });
    writeFileSync(worldLedgerPath, quarantined.map(host => JSON.stringify({ event: 'world-actor', at: world.now.toISOString(), by: 'OP',
      actor: { id: `host:${host}`, kind: 'host', host, mode: 'owner', registered: true, declaredState: 'off' } })).join('\n') + '\n');
    saveFleet(deps, { ...emptyFleet(), workers });

    await world.walk('guardian-spot-watch');
    world.tick(29);
    await world.walk('guardian-spot-watch');
    await world.walk('guardian-spot-workers');
    if (world.calls.some(call => call.startsWith('terminate:'))) return { ok: false, diff: 'A spot terminated before the grace period' };

    world.tick(1);
    await world.walk('guardian-spot-watch');
    const path = await world.walk('guardian-spot-workers');
    const kept = workers[5]!.host;
    if (path.join('/') !== 'facts/guard/decide/retire/report/done') return { ok: false, diff: `Guardian path: ${path.join('/')}` };
    if (quarantined.some(host => world.cloud[host]?.state !== 'terminated' || host in world.registry || world.ready(host) !== 'failed')) {
      return { ok: false, diff: 'A quarantined spot still has a cloud, registry, or ready-pool entry' };
    }
    if (poolBodies(world.fleet()).map(body => body.host).join() !== kept || world.cloud[kept]?.state !== 'running') {
      return { ok: false, diff: 'The eligible spot did not remain in the pool' };
    }
    const stops = world.meter.filter(row => row.action === 'stop').map(row => row.host);
    return stops.sort().join() === quarantined.join() ? { ok: true } : { ok: false, diff: `Unexpected stop receipts: ${stops.join()}` };
  },
}];
