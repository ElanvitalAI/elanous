import assert from 'node:assert/strict';
import { join } from 'node:path';
import { prlTransportOptions } from '../../../land-graph/win-receipt-runner.js';
import { carrierShare, guest, withSnapshot, type PrlRun } from '../../../land-graph/win-scenario-prlctl-transport.js';
import { exerciseDeployRetry } from '../desktop/prl-transport-deploy-retry.js';
import { fakePrl } from '../desktop/win-scenario-prlctl-transport.js';
import type { SimWorldScenario } from '../types.js';

const transient = { status: 1, stdout: '', stderr: 'PrlJob_GetResult: Invalid argument' };
const target = { host: 'local', vm: 'vm', snapshot: 'base' };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PRL-DEPLOY-LOST-REPLIES',
  title: 'Parallels deploy settles after resume and retries only safe guest operations',
  async run(ctx) {
    // Exercise the desktop deploy, including every third exec failing on the dedicated share.
    ctx.recorder.event('ops.prl-deploy', await exerciseDeployRetry(ctx.universeRoot));
    const { retry, settle, share } = prlTransportOptions();
    assert.equal(settle, 2);
    assert.deepEqual(retry, { tries: 5, baseMs: 500, maxMs: 8000 });

    // Lose every reply until the last allowed attempt. Only the guest copy may repeat.
    const id = '00000000-0000-4000-8000-000000000063';
    const carrier = carrierShare('local', { ...share, home: ctx.universeRoot }, undefined, id);
    const shared = fakePrl({ shareDir: join(ctx.universeRoot, share.hostShare, id) });
    shared.run(['resume', 'vm'], 1);
    const delays: number[] = [];
    let writes = 0;
    try {
      const device = guest((args, ms) => {
        const result = shared.run(args, ms);
        assert.equal(result.status, 0);
        assert.equal(shared.files.get('payload')?.toString(), 'abcdef');
        return shared.execs() < 5 ? { ...transient, stderr: 'PrlJob_GetRetCode: Invalid argument' } : result;
      }, 'vm', 1000, undefined, {
        retry, sleep: ms => delays.push(ms),
        share: { ...carrier, put(name, bytes) { writes++; carrier.put(name, bytes); } },
      });
      device.put('payload', Buffer.from('abcdef'));
      assert.equal(writes, 1);
      assert.equal(shared.execs(), 5);
      assert.deepEqual(delays, [500, 1000, 2000, 4000]);
    } finally {
      carrier.cleanup();
    }

    // Lose the reply AFTER the guest applied each operation, including the first part and combine.
    const fake = fakePrl();
    fake.run(['resume', 'vm'], 1);
    const waits: number[] = [];
    const lost: PrlRun = (args, ms) => {
      const result = fake.run(args, ms);
      assert.equal(result.status, 0);
      return fake.execs() % 2 ? transient : result;
    };
    const g = guest(lost, 'vm', 1000, undefined, { retry, sleep: ms => waits.push(ms) });
    g.put('payload', Buffer.from('abcdef'), 4);
    assert.equal(g.get('payload').toString(), 'abcdef');
    assert.deepEqual(waits, [500, 500, 500, 500]);
    assert.deepEqual([...fake.files.keys()], ['payload.b64.0', 'payload.b64.1', 'payload']);

    // The deployed policy runs out of attempts before reaching its cap. Lower it to exercise clipping.
    const capped: number[] = [];
    const busy = guest(() => transient, 'vm', 1000, undefined, {
      retry: { ...retry, maxMs: 1500 }, sleep: ms => capped.push(ms),
    });
    assert.throws(() => busy.mkdir(), /retries exhausted/);
    assert.deepEqual(capped, [500, 1000, 1500, 1500]);

    for (const [fault, message, delays, execs] of [
      ['timeout', 'guest mkdir timeout', [], 1],
      ['denied', 'guest mkdir', [], 1],
      ['script', 'guest script (prlctl transient, execution outcome unknown; not retried)', [], 2],
      ['exhausted', 'guest mkdir (prlctl transient, retries exhausted)', [500, 1000, 2000, 4000], 5],
    ] as const) {
      const vm = fakePrl();
      const sleeps: number[] = [];
      const run: PrlRun = (args, ms) => {
        const result = vm.run(args, ms);
        if (args[0] !== 'exec') return result;
        // Let the readiness probe succeed, then lose the reply after the script ran.
        if (fault === 'script' && args.at(-1) === 'exit 0') return result;
        if (fault === 'timeout') return { ...transient, status: null, timedOut: true };
        if (fault === 'denied') return { status: 1, stdout: '', stderr: 'Access denied' };
        return transient;
      };
      const out = await withSnapshot(target, run, async () => {
        const device = guest(run, 'vm', 1000, undefined, { retry, sleep: ms => sleeps.push(ms) });
        if (fault === 'script') device.script('probe.ps1');
        else device.mkdir();
      });
      assert.equal(out.error, message);
      assert.deepEqual(sleeps, delays);
      assert.equal(vm.execs(), execs);
      if (fault === 'script') assert.ok(vm.files.has('probe.json'));
      assert.equal(out.restore.ok, true);
      assert.equal(vm.state(), 'suspended');
      ctx.recorder.event('ops.prl-restore', { fault, error: out.error, state: vm.state() });
    }
    return { ok: true };
  },
}];
