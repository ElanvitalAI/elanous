// A broken SSH search response must not be mistaken for a completed empty search.
import assert from 'node:assert/strict';
import { windDownDoors } from '../../../res-graphs/machine-live.js';
import { spotWorld } from '../fleet/guardian-spot-workers.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-BA485038552CEF92FC63-20557-PROOF',
  title: 'Incomplete wind-down search output is not a completed search',
  async run(ctx) {
    const world = spotWorld(ctx.universeRoot, { now: new Date(), placedBatches: () => ({}) });
    try {
      const deps = world.deps();
      let response = 'ONLY\tchanges\nSEARCHED\n';
      deps.readiness = { policyFile: '', ssh: async () => ({ status: 0, stdout: response, stderr: '', startMs: 0, endMs: 0 }) };
      const door = windDownDoors(deps);
      assert.equal(await door.onlyHere('server-1', '2026-12-23T13:00:00Z'), null);
      response = 'unknown\nSEARCHED\n';
      assert.equal(await door.onlyHere('server-1', '2026-12-23T13:00:00Z'), null);
      response = 'ONLY\tchanges\t/home/work\nSEARCHED\n';
      assert.deepEqual(await door.onlyHere('server-1', '2026-12-23T13:00:00Z'), ['/home/work (changes)']);
      response = 'SEARCHED\n';
      assert.deepEqual(await door.onlyHere('server-1', '2026-12-23T13:00:00Z'), []);
      return { ok: true };
    } catch (error) { return simWorldFailure(String(error)); }
    finally { world.restoreEnv(); }
  },
}];
