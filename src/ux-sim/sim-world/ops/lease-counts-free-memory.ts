// A lease was given by the size of a machine: on 12-26 and 12-27 a request for 64 GB got a 64 GB machine at work, «64 GB free».
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadCatalog, planCapacity } from '../../../res-graphs/capacity.js';
import { writeHost } from '../../../resource-ledger/host-registry.js';
import { recordWorldEvents, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import type { SimWorldScenario } from '../types.js';

const now = new Date('2026-12-28T15:55:00Z'), justNow = '2026-12-28T15:54:31.000Z', yesterday = '2026-12-27T15:54:31.000Z';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LEASE-COUNTS-FREE-MEMORY', title: 'A memory lease goes to a machine that has it free now; what running work holds is never given away, and an old reading decides nothing',
  run: async ({ universeRoot, recorder }) => {
    const root = join(universeRoot, 'leases'); mkdirSync(root, { recursive: true });
    const ledgerPath = resourceLedgerPath(join(universeRoot, 'world'));
    const machines = [
      { host: 'lan-a-busy', size: 64, free: 24, at: justNow, running: { 'child-harness': 1 } },
      { host: 'lan-b-large', size: 512, free: 320, at: justNow, running: { mission: 7, 'child-harness': 4, subagent: 1 } },
      // Ten bodies have just begun and use little yet: the reading says 100 GB, they hold 80 of the 128.
      { host: 'lan-c-just-filled', size: 128, free: 100, at: justNow, running: { mission: 10 } },
      { host: 'lan-d-old-reading', size: 96, free: 5, at: yesterday, running: {} },
    ];
    for (const m of machines) {
      writeHost({ op: 'add', host: m.host, by: 'GUARDIAN', reason: 'scene', health: 'ready' }, { ledgerPath, now });
      recordWorldEvents([{ event: 'world-actor', at: now.toISOString(), by: 'loop:guardian', actor: { id: `host:${m.host}`, kind: 'host', mode: 'owner', registered: true, host: m.host, owner: 'RES',
        meta: { memAvailGb: m.free, factsAt: m.at, bodyRoom: { at: m.at, factsAt: m.at, running: m.running, bodies: {} } } } }], ledgerPath);
    }
    writeFileSync(join(root, 'host-catalog.json'), JSON.stringify(machines.map(m => ({ host: m.host, kind: 'lan', ramGiB: m.size, cpu: 32, ratePerHourUsd: 0, source: 'discovered', discoveredAt: yesterday }))));
    const catalog = loadCatalog(root, { ledgerPath, now }).filter(h => machines.some(m => m.host === h.host));
    const ask = (ramGiB: number, only?: string) => {
      const d = planCapacity(root, { ramGiB, ttlMin: 360, count: 1, reason: 'scene', requester: 'REL' }, now, catalog.filter(h => !only || h.host === only), { cloudBudgetUsd: null, maxLoadPerCpu: 0.8, releaseReservedHosts: [] });
      return d.outcome === 'refused' ? d.rejected.map(r => r.why) : d.picks.map(p => p.host);
    };
    const r = { release: ask(64, 'lan-a-busy'), all: ask(200), small: ask(16, 'lan-a-busy'), held: ask(64, 'lan-c-just-filled'), oldReading: ask(64, 'lan-d-old-reading') };
    recorder.event('leases', r);
    return { ok: JSON.stringify(r) === JSON.stringify({ release: ['24 GB free now of 64: too small'], all: ['lan-b-large'], small: ['lan-a-busy'], held: ['48 GB free now of 128: too small'], oldReading: ['lan-d-old-reading'] }), diff: JSON.stringify(r) };
  },
}];
