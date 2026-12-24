// Run the real scene with the recorded main's clock, then with the repaired clock.
import { spawnSync } from 'node:child_process';
import { mkdirSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const root = resolve(import.meta.dir, '../../../..');
const file = 'src/ux-sim/sim-world/land/land-train-v2.ts';
const test = 'src/ux-sim/sim-world/land/land-train-v2.sim.test.ts';
const named = 'LAND-TRAIN-V2-QUEUE-VS-V1 seed 1 green';
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-A2B4EC25487BFA9A2CDF-PROOF',
  title: 'The recorded train comparison fails with the old clock and passes with the repaired clock',
  async run(ctx) {
    const scratch = join(ctx.universeRoot, 'train-clock-proof');
    try {
      const dirs = ['', 'src', 'src/ux-sim', 'src/ux-sim/sim-world', 'src/ux-sim/sim-world/land'];
      for (const dir of dirs) {
        mkdirSync(join(scratch, dir), { recursive: true });
        const next = dirs[dirs.indexOf(dir) + 1]?.split('/').at(-1);
        for (const entry of readdirSync(join(root, dir))) {
          if (entry !== next && !(dir === dirs.at(-1) && (entry === 'land-train-v2.ts' || entry === 'land-train-v2.sim.test.ts')))
            symlinkSync(join(root, dir, entry), join(scratch, dir, entry));
        }
      }
      const old = spawnSync('git', ['show', 'cc006c6da4097e64ef6f760de2f03c22ae45a68a:' + file], { cwd: root, encoding: 'utf8', timeout: 30000 });
      if (old.status !== 0 || !old.stdout) return { ok: false, reason: 'Cannot read the recorded main clock', diff: old.stderr || String(old.error) };
      writeFileSync(join(scratch, file), old.stdout);
      const oldTest = spawnSync('git', ['show', 'cc006c6da4097e64ef6f760de2f03c22ae45a68a:' + test], { cwd: root, encoding: 'utf8', timeout: 30000 });
      if (oldTest.status !== 0 || !oldTest.stdout) return { ok: false, reason: 'Cannot read the recorded main test', diff: oldTest.stderr || String(oldTest.error) };
      writeFileSync(join(scratch, test), oldTest.stdout);
      const run = (cwd: string) => spawnSync(process.execPath, ['test', test], { cwd, encoding: 'utf8', timeout: 120000 });
      const before = run(scratch), red = before.stdout + before.stderr;
      if (before.status !== 1 || !red.includes('(fail) ' + named) || !red.includes('v2 not better'))
        return { ok: false, reason: 'Recorded main failure did not reproduce', diff: red || String(before.error) };
      const after = run(root), green = after.stdout + after.stderr;
      if (after.status !== 0 || !green.includes('(pass) ' + named) || !/\b[1-9]\d* pass\b/.test(green) || !/\b0 fail\b/.test(green) || green.includes('(fail)'))
        return { ok: false, reason: 'Repaired focused test did not pass', diff: green || String(after.error) };
      return { ok: true };
    } finally { rmSync(scratch, { recursive: true, force: true }); }
  },
}];
