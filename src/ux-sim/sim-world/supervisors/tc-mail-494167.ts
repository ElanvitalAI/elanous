import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { workingBoardHandCellLookups } from '../../../kit/mail-route/hand-cells.js';
import { addItem, evidenceCommandOf, listChecklist } from '../../../release-loop/checklist.js';
import { exercise } from './GOAL-E4-SKIP-MISSING-SCENE-PROOF.js';
import type { SimWorldScenario } from '../types.js';

const hand = 'src/ux-sim/sim-world/supervisors/GOAL-FED-HEALTH-HOURLY-HEAL-PROOF.sim.test.ts';
const head = '148deaf08fcd1bffb33b8852a058c47f9fc193ab';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-494167',
  title: 'Hourly health hand proof and E4 resume',
  async run(ctx) {
    const repo = resolve(import.meta.dir, '../../../..');
    if (!existsSync(join(repo, hand))) return { ok: false, reason: 'hand scene missing', diff: hand };
    const child = Bun.spawn([process.execPath, 'test', hand], { cwd: repo, env: { ...process.env, SIM_UNIVERSE_ROOT: ctx.universeRoot, TMPDIR: ctx.universeRoot }, stdout: 'pipe', stderr: 'pipe' });
    const [exit, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
    if (exit !== 0 || !stderr.includes('2 pass') || !stderr.includes('0 fail')) return { ok: false, reason: 'hand test failed', diff: `${stdout}\n${stderr}` };
    const previous = getElanousConfigDirOverride();
    const previousSource = getElanousConfigDirOverrideSource();
    try {
      setElanousConfigDir(join(ctx.universeRoot, `mail-board-${ctx.seed}-${ctx.engine}`), 'programmatic');
      addItem('0.4.27', { id: 'FED-HEALTH-HOURLY-HEAL', title: `Hourly health proof ${hand}`, owner: 'TC-1', doneCriterion: `Proof: bun test ${hand}` });
      const row = listChecklist('0.4.27').items.find(item => item.id === 'FED-HEALTH-HOURLY-HEAL');
      const lookup = workingBoardHandCellLookups({ readVersion: () => '0.4.27', list: version => listChecklist(version).items });
      if (!row || lookup.cellOwnerOf('FED-HEALTH-HOURLY-HEAL') !== 'TC-1' || evidenceCommandOf(row) !== `bun test ${hand}`) return { ok: false, reason: 'hand board lookup failed', diff: JSON.stringify(row) };
    } finally {
      resetElanousConfigDir();
      if (previous) setElanousConfigDir(previous, previousSource);
    }
    const result = await exercise(join(ctx.universeRoot, `mail-494167-${ctx.seed}-${ctx.engine}`), ctx.seed, { cell: 'FED-HEALTH-HOURLY-HEAL', head, path: hand });
    ctx.recorder.event('mail-494167.e4', result);
    const f = result.first;
    if (f.runs !== 1 || f.breakerOpen || f.supply !== 1 || f.receipts !== 1 || f.verdict !== 'scene-missing' || f.counted !== 0 || f.signs !== 0 || result.newHead !== 'scene-missing' || result.supplied !== 'door-failed' || result.supply !== 2) return { ok: false, reason: 'E4 did not resume correctly', diff: JSON.stringify(result) };
    return { ok: true };
  },
}];
