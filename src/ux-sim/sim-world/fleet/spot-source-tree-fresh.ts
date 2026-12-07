// SPOT-SOURCE-TREE-FRESH — admission and shard selection over the real onboarding door and selector.
import { join } from 'node:path';
import { hostsByTag } from '../../../kit/resource-facts/route.js';
import type { HostFact, ResourceFacts } from '../../../kit/resource-facts/types.js';
import type { SimWorldScenario } from '../types.js';
import { spotWorld } from './guardian-spot-workers.js';

function candidates(host: string, health: string | undefined): string[] {
  const row: HostFact = { host, roles: ['gate'], paid: true, paidApproved: true, hq: false, health: 'healthy',
    priority: 40, ncpu: 8, note: null, source: 'ledger', state: 'active', registryHealth: health, tags: ['role:test-shard'] };
  return hostsByTag('role:test-shard', { facts: { hosts: [row] } as unknown as ResourceFacts });
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SPOT-SOURCE-TREE-FRESH',
  title: 'Spot source readiness before shard placement',
  async run(ctx) {
    const observed: string[][] = [];
    for (const fail of [false, true]) {
      const w = spotWorld(join(ctx.universeRoot, fail ? 'failure' : 'success'), {
        sourceFails: fail,
        onSource: (host, health) => observed.push(candidates(host, health)),
      });
      try {
        w.setPressure(true);
        await w.walk('guardian-spot-workers');
        const host = 'spot-aws-sim-1';
        const selected = candidates(host, w.health[host]);
        const expected = fail ? [] : [host];
        const passed = JSON.stringify(selected) === JSON.stringify(expected)
          && w.calls.includes(`source-tree-1:${host}`)
          && w.calls.includes(`source-tree-2:${host}`)
          && (fail || w.calls.includes(`source-tree-3:${host}`));
        ctx.recorder.event('source-tree.admission', { fail, selected, calls: w.calls });
        if (!passed) return { ok: false, diff: `unexpected admission: ${JSON.stringify({ fail, selected, calls: w.calls })}` };
      } finally { w.restoreEnv(); }
    }
    return observed.length === 2 && observed.every(a => a.length === 0)
      ? { ok: true } : { ok: false, diff: `onboarding selected: ${JSON.stringify(observed)}` };
  },
}];
