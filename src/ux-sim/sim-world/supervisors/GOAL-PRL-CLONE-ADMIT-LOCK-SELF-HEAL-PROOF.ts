import { strict as assert } from 'node:assert';
import { exerciseLockSelfHeal } from '../ops/prl-clone-admit-lock-self-heal.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

// The existing exercise runs the real lock entry point with isolated carrier homes,
// including a killed runner, aged locks, missing identity and a competing asker.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-PRL-CLONE-ADMIT-LOCK-SELF-HEAL-PROOF',
  title: 'A dead lock owner is reclaimed without stealing a live or uncertain lock',
  async run(ctx) {
    const seen = await exerciseLockSelfHeal(ctx.universeRoot);
    ctx.recorder.event('clone-admission-lock-proof', seen);
    try {
      assert.deepEqual(seen, {
        recordedOwner: true, healed: 'got', secondAsker: 'vm-busy', afterUnlock: 'gone', leftovers: [],
        deadButYoung: 'vm-busy', liveOwner: 'prl-lock-stale', liveOwnerToken: 36,
        unrecordedOwner: 'prl-lock-stale', foreignHost: 'prl-lock-stale',
        tamperedOwner: 'prl-lock-stale', tamperedSideEffect: false,
      });
    } catch {
      return simWorldFailure(`Lock recovery observation differs: ${JSON.stringify(seen)}`, 'Dead owner was not reclaimed or an unsafe lock was reclaimed');
    }
    return { ok: true };
  },
}];
