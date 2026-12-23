// TSC-SLOT-COUNTS-REAL-MEMORY: real policy and reservation door, fake host probe.
import { strict as assert } from 'node:assert';
import { join } from 'node:path';
import { createTscSlotReserve, loadLandChecksPolicy, slotVerdict } from '../../../land-graph/land-checks-remote.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TSC-SLOT-COUNTS-REAL-MEMORY', title: 'Landing checks reserve measured memory',
  async run(ctx) {
    try {
      const slots = loadLandChecksPolicy(undefined, { stateRoot: join(ctx.universeRoot, 'state') }).slots!;
      assert.equal(slots.memGb.tsc, 21);
      const probe = async () => ({ status: 0, stdout: '67108864\n67108864\n0\n0\n' });
      const door = createTscSlotReserve({ slots, probe });
      const [a, b] = await Promise.all([door.acquire(['host'], { timeoutMs: 100 }), door.acquire(['host'], { timeoutMs: 100 })]);
      assert.equal(a.ok, true); assert.equal(b.ok, true);
      if (!a.ok || !b.ok) throw new Error('two checks should fit');
      a.confirmStarted(); b.confirmStarted();
      const third = await door.acquire(['host'], { timeoutMs: 30 });
      assert.deepEqual(third, { ok: false, reason: 'timeout' });
      assert.equal(64 - 2 * 21 >= 16, true);
      a.release(); a.release(); b.release();
      assert.equal(door.inFlight('host'), 0);
      assert.equal(slotVerdict('tsc', 'broken', slots).ok, false);
      const failed = createTscSlotReserve({ slots, probe: async () => ({ status: 255, stdout: '' }) });
      assert.deepEqual(await failed.acquire(['host']), { ok: false, reason: 'unmeasured' });
      let running = 0;
      const kb = (gb: number) => gb * 1048576;
      const seqDoor = createTscSlotReserve({
        slots,
        probe: async () => ({ status: 0, stdout: `${kb(64)}\n${kb(64 - running * 21)}\n${running}\n0\n` }),
      });
      const first = await seqDoor.acquire(['host'], { timeoutMs: 100 });
      assert.equal(first.ok, true);
      if (!first.ok) throw new Error('first check should fit');
      first.confirmStarted();
      running = 1;
      const second = await seqDoor.acquire(['host'], { timeoutMs: 100 });
      assert.equal(second.ok, true, 'second check should fit after first is confirmed and probe reports tscN=1');
      if (!second.ok) throw new Error('second check should fit');
      second.confirmStarted();
      running = 2;
      const seqThird = await seqDoor.acquire(['host'], { timeoutMs: 30 });
      assert.deepEqual(seqThird, { ok: false, reason: 'timeout' });
      first.release();
      second.release();
      assert.equal(seqDoor.inFlight('host'), 0);
      ctx.recorder.event('measured-admission', { admitted: 2, third: third.reason });
      return { ok: true };
    } catch (e) { return simWorldFailure(String(e)); }
  },
}];
