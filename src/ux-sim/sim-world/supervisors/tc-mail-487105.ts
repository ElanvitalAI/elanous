import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { workingBoardHandCellLookups } from '../../../kit/mail-route/hand-cells.js';
import { sceneModule, simWorldScenes } from '../../../kit/requirement-judge/sim-evidence.js';
import { addItem, evidenceCommandOf, listChecklist } from '../../../release-loop/checklist.js';
import { exercise } from './GOAL-E4-SKIP-MISSING-SCENE-PROOF.js';
import type { SimWorldScenario } from '../types.js';

const path = 'src/ux-sim/sim-world/supervisors/GOAL-CLEAR-FU-49193-PROOF.test.ts';
const repo = resolve(import.meta.dir, '../../../..');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-487105',
  title: 'CLEAR proof and exact missing-scene mail reopen E4',
  async run(ctx) {
    if (!existsSync(join(repo, path))) return { ok: false, reason: 'C1: requested test missing', diff: path };
    const child = Bun.spawnSync([process.execPath, 'test', path], { cwd: repo, env: { ...process.env, TMPDIR: ctx.universeRoot }, stdout: 'pipe', stderr: 'pipe' });
    if (child.exitCode !== 0) return { ok: false, reason: 'C1: requested test failed', diff: new TextDecoder().decode(child.stderr) };
    if (!simWorldScenes('supervisors')?.has('GOAL-CLEAR-FU-49193-PROOF') || sceneModule('supervisors', 'GOAL-CLEAR-FU-49193-PROOF') !== 'src/ux-sim/sim-world/supervisors/GOAL-CLEAR-FU-49193-PROOF.ts')
      return { ok: false, reason: 'C1: proof scene not registered', diff: path };
    const previous = getElanousConfigDirOverride();
    const source = getElanousConfigDirOverrideSource();
    try {
      setElanousConfigDir(join(ctx.universeRoot, `board-${ctx.seed}-${ctx.engine}`), 'programmatic');
      addItem('0.4.27', { id: 'CLEAR-FU-49193', title: `CLEAR proof ${path}`, owner: 'TC-1', doneCriterion: `Proof: bun test ${path}` });
      const row = listChecklist('0.4.27').items.find(item => item.id === 'CLEAR-FU-49193');
      const lookup = workingBoardHandCellLookups({ readVersion: () => '0.4.27', list: version => listChecklist(version).items });
      if (!row || lookup.cellOwnerOf('CLEAR-FU-49193') !== 'TC-1' || evidenceCommandOf(row) !== `bun test ${path}`)
        return { ok: false, reason: 'C1: isolated hand registration not discoverable', diff: JSON.stringify(row) };
    } finally {
      resetElanousConfigDir();
      if (previous) setElanousConfigDir(previous, source);
    }
    // exercise verifies the exact synthetic mail body before testing both reopening paths.
    const result = await exercise(join(ctx.universeRoot, `e4-${ctx.seed}-${ctx.engine}`), ctx.seed, {
      cell: 'CLEAR-FU-49193', head: '888ebccffe5126619bdb10061367da0e19a4d08d', path,
    });
    ctx.recorder.event('tc-mail-487105.e4', result);
    const first = result.first;
    if (first.runs !== 1 || first.breakerOpen || first.supply !== 1 || first.receipts !== 1 || first.verdict !== 'scene-missing' || first.counted !== 0 || first.signs !== 0 || result.newHead !== 'scene-missing' || result.supplied !== 'door-failed' || result.supply !== 2)
      return { ok: false, reason: 'E1/U1: synthetic request or E4 reopening failed', diff: JSON.stringify(result) };
    return { ok: true };
  },
}];
