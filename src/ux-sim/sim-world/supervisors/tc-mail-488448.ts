import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { sceneModule, simWorldScenes } from '../../../kit/requirement-judge/sim-evidence.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { workingBoardHandCellLookups } from '../../../kit/mail-route/hand-cells.js';
import { addItem, evidenceCommandOf, listChecklist } from '../../../release-loop/checklist.js';
import { exercise } from './GOAL-E4-SKIP-MISSING-SCENE-PROOF.js';
import { simWorldScenarios as proof } from './GOAL-CLEAR-FU-49193-PROOF.js';
import type { SimWorldScenario } from '../types.js';

const path = 'src/ux-sim/sim-world/supervisors/GOAL-CLEAR-FU-49193-PROOF.test.ts';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-488448', title: 'Clear follow-up proof and E4 resumption',
  async run(ctx) {
    const repo = resolve(import.meta.dir, '../../../..');
    if (!existsSync(join(repo, path)) || !simWorldScenes('supervisors')?.has('GOAL-CLEAR-FU-49193-PROOF') ||
        sceneModule('supervisors', 'GOAL-CLEAR-FU-49193-PROOF') !== 'src/ux-sim/sim-world/supervisors/GOAL-CLEAR-FU-49193-PROOF.ts')
      return { ok: false, reason: 'CLEAR proof test or registration missing', diff: path };
    const child = Bun.spawn([process.execPath, 'test', path], { cwd: repo, env: { ...process.env, TMPDIR: ctx.universeRoot }, stdout: 'pipe', stderr: 'pipe' });
    const [exit, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
    if (exit !== 0 || !/\b1 pass\b/.test(stderr) || !/\b0 fail\b/.test(stderr))
      return { ok: false, reason: 'CLEAR hand test failed', diff: `${stdout}\n${stderr}` };
    const previous = getElanousConfigDirOverride();
    const previousSource = getElanousConfigDirOverrideSource();
    try {
      setElanousConfigDir(join(ctx.universeRoot, `board-${ctx.seed}-${ctx.engine}`), 'programmatic');
      addItem('0.4.27', { id: 'CLEAR-FU-49193', title: 'CLEAR proof', owner: 'TC-1', doneCriterion: `Proof: bun test ${path}` });
      const rows = listChecklist('0.4.27').items;
      const row = rows.find(item => item.id === 'CLEAR-FU-49193');
      const lookup = workingBoardHandCellLookups({ readVersion: () => '0.4.27', list: version => listChecklist(version).items });
      if (!row || lookup.cellOwnerOf('CLEAR-FU-49193') !== 'TC-1' || evidenceCommandOf(row) !== 'bun test src/ux-sim/sim-world/supervisors/GOAL-CLEAR-FU-49193-PROOF.test.ts')
        return { ok: false, reason: 'isolated hand cell is not discoverable', diff: JSON.stringify(row) };
    } finally {
      resetElanousConfigDir();
      if (previous) setElanousConfigDir(previous, previousSource);
    }
    const result = await proof[0]!.run(ctx);
    if (!result.ok) return result;
    // The real dispatcher emits the synthetic mail, checks its exact body and then resumes twice.
    const e4 = await exercise(join(ctx.universeRoot, `e4-${ctx.seed}-${ctx.engine}`), ctx.seed, {
      cell: 'CLEAR-FU-49193', head: '138b8497b466a6752a91f0ec7513fe835d817ae1', path,
    });
    const f = e4.first;
    if (f.runs !== 1 || f.breakerOpen || f.supply !== 1 || f.receipts !== 1 || f.verdict !== 'scene-missing' || f.counted !== 0 || f.signs !== 0 || e4.newHead !== 'scene-missing' || e4.supplied !== 'door-failed' || e4.supply !== 2)
      return { ok: false, reason: 'E4 did not request the scene once and resume', diff: JSON.stringify(e4) };
    ctx.recorder.event('tc-mail-488448', e4);
    return { ok: true };
  },
}];
