// Proof for FU-MAIN-D1A5EB3966DB4C8D11D8:
// C1 + U1: JB-SCENE-FAIL-CLOSED passes on main (repaired in #55361 by supplying simSourceAt).
// E1: Removing that repair causes JB-SCENE-FAIL-CLOSED to fail again.
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const REPO_ROOT = resolve(import.meta.dir, '../../../..');
const SCENE_FILE = 'src/ux-sim/sim-world/supervisors/judge-scene-from-pr.ts';
const TEST_FILE = 'src/judge-butler/judge-not-overstrict.test.ts';
const ID = 'GOAL-FU-MAIN-D1A5EB3966DB4C8D11D8-PROOF';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: ID,
  title: 'JB-SCENE-FAIL-CLOSED fails without the #55361 simSourceAt repair and passes on main with it',
  async run(ctx) {
    const scratch = join(ctx.universeRoot, 'd1a5eb39-proof');
    try {
      mkdirSync(join(scratch, 'src', 'judge-butler'), { recursive: true });
      mkdirSync(join(scratch, 'src', 'ux-sim', 'sim-world', 'supervisors'), { recursive: true });
      for (const entry of readdirSync(REPO_ROOT)) {
        if (entry !== 'src') symlinkSync(join(REPO_ROOT, entry), join(scratch, entry));
      }
      for (const entry of readdirSync(join(REPO_ROOT, 'src'))) {
        if (entry !== 'ux-sim' && entry !== 'judge-butler') symlinkSync(join(REPO_ROOT, 'src', entry), join(scratch, 'src', entry));
      }
      for (const entry of readdirSync(join(REPO_ROOT, 'src', 'judge-butler'))) {
        if (entry !== 'judge-not-overstrict.test.ts') {
          symlinkSync(join(REPO_ROOT, 'src', 'judge-butler', entry), join(scratch, 'src', 'judge-butler', entry));
        }
      }
      copyFileSync(join(REPO_ROOT, TEST_FILE), join(scratch, TEST_FILE));
      for (const entry of readdirSync(join(REPO_ROOT, 'src', 'ux-sim'))) {
        if (entry !== 'sim-world') symlinkSync(join(REPO_ROOT, 'src', 'ux-sim', entry), join(scratch, 'src', 'ux-sim', entry));
      }
      for (const entry of readdirSync(join(REPO_ROOT, 'src', 'ux-sim', 'sim-world'))) {
        if (entry !== 'supervisors') symlinkSync(join(REPO_ROOT, 'src', 'ux-sim', 'sim-world', entry), join(scratch, 'src', 'ux-sim', 'sim-world', entry));
      }
      for (const entry of readdirSync(join(REPO_ROOT, 'src', 'ux-sim', 'sim-world', 'supervisors'))) {
        if (entry !== 'judge-scene-from-pr.ts') {
          symlinkSync(join(REPO_ROOT, 'src', 'ux-sim', 'sim-world', 'supervisors', entry), join(scratch, 'src', 'ux-sim', 'sim-world', 'supervisors', entry));
        }
      }

      const current = readFileSync(join(REPO_ROOT, SCENE_FILE), 'utf8');
      const needle = ", simSourceAt: () => readFileSync(new URL('./judge-criterion.ts', import.meta.url), 'utf8')";
      if (!current.includes(needle)) {
        return { ok: false, reason: 'Expected simSourceAt repair not found in judge-scene-from-pr.ts', diff: SCENE_FILE };
      }
      writeFileSync(join(scratch, SCENE_FILE), current.replace(needle, ''));

      const run = (cwd: string) => {
        const result = spawnSync(process.execPath, ['test', TEST_FILE, '-t', 'JB-SCENE-FAIL-CLOSED'], {
          cwd,
          encoding: 'utf8',
          timeout: 120_000,
        });
        const output = (result.stdout ?? '') + (result.stderr ?? '');
        return { result, output, diagnostic: output || result.error?.message || `child exited without output (status=${String(result.status)})` };
      };

      const withoutRepair = run(scratch);
      if (withoutRepair.result.status === 0 || withoutRepair.result.status === null || !withoutRepair.output.includes('(fail)') || !withoutRepair.output.includes('JB-SCENE-FAIL-CLOSED')) {
        return { ok: false, reason: 'JB-SCENE-FAIL-CLOSED did not fail when repair was removed', diff: withoutRepair.diagnostic };
      }

      const withRepair = run(REPO_ROOT);
      if (withRepair.result.status !== 0 || withRepair.result.status === null || !/\b2 pass\b/.test(withRepair.output) || !/\b0 fail\b/.test(withRepair.output) || withRepair.output.includes('(fail)')) {
        return { ok: false, reason: 'JB-SCENE-FAIL-CLOSED did not pass on main', diff: withRepair.diagnostic };
      }

      ctx.recorder.event('fu-main-d1a5eb39:proof', { seed: ctx.seed, engine: ctx.engine, redStatus: withoutRepair.result.status, greenStatus: withRepair.result.status });
      return { ok: true };
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  },
}];
