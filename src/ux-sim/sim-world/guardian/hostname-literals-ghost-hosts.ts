import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ResourceLedger } from '../../../control-plane/ledger.js';
import { reconcileCloudBurstAuto, type CloudBurstAutoInput } from '../../../fleet/cloud-burst-auto.js';
import { resourceFacts } from '../../../kit/resource-facts/facts.js';
import { loadCatalog } from '../../../res-graphs/capacity.js';
import { recordWorldEvents } from '../../../resource-ledger/resource-ledger.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HOSTNAME-LITERALS-GHOST-HOSTS',
  title: 'Deleting cloud hosts from the world ledger removes routing, cached capacity and burst admission',
  async run(ctx) {
    const ledgerPath = join(ctx.universeRoot, 'world.jsonl');
    const policyFile = join(ctx.universeRoot, 'facts.json');
    const options = { ledgerPath, policyFile, fresh: true };
    const ledger = new ResourceLedger(ctx.universeRoot);
    const now = Date.parse('2026-12-12T00:00:00Z');
    const removed = ['aws3', 'gcp2'];
    const retained = 'aws2';
    const writeWorld = (names: string[]) => {
      writeFileSync(ledgerPath, '');
      recordWorldEvents(names.map(host => ({
        event: 'world-actor', at: new Date(now).toISOString(), by: 'sim-guardian',
        actor: { id: `vm:${host}`, host, kind: 'vm', mode: 'owner', registered: true,
          meta: { roles: ['burst', 'gate'], health: 'healthy', paid: true, paidApproved: true } },
      })), ledgerPath);
    };
    writeFileSync(policyFile, '{}');
    writeWorld([...removed, retained]);
    writeFileSync(join(ctx.universeRoot, 'host-catalog.json'), JSON.stringify([...removed, retained].map(host => ({
      host, kind: 'cloud', ramGiB: 64, cpu: 8, ratePerHourUsd: 1, source: 'discovered',
    }))));
    const before = loadCatalog(ctx.universeRoot, options).map(h => h.host);
    writeWorld([retained]);
    const facts = resourceFacts(options).hosts.map(h => h.host);
    const catalog = loadCatalog(ctx.universeRoot, options).map(h => h.host);
    const starts: string[] = [];
    const deps = {
      ledger, worldFacts: options,
      cloudVm: {
        async start(host: string) { starts.push(host); },
        async stop() {},
        async status(host: string) { return { host, state: 'running' } as const; },
      },
      async join() {}, isWarm: async () => false, activeLeases: async () => 0,
      async admit() {}, async withdraw() {},
    };
    const reconcile = async (host: string, queueDepth: number) => {
      const input: CloudBurstAutoInput = {
        requestId: `sim-${host}`, owner: 'sim-guardian', host, purpose: 'gate', now,
        queueDepth, blockedCount: 1, threshold: 2, imageDigest: `sha256:${'a'.repeat(64)}`,
        hourlyCostKrw: 100, ttlHours: 2,
      };
      try { return (await reconcileCloudBurstAuto(input, deps)).state; }
      catch (error) { return String(error); }
    };
    const rejected = await Promise.all(removed.map(host => reconcile(host, 3)));
    const unaffected = await reconcile(retained, 1);
    const detail = { before, facts, catalog, rejected, starts, unaffected };
    ctx.recorder.event('guardian.deleted-cloud-hosts', detail);
    const ok = removed.every(host => before.includes(host) && !facts.includes(host) && !catalog.includes(host))
      && facts.includes(retained) && catalog.includes(retained)
      && rejected.every(result => result.includes('host alias is not approved'))
      && starts.length === 0 && unaffected === 'below-threshold';
    return ok ? { ok: true } : { ok: false, diff: JSON.stringify(detail) };
  },
}];
