// Synthetic OS events through the installed-helper launch entry. This is not a hardware receipt.
import assert from 'node:assert/strict';
import { launchNativeHand, lineHelper } from '../../../../apps/desktop/src/computer-use-engine.js';
import { runMacHelperProtocolScene, scriptedMacChild } from './rtcu-native-mac-helper-protocol.js';
import { runMacHelperInputScene } from './rtcu-native-mac-helper-input.js';
import { runMacHelperScreenScene } from './rtcu-native-mac-helper-screen.js';
import { simWorldScenarios as permissions } from './rtcu-native-permissions-mac.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RTCU-NATIVE-MAC-HELPER-LIVE',
  title: 'Installed Mac helper signature admission, protocol, permission onboarding, input and screen',
  async run(ctx) {
    // Success and either failed verification must be measured before spawn, not from helper self-report.
    for (const failure of ['none', 'app', 'helper', 'missing-team', 'invalid-team'] as const) {
      const calls: string[] = [];
      const events: unknown[] = [];
      let spawned = false;
      const team = failure === 'missing-team' ? null : failure === 'invalid-team' ? 'invalid"team' : 'TEAMAAAAAA';
      const launched = await launchNativeHand('darwin', team, 'TEAMAAAAAA', {
        macHand: { packaged: true, resourcesPath: '/fixture/Installed.app/Contents/Resources',
          env: { ELANOUS_MAC_HAND_PATH: '/fixture/override' }, exists: () => true },
        async verifyMacCode(file, requirement) {
          assert.equal(spawned, false, 'verification must precede process launch');
          assert.equal(requirement, 'anchor apple generic and certificate leaf[subject.OU] = "TEAMAAAAAA"');
          const side = file.endsWith('.app') ? 'app' : 'helper';
          calls.push(side);
          if (side === failure) throw new Error('signature failure /private/local-path');
        },
        spawnMac(file) {
          spawned = true;
          assert.equal(file, '/fixture/Installed.app/Contents/MacOS/elanous-hand');
          return lineHelper('macos', scriptedMacChild([0, 0, 400, 300], { team: 'TEAMAAAAAA' }).child);
        },
        record(kind, data) { events.push({ kind, ...data }); },
      });
      try {
        assert.deepEqual(calls, failure.endsWith('team') ? [] : failure === 'app' ? ['app'] : ['app', 'helper']);
        assert.equal(spawned, failure === 'none');
        assert.deepEqual(events, [{ kind: 'hand.signature.checked', verified: failure === 'none',
          reason: failure === 'none' ? 'same-team' : 'signature-unverified' }]);
        assert.equal(launched.identity.helper, failure === 'none' ? 'TEAMAAAAAA' : null);
        if (failure !== 'none') {
          assert.deepEqual(await launched.helper.bind('fixture'), { error: 'helper_missing' });
        }
        ctx.recorder.event('desktop.mac-helper.signature', { case: failure, spawned });
      } finally { await launched.helper.dispose(); }
    }
    // Reuse real-entry scenarios; their OS fixtures exercise granted/denied permissions, input and frames.
    const onboarding = await permissions[0]!.run(ctx);
    if (!onboarding.ok) return onboarding;
    for (const run of [runMacHelperProtocolScene, runMacHelperInputScene, runMacHelperScreenScene]) {
      const result = await run(ctx.random);
      if (!result.ok) return result;
    }
    ctx.recorder.event('desktop.mac-helper.roundtrip', { universe: 'test', hardwareReceipt: false });
    return { ok: true };
  },
}];
