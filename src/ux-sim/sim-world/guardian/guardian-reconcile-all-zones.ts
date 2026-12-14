// GUARDIAN-RECONCILE-ALL-ZONES — reconcile real registry writes against an isolated cloud census.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadHostTagSchema } from '../../../kit/resource-facts/host-tags.js';
import { resetResourceFactsCache, resourceFacts } from '../../../kit/resource-facts/facts.js';
import { reconcileClouds, writeHost, type HostWrite } from '../../../resource-ledger/host-registry.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GUARDIAN-RECONCILE-ALL-ZONES',
  title: 'Guardian preserves stopped GCP warm standbys',
  async run(ctx) {
    const ledger = join(ctx.universeRoot, 'hosts.jsonl');
    const policy = join(ctx.universeRoot, 'hosts-policy.json');
    let now = new Date('2026-12-05T07:00:00Z');
    const schema = loadHostTagSchema();
    writeFileSync(ledger, '');
    writeFileSync(policy, JSON.stringify({ hosts: {} }));
    const write = (w: HostWrite) => writeHost(w, { ledgerPath: ledger, now, schema });
    const facts = () => { resetResourceFactsCache(); const f = resourceFacts({ ledgerPath: ledger, policyFile: policy, now }); return { active: [...f.hosts], retired: [...(f.retiredHosts ?? [])] }; };
    const names = ['warm-a', 'warm-b', 'warm-c'];
    const added = names.map(host => write({ op: 'add', host, kind: 'vm', addTags: ['cloud:gcp'], by: 'GUARDIAN', reason: 'simulation' }).result);
    const instances = [
      { provider: 'gcp', id: 'g1', name: 'warm-a', state: 'TERMINATED' },
      { provider: 'gcp', id: 'g2', name: 'warm-b', state: 'TERMINATED' },
      { provider: 'gcp', id: 'g3', name: 'warm-c', state: 'terminated' },
    ];
    const writes: string[] = [];
    const trackedWrite = (w: HostWrite) => { writes.push(`${w.op}:${w.host}`); return write(w); };
    const deps = { schema, now, apply: true, facts, write: trackedWrite };
    const warm = await reconcileClouds({ ...deps, census: async () => ({ instances, measured: ['aws', 'gcp'], unavailable: [] }) });
    const warmFacts = facts();
    const warmObserved = { added, drift: warm.drift.map(d => `${d.kind}:${d.host}`), writes: [...writes], active: warmFacts.active.map(h => h.host).filter(h => names.includes(h)).sort(), retired: warmFacts.retired.map(h => h.host).filter(h => names.includes(h)) };
    write({ op: 'add', host: 'aws-gone', kind: 'vm', addTags: ['cloud:aws'], by: 'GUARDIAN', reason: 'simulation' });
    now = new Date('2026-12-05T07:01:00Z');
    const aws = await reconcileClouds({ ...deps, now, census: async () => ({ instances: [...instances, { provider: 'aws', id: 'i1', name: 'aws-gone', state: 'terminated' }], measured: ['aws', 'gcp'], unavailable: [] }) });
    const after = facts();
    const observed = { warm: warmObserved, awsDrift: aws.drift.map(d => `${d.kind}:${d.host}`), writes, activeWarm: after.active.map(h => h.host).filter(h => names.includes(h)).sort(), retired: after.retired.map(h => h.host).filter(h => h === 'aws-gone' || names.includes(h)).sort() };
    const expected = { warm: { added: ['applied', 'applied', 'applied'], drift: [], writes: [], active: ['warm-a', 'warm-b', 'warm-c'], retired: [] }, awsDrift: ['registry-missing:aws-gone'], writes: ['retire:aws-gone'], activeWarm: ['warm-a', 'warm-b', 'warm-c'], retired: ['aws-gone'] };
    ctx.recorder.event('guardian-reconcile', observed);
    resetResourceFactsCache();
    return JSON.stringify(observed) === JSON.stringify(expected) ? { ok: true } : { ok: false, diff: `expected ${JSON.stringify(expected)}, got ${JSON.stringify(observed)}` };
  },
}];
