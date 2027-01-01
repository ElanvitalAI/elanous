import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { hostPattern, newHostLiterals } from '../../../../scripts/ratchets/host-literals-new.js';
import { DEFAULT_HOSTS } from '../../../kit/resource-facts/defaults.js';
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
      // Scan the full fanout entry and selector implementation, not only this change's diff.
      // Vocabulary is the checked-in registry plus standard host-name shapes; live coverage
      // requires the separate server proof, not access to an operator ledger in this scene.
      const root = resolve(import.meta.dir, '../../../..');
      const files = ['src/els/fanout.ts', 'src/els/fanout-cli.ts'];
      const sourceAsDiff = files.map(file => {
        const lines = readFileSync(join(root, file), 'utf8').split('\n');
        return `+++ b/${file}\n@@ -0,0 +1,${lines.length} @@\n${lines.map(line => `+${line}`).join('\n')}`;
      }).join('\n');
      const literals = newHostLiterals(sourceAsDiff, hostPattern(DEFAULT_HOSTS.map(row => row.host.toLowerCase())));
      assert.deepEqual(literals, [], 'expected zero registered-host literals in fanout source');

      // Two ready devices receive the same instruction, with one simulated machine failing.
      change({ op: 'tag', host: first, addTags: ['role:els'] });
      const sentence = 'inspect the workspace';
      const instructionCalls: Array<[string, string | undefined]> = [];
      const cardDir = join(ctx.universeRoot, 'els', 'device-fanout');
      const existingCards = new Set(readdirSync(cardDir));
      const card = await runDeviceFanout(ctx.universeRoot, 'os:windows health:ready role:els', sentence, {
        localNames,
        read: async (hand, text) => {
          instructionCalls.push([hand.host, text]);
          if (hand.host === second) throw new Error('simulated device failure');
          return { ok: true };
        },
      });
      assert.deepEqual(instructionCalls.sort(([a], [b]) => a.localeCompare(b)),
        [[first, sentence], [second, sentence]].sort(([a], [b]) => a!.localeCompare(b!)));
      assert.equal(card.kind, 'device-receipts');
      assert.equal(card.metric, 'instruction');
      if (card.status !== 'partial') throw new assert.AssertionError({
        message: `expected partial card after one device failed; observed ${card.status}`,
      });
      assert.deepEqual(card.receipts.map(row => row.host).sort(), [first, second].sort());
      assert.deepEqual(card.results.map(row => row.host), [first]);
      assert.equal(card.receipts.find(row => row.host === second)?.reason, 'unreachable');
      assert.ok(card.receipts.every(row => row.runId === card.runId));
      const addedCards = readdirSync(cardDir).filter(name => !existingCards.has(name));
      assert.deepEqual(addedCards, [`${card.runId}.json`]);
      assert.deepEqual(JSON.parse(readFileSync(join(cardDir, addedCards[0]!), 'utf8')), card);
      ctx.recorder.event('device-selection', { calls, unavailable: offline });
    } catch (error) {
      if (!(error instanceof DeviceFanoutError || error instanceof assert.AssertionError)) throw error;
      return { ok: false, reason: 'Device selection failed', diff: error.message };
    }
    return { ok: true };
  },
}];
