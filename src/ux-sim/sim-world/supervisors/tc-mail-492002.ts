import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { addItem, evidenceCommandOf, listChecklist } from '../../../release-loop/checklist.js';
import { workingBoardHandCellLookups } from '../../../kit/mail-route/hand-cells.js';
import { sceneModule, simWorldScenes } from '../../../kit/requirement-judge/sim-evidence.js';
import { exercise } from './GOAL-E4-SKIP-MISSING-SCENE-PROOF.js';
import type { SimWorldScenario } from '../types.js';

const hand = 'src/ux-sim/sim-world/supervisors/GOAL-CLEAR-FU-49225-PROOF.test.ts';
const repo = resolve(import.meta.dir, '../../../..');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-492002', title: 'CLEAR proof hand cell and E4 recovery',
  async run(ctx) {
    if (!existsSync(join(repo, hand)) || !simWorldScenes('supervisors')?.has('GOAL-CLEAR-FU-49225-PROOF') ||
      sceneModule('supervisors', 'GOAL-CLEAR-FU-49225-PROOF') !== 'src/ux-sim/sim-world/supervisors/GOAL-CLEAR-FU-49225-PROOF.ts')
      return { ok: false, reason: 'CLEAR proof test or scene missing', diff: hand };
    const test = Bun.spawn([process.execPath, 'test', hand], { cwd: repo, env: { ...process.env, TMPDIR: ctx.universeRoot }, stdout: 'pipe', stderr: 'pipe' });
    const [exit, stdout, stderr] = await Promise.all([test.exited, new Response(test.stdout).text(), new Response(test.stderr).text()]);
    if (exit !== 0 || !/\b11 pass\b/.test(stderr) || !/\b0 fail\b/.test(stderr))
      return { ok: false, reason: 'CLEAR proof test failed', diff: `${stdout}\n${stderr}` };
    const previous = getElanousConfigDirOverride(), source = getElanousConfigDirOverrideSource();
    try {
      setElanousConfigDir(join(ctx.universeRoot, `board-${ctx.seed}-${ctx.engine}`), 'programmatic');
      addItem('0.4.27', { id: 'CLEAR-FU-49225', title: 'CLEAR proof', owner: 'TC-1', doneCriterion: `Proof: bun test ${hand}` });
      const row = listChecklist('0.4.27').items.find(item => item.id === 'CLEAR-FU-49225');
      const lookup = workingBoardHandCellLookups({ readVersion: () => '0.4.27', list: version => listChecklist(version).items });
      if (!row || lookup.cellOwnerOf('CLEAR-FU-49225') !== 'TC-1' || evidenceCommandOf(row) !== 'bun test src/ux-sim/sim-world/supervisors/GOAL-CLEAR-FU-49225-PROOF.test.ts')
        return { ok: false, reason: 'hand board cannot discover proof', diff: JSON.stringify(row) };
    } finally {
      resetElanousConfigDir();
      if (previous) setElanousConfigDir(previous, source);
    }
    const result = await exercise(join(ctx.universeRoot, `e4-${ctx.seed}-${ctx.engine}`), ctx.seed, { cell: 'CLEAR-FU-49225', head: '4779499c256cc801751a0e5af1b3bfb188b60c8c', path: hand });
    ctx.recorder.event('tc-mail-492002.e4', result);
    const f = result.first;
    if (f.runs !== 1 || f.breakerOpen || f.supply !== 1 || f.receipts !== 1 || f.verdict !== 'scene-missing' || f.counted !== 0 || f.signs !== 0 || result.newHead !== 'scene-missing' || result.supplied !== 'door-failed' || result.supply !== 2)
      return { ok: false, reason: 'E4 did not resume correctly', diff: JSON.stringify(result) };
    return { ok: true };
  },
}];
