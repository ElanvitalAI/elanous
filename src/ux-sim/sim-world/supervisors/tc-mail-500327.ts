import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { exercise } from './GOAL-E4-SKIP-MISSING-SCENE-PROOF.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { addItem, evidenceCommandOf, listChecklist } from '../../../release-loop/checklist.js';
import { workingBoardHandCellLookups } from '../../../kit/mail-route/hand-cells.js';
import { loadSimWorldPack } from '../pack-loader.js';
import { DEFAULT_SIM_WORLD_PACK_ROOT } from '../world-registry.js';
import type { SimWorldScenario } from '../types.js';

const hand = 'src/ux-sim/sim-world/supervisors/GOAL-FED-HEALTH-HOURLY-HEAL-PROOF.sim.test.ts';
const head = 'fd4988a4c697b8f4f3cdcda46a65ebb74d927da5';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-500327',
  title: 'Federation health scene supply and E4 resume',
  async run(ctx) {
    const repo = resolve(import.meta.dir, '../../../..');
    if (!existsSync(join(repo, hand))) return { ok: false, reason: 'hand scene missing', diff: hand };
    const registered = loadSimWorldPack('supervisors', DEFAULT_SIM_WORLD_PACK_ROOT).scenarios.some(row => row.id === 'GOAL-FED-HEALTH-HOURLY-HEAL-PROOF' && row.module === 'src/ux-sim/sim-world/supervisors/goal-fed-health-hourly-heal-proof.ts');
    if (!registered) return { ok: false, reason: 'proof not registered', diff: hand };
    const test = Bun.spawn([process.execPath, 'test', hand], { cwd: repo, env: { ...process.env, SIM_UNIVERSE_ROOT: ctx.universeRoot, TMPDIR: ctx.universeRoot }, stdout: 'pipe', stderr: 'pipe' });
    const [exit, stdout, stderr] = await Promise.all([test.exited, new Response(test.stdout).text(), new Response(test.stderr).text()]);
    if (exit !== 0 || !/\b2 pass\b/.test(stderr) || !/\b0 fail\b/.test(stderr)) return { ok: false, reason: 'hand scene failed', diff: `${stdout}\n${stderr}` };
    const previous = getElanousConfigDirOverride();
    const previousSource = getElanousConfigDirOverrideSource();
    try {
      setElanousConfigDir(join(ctx.universeRoot, `board-${ctx.seed}-${ctx.engine}`), 'programmatic');
      addItem('0.4.27', { id: 'FED-HEALTH-HOURLY-HEAL', title: 'Hourly federation health proof', owner: 'TC-1', doneCriterion: `Proof: bun test ${hand}` });
      const row = listChecklist('0.4.27').items.find(item => item.id === 'FED-HEALTH-HOURLY-HEAL');
      const lookup = workingBoardHandCellLookups({ readVersion: () => '0.4.27', list: version => listChecklist(version).items });
      if (!row || lookup.cellOwnerOf('FED-HEALTH-HOURLY-HEAL') !== 'TC-1' || evidenceCommandOf(row) !== 'bun test src/ux-sim/sim-world/supervisors/GOAL-FED-HEALTH-HOURLY-HEAL-PROOF.sim.test.ts') return { ok: false, reason: 'isolated hand board cannot discover proof', diff: JSON.stringify(row) };
    } finally {
      resetElanousConfigDir();
      if (previous) setElanousConfigDir(previous, previousSource);
    }
    const result = await exercise(join(ctx.universeRoot, `mail-${ctx.seed}-${ctx.engine}`), ctx.seed, { cell: 'FED-HEALTH-HOURLY-HEAL', head, path: hand });
    ctx.recorder.event('tc-mail-500327.e4', result);
    const f = result.first;
    if (f.runs !== 1 || f.breakerOpen || f.supply !== 1 || f.receipts !== 1 || f.verdict !== 'scene-missing' || f.counted !== 0 || f.signs !== 0 || result.newHead !== 'scene-missing' || result.supplied !== 'door-failed' || result.supply !== 2) return { ok: false, reason: 'E4 did not resume correctly', diff: JSON.stringify(result) };
    return { ok: true };
  },
}];
