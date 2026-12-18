import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { worldEvents } from '../../../guardian-agent/subagents.js';
import { hostEntries } from '../../../guardian-agent/world.js';
import { resetResourceFactsCache, resourceFacts } from '../../../kit/resource-facts/facts.js';
import { loadHostTagSchema } from '../../../kit/resource-facts/host-tags.js';
import { pulseProbeHosts } from '../../../kit/resource-facts/route.js';
import { reconcileClouds, writeHost } from '../../../resource-ledger/host-registry.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GUARDIAN-CLOUD-STATE-RECONCILE-3',
  title: 'Apply retires a missing untagged spot only after a complete census',
  async run(ctx) {
    const ledgerPath = join(ctx.universeRoot, 'events.jsonl');
    const policyFile = join(ctx.universeRoot, 'policy.json');
    const now = new Date('2026-12-05T07:00:00Z');
    const schema = loadHostTagSchema();
    const host = 'spotx';
    writeFileSync(ledgerPath, '');
    writeFileSync(policyFile, JSON.stringify({ hosts: {
      spotx: { paid: true, paidApproved: true, preemptible: true, health: 'unhealthy' },
    } }));
    const facts = () => {
      resetResourceFactsCache();
      return resourceFacts({ ledgerPath, policyFile, now });
    };
    const apply = async (complete: boolean) => {
      const report = await reconcileClouds({
        schema, now, apply: true,
        census: async () => ({ instances: [], measured: complete ? ['aws', 'gcp'] : ['aws'], unavailable: complete ? [] : ['gcp'] }),
        facts: () => ({ active: [...facts().hosts], retired: [...(facts().retiredHosts ?? [])] }),
        write: input => writeHost(input, { ledgerPath, now, schema }),
      });
      const { hosts, retiredHosts } = facts();
      const probes = pulseProbeHosts(hosts).filter(name => name === host);
      const entries = hostEntries(probes.map(name => ({ host: name, reachable: false, load1: null, ncpu: null })), now.toISOString());
      return {
        applied: report.applied.map(({ host, kind, result }) => ({ host, kind, result })),
        active: hosts.some(row => row.host === host),
        retired: (retiredHosts ?? []).some(row => row.host === host),
        unreachable: entries.filter(entry => entry.status === 'unreachable').length,
        event: worldEvents(entries).has('host-unreachable'),
      };
    };
    try {
      const added = writeHost({ op: 'add', host, kind: 'vm', by: 'GUARDIAN', reason: 'simulation' }, { ledgerPath, now, schema });
      const observed = { added: added.result, tags: added.after?.tags, partial: await apply(false), complete: await apply(true) };
      ctx.recorder.event('cloud-state-reconcile', observed);
      const expected = {
        added: 'applied', tags: [],
        partial: { applied: [], active: true, retired: false, unreachable: 1, event: true },
        complete: {
          applied: [{ host: 'spotx', kind: 'registry-missing', result: 'applied' }],
          active: false, retired: true, unreachable: 0, event: false,
        },
      };
      return JSON.stringify(observed) === JSON.stringify(expected)
        ? { ok: true }
        : { ok: false, diff: `expected ${JSON.stringify(expected)}, got ${JSON.stringify(observed)}` };
    } finally {
      resetResourceFactsCache();
    }
  },
}];
