import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { resetResourceFactsCache, resourceFacts } from '../../../kit/resource-facts/facts.js';
import { liveLaneHosts, withTickReads } from '../../../kit/stage-slots/live.js';
import { simWorldScenarios as deskScenarios } from '../land/desk-names-the-full-server-rest-c1.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-64836-PROOF',
  title: 'Isolated desk hosts coexist with normal host defaults',
  async run(ctx) {
    const desk = await deskScenarios[0]!.run(ctx);
    if (!desk.ok) return desk;
    const root = join(ctx.universeRoot, 'facts-proof');
    mkdirSync(root, { recursive: true });
    const ledger = join(root, 'world.jsonl');
    const policy = join(root, 'policy.json');
    writeFileSync(ledger, '');
    writeFileSync(policy, JSON.stringify({ hosts: { 'server-a': { roles: ['gate'] } } }));
    const keys = ['ELANOUS_STATE_DIR', 'RESOURCE_FACTS_LEDGER', 'RESOURCE_FACTS_POLICY', 'RESOURCE_FACTS_CLOSED_WORLD'];
    const saved = Object.fromEntries(keys.map(key => [key, process.env[key]]));
    try {
      process.env.ELANOUS_STATE_DIR = root;
      process.env.RESOURCE_FACTS_LEDGER = ledger;
      process.env.RESOURCE_FACTS_POLICY = policy;
      resetResourceFactsCache();
      const names = () => liveLaneHosts('pregate').map(host => host.host).sort();
      const observed = withTickReads(() => {
        delete process.env.RESOURCE_FACTS_CLOSED_WORLD;
        const open = names();
        process.env.RESOURCE_FACTS_CLOSED_WORLD = '1';
        const closed = names();
        const closedAgain = names();
        delete process.env.RESOURCE_FACTS_CLOSED_WORLD;
        const openAgain = names();
        return { open, closed, closedAgain, openAgain };
      });
      if (!observed.value.open.includes('minim5') || !observed.value.open.includes('server-a') ||
          JSON.stringify(observed.value.closed) !== JSON.stringify(['server-a']) ||
          JSON.stringify(observed.value.closedAgain) !== JSON.stringify(['server-a']) ||
          JSON.stringify(observed.value.openAgain) !== JSON.stringify(observed.value.open)) {
        return simWorldFailure(`open and closed lane hosts differ from their worlds: ${JSON.stringify(observed.value)}`);
      }
      const missing = resourceFacts({ ledgerPath: join(root, 'missing.jsonl'), policyFile: policy, closedWorld: true, allowFallback: false, fresh: true });
      if (!missing.warnings.some(warning => warning.startsWith('world ledger missing'))) return simWorldFailure(`missing ledger warning lost: ${JSON.stringify(missing.warnings)}`);
      ctx.recorder.event('closed-world-cache', observed);
      return { ok: true };
    } finally {
      for (const key of keys) { if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key]; }
      resetResourceFactsCache();
    }
  },
}];
