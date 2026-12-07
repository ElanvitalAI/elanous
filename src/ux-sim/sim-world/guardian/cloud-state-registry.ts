// GUARDIAN-CLOUD-STATE-RECONCILE-3 — isolated registry and heartbeat reconciliation.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadHostTagSchema } from '../../../kit/resource-facts/host-tags.js';
import { resetResourceFactsCache, resourceFacts } from '../../../kit/resource-facts/facts.js';
import { pulseProbeHosts } from '../../../kit/resource-facts/route.js';
import { hostEntries } from '../../../guardian-agent/world.js';
import { worldEvents } from '../../../guardian-agent/subagents.js';
import { reconcileClouds, writeHost } from '../../../resource-ledger/host-registry.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CLOUD-STATE-REGISTRY',
  title: 'Untagged missing spot hosts retire safely and leave heartbeat gaps',
  async run(ctx) {
    const ledger = join(ctx.universeRoot, 'cloud-state-events.jsonl');
    const policy = join(ctx.universeRoot, 'cloud-state-policy.json');
    const now = new Date('2026-12-05T07:00:00Z');
    const schema = loadHostTagSchema();
    writeFileSync(ledger, '');
    writeFileSync(policy, JSON.stringify({ hosts: { spotx: { paid: true, paidApproved: true, preemptible: true, health: 'unhealthy' } } }));
    const added = writeHost({ op: 'add', host: 'spotx', kind: 'vm', by: 'GUARDIAN', reason: 'simulation' }, { ledgerPath: ledger, now, schema });
    const facts = () => { resetResourceFactsCache(); return resourceFacts({ ledgerPath: ledger, policyFile: policy, now }); };
    const unreachable = () => worldEvents(hostEntries(pulseProbeHosts(facts().hosts).filter(host => host === 'spotx').map(host => ({ host, reachable: false, load1: null, ncpu: null })), now.toISOString())).has('host-unreachable');
    const before = unreachable();
    const report = await reconcileClouds({ schema, now, apply: true,
      census: async () => ({ instances: [], measured: ['aws', 'gcp'], unavailable: [] }),
      facts: () => ({ active: [...facts().hosts], retired: [...(facts().retiredHosts ?? [])] }),
      write: x => writeHost(x, { ledgerPath: ledger, now, schema }) });
    const retired = facts().retiredHosts?.some(h => h.host === 'spotx') ?? false;
    const after = unreachable();
    const observed = { added: added.result, before, applied: report.applied.map(({ host, kind, result }) => ({ host, kind, result })), retired, after };
    ctx.recorder.event('cloud-state-reconcile', observed);
    const expected = { added: 'applied', before: true, applied: [{ host: 'spotx', kind: 'registry-missing', result: 'applied' }], retired: true, after: false };
    const ok = JSON.stringify(observed) === JSON.stringify(expected);
    resetResourceFactsCache();
    return ok ? { ok: true } : { ok: false, diff: `expected ${JSON.stringify(expected)}, got ${JSON.stringify(observed)}` };
  },
}];
