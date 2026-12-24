// Derived from the local resource ledger's 2026-12-24T00:12:40.573Z body-cost observation:
// platform=linux, hostClass=x64, outcome=completed. No actor IDs, host names, or cost data are copied.
// The standby state, second host, old facts and two-hour delay are synthetic, not ledger observations.
import type { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { runHostAvailabilityPulse } from '../../../kit/resource-facts/availability-pulse.js';
import { resolveFacts } from '../../../kit/resource-facts/facts.js';
import { readResourceLedger, recordWorldEvents } from '../../../resource-ledger/resource-ledger.js';
import { foldWorld } from '../../../resource-ledger/world-registry.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FACTS-STALE-SKIPS-HOSTS-OFF-ON-PURPOSE-REST-U1',
  title: 'Stale host facts skip intentionally off hosts',
  async run(ctx) {
    const now = new Date('2026-12-24T02:12:40.573Z');
    const ledger = join(ctx.universeRoot, 'events.jsonl');
    recordWorldEvents(['off', 'live'].map(name => ({
      event: 'world-actor' as const, at: '2026-12-24T00:12:40.573Z', by: 'loop:guardian',
      actor: { id: `host:sim-${name}`, kind: 'host' as const, mode: 'owner' as const, registered: true,
        host: `sim-${name}`, owner: 'RES', meta: { registryState: 'active', registryHealth: name === 'off' ? 'standby' : 'ready',
          factsAt: '2026-12-24T00:12:40.573Z', tags: name === 'live' ? ['os:linux'] : [] } },
    })), ledger);
    const hosts = resolveFacts({ actors: foldWorld(readResourceLedger(ledger), now).actors, now, policy: null }).hosts
      .filter(h => h.host === 'sim-off' || h.host === 'sim-live');
    const probes: string[] = [], stale: Record<string, unknown>[] = [];
    const ssh = ((_cmd: string, args: string[]) => {
      probes.push(args[4]!);
      return { status: 0, stdout: Buffer.from('8\n1.2\n8388608\n104857600\n') };
    }) as unknown as typeof spawnSync;
    const written = runHostAvailabilityPulse([], now, ctx.universeRoot, {
      hosts, probeDeps: { ssh, tailnetPresence: () => 'online' }, checkHq: () => null, poolSize: () => 2,
      publish: (kind, row) => { if (kind === 'facts-stale') stale.push(row); }, card: () => 1,
    }, ledger);
    const actors = foldWorld(readResourceLedger(ledger), now).actors;
    const result = { stale, probes, written, offAt: actors.find(a => a.id === 'host:sim-off')?.meta.factsAt,
      liveAt: actors.find(a => a.id === 'host:sim-live')?.meta.factsAt };
    ctx.recorder.event('guardian.pulse', result);
    if (!isDeepStrictEqual(result, { stale: [{ kind: 'facts-stale', host: 'sim-live', ageMin: 120, lastFactsAt: '2026-12-24T00:12:40.573Z' }],
      probes: ['sim-live'], written: 1, offAt: '2026-12-24T00:12:40.573Z', liveAt: '2026-12-24T02:12:40.573Z' }))
      return simWorldFailure('Unexpected stale incident: ' + JSON.stringify(result));
    return { ok: true };
  },
}];
