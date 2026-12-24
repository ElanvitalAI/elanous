// Reproduce the recorded main failure in an isolated source tree, then run the repaired real test.
import { spawnSync } from 'node:child_process';
import { mkdirSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const root = resolve(import.meta.dir, '../../../..');
const testFile = 'src/worker/capsule-repair-target.sim.test.ts';
const id = 'GOAL-FU-MAIN-7214BB4AC964CB2529D9-PROOF';
const named = 'R6 real driver (graph engine): uses the merged checkout · --base <merged SHA> --no-open-pr · note first · pushed back · CHILD_RESULT';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'The main repair simulation fails without the repair and passes with it',
  async run(ctx) {
    const scratch = join(ctx.universeRoot, 'main-repair-proof');
    try {
      mkdirSync(join(scratch, 'src', 'worker'), { recursive: true });
      for (const entry of readdirSync(root)) {
        if (entry !== 'src') symlinkSync(join(root, entry), join(scratch, entry));
      }
      for (const entry of readdirSync(join(root, 'src'))) {
        if (entry !== 'worker') symlinkSync(join(root, 'src', entry), join(scratch, 'src', entry));
      }
      for (const entry of readdirSync(join(root, 'src', 'worker'))) {
        if (entry !== 'capsule-repair-target.sim.test.ts') symlinkSync(join(root, 'src', 'worker', entry), join(scratch, 'src', 'worker', entry));
      }
      const old = spawnSync('git', ['show', '83ac66f40c7cd21c653e43228b45335201c50708:' + testFile], { cwd: root, encoding: 'utf8', timeout: 30000 });
      if (old.status !== 0 || !old.stdout) return { ok: false, reason: 'Cannot read the recorded main test', diff: old.stderr || String(old.error) };
      writeFileSync(join(scratch, testFile), old.stdout);
      const run = (cwd: string) => spawnSync(process.execPath, ['test', testFile], {
        cwd, encoding: 'utf8', timeout: 120000, env: { ...process.env, ELANOUS_CAPSULE_SHIP: 'hq', ELANOUS_REPAIR_HEAD: '' },
      });
      const before = run(scratch);
      const red = before.stdout + before.stderr;
      if (before.status !== 1 || !red.includes('(fail) ' + named) || !red.includes('missing HQ repair bundle head'))
        return { ok: false, reason: 'Recorded main failure did not reproduce', diff: red || String(before.error) };
      const after = run(root);
      const green = after.stdout + after.stderr;
      if (after.status !== 0 || !/\b[1-9]\d* pass\b/.test(green) || !/\b0 fail\b/.test(green) || green.includes('(fail)'))
        return { ok: false, reason: 'Repaired focused test did not pass', diff: green || String(after.error) };
      return { ok: true };
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  },
}];
