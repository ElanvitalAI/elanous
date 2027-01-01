// Drive the shipped reconcile entry point with a real, isolated host ledger and a synthetic cloud response.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadHostTagSchema } from '../../../kit/resource-facts/host-tags.js';
import { resetResourceFactsCache, resourceFacts } from '../../../kit/resource-facts/facts.js';
import { reconcileClouds, writeHost, type HostWrite } from '../../../resource-ledger/host-registry.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'NEW-HOST-IS-NOT-MISSING',
  title: 'Only hosts present when the cloud census starts can be marked missing',
  async run(ctx) {
    const ledger = join(ctx.universeRoot, 'new-host-events.jsonl');
    const policy = join(ctx.universeRoot, 'new-host-policy.json');
    const now = new Date('2026-12-11T01:00:00Z');
    const schema = loadHostTagSchema();
    writeFileSync(ledger, '');
    writeFileSync(policy, JSON.stringify({ hosts: {} }));
    const write = (w: HostWrite) => writeHost(w, { ledgerPath: ledger, now, schema });
    const add = (host: string) => write({ op: 'add', host, addTags: ['cloud:aws'], by: 'GUARDIAN', reason: 'simulation' });
    add('aws-old');
    const facts = () => {
      resetResourceFactsCache();
      const f = resourceFacts({ ledgerPath: ledger, policyFile: policy, now });
      return { active: f.hosts.filter(h => ['aws-old', 'aws-new'].includes(h.host)), retired: (f.retiredHosts ?? []).filter(h => ['aws-old', 'aws-new'].includes(h.host)) };
    };
    const census = { instances: [], measured: ['aws'], unavailable: [] };
    try {
      const during = await reconcileClouds({ schema, facts, write, now, apply: true, recentlyProposed: () => false, census: async () => {
        add('aws-new');
        return census;
      } });
      const afterFirst = facts();
      const later = await reconcileClouds({ schema, facts, write, now, apply: true, recentlyProposed: () => false, census: async () => census });
      const afterSecond = facts();
      const observed = {
        during: during.drift.map(d => `${d.kind}:${d.host}`),
        activeAfterFirst: afterFirst.active.map(h => h.host).sort(),
        retiredAfterFirst: afterFirst.retired.map(h => h.host).sort(),
        later: later.drift.map(d => `${d.kind}:${d.host}`),
        activeAfterSecond: afterSecond.active.map(h => h.host).sort(),
        retiredAfterSecond: afterSecond.retired.map(h => h.host).sort(),
      };
      const expected = {
        during: ['registry-missing:aws-old'],
        activeAfterFirst: ['aws-new'],
        retiredAfterFirst: ['aws-old'],
        later: ['registry-missing:aws-new'],
        activeAfterSecond: [],
        retiredAfterSecond: ['aws-new', 'aws-old'],
      };
      ctx.recorder.event('new-host-is-not-missing', observed);
      return JSON.stringify(observed) === JSON.stringify(expected)
        ? { ok: true }
        : { ok: false, diff: `expected ${JSON.stringify(expected)}, got ${JSON.stringify(observed)}` };
    } finally {
      resetResourceFactsCache();
    }
  },
}];
