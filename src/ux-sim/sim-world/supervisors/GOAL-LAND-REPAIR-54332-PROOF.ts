import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { tickLand, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { resolveDupScenes } from '../pack-dup-resolve.js';
import { loadSimWorldPack, runSimWorlds, SIM_WORLD_PACK_ROOT } from '../kernel.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-54332-PROOF',
  title: 'Cassette scene registration and same-head landing admission',
  async run(ctx) {
    const graphPack = loadSimWorldPack('graph', SIM_WORLD_PACK_ROOT);
    assert.ok(graphPack.scenarios.some(row => row.id === 'GOAL-WEAVE-PLAY-LLM-CASSETTE-PROOF' && row.module === 'src/ux-sim/sim-world/graph/build-sim-device.ts'));
    assert.deepEqual(resolveDupScenes(SIM_WORLD_PACK_ROOT, new Set([resolve(SIM_WORLD_PACK_ROOT, 'packs/graph/build-sim-device.yaml')])), []);
    const graph = await runSimWorlds({ worldId: 'graph', only: 'GOAL-WEAVE-PLAY-LLM-CASSETTE-PROOF', engine: 'graph', seed: ctx.seed,
      stateRoot: join(ctx.universeRoot, 'cassette'), runId: 'cassette', expectBaseFile: null, isolate: 'inline' });
    assert.equal(graph.ok, true, JSON.stringify(graph.scenarios));
    assert.equal(graph.scenarios[0]?.verdict, 'pass');
    const head = 'a'.repeat(40); // Fixture identity for receipt matching.
    const pr: PrInfo = { number: 54332, head, base: 'main', draft: false, state: 'OPEN', title: 'cassette repair', author: 'fixture', files: ['src/nexus/api/weave-play-api.ts'] };
    const green: Receipt = { head, dir: ctx.universeRoot, rawDir: ctx.universeRoot, host: 'fixture', focused: ['cassette'], focusedExit: 0 };
    const cases: Array<{ name: string; receipt: Receipt | null; older: string | null; action: string; cls: string | undefined }> = [
      { name: 'green', receipt: green, older: null, action: 'land', cls: undefined },
      { name: 'conflict', receipt: { ...green, red: { failed: [{ name: 'merge-main', exit: 1 }] } }, older: null, action: 'refuse', cls: 'merge-conflict' },
      { name: 'ratchet', receipt: { ...green, red: { failed: [{ name: 'rules-and-ratchets', exit: 1 }] } }, older: null, action: 'refuse', cls: 'pregate-red' },
      { name: 'stale', receipt: null, older: 'b'.repeat(40), action: 'refuse', cls: 'stale-head' },
      { name: 'missing', receipt: null, older: null, action: 'wait', cls: 'no-receipt' },
    ];
    for (const row of cases) {
      const reads: Array<[number, string]> = [];
      const deps: LandDeps = { stateRoot: join(ctx.universeRoot, row.name), now: () => new Date('2026-12-27T00:00:00Z'), mode: 'live', dry: true, slots: 1,
        listPrs: async () => [pr], prNow: async () => pr,
        receipt: (number, wanted) => { reads.push([number, wanted]); return number === 54332 && wanted === head ? row.receipt : null; },
        olderReceiptHead: () => row.older, focused: () => ({ pass: 1, fail: 0 }), security: () => [],
        land: async () => { throw new Error('Dry simulation must not land a PR'); }, post: () => {}, record: () => {} };
      const result = await tickLand(deps);
      assert.equal(result.error, undefined);
      assert.ok(reads.some(([number, wanted]) => number === 54332 && wanted === head));
      const decision = result.decisions.find(item => item.pr === 54332);
      assert.equal(decision?.action, row.action, row.name);
      assert.equal(decision?.cls, row.cls, row.name);
    }
    return { ok: true };
  },
}];
