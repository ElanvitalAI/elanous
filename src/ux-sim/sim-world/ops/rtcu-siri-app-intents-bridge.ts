import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runOutputFirstCard } from '../../../rtcu/output-first-card.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

// Partial evidence: the shared RTCU entry rejects unresolved instructions before contacting a device.
// This does not simulate a macOS Siri invocation; the native bridge remains to be built.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RTCU-SIRI-APP-INTENTS-BRIDGE',
  title: 'Unresolved RTCU instructions never reach the computer-use provider',
  async run(ctx) {
    try {
      const device = join(ctx.universeRoot, 'screen-device.json');
      writeFileSync(device, JSON.stringify({ calls: 0 }));
      const card = await runOutputFirstCard({ say: 'Format heading', app: ' ' },
        { graph: 'sim', run: 'run', node: 'screen' }, {
          focus: { current: () => 'document' },
          provider: async () => {
            const state = JSON.parse(readFileSync(device, 'utf8'));
            writeFileSync(device, JSON.stringify({ calls: state.calls + 1 }));
            return { ok: true, outcome: 'done', result: {} };
          },
        });
      assert.equal(JSON.parse(readFileSync(device, 'utf8')).calls, 0);
      assert.equal(card.status, 'needs-human');
      assert.equal(card.title, 'Format heading');
      assert.equal(card.blocked?.humanAction, 'Name the task and target app in one instruction.');
      ctx.recorder.event('rtcu.unresolved-instruction', { status: 'green' });
      return { ok: true };
    } catch (error) { return simWorldFailure('Unresolved instruction guard failed', String(error)); }
  },
}];
