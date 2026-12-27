// SPOT-X86-IMAGE-TREE — adopt a clean image tree, refuse a dirty tree, then admit one x86 spot.
import { join } from 'node:path';
import { hostsByTag } from '../../../kit/resource-facts/route.js';
import type { HostFact, ResourceFacts } from '../../../kit/resource-facts/types.js';
import type { SimWorldScenario } from '../types.js';
import { spotWorld } from '../fleet/guardian-spot-workers.js';

function x86Candidates(host: string, health: string | undefined): string[] {
  const row: HostFact = {
    host,
    roles: ['gate'],
    paid: true,
    paidApproved: true,
    hq: false,
    health: 'healthy',
    priority: 40,
    ncpu: 8,
    note: null,
    source: 'ledger',
    state: 'active',
    registryHealth: health,
    tags: ['role:test-shard', 'arch:x86_64'],
  };
  return hostsByTag('arch:x86_64', { facts: { hosts: [row] } as unknown as ResourceFacts });
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SPOT-X86-IMAGE-TREE',
  title: 'Adopt a clean x86 image tree and refuse a dirty tree',
  async run(ctx) {
    const host = 'spot-aws-sim-1';
    const observed: Array<{ fail: boolean; selected: string[]; calls: string[] }> = [];

    for (const fail of [false, true]) {
      const world = spotWorld(join(ctx.universeRoot, fail ? 'dirty-image-tree' : 'clean-image-tree'), {
        sourceFails: fail,
      });
      try {
        world.setPressure(true);
        await world.walk('guardian-spot-workers');
        const selected = x86Candidates(host, world.health[host]);
        const expected = fail ? [] : [host];
        const sourcePrepared = world.calls.includes(`source-tree-3:${host}`);
        const refusedBeforePrepare = !sourcePrepared;
        const passed = JSON.stringify(selected) === JSON.stringify(expected)
          && world.calls.includes(`source-tree-1:${host}`)
          && world.calls.includes(`source-tree-2:${host}`)
          && (fail ? refusedBeforePrepare : sourcePrepared);
        observed.push({ fail, selected, calls: [...world.calls] });
        ctx.recorder.event('spot-image-tree.admission', { fail, selected, calls: world.calls });
        if (!passed) {
          return { ok: false, diff: `unexpected image-tree admission: ${JSON.stringify(observed.at(-1))}` };
        }
      } finally {
        world.restoreEnv();
      }
    }

    return observed[0]?.selected[0] === host && observed[1]?.selected.length === 0
      ? { ok: true }
      : { ok: false, diff: `x86 image-tree result mismatch: ${JSON.stringify(observed)}` };
  },
}];
