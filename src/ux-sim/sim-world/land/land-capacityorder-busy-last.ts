import { join } from 'node:path';
import { recordWorldEvents } from '../../../resource-ledger/resource-ledger.js';
import { resetResourceFactsCache } from '../../../kit/resource-facts/facts.js';
import { landTscHostsByCapacity } from '../../../cli/land-graph-cli.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAND-CAPACITYORDER-BUSY-LAST',
  title: 'Land tsc capacity keeps busy hosts last and excludes RAM-short hosts',
  async run(ctx) {
    const previous = process.env.RESOURCE_FACTS_LEDGER;
    const previousPolicy = process.env.RESOURCE_FACTS_POLICY;
    process.env.RESOURCE_FACTS_LEDGER = join(ctx.universeRoot, 'events.jsonl');
    process.env.RESOURCE_FACTS_POLICY = join(ctx.universeRoot, 'absent-policy.json');
    try {
      const at = new Date().toISOString();
      const rows = [
        ['msb1', 32, 29, 100, 'healthy'],
        ['minim5', 32, 2, 40, 'healthy'],
        ['mbp', 16, 14, 4, 'healthy'],
        ['minih', 16, 1, 4, 'healthy'],
      ] as const;
      for (const [host, ncpu, load1, memAvailGb, health] of rows) {
        recordWorldEvents([{ event: 'world-actor', at, by: 'loop:guardian', actor: {
          id: `host:${host}`, kind: 'host', mode: 'owner', registered: true, host, owner: 'RES',
          meta: { ncpu, load1, memAvailGb, health, factsAt: at },
        } }], process.env.RESOURCE_FACTS_LEDGER);
      }
      resetResourceFactsCache();
      const got = landTscHostsByCapacity({ retryHosts: ['msb1', 'minim5', 'mbp', 'minih'] }, { LAND_RATCHET_HOST: 'msb1' });
      const want = ['minim5', 'msb1'];
      const pass = JSON.stringify(got) === JSON.stringify(want);
      ctx.recorder.event('done-when', { got, want, pass });
      for (const host of ['msb1', 'minim5']) {
        recordWorldEvents([{ event: 'world-actor', at, by: 'loop:guardian', actor: {
          id: `host:${host}`, kind: 'host', mode: 'owner', registered: true, host, owner: 'RES',
          meta: { ncpu: 32, load1: 29, memAvailGb: 4, health: 'healthy', factsAt: at },
        } }], process.env.RESOURCE_FACTS_LEDGER);
      }
      resetResourceFactsCache();
      const allShort = landTscHostsByCapacity({ retryHosts: ['msb1', 'minim5', 'mbp', 'minih'] }, { LAND_RATCHET_HOST: 'msb1' });
      const emptyPass = JSON.stringify(allShort) === '[]';
      ctx.recorder.event('done-when', { got: allShort, want: [], pass: emptyPass });
      return pass && emptyPass ? { ok: true } : { ok: false, diff: `expected ${JSON.stringify(want)} then [], got ${JSON.stringify(got)} then ${JSON.stringify(allShort)}` };
    } finally {
      if (previous === undefined) delete process.env.RESOURCE_FACTS_LEDGER; else process.env.RESOURCE_FACTS_LEDGER = previous;
      if (previousPolicy === undefined) delete process.env.RESOURCE_FACTS_POLICY; else process.env.RESOURCE_FACTS_POLICY = previousPolicy;
      resetResourceFactsCache();
    }
  },
}];
