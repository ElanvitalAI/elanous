import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { sceneModule, simWorldScenes } from '../../../kit/requirement-judge/sim-evidence.js';
import { exercise } from './GOAL-E4-SKIP-MISSING-SCENE-PROOF.js';
import { simWorldScenarios as proof } from './GOAL-CLEAR-FU-49225-PROOF.js';
import type { SimWorldScenario } from '../types.js';

const path = 'src/ux-sim/sim-world/supervisors/GOAL-CLEAR-FU-49225-PROOF.test.ts';
const repo = resolve(import.meta.dir, '../../../..');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-490514', title: 'CLEAR proof discovery and E4 recovery for mail 490514',
  async run(ctx) {
    if (!existsSync(join(repo, path)) || !simWorldScenes('supervisors')?.has('GOAL-CLEAR-FU-49225-PROOF') ||
        sceneModule('supervisors', 'GOAL-CLEAR-FU-49225-PROOF') !== 'src/ux-sim/sim-world/supervisors/GOAL-CLEAR-FU-49225-PROOF.ts')
      return { ok: false, reason: 'proof test or scene registration missing', diff: path };
    const child = Bun.spawn([process.execPath, 'test', path], {
      cwd: repo, env: { ...process.env, TMPDIR: ctx.universeRoot, SIM_UNIVERSE_ROOT: ctx.universeRoot }, stdout: 'pipe', stderr: 'pipe',
    });
    const [exit, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
    if (exit !== 0 || !/\b11 pass\b/.test(stderr) || !/\b0 fail\b/.test(stderr))
      return { ok: false, reason: 'proof test failed', diff: `${stdout}\n${stderr}` };
    const result = await proof[0]!.run(ctx);
    if (!result.ok) return result;
    const e4 = await exercise(join(ctx.universeRoot, `e4-${ctx.seed}-${ctx.engine}`), ctx.seed, {
      cell: 'CLEAR-FU-49225', head: '146278f05b940608900a62b6bd071df32d4433be', path,
    });
    if (e4.first.runs !== 1 || e4.first.breakerOpen || e4.first.supply !== 1 || e4.first.receipts !== 1 ||
        e4.first.verdict !== 'scene-missing' || e4.first.counted !== 0 || e4.first.signs !== 0 ||
        e4.newHead !== 'scene-missing' || e4.supplied !== 'door-failed' || e4.supply !== 2)
      return { ok: false, reason: 'E4 did not resume on head change and scene supply', diff: JSON.stringify(e4) };
    ctx.recorder.event('tc-mail-490514', { test: 'passed', newHead: e4.newHead, supplied: e4.supplied });
    return { ok: true };
  },
}];
