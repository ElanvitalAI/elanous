import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { writeHost } from '../../../resource-ledger/host-registry.js';
import { resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { runDeviceFanout } from '../../../els/fanout.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-RTCU-FANOUT-ONE-SENTENCE-PROOF',
  title: 'One instruction, two OSes, one unreachable hand and one card',
  async run(ctx) {
    const ledgerPath = resourceLedgerPath(ctx.universeRoot);
    const [local, peer, vm, excluded] = Array.from({ length: 4 }, () => 'sim-' + randomUUID()) as [string, string, string, string];
    for (const host of [local, peer, vm, excluded]) {
      const result = writeHost({ op: 'add', host, health: 'ready', by: 'GUARDIAN', reason: 'desktop proof',
        addTags: [host === excluded ? 'role:test' : 'role:els', host === local ? 'os:macos' : 'os:linux',
          host === vm ? 'cloud:gcp' : 'cloud:local'] }, { ledgerPath });
      assert.equal(result.result, 'applied', result.why);
    }
    const sentence = '열린 탭 수를 알려줘';
    const calls: string[] = [];
    const instructions: string[] = [];
    let active = 0, peak = 0;
    const card = await runDeviceFanout(ctx.universeRoot, 'role:els', sentence, {
      localNames: [local],
      async read(hand, instruction) {
        calls.push(hand.host);
        instructions.push(instruction);
        peak = Math.max(peak, ++active);
        await Promise.resolve();
        active--;
        if (hand.host === peer) throw Error('offline\nsecret');
        return { panes: hand.host === local ? [{ ws: 'w', tab: 'a', title: 'secret' }, { ws: 'w', tab: 'a' }] : [] };
      },
    });
    assert.deepEqual(calls.sort(), [local, peer, vm].sort());
    assert.deepEqual(instructions, [sentence, sentence, sentence]);
    assert.equal(peak, 3);
    assert.equal(card.metric, 'tabs');
    assert.equal(card.receipts.length, 3);
    const rows = new Map(card.receipts.map(row => [row.host, row]));
    assert.equal(rows.get(local)?.count, 1);
    assert.equal(rows.get(vm)?.count, 0);
    assert.equal(rows.get(peer)?.reason, 'unreachable');
    assert.deepEqual(new Set(card.receipts.map(r => r.os)), new Set(['macos', 'linux']));
    assert.deepEqual(new Set(card.receipts.map(r => r.route)), new Set(['local', 'tailnet', 'vm']));
    assert(!JSON.stringify(card).includes('secret'));
    ctx.recorder.event('desktop.fanout-card', { peak, card });
    return { ok: true };
  },
}];
