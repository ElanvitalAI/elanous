import assert from 'node:assert/strict';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { createScreenLedger, type ScreenFrame } from '../../../../apps/desktop/src/computer-use-ledger.js';
import { createNativeComputerUseHost, type NativeHostOptions } from '../../../graph-runner/capability-providers/computer-use-host-native.js';
import { loadSupervisorPolicy, readSupervisorLedger } from '../../../graph-runner/capability-providers/computer-use-supervisor.js';
import facts from '../../worlds/packs/desktop/rtcu-screen-ledger-secret-mask.yaml';
import { cmd, supervisedBrain } from '../elan/rtcu-elan-supervisor.js';
import { gatedDrive } from './rtcu-native-execute-through-gate.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RTCU-SCREEN-LEDGER-SECRET-MASK',
  title: 'Credential screens use a bound vault handle without screen input or secret evidence',
  async run(ctx) {
    let index = 0;
    async function drive(kind: 'password' | 'name' | 'vault' | 'normal' | 'blocked',
      plan = [cmd('type synthetic-value', ctx.seed)], fault = '', repeat = false) {
      const root = join(ctx.universeRoot, `secret-mask-${ctx.seed}-${index++}`);
      const brain = supervisedBrain(join(root, 'supervisor'), plan);
      const targetApp = brain.session.targetApp;
      const ledger = createScreenLedger({ dir: join(root, 'screen'), allowedApps: [targetApp],
        ...(fault === 'ledger' ? { fs: { appendFileSync() { throw Error('unwritable'); },
          writeFileSync: () => { throw Error('unwritable'); } } } : {}) });
      const frame: ScreenFrame = { app: kind === 'blocked' ? `${targetApp}-outside` : targetApp,
        width: 2, height: 2, pixels: new Uint8Array(16).fill(171), regions: kind === 'normal' ? [] : [{
          kind: kind === 'vault' ? 'vault' : 'field', rect: [0, 0, 2, 2], motionMask: true,
          ...(kind === 'password' ? { role: 'password' } : { name: 'Password' }),
        }] };
      const hands: string[] = [], injections: string[] = [];
      const vault: NativeHostOptions['vault'] = { targetApp: fault === 'binding' ? `${targetApp}-other` : targetApp,
        accountRef: facts.facts.account_ref,
        async inject(ref, app, signal) {
          signal.throwIfAborted();
          assert.equal(ref, facts.facts.account_ref);
          assert.equal(app, targetApp);
          injections.push(ref);
          if (fault === 'throw') throw Error('synthetic-value');
          return { applied: fault !== 'refused', started: fault !== 'refused' };
        } };
      const host = createNativeComputerUseHost({ ...brain.host,
        brain: (request, signal) => brain.host.bind(request, signal),
        screen: { ledger, capture: async () => frame },
        ...(fault !== 'missing' ? { vault } : {}),
        backend: { platform: 'synthetic', async apply(input) { hands.push(input.line); return { applied: true }; } },
      });
      const result = await gatedDrive(host, { goal: 'Sign in using the bound vault', target_app: targetApp,
        mode: 'drive', irreversible: ['submit'] }, `mask-${index}`);
      const rows = ledger.rows();
      if (kind !== 'normal') {
        assert.equal(hands.length, 0, 'credential or blocked screen reached the screen hand');
        assert.ok(!JSON.stringify([rows, result]).includes('synthetic-value'), 'secret leaked into evidence');
        for (const row of rows) if (row.frameFile)
          assert.ok(!readFileSync(join(ledger.dir, row.frameFile)).includes(171), 'secret pixels persisted');
      }
      if (repeat) assert.equal(injections.length, 1, 'vault handoff repeated');
      return { result, hands, injections, rows, supervisor: readSupervisorLedger(join(root, 'supervisor')) };
    }
    for (const kind of ['password', 'name', 'vault'] as const) {
      const observed = await drive(kind);
      assert.equal(observed.injections.length, 1);
      assert.equal(observed.result.outcome, 'done');
      assert.deepEqual(observed.rows.map(row => row.result), ['pending', 'done']);
    }
    for (const fault of ['missing', 'binding', 'ledger', 'throw', 'refused']) {
      const observed = await drive('password', undefined, fault);
      assert.notEqual(observed.result.outcome, 'done');
      assert.equal(observed.injections.length, ['throw', 'refused'].includes(fault) ? 1 : 0);
    }
    await drive('password', [cmd('type synthetic-value', 1), cmd('type synthetic-value', 2)], '', true);
    const click = await drive('password', [cmd('click 1 1', 1)]);
    assert.equal(click.injections.length, 0);
    const blocked = await drive('blocked');
    assert.equal(blocked.injections.length, 0);
    const normal = await drive('normal', [cmd('click 1 1', 1), cmd('type ordinary', 2)]);
    assert.equal(normal.hands.length, 2);
    assert.equal(normal.injections.length, 0);
    assert.equal(normal.result.outcome, 'done');
    assert.equal(normal.supervisor.filter(row => row.type === 'computer-use.stop').length, 0);
    const repeat = await drive('normal', Array.from({ length: loadSupervisorPolicy().repeat_frame_max },
      () => cmd('click 1 1', 1)));
    assert.equal(repeat.result.outcome, 'needs-human');
    assert.match(String(repeat.result.evidence?.stopReason), /repeat/);
    assert.equal(repeat.supervisor.filter(row => row.type === 'computer-use.stop').length, 1);
    const outside = await drive('normal', [cmd('activate OutsideApp', 1)]);
    assert.equal(outside.hands.length, 0);
    assert.equal(outside.result.outcome, 'needs-human');
    ctx.recorder.event('rtcu.secret-mask.verified', { screenHands: 0, vaultInjections: 1,
      normalHands: normal.hands.length, repeatStopped: true, outsideRefused: true });
    return { ok: true };
  },
}];
