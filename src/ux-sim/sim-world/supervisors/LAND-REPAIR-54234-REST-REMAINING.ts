import { strict as assert } from 'node:assert';
import { capsulePregateAfterDone, type CapsulePregatePorts, type CapsulePregatePolicy } from '../../../worker/capsule-pregate.js';
import { simWorldScenarios as previous } from './GOAL-FU-MAIN-C0362E9CB9C2AFF371B6-PROOF.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAND-REPAIR-54234-REST-REMAINING',
  title: 'Preserve card evidence repair and exercise synthetic capsule pregate outcomes',
  async run(ctx) {
    const earlier = await previous[0]!.run(ctx);
    if (!earlier.ok) return earlier;
    const policy: CapsulePregatePolicy = { enabled: true, hostEnv: [], skipOnHq: false, args: ['--light'], timeoutMin: 1, readyStatuses: ['PASS'] };
    const head = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    const outcomes: string[] = [];
    let readyCalls = 0;
    for (const receipt of [{ code: 1, stdout: '{"status":"FAIL"}' }, { code: null, stdout: '' }, { code: 0, stdout: '{"status":"PASS"}' }]) {
      const ports: CapsulePregatePorts = {
        isGitCheckout: () => true,
        run: async argv => { assert.equal(argv[2], '54234'); return receipt; },
        ready: async pr => { assert.equal(pr, 54234); readyCalls++; return true; },
      };
      const result = await capsulePregateAfterDone(ctx.universeRoot, head, {
        policy, ports, env: {}, hostname: 'worker-a', hqHost: null,
        prForHead: async sha => { assert.equal(sha, head); return 54234; },
        newWorkHold: false,
      });
      outcomes.push(result.state);
    }
    assert.deepEqual(outcomes, ['draft', 'draft', 'ready']);
    assert.equal(readyCalls, 1);
    ctx.recorder.event('synthetic.pregate', { outcomes, readyCalls });
    return { ok: true };
  },
}];
