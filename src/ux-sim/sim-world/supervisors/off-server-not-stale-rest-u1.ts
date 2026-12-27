import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runHostAvailabilityPulse } from '../../../kit/resource-facts/availability-pulse.js';
import { readWorldActors, resolveFacts } from '../../../kit/resource-facts/facts.js';
import { simWorldScenarios as previous } from './off-server-not-stale-rest-c1.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'OFF-SERVER-NOT-STALE-REST-U1',
  title: 'Synthetic standby events drive the active facts pulse',
  async run(ctx) {
    // Keep the delivered scene's checks, including unknown facts and the negative control.
    const prior = await previous[0]!.run(ctx);
    assert.equal(prior.ok, true, 'E1: previously delivered behavior remains green');

    const now = new Date('2026-12-24T00:00:00.000Z');
    const ledger = join(ctx.universeRoot, 'u1-world.jsonl');
    const input = [
      { host: 'u1-off', registryHealth: 'standby' },
      { host: 'u1-on', registryHealth: 'ready' },
    ];
    writeFileSync(ledger, input.map(({ host, registryHealth }) => JSON.stringify({
      event: 'world-actor', at: now.toISOString(), by: 'SIM',
      actor: { id: `host:${host}`, kind: 'host', mode: 'owner', registered: true, host,
        meta: { roles: ['gate'], health: 'healthy', registryHealth, factsAt: '2026-12-22T16:19:00.000Z' } },
    })).join('\n') + '\n');
    const world = readWorldActors(ledger, now);
    assert.equal(world.warning, null, 'U1: synthetic event ledger is readable');
    assert.notEqual(world.actors, null, 'U1: synthetic events reach the real reader');
    const hosts = resolveFacts({ actors: world.actors, policy: null, now }).hosts.filter(h => input.some(i => i.host === h.host));
    assert.deepEqual(hosts.map(h => [h.host, h.registryHealth]).sort(), [['u1-off', 'standby'], ['u1-on', 'ready']], 'U1: real facts resolver receives both synthetic events');
    const stale: Record<string, unknown>[] = [];
    runHostAvailabilityPulse(input.map(({ host }) => ({ host, reachable: true, load1: 1, ncpu: 8 })), now,
      join(ctx.universeRoot, 'u1-pulse'), {
        hosts, checkHq: () => null, poolSize: () => 2, card: () => 1,
        publish: (event, data) => { if (event === 'facts-stale') stale.push(data); },
      }, ledger);
    ctx.recorder.event('u1-facts-stale', { stale });
    assert.deepEqual(stale, [{ kind: 'facts-stale', host: 'u1-on', ageMin: 1901, lastFactsAt: '2026-12-22T16:19:00.000Z' }], 'C1: active pulse reports only the stale running host');
    return { ok: true };
  },
}];
