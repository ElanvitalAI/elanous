import { spawnSync } from 'node:child_process';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-B46B0A591348-PROOF',
  title: 'Display coordinator has no TS2871 diagnostic',
  async run(ctx) {
    const root = resolve(import.meta.dir, '../../../..');
    mkdirSync(ctx.universeRoot, { recursive: true });
    symlinkSync(join(root, 'node_modules'), join(ctx.universeRoot, 'node_modules'), 'dir');
    const config = join(ctx.universeRoot, 'tsconfig.json');
    writeFileSync(config, JSON.stringify({
      extends: join(root, 'tsconfig.json'),
      files: [join(root, 'src/display/coordinator.ts')],
      include: [],
    }));
    const result = spawnSync(join(root, 'node_modules/.bin/tsgo'), ['--project', config, '--noEmit', '--pretty', 'false'], {
      cwd: root, encoding: 'utf8', timeout: 90000, maxBuffer: 8 * 1024 * 1024,
    });
    if (result.error || result.signal || result.status === null) {
      return { ok: false, diff: `type checker did not complete: ${result.error?.message ?? result.signal ?? 'unknown'}` };
    }
    const output = result.stdout + result.stderr;
    ctx.recorder.event('coordinator.typecheck', { status: result.status, output });
    if (result.status !== 0 || output.trim() !== '') {
      return { ok: false, diff: `type checker failed (${result.status}): ${output}` };
    }
    // The proof test itself must survive origin/main moving to the merged HEAD.
    // Nested sim runs still execute the compiler check above, but do not recurse.
    if (process.env.MAIN_TYPES_B46_POST_MERGE_NESTED !== '1') {
      const proof = spawnSync('bun', ['test', 'test/main-types-b46b0a591348-post-merge.test.ts'], {
        cwd: root, encoding: 'utf8', timeout: 660000, maxBuffer: 8 * 1024 * 1024,
        env: { ...process.env, MAIN_TYPES_B46_POST_MERGE_NESTED: '1' },
      });
      const proofOutput = proof.stdout + proof.stderr;
      ctx.recorder.event('coordinator.post-merge-proof', { status: proof.status, output: proofOutput });
      if (proof.error || proof.signal || proof.status !== 0) {
        return { ok: false, diff: `post-merge proof expected exit 0, observed ${proof.status ?? proof.signal ?? proof.error?.message}: ${proofOutput}` };
      }
    }
    return { ok: true };
  },
}];
