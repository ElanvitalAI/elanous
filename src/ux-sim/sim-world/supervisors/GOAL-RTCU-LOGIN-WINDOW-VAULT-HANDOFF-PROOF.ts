import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createScreenLedger } from '../../../../apps/desktop/src/computer-use-ledger.js';
import { createNativeComputerUseHost } from '../../../graph-runner/capability-providers/computer-use-host-native.js';
import pack from '../../worlds/packs/supervisors/GOAL-RTCU-LOGIN-WINDOW-VAULT-HANDOFF-PROOF.yaml';
import { gatedDrive } from '../desktop/rtcu-native-execute-through-gate.js';
import { cmd, supervisedBrain } from '../elan/rtcu-elan-supervisor.js';
import type { SimWorldScenario } from '../types.js';

const proof = 'GOAL-RTCU-LOGIN-WINDOW-VAULT-HANDOFF-PROOF';
const cases = [
  [proof, 'Sign in', 'bound', 1],
  [proof + '-UNBOUND', 'Log In', 'unbound', 0],
  [proof + '-STALE', 'Login', 'stale', 0],
  [proof + '-REPEAT', '로그인', 'repeat', 1],
] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = cases.map(([id, name, mode, expected]) => ({
  id, title: `Window-only vault sign-in (${mode})`,
  async run(ctx) {
    const root = join(ctx.universeRoot, id, String(ctx.seed));
    const plan = [cmd('type private-input', 1)];
    if (mode === 'repeat') plan.push(cmd('type private-input', 2));
    const brain = supervisedBrain(join(root, 'supervisor'), plan);
    const app = brain.session.targetApp;
    const ledger = createScreenLedger({ dir: join(root, 'screen'), allowedApps: [app], allowedWindows: ['active'] });
    const calls: string[][] = [];
    let hands = 0;
    const host = createNativeComputerUseHost({
      ...brain.host, brain: (request, signal) => brain.host.bind(request, signal),
      screen: { ledger, capture: async () => ({
        app, windowId: 'active', width: 2, height: 2, pixels: new Uint8Array(16).fill(171),
        regions: [{ kind: 'window', name, app, rect: [0, 0, 2, 2], windowId: mode === 'stale' ? 'old' : 'active' }],
      }) },
      vault: mode === 'unbound' ? undefined : {
        targetApp: app, accountRef: pack.facts.account_ref,
        async inject(ref, target, signal) {
          signal.throwIfAborted();
          calls.push([ref, target]);
          return { applied: true };
        },
      },
      backend: { platform: 'synthetic', async apply() { hands++; return { applied: true }; } },
    });
    const result = await gatedDrive(host, { mode: 'drive', goal: 'Sign in', target_app: app,
      irreversible: ['submit'] }, id);
    assert.equal(hands, 0);
    assert.deepEqual(calls, expected ? [[pack.facts.account_ref, app]] : []);
    assert.equal(result.outcome, mode === 'bound' ? 'done' : 'failed');
    const rows = ledger.rows();
    assert.ok(rows.length);
    assert.ok(!JSON.stringify([result, rows]).includes('private-input'));
    for (const row of rows) if (row.frameFile)
      assert.ok(!readFileSync(join(ledger.dir, row.frameFile)).includes(171));
    ctx.recorder.event('rtcu.login-window', { mode, hands, injections: calls.length });
    return { ok: true };
  },
}));
