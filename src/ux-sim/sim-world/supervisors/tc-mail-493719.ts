import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { sceneModule, simWorldScenes } from '../../../kit/requirement-judge/sim-evidence.js';
import { exercise } from './GOAL-E4-SKIP-MISSING-SCENE-PROOF.js';
import type { SimWorldScenario } from '../types.js';

const path = 'src/ux-sim/sim-world/supervisors/GOAL-CLEAR-FU-49225-PROOF.test.ts';
const head = '5701cdecb999c0b480161731b4081a0b1dfb931b';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-493719',
  title: 'CLEAR proof discovery and E4 recovery for mail 493719',
  async run(ctx) {
    const repo = resolve(import.meta.dir, '../../../..');
    if (!existsSync(join(repo, path)) ||
        !simWorldScenes('supervisors')?.has('GOAL-CLEAR-FU-49225-PROOF') ||
        sceneModule('supervisors', 'GOAL-CLEAR-FU-49225-PROOF') !== 'src/ux-sim/sim-world/supervisors/GOAL-CLEAR-FU-49225-PROOF.ts') {
      return { ok: false, reason: 'CLEAR hand test or registered proof missing', diff: path };
    }
    const test = Bun.spawn([process.execPath, 'test', path], {
      cwd: repo, env: { ...process.env, TMPDIR: ctx.universeRoot, SIM_UNIVERSE_ROOT: ctx.universeRoot }, stdout: 'pipe', stderr: 'pipe',
    });
    const [exit, stdout, stderr] = await Promise.all([test.exited, new Response(test.stdout).text(), new Response(test.stderr).text()]);
    if (exit !== 0 || !/\b11 pass\b/.test(stderr) || !/\b0 fail\b/.test(stderr)) {
      return { ok: false, reason: 'CLEAR hand test failed', diff: `${stdout}\n${stderr}` };
    }
    const result = await exercise(join(ctx.universeRoot, `mail-493719-${ctx.seed}-${ctx.engine}`), ctx.seed, {
      cell: 'CLEAR-FU-49225', head, path,
    });
    ctx.recorder.event('mail-493719.e4', result);
    const first = result.first;
    if (first.runs !== 1 || first.breakerOpen !== false || first.supply !== 1 || first.receipts !== 1 ||
        first.verdict !== 'scene-missing' || first.counted !== 0 || first.signs !== 0 ||
        result.newHead !== 'scene-missing' || result.supplied !== 'door-failed' || result.supply !== 2) {
      return { ok: false, reason: 'E4 did not resume after head change or scene supply', diff: JSON.stringify(result) };
    }
    return { ok: true };
  },
}];
