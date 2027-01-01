// GOAL-FU-MAIN-716936950448004C0B7F-PROOF — prove FU-MAIN-716936950448004C0B7F at the real recovery entry point.
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { scene as recoveryChainScene } from './GOAL-READINESS-RECOVERY-CHAIN-SLOW-PROOF.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export function verifyRecoveryChainProof(universeRoot: string):
  | { ok: true; transitions: (string | undefined)[]; slotCapAfterFirst: number; slotCapAfterRetry: number; calls: string[] }
  | { ok: false; diff: string } {
  const root = mkdtempSync(join(universeRoot, 'fu-main-71693695-'));
  try {
    const result = recoveryChainScene(root);
    const capFirst = result.slotCapAfterFirst?.cap ?? 0;
    const hasReturningFirst = !!result.slotCapAfterFirst?.lane?.open?.some(o => o.host === 'sim-returning' && o.room > 0);
    if (!result.ok || capFirst <= 0 || !hasReturningFirst) {
      return { ok: false, diff: JSON.stringify(result) };
    }
    return {
      ok: true,
      transitions: result.transitions,
      slotCapAfterFirst: capFirst,
      slotCapAfterRetry: result.slotCapAfterFirst?.room ?? 0,
      calls: result.calls,
    };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-FU-MAIN-716936950448004C0B7F-PROOF',
    title: 'GOAL-READINESS-RECOVERY-CHAIN-SLOW-PROOF passes after recoverWorkers passes gate role contract',
    async run(ctx) {
      const res = verifyRecoveryChainProof(ctx.universeRoot);
      if (!res.ok) {
        return simWorldFailure(res.diff, 'GOAL-FU-MAIN-716936950448004C0B7F-PROOF: recovery chain failed');
      }
      ctx.recorder.event('recovery.chain.proof', {
        transitions: res.transitions,
        slotCapAfterFirst: res.slotCapAfterFirst,
        calls: res.calls,
      });
      ctx.recorder.event('simkit.metric', { tasks: 1, completed: 1, hints: 0, calls: res.calls.length });
      return { ok: true };
    },
  },
];
