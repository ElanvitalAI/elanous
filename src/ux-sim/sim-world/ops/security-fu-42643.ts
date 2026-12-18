import { mkdirSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { assertMirrorTargetIsSafeUnderTest } from '../../../oauth/store.js';
import { simWorldScenarios as landProof } from '../land/GOAL-SECURITY-FU-42643-PROOF.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SECURITY-FU-42643',
  title: 'OAuth mirror writes stay within authorized Codex homes',
  async run(ctx) {
    // Exercise first creation through a directory alias before auth.json exists.
    const operatingHome = join(ctx.universeRoot, 'operator');
    const redirected = join(ctx.universeRoot, 'redirected');
    const account = join(operatingHome, '.codex-team');
    mkdirSync(account, { recursive: true });
    mkdirSync(redirected, { recursive: true });
    symlinkSync(account, join(redirected, 'alias'));
    const target = join(redirected, 'alias', 'auth.json');
    for (const [mode, expected] of [['test', 'deny'], ['production', 'allow']] as const) {
      let actual = 'allow';
      try {
        assertMirrorTargetIsSafeUnderTest(target, { NODE_ENV: mode, HOME: redirected }, redirected, { operatingHome });
      } catch (error) {
        if (!(error instanceof Error) || !error.message.includes('~/.codex/auth.json')) throw error;
        actual = 'deny';
      }
      ctx.recorder.event('first-mirror-write', { mode, actual });
      if (actual !== expected) return simWorldFailure('Unexpected mirror authorization', `${mode}: expected ${expected}, got ${actual}`);
    }
    // Replay the contract's saveTokens proof with existing files and a writable isolated control.
    return landProof[0]!.run(ctx);
  },
}];
