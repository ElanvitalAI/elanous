import assert, { AssertionError } from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';
import { rmSync } from 'node:fs';
import { FirstRunSetup } from '../../../../apps/desktop/src/first-run-setup.js';
import type { SimWorldScenario } from '../types.js';
import { scene, simWorldScenarios as desktopScenarios } from '../desktop/win-onboard-native-first-wsl-add.js';

// SCENE-WIN-ONBOARD-NATIVE-WSL-MAIN-RED: on main the native-first scene went RED at «no-ask» because the native plan now ends
// with `doctor --upgrade --json`. This proof drives the real FirstRunSetup entry point (no shadow implementation) and checks:
//  1. the whole original scene, including no-ask, is green;
//  2. pinned boundary (empty input): `doctor --upgrade` prints nothing — the app still opens, and the next start tries again;
//  3. disabling mutation: with the upgrade step switched off, the original scene must fail.
const onboarding = desktopScenarios.find((scenario) => scenario.id === 'WIN-ONBOARD-NATIVE-FIRST-WSL-ADD');
if (!onboarding) throw new Error('Windows native-first onboarding scene is missing');

const NO_ASK_ORDER = ['install', 'doctor --fix --yes --json', 'git', 'node', 'python', 'codex', 'doctor --upgrade --json'];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SCENE-WIN-ONBOARD-NATIVE-WSL-MAIN-RED-PROOF',
  title: 'Windows native-first onboarding no-ask regression proof',
  async run(ctx) {
    // 1. The original scene, at the real entry point.
    assert.deepEqual(await onboarding.run(ctx), { ok: true });

    // 2. Pinned boundary: the upgrade step answers with empty output.
    const s = scene('no-ask', '');
    try {
      await s.start();
      assert.deepEqual(s.order, NO_ASK_ORDER);
      assert.deepEqual(s.offers, []);
      assert.equal(s.opened.length, 1, 'an empty upgrade answer must not block opening the app');
      assert.equal(s.host.mode(), 'native');
      assert.deepEqual(s.setup.logText().filter((line) => line.includes('doctor contract')),
        ['[setup] doctor contract upgrade did not finish; tried again on the next start']);
      await s.reopen();
      assert.equal(s.order.filter((step) => step === 'doctor --upgrade --json').length, 2, 'next start must try the upgrade again');
      ctx.recorder.event('windows.native.upgrade-empty', { order: s.order, opened: s.opened.length });
    } finally { s.setup.dispose(); rmSync(s.root, { recursive: true, force: true }); }

    // 3. Disabling mutation: no upgrade call at all must make the original scene RED.
    const proto = FirstRunSetup.prototype as unknown as { nativeDoctorUpgrade: () => Promise<boolean> };
    const real = proto.nativeDoctorUpgrade;
    let expectedMessage: string;
    try {
      assert.deepEqual(NO_ASK_ORDER.slice(0, -1), NO_ASK_ORDER, 'no-ask');
      throw new Error('no-ask assertion unexpectedly passed');
    } catch (error) {
      if (!(error instanceof AssertionError)) throw error;
      expectedMessage = error.message;
    }
    let mutantRed = false;
    proto.nativeDoctorUpgrade = async () => true;
    try {
      await onboarding.run(ctx);
    } catch (error) {
      if (!(error instanceof AssertionError)
        || error.message !== expectedMessage
        || error.operator !== 'deepStrictEqual'
        || !isDeepStrictEqual(error.actual, NO_ASK_ORDER.slice(0, -1))
        || !isDeepStrictEqual(error.expected, NO_ASK_ORDER)) throw error;
      mutantRed = true;
    } finally { proto.nativeDoctorUpgrade = real; }
    assert.equal(mutantRed, true, 'disabling the doctor upgrade step must turn the scene RED');
    ctx.recorder.event('windows.native.mutation', { disabled: 'nativeDoctorUpgrade', red: mutantRed });
    return { ok: true };
  },
}];
