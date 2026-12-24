import type { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { runHostAvailabilityPulse } from '../../../kit/resource-facts/availability-pulse.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import { readResourceLedger } from '../../../resource-ledger/resource-ledger.js';
import { foldWorld } from '../../../resource-ledger/world-registry.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GUARDIAN-HOST-FACTS-FRESHNESS',
  title: 'Guardian measures its own host facts and refreshes stale observations',
  async run(ctx) {
    const ledger = join(ctx.universeRoot, 'events.jsonl');
    const hq: HostFact = {
      host: 'sim-hq', hq: true, state: 'active', roles: [], source: 'default', health: 'healthy',
      paid: false, paidApproved: false, priority: 1, ncpu: null, note: null,
    };
    const probes: string[] = [];
    const cards: string[] = [];
    const ssh = ((_cmd: string, args: string[]) => {
      probes.push(args[4]!);
      return { status: 0, stdout: Buffer.from('8\n1.2\n8388608\n104857600\n') };
    }) as unknown as typeof spawnSync;
    function tick(at: string, factsAt?: string) {
      const stale: Record<string, unknown>[] = [];
      const written = runHostAvailabilityPulse([], new Date(at), ctx.universeRoot, {
        hosts: [{ ...hq, factsAt }], probeDeps: { ssh, tailnetPresence: () => 'online' },
        checkHq: () => null, poolSize: () => 0,
        publish: (kind, row) => { if (kind === 'facts-stale') stale.push(row); },
        card: key => cards.push(key),
      }, ledger);
      ctx.recorder.event('guardian.pulse', { at, stale, written, probes: [...probes], cards: [...cards] });
      return { stale, written };
    }

    const first = tick('2026-12-20T02:00:00Z', '2026-12-20T01:44:00.000Z');
    if (!isDeepStrictEqual(first, { written: 1, stale: [
      { kind: 'facts-stale', host: 'sim-hq', ageMin: 16, lastFactsAt: '2026-12-20T01:44:00.000Z' },
    ] })) return simWorldFailure('Expected a 16-minute stale HQ observation and one write, got ' + JSON.stringify(first));

    const actors = foldWorld(readResourceLedger(ledger), new Date('2026-12-20T02:00:00Z')).actors;
    const meta = actors.find(a => a.id === 'host:sim-hq')?.meta;
    if (meta?.factsAt !== '2026-12-20T02:00:00.000Z' || meta.health !== undefined || meta.registryHealth !== undefined)
      return simWorldFailure('Expected an HQ facts-only refresh, got ' + JSON.stringify(meta));
    const fresh = tick('2026-12-20T02:01:00Z', meta.factsAt);
    if (!isDeepStrictEqual(fresh, { stale: [], written: 0 }) || probes.length !== 1)
      return simWorldFailure('Refreshed HQ was probed or flagged again');
    const missing = tick('2026-12-20T02:02:00Z');
    if (!isDeepStrictEqual(missing.stale, [{ kind: 'facts-stale', host: 'sim-hq', ageMin: 'Infinity', lastFactsAt: null }])
      || !isDeepStrictEqual(probes, ['sim-hq', 'sim-hq'])
      || !isDeepStrictEqual(cards, ['guardian-facts-stall:2026-12-20T02:00:00.000Z', 'guardian-facts-stall:2026-12-20T02:02:00.000Z']))
      return simWorldFailure('Expected a new incident and probe for missing HQ facts, got ' + JSON.stringify({ missing, probes, cards }));
    return { ok: true };
  },
}];
