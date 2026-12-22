import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { DeviceFanoutError, runDeviceFanout } from '../../../els/fanout.js';
import { writeHost } from '../../../resource-ledger/host-registry.js';
import { resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-RTCU-DEVICE-PICK-FROM-LEDGER-PROOF',
  title: 'Move the ELS role between devices while keeping the OS and health selector fixed',
  async run(ctx) {
    const ledgerPath = resourceLedgerPath(ctx.universeRoot);
    const device = () => `sim-${randomUUID()}`;
    const first = device(), second = device(), offline = device();
    function change(event: Omit<Parameters<typeof writeHost>[0], 'by' | 'reason'>) {
      const result = writeHost({ ...event, by: 'GUARDIAN', reason: 'Synthetic device selection' }, { ledgerPath });
      assert.equal(result.result, 'applied', result.why);
    }
    change({ op: 'add', host: first, health: 'ready', addTags: ['os:windows', 'role:els'] });
    change({ op: 'add', host: second, health: 'ready', addTags: ['os:windows'] });
    change({ op: 'add', host: offline, health: 'down', addTags: ['os:windows', 'role:els'] });
    change({ op: 'add', host: device(), health: 'ready', addTags: ['os:macos', 'role:els'] });

    const calls: string[] = [];
    const localNames = [device()];
    const pick = (health: string) => runDeviceFanout(ctx.universeRoot,
      `os:windows health:${health} role:els`, 'count panes', {
        localNames,
        read: async hand => { calls.push(hand.host); return { panes: [] }; },
      });
    try {
      const before = await pick('ready');
      assert.deepEqual(before.receipts.map(row => row.host), [first]);
      change({ op: 'tag', host: first, removeTags: ['role:els'] });
      change({ op: 'tag', host: second, addTags: ['role:els'] });
      const after = await pick('ready');
      assert.deepEqual(after.receipts.map(row => row.host), [second]);

      const down = await pick('down');
      assert.deepEqual(down.receipts.map(row => row.host), [offline]);
      assert.equal(down.status, 'failed');
      await assert.rejects(pick('invalid'), /Expected world ledger tags/);
      assert.deepEqual(calls, [first, second]);
      ctx.recorder.event('device-selection', { calls, unavailable: offline });
    } catch (error) {
      if (!(error instanceof DeviceFanoutError || error instanceof assert.AssertionError)) throw error;
      return { ok: false, reason: 'Device selection failed', diff: error.message };
    }
    return { ok: true };
  },
}];
