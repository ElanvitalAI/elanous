// Partial evidence: the real Nexus memory publisher and live Guardian patrol share a test universe.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { writeNexusMemoryFact } from '../../../nexus/memory-fact.js';
import { setTestStateRoot } from '../../../nexus/paths.js';
import { runResPatrolWith, type PatrolRunDeps } from '../../../res-policy/patrol-run.js';
import type { PatrolSnapshot } from '../../../res-policy/patrol.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'NEXUS-RSS-GROWTH', title: 'Nexus memory facts reach Guardian patrol',
  async run(ctx) {
    const root = ctx.universeRoot;
    setTestStateRoot(root);
    try {
      writeNexusMemoryFact(join(root, 'nexus'), new Date(Date.now() - 60_000).toISOString());
      let seen: PatrolSnapshot | undefined;
      const deps: PatrolRunDeps = {
        now: () => new Date(), config: () => ({ mode: 'live' }), ledger: () => [], processTable: () => [],
        localHost: () => 'synthetic', inflightDir: () => join(root, 'inflight'), alive: pid => pid === process.pid,
        cloud: async () => [], credentials: async () => [], statePath: () => join(root, 'patrol.json'),
        applyReap: async () => ({ ok: true, detail: 'none' }), runVmCommand: () => ({ status: 0, output: '' }),
        recordDecision: () => {}, postCard: () => {}, simulationObserver: (_now, snapshot) => { seen = snapshot; },
      };
      const result = await runResPatrolWith(deps);
      assert.equal(result.mode, 'live');
      assert.equal(seen?.nexusMemory?.pid, process.pid);
      assert.ok((seen?.nexusMemory?.rssBytes ?? 0) > 0);
      assert.ok((seen?.nexusMemory?.heapUsedBytes ?? 0) > 0);
      ctx.recorder.event('nexus-memory-read', { rss: true, heap: true });
      return { ok: true };
    } finally { setTestStateRoot(null); }
  },
}];
