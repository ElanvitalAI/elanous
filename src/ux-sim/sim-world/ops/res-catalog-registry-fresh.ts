// RES-CATALOG-REGISTRY-FRESH (P1 · OP 12-14 14:2x): `eln res lease request --ram 32G --cpu 8 --count 3 --dry-run` refused with
// «review/hand host only (CEO 11-23)» for a host sold 12-08 (retired in the world registry) and «busy (load/cpu 0.83 > 0.8)» for a host
// down since 13:31 (load 26.65 = a 12-01 discovery cache row). LAN rows had no registry filter (cloud only) and no load freshness.
// Replay over an isolated world ledger (writeHost · the registry's write door) ⊕ the 12-01 cache file → the real loadCatalog →
// planCapacity (the lease request's planner) → discoverCatalog (cache refresh) → a guardian ready write → loadCatalog again:
//   C1 — the sold host leaves the catalog · the dead host is «unreachable (registry health down)» · nothing reads «busy»
//   E1 — a host absent from the registry leaves the catalog · discovery persists no registry-derived field · ready = leasable
//   U1 — every read goes through the catalog and planner entry points over the isolated ledger
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { discoverCatalog, loadCatalog, planCapacity, type HostSpec } from '../../../res-graphs/capacity.js';
import { writeHost } from '../../../resource-ledger/host-registry.js';
import { resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import type { SimWorldScenario } from '../types.js';

const now = new Date('2026-12-14T05:20:00Z');
const cache = '2026-12-01T12:46:30.372Z';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'RES-CATALOG-REGISTRY-FRESH', title: 'LAN catalog rows follow the world registry through loadCatalog → planCapacity · discovery keeps the cache raw', async run(ctx) {
    const dir = mkdtempSync(join(tmpdir(), 'res-catalog-fresh-'));
    try {
      const root = join(dir, 'gs'); mkdirSync(root, { recursive: true });
      const ledgerPath = resourceLedgerPath(join(dir, 'world'));
      const write = (w: Parameters<typeof writeHost>[0]) => writeHost(w, { ledgerPath, now }).result;
      const writes = [
        write({ op: 'add', host: 'lan-sold', by: 'GUARDIAN', reason: 'scene', health: 'ready' }),
        write({ op: 'retire', host: 'lan-sold', by: 'GUARDIAN', reason: 'sold 12-08' }),
        write({ op: 'add', host: 'lan-dead', by: 'GUARDIAN', reason: 'scene', health: 'down' }),
      ];
      writeFileSync(join(root, 'host-catalog.json'), JSON.stringify([
        { host: 'lan-sold', kind: 'lan', ramGiB: 128, cpu: 18, ratePerHourUsd: 0, load1: 12.9, source: 'discovered', discoveredAt: cache },
        { host: 'lan-dead', kind: 'lan', ramGiB: 512, cpu: 32, ratePerHourUsd: 0, load1: 26.65, source: 'discovered', discoveredAt: cache },
        { host: 'lan-unregistered', kind: 'lan', ramGiB: 512, cpu: 16, ratePerHourUsd: 0, load1: 2, source: 'discovered', discoveredAt: cache },
      ]));
      const world = { ledgerPath, now };
      const mine = (c: HostSpec[]) => c.filter(h => h.host.startsWith('lan-'));
      const cat = mine(loadCatalog(root, world));
      const d = planCapacity(root, { ramGiB: 256, ttlMin: 60, count: 2, reason: 'scene', requester: 'OP' }, now, cat,
        { cloudBudgetUsd: null, maxLoadPerCpu: 0.8, releaseReservedHosts: [] });
      discoverCatalog(root, now, { sh: () => ({ status: 255, stdout: '' }), seatState: join(dir, 'seat'), worldFacts: world });
      const cached = JSON.parse(readFileSync(join(root, 'host-catalog.json'), 'utf8')) as HostSpec[];
      const back = write({ op: 'set', host: 'lan-dead', by: 'GUARDIAN', reason: 'recovered', health: 'ready' });
      const after = mine(loadCatalog(root, world)).find(h => h.host === 'lan-dead');
      const measured = { writes, hosts: cat.map(h => h.host), rejected: 'rejected' in d ? d.rejected : [],
        unregistered: cat.find(h => h.host === 'lan-unregistered')?.load1, cachedDead: cached.find(h => h.host === 'lan-dead')?.notLeasableWhy ?? null,
        back, afterLeasable: after?.leasable ?? true };
      ctx.recorder.event('res.catalog-registry', measured);
      const dead = measured.rejected.find(r => r.host === 'lan-dead');
      const ok = writes.every(x => x === 'applied') && !measured.hosts.includes('lan-sold') && dead?.why === 'unreachable (registry health down)'
        && !measured.rejected.some(r => /busy/u.test(r.why)) && !measured.hosts.includes('lan-unregistered') && measured.cachedDead === null
        && back === 'applied' && measured.afterLeasable !== false;
      return ok ? { ok: true } : { ok: false, diff: JSON.stringify(measured) };
    } finally { rmSync(dir, { recursive: true, force: true }); }
  } },
];
