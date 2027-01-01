// The named shared failure is a desktop import-boundary ratchet, not a requirement to import headquarters code.
import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { simWorldScenarios as unrelated } from '../fleet/one-failure-in-many-prs-is-repaired-once-rest-c1.js';
import type { SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SHARED-RED-7CFA114774F64270F9683224-PROOF',
  title: 'Desktop import boundary stays protected',
  async run(ctx) {
    const result = Bun.spawnSync([process.execPath, 'test', 'scripts/ratchets/desktop-carries-no-grid.test.ts'], {
      cwd: repo, env: { ...process.env, TMPDIR: ctx.universeRoot }, stdout: 'pipe', stderr: 'pipe',
    });
    const output = result.stdout.toString() + result.stderr.toString();
    assert.equal(result.exitCode, 0, `C1: desktop import boundary check failed: ${output}`);
    assert.match(output, /\(pass\) the desktop app cannot import the grid or the sim command\b/, 'U1: the named check actually ran and passed');
    assert.deepEqual(await unrelated[0]!.run({ ...ctx, universeRoot: join(ctx.universeRoot, 'unrelated') }), { ok: true }, 'E1: unrelated pull requests stay intact');
    return { ok: true };
  },
}];
