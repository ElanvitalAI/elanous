import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createScreenLedger, type ScreenFrame } from '../../../../apps/desktop/src/computer-use-ledger.js';
import { createNativeComputerUseHost } from '../../../graph-runner/capability-providers/computer-use-host-native.js';
import { cmd, supervisedBrain } from '../elan/rtcu-elan-supervisor.js';
import { gatedDrive } from '../desktop/rtcu-native-execute-through-gate.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-RTCU-ERROR-DIALOG-AUTOCLOSE-PROOF',
  title: 'Dismiss one expected error dialog and stop the stale plan',
  async run(ctx) {
    for (const kind of ['expected', 'unknown', 'ambiguous', 'outside', 'credential', 'throw', 'refuse', 'ledger', 'normal']) {
      const root = join(ctx.universeRoot, `dialog-${ctx.seed}-${kind}`);
      const brain = supervisedBrain(join(root, 'supervisor'), [cmd('click 8 8', 1), cmd('click 9 9', 2)]);
      const app = brain.session.targetApp;
      const ledger = createScreenLedger({ dir: join(root, 'screen'), allowedApps: [app],
        ...(kind === 'ledger' ? { fs: { appendFileSync() { throw Error('unwritable'); },
          writeFileSync() { throw Error('unwritable'); } } } : {}) });
      let open = kind !== 'normal';
      const frame: ScreenFrame = { app: kind === 'outside' ? `${app}-other` : app,
        width: 10, height: 10, pixels: new Uint8Array(400), regions: kind === 'normal' ? [] : [
          { kind: 'window', role: 'dialog', name: kind === 'unknown' ? 'Delete everything?' : 'Connection lost. Please try again.', rect: [0, 0, 6, 6] },
          { kind: 'field', role: 'button', name: 'OK', rect: [2, 2, 4, 4] },
          ...(kind === 'ambiguous' || kind === 'credential' ? [{ kind: 'field' as const,
            role: kind === 'credential' ? 'password' : 'button', name: 'Cancel', rect: [0, 0, 1, 1] as const }] : []),
        ] };
      const inputs: string[] = [];
      const host = createNativeComputerUseHost({ ...brain.host,
        brain: (request, signal) => brain.host.bind(request, signal),
        screen: { ledger, capture: async () => frame },
        backend: { platform: 'synthetic', async apply(input, signal) {
          signal.throwIfAborted();
          inputs.push(input.line);
          if (kind === 'throw') throw Error('input interrupted');
          if (kind === 'refuse') return { applied: false, started: false };
          if (input.line === 'click 3 3') open = false;
          return { applied: true };
        } },
      });
      const result = await gatedDrive(host, { goal: 'Continue the task', target_app: app,
        mode: 'drive', irreversible: [] }, `dialog-${kind}`);
      if (kind === 'normal') {
        assert.equal(result.outcome, 'done');
        assert.deepEqual(inputs, ['click 8 8', 'click 9 9']);
      } else {
        assert.notEqual(result.outcome, 'done');
        assert.deepEqual(inputs, ['expected', 'throw', 'refuse'].includes(kind) ? ['click 3 3'] : []);
        assert.equal(open, kind !== 'expected', 'expected dialog must actually close');
      }
      if (kind === 'expected') {
        assert.deepEqual(ledger.rows().map(row => row.result), ['pending', 'done']);
        assert.match(ledger.rows()[1]!.reason!, /Re-observe/);
      }
      if (kind === 'throw' || kind === 'refuse') assert.equal(ledger.rows().at(-1)!.result, 'failed');
      ctx.recorder.event('rtcu.error-dialog.checked', { kind, inputs: inputs.length, open, outcome: result.outcome });
    }
    return { ok: true };
  },
}];
