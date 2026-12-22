import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { createScreenLedger } from '../../../../apps/desktop/src/computer-use-ledger.js';
import { createNativeComputerUseHost } from '../../../graph-runner/capability-providers/computer-use-host-native.js';
import { readSupervisorLedger } from '../../../graph-runner/capability-providers/computer-use-supervisor.js';
import { permissions, winHelper } from '../desktop/GOAL-RTCU-WIN-PRODUCT-CALLER-WIRE-PROOF.js';
import { gatedDrive } from '../desktop/rtcu-native-execute-through-gate.js';
import { cmd, supervisedBrain } from '../elan/rtcu-elan-supervisor.js';
import type { SimWorldScenario } from '../types.js';

// Exercise the provider's drive binding and real screen ledger. Only the world
// supplies frames, the planner, OS permission facts and the final input receiver.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-RTCU-WIN-PRODUCT-CALLER-WIRE-NEXT-PROOF',
  title: 'One Windows drive receipt for one delivered click, with secure desktop refusal',
  async run(ctx) {
    for (const secure of [true, false]) {
      const runId = randomUUID();
      const root = join(ctx.universeRoot, runId);
      const line = 'click 12 34';
      const brain = supervisedBrain(root, [cmd(line, 1)]);
      const app = brain.session.targetApp;
      const ledger = createScreenLedger({ dir: join(root, 'screen'), allowedApps: [app] });
      const inputs: string[] = [];
      const { gateway, policy, supervisor, transport } = brain.host;
      const host = createNativeComputerUseHost({
        gateway, policy, supervisor, transport, leaseRoot: root,
        brain: (request, signal) => brain.host.bind(request, signal),
        screen: { ledger, capture: async () => ({
          app, width: 64, height: 64, pixels: new Uint8Array(64 * 64 * 4).fill(ctx.seed), regions: [],
        }) },
        windows: { spawnWin: () => winHelper({ secure, elevated: false }), winPermissions: permissions },
        backend: { platform: 'win32', async apply(input) {
          inputs.push(input.mode + ' ' + input.line);
          return { applied: true };
        } },
      });
      const result = await gatedDrive(host, { mode: 'drive', goal: 'Click once', target_app: app }, runId);
      const receipts = readSupervisorLedger(root).filter(row => row.type === 'computer-use.receipt');
      const actions = ledger.rows().filter(row => row.kind === 'action').map(row => [row.result, row.reason]);
      assert.equal(result.evidence?.mode, 'drive');
      assert.deepEqual(inputs, secure ? [] : ['drive click 12 34']);
      assert.deepEqual(actions, [['pending', 'begin'], secure
        ? ['failed', 'needs-human:secure-desktop'] : ['done', 'applied']]);
      assert.equal(receipts.length, 1);
      const receipt = receipts[0]!;
      assert.equal(receipt.runId, runId);
      assert.equal(receipt.outcome, result.outcome);
      assert(Array.isArray(receipt.steps) && receipt.steps.length === 1);
      if (secure) {
        assert.notEqual(result.outcome, 'done');
      } else {
        assert.equal(result.outcome, 'done');
        ctx.recorder.event('windows.drive.receipt', { runId: receipt.runId, outcome: receipt.outcome, actions });
      }
    }
    return { ok: true };
  },
}];
