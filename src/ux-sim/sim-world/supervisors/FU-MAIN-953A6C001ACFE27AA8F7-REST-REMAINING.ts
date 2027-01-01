import { strict as assert } from 'node:assert';
import { join } from 'node:path';
import { loadTscRadiusPolicy, withTscSlot } from '../../../kit/tsc-radius/live.js';
import type { SlotEntry, SlotPorts } from '../../../kit/tsc-radius/slot-ledger.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-MAIN-953A6C001ACFE27AA8F7-REST-REMAINING',
  title: 'A full ledger bounds each wait override',
  async run(ctx) {
    try {
      const policy = loadTscRadiusPolicy();
      policy.slots.dir = join(ctx.universeRoot, 'slot-sizes');
      for (const [mode, deadline] of [['required', 600_000], ['optional', 30_000], [10, 10_000]] as const) {
        const original: SlotEntry[] = [
          { id: 'e1', pid: 1, kind: 'gate-full', gb: 27, startedAt: 0, owner: 'o1' },
          { id: 'e2', pid: 2, kind: 'land-full', gb: 14, startedAt: 0, owner: 'o2' },
        ];
        let entries = [...original];
        let now = 0;
        let locked = false;
        let ran = 0;
        const logs: string[] = [];
        const ports: SlotPorts = {
          now: () => now, alive: () => true,
          memory: () => ({ totalGb: 64, availableGb: 30 }),
          lock: () => locked ? false : (locked = true),
          unlock: () => { locked = false; },
          read: () => [...entries], write: next => { entries = [...next]; },
          sleep: ms => { now += ms; }, log: line => { logs.push(line); },
        };
        const result = withTscSlot('land-full', 'wait-test', () => { ran++; return 1; }, ports.log, 'tsgo', mode, { policy, ports });
        assert.deepEqual(result, { refused: 'no-free-slot: ledger full: 2 running ≈ 41 GB + land-full 14 GB > 48 GB' });
        assert.equal(now, deadline);
        assert.equal(ran, 0);
        assert.deepEqual(entries, original);
        assert.equal(locked, false);
        assert.match(logs.at(-1) ?? '', /reason=no-free-slot/);
        ctx.recorder.event('slot-wait', { mode, elapsedMs: now, ran, result });
      }
      return { ok: true };
    } catch (error) { return simWorldFailure(String(error)); }
  },
}];
