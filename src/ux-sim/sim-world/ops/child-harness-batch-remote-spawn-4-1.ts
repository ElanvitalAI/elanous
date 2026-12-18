import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { simWorldScenarios as fleet } from '../fleet/child-harness-batch-remote-spawn.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

// origin/main de8a1a123921 already meets the remote-spawn requirements.
// rg -n 'export const simWorldScenarios|id: .CHILD-HARNESS-BATCH-REMOTE-SPAWN-4.|async run\(ctx\)|fleet.remote-batch-cases' src/ux-sim/sim-world/fleet/child-harness-batch-remote-spawn.ts
// 76: simWorldScenarios · 247: -4 · 249: run(ctx) · 269: fleet.remote-batch-cases
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CHILD-HARNESS-BATCH-REMOTE-SPAWN-4-1',
  title: 'Verify the fleet remote spawn owner and placed SSH execution',
  async run(ctx) {
    const owner = fleet.find(scene => scene.id === 'CHILD-HARNESS-BATCH-REMOTE-SPAWN-4');
    if (!owner) return simWorldFailure('Missing fleet scenario CHILD-HARNESS-BATCH-REMOTE-SPAWN-4');

    // The owner checks literal SSH call order, PR, fallback, lease delay and byte-exact spill.
    const outcome = await owner.run(ctx);
    if (!outcome.ok) return outcome;
    const root = join(ctx.universeRoot, 'fleet-result-artifacts');
    const spills = readdirSync(root).filter(name => name.startsWith('result-'));
    if (spills.length !== 1) return simWorldFailure(`Expected one spilled receipt, got ${spills.length}`);
    const receipt = JSON.parse(readFileSync(join(root, spills[0]!, 'receipt.json'), 'utf8'));
    const tail = receipt.envelopes[0].summary.split('\n').at(-1);
    if (tail !== 'CHILD_RESULT CELL-4 pr=41 head=abcdef012345') {
      return simWorldFailure('The stored remote result did not match CELL-4 PR 41');
    }
    ctx.recorder.event('ops.remote-spawn-owner', {
      file: 'src/ux-sim/sim-world/fleet/child-harness-batch-remote-spawn.ts',
      symbol: 'simWorldScenarios', scenario: owner.id, handler: 'run', tail,
    });
    return { ok: true };
  },
}];
