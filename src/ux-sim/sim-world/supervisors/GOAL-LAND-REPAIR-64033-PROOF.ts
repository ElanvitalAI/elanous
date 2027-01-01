import assert from 'node:assert/strict';
import { guest, withSnapshot, type PrlRun } from '../../../land-graph/win-scenario-prlctl-transport.js';
import { fakePrl } from '../desktop/win-scenario-prlctl-transport.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-64033-PROOF',
  title: 'Guest file transport preserves empty files and refuses corrupt reads',
  async run(ctx) {
    const fake = fakePrl();
    const target = { host: 'local', vm: 'sim-vm', snapshot: '{sim-snap}' };
    const outcome = await withSnapshot(target, fake.run, async () => {
      const g = guest(fake.run, target.vm, 1000);
      g.put('empty.bin', Buffer.alloc(0));
      assert.deepEqual(g.get('empty.bin'), Buffer.alloc(0));
      assert.ok(!fake.calls.some(call => call.at(-1)?.includes('Get-Content -Raw')));
      g.put('data.bin', Buffer.from('hello'), 4);
      assert.equal(g.get('data.bin').toString(), 'hello');
      for (const stdout of ['broken!', 'unknown', 'YQ', 'YR==']) {
        const corrupt: PrlRun = (args, ms) => (args.at(-1) ?? '').includes('ToBase64String')
          ? { status: 0, stdout } : fake.run(args, ms);
        assert.throws(() => guest(corrupt, target.vm, 1000).get('data.bin'), /guest get: invalid base64/);
      }
      for (const response of [{ status: 1, stdout: '' }, { status: null, stdout: '', timedOut: true }]) {
        const failed: PrlRun = (args, ms) => (args.at(-1) ?? '').includes('ToBase64String') ? response : fake.run(args, ms);
        assert.throws(() => guest(failed, target.vm, 1000).get('data.bin'), /guest get/);
      }
      assert.throws(() => g.put('bad.bin', Buffer.from('x'), 0), /guest chunk size/);
    });
    assert.ok(!('error' in outcome), 'error' in outcome ? outcome.error : undefined);
    assert.equal(outcome.restore.ok, true);
    assert.equal(fake.state(), 'suspended');
    ctx.recorder.event('guest-file-repair', { empty: true, corruptRejected: true, restored: true });
    return { ok: true };
  },
}];
