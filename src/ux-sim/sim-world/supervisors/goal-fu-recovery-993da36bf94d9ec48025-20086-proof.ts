// FU-RECOVERY-993DA36BF94D9EC48025-20086 — Verify desktop-build mac signing probe and PROMISE-KEPT-MAC-SIGN-KEYCHAIN-PROBE-0421
import assert from 'node:assert/strict';
import { resolveSimKitPackRef } from '../../simkit/pack-ref.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { simWorldScenarios as promiseKeptScenarios } from './promise-kept-mac-sign-probe-0421.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-FU-RECOVERY-993DA36BF94D9EC48025-20086-PROOF',
    title: 'Verify desktop-build mac signing probe and PROMISE-KEPT-MAC-SIGN-KEYCHAIN-PROBE-0421',
    async run(ctx) {
      try {
        // C1 + U1: supervisors/PROMISE-KEPT-MAC-SIGN-KEYCHAIN-PROBE-0421 is registered and resolves.
        const resolved = resolveSimKitPackRef('supervisors/PROMISE-KEPT-MAC-SIGN-KEYCHAIN-PROBE-0421');
        assert.equal(resolved.world, 'supervisors');
        assert.deepEqual(resolved.scenes, ['PROMISE-KEPT-MAC-SIGN-KEYCHAIN-PROBE-0421']);
        ctx.recorder.event('goal.proof.pack.resolved', { world: resolved.world, scenes: resolved.scenes });

        // E1 + W1: run the full PROMISE-KEPT-MAC-SIGN-KEYCHAIN-PROBE-0421 scenario against fake devices in ctx.universeRoot.
        const target = promiseKeptScenarios.find(s => s.id === 'PROMISE-KEPT-MAC-SIGN-KEYCHAIN-PROBE-0421');
        assert.ok(target, 'PROMISE-KEPT-MAC-SIGN-KEYCHAIN-PROBE-0421 scenario must exist');
        const outcome = await target.run(ctx);
        assert.equal(outcome.ok, true, `PROMISE-KEPT-MAC-SIGN-KEYCHAIN-PROBE-0421 failed: ${outcome.ok ? '' : outcome.diff}`);

        return { ok: true };
      } catch (error) {
        return simWorldFailure(error instanceof Error ? error.message : String(error));
      }
    },
  },
];
