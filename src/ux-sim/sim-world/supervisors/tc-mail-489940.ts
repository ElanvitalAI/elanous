import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { workingBoardHandCellLookups } from '../../../kit/mail-route/hand-cells.js';
import { addItem, evidenceCommandOf, listChecklist } from '../../../release-loop/checklist.js';
import { exercise } from './GOAL-E4-SKIP-MISSING-SCENE-PROOF.js';
import type { SimWorldScenario } from '../types.js';

const hand = 'src/ux-sim/sim-world/supervisors/GOAL-CLEAR-FU-49193-PROOF.test.ts';
const head = 'fd71f0069257127d019a2b1b72145de4787300f7';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-489940',
  title: 'CLEAR proof hand cell and E4 resume',
  async run(ctx) {
    const repo = resolve(import.meta.dir, '../../../..');
    if (!existsSync(join(repo, hand))) return { ok: false, reason: 'hand proof missing', diff: hand };
    const child = Bun.spawn([process.execPath, 'test', hand], { cwd: repo, env: { ...process.env, SIM_UNIVERSE_ROOT: ctx.universeRoot, TMPDIR: ctx.universeRoot }, stdout: 'pipe', stderr: 'pipe' });
    const [exit, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
    if (exit !== 0 || !stderr.includes('1 pass') || !stderr.includes('0 fail')) return { ok: false, reason: 'hand proof failed', diff: `${stdout}\n${stderr}` };

    const previous = getElanousConfigDirOverride();
    const previousSource = getElanousConfigDirOverrideSource();
    try {
      setElanousConfigDir(join(ctx.universeRoot, `board-${ctx.seed}-${ctx.engine}`), 'programmatic');
      addItem('0.4.27', { id: 'CLEAR-FU-49193', title: `CLEAR proof ${hand}`, owner: 'TC-1', doneCriterion: `Proof: bun test ${hand}` });
      const row = listChecklist('0.4.27').items.find(item => item.id === 'CLEAR-FU-49193');
      const lookup = workingBoardHandCellLookups({ readVersion: () => '0.4.27', list: version => listChecklist(version).items });
      if (!row || lookup.cellOwnerOf('CLEAR-FU-49193') !== 'TC-1' || evidenceCommandOf(row) !== `bun test ${hand}`) {
        return { ok: false, reason: 'hand cell lookup failed', diff: JSON.stringify(row) };
      }
    } finally {
      resetElanousConfigDir();
      if (previous) setElanousConfigDir(previous, previousSource);
    }
    const result = await exercise(join(ctx.universeRoot, `e4-${ctx.seed}-${ctx.engine}`), ctx.seed, { cell: 'CLEAR-FU-49193', head, path: hand });
    ctx.recorder.event('tc-mail-489940.e4', result);
    const first = result.first;
    if (first.runs !== 1 || first.breakerOpen || first.supply !== 1 || first.receipts !== 1 || first.verdict !== 'scene-missing' || first.counted !== 0 || first.signs !== 0 || result.newHead !== 'scene-missing' || result.supplied !== 'door-failed' || result.supply !== 2) {
      return { ok: false, reason: 'E4 did not resume', diff: JSON.stringify(result) };
    }
    return { ok: true };
  },
}];
