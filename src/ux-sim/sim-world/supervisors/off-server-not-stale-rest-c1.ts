import assert from 'node:assert/strict';
import { join } from 'node:path';
import { mkdirSync, writeFileSync } from 'node:fs';
import { runHostAvailabilityPulse } from '../../../kit/resource-facts/availability-pulse.js';
import { readWorldActors, resolveFacts } from '../../../kit/resource-facts/facts.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'OFF-SERVER-NOT-STALE-REST-C1', title: 'Disabled standby servers do not produce stale facts alerts',
  async run(ctx) {
    const now = new Date('2026-12-24T00:00:00.000Z');
    const ledger = join(ctx.universeRoot, 'world.jsonl');
    const names = ['reserve-a', 'reserve-b', 'stalled-c'];
    // This is synthetic input, not a product ledger write: the universe may reside under the protected production root.
    const events = names.map((host, i) => ({
      event: 'world-actor' as const, at: now.toISOString(), by: 'SIM',
      actor: { id: `host:${host}`, kind: 'host' as const, mode: 'owner' as const, registered: true, host,
        meta: { roles: ['gate'], health: 'healthy', registryHealth: i < 2 ? 'standby' : 'ready', factsAt: '2026-12-22T16:19:00.000Z' } },
    }));
    writeFileSync(ledger, events.map(event => JSON.stringify(event)).join('\n') + '\n');
    const readCheckedHosts = (path: string) => {
      const world = readWorldActors(path, now);
      assert.equal(world.warning, null, `ledger must be readable: ${world.warning}`);
      assert.notEqual(world.actors, null, 'ledger actors must exist');
      return resolveFacts({ actors: world.actors, policy: null, now }).hosts.filter(h => names.includes(h.host));
    };
    const hosts = readCheckedHosts(ledger);
    // A directory cannot be read as a ledger, even when the simulator runs as root.
    const inaccessible = join(ctx.universeRoot, 'ledger-is-a-directory');
    mkdirSync(inaccessible);
    assert.throws(() => readCheckedHosts(inaccessible), /ledger must be readable/, 'the same scene check must fail closed when the ledger cannot be read');
    ctx.recorder.event('ledger-unreadable', { rejected: true });
    assert.deepEqual(hosts.map(h => [h.host, h.registryHealth]).sort(), [['reserve-a', 'standby'], ['reserve-b', 'standby'], ['stalled-c', 'ready']], 'the real ledger carries standby states');
    const stale: Record<string, unknown>[] = [];
    const probes = names.map(host => ({ host, reachable: true, load1: 1, ncpu: 8 }));
    runHostAvailabilityPulse(probes, now, ctx.universeRoot, {
      hosts, checkHq: () => null, poolSize: () => 3, card: () => 1,
      publish: (event, data) => { if (event === 'facts-stale') stale.push(data); },
    }, ledger);
    ctx.recorder.event('facts-stale', { stale });
    assert.deepEqual(stale, [{ kind: 'facts-stale', host: 'stalled-c', ageMin: 1901, lastFactsAt: '2026-12-22T16:19:00.000Z' }], 'only the stalled running server is reported');

    // Negative control: discard the ledger's standby state, then run the same production pulse.
    // If the state is not consulted, the two deliberately disabled servers become false alerts.
    const ignoredStateStale: Record<string, unknown>[] = [];
    runHostAvailabilityPulse(probes, now, join(ctx.universeRoot, 'ignored-state'), {
      hosts: hosts.map(host => ({ ...host, registryHealth: 'ready' as const })),
      checkHq: () => null, poolSize: () => 3, card: () => 1,
      publish: (event, data) => { if (event === 'facts-stale') ignoredStateStale.push(data); },
    }, ledger);
    assert.deepEqual(ignoredStateStale.map(row => row.host).sort(), ['reserve-a', 'reserve-b', 'stalled-c'], 'ignoring ledger state produces three stale reports');
    assert.deepEqual(stale.map(row => row.host), ['stalled-c'], 'the real pulse corrects three reports to the one stalled server using ledger state');
    assert.deepEqual(ignoredStateStale.filter(row => !stale.some(actual => actual.host === row.host)).map(row => row.host).sort(), ['reserve-a', 'reserve-b'], 'the production pulse excludes both synthetic disabled hosts, not a shadow result');
    assert.deepEqual({ input: events.map(event => [event.actor.host, event.actor.meta.registryHealth, event.actor.meta.factsAt]), reported: stale }, { input: [['reserve-a', 'standby', '2026-12-22T16:19:00.000Z'], ['reserve-b', 'standby', '2026-12-22T16:19:00.000Z'], ['stalled-c', 'ready', '2026-12-22T16:19:00.000Z']], reported: [{ kind: 'facts-stale', host: 'stalled-c', ageMin: 1901, lastFactsAt: '2026-12-22T16:19:00.000Z' }] }, 'the real entry corrects three old inputs to the single stalled-server report');
    assert.deepEqual({ ledger: hosts.map(h => [h.host, h.registryHealth]).sort(), reported: stale.map(row => row.host) }, { ledger: [['reserve-a', 'standby'], ['reserve-b', 'standby'], ['stalled-c', 'ready']], reported: ['stalled-c'] }, 'synthetic ledger events drive the production pulse result');

    // An active host with no observation is not fresh; disabled hosts remain excluded.
    const missingLedger = join(ctx.universeRoot, 'missing-facts.jsonl');
    const missingEvents = events.map(event => event.actor.host === 'stalled-c'
      ? { ...event, actor: { ...event.actor, meta: { ...event.actor.meta, factsAt: undefined } } } : event);
    writeFileSync(missingLedger, missingEvents.map(event => JSON.stringify(event)).join('\n') + '\n');
    const missingWorld = readWorldActors(missingLedger, now);
    assert.equal(missingWorld.warning, null, `missing-facts ledger must be readable: ${missingWorld.warning}`);
    assert.notEqual(missingWorld.actors, null, 'missing-facts ledger actors must exist');
    const missingHosts = resolveFacts({ actors: missingWorld.actors, policy: null, now }).hosts.filter(h => names.includes(h.host));
    const missingStale: Record<string, unknown>[] = [];
    runHostAvailabilityPulse(probes, now, join(ctx.universeRoot, 'missing-facts'), {
      hosts: missingHosts, checkHq: () => null, poolSize: () => 3, card: () => 1,
      publish: (event, data) => { if (event === 'facts-stale') missingStale.push(data); },
    }, missingLedger);
    ctx.recorder.event('missing-facts-stale', { stale: missingStale });
    assert.deepEqual(missingStale, [{ kind: 'facts-stale', host: 'stalled-c', ageMin: 'Infinity', lastFactsAt: null }], 'missing active facts are unknown and stale, not fresh');
    return { ok: true };
  },
}];
