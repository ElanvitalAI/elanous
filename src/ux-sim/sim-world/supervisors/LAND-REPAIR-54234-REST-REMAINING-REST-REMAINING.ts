import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import { sceneChildTestCommand, sceneChildTestEnv } from '../../simkit/scene-child-test.js';
import { capsulePregateAfterDone, type CapsulePregatePolicy } from '../../../worker/capsule-pregate.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAND-REPAIR-54234-REST-REMAINING-REST-REMAINING',
  title: 'Preserve ledger repair and distinguish synthetic pregate results',
  async run(ctx) {
    const [command, ...args] = sceneChildTestCommand(['src/task-agent/card-evidence-repeat.test.ts']);
    const test = spawnSync(command!, args, { encoding: 'utf8', timeout: 120_000, env: { ...sceneChildTestEnv(), NODE_ENV: process.env.NODE_ENV, TMPDIR: ctx.universeRoot } });
    if (test.status !== 0 || !/\b1 pass\b/.test(`${test.stdout}\n${test.stderr}`)) return simWorldFailure('ledger proof failed', `${test.stderr}`.slice(-3000));
    const policy: CapsulePregatePolicy = { enabled: true, hostEnv: [], skipOnHq: false, args: ['--light'], timeoutMin: 1, readyStatuses: ['PASS'] };
    const head = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    const outcomes: string[] = [];
    let readyCalls = 0;
    for (const receipt of [{ code: 1, stdout: '{"status":"FAIL"}' }, { code: null, stdout: '' }, { code: 0, stdout: '{"status":"PASS"}' }]) {
      const result = await capsulePregateAfterDone(ctx.universeRoot, head, {
        policy, env: {}, hostname: 'worker-a', hqHost: null, newWorkHold: false,
        prForHead: async sha => { assert.equal(sha, head); return 54234; },
        ports: { isGitCheckout: () => true, run: async argv => { assert.equal(argv[2], '54234'); return receipt; }, ready: async pr => { assert.equal(pr, 54234); readyCalls++; return true; } },
      });
      outcomes.push(result.state);
    }
    assert.deepEqual(outcomes, ['draft', 'draft', 'ready']);
    assert.equal(readyCalls, 1);
    ctx.recorder.event('synthetic.pregate', { outcomes, readyCalls, liveReceipt: false });
    return { ok: true };
  },
}];
