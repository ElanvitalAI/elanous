import { strict as assert } from 'node:assert';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { nodeCheckpoint, nodePlace, runConductorNode } from '../../../kit/fleet-conductor/graph-nodes.js';
import { loadSpotCheckpointPolicy, spotCheckpointPolicyPath } from '../../../worker/spot-checkpoint.js';
import { LandWorld } from '../../land-graph-world.js';
import { setup } from '../fleet/BODY-WRAP-EVIDENCE-RECOVERED.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-51551-PROOF',
  title: 'Evidence gates placement and a live land tick admits only a clean same-head receipt',
  async run(ctx) {
    try {
      const direct = setup(join(ctx.universeRoot, 'direct'), 'SIM-DIRECT-NONE', { found: null });
      nodePlace(direct.d);
      assert.equal(direct.launched.length, 0);
      await runConductorNode('place', direct.d);
      assert.equal(direct.searched(), 1);
      assert.equal(direct.launched.length, 0);

      const id = 'SIM-CHECKPOINT-NONE';
      const checkpoint = setup(join(ctx.universeRoot, 'checkpoint'), id, { found: null });
      const path = join(checkpoint.dir, 'ledger.json');
      const ledger = JSON.parse(readFileSync(path, 'utf8'));
      ledger.goals[id].why = 'infra_interrupted';
      writeFileSync(path, JSON.stringify(ledger));
      nodeCheckpoint({ ...checkpoint.d, checkpoint: loadSpotCheckpointPolicy(spotCheckpointPolicyPath(join(import.meta.dir, '../../../..'))),
        ports: { ...checkpoint.d.ports, fetchCheckpoints: () => ({ ok: true, refs: [] }) } }, undefined, true);
      assert.ok(checkpoint.events().some(e => e.kind === 'place-tick'));
      assert.equal(checkpoint.launched.length, 0);

      for (const prefix of ['FU-RECOVERY-', 'FU-MAIN-', 'FAIL-STRUCT-']) {
        const recovered = setup(join(ctx.universeRoot, prefix), `${prefix}INC`, { found: { notes: ['Test src/check.test.ts failed: expected 1, received 0'] } });
        if (prefix === 'FU-RECOVERY-') recovered.d.ports.failureFacts = () => new Map([['INC', { status: 'open', line: '', evidence: '{"state":"failed"}' }]]);
        await runConductorNode('place', recovered.d);
        assert.equal(recovered.searched(), 1);
        assert.equal(recovered.launched.length, 1);
      }

      for (const outcome of ['stale-head', 'merge-conflict', 'landed'] as const) {
        const world = new LandWorld(ctx.seed, outcome === 'merge-conflict' ? { landResult: () => ({ rc: 7, text: 'STOP merge rc=1' }) } : {});
        try {
          const pr = world.add({ number: 51551, files: ['src/kit/fleet-conductor/graph-nodes.ts'],
            ...(outcome === 'stale-head' ? { receiptHead: 'f'.repeat(40) } : {}) });
          await world.tick();
          const merged = world.merges.get(pr.number) ?? 0;
          assert.equal(merged ? 'landed' : world.lastClass(pr.number), outcome);
          assert.equal(merged, outcome === 'landed' ? 1 : 0);
          assert.deepEqual(world.violations, []);
          ctx.recorder.event('land.repair.51551', { outcome, head: pr.head, receiptHead: pr.receiptHead, merged, mode: 'live' });
        } finally { world.dispose(); }
      }
      return { ok: true };
    } catch (error) {
      return { ok: false, reason: 'repair 51551 proof failed', diff: error instanceof Error ? error.message : String(error) };
    }
  },
}];
