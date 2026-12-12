// CLASSIC-DEL-SHIMS-COMMITMENT-2 — canonical turn-outcome coverage survives the move.
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { sceneChildTestCommand, sceneChildTestEnv } from '../../simkit/scene-child-test.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'TURN-OUTCOME-TESTS',
    title: 'Canonical turn-outcome coverage survives removal of its dashboard test location',
    async run(ctx) {
      const root = resolve(import.meta.dir, '../../../..');
      const newPath = 'src/commitment/turn-outcome-shadow.test.ts';
      const oldPath = 'src/dashboard/input/turn-outcome-shadow.test.ts';
      const newExists = existsSync(resolve(root, newPath));
      const oldExists = existsSync(resolve(root, oldPath));
      const test = Bun.spawnSync(sceneChildTestCommand([newPath]), { cwd: root, stdout: 'pipe', stderr: 'pipe', env: sceneChildTestEnv() });
      const output = test.stdout.toString() + test.stderr.toString();
      const testPassed = test.exitCode === 0 && /\b7 pass\b/.test(output) && /\b0 fail\b/.test(output);
      ctx.recorder.event('turn-outcome-test-move', { newExists, oldExists, testPassed });
      const failures = [!newExists && 'canonical test missing', oldExists && 'old test still exists', !testPassed && 'focused test did not pass all 7 cases'].filter(Boolean);
      return failures.length ? { ok: false, diff: failures.join('; '), reason: failures.join('; ') } : { ok: true };
    },
  },
];
