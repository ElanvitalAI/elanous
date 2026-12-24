import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { sceneModule, simWorldScenes } from '../../../kit/requirement-judge/sim-evidence.js';
import { exercise } from './GOAL-E4-SKIP-MISSING-SCENE-PROOF.js';
import type { SimWorldScenario } from '../types.js';

const path = 'src/ux-sim/sim-world/supervisors/GOAL-CLEAR-FU-49225-PROOF.test.ts';
const head = '495b129fbfe180de83dd7ed2b308b71eb8deda10';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-493096',
  title: 'CLEAR proof discovery and E4 recovery',
  async run(ctx) {
    const repo = resolve(import.meta.dir, '../../../..');
    if (!existsSync(join(repo, path)) || !simWorldScenes('supervisors')?.has('GOAL-CLEAR-FU-49225-PROOF') ||
        sceneModule('supervisors', 'GOAL-CLEAR-FU-49225-PROOF') !== 'src/ux-sim/sim-world/supervisors/GOAL-CLEAR-FU-49225-PROOF.ts') {
      return { ok: false, reason: 'requested proof or registered scene missing', diff: path };
    }
    const test = Bun.spawn([process.execPath, 'test', path], {
      cwd: repo, env: { ...process.env, TMPDIR: ctx.universeRoot, SIM_UNIVERSE_ROOT: ctx.universeRoot }, stdout: 'pipe', stderr: 'pipe',
    });
    const [exit, stdout, stderr] = await Promise.all([test.exited, new Response(test.stdout).text(), new Response(test.stderr).text()]);
    if (exit !== 0 || !/\b11 pass\b/.test(stderr) || !/\b0 fail\b/.test(stderr)) {
      return { ok: false, reason: 'requested proof test failed', diff: `${stdout}\n${stderr}` };
    }
    const result = await exercise(join(ctx.universeRoot, `mail-${ctx.seed}-${ctx.engine}`), ctx.seed, { cell: 'CLEAR-FU-49225', head, path });
    ctx.recorder.event('tc-mail-493096.e4', result);
    const f = result.first;
    if (f.runs !== 1 || f.breakerOpen || f.supply !== 1 || f.receipts !== 1 || f.verdict !== 'scene-missing' || f.counted !== 0 || f.signs !== 0 || result.newHead !== 'scene-missing' || result.supplied !== 'door-failed' || result.supply !== 2) {
      return { ok: false, reason: 'E4 did not resume on head change and scene appearance', diff: JSON.stringify(result) };
    }
    return { ok: true };
  },
}];
